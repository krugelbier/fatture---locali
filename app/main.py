# FastAPI Application for Fatture Locali & HACCP (Krügel – Lavis & Cafè L’Incontro – Pergine)
import os
import asyncio
from datetime import datetime, timedelta
from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager

from app.database import init_db, get_db
from app.services.auth_service import close_expired_non_admin_sessions
from backup import (
    create_backup,
    acquire_backup_lock,
    record_backup_completed,
    record_backup_failed
)
from app.routes.auth import router as auth_router
from app.routes.users import router as users_router
from app.routes.haccp import router as haccp_router
from app.routes.invoices import router as invoices_router
from app.routes.lines import router as lines_router
from app.routes.analytics import router as analytics_router
from app.routes.unassigned import router as unassigned_router
from app.routes.settings import router as settings_router
from app.routes.demo import router as demo_router

async def schedule_daily_backup():
    """Task asincrono in background per backup automatico notturno (ore 03:00).
    Coordinato per ambienti multi-worker (--workers 2): solo un worker esegue il backup.
    """
    while True:
        try:
            now = datetime.now()
            target = now.replace(hour=3, minute=0, second=0, microsecond=0)
            if now >= target:
                target += timedelta(days=1)
            wait_seconds = (target - now).total_seconds()
            await asyncio.sleep(wait_seconds)

            today_str = datetime.now().strftime("%Y-%m-%d")
            pid = os.getpid()

            # Tentativo di acquisire il lock atomico per la data odierna
            if acquire_backup_lock(backup_date=today_str):
                print(f"[Backup Automatico] Lock acquisito dal worker (PID: {pid}) per data {today_str}. Avvio backup...")
                try:
                    gz_file = create_backup()
                    record_backup_completed(backup_date=today_str, filename=gz_file)
                    print(f"[Backup Automatico] Backup notturno completato con successo (PID: {pid}).")
                except Exception as ex:
                    record_backup_failed(backup_date=today_str, error=str(ex))
                    print(f"[Backup Automatico] Errore esecuzione backup (PID: {pid}): {ex}")
            else:
                print(f"[Backup Automatico] Backup {today_str} già preso in carico da un altro worker. Worker (PID: {pid}) in attesa.")

        except asyncio.CancelledError:
            break
        except Exception as e:
            print(f"[Backup Automatico] Errore durante il backup pianificato: {e}")
            await asyncio.sleep(3600)

DEMO_INVOICE_FILENAMES = (
    "Fattura_01_Partesa_Krugel_Birre.xml",
    "Fattura_02_Hausbrandt_Incontro_Caffe.xml",
    "Fattura_03_Beverage_Mista_Entrambe_Sedi.xml",
    "Fattura_04_Dac_Food_Krugel.xml",
    "NotaCredito_05_Partesa_Reso_Fusti.xml",
    "Fattura_06_Metro_Da_Assegnare.xml",
    "Fattura_07_Partesa_Krugel_Prezzi_Precedenti.xml",
)

DEMO_LABEL_PRODUCTS = (
    ("Sugo al Pomodoro Fresco", "Primi piatti"),
    ("Ragù di Carne Cotto", "Carni e condimenti"),
    ("Impasto Pizza / Palle Lievitate", "Pizzeria"),
    ("Verdure Cotte Grigliate", "Contorni"),
    ("Carne Cotta Porzionata", "Secondi piatti"),
    ("Dolci Fatti in Casa (Tiramisù)", "Pasticceria"),
    ("Salumi Affettati Sottovuoto", "Salumi e formaggi"),
    ("Brodo di Carne Fresco", "Cucina base"),
)

@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    try:
        conn = get_db()
        close_expired_non_admin_sessions(conn)
        # Rimuove eventuali fatture demo/test generate da demo_service.py preservando tutte le fatture reali
        placeholders = ",".join(["?"] * len(DEMO_INVOICE_FILENAMES))
        cur = conn.cursor()
        cur.execute(f"DELETE FROM documenti WHERE filename IN ({placeholders})", DEMO_INVOICE_FILENAMES)
        deleted_inv = cur.rowcount
        # Rimuove gli 8 prodotti etichette demo pre-inseriti preservando tutti i prodotti aggiunti dall'utente
        deleted_prods = 0
        for nome_demo, cat_demo in DEMO_LABEL_PRODUCTS:
            cur.execute(
                "DELETE FROM haccp_prodotti_etichette WHERE nome_prodotto = ? AND categoria = ?",
                (nome_demo, cat_demo),
            )
            deleted_prods += cur.rowcount
        if deleted_inv > 0 or deleted_prods > 0:
            conn.commit()
            print(f"[Startup] Pulizia demo: {deleted_inv} fatture demo, {deleted_prods} prodotti etichette demo rimossi.")
        conn.close()
    except Exception as e:
        print(f"[Startup] Errore pulizia iniziale: {e}")
    backup_task = asyncio.create_task(schedule_daily_backup())
    yield
    backup_task.cancel()

app = FastAPI(
    title="Fatture Locali & HACCP • Krügel – Lavis & Cafè L’Incontro – Pergine",
    description="Applicazione privata per gestione fatture, controllo prezzi e autocontrollo HACCP",
    version="2.0.0",
    lifespan=lifespan
)

allowed_origins_env = os.environ.get("ALLOWED_ORIGINS", "*")
allowed_origins = [o.strip() for o in allowed_origins_env.split(",") if o.strip()]
if not allowed_origins:
    allowed_origins = ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def add_no_cache_header(request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/static/") or request.url.path == "/":
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response

# Includi Router API
app.include_router(auth_router)
app.include_router(users_router)
app.include_router(haccp_router)
app.include_router(invoices_router)
app.include_router(lines_router)
app.include_router(analytics_router)
app.include_router(unassigned_router)
app.include_router(settings_router)
app.include_router(demo_router)

# Mount dei file statici
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
os.makedirs(STATIC_DIR, exist_ok=True)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

@app.get("/")
def serve_index():
    index_path = os.path.join(STATIC_DIR, "index.html")
    if os.path.exists(index_path):
        return FileResponse(
            index_path,
            headers={
                "Cache-Control": "no-cache, no-store, must-revalidate",
                "Pragma": "no-cache",
                "Expires": "0"
            }
        )
    return {"message": "Fatture Locali & HACCP attiva. Interfaccia web in caricamento..."}

if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    host = os.environ.get("HOST", "0.0.0.0")
    uvicorn.run("app.main:app", host=host, port=port, reload=False)
