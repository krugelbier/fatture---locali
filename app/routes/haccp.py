# HACCP API Routes (Etichette, Temperature Frigo, Cambio Olio, Pulizia Cappa, Pulizie Generali, Monitoraggio Infestanti, Avvisi)
import json
import re
import secrets
from fastapi import APIRouter, HTTPException, Depends, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
from datetime import datetime, date, timedelta
from app.database import get_db
from app.routes.auth import get_current_user
from app.services.auth_service import user_has_permission, get_italy_now, get_italy_now
from app.services.haccp_service import HaccpService
from app.services.haccp_pdf_service import build_haccp_section_pdf, _fmt_date, _fmt_datetime

router = APIRouter(prefix="/api/haccp", tags=["HACCP"])

def verify_sede_permission(user: dict, sede_id: int, permission: str):
    if not user_has_permission(user, sede_id, permission):
        raise HTTPException(
            status_code=403,
            detail=f"Permesso non accordato ({permission}) per il locale specificato."
        )

def _parse_date_only(d_str: Optional[str]) -> date:
    """Estrae esclusivamente la data (YYYY-MM-DD) ignorando l'orario."""
    s = (d_str or "").strip()[:10]
    return datetime.strptime(s, "%Y-%m-%d").date()

def _eval_daily_deadline(deadline_date: date, today: date, feminine: bool = True):
    """
    Valuta la scadenza in base alla sola giornata di calendario (senza orario).
    Ritorna (is_due_or_overdue, days_late, badge_text).
    - today < deadline_date  -> (False, 0, "In regola")
    - today == deadline_date -> (True, 0, "Scade oggi")
    - today > deadline_date  -> (True, N, "Scaduta/Scaduto da N giorni")
    """
    if today < deadline_date:
        return False, 0, "In regola"
    days_late = (today - deadline_date).days
    if days_late == 0:
        return True, 0, "Scade oggi"
    agg = "Scaduta" if feminine else "Scaduto"
    unit = "giorno" if days_late == 1 else "giorni"
    return True, days_late, f"{agg} da {days_late} {unit}"

# ========================================================
# 1. HACCP - ETICHETTE ALIMENTI & LOTTI
# ========================================================
ALLOWED_LABEL_PRODUCT_CATEGORIES = [
    "Primi",
    "Secondi",
    "Pesce",
    "Sughi",
    "Salse",
    "Contorni",
    "Affettati",
    "Dessert",
    "Verdure",
    "Formaggi",
]
_ALLOWED_LABEL_CAT_MAP = {c.lower(): c for c in ALLOWED_LABEL_PRODUCT_CATEGORIES}

def _normalize_labels_area(area: Optional[str]) -> str:
    a = (area or "cucina").strip().lower()
    return "pizzeria" if a == "pizzeria" else "cucina"

def _labels_perm(area: str, action: str) -> str:
    return f"haccp.pizzeria.labels.{action}" if area == "pizzeria" else f"haccp.labels.{action}"

class LabelProductCreate(BaseModel):
    sede_id: int
    nome_prodotto: str
    durata_ore: int = 48
    categoria: str
    note: Optional[str] = ""
    area: Optional[str] = "cucina"  # 'cucina' | 'pizzeria'

class LabelCreateRequest(BaseModel):
    sede_id: int
    area: Optional[str] = "cucina"  # 'cucina' | 'pizzeria'
    prodotto: Optional[str] = None
    prodotto_nome: Optional[str] = None
    prodotto_id: Optional[int] = None
    preparato_da: str
    lotto_originale: Optional[str] = "ORIGINALE" # Lotto originale manuale (lettere, numeri, simboli)
    numero_pezzi: int = Field(default=1, ge=1) # Numero intero minimo 1
    data_preparazione: str # YYYY-MM-DD HH:MM oppure YYYY-MM-DDTHH:MM
    data_scadenza: str # YYYY-MM-DD HH:MM oppure YYYY-MM-DDTHH:MM
    durata_ore: int = 48
    larghezza_mm: Optional[int] = None
    altezza_mm: Optional[int] = None
    formato_larghezza_mm: Optional[int] = None
    formato_altezza_mm: Optional[int] = None
    avviso_scadenza: Optional[bool] = True # Se true, attiva banner lampeggiante il giorno della scadenza
    idempotency_key: Optional[str] = None # Anti doppio-tocco / retry di rete

@router.get("/labels/products")
def list_label_products(
    sede_id: int = Query(...),
    area: str = Query("cucina"),
    user: dict = Depends(get_current_user)
):
    norm_area = _normalize_labels_area(area)
    if not (
        user_has_permission(user, sede_id, _labels_perm(norm_area, "view"))
        or user_has_permission(user, sede_id, _labels_perm(norm_area, "create"))
    ):
        raise HTTPException(status_code=403, detail=f"Permesso non accordato per consultare i prodotti etichetta ({norm_area}).")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM haccp_prodotti_etichette
        WHERE sede_id = ? AND is_active = 1 AND COALESCE(area, 'cucina') = ?
        ORDER BY nome_prodotto ASC
    """, (sede_id, norm_area))
    products = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return {"products": products, "area": norm_area}

@router.post("/labels/products")
def create_label_product(req: LabelProductCreate, user: dict = Depends(get_current_user)):
    norm_area = _normalize_labels_area(req.area)
    verify_sede_permission(user, req.sede_id, _labels_perm(norm_area, "create"))
    nome_clean = (req.nome_prodotto or "").strip()
    if not nome_clean:
        raise HTTPException(status_code=400, detail="Il nome del prodotto alimentare è obbligatorio.")
    cat_raw = (req.categoria or "").strip()
    cat_normalized = _ALLOWED_LABEL_CAT_MAP.get(cat_raw.lower())
    if not cat_normalized:
        raise HTTPException(
            status_code=400,
            detail="Categoria obbligatoria. Scegli una categoria valida: " + ", ".join(ALLOWED_LABEL_PRODUCT_CATEGORIES) + "."
        )
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO haccp_prodotti_etichette (sede_id, nome_prodotto, durata_ore, categoria, note, area)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (req.sede_id, nome_clean, req.durata_ore, cat_normalized, req.note, norm_area))
    p_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return {"success": True, "id": p_id, "categoria": cat_normalized, "area": norm_area, "message": "Prodotto e durata memorizzati."}


@router.delete("/labels/products/{product_id}")
def delete_label_product(product_id: int, user: dict = Depends(get_current_user)):
    """Elimina definitivamente un prodotto alimentare configurato (riservato esclusivamente all'amministratore)."""
    if not user.get("is_admin"):
        raise HTTPException(
            status_code=403,
            detail="Operazione riservata esclusivamente all'amministratore."
        )

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute(
        "SELECT id, sede_id, nome_prodotto, COALESCE(area, 'cucina') AS area FROM haccp_prodotti_etichette WHERE id = ?",
        (product_id,)
    )
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Prodotto alimentare configurato non trovato.")

    prod = dict(row)
    # Scollega eventuali riferimenti sui lotti storici preservandone intatto il nome prodotto
    cursor.execute("UPDATE haccp_lotti SET prodotto_id = NULL WHERE prodotto_id = ?", (product_id,))
    cursor.execute("DELETE FROM haccp_prodotti_etichette WHERE id = ?", (product_id,))
    conn.commit()
    conn.close()
    return {
        "success": True,
        "id": product_id,
        "area": prod["area"],
        "message": f"Prodotto \"{prod['nome_prodotto']}\" eliminato definitivamente."
    }

@router.post("/labels/create")
def create_and_save_label(req: LabelCreateRequest, user: dict = Depends(get_current_user)):
    norm_area = _normalize_labels_area(req.area)
    verify_sede_permission(user, req.sede_id, _labels_perm(norm_area, "create"))
    if req.numero_pezzi < 1:
        raise HTTPException(status_code=400, detail="Il numero di pezzi deve essere almeno 1.")
    
    lotto_orig = (req.lotto_originale or "").strip()
    if not lotto_orig:
        lotto_orig = "ORIGINALE"

    prod_name = (req.prodotto_nome or req.prodotto or "Prodotto Alimentare").strip()
    w_mm = req.formato_larghezza_mm or req.larghezza_mm or 50
    h_mm = req.formato_altezza_mm or req.altezza_mm or 40

    conn = get_db()
    cursor = conn.cursor()

    # 1. Verifica Idempotenza per evitare doppi tocchi accidentali o errori di rete ripetuti
    if req.idempotency_key:
        cursor.execute("SELECT * FROM haccp_lotti WHERE idempotency_key = ?", (req.idempotency_key,))
        existing_lot = cursor.fetchone()
        if existing_lot:
            lot_dict = dict(existing_lot)
            cursor.execute("SELECT * FROM haccp_etichette WHERE lotto_id = ? ORDER BY numero_pezzo ASC", (lot_dict["id"],))
            labels = []
            for r in cursor.fetchall():
                d = dict(r)
                d["prodotto_nome"] = d["prodotto"]
                d["formato_larghezza_mm"] = d["larghezza_mm"]
                d["formato_altezza_mm"] = d["altezza_mm"]
                d["area"] = _normalize_labels_area(d.get("area"))
                d["pezzo_label"] = f"Pezzo {d.get('numero_pezzo', 1)} di {d.get('numero_pezzi', 1)}"
                labels.append(d)
            conn.close()
            return {
                "success": True,
                "lot_id": lot_dict["id"],
                "lotto_interno": lot_dict["lotto_interno"],
                "numero_pezzi": lot_dict["numero_pezzi"],
                "area": _normalize_labels_area(lot_dict.get("area")),
                "labels": labels,
                "label": labels[0] if labels else None,
                "message": f"Lotto esistente recuperato (Idempotenza attiva): {lot_dict['lotto_interno']}."
            }

    # 2. Generazione progressivo interno univoco per sede (es. LAV-000001, PER-000001)
    lotto_interno = HaccpService.generate_next_lotto_interno(conn, req.sede_id)
    avviso_val = 1 if req.avviso_scadenza else 0

    # 3. Inserimento testata lotto condiviso
    cursor.execute("""
        INSERT INTO haccp_lotti (
            sede_id, lotto_interno, lotto_originale, prodotto, prodotto_id,
            preparato_da, data_preparazione, data_scadenza, durata_ore,
            numero_pezzi, larghezza_mm, altezza_mm, idempotency_key,
            avviso_scadenza, stato_scadenza, area
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ATTIVO', ?)
    """, (
        req.sede_id, lotto_interno, lotto_orig, prod_name, req.prodotto_id,
        req.preparato_da.strip(), req.data_preparazione, req.data_scadenza,
        req.durata_ore, req.numero_pezzi, w_mm, h_mm, req.idempotency_key,
        avviso_val, norm_area
    ))
    lot_id = cursor.lastrowid

    # 4. Creazione singole etichette per ciascun pezzo (da 1 a N)
    labels = []
    for pezzo_num in range(1, req.numero_pezzi + 1):
        cursor.execute("""
            INSERT INTO haccp_etichette (
                sede_id, prodotto, preparato_da, data_preparazione,
                data_scadenza, durata_ore, larghezza_mm, altezza_mm,
                lotto_originale, lotto_interno, numero_pezzi, numero_pezzo, lotto_id,
                avviso_scadenza, stato_scadenza, area
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ATTIVO', ?)
        """, (
            req.sede_id, prod_name, req.preparato_da.strip(),
            req.data_preparazione, req.data_scadenza, req.durata_ore,
            w_mm, h_mm, lotto_orig, lotto_interno, req.numero_pezzi, pezzo_num, lot_id,
            avviso_val, norm_area
        ))
        lbl_id = cursor.lastrowid
        labels.append({
            "id": lbl_id,
            "lotto_id": lot_id,
            "sede_id": req.sede_id,
            "area": norm_area,
            "prodotto": prod_name,
            "prodotto_nome": prod_name,
            "preparato_da": req.preparato_da.strip(),
            "data_preparazione": req.data_preparazione,
            "data_scadenza": req.data_scadenza,
            "durata_ore": req.durata_ore,
            "larghezza_mm": w_mm,
            "altezza_mm": h_mm,
            "formato_larghezza_mm": w_mm,
            "formato_altezza_mm": h_mm,
            "lotto_originale": lotto_orig,
            "lotto_interno": lotto_interno,
            "numero_pezzo": pezzo_num,
            "numero_pezzi": req.numero_pezzi,
            "avviso_scadenza": bool(avviso_val),
            "stato_scadenza": "ATTIVO",
            "pezzo_label": f"Pezzo {pezzo_num} di {req.numero_pezzi}"
        })

    conn.commit()
    conn.close()

    return {
        "success": True,
        "lot_id": lot_id,
        "area": norm_area,
        "lotto_interno": lotto_interno,
        "lotto_originale": lotto_orig,
        "numero_pezzi": req.numero_pezzi,
        "labels": labels,
        "label": labels[0] if labels else None,
        "message": f"Lotto {lotto_interno} creato con successo ({req.numero_pezzi} etichette generate)."
    }

@router.get("/labels/history")
def get_labels_history(
    sede_id: int = Query(...),
    area: str = Query("cucina"),
    limit: int = 100,
    search: Optional[str] = None,
    lotto_interno: Optional[str] = None,
    lotto_originale: Optional[str] = None,
    prodotto: Optional[str] = None,
    data_from: Optional[str] = None,
    data_to: Optional[str] = None,
    sort_by: Optional[str] = "recent",
    user: dict = Depends(get_current_user)
):
    norm_area = _normalize_labels_area(area)
    verify_sede_permission(user, sede_id, _labels_perm(norm_area, "view"))
    conn = get_db()
    cursor = conn.cursor()

    norm_sort = (sort_by or "recent").strip().lower()
    if norm_sort not in ("recent", "scadenza_asc", "scadenza_attive"):
        norm_sort = "recent"

    # Query su haccp_lotti con fallback su etichette legacy (lotto_id IS NULL)
    query = """
        SELECT l.id as lotto_id, l.sede_id, COALESCE(l.area, 'cucina') as area,
               l.lotto_interno, l.lotto_originale,
               l.prodotto, l.preparato_da, l.data_preparazione, l.data_scadenza,
               l.durata_ore, l.numero_pezzi, l.larghezza_mm, l.altezza_mm,
               COALESCE(l.avviso_scadenza, 0) as avviso_scadenza,
               COALESCE(l.stato_scadenza, 'ATTIVO') as stato_scadenza,
               l.created_at
        FROM haccp_lotti l
        WHERE l.sede_id = ? AND COALESCE(l.area, 'cucina') = ?
    """
    params: List[Any] = [sede_id, norm_area]

    if search:
        s = f"%{search.strip().upper()}%"
        query += " AND (UPPER(l.lotto_interno) LIKE ? OR UPPER(l.lotto_originale) LIKE ? OR UPPER(l.prodotto) LIKE ? OR UPPER(l.preparato_da) LIKE ?)"
        params.extend([s, s, s, s])
    if lotto_interno:
        query += " AND UPPER(l.lotto_interno) LIKE ?"
        params.append(f"%{lotto_interno.strip().upper()}%")
    if lotto_originale:
        query += " AND UPPER(l.lotto_originale) LIKE ?"
        params.append(f"%{lotto_originale.strip().upper()}%")
    if prodotto:
        query += " AND UPPER(l.prodotto) LIKE ?"
        params.append(f"%{prodotto.strip().upper()}%")
    if data_from:
        query += " AND l.data_preparazione >= ?"
        params.append(data_from)
    if data_to:
        query += " AND l.data_preparazione <= ?"
        params.append(data_to + " 23:59:59")
    if norm_sort == "scadenza_attive":
        query += " AND COALESCE(l.stato_scadenza, 'ATTIVO') NOT IN ('CONSUMATO', 'RINNOVATO')"

    if norm_sort == "scadenza_attive":
        query += " ORDER BY REPLACE(COALESCE(l.data_scadenza, '9999-12-31 23:59'), 'T', ' ') ASC, l.id ASC LIMIT ?"
    elif norm_sort == "scadenza_asc":
        query += " ORDER BY CASE WHEN COALESCE(l.stato_scadenza, 'ATTIVO') IN ('CONSUMATO', 'RINNOVATO') THEN 1 ELSE 0 END ASC, REPLACE(COALESCE(l.data_scadenza, '9999-12-31 23:59'), 'T', ' ') ASC, l.id ASC LIMIT ?"
    else:
        query += " ORDER BY l.id DESC LIMIT ?"
    params.append(limit)
    cursor.execute(query, params)
    lotti = [dict(r) for r in cursor.fetchall()]

    # Recupera tutti i singoli pezzi dei lotti in una sola query indicizzata (elimina N+1)
    pieces_by_lot: Dict[int, List[Dict[str, Any]]] = {}
    if lotti:
        lot_ids = [lot["lotto_id"] for lot in lotti]
        ph = ",".join(["?"] * len(lot_ids))
        cursor.execute(f"""
            SELECT id, lotto_id, numero_pezzo, numero_pezzi, lotto_interno, lotto_originale,
                   prodotto, preparato_da, data_preparazione, data_scadenza,
                   COALESCE(avviso_scadenza, 0) as avviso_scadenza,
                   COALESCE(stato_scadenza, 'ATTIVO') as stato_scadenza
            FROM haccp_etichette
            WHERE lotto_id IN ({ph})
            ORDER BY lotto_id ASC, numero_pezzo ASC
        """, lot_ids)
        for pr in cursor.fetchall():
            pd = dict(pr)
            lid = pd.pop("lotto_id")
            pd["pezzo_label"] = f"Pezzo {pd['numero_pezzo']} di {pd['numero_pezzi']}"
            pieces_by_lot.setdefault(lid, []).append(pd)

    for lot in lotti:
        lot["prodotto_nome"] = lot["prodotto"]
        lot["formato_larghezza_mm"] = lot["larghezza_mm"]
        lot["formato_altezza_mm"] = lot["altezza_mm"]
        lot["pezzi"] = pieces_by_lot.get(lot["lotto_id"], [])

    # Recupera eventuali etichette pre-aggiornamento (compatibilità garantita)
    cursor.execute("""
        SELECT id, sede_id, COALESCE(area, 'cucina') as area,
               prodotto, preparato_da, data_preparazione, data_scadenza,
               durata_ore, larghezza_mm, altezza_mm, COALESCE(lotto_originale, 'LEGACY') as lotto_originale,
               COALESCE(lotto_interno, 'PREC-000000') as lotto_interno,
               COALESCE(numero_pezzi, 1) as numero_pezzi, COALESCE(numero_pezzo, 1) as numero_pezzo,
               COALESCE(avviso_scadenza, 0) as avviso_scadenza,
               COALESCE(stato_scadenza, 'ATTIVO') as stato_scadenza,
               created_at
        FROM haccp_etichette
        WHERE sede_id = ? AND COALESCE(area, 'cucina') = ? AND (lotto_id IS NULL OR lotto_id = 0)
        ORDER BY id DESC LIMIT 50
    """, (sede_id, norm_area))
    legacy_rows = []
    for r in cursor.fetchall():
        d = dict(r)
        d["prodotto_nome"] = d["prodotto"]
        d["formato_larghezza_mm"] = d["larghezza_mm"]
        d["formato_altezza_mm"] = d["altezza_mm"]
        d["lotto_id"] = None
        d["pezzo_label"] = f"Pezzo 1 di 1"
        d["pezzi"] = [{
            "id": d["id"],
            "numero_pezzo": 1,
            "numero_pezzi": 1,
            "lotto_interno": d["lotto_interno"],
            "lotto_originale": d["lotto_originale"],
            "prodotto": d["prodotto"],
            "preparato_da": d["preparato_da"],
            "data_preparazione": d["data_preparazione"],
            "data_scadenza": d["data_scadenza"],
            "avviso_scadenza": d.get("avviso_scadenza", 0),
            "stato_scadenza": d.get("stato_scadenza", "ATTIVO"),
            "pezzo_label": "Pezzo 1 di 1"
        }]
        legacy_rows.append(d)

    conn.close()
    if norm_sort == "scadenza_attive":
        legacy_rows = [r for r in legacy_rows if (r.get("stato_scadenza") or "ATTIVO") not in ("CONSUMATO", "RINNOVATO")]
    combined = lotti + legacy_rows
    if norm_sort in ("scadenza_asc", "scadenza_attive"):
        combined.sort(key=lambda r: (
            1 if (r.get("stato_scadenza") or "ATTIVO") in ("CONSUMATO", "RINNOVATO") else 0,
            str(r.get("data_scadenza") or "9999-12-31 23:59").replace("T", " "),
            r.get("lotto_id") or r.get("id") or 0
        ))
    return {"lotti": lotti, "labels": combined, "legacy": legacy_rows, "count": len(combined), "sort_by": norm_sort, "area": norm_area}

@router.get("/labels/{label_id}/reprint")
def get_label_for_reprint(label_id: int, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM haccp_etichette WHERE id = ?", (label_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Etichetta non trovata.")
    lbl = dict(row)
    norm_area = _normalize_labels_area(lbl.get("area"))
    verify_sede_permission(user, lbl["sede_id"], _labels_perm(norm_area, "print"))
    lbl["area"] = norm_area
    lbl["prodotto_nome"] = lbl.get("prodotto")
    lbl["formato_larghezza_mm"] = lbl.get("larghezza_mm", 50)
    lbl["formato_altezza_mm"] = lbl.get("altezza_mm", 40)
    lbl["numero_pezzo"] = lbl.get("numero_pezzo", 1)
    lbl["numero_pezzi"] = lbl.get("numero_pezzi", 1)
    lbl["lotto_interno"] = lbl.get("lotto_interno", "N.D.")
    lbl["lotto_originale"] = lbl.get("lotto_originale", "N.D.")
    lbl["pezzo_label"] = f"Pezzo {lbl['numero_pezzo']} di {lbl['numero_pezzi']}"
    return {"label": lbl}

@router.get("/labels/lots/{lot_id}/reprint")
def get_lot_for_reprint(lot_id: int, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM haccp_lotti WHERE id = ?", (lot_id,))
    lot_row = cursor.fetchone()
    if not lot_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Lotto non trovato.")
    lot = dict(lot_row)
    norm_area = _normalize_labels_area(lot.get("area"))
    verify_sede_permission(user, lot["sede_id"], _labels_perm(norm_area, "print"))

    cursor.execute("SELECT * FROM haccp_etichette WHERE lotto_id = ? ORDER BY numero_pezzo ASC", (lot_id,))
    labels = []
    for r in cursor.fetchall():
        d = dict(r)
        d["area"] = norm_area
        d["prodotto_nome"] = d["prodotto"]
        d["formato_larghezza_mm"] = d.get("larghezza_mm", 50)
        d["formato_altezza_mm"] = d.get("altezza_mm", 40)
        d["pezzo_label"] = f"Pezzo {d.get('numero_pezzo', 1)} di {d.get('numero_pezzi', 1)}"
        labels.append(d)

    conn.close()
    lot["area"] = norm_area
    lot["prodotto_nome"] = lot["prodotto"]
    return {"lot": lot, "labels": labels, "count": len(labels)}

@router.get("/labels/expiring")
def get_expiring_labels(
    sede_id: int = Query(...),
    area: Optional[str] = Query(None),
    user: dict = Depends(get_current_user)
):
    """
    Restituisce i lotti con avviso scadenza attivo in scadenza oggi o già scaduti.
    Se area è specificata ('cucina' o 'pizzeria'), filtra per quel reparto;
    altrimenti include tutti i reparti etichette per cui l'utente ha permesso.
    """
    if area is not None and area.strip():
        norm_area = _normalize_labels_area(area)
        if not (
            user_has_permission(user, sede_id, _labels_perm(norm_area, "view"))
            or user_has_permission(user, sede_id, _labels_perm(norm_area, "create"))
        ):
            raise HTTPException(status_code=403, detail=f"Permesso non accordato per consultare gli avvisi etichette ({norm_area}).")
        allowed_areas = [norm_area]
    else:
        allowed_areas = []
        for a in ("cucina", "pizzeria"):
            if (
                user_has_permission(user, sede_id, _labels_perm(a, "view"))
                or user_has_permission(user, sede_id, _labels_perm(a, "create"))
            ):
                allowed_areas.append(a)
        if not allowed_areas:
            raise HTTPException(status_code=403, detail="Permesso non accordato per consultare gli avvisi scadenza etichette.")

    conn = get_db()
    cursor = conn.cursor()
    placeholders = ",".join(["?"] * len(allowed_areas))
    cursor.execute(f"""
        SELECT id as lotto_id, sede_id, COALESCE(area, 'cucina') as area,
               lotto_interno, lotto_originale, prodotto, prodotto_id,
               preparato_da, data_preparazione, data_scadenza, durata_ore,
               numero_pezzi, larghezza_mm, altezza_mm, avviso_scadenza, stato_scadenza, created_at
        FROM haccp_lotti
        WHERE sede_id = ? AND avviso_scadenza = 1 AND stato_scadenza = 'ATTIVO'
          AND COALESCE(area, 'cucina') IN ({placeholders})
        ORDER BY data_scadenza ASC, id ASC
    """, [sede_id] + allowed_areas)
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()

    now = get_italy_now()
    today = now.date()
    expiring = []

    for r in rows:
        scad_str = (r.get("data_scadenza") or "").replace("T", " ")
        try:
            if len(scad_str) >= 16:
                dt_scad = datetime.strptime(scad_str[:16], "%Y-%m-%d %H:%M")
            else:
                dt_scad = datetime.strptime(scad_str[:10], "%Y-%m-%d")
        except Exception:
            continue

        scad_date = dt_scad.date()
        is_today = (scad_date == today)
        is_past = (now > dt_scad)

        if is_today or is_past:
            if is_past and not is_today:
                delta = now - dt_scad
                txt_scad = HaccpService.format_time_elapsed(delta)
                stato_txt = f"SCADUTO DA {txt_scad.upper()} ({dt_scad.strftime('%d/%m/%Y %H:%M')})"
                urgenza = "danger"
            elif is_past and is_today:
                delta = now - dt_scad
                txt_scad = HaccpService.format_time_elapsed(delta)
                stato_txt = f"SCADUTO OGGI da {txt_scad} (ore {dt_scad.strftime('%H:%M')})"
                urgenza = "danger"
            else:
                delta = dt_scad - now
                txt_mancano = HaccpService.format_time_elapsed(delta)
                stato_txt = f"SCADE OGGI alle {dt_scad.strftime('%H:%M')} (tra {txt_mancano})"
                urgenza = "warning"

            r["area"] = _normalize_labels_area(r.get("area"))
            r["is_today"] = is_today
            r["is_past"] = is_past
            r["stato_txt"] = stato_txt
            r["urgenza"] = urgenza
            r["scadenza_formatted"] = dt_scad.strftime("%d/%m/%Y %H:%M")
            expiring.append(r)

    return {"expiring": expiring, "count": len(expiring), "sede_id": sede_id, "areas": allowed_areas}

@router.post("/labels/lots/{lot_id}/consume")
def mark_lot_consumed(lot_id: int, user: dict = Depends(get_current_user)):
    """
    Segna un lotto (e le relative etichette) come 'CONSUMATO', spegnendo l'avviso e il banner.
    """
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, sede_id, lotto_interno, prodotto, COALESCE(area, 'cucina') as area FROM haccp_lotti WHERE id = ?", (lot_id,))
    lot = cursor.fetchone()
    if not lot:
        conn.close()
        raise HTTPException(status_code=404, detail="Lotto non trovato.")

    norm_area = _normalize_labels_area(lot["area"])
    verify_sede_permission(user, lot["sede_id"], _labels_perm(norm_area, "create"))
    cursor.execute("UPDATE haccp_lotti SET stato_scadenza = 'CONSUMATO' WHERE id = ?", (lot_id,))
    cursor.execute("UPDATE haccp_etichette SET stato_scadenza = 'CONSUMATO' WHERE lotto_id = ?", (lot_id,))
    conn.commit()
    conn.close()
    return {
        "success": True,
        "lot_id": lot_id,
        "area": norm_area,
        "lotto_interno": lot["lotto_interno"],
        "message": f"Lotto {lot['lotto_interno']} ({lot['prodotto']}) contrassegnato come consumato/smaltito."
    }

class RenewLotRequest(BaseModel):
    preparato_da: Optional[str] = None
    numero_pezzi: Optional[int] = Field(default=None, ge=1)
    data_preparazione: Optional[str] = None
    data_scadenza: Optional[str] = None

@router.post("/labels/lots/{lot_id}/renew")
def renew_expiring_lot(
    lot_id: int,
    req: Optional[RenewLotRequest] = None,
    user: dict = Depends(get_current_user)
):
    """
    Rinnova automaticamente un'etichetta/lotto in scadenza spostando la scadenza in avanti
    delle stesse ore (durata_ore) impostate sulla prima etichetta, chiude l'avviso precedente
    come 'RINNOVATO' e restituisce le nuove etichette pronte per la stampa immediata.
    """
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM haccp_lotti WHERE id = ?", (lot_id,))
    orig_row = cursor.fetchone()
    if not orig_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Lotto originale non trovato.")

    orig = dict(orig_row)
    sede_id = orig["sede_id"]
    norm_area = _normalize_labels_area(orig.get("area"))
    verify_sede_permission(user, sede_id, _labels_perm(norm_area, "create"))

    durata_ore = int(orig.get("durata_ore") or 48)
    if durata_ore < 1:
        durata_ore = 48

    now_it = get_italy_now()
    orig_scad_str = str(orig.get("data_scadenza") or "").replace("T", " ").strip()
    orig_scad_dt = None
    try:
        if len(orig_scad_str) >= 16:
            orig_scad_dt = datetime.strptime(orig_scad_str[:16], "%Y-%m-%d %H:%M")
        elif len(orig_scad_str) >= 10:
            orig_scad_dt = datetime.strptime(orig_scad_str[:10], "%Y-%m-%d")
    except Exception:
        orig_scad_dt = None

    new_dt_prep = (req.data_preparazione.strip() if req and req.data_preparazione else None)
    if not new_dt_prep:
        new_dt_prep = now_it.strftime("%Y-%m-%dT%H:%M")

    new_dt_scad = (req.data_scadenza.strip() if req and req.data_scadenza else None)
    if not new_dt_scad:
        base_dt = orig_scad_dt if (orig_scad_dt and orig_scad_dt > now_it) else now_it
        new_dt_scad = (base_dt + timedelta(hours=durata_ore)).strftime("%Y-%m-%dT%H:%M")

    preparato_da = (
        req.preparato_da.strip()
        if req and req.preparato_da and req.preparato_da.strip()
        else (user.get("full_name") or user.get("nome_completo") or user.get("username") or orig.get("preparato_da") or "Operatore")
    )
    num_pezzi = int(req.numero_pezzi) if (req and req.numero_pezzi and req.numero_pezzi >= 1) else int(orig.get("numero_pezzi") or 1)
    w_mm = int(orig.get("larghezza_mm") or 50)
    h_mm = int(orig.get("altezza_mm") or 40)
    prod_name = orig.get("prodotto") or "Prodotto Alimentare"
    prod_id = orig.get("prodotto_id")
    lotto_orig = orig.get("lotto_originale") or "ORIGINALE"

    # 1. Segna il lotto precedente come RINNOVATO spegnendo il relativo avviso
    cursor.execute("UPDATE haccp_lotti SET stato_scadenza = 'RINNOVATO' WHERE id = ?", (lot_id,))
    cursor.execute("UPDATE haccp_etichette SET stato_scadenza = 'RINNOVATO' WHERE lotto_id = ?", (lot_id,))

    # 2. Crea il nuovo lotto rinnovato con nuovo progressivo interno e scadenza spostata in avanti di durata_ore
    new_lotto_interno = HaccpService.generate_next_lotto_interno(conn, sede_id)
    cursor.execute("""
        INSERT INTO haccp_lotti (
            sede_id, lotto_interno, lotto_originale, prodotto, prodotto_id,
            preparato_da, data_preparazione, data_scadenza, durata_ore,
            numero_pezzi, larghezza_mm, altezza_mm, idempotency_key,
            avviso_scadenza, stato_scadenza, area
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 'ATTIVO', ?)
    """, (
        sede_id, new_lotto_interno, lotto_orig, prod_name, prod_id,
        preparato_da, new_dt_prep, new_dt_scad, durata_ore,
        num_pezzi, w_mm, h_mm, norm_area
    ))
    new_lot_id = cursor.lastrowid

    new_labels = []
    for pezzo_num in range(1, num_pezzi + 1):
        cursor.execute("""
            INSERT INTO haccp_etichette (
                sede_id, prodotto, preparato_da, data_preparazione,
                data_scadenza, durata_ore, larghezza_mm, altezza_mm,
                lotto_originale, lotto_interno, numero_pezzi, numero_pezzo, lotto_id,
                avviso_scadenza, stato_scadenza, area
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'ATTIVO', ?)
        """, (
            sede_id, prod_name, preparato_da, new_dt_prep, new_dt_scad,
            durata_ore, w_mm, h_mm, lotto_orig, new_lotto_interno,
            num_pezzi, pezzo_num, new_lot_id, norm_area
        ))
        lbl_id = cursor.lastrowid
        new_labels.append({
            "id": lbl_id,
            "lotto_id": new_lot_id,
            "sede_id": sede_id,
            "area": norm_area,
            "prodotto": prod_name,
            "prodotto_nome": prod_name,
            "preparato_da": preparato_da,
            "data_preparazione": new_dt_prep,
            "data_scadenza": new_dt_scad,
            "durata_ore": durata_ore,
            "larghezza_mm": w_mm,
            "altezza_mm": h_mm,
            "formato_larghezza_mm": w_mm,
            "formato_altezza_mm": h_mm,
            "lotto_originale": lotto_orig,
            "lotto_interno": new_lotto_interno,
            "numero_pezzo": pezzo_num,
            "numero_pezzi": num_pezzi,
            "avviso_scadenza": True,
            "stato_scadenza": "ATTIVO",
            "pezzo_label": f"Pezzo {pezzo_num} di {num_pezzi}"
        })

    conn.commit()
    conn.close()
    return {
        "success": True,
        "old_lot_id": lot_id,
        "lot_id": new_lot_id,
        "area": norm_area,
        "lotto_interno": new_lotto_interno,
        "prodotto": prod_name,
        "durata_ore": durata_ore,
        "data_preparazione": new_dt_prep,
        "data_scadenza": new_dt_scad,
        "numero_pezzi": num_pezzi,
        "labels": new_labels,
        "message": f"Etichetta '{prod_name}' rinnovata (+{durata_ore} ore) → Lotto {new_lotto_interno}."
    }

@router.delete("/labels/lots/{lot_id}")
def delete_label_lot(lot_id: int, user: dict = Depends(get_current_user)):
    """Elimina definitivamente un lotto registrato e tutte le relative etichette dallo storico."""
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, sede_id, lotto_interno, prodotto, COALESCE(area, 'cucina') as area FROM haccp_lotti WHERE id = ?", (lot_id,))
    lot = cursor.fetchone()
    if not lot:
        conn.close()
        raise HTTPException(status_code=404, detail="Lotto/etichetta non trovato nello storico.")

    norm_area = _normalize_labels_area(lot["area"])
    verify_sede_permission(user, lot["sede_id"], _labels_perm(norm_area, "create"))
    cursor.execute("DELETE FROM haccp_etichette WHERE lotto_id = ?", (lot_id,))
    cursor.execute("DELETE FROM haccp_lotti WHERE id = ?", (lot_id,))
    conn.commit()
    conn.close()
    return {
        "success": True,
        "lot_id": lot_id,
        "area": norm_area,
        "lotto_interno": lot["lotto_interno"],
        "message": f"Etichetta / Lotto {lot['lotto_interno']} ({lot['prodotto']}) eliminato dallo storico."
    }

@router.delete("/labels/{label_id}")
def delete_single_label(label_id: int, user: dict = Depends(get_current_user)):
    """Elimina una singola etichetta dallo storico (inclusi record legacy senza lotto_id)."""
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, sede_id, lotto_id, prodotto, lotto_interno, COALESCE(area, 'cucina') as area FROM haccp_etichette WHERE id = ?", (label_id,))
    lbl = cursor.fetchone()
    if not lbl:
        conn.close()
        raise HTTPException(status_code=404, detail="Etichetta non trovata nello storico.")

    norm_area = _normalize_labels_area(lbl["area"])
    verify_sede_permission(user, lbl["sede_id"], _labels_perm(norm_area, "create"))
    lot_id = lbl["lotto_id"]
    cursor.execute("DELETE FROM haccp_etichette WHERE id = ?", (label_id,))

    if lot_id:
        cursor.execute("SELECT COUNT(*) FROM haccp_etichette WHERE lotto_id = ?", (lot_id,))
        remaining = cursor.fetchone()[0]
        if remaining == 0:
            cursor.execute("DELETE FROM haccp_lotti WHERE id = ?", (lot_id,))
        else:
            cursor.execute("UPDATE haccp_lotti SET numero_pezzi = ? WHERE id = ?", (remaining, lot_id))

    conn.commit()
    conn.close()
    return {
        "success": True,
        "label_id": label_id,
        "area": norm_area,
        "message": f"Etichetta '{lbl['prodotto']}' eliminata dallo storico."
    }


# ========================================================
# 2. HACCP - TEMPERATURE FRIGORIFERI (CUCINA & BAR - MODIFICA NOME & TEMPERATURA MANTENENDO ID)
# ========================================================
def _normalize_temp_area(area: Optional[str]) -> str:
    a = (area or "cucina").strip().lower()
    return "bar" if a == "bar" else "cucina"

def _temp_perm(area: str, action: str) -> str:
    return f"haccp.bar.temp.{action}" if area == "bar" else f"haccp.temp.{action}"

class FridgeCreate(BaseModel):
    sede_id: int
    nome: Optional[str] = None
    nome_frigorifero: Optional[str] = None
    area: Optional[str] = "cucina" # 'cucina' | 'bar'
    temperatura_target: Optional[float] = None
    temperatura_min: Optional[float] = None
    temperatura_minima: Optional[float] = None
    temperatura_max: Optional[float] = None
    temperatura_massima: Optional[float] = None

class FridgeUpdate(BaseModel):
    nome: Optional[str] = None
    nome_frigorifero: Optional[str] = None
    temperatura_target: Optional[float] = None
    temperatura_min: Optional[float] = None
    temperatura_minima: Optional[float] = None
    temperatura_max: Optional[float] = None
    temperatura_massima: Optional[float] = None
    is_active: Optional[bool] = None

class TempRecordCreate(BaseModel):
    sede_id: int
    frigorifero_id: int
    data_controllo: Optional[str] = None # YYYY-MM-DD
    ora_controllo: Optional[str] = None # HH:MM
    data_ora: Optional[str] = None
    temperatura: float
    operatore: str
    esito: str # 'CONFORME' o 'NON_CONFORME'
    azione_correttiva: Optional[str] = ""

@router.get("/temperature/fridges")
def list_fridges(
    sede_id: int = Query(...),
    area: str = Query("cucina"),
    include_inactive: bool = False,
    user: dict = Depends(get_current_user)
):
    norm_area = _normalize_temp_area(area)
    if not (
        user_has_permission(user, sede_id, _temp_perm(norm_area, "view"))
        or user_has_permission(user, sede_id, _temp_perm(norm_area, "record"))
        or user_has_permission(user, sede_id, _temp_perm(norm_area, "bulk_record"))
        or user_has_permission(user, sede_id, _temp_perm(norm_area, "manage"))
    ):
        raise HTTPException(status_code=403, detail=f"Permesso non accordato per visualizzare i frigoriferi ({norm_area}).")

    conn = get_db()
    cursor = conn.cursor()
    q = "SELECT * FROM haccp_frigoriferi WHERE sede_id = ? AND COALESCE(area, 'cucina') = ?"
    if not include_inactive:
        q += " AND is_active = 1"
    q += " ORDER BY ordine ASC, nome ASC"
    cursor.execute(q, (sede_id, norm_area))
    fridges = []
    for r in cursor.fetchall():
        f = dict(r)
        f["area"] = f.get("area") or "cucina"
        f["nome_frigorifero"] = f["nome"]
        
        t_target = f.get("temperatura_target")
        t_min = f.get("temperatura_min")
        t_max = f.get("temperatura_max")
        
        if t_target is None:
            t_target = t_max if t_max is not None else 4.0
        if t_min is None:
            t_min = 0.0 if t_target > 0 else (t_target - 6.0)
        if t_max is None:
            t_max = t_target
            
        f["temperatura_target"] = t_target
        f["temperatura_minima"] = t_min
        f["temperatura_massima"] = t_max
        f["temperatura_min"] = t_min
        f["temperatura_max"] = t_max

        # Ultimo controllo registrato
        cursor.execute("""
            SELECT data_controllo, ora_controllo, temperatura, esito, operatore, azione_correttiva
            FROM haccp_temperature
            WHERE frigorifero_id = ?
            ORDER BY data_controllo DESC, ora_controllo DESC, id DESC
            LIMIT 1
        """, (f["id"],))
        last = cursor.fetchone()
        if last:
            last_dict = dict(last)
            f["ultimo_controllo"] = last_dict
            f["ultima_temperatura"] = last_dict["temperatura"]
            f["ultimo_esito"] = last_dict["esito"]
            f["ultimo_operatore"] = last_dict["operatore"]
            f["ultima_data"] = f"{last_dict['data_controllo']} {last_dict['ora_controllo']}"
        else:
            f["ultimo_controllo"] = None
            f["ultima_temperatura"] = None
            f["ultimo_esito"] = None
            f["ultimo_operatore"] = None
            f["ultima_data"] = None

        fridges.append(f)
    conn.close()
    return {"fridges": fridges, "area": norm_area, "count": len(fridges)}

@router.post("/temperature/fridges")
def add_fridge(req: FridgeCreate, user: dict = Depends(get_current_user)):
    norm_area = _normalize_temp_area(req.area)
    verify_sede_permission(user, req.sede_id, _temp_perm(norm_area, "manage"))
    f_name = (req.nome_frigorifero or req.nome or "Frigo").strip()
    
    t_target = req.temperatura_target
    t_min = req.temperatura_minima if req.temperatura_minima is not None else req.temperatura_min
    t_max = req.temperatura_massima if req.temperatura_massima is not None else req.temperatura_max

    if t_target is None:
        if t_max is not None:
            t_target = t_max
        else:
            t_target = 4.0

    if t_max is None:
        t_max = t_target
    if t_min is None:
        t_min = 0.0 if t_target > 0 else (t_target - 6.0)

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO haccp_frigoriferi (sede_id, nome, area, temperatura_target, temperatura_min, temperatura_max)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (req.sede_id, f_name, norm_area, t_target, t_min, t_max))
    f_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return {"success": True, "id": f_id, "area": norm_area, "message": f"Frigorifero '{f_name}' aggiunto con temperatura di controllo a {t_target}°C."}

@router.put("/temperature/fridges/{fridge_id}")
def update_fridge(fridge_id: int, req: FridgeUpdate, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM haccp_frigoriferi WHERE id = ?", (fridge_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Frigorifero non trovato.")
    current = dict(row)
    norm_area = _normalize_temp_area(current.get("area"))
    verify_sede_permission(user, current["sede_id"], _temp_perm(norm_area, "manage"))

    new_name = (req.nome_frigorifero or req.nome or current["nome"]).strip()
    new_target = req.temperatura_target if req.temperatura_target is not None else current.get("temperatura_target")
    new_tmin = req.temperatura_minima if req.temperatura_minima is not None else (req.temperatura_min if req.temperatura_min is not None else current["temperatura_min"])
    new_tmax = req.temperatura_massima if req.temperatura_massima is not None else (req.temperatura_max if req.temperatura_max is not None else current["temperatura_max"])

    if req.temperatura_target is not None:
        new_target = req.temperatura_target
        if req.temperatura_max is None and req.temperatura_massima is None:
            new_tmax = new_target
        if req.temperatura_min is None and req.temperatura_minima is None:
            new_tmin = 0.0 if new_target > 0 else (new_target - 6.0)
    elif new_target is None:
        new_target = new_tmax

    new_active = (1 if req.is_active else 0) if req.is_active is not None else current["is_active"]

    # Mantiene lo stesso identico ID, così tutti i controlli storici restano associati all'attrezzatura
    cursor.execute("""
        UPDATE haccp_frigoriferi
        SET nome = ?, temperatura_target = ?, temperatura_min = ?, temperatura_max = ?, is_active = ?
        WHERE id = ?
    """, (new_name, new_target, new_tmin, new_tmax, new_active, fridge_id))
    conn.commit()
    conn.close()
    return {
        "success": True,
        "id": fridge_id,
        "fridge_id": fridge_id,
        "area": norm_area,
        "nome": new_name,
        "temperatura_target": new_target,
        "temperatura_min": new_tmin,
        "temperatura_max": new_tmax,
        "message": f"Frigorifero '{new_name}' aggiornato (Controllo impostato a {new_target}°C)."
    }

@router.post("/temperature/record")
def record_temperature(req: TempRecordCreate, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT sede_id, area FROM haccp_frigoriferi WHERE id = ?", (req.frigorifero_id,))
    fr_row = cursor.fetchone()
    if not fr_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Frigorifero non trovato.")
    norm_area = _normalize_temp_area(fr_row["area"])
    verify_sede_permission(user, req.sede_id, _temp_perm(norm_area, "record"))

    esito_clean = req.esito.upper().strip()
    if esito_clean not in ("CONFORME", "NON_CONFORME"):
        conn.close()
        raise HTTPException(status_code=400, detail="Esito non valido. Utilizzare CONFORME o NON_CONFORME.")

    if esito_clean == "NON_CONFORME" and not req.azione_correttiva:
        conn.close()
        raise HTTPException(
            status_code=400,
            detail="In caso di Non Conformità (NC) è obbligatorio specificare l'azione correttiva intrapresa."
        )

    now = datetime.now()
    d_ctrl = req.data_controllo or now.strftime("%Y-%m-%d")
    o_ctrl = req.ora_controllo or now.strftime("%H:%M")

    cursor.execute("""
        INSERT INTO haccp_temperature (
            sede_id, frigorifero_id, data_controllo, ora_controllo,
            temperatura, operatore, esito, azione_correttiva
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        req.sede_id, req.frigorifero_id, d_ctrl, o_ctrl,
        req.temperatura, req.operatore.strip(), esito_clean,
        req.azione_correttiva.strip() if req.azione_correttiva else None
    ))
    r_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return {
        "success": True,
        "id": r_id,
        "message": "Registrazione controllo temperatura memorizzata correttamente."
    }

class BulkTemperatureRecordRequest(BaseModel):
    sede_id: int
    area: Optional[str] = "cucina"  # 'cucina' | 'bar'
    operatore: Optional[str] = None


@router.post("/temperature/bulk-record")
def bulk_record_temperatures(req: BulkTemperatureRecordRequest, user: dict = Depends(get_current_user)):
    """
    Registrazione cumulativa rapida di tutte le temperature frigoriferi attivi
    per una specifica area ('cucina' o 'bar') della sede selezionata.
    Disponibile solo agli utenti con permesso dedicato:
    - Cucina: haccp.temp.bulk_record
    - Bar:    haccp.bar.temp.bulk_record
    """
    norm_area = _normalize_temp_area(req.area)
    verify_sede_permission(user, req.sede_id, _temp_perm(norm_area, "bulk_record"))

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, nome, temperatura_target, temperatura_min, temperatura_max
        FROM haccp_frigoriferi
        WHERE sede_id = ? AND is_active = 1 AND COALESCE(area, 'cucina') = ?
        ORDER BY ordine ASC, id ASC
    """, (req.sede_id, norm_area))
    frigos = cursor.fetchall()
    if not frigos:
        conn.close()
        raise HTTPException(status_code=400, detail=f"Nessun frigorifero attivo configurato per l'area {norm_area}.")

    now_it = get_italy_now()
    today_str = now_it.strftime("%Y-%m-%d")
    now_time_str = now_it.strftime("%H:%M")

    operatore_custom = (req.operatore or "").strip()
    operatore_str = operatore_custom or user.get("nome_completo") or user.get("full_name") or user.get("username") or "Operatore"

    for fr in frigos:
        fr_dict = dict(fr)
        t_target = fr_dict.get("temperatura_target")
        if t_target is not None:
            t_val = round(float(t_target), 1)
        else:
            t_max = fr_dict.get("temperatura_max")
            t_val = round(float(t_max), 1) if t_max is not None else 4.0

        cursor.execute("""
            INSERT INTO haccp_temperature (
                sede_id, frigorifero_id, data_controllo, ora_controllo,
                temperatura, operatore, esito, azione_correttiva
            ) VALUES (?, ?, ?, ?, ?, ?, 'CONFORME', NULL)
        """, (req.sede_id, fr_dict["id"], today_str, now_time_str, t_val, operatore_str))

    conn.commit()
    conn.close()

    area_label = "Bar" if norm_area == "bar" else "Cucina"
    return {
        "success": True,
        "area": norm_area,
        "count": len(frigos),
        "operatore": operatore_str,
        "message": f"Registrate tutte le {len(frigos)} temperature frigoriferi {area_label} come conformi ({operatore_str})."
    }


@router.get("/temperature/history")
def get_temperature_history(
    sede_id: int = Query(...),
    area: str = Query("cucina"),
    frigorifero_id: Optional[int] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    user: dict = Depends(get_current_user)
):
    norm_area = _normalize_temp_area(area)
    if not (
        user_has_permission(user, sede_id, _temp_perm(norm_area, "view"))
        or user_has_permission(user, sede_id, _temp_perm(norm_area, "record"))
        or user_has_permission(user, sede_id, _temp_perm(norm_area, "bulk_record"))
        or user_has_permission(user, sede_id, _temp_perm(norm_area, "manage"))
    ):
        raise HTTPException(status_code=403, detail=f"Permesso non accordato per consultare lo storico temperature ({norm_area}).")
    conn = get_db()
    cursor = conn.cursor()
    query = """
        SELECT t.*, f.nome as frigorifero_nome, f.nome as nome_frigorifero,
               COALESCE(f.area, 'cucina') as area,
               (t.data_controllo || ' ' || t.ora_controllo) as data_ora
        FROM haccp_temperature t
        JOIN haccp_frigoriferi f ON t.frigorifero_id = f.id
        WHERE t.sede_id = ? AND COALESCE(f.area, 'cucina') = ?
    """
    params: List[Any] = [sede_id, norm_area]
    if frigorifero_id:
        query += " AND t.frigorifero_id = ?"
        params.append(frigorifero_id)
    if date_from:
        query += " AND t.data_controllo >= ?"
        params.append(date_from)
    if date_to:
        query += " AND t.data_controllo <= ?"
        params.append(date_to)

    query += " ORDER BY t.data_controllo DESC, t.ora_controllo DESC, t.id DESC LIMIT 100"
    cursor.execute(query, params)
    history = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return {"records": history, "history": history, "area": norm_area, "count": len(history)}

# ========================================================
# 3. HACCP - CAMBIO OLIO FRIGGITRICI
# ========================================================
class FryerCreate(BaseModel):
    sede_id: int
    nome: Optional[str] = None
    nome_friggitrice: Optional[str] = None

class FryerUpdate(BaseModel):
    nome: Optional[str] = None
    nome_friggitrice: Optional[str] = None

class OilChangeCreate(BaseModel):
    sede_id: int
    friggitrice_id: int
    data_cambio: Optional[str] = None # YYYY-MM-DD
    ora_cambio: Optional[str] = None # HH:MM
    operatore: str
    note: Optional[str] = ""

@router.get("/oil/fryers")
def list_fryers(sede_id: int = Query(...), user: dict = Depends(get_current_user)):
    if not (user_has_permission(user, sede_id, "haccp.oil.view") or user_has_permission(user, sede_id, "haccp.oil.record")):
        raise HTTPException(status_code=403, detail="Permesso non accordato per visualizzare le friggitrici.")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM haccp_friggitrici WHERE sede_id = ? AND is_active = 1 ORDER BY id ASC", (sede_id,))
    fryers = []
    now_date = datetime.now().date()
    for r in cursor.fetchall():
        fryer = dict(r)
        fryer["nome_friggitrice"] = fryer["nome"]
        fryer["codice_identificativo"] = fryer["nome"]
        fryer["capacita_litri"] = 20

        # Ultimo cambio olio
        cursor.execute("""
            SELECT id, data_cambio, ora_cambio, operatore, note
            FROM haccp_cambio_olio
            WHERE friggitrice_id = ?
            ORDER BY data_cambio DESC, ora_cambio DESC, id DESC
            LIMIT 1
        """, (fryer["id"],))
        last_change = cursor.fetchone()
        if last_change:
            l_dict = dict(last_change)
            d_obj = datetime.strptime(l_dict["data_cambio"], "%Y-%m-%d").date()
            giorni_fa = (now_date - d_obj).days
            l_dict["giorni_fa"] = giorni_fa
            fryer["ultimo_cambio"] = l_dict
            fryer["ultimo_cambio_data"] = l_dict["data_cambio"]
            fryer["ultimo_cambio_ora"] = l_dict["ora_cambio"]
            fryer["ultimo_operatore"] = l_dict["operatore"]
            fryer["ultime_note"] = l_dict["note"]
            fryer["giorni_da_ultimo_cambio"] = giorni_fa
        else:
            fryer["ultimo_cambio"] = None
            fryer["ultimo_cambio_data"] = None
            fryer["ultimo_cambio_ora"] = None
            fryer["ultimo_operatore"] = None
            fryer["ultime_note"] = None
            fryer["giorni_da_ultimo_cambio"] = None

        fryers.append(fryer)
    conn.close()
    return {"fryers": fryers, "count": len(fryers)}

@router.post("/oil/fryers")
def add_fryer(req: FryerCreate, user: dict = Depends(get_current_user)):
    verify_sede_permission(user, req.sede_id, "haccp.oil.manage")
    f_name = (req.nome_friggitrice or req.nome or "Friggitrice").strip()
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO haccp_friggitrici (sede_id, nome, is_active)
        VALUES (?, ?, 1)
    """, (req.sede_id, f_name))
    f_id = cursor.lastrowid
    now = datetime.now()
    cursor.execute("""
        INSERT INTO haccp_cambio_olio (sede_id, friggitrice_id, data_cambio, ora_cambio, operatore, note)
        VALUES (?, ?, ?, ?, ?, 'Attivazione iniziale')
    """, (req.sede_id, f_id, now.strftime("%Y-%m-%d"), now.strftime("%H:%M"), user.get("nome_completo") or user.get("username") or "Admin"))
    conn.commit()
    conn.close()
    return {"success": True, "id": f_id, "message": f"'{f_name}' aggiunta con successo."}

@router.put("/oil/fryers/{fryer_id}")
def rename_fryer(fryer_id: int, req: FryerUpdate, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT sede_id FROM haccp_friggitrici WHERE id = ?", (fryer_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Friggitrice non trovata.")
    verify_sede_permission(user, row["sede_id"], "haccp.oil.manage")

    new_name = (req.nome_friggitrice or req.nome or "Friggitrice").strip()
    cursor.execute("UPDATE haccp_friggitrici SET nome = ? WHERE id = ?", (new_name, fryer_id))
    conn.commit()
    conn.close()
    return {"success": True, "message": "Nome friggitrice aggiornato."}

@router.delete("/oil/fryers/{fryer_id}")
def delete_fryer(fryer_id: int, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT sede_id FROM haccp_friggitrici WHERE id = ?", (fryer_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Friggitrice non trovata.")
    verify_sede_permission(user, row["sede_id"], "haccp.oil.manage")
    cursor.execute("UPDATE haccp_friggitrici SET is_active = 0 WHERE id = ?", (fryer_id,))
    conn.commit()
    conn.close()
    return {"success": True, "message": "Friggitrice rimossa con successo."}

@router.post("/oil/record")
def record_oil_change(req: OilChangeCreate, user: dict = Depends(get_current_user)):
    verify_sede_permission(user, req.sede_id, "haccp.oil.record")
    now = datetime.now()
    d_cambio = req.data_cambio or now.strftime("%Y-%m-%d")
    o_cambio = req.ora_cambio or now.strftime("%H:%M")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO haccp_cambio_olio (sede_id, friggitrice_id, data_cambio, ora_cambio, operatore, note)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (req.sede_id, req.friggitrice_id, d_cambio, o_cambio, req.operatore.strip(), req.note.strip() if req.note else None))
    c_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return {"success": True, "id": c_id, "message": "Cambio olio registrato con successo."}

@router.get("/oil/history")
def get_oil_history(
    sede_id: int = Query(...),
    friggitrice_id: Optional[int] = None,
    user: dict = Depends(get_current_user)
):
    verify_sede_permission(user, sede_id, "haccp.oil.view")
    conn = get_db()
    cursor = conn.cursor()
    query = """
        SELECT o.*, f.nome as friggitrice_nome
        FROM haccp_cambio_olio o
        JOIN haccp_friggitrici f ON o.friggitrice_id = f.id
        WHERE o.sede_id = ?
    """
    params: List[Any] = [sede_id]
    if friggitrice_id:
        query += " AND o.friggitrice_id = ?"
        params.append(friggitrice_id)
    query += " ORDER BY o.data_cambio DESC, o.ora_cambio DESC, o.id DESC LIMIT 50"

    cursor.execute(query, params)
    history = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return {"records": history, "history": history, "count": len(history)}

# ========================================================
# 4. HACCP - PULIZIA SETTIMANALE CAPPA
# ========================================================
class HoodCleaningCreate(BaseModel):
    sede_id: int
    settimana_riferimento: Optional[str] = None
    data_pulizia: Optional[str] = None # YYYY-MM-DD
    ora_pulizia: Optional[str] = None # HH:MM
    operatore: str
    note: Optional[str] = ""

@router.get("/hood/status")
def get_hood_status(sede_id: int = Query(...), user: dict = Depends(get_current_user)):
    if not (user_has_permission(user, sede_id, "haccp.hood.view") or user_has_permission(user, sede_id, "haccp.hood.record")):
        raise HTTPException(status_code=403, detail="Permesso non accordato per visualizzare la pulizia cappa.")

    today = datetime.now().date()
    year, week, mon_str, sun_str = HaccpService.get_current_iso_week(today)
    label = HaccpService.format_iso_week_label(year, week, mon_str, sun_str)

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM haccp_pulizia_cappa
        WHERE sede_id = ?
        ORDER BY data_pulizia DESC, ora_pulizia DESC, id DESC
        LIMIT 1
    """, (sede_id,))
    record = cursor.fetchone()
    conn.close()

    rec_dict = dict(record) if record else None
    if rec_dict:
        last_date = _parse_date_only(rec_dict["data_pulizia"])
        deadline_date = last_date + timedelta(days=7)
        is_due, days_late, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=True)
        is_done = not is_due
        next_scad_str = deadline_date.strftime("%Y-%m-%d")
        next_scad_label = deadline_date.strftime("%d/%m/%Y")
    else:
        is_done = False
        is_due = True
        days_late = 0
        overdue_txt = "Prima registrazione da effettuare"
        next_scad_str = None
        next_scad_label = None

    return {
        "anno": year,
        "year": year,
        "settimana_numero": week,
        "week_number": week,
        "week_iso": f"{year}-W{week:02d}",
        "data_inizio": mon_str,
        "data_fine": sun_str,
        "etichetta_settimana": label,
        "prossima_scadenza": next_scad_str,
        "prossima_scadenza_label": next_scad_label,
        "is_overdue": is_due,
        "days_overdue": days_late,
        "overdue_text": overdue_txt,
        "stato": "ESEGUITA" if is_done else "DA_FARE",
        "status": "ESEGUITA" if is_done else "DA_FARE",
        "dettaglio_registrazione": rec_dict,
        "current_record": rec_dict
    }

@router.post("/hood/record")
def record_hood_cleaning(req: HoodCleaningCreate, user: dict = Depends(get_current_user)):
    verify_sede_permission(user, req.sede_id, "haccp.hood.record")
    now = datetime.now()
    d_pulizia = req.data_pulizia or now.strftime("%Y-%m-%d")
    o_pulizia = req.ora_pulizia or now.strftime("%H:%M")

    p_date = datetime.strptime(d_pulizia, "%Y-%m-%d").date()
    year, week, mon_str, sun_str = HaccpService.get_current_iso_week(p_date)

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO haccp_pulizia_cappa (
            sede_id, anno, settimana_numero, data_inizio_settimana,
            data_fine_settimana, data_pulizia, ora_pulizia, operatore, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        req.sede_id, year, week, mon_str, sun_str,
        d_pulizia, o_pulizia, req.operatore.strip(),
        req.note.strip() if req.note else None
    ))
    c_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return {"success": True, "id": c_id, "message": f"Pulizia cappa registrata per la Settimana {week}."}

@router.get("/hood/history")
def get_hood_history(sede_id: int = Query(...), user: dict = Depends(get_current_user)):
    verify_sede_permission(user, sede_id, "haccp.hood.view")
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT *, (anno || '-W' || CASE WHEN settimana_numero < 10 THEN '0' || settimana_numero ELSE '' || settimana_numero END) as settimana_riferimento
        FROM haccp_pulizia_cappa
        WHERE sede_id = ?
        ORDER BY data_pulizia DESC, id DESC LIMIT 52
    """, (sede_id,))
    rows = []
    for r in cursor.fetchall():
        d = dict(r)
        d["etichetta_settimana"] = HaccpService.format_iso_week_label(
            d["anno"], d["settimana_numero"], d["data_inizio_settimana"], d["data_fine_settimana"]
        )
        rows.append(d)
    conn.close()
    return {"records": rows, "history": rows, "count": len(rows)}

# ========================================================
# 5. HACCP - REGISTRI PULIZIE (MURI, VETRI, MAGAZZINO, DISPENSA)
# ========================================================
def _get_cleaning_perm_key(tipo: str) -> str:
    mapping = {
        "muri": "walls",
        "vetri": "windows",
        "magazzino": "warehouse",
        "dispensa": "pantry"
    }
    return mapping.get(tipo, tipo)

class CleaningRecordCreate(BaseModel):
    sede_id: int
    tipo_pulizia: str # 'muri' | 'vetri' | 'magazzino' | 'dispensa'
    data_esecuzione: Optional[str] = None # YYYY-MM-DD
    ora_esecuzione: Optional[str] = None # HH:MM
    operatore: str
    note: Optional[str] = ""

@router.get("/cleaning/status")
def get_cleaning_status(
    sede_id: int = Query(...),
    tipo_pulizia: str = Query(...),
    user: dict = Depends(get_current_user)
):
    perm_key = _get_cleaning_perm_key(tipo_pulizia)
    perm_code = f"haccp.cleaning.{perm_key}.view"
    perm_code_alt = f"haccp.cleaning.{perm_key}.record"
    if not (user_has_permission(user, sede_id, perm_code) or user_has_permission(user, sede_id, perm_code_alt)):
        raise HTTPException(status_code=403, detail=f"Permesso non accordato per visualizzare la pulizia {tipo_pulizia}.")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM haccp_pulizie
        WHERE sede_id = ? AND tipo_pulizia = ?
        ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC
        LIMIT 1
    """, (sede_id, tipo_pulizia))
    last_row = cursor.fetchone()
    conn.close()

    today = datetime.now().date()
    if last_row:
        rec = dict(last_row)
        scadenza_date = _parse_date_only(rec["prossima_scadenza"])
        is_overdue, days_diff, overdue_text = _eval_daily_deadline(scadenza_date, today, feminine=True)
        return {
            "tipo_pulizia": tipo_pulizia,
            "has_record": True,
            "last_record": rec,
            "ultima_data": rec["data_esecuzione"],
            "ultima_ora": rec["ora_esecuzione"],
            "ultimo_operatore": rec["operatore"],
            "giorni_scaduti": days_diff,
            "prossima_scadenza": rec["prossima_scadenza"],
            "is_overdue": is_overdue,
            "due_today": today == scadenza_date,
            "days_overdue": days_diff,
            "overdue_text": overdue_text,
            "status": "SCADUTA" if is_overdue else "IN_REGOLA"
        }
    else:
        return {
            "tipo_pulizia": tipo_pulizia,
            "has_record": False,
            "last_record": None,
            "prossima_scadenza": None,
            "is_overdue": True,
            "days_overdue": 0,
            "status": "MAI_ESEGUITA"
        }

@router.post("/cleaning/record")
def record_cleaning(req: CleaningRecordCreate, user: dict = Depends(get_current_user)):
    tipo = req.tipo_pulizia.lower().strip()
    if tipo not in ("muri", "vetri", "magazzino", "dispensa"):
        raise HTTPException(status_code=400, detail="Tipologia pulizia non valida. Valori ammessi: muri, vetri, magazzino, dispensa.")

    perm_key = _get_cleaning_perm_key(tipo)
    perm_code = f"haccp.cleaning.{perm_key}.record"
    verify_sede_permission(user, req.sede_id, perm_code)

    now = datetime.now()
    d_exec = req.data_esecuzione or now.strftime("%Y-%m-%d")
    o_exec = req.ora_esecuzione or now.strftime("%H:%M")

    exec_date = datetime.strptime(d_exec, "%Y-%m-%d").date()
    prossima_scadenza = HaccpService.get_cleaning_deadline(tipo, exec_date)

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO haccp_pulizie (
            sede_id, tipo_pulizia, data_esecuzione, ora_esecuzione,
            operatore, note, prossima_scadenza
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        req.sede_id, tipo, d_exec, o_exec,
        req.operatore.strip(), req.note.strip() if req.note else None,
        prossima_scadenza.strftime("%Y-%m-%d")
    ))
    c_id = cursor.lastrowid
    conn.commit()
    conn.close()

    nomi_it = {"muri": "muri", "vetri": "vetri", "magazzino": "magazzino", "dispensa": "dispensa"}
    return {
        "success": True,
        "id": c_id,
        "prossima_scadenza": prossima_scadenza.strftime("%Y-%m-%d"),
        "message": f"Pulizia {nomi_it.get(tipo, tipo)} registrata con successo (Prossima scadenza: {prossima_scadenza.strftime('%d/%m/%Y')})."
    }

@router.get("/cleaning/history")
def get_cleaning_history(
    sede_id: int = Query(...),
    tipo_pulizia: str = Query(...),
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    user: dict = Depends(get_current_user)
):
    perm_key = _get_cleaning_perm_key(tipo_pulizia)
    perm_code = f"haccp.cleaning.{perm_key}.view"
    verify_sede_permission(user, sede_id, perm_code)

    conn = get_db()
    cursor = conn.cursor()
    query = """
        SELECT * FROM haccp_pulizie
        WHERE sede_id = ? AND tipo_pulizia = ?
    """
    params: List[Any] = [sede_id, tipo_pulizia]
    if date_from:
        query += " AND data_esecuzione >= ?"
        params.append(date_from)
    if date_to:
        query += " AND data_esecuzione <= ?"
        params.append(date_to)

    query += " ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC LIMIT 100"
    cursor.execute(query, params)
    history = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return {"records": history, "history": history, "count": len(history)}

# ========================================================
# 6. HACCP - MONITORAGGIO INFESTANTI (QUESTIONARIO 8 VOCI A CASCATA)
# ========================================================
VOCI_INFESTANTI_ORDINE = [
    "Peli o piume",
    "Segni di roditori",
    "Insetti vivi",
    "Insetti morti",
    "Roditori",
    "Contenitori danneggiati da animali o insetti",
    "Feci o escrementi",
    "Animali infestanti nelle esche"
]

class PestQuestionAnswer(BaseModel):
    voce: str
    esito: str # 'ASSENZA' o 'PRESENZA'
    zona: Optional[str] = ""
    note: Optional[str] = ""
    azione: Optional[str] = ""

class PestInspectionCreate(BaseModel):
    sede_id: int
    data_controllo: Optional[str] = None # YYYY-MM-DD
    ora_controllo: Optional[str] = None # HH:MM
    operatore: str
    note_generali: Optional[str] = ""
    risposte: List[PestQuestionAnswer]

@router.get("/pests/status")
def get_pests_status(sede_id: int = Query(...), user: dict = Depends(get_current_user)):
    if not (user_has_permission(user, sede_id, "haccp.pests.view") or user_has_permission(user, sede_id, "haccp.pests.record")):
        raise HTTPException(status_code=403, detail="Permesso non accordato per visualizzare il monitoraggio infestanti.")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT * FROM haccp_infestanti
        WHERE sede_id = ?
        ORDER BY data_controllo DESC, ora_controllo DESC, id DESC
        LIMIT 1
    """, (sede_id,))
    last_row = cursor.fetchone()
    conn.close()

    today = datetime.now().date()
    if last_row:
        rec = dict(last_row)
        rec["risposte"] = json.loads(rec["risposte_json"]) if rec.get("risposte_json") else []
        scadenza_date = _parse_date_only(rec["prossima_scadenza"])
        is_overdue, days_diff, overdue_text = _eval_daily_deadline(scadenza_date, today, feminine=False)
        return {
            "has_record": True,
            "last_record": rec,
            "prossima_scadenza": rec["prossima_scadenza"],
            "is_overdue": is_overdue,
            "due_today": today == scadenza_date,
            "days_overdue": days_diff,
            "overdue_text": overdue_text,
            "has_presenze": bool(rec["has_presenze"]),
            "status": "SCADUTO" if is_overdue else "IN_REGOLA"
        }
    else:
        return {
            "has_record": False,
            "last_record": None,
            "prossima_scadenza": None,
            "is_overdue": True,
            "days_overdue": 0,
            "has_presenze": False,
            "status": "MAI_ESEGUITO"
        }

@router.post("/pests/record")
def record_pest_inspection(req: PestInspectionCreate, user: dict = Depends(get_current_user)):
    verify_sede_permission(user, req.sede_id, "haccp.pests.record")

    # Verifica che siano state fornite risposte a TUTTE le 8 voci richieste
    if len(req.risposte) != 8:
        raise HTTPException(status_code=400, detail="È obbligatorio rispondere a tutte le 8 voci del controllo infestanti.")

    risposte_pulite = []
    has_presenze = False

    for idx, attesa in enumerate(VOCI_INFESTANTI_ORDINE):
        risp = req.risposte[idx]
        if risp.voce.strip().lower() != attesa.strip().lower():
            # Cerca per nome se ordine scambiato
            trovato = next((r for r in req.risposte if r.voce.strip().lower() == attesa.strip().lower()), None)
            if not trovato:
                raise HTTPException(status_code=400, detail=f"Risposta mancante per la voce '{attesa}'.")
            risp = trovato

        esito = risp.esito.upper().strip()
        if esito not in ("ASSENZA", "PRESENZA"):
            raise HTTPException(status_code=400, detail=f"Esito non valido per '{attesa}': selezionare Assenza o Presenza.")

        if esito == "PRESENZA":
            has_presenze = True

        risposte_pulite.append({
            "numero": idx + 1,
            "voce": attesa,
            "esito": esito,
            "zona": risp.zona.strip() if risp.zona else "",
            "note": risp.note.strip() if risp.note else "",
            "azione": risp.azione.strip() if risp.azione else ""
        })

    now = datetime.now()
    d_ctrl = req.data_controllo or now.strftime("%Y-%m-%d")
    o_ctrl = req.ora_controllo or now.strftime("%H:%M")

    ctrl_date = datetime.strptime(d_ctrl, "%Y-%m-%d").date()
    # Il completamento della verifica aggiorna sempre il promemoria mensile, anche con presenze
    prossima_scadenza = HaccpService.get_pest_deadline(ctrl_date)

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO haccp_infestanti (
            sede_id, data_controllo, ora_controllo, operatore,
            has_presenze, risposte_json, note_generali, prossima_scadenza
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        req.sede_id, d_ctrl, o_ctrl, req.operatore.strip(),
        1 if has_presenze else 0, json.dumps(risposte_pulite, ensure_ascii=False),
        req.note_generali.strip() if req.note_generali else None,
        prossima_scadenza.strftime("%Y-%m-%d")
    ))
    i_id = cursor.lastrowid
    conn.commit()
    conn.close()

    stato_msg = "Attenzione: presenze di infestanti rilevate con relative azioni correttive" if has_presenze else "Controllo regolare (nessuna presenza riscontrata)"
    return {
        "success": True,
        "id": i_id,
        "has_presenze": has_presenze,
        "prossima_scadenza": prossima_scadenza.strftime("%Y-%m-%d"),
        "message": f"Verifica infestanti registrata con successo. {stato_msg}."
    }

@router.get("/pests/history")
def get_pests_history(
    sede_id: int = Query(...),
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    user: dict = Depends(get_current_user)
):
    verify_sede_permission(user, sede_id, "haccp.pests.view")
    conn = get_db()
    cursor = conn.cursor()
    query = """
        SELECT * FROM haccp_infestanti
        WHERE sede_id = ?
    """
    params: List[Any] = [sede_id]
    if date_from:
        query += " AND data_controllo >= ?"
        params.append(date_from)
    if date_to:
        query += " AND data_controllo <= ?"
        params.append(date_to)

    query += " ORDER BY data_controllo DESC, ora_controllo DESC, id DESC LIMIT 50"
    cursor.execute(query, params)
    rows = []
    for r in cursor.fetchall():
        d = dict(r)
        d["has_presenze"] = bool(d["has_presenze"])
        d["risposte"] = json.loads(d["risposte_json"]) if d.get("risposte_json") else []
        rows.append(d)
    conn.close()
    return {"records": rows, "history": rows, "count": len(rows)}

@router.get("/pests/{inspection_id}")
def get_pest_inspection_detail(inspection_id: int, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM haccp_infestanti WHERE id = ?", (inspection_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Scheda monitoraggio non trovata.")
    d = dict(row)
    verify_sede_permission(user, d["sede_id"], "haccp.pests.view")
    d["has_presenze"] = bool(d["has_presenze"])
    d["risposte"] = json.loads(d["risposte_json"]) if d.get("risposte_json") else []
    return {"inspection": d}

# ========================================================
# 6.5 HACCP - PULIZIA E SANIFICAZIONE MOBILI (M1, M2, M3... - SCADENZA 7 GIORNI)
# ========================================================
# 6.5. HACCP - PULIZIA MOBILI & PIANI DI LAVORO (CUCINA & BAR, SCADENZA 7 GIORNI)
# ========================================================
def _normalize_furniture_area(area: Optional[str]) -> str:
    a = (area or "cucina").strip().lower()
    if a == "bar":
        return "bar"
    if a == "pizzeria":
        return "pizzeria"
    return "cucina"

def _furniture_perm(area: str, action: str) -> str:
    if area == "bar":
        return f"haccp.bar.furniture.{action}"
    if area == "pizzeria":
        return f"haccp.pizzeria.furniture.{action}"
    return f"haccp.furniture.{action}"

def _furniture_code_prefix(area: str) -> str:
    if area == "bar":
        return "MB"
    if area == "pizzeria":
        return "MP"
    return "M"

class FurnitureCreate(BaseModel):
    sede_id: int
    codice: Optional[str] = None
    nome: str
    area: Optional[str] = "cucina" # 'cucina' | 'bar' | 'pizzeria'

class FurnitureUpdate(BaseModel):
    codice: Optional[str] = None
    nome: Optional[str] = None
    is_active: Optional[bool] = None

class FurnitureCleanRecord(BaseModel):
    sede_id: int
    mobile_id: int
    data_pulizia: Optional[str] = None
    ora_pulizia: Optional[str] = None
    operatore: str
    note: Optional[str] = None

@router.get("/furniture/list")
def list_furniture(
    sede_id: int = Query(...),
    area: str = Query("cucina"),
    include_inactive: bool = False,
    user: dict = Depends(get_current_user)
):
    norm_area = _normalize_furniture_area(area)
    if not (user_has_permission(user, sede_id, _furniture_perm(norm_area, "view")) or user_has_permission(user, sede_id, _furniture_perm(norm_area, "record"))):
        raise HTTPException(status_code=403, detail=f"Permesso non accordato per visualizzare i mobili ({norm_area}).")

    conn = get_db()
    cursor = conn.cursor()
    q = "SELECT * FROM haccp_mobili WHERE sede_id = ? AND COALESCE(area, 'cucina') = ?"
    if not include_inactive:
        q += " AND is_active = 1"
    q += " ORDER BY ordine ASC, id ASC"
    cursor.execute(q, (sede_id, norm_area))
    furniture = []
    now = datetime.now()

    for r in cursor.fetchall():
        f = dict(r)
        f["area"] = f.get("area") or "cucina"
        # Ultima pulizia registrata
        cursor.execute("""
            SELECT data_pulizia, ora_pulizia, operatore, note
            FROM haccp_pulizia_mobili
            WHERE mobile_id = ?
            ORDER BY data_pulizia DESC, ora_pulizia DESC, id DESC
            LIMIT 1
        """, (f["id"],))
        last = cursor.fetchone()
        if last:
            last_dict = dict(last)
            f["ultimo_intervento"] = last_dict
            f["ultima_data"] = f"{last_dict['data_pulizia']} {last_dict['ora_pulizia'] or '00:00'}"
            f["ultimo_operatore"] = last_dict["operatore"]
            f["ultime_note"] = last_dict["note"]

            last_date = _parse_date_only(last_dict["data_pulizia"])
            deadline_date = last_date + timedelta(days=7)
            f["prossima_scadenza"] = deadline_date.strftime("%Y-%m-%d")
            f["prossima_scadenza_label"] = deadline_date.strftime("%d/%m/%Y")
            giorni_da = (now.date() - last_date).days
            f["giorni_da_ultima_pulizia"] = max(0, giorni_da)
            is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, now.date(), feminine=True)
            f["is_scaduto"] = is_due
            f["overdue_text"] = overdue_txt
        else:
            f["ultimo_intervento"] = None
            f["ultima_data"] = None
            f["ultimo_operatore"] = None
            f["ultime_note"] = None
            f["prossima_scadenza"] = None
            f["prossima_scadenza_label"] = "Da eseguire"
            f["giorni_da_ultima_pulizia"] = None
            f["is_scaduto"] = True
            f["overdue_text"] = "Prima registrazione da effettuare"

        furniture.append(f)

    # Prossimo codice suggerito per un nuovo mobile (es. M1... cucina / MB1... bar / MP1... pizzeria)
    prefix = _furniture_code_prefix(norm_area)
    max_num = 0
    for item in furniture:
        c = (item.get("codice") or "").strip().upper()
        if c.startswith(prefix) and c[len(prefix):].isdigit():
            max_num = max(max_num, int(c[len(prefix):]))
    prossimo_codice = f"{prefix}{max_num + 1}"

    conn.close()
    return {"furniture": furniture, "count": len(furniture), "area": norm_area, "prossimo_codice": prossimo_codice}

@router.post("/furniture")
def add_furniture(req: FurnitureCreate, user: dict = Depends(get_current_user)):
    norm_area = _normalize_furniture_area(req.area)
    verify_sede_permission(user, req.sede_id, _furniture_perm(norm_area, "manage"))
    f_nome = req.nome.strip()
    if not f_nome:
        raise HTTPException(status_code=400, detail="Il nome del mobile è obbligatorio.")

    conn = get_db()
    cursor = conn.cursor()

    prefix = _furniture_code_prefix(norm_area)
    code = (req.codice or "").strip().upper()
    if not code:
        # Genera progressivo automatico M1... (cucina), MB1... (bar), MP1... (pizzeria)
        cursor.execute("SELECT codice FROM haccp_mobili WHERE sede_id = ? AND COALESCE(area, 'cucina') = ?", (req.sede_id, norm_area))
        max_num = 0
        for r in cursor.fetchall():
            c = (r["codice"] or "").strip().upper()
            if c.startswith(prefix) and c[len(prefix):].isdigit():
                max_num = max(max_num, int(c[len(prefix):]))
        code = f"{prefix}{max_num + 1}"

    cursor.execute("""
        INSERT INTO haccp_mobili (sede_id, codice, nome, area, is_active)
        VALUES (?, ?, ?, ?, 1)
    """, (req.sede_id, code, f_nome, norm_area))
    m_id = cursor.lastrowid

    now_d = datetime.now().strftime("%Y-%m-%d")
    now_t = datetime.now().strftime("%H:%M")
    op_name = user.get("nome_completo") or user.get("username", "Amministratore")
    cursor.execute("""
        INSERT INTO haccp_pulizia_mobili (sede_id, mobile_id, data_pulizia, ora_pulizia, operatore, note)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (req.sede_id, m_id, now_d, now_t, op_name, f"Attivazione iniziale e prima sanificazione mobile ({norm_area})"))

    conn.commit()
    conn.close()
    return {
        "success": True,
        "id": m_id,
        "codice": code,
        "nome": f_nome,
        "area": norm_area,
        "message": f"Mobile '{code} - {f_nome}' aggiunto con successo."
    }

@router.put("/furniture/{furniture_id}")
def update_furniture(furniture_id: int, req: FurnitureUpdate, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM haccp_mobili WHERE id = ?", (furniture_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Mobile non trovato.")
    current = dict(row)
    norm_area = _normalize_furniture_area(current.get("area"))
    verify_sede_permission(user, current["sede_id"], _furniture_perm(norm_area, "manage"))

    new_code = (req.codice or current["codice"]).strip().upper()
    new_name = (req.nome or current["nome"]).strip()
    new_active = (1 if req.is_active else 0) if req.is_active is not None else current["is_active"]

    cursor.execute("""
        UPDATE haccp_mobili
        SET codice = ?, nome = ?, is_active = ?
        WHERE id = ?
    """, (new_code, new_name, new_active, furniture_id))
    conn.commit()
    conn.close()
    return {"success": True, "id": furniture_id, "message": f"Mobile '{new_code} - {new_name}' aggiornato."}

@router.delete("/furniture/{furniture_id}")
def delete_furniture(furniture_id: int, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT sede_id, codice, nome, area FROM haccp_mobili WHERE id = ?", (furniture_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Mobile non trovato.")
    norm_area = _normalize_furniture_area(row["area"])
    verify_sede_permission(user, row["sede_id"], _furniture_perm(norm_area, "manage"))
    cursor.execute("UPDATE haccp_mobili SET is_active = 0 WHERE id = ?", (furniture_id,))
    conn.commit()
    conn.close()
    return {"success": True, "message": f"Mobile '{row['codice']} - {row['nome']}' disattivato con successo."}

@router.post("/furniture/record")
def record_furniture_cleaning(req: FurnitureCleanRecord, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT sede_id, area FROM haccp_mobili WHERE id = ?", (req.mobile_id,))
    mob_row = cursor.fetchone()
    if not mob_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Mobile non trovato.")

    norm_area = _normalize_furniture_area(mob_row["area"])
    verify_sede_permission(user, req.sede_id, _furniture_perm(norm_area, "record"))

    now = datetime.now()
    d_clean = req.data_pulizia or now.strftime("%Y-%m-%d")
    o_clean = req.ora_pulizia or now.strftime("%H:%M")

    cursor.execute("""
        INSERT INTO haccp_pulizia_mobili (sede_id, mobile_id, data_pulizia, ora_pulizia, operatore, note)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (req.sede_id, req.mobile_id, d_clean, o_clean, req.operatore.strip(), req.note.strip() if req.note else None))
    r_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return {"success": True, "id": r_id, "message": "Sanificazione mobile registrata correttamente."}

@router.get("/furniture/history")
def get_furniture_history(
    sede_id: int = Query(...),
    area: str = Query("cucina"),
    mobile_id: Optional[int] = None,
    user: dict = Depends(get_current_user)
):
    norm_area = _normalize_furniture_area(area)
    if not (user_has_permission(user, sede_id, _furniture_perm(norm_area, "view")) or user_has_permission(user, sede_id, _furniture_perm(norm_area, "record"))):
        raise HTTPException(status_code=403, detail=f"Permesso non accordato per consultare lo storico mobili ({norm_area}).")
    conn = get_db()
    cursor = conn.cursor()
    query = """
        SELECT p.*, m.codice as mobile_codice, m.nome as mobile_nome,
               COALESCE(m.area, 'cucina') as area,
               (m.codice || ' - ' || m.nome) as mobile_completo,
               (p.data_pulizia || ' ' || p.ora_pulizia) as data_ora
        FROM haccp_pulizia_mobili p
        JOIN haccp_mobili m ON p.mobile_id = m.id
        WHERE p.sede_id = ? AND COALESCE(m.area, 'cucina') = ?
    """
    params: List[Any] = [sede_id, norm_area]
    if mobile_id:
        query += " AND p.mobile_id = ?"
        params.append(mobile_id)
    query += " ORDER BY p.data_pulizia DESC, p.ora_pulizia DESC, p.id DESC LIMIT 100"
    cursor.execute(query, params)
    records = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return {"records": records, "history": records, "area": norm_area, "count": len(records)}

# ========================================================
# 6.6. HACCP BAR - PULIZIE DEL BAR (ATTIVITÀ CONFIGURABILI PER LOCALE)
# ========================================================
def _get_bar_cleaning_items(cursor, sede_id: int, active_only: bool = True) -> List[Dict[str, Any]]:
    """Restituisce l'elenco delle attività/sottosezioni pulizia Bar configurate per la sede."""
    if active_only:
        cursor.execute("""
            SELECT id, sede_id, task_key, nome, icon, descrizione, cadenza_giorni, ordine, is_active
            FROM haccp_bar_pulizie_attivita
            WHERE sede_id = ? AND is_active = 1
            ORDER BY ordine ASC, id ASC
        """, (sede_id,))
    else:
        cursor.execute("""
            SELECT id, sede_id, task_key, nome, icon, descrizione, cadenza_giorni, ordine, is_active
            FROM haccp_bar_pulizie_attivita
            WHERE sede_id = ?
            ORDER BY ordine ASC, id ASC
        """, (sede_id,))
    out = []
    for r in cursor.fetchall():
        d = dict(r)
        d["key"] = d["task_key"]
        d["cadenza_giorni"] = max(1, int(d.get("cadenza_giorni") or 7))
        d["icon"] = (d.get("icon") or "🧽").strip() or "🧽"
        d["descrizione"] = d.get("descrizione") or ""
        out.append(d)
    return out


class BarCleaningTaskCreate(BaseModel):
    sede_id: int
    nome: str
    icon: Optional[str] = "🧽"
    descrizione: Optional[str] = ""
    cadenza_giorni: Optional[int] = 7


class BarCleaningTaskUpdate(BaseModel):
    nome: Optional[str] = None
    icon: Optional[str] = None
    descrizione: Optional[str] = None
    cadenza_giorni: Optional[int] = None


class BarCleaningRecordCreate(BaseModel):
    sede_id: int
    tipo_pulizia: str
    data_esecuzione: Optional[str] = None # YYYY-MM-DD
    ora_esecuzione: Optional[str] = None  # HH:MM
    operatore: str
    note: Optional[str] = ""


@router.post("/bar/cleaning/tasks")
def add_bar_cleaning_task(req: BarCleaningTaskCreate, user: dict = Depends(get_current_user)):
    verify_sede_permission(user, req.sede_id, "haccp.bar.cleaning.manage")
    nome = (req.nome or "").strip()
    if not nome:
        raise HTTPException(status_code=400, detail="Il nome dell'attività di pulizia Bar è obbligatorio.")
    icon = (req.icon or "🧽").strip()[:8] or "🧽"
    descrizione = (req.descrizione or "").strip()
    cadenza = max(1, min(365, int(req.cadenza_giorni or 7)))

    slug = re.sub(r"[^a-z0-9]+", "_", nome.lower()).strip("_")[:28] or "attivita"
    task_key = f"bar_custom_{slug}_{secrets.token_hex(3)}"

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT COALESCE(MAX(ordine), 0) as max_ord FROM haccp_bar_pulizie_attivita WHERE sede_id = ?", (req.sede_id,))
    next_ord = int(cursor.fetchone()["max_ord"] or 0) + 1

    cursor.execute("""
        INSERT INTO haccp_bar_pulizie_attivita (
            sede_id, task_key, nome, icon, descrizione, cadenza_giorni, ordine, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    """, (req.sede_id, task_key, nome, icon, descrizione, cadenza, next_ord))
    new_id = cursor.lastrowid
    conn.commit()
    conn.close()

    return {
        "success": True,
        "id": new_id,
        "key": task_key,
        "nome": nome,
        "icon": icon,
        "descrizione": descrizione,
        "cadenza_giorni": cadenza,
        "message": f"Sottosezione pulizia Bar '{nome}' aggiunta con successo."
    }


@router.put("/bar/cleaning/tasks/{task_id}")
def update_bar_cleaning_task(task_id: int, req: BarCleaningTaskUpdate, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM haccp_bar_pulizie_attivita WHERE id = ? AND is_active = 1", (task_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Attività di pulizia Bar non trovata.")

    current = dict(row)
    verify_sede_permission(user, current["sede_id"], "haccp.bar.cleaning.manage")

    new_nome = (req.nome.strip() if req.nome is not None else current["nome"])
    if not new_nome:
        conn.close()
        raise HTTPException(status_code=400, detail="Il nome dell'attività di pulizia Bar è obbligatorio.")
    new_icon = ((req.icon.strip()[:8] or "🧽") if req.icon is not None else (current["icon"] or "🧽"))
    new_desc = (req.descrizione.strip() if req.descrizione is not None else (current["descrizione"] or ""))
    new_cad = max(1, min(365, int(req.cadenza_giorni))) if req.cadenza_giorni is not None else max(1, int(current["cadenza_giorni"] or 7))

    cursor.execute("""
        UPDATE haccp_bar_pulizie_attivita
        SET nome = ?, icon = ?, descrizione = ?, cadenza_giorni = ?
        WHERE id = ?
    """, (new_nome, new_icon, new_desc, new_cad, task_id))
    conn.commit()
    conn.close()

    return {
        "success": True,
        "id": task_id,
        "key": current["task_key"],
        "nome": new_nome,
        "icon": new_icon,
        "descrizione": new_desc,
        "cadenza_giorni": new_cad,
        "message": f"Attività pulizia Bar '{new_nome}' aggiornata con successo."
    }


@router.delete("/bar/cleaning/tasks/{task_id}")
def delete_bar_cleaning_task(task_id: int, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, sede_id, nome FROM haccp_bar_pulizie_attivita WHERE id = ? AND is_active = 1", (task_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Attività di pulizia Bar non trovata.")

    verify_sede_permission(user, row["sede_id"], "haccp.bar.cleaning.manage")
    cursor.execute("UPDATE haccp_bar_pulizie_attivita SET is_active = 0 WHERE id = ?", (task_id,))
    conn.commit()
    conn.close()

    return {
        "success": True,
        "id": task_id,
        "message": f"Attività pulizia Bar '{row['nome']}' eliminata con successo."
    }


@router.get("/bar/cleaning/overview")
def get_bar_cleaning_overview(
    sede_id: int = Query(...),
    user: dict = Depends(get_current_user)
):
    if not (
        user_has_permission(user, sede_id, "haccp.bar.cleaning.view")
        or user_has_permission(user, sede_id, "haccp.bar.cleaning.record")
        or user_has_permission(user, sede_id, "haccp.bar.cleaning.manage")
    ):
        raise HTTPException(status_code=403, detail="Permesso non accordato per visualizzare le pulizie del Bar.")

    conn = get_db()
    cursor = conn.cursor()
    now = datetime.now()
    items = []
    overdue_count = 0

    bar_items = _get_bar_cleaning_items(cursor, sede_id, active_only=True)
    for cfg in bar_items:
        cursor.execute("""
            SELECT data_esecuzione, ora_esecuzione, operatore, note, prossima_scadenza
            FROM haccp_pulizie
            WHERE sede_id = ? AND tipo_pulizia = ?
            ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC
            LIMIT 1
        """, (sede_id, cfg["key"]))
        last = cursor.fetchone()
        item = dict(cfg)
        cad_gg = cfg["cadenza_giorni"]

        if last:
            last_dict = dict(last)
            item["ultima_data"] = f"{last_dict['data_esecuzione']} {last_dict['ora_esecuzione'] or '00:00'}"
            item["ultimo_operatore"] = last_dict["operatore"]
            item["ultime_note"] = last_dict["note"]
            last_date = _parse_date_only(last_dict["data_esecuzione"])
            deadline_date = last_date + timedelta(days=cad_gg)
            item["prossima_scadenza"] = deadline_date.strftime("%Y-%m-%d")
            item["prossima_scadenza_label"] = deadline_date.strftime("%d/%m/%Y")
            is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, now.date(), feminine=True)
            item["is_scaduto"] = is_due
            item["overdue_text"] = overdue_txt
            if is_due:
                overdue_count += 1
        else:
            overdue_count += 1
            item["ultima_data"] = None
            item["ultimo_operatore"] = None
            item["ultime_note"] = None
            item["prossima_scadenza"] = None
            item["prossima_scadenza_label"] = "Da eseguire"
            item["is_scaduto"] = True
            item["overdue_text"] = "Prima registrazione da effettuare"

        items.append(item)

    conn.close()
    return {"items": items, "count": len(items), "overdue_count": overdue_count}


@router.post("/bar/cleaning/record")
def record_bar_cleaning(req: BarCleaningRecordCreate, user: dict = Depends(get_current_user)):
    tipo = (req.tipo_pulizia or "").strip().lower()
    verify_sede_permission(user, req.sede_id, "haccp.bar.cleaning.record")

    conn = get_db()
    cursor = conn.cursor()
    active_items = _get_bar_cleaning_items(cursor, req.sede_id, active_only=True)
    active_map = {item["key"]: item for item in active_items}
    if tipo not in active_map:
        conn.close()
        raise HTTPException(status_code=400, detail="Attività di pulizia Bar non valida o eliminata.")

    cfg = active_map[tipo]
    cad_gg = cfg["cadenza_giorni"]

    now = datetime.now()
    d_exec = req.data_esecuzione or now.strftime("%Y-%m-%d")
    o_exec = req.ora_esecuzione or now.strftime("%H:%M")
    exec_date = datetime.strptime(d_exec, "%Y-%m-%d").date()
    prossima_scadenza = exec_date + timedelta(days=cad_gg)

    cursor.execute("""
        INSERT INTO haccp_pulizie (
            sede_id, tipo_pulizia, data_esecuzione, ora_esecuzione,
            operatore, note, prossima_scadenza
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        req.sede_id, tipo, d_exec, o_exec,
        req.operatore.strip(), req.note.strip() if req.note else None,
        prossima_scadenza.strftime("%Y-%m-%d")
    ))
    c_id = cursor.lastrowid
    conn.commit()
    conn.close()

    nome_att = cfg["nome"]
    return {
        "success": True,
        "id": c_id,
        "prossima_scadenza": prossima_scadenza.strftime("%Y-%m-%d"),
        "message": f"Pulizia Bar '{nome_att}' registrata con successo (Prossima scadenza: {prossima_scadenza.strftime('%d/%m/%Y')})."
    }


@router.get("/bar/cleaning/history")
def get_bar_cleaning_history(
    sede_id: int = Query(...),
    tipo_pulizia: Optional[str] = None,
    user: dict = Depends(get_current_user)
):
    if not (
        user_has_permission(user, sede_id, "haccp.bar.cleaning.view")
        or user_has_permission(user, sede_id, "haccp.bar.cleaning.record")
        or user_has_permission(user, sede_id, "haccp.bar.cleaning.manage")
    ):
        raise HTTPException(status_code=403, detail="Permesso non accordato per consultare lo storico pulizie del Bar.")

    conn = get_db()
    cursor = conn.cursor()
    all_bar_items = _get_bar_cleaning_items(cursor, sede_id, active_only=False)
    bar_map = {item["key"]: item for item in all_bar_items}
    bar_keys = list(bar_map.keys())

    if not bar_keys:
        conn.close()
        return {"records": [], "history": [], "count": 0}

    if tipo_pulizia and tipo_pulizia in bar_map:
        cursor.execute("""
            SELECT * FROM haccp_pulizie
            WHERE sede_id = ? AND tipo_pulizia = ?
            ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC
            LIMIT 120
        """, (sede_id, tipo_pulizia))
    else:
        placeholders = ",".join(["?"] * len(bar_keys))
        cursor.execute(f"""
            SELECT * FROM haccp_pulizie
            WHERE sede_id = ? AND tipo_pulizia IN ({placeholders})
            ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC
            LIMIT 120
        """, [sede_id] + bar_keys)

    records = []
    for r in cursor.fetchall():
        d = dict(r)
        cfg = bar_map.get(d["tipo_pulizia"], {})
        d["nome_attivita"] = cfg.get("nome", d["tipo_pulizia"])
        d["icon"] = cfg.get("icon", "🧽")
        records.append(d)

    conn.close()
    return {"records": records, "history": records, "count": len(records)}

# ========================================================
# 7. BANNER DEGLI AVVISI CONTROLLI SCADUTI
# ========================================================
@router.get("/alerts")
def get_haccp_alerts(
    sede_id: int = Query(...),
    user: dict = Depends(get_current_user)
):
    """
    Restituisce tutti gli avvisi di controlli o pulizie scadute per il locale specificato,
    filtrando esclusivamente le attività per cui l'account possiede il permesso di visualizzazione.
    """
    if not user.get("is_admin") and sede_id not in user.get("authorized_sedi", []):
        raise HTTPException(status_code=403, detail="Non sei autorizzato per questo locale.")

    conn = get_db()
    cursor = conn.cursor()
    now = datetime.now()
    today = now.date()
    alerts = []

    # 1. Pulizia Cappa (cadenza 7 giorni, controllo su giornata di scadenza)
    if user_has_permission(user, sede_id, "haccp.hood.view") or user_has_permission(user, sede_id, "haccp.hood.record"):
        cursor.execute("""
            SELECT data_pulizia, ora_pulizia, operatore
            FROM haccp_pulizia_cappa
            WHERE sede_id = ?
            ORDER BY data_pulizia DESC, ora_pulizia DESC, id DESC
            LIMIT 1
        """, (sede_id,))
        hood_row = cursor.fetchone()
        if not hood_row:
            alerts.append({
                "id": "alert-hood-never",
                "tipo": "hood",
                "tab": "hood",
                "titolo": "Pulizia cappa di aspirazione",
                "nome_attrezzatura": "Cappa aspirazione fumi",
                "is_first_time": True,
                "ultima_registrazione": None,
                "scadenza": None,
                "overdue_text": "Prima registrazione da effettuare",
                "messaggio": "Pulizia cappa: Prima registrazione da effettuare"
            })
        else:
            last_date = _parse_date_only(hood_row["data_pulizia"])
            deadline_date = last_date + timedelta(days=7)
            is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=True)
            if is_due:
                alerts.append({
                    "id": "alert-hood-overdue",
                    "tipo": "hood",
                    "tab": "hood",
                    "titolo": "Pulizia cappa di aspirazione",
                    "nome_attrezzatura": "Cappa aspirazione fumi",
                    "is_first_time": False,
                    "ultima_registrazione": hood_row["data_pulizia"],
                    "scadenza": deadline_date.strftime("%Y-%m-%d"),
                    "overdue_text": overdue_txt,
                    "messaggio": f"Pulizia cappa: {overdue_txt.lower()} (Ultima: {last_date.strftime('%d/%m/%Y')})"
                })

    # 2. Controllo Frigoriferi CUCINA (un unico avviso cumulativo se almeno un frigo è scaduto/da registrare)
    if (
        user_has_permission(user, sede_id, "haccp.temp.view")
        or user_has_permission(user, sede_id, "haccp.temp.record")
        or user_has_permission(user, sede_id, "haccp.temp.bulk_record")
    ):
        cursor.execute("SELECT id, nome FROM haccp_frigoriferi WHERE sede_id = ? AND is_active = 1 AND COALESCE(area, 'cucina') = 'cucina'", (sede_id,))
        cucina_overdue = []
        for fr in cursor.fetchall():
            cursor.execute("""
                SELECT data_controllo, ora_controllo, temperatura, esito
                FROM haccp_temperature
                WHERE frigorifero_id = ?
                ORDER BY data_controllo DESC, ora_controllo DESC, id DESC
                LIMIT 1
            """, (fr["id"],))
            t_row = cursor.fetchone()
            if not t_row:
                cucina_overdue.append({"id": fr["id"], "nome": fr["nome"], "is_first_time": True, "days_late": 0})
            else:
                last_date = _parse_date_only(t_row["data_controllo"])
                deadline_date = last_date + timedelta(days=1)
                is_due, days_late, _ = _eval_daily_deadline(deadline_date, today, feminine=False)
                if is_due:
                    cucina_overdue.append({"id": fr["id"], "nome": fr["nome"], "is_first_time": False, "days_late": days_late})

        if cucina_overdue:
            cnt = len(cucina_overdue)
            has_past = any((not x["is_first_time"]) and x["days_late"] > 0 for x in cucina_overdue)
            has_today = any((not x["is_first_time"]) and x["days_late"] == 0 for x in cucina_overdue)
            badge_txt = "Scadute" if has_past else ("In scadenza oggi" if has_today else "Da registrare")
            cnt_lbl = "1 frigorifero da registrare" if cnt == 1 else f"{cnt} frigoriferi da registrare"
            alerts.append({
                "id": "alert-fridges-cucina-summary",
                "tipo": "temp",
                "tab": "temp",
                "area": "cucina",
                "is_group_summary": True,
                "scaduti_count": cnt,
                "titolo": "Temperature Frigoriferi Cucina",
                "target_id": None,
                "nome_attrezzatura": "Temperature Frigoriferi Cucina",
                "is_first_time": False,
                "ultima_registrazione": None,
                "scadenza": None,
                "overdue_text": badge_txt,
                "messaggio": f"Sono scadute le registrazioni dei frigoriferi Cucina ({cnt_lbl})"
            })

    # 3. Cambio Olio Friggitrici (cadenza 7 giorni su data, senza orario)
    if user_has_permission(user, sede_id, "haccp.oil.view") or user_has_permission(user, sede_id, "haccp.oil.record"):
        cursor.execute("SELECT id, nome FROM haccp_friggitrici WHERE sede_id = ? AND is_active = 1", (sede_id,))
        for fg in cursor.fetchall():
            cursor.execute("""
                SELECT data_cambio, ora_cambio
                FROM haccp_cambio_olio
                WHERE friggitrice_id = ?
                ORDER BY data_cambio DESC, ora_cambio DESC, id DESC
                LIMIT 1
            """, (fg["id"],))
            o_row = cursor.fetchone()
            if not o_row:
                alerts.append({
                    "id": f"alert-fryer-{fg['id']}-never",
                    "tipo": "oil",
                    "tab": "oil",
                    "titolo": "Cambio olio friggitrice",
                    "target_id": fg["id"],
                    "nome_attrezzatura": fg["nome"],
                    "is_first_time": True,
                    "ultima_registrazione": None,
                    "scadenza": None,
                    "overdue_text": "Prima registrazione da effettuare",
                    "messaggio": f"Friggitrice '{fg['nome']}': Prima registrazione da effettuare"
                })
            else:
                last_date = _parse_date_only(o_row["data_cambio"])
                deadline_date = last_date + timedelta(days=7)
                is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=False)
                if is_due:
                    alerts.append({
                        "id": f"alert-fryer-{fg['id']}-overdue",
                        "tipo": "oil",
                        "tab": "oil",
                        "titolo": "Cambio olio friggitrice",
                        "target_id": fg["id"],
                        "nome_attrezzatura": fg["nome"],
                        "is_first_time": False,
                        "ultima_registrazione": o_row["data_cambio"],
                        "scadenza": deadline_date.strftime("%Y-%m-%d"),
                        "overdue_text": overdue_txt,
                        "messaggio": f"Friggitrice '{fg['nome']}': cambio olio {overdue_txt.lower()} (Ultimo: {last_date.strftime('%d/%m/%Y')})"
                    })

    # 4. Pulizie Generali (Muri: 1 mese, Vetri: 1 mese, Magazzino: 7 giorni, Dispensa: 7 giorni - su data)
    cleanings_cfg = [
        ("muri", "Pulizia muri", "cleaning_walls", "haccp.cleaning.walls"),
        ("vetri", "Pulizia vetri", "cleaning_windows", "haccp.cleaning.windows"),
        ("magazzino", "Pulizia magazzino", "cleaning_warehouse", "haccp.cleaning.warehouse"),
        ("dispensa", "Pulizia dispensa", "cleaning_pantry", "haccp.cleaning.pantry"),
    ]
    for tipo_p, label_p, tab_target, perm_base in cleanings_cfg:
        if user_has_permission(user, sede_id, f"{perm_base}.view") or user_has_permission(user, sede_id, f"{perm_base}.record"):
            cursor.execute("""
                SELECT data_esecuzione, ora_esecuzione, prossima_scadenza
                FROM haccp_pulizie
                WHERE sede_id = ? AND tipo_pulizia = ?
                ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC
                LIMIT 1
            """, (sede_id, tipo_p))
            p_row = cursor.fetchone()
            if not p_row:
                alerts.append({
                    "id": f"alert-cleaning-{tipo_p}-never",
                    "tipo": tab_target,
                    "tab": tab_target,
                    "titolo": label_p,
                    "nome_attrezzatura": label_p,
                    "is_first_time": True,
                    "ultima_registrazione": None,
                    "scadenza": None,
                    "overdue_text": "Prima registrazione da effettuare",
                    "messaggio": f"{label_p}: Prima registrazione da effettuare"
                })
            else:
                last_date = _parse_date_only(p_row["data_esecuzione"])
                if tipo_p in ("muri", "vetri"):
                    deadline_date = HaccpService.add_calendar_month(last_date)
                else:
                    deadline_date = last_date + timedelta(days=7)

                is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=True)
                if is_due:
                    alerts.append({
                        "id": f"alert-cleaning-{tipo_p}-overdue",
                        "tipo": tab_target,
                        "tab": tab_target,
                        "titolo": label_p,
                        "nome_attrezzatura": label_p,
                        "is_first_time": False,
                        "ultima_registrazione": p_row["data_esecuzione"],
                        "scadenza": deadline_date.strftime("%Y-%m-%d"),
                        "overdue_text": overdue_txt,
                        "messaggio": f"{label_p}: {overdue_txt.lower()} (Ultima: {last_date.strftime('%d/%m/%Y')})"
                    })

    # 5. Monitoraggio Infestanti (1 mese di calendario, controllo su data)
    if user_has_permission(user, sede_id, "haccp.pests.view") or user_has_permission(user, sede_id, "haccp.pests.record"):
        cursor.execute("""
            SELECT data_controllo, ora_controllo, prossima_scadenza, has_presenze
            FROM haccp_infestanti
            WHERE sede_id = ?
            ORDER BY data_controllo DESC, ora_controllo DESC, id DESC
            LIMIT 1
        """, (sede_id,))
        pest_row = cursor.fetchone()
        if not pest_row:
            alerts.append({
                "id": "alert-pests-never",
                "tipo": "pests",
                "tab": "pests",
                "titolo": "Monitoraggio infestanti",
                "nome_attrezzatura": "Monitoraggio infestanti",
                "is_first_time": True,
                "ultima_registrazione": None,
                "scadenza": None,
                "overdue_text": "Prima registrazione da effettuare",
                "messaggio": "Monitoraggio infestanti: Prima registrazione da effettuare"
            })
        else:
            last_date = _parse_date_only(pest_row["data_controllo"])
            deadline_date = HaccpService.add_calendar_month(last_date)
            is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=False)
            if is_due:
                alerts.append({
                    "id": "alert-pests-overdue",
                    "tipo": "pests",
                    "tab": "pests",
                    "titolo": "Monitoraggio infestanti",
                    "nome_attrezzatura": "Monitoraggio infestanti",
                    "is_first_time": False,
                    "ultima_registrazione": pest_row["data_controllo"],
                    "scadenza": deadline_date.strftime("%Y-%m-%d"),
                    "overdue_text": overdue_txt,
                    "messaggio": f"Monitoraggio infestanti: {overdue_txt.lower()} (Ultimo: {last_date.strftime('%d/%m/%Y')})"
                })

    # 6. Pulizia Mobili & Piani di Lavoro CUCINA (cadenza 7 giorni, controllo su data)
    if user_has_permission(user, sede_id, "haccp.furniture.view") or user_has_permission(user, sede_id, "haccp.furniture.record"):
        cursor.execute("SELECT id, codice, nome FROM haccp_mobili WHERE sede_id = ? AND is_active = 1 AND COALESCE(area, 'cucina') = 'cucina'", (sede_id,))
        for mb in cursor.fetchall():
            cursor.execute("""
                SELECT data_pulizia, ora_pulizia
                FROM haccp_pulizia_mobili
                WHERE mobile_id = ?
                ORDER BY data_pulizia DESC, ora_pulizia DESC, id DESC
                LIMIT 1
            """, (mb["id"],))
            p_row = cursor.fetchone()
            if not p_row:
                alerts.append({
                    "id": f"alert-furniture-{mb['id']}-never",
                    "tipo": "furniture",
                    "tab": "furniture",
                    "area": "cucina",
                    "titolo": "Pulizia mobile cucina",
                    "target_id": mb["id"],
                    "nome_attrezzatura": f"{mb['codice']} - {mb['nome']}",
                    "is_first_time": True,
                    "ultima_registrazione": None,
                    "scadenza": None,
                    "overdue_text": "Prima registrazione da effettuare",
                    "messaggio": f"Mobile '{mb['codice']} - {mb['nome']}': Prima registrazione pulizia da effettuare"
                })
            else:
                last_date = _parse_date_only(p_row["data_pulizia"])
                deadline_date = last_date + timedelta(days=7)
                is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=True)
                if is_due:
                    alerts.append({
                        "id": f"alert-furniture-{mb['id']}-overdue",
                        "tipo": "furniture",
                        "tab": "furniture",
                        "area": "cucina",
                        "titolo": "Pulizia mobile cucina",
                        "target_id": mb["id"],
                        "nome_attrezzatura": f"{mb['codice']} - {mb['nome']}",
                        "is_first_time": False,
                        "ultima_registrazione": p_row["data_pulizia"],
                        "scadenza": deadline_date.strftime("%Y-%m-%d"),
                        "overdue_text": overdue_txt,
                        "messaggio": f"Mobile '{mb['codice']} - {mb['nome']}': pulizia {overdue_txt.lower()} (Ultima: {last_date.strftime('%d/%m/%Y')})"
                    })

    # 7. Prodotti con Avviso Scadenza Attivo: gestiti esclusivamente dal banner lampeggiante dedicato (/labels/expiring)
    # per evitare la duplicazione con il riquadro rosso fisso degli altri controlli HACCP.

    # 8. HACCP BAR - Pulizie del Bar (attività dinamiche configurate per sede)
    if (
        user_has_permission(user, sede_id, "haccp.bar.cleaning.view")
        or user_has_permission(user, sede_id, "haccp.bar.cleaning.record")
        or user_has_permission(user, sede_id, "haccp.bar.cleaning.manage")
    ):
        for cfg in _get_bar_cleaning_items(cursor, sede_id, active_only=True):
            cursor.execute("""
                SELECT data_esecuzione, ora_esecuzione
                FROM haccp_pulizie
                WHERE sede_id = ? AND tipo_pulizia = ?
                ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC
                LIMIT 1
            """, (sede_id, cfg["key"]))
            b_row = cursor.fetchone()
            if not b_row:
                alerts.append({
                    "id": f"alert-bar-clean-{cfg['key']}-never",
                    "tipo": "bar_cleaning",
                    "tab": "bar_cleaning",
                    "area": "bar",
                    "titolo": "Pulizia Bar",
                    "target_id": cfg["key"],
                    "nome_attrezzatura": f"Bar – {cfg['nome']}",
                    "is_first_time": True,
                    "ultima_registrazione": None,
                    "scadenza": None,
                    "overdue_text": "Prima registrazione da effettuare",
                    "messaggio": f"Bar '{cfg['nome']}': Prima registrazione pulizia da effettuare"
                })
            else:
                last_date = _parse_date_only(b_row["data_esecuzione"])
                deadline_date = last_date + timedelta(days=cfg["cadenza_giorni"])
                is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=True)
                if is_due:
                    alerts.append({
                        "id": f"alert-bar-clean-{cfg['key']}-overdue",
                        "tipo": "bar_cleaning",
                        "tab": "bar_cleaning",
                        "area": "bar",
                        "titolo": "Pulizia Bar",
                        "target_id": cfg["key"],
                        "nome_attrezzatura": f"Bar – {cfg['nome']}",
                        "is_first_time": False,
                        "ultima_registrazione": b_row["data_esecuzione"],
                        "scadenza": deadline_date.strftime("%Y-%m-%d"),
                        "overdue_text": overdue_txt,
                        "messaggio": f"Bar '{cfg['nome']}': pulizia {overdue_txt.lower()} (Ultima: {last_date.strftime('%d/%m/%Y')})"
                    })

    # 9. HACCP BAR - Pulizia Mobili Bar (cadenza 7 giorni su data)
    if user_has_permission(user, sede_id, "haccp.bar.furniture.view") or user_has_permission(user, sede_id, "haccp.bar.furniture.record"):
        cursor.execute("SELECT id, codice, nome FROM haccp_mobili WHERE sede_id = ? AND is_active = 1 AND area = 'bar'", (sede_id,))
        for mb in cursor.fetchall():
            cursor.execute("""
                SELECT data_pulizia, ora_pulizia
                FROM haccp_pulizia_mobili
                WHERE mobile_id = ?
                ORDER BY data_pulizia DESC, ora_pulizia DESC, id DESC
                LIMIT 1
            """, (mb["id"],))
            p_row = cursor.fetchone()
            if not p_row:
                alerts.append({
                    "id": f"alert-bar-furniture-{mb['id']}-never",
                    "tipo": "bar_furniture",
                    "tab": "bar_furniture",
                    "area": "bar",
                    "titolo": "Pulizia mobile Bar",
                    "target_id": mb["id"],
                    "nome_attrezzatura": f"Bar {mb['codice']} - {mb['nome']}",
                    "is_first_time": True,
                    "ultima_registrazione": None,
                    "scadenza": None,
                    "overdue_text": "Prima registrazione da effettuare",
                    "messaggio": f"Mobile Bar '{mb['codice']} - {mb['nome']}': Prima registrazione pulizia da effettuare"
                })
            else:
                last_date = _parse_date_only(p_row["data_pulizia"])
                deadline_date = last_date + timedelta(days=7)
                is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=True)
                if is_due:
                    alerts.append({
                        "id": f"alert-bar-furniture-{mb['id']}-overdue",
                        "tipo": "bar_furniture",
                        "tab": "bar_furniture",
                        "area": "bar",
                        "titolo": "Pulizia mobile Bar",
                        "target_id": mb["id"],
                        "nome_attrezzatura": f"Bar {mb['codice']} - {mb['nome']}",
                        "is_first_time": False,
                        "ultima_registrazione": p_row["data_pulizia"],
                        "scadenza": deadline_date.strftime("%Y-%m-%d"),
                        "overdue_text": overdue_txt,
                        "messaggio": f"Mobile Bar '{mb['codice']} - {mb['nome']}': pulizia {overdue_txt.lower()} (Ultima: {last_date.strftime('%d/%m/%Y')})"
                    })

    # 10. HACCP BAR - Controllo Temperature Frigoriferi Bar (un unico avviso cumulativo se almeno un frigo Bar è scaduto/da registrare)
    if (
        user_has_permission(user, sede_id, "haccp.bar.temp.view")
        or user_has_permission(user, sede_id, "haccp.bar.temp.record")
        or user_has_permission(user, sede_id, "haccp.bar.temp.bulk_record")
    ):
        cursor.execute("SELECT id, nome FROM haccp_frigoriferi WHERE sede_id = ? AND is_active = 1 AND area = 'bar'", (sede_id,))
        bar_overdue = []
        for fr in cursor.fetchall():
            cursor.execute("""
                SELECT data_controllo, ora_controllo, temperatura, esito
                FROM haccp_temperature
                WHERE frigorifero_id = ?
                ORDER BY data_controllo DESC, ora_controllo DESC, id DESC
                LIMIT 1
            """, (fr["id"],))
            t_row = cursor.fetchone()
            if not t_row:
                bar_overdue.append({"id": fr["id"], "nome": fr["nome"], "is_first_time": True, "days_late": 0})
            else:
                last_date = _parse_date_only(t_row["data_controllo"])
                deadline_date = last_date + timedelta(days=1)
                is_due, days_late, _ = _eval_daily_deadline(deadline_date, today, feminine=False)
                if is_due:
                    bar_overdue.append({"id": fr["id"], "nome": fr["nome"], "is_first_time": False, "days_late": days_late})

        if bar_overdue:
            cnt = len(bar_overdue)
            has_past = any((not x["is_first_time"]) and x["days_late"] > 0 for x in bar_overdue)
            has_today = any((not x["is_first_time"]) and x["days_late"] == 0 for x in bar_overdue)
            badge_txt = "Scadute" if has_past else ("In scadenza oggi" if has_today else "Da registrare")
            cnt_lbl = "1 frigorifero da registrare" if cnt == 1 else f"{cnt} frigoriferi da registrare"
            alerts.append({
                "id": "alert-fridges-bar-summary",
                "tipo": "bar_temp",
                "tab": "bar_temp",
                "area": "bar",
                "is_group_summary": True,
                "scaduti_count": cnt,
                "titolo": "Temperature Frigoriferi Bar",
                "target_id": None,
                "nome_attrezzatura": "Temperature Frigoriferi Bar",
                "is_first_time": False,
                "ultima_registrazione": None,
                "scadenza": None,
                "overdue_text": badge_txt,
                "messaggio": f"Sono scadute le registrazioni dei frigoriferi Bar ({cnt_lbl})"
            })

    # 11. HACCP PIZZERIA - Pulizia Mobili Pizzeria (cadenza 7 giorni su data)
    if user_has_permission(user, sede_id, "haccp.pizzeria.furniture.view") or user_has_permission(user, sede_id, "haccp.pizzeria.furniture.record"):
        cursor.execute("SELECT id, codice, nome FROM haccp_mobili WHERE sede_id = ? AND is_active = 1 AND area = 'pizzeria'", (sede_id,))
        for mb in cursor.fetchall():
            cursor.execute("""
                SELECT data_pulizia, ora_pulizia
                FROM haccp_pulizia_mobili
                WHERE mobile_id = ?
                ORDER BY data_pulizia DESC, ora_pulizia DESC, id DESC
                LIMIT 1
            """, (mb["id"],))
            p_row = cursor.fetchone()
            if not p_row:
                alerts.append({
                    "id": f"alert-pizzeria-furniture-{mb['id']}-never",
                    "tipo": "pizzeria_furniture",
                    "tab": "pizzeria_furniture",
                    "area": "pizzeria",
                    "titolo": "Pulizia mobile Pizzeria",
                    "target_id": mb["id"],
                    "nome_attrezzatura": f"Pizzeria {mb['codice']} - {mb['nome']}",
                    "is_first_time": True,
                    "ultima_registrazione": None,
                    "scadenza": None,
                    "overdue_text": "Prima registrazione da effettuare",
                    "messaggio": f"Mobile Pizzeria '{mb['codice']} - {mb['nome']}': Prima registrazione pulizia da effettuare"
                })
            else:
                last_date = _parse_date_only(p_row["data_pulizia"])
                deadline_date = last_date + timedelta(days=7)
                is_due, _, overdue_txt = _eval_daily_deadline(deadline_date, today, feminine=True)
                if is_due:
                    alerts.append({
                        "id": f"alert-pizzeria-furniture-{mb['id']}-overdue",
                        "tipo": "pizzeria_furniture",
                        "tab": "pizzeria_furniture",
                        "area": "pizzeria",
                        "titolo": "Pulizia mobile Pizzeria",
                        "target_id": mb["id"],
                        "nome_attrezzatura": f"Pizzeria {mb['codice']} - {mb['nome']}",
                        "is_first_time": False,
                        "ultima_registrazione": p_row["data_pulizia"],
                        "scadenza": deadline_date.strftime("%Y-%m-%d"),
                        "overdue_text": overdue_txt,
                        "messaggio": f"Mobile Pizzeria '{mb['codice']} - {mb['nome']}': pulizia {overdue_txt.lower()} (Ultima: {last_date.strftime('%d/%m/%Y')})"
                    })

    # Assicura che ogni alert abbia il campo 'area' ('cucina' di default)
    for a in alerts:
        if "area" not in a:
            a["area"] = "cucina"

    conn.close()
    return {"alerts": alerts, "count": len(alerts), "sede_id": sede_id}


# ========================================================
# 8. RESET SELETTIVO SCADENZE & CANCELLAZIONE STORICI HACCP (SOLO ADMIN)
# ========================================================
ALL_ADMIN_HACCP_SECTIONS = [
    "temp",
    "oil",
    "hood",
    "cleaning_walls",
    "cleaning_windows",
    "cleaning_warehouse",
    "cleaning_pantry",
    "pests",
    "furniture",
    "labels",
    "bar_temp",
    "bar_cleaning",
    "bar_furniture",
    "pizzeria_labels",
    "pizzeria_furniture",
]
ALL_ADMIN_HACCP_SECTIONS_SET = set(ALL_ADMIN_HACCP_SECTIONS)


class AdminResetAlertsRequest(BaseModel):
    sede_id: int
    both_sedi: Optional[bool] = False
    sections: Optional[List[str]] = None  # None = resetta tutte le sezioni


class AdminClearHistoryRequest(BaseModel):
    sede_id: int
    both_sedi: Optional[bool] = False
    sections: List[str]


@router.post("/admin-reset-alerts")
def admin_reset_alerts(
    req: AdminResetAlertsRequest,
    user: dict = Depends(get_current_user)
):
    """
    Funzionalità riservata esclusivamente all'amministratore (is_admin == 1).
    Inserisce registrazioni valide, conformi e aggiornate alla data/ora corrente
    (senza note automatiche) per le sezioni selezionate (o tutte se sections è None)
    del locale indicato (o di entrambi i locali se richiesto).
    """
    if not user.get("is_admin"):
        raise HTTPException(
            status_code=403,
            detail="Operazione riservata esclusivamente all'amministratore."
        )

    if req.sections is None:
        selected = set(ALL_ADMIN_HACCP_SECTIONS)
    else:
        selected = {s.strip() for s in req.sections if s and s.strip() in ALL_ADMIN_HACCP_SECTIONS_SET}
        if not selected:
            raise HTTPException(
                status_code=400,
                detail="Seleziona almeno una sezione valida da resettare."
            )

    conn = get_db()
    cursor = conn.cursor()
    now = datetime.now()
    today_str = now.strftime("%Y-%m-%d")
    now_time_str = now.strftime("%H:%M")
    operatore_nome = user.get("nome_completo") or user.get("username") or "Amministratore"
    operatore_str = f"Admin ({operatore_nome})"

    sedi_ids = [req.sede_id]
    if req.both_sedi:
        cursor.execute("SELECT id FROM sedi")
        sedi_ids = [r["id"] for r in cursor.fetchall()]

    for s_id in sedi_ids:
        # 1. Pulizia Cappa (nessuna nota automatica)
        if "hood" in selected:
            year, week, mon_str, sun_str = HaccpService.get_current_iso_week(now.date())
            cursor.execute("""
                INSERT INTO haccp_pulizia_cappa (
                    sede_id, anno, settimana_numero, data_inizio_settimana,
                    data_fine_settimana, data_pulizia, ora_pulizia, operatore, note
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
            """, (s_id, year, week, mon_str, sun_str, today_str, now_time_str, operatore_str))

        # 2a. Controllo Frigoriferi CUCINA (solo area cucina)
        if "temp" in selected:
            cursor.execute("""
                SELECT id, nome, temperatura_target, temperatura_min, temperatura_max
                FROM haccp_frigoriferi
                WHERE sede_id = ? AND is_active = 1 AND COALESCE(area, 'cucina') = 'cucina'
            """, (s_id,))
            for fr in cursor.fetchall():
                fr_dict = dict(fr)
                t_target = fr_dict.get("temperatura_target")
                if t_target is not None:
                    t_val = round(float(t_target), 1)
                else:
                    t_max = fr_dict.get("temperatura_max")
                    t_val = round(float(t_max), 1) if t_max is not None else 4.0
                cursor.execute("""
                    INSERT INTO haccp_temperature (sede_id, frigorifero_id, data_controllo, ora_controllo, temperatura, operatore, esito, azione_correttiva)
                    VALUES (?, ?, ?, ?, ?, ?, 'CONFORME', NULL)
                """, (s_id, fr_dict["id"], today_str, now_time_str, t_val, operatore_str))

        # 2b. Controllo Frigoriferi BAR (solo area bar)
        if "bar_temp" in selected:
            cursor.execute("""
                SELECT id, nome, temperatura_target, temperatura_min, temperatura_max
                FROM haccp_frigoriferi
                WHERE sede_id = ? AND is_active = 1 AND area = 'bar'
            """, (s_id,))
            for fr in cursor.fetchall():
                fr_dict = dict(fr)
                t_target = fr_dict.get("temperatura_target")
                if t_target is not None:
                    t_val = round(float(t_target), 1)
                else:
                    t_max = fr_dict.get("temperatura_max")
                    t_val = round(float(t_max), 1) if t_max is not None else 4.0
                cursor.execute("""
                    INSERT INTO haccp_temperature (sede_id, frigorifero_id, data_controllo, ora_controllo, temperatura, operatore, esito, azione_correttiva)
                    VALUES (?, ?, ?, ?, ?, ?, 'CONFORME', NULL)
                """, (s_id, fr_dict["id"], today_str, now_time_str, t_val, operatore_str))

        # 3. Cambio Olio Friggitrici (nessuna nota automatica)
        if "oil" in selected:
            cursor.execute("""
                SELECT id, nome
                FROM haccp_friggitrici
                WHERE sede_id = ? AND is_active = 1
            """, (s_id,))
            for fg in cursor.fetchall():
                cursor.execute("""
                    INSERT INTO haccp_cambio_olio (sede_id, friggitrice_id, data_cambio, ora_cambio, operatore, note)
                    VALUES (?, ?, ?, ?, ?, NULL)
                """, (s_id, fg["id"], today_str, now_time_str, operatore_str))

        # 4a. Pulizie Generali Cucina (muri, vetri, magazzino, dispensa)
        cleaning_section_map = {
            "cleaning_walls": "muri",
            "cleaning_windows": "vetri",
            "cleaning_warehouse": "magazzino",
            "cleaning_pantry": "dispensa",
        }
        for sec_key, tipo_p in cleaning_section_map.items():
            if sec_key in selected:
                if tipo_p in ("muri", "vetri"):
                    next_scad = HaccpService.add_calendar_month(now).date().isoformat()
                else:
                    next_scad = (now + timedelta(days=7)).date().isoformat()
                cursor.execute("""
                    INSERT INTO haccp_pulizie (sede_id, tipo_pulizia, data_esecuzione, ora_esecuzione, operatore, note, prossima_scadenza)
                    VALUES (?, ?, ?, ?, ?, NULL, ?)
                """, (s_id, tipo_p, today_str, now_time_str, operatore_str, next_scad))

        # 4b. Pulizie Bar attive per sede
        if "bar_cleaning" in selected:
            for bar_cfg in _get_bar_cleaning_items(cursor, s_id, active_only=True):
                next_scad = (now + timedelta(days=bar_cfg["cadenza_giorni"])).date().isoformat()
                cursor.execute("""
                    INSERT INTO haccp_pulizie (sede_id, tipo_pulizia, data_esecuzione, ora_esecuzione, operatore, note, prossima_scadenza)
                    VALUES (?, ?, ?, ?, ?, NULL, ?)
                """, (s_id, bar_cfg["key"], today_str, now_time_str, operatore_str, next_scad))

        # 5. Monitoraggio Infestanti (nessuna nota automatica)
        if "pests" in selected:
            voci_standard = [
                {"id": 1, "nome": "Stato visivo locali e pertinenze", "esito": "CONFORME"},
                {"id": 2, "nome": "Presenza roditori (escrementi, tracce)", "esito": "ASSENTE"},
                {"id": 3, "nome": "Presenza insetti striscianti (blatte, formiche)", "esito": "ASSENTE"},
                {"id": 4, "nome": "Presenza insetti volanti (mosche, moscerini)", "esito": "ASSENTE"},
                {"id": 5, "nome": "Integrità zanzariere e barriere antintrusione", "esito": "CONFORME"},
                {"id": 6, "nome": "Controllo trappole a luce UV / piastre collanti", "esito": "CONFORME"},
                {"id": 7, "nome": "Controllo erogatori esche esterne (se presenti)", "esito": "CONFORME"},
                {"id": 8, "nome": "Chiusura ermetica contenitori rifiuti e farine", "esito": "CONFORME"}
            ]
            prossima_scad_pests = HaccpService.add_calendar_month(now).date().isoformat()
            cursor.execute("""
                INSERT INTO haccp_infestanti (sede_id, data_controllo, ora_controllo, operatore, has_presenze, risposte_json, note_generali, prossima_scadenza)
                VALUES (?, ?, ?, ?, 0, ?, NULL, ?)
            """, (s_id, today_str, now_time_str, operatore_str, json.dumps(voci_standard), prossima_scad_pests))

        # 6a. Pulizia Mobili CUCINA
        if "furniture" in selected:
            cursor.execute("""
                SELECT id, codice, nome
                FROM haccp_mobili
                WHERE sede_id = ? AND is_active = 1 AND COALESCE(area, 'cucina') = 'cucina'
            """, (s_id,))
            for mb in cursor.fetchall():
                cursor.execute("""
                    INSERT INTO haccp_pulizia_mobili (sede_id, mobile_id, data_pulizia, ora_pulizia, operatore, note)
                    VALUES (?, ?, ?, ?, ?, NULL)
                """, (s_id, mb["id"], today_str, now_time_str, operatore_str))

        # 6b. Pulizia Mobili BAR
        if "bar_furniture" in selected:
            cursor.execute("""
                SELECT id, codice, nome
                FROM haccp_mobili
                WHERE sede_id = ? AND is_active = 1 AND area = 'bar'
            """, (s_id,))
            for mb in cursor.fetchall():
                cursor.execute("""
                    INSERT INTO haccp_pulizia_mobili (sede_id, mobile_id, data_pulizia, ora_pulizia, operatore, note)
                    VALUES (?, ?, ?, ?, ?, NULL)
                """, (s_id, mb["id"], today_str, now_time_str, operatore_str))

        # 6c. Pulizia Mobili PIZZERIA
        if "pizzeria_furniture" in selected:
            cursor.execute("""
                SELECT id, codice, nome
                FROM haccp_mobili
                WHERE sede_id = ? AND is_active = 1 AND area = 'pizzeria'
            """, (s_id,))
            for mb in cursor.fetchall():
                cursor.execute("""
                    INSERT INTO haccp_pulizia_mobili (sede_id, mobile_id, data_pulizia, ora_pulizia, operatore, note)
                    VALUES (?, ?, ?, ?, ?, NULL)
                """, (s_id, mb["id"], today_str, now_time_str, operatore_str))

        # 7a. Reset avvisi scadenza etichette CUCINA
        if "labels" in selected:
            cursor.execute("""
                UPDATE haccp_lotti
                SET stato_scadenza = 'CONSUMATO'
                WHERE sede_id = ? AND COALESCE(area, 'cucina') = 'cucina'
                  AND avviso_scadenza = 1 AND stato_scadenza = 'ATTIVO'
            """, (s_id,))
            cursor.execute("""
                UPDATE haccp_etichette
                SET stato_scadenza = 'CONSUMATO'
                WHERE sede_id = ? AND COALESCE(area, 'cucina') = 'cucina'
                  AND avviso_scadenza = 1 AND stato_scadenza = 'ATTIVO'
            """, (s_id,))

        # 7b. Reset avvisi scadenza etichette PIZZERIA
        if "pizzeria_labels" in selected:
            cursor.execute("""
                UPDATE haccp_lotti
                SET stato_scadenza = 'CONSUMATO'
                WHERE sede_id = ? AND area = 'pizzeria'
                  AND avviso_scadenza = 1 AND stato_scadenza = 'ATTIVO'
            """, (s_id,))
            cursor.execute("""
                UPDATE haccp_etichette
                SET stato_scadenza = 'CONSUMATO'
                WHERE sede_id = ? AND area = 'pizzeria'
                  AND avviso_scadenza = 1 AND stato_scadenza = 'ATTIVO'
            """, (s_id,))

    conn.commit()
    conn.close()

    is_all = len(selected) == len(ALL_ADMIN_HACCP_SECTIONS)
    msg = (
        "Tutti i controlli e le pulizie sono stati registrati come eseguiti e conformi."
        if is_all
        else f"Reset scadenze completato per {len(selected)} sezioni selezionate."
    )
    return {
        "success": True,
        "message": msg,
        "sections_reset": sorted(list(selected)),
        "sedi_aggiornate": sedi_ids
    }


@router.post("/admin-clear-history")
def admin_clear_history(
    req: AdminClearHistoryRequest,
    user: dict = Depends(get_current_user)
):
    """
    Funzionalità riservata esclusivamente all'amministratore (is_admin == 1).
    Cancella permanentemente le registrazioni storiche delle sole sezioni selezionate
    per il locale indicato (o per entrambi i locali se richiesto), lasciando intatte
    tutte le anagrafiche (frigoriferi, friggitrici, mobili, attività bar, prodotti).
    """
    if not user.get("is_admin"):
        raise HTTPException(
            status_code=403,
            detail="Operazione riservata esclusivamente all'amministratore."
        )

    selected = {s.strip() for s in (req.sections or []) if s and s.strip() in ALL_ADMIN_HACCP_SECTIONS_SET}
    if not selected:
        raise HTTPException(
            status_code=400,
            detail="Seleziona almeno una sezione di cui cancellare lo storico."
        )

    conn = get_db()
    cursor = conn.cursor()

    sedi_ids = [req.sede_id]
    if req.both_sedi:
        cursor.execute("SELECT id FROM sedi")
        sedi_ids = [r["id"] for r in cursor.fetchall()]

    deleted_counts: Dict[str, int] = {}

    def _add_deleted(sec_key: str, count: int):
        deleted_counts[sec_key] = deleted_counts.get(sec_key, 0) + max(0, int(count or 0))

    for s_id in sedi_ids:
        if "temp" in selected:
            cursor.execute("""
                DELETE FROM haccp_temperature
                WHERE sede_id = ?
                  AND frigorifero_id IN (
                      SELECT id FROM haccp_frigoriferi WHERE sede_id = ? AND COALESCE(area, 'cucina') = 'cucina'
                  )
            """, (s_id, s_id))
            _add_deleted("temp", cursor.rowcount)

        if "bar_temp" in selected:
            cursor.execute("""
                DELETE FROM haccp_temperature
                WHERE sede_id = ?
                  AND frigorifero_id IN (
                      SELECT id FROM haccp_frigoriferi WHERE sede_id = ? AND area = 'bar'
                  )
            """, (s_id, s_id))
            _add_deleted("bar_temp", cursor.rowcount)

        if "oil" in selected:
            cursor.execute("DELETE FROM haccp_cambio_olio WHERE sede_id = ?", (s_id,))
            _add_deleted("oil", cursor.rowcount)

        if "hood" in selected:
            cursor.execute("DELETE FROM haccp_pulizia_cappa WHERE sede_id = ?", (s_id,))
            _add_deleted("hood", cursor.rowcount)

        cleaning_del_map = {
            "cleaning_walls": "muri",
            "cleaning_windows": "vetri",
            "cleaning_warehouse": "magazzino",
            "cleaning_pantry": "dispensa",
        }
        for sec_key, tipo_p in cleaning_del_map.items():
            if sec_key in selected:
                cursor.execute(
                    "DELETE FROM haccp_pulizie WHERE sede_id = ? AND tipo_pulizia = ?",
                    (s_id, tipo_p)
                )
                _add_deleted(sec_key, cursor.rowcount)

        if "bar_cleaning" in selected:
            all_bar_keys = [item["key"] for item in _get_bar_cleaning_items(cursor, s_id, active_only=False)]
            if all_bar_keys:
                placeholders = ",".join(["?"] * len(all_bar_keys))
                cursor.execute(
                    f"DELETE FROM haccp_pulizie WHERE sede_id = ? AND (tipo_pulizia IN ({placeholders}) OR tipo_pulizia LIKE 'bar_%')",
                    [s_id] + all_bar_keys
                )
            else:
                cursor.execute(
                    "DELETE FROM haccp_pulizie WHERE sede_id = ? AND tipo_pulizia LIKE 'bar_%'",
                    (s_id,)
                )
            _add_deleted("bar_cleaning", cursor.rowcount)

        if "pests" in selected:
            cursor.execute("DELETE FROM haccp_infestanti WHERE sede_id = ?", (s_id,))
            _add_deleted("pests", cursor.rowcount)

        if "furniture" in selected:
            cursor.execute("""
                DELETE FROM haccp_pulizia_mobili
                WHERE sede_id = ?
                  AND mobile_id IN (
                      SELECT id FROM haccp_mobili WHERE sede_id = ? AND COALESCE(area, 'cucina') = 'cucina'
                  )
            """, (s_id, s_id))
            _add_deleted("furniture", cursor.rowcount)

        if "bar_furniture" in selected:
            cursor.execute("""
                DELETE FROM haccp_pulizia_mobili
                WHERE sede_id = ?
                  AND mobile_id IN (
                      SELECT id FROM haccp_mobili WHERE sede_id = ? AND area = 'bar'
                  )
            """, (s_id, s_id))
            _add_deleted("bar_furniture", cursor.rowcount)

        if "pizzeria_furniture" in selected:
            cursor.execute("""
                DELETE FROM haccp_pulizia_mobili
                WHERE sede_id = ?
                  AND mobile_id IN (
                      SELECT id FROM haccp_mobili WHERE sede_id = ? AND area = 'pizzeria'
                  )
            """, (s_id, s_id))
            _add_deleted("pizzeria_furniture", cursor.rowcount)

        if "labels" in selected:
            cursor.execute("DELETE FROM haccp_etichette WHERE sede_id = ? AND COALESCE(area, 'cucina') = 'cucina'", (s_id,))
            cnt_et = max(0, cursor.rowcount)
            cursor.execute("DELETE FROM haccp_lotti WHERE sede_id = ? AND COALESCE(area, 'cucina') = 'cucina'", (s_id,))
            cnt_lot = max(0, cursor.rowcount)
            _add_deleted("labels", cnt_et + cnt_lot)

        if "pizzeria_labels" in selected:
            cursor.execute("DELETE FROM haccp_etichette WHERE sede_id = ? AND area = 'pizzeria'", (s_id,))
            cnt_et = max(0, cursor.rowcount)
            cursor.execute("DELETE FROM haccp_lotti WHERE sede_id = ? AND area = 'pizzeria'", (s_id,))
            cnt_lot = max(0, cursor.rowcount)
            _add_deleted("pizzeria_labels", cnt_et + cnt_lot)

    conn.commit()
    conn.close()

    total_deleted = sum(deleted_counts.values())
    return {
        "success": True,
        "message": f"Storico cancellato per {len(selected)} sezioni ({total_deleted} registrazioni eliminate).",
        "sections_cleared": sorted(list(selected)),
        "deleted_counts": deleted_counts,
        "total_deleted": total_deleted,
        "sedi_aggiornate": sedi_ids
    }


# ========================================================
# 9. ESPORTAZIONE PDF STORICO PER SINGOLA SEZIONE HACCP (SOLO ADMIN)
# ========================================================
@router.get("/export/pdf")
def export_haccp_section_pdf(
    sede_id: int = Query(...),
    section: str = Query(...),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    inline: bool = Query(False),
    user: dict = Depends(get_current_user),
):
    """
    Genera e restituisce un file PDF A4 ufficiale con lo storico delle registrazioni
    della singola sezione HACCP scelta nell'intervallo di date richiesto.
    Riservato ESCLUSIVAMENTE all'amministratore (is_admin == 1).
    """
    if not user.get("is_admin"):
        raise HTTPException(
            status_code=403,
            detail="Esportazione PDF riservata esclusivamente all'amministratore."
        )

    sec = (section or "").strip().lower()
    allowed_sections = {
        "temp", "oil", "hood",
        "cleaning_walls", "cleaning_windows", "cleaning_warehouse", "cleaning_pantry",
        "pests", "furniture",
        "bar_temp", "bar_cleaning", "bar_furniture",
        "pizzeria_furniture",
    }
    if sec not in allowed_sections:
        raise HTTPException(status_code=400, detail=f"Sezione HACCP non valida per l'esportazione PDF: '{sec}'.")

    today = datetime.now().date()
    d_to = (date_to or today.strftime("%Y-%m-%d")).strip()[:10]
    d_from = (date_from or (today - timedelta(days=30)).strftime("%Y-%m-%d")).strip()[:10]

    # Valida formato YYYY-MM-DD
    try:
        dt_from = datetime.strptime(d_from, "%Y-%m-%d").date()
        dt_to = datetime.strptime(d_to, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail="Formato date non valido. Utilizzare YYYY-MM-DD.")
    if dt_from > dt_to:
        dt_from, dt_to = dt_to, dt_from
        d_from, d_to = dt_from.strftime("%Y-%m-%d"), dt_to.strftime("%Y-%m-%d")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM sedi WHERE id = ?", (sede_id,))
    sede_row = cursor.fetchone()
    venue_info = dict(sede_row) if sede_row else {"id": sede_id, "nome": f"Sede {sede_id}", "codice": f"S{sede_id}"}
    venue_slug = (venue_info.get("codice") or f"Sede{sede_id}").upper()
    generated_by = user.get("nome_completo") or user.get("username") or "Amministratore"

    section_title = ""
    area_label = "AREA CUCINA"
    accent_hex = "#047857" # emerald-700
    subtitle_note = ""
    headers: List[str] = []
    rows_out: List[List[Any]] = []
    col_widths_mm: List[float] = []
    summary_items: List[Any] = []
    file_slug = sec

    if sec in ("temp", "bar_temp"):
        is_bar = (sec == "bar_temp")
        area_val = "bar" if is_bar else "cucina"
        section_title = "Temperature Frigoriferi Bar" if is_bar else "Temperature Frigoriferi Cucina"
        area_label = "AREA BAR" if is_bar else "AREA CUCINA"
        accent_hex = "#0e7490" if is_bar else "#0369a1"
        subtitle_note = "Controllo giornaliero temperature frigoriferi positivi (+4°C) e freezer (-18°C)."
        file_slug = "Temperature_Bar" if is_bar else "Temperature_Cucina"

        cursor.execute("""
            SELECT t.data_controllo, t.ora_controllo, t.temperatura, t.esito, t.operatore, t.azione_correttiva,
                   f.nome as frigo_nome, f.temperatura_target
            FROM haccp_temperature t
            JOIN haccp_frigoriferi f ON t.frigorifero_id = f.id
            WHERE t.sede_id = ? AND COALESCE(f.area, 'cucina') = ?
              AND t.data_controllo >= ? AND t.data_controllo <= ?
            ORDER BY t.data_controllo DESC, t.ora_controllo DESC, t.id DESC
        """, (sede_id, area_val, d_from, d_to))
        recs = [dict(r) for r in cursor.fetchall()]

        tot = len(recs)
        tot_c = sum(1 for r in recs if r.get("esito") == "CONFORME")
        tot_nc = tot - tot_c
        summary_items = [
            ("Totale rilevazioni", str(tot)),
            ("Conformi (C)", str(tot_c)),
            ("Non Conformi (NC)", str(tot_nc)),
        ]
        headers = ["Data & Ora", "Frigorifero / Freezer", "Target", "Rilevata", "Esito", "Operatore", "Azione Correttiva"]
        col_widths_mm = [27, 42, 16, 17, 15, 29, 36]
        for r in recs:
            is_c = r.get("esito") == "CONFORME"
            t_target = r.get("temperatura_target")
            target_str = f"{'+' if t_target > 0 else ''}{float(t_target):.1f}°C" if t_target is not None else "-"
            temp_val = float(r["temperatura"])
            temp_str = f"{'+' if temp_val > 0 else ''}{temp_val:.1f}°C"
            rows_out.append([
                _fmt_datetime(r["data_controllo"], r["ora_controllo"]),
                {"text": r["frigo_nome"], "bold": True},
                {"text": target_str, "align": "center"},
                {"text": temp_str, "bold": True, "align": "center", "color": "#047857" if is_c else "#be123c"},
                {"text": "C" if is_c else "NC", "bold": True, "align": "center", "color": "#047857" if is_c else "#be123c"},
                r.get("operatore") or "-",
                r.get("azione_correttiva") or "-",
            ])

    elif sec == "oil":
        section_title = "Cambio Olio Friggitrici"
        area_label = "AREA CUCINA"
        accent_hex = "#b45309"
        subtitle_note = "Registro sostituzioni olio friggitrici (cadenza settimanale / max 7 giorni)."
        file_slug = "Cambio_Olio_Friggitrici"

        cursor.execute("""
            SELECT o.data_cambio, o.ora_cambio, o.operatore, o.note, fg.nome as friggitrice_nome
            FROM haccp_cambio_olio o
            JOIN haccp_friggitrici fg ON o.friggitrice_id = fg.id
            WHERE o.sede_id = ? AND o.data_cambio >= ? AND o.data_cambio <= ?
            ORDER BY o.data_cambio DESC, o.ora_cambio DESC, o.id DESC
        """, (sede_id, d_from, d_to))
        recs = [dict(r) for r in cursor.fetchall()]

        summary_items = [
            ("Totale cambi olio", str(len(recs))),
            ("Cadenza prevista", "Ogni 7 giorni"),
        ]
        headers = ["Data & Ora", "Friggitrice", "Operatore", "Note / Dettagli"]
        col_widths_mm = [32, 42, 42, 66]
        for r in recs:
            rows_out.append([
                _fmt_datetime(r["data_cambio"], r["ora_cambio"]),
                {"text": r["friggitrice_nome"], "bold": True},
                r.get("operatore") or "-",
                r.get("note") or "-",
            ])

    elif sec == "hood":
        section_title = "Pulizia Cappa di Aspirazione"
        area_label = "AREA CUCINA"
        accent_hex = "#4338ca"
        subtitle_note = "Registro settimanale sgrassaggio filtri e pulizia cappa aspirazione fumi."
        file_slug = "Pulizia_Cappa"

        cursor.execute("""
            SELECT data_pulizia, ora_pulizia, anno, settimana_numero, data_inizio_settimana, data_fine_settimana, operatore, note
            FROM haccp_pulizia_cappa
            WHERE sede_id = ? AND data_pulizia >= ? AND data_pulizia <= ?
            ORDER BY data_pulizia DESC, ora_pulizia DESC, id DESC
        """, (sede_id, d_from, d_to))
        recs = [dict(r) for r in cursor.fetchall()]

        summary_items = [
            ("Totale pulizie cappa", str(len(recs))),
            ("Cadenza prevista", "Settimanale (7 giorni)"),
        ]
        headers = ["Data & Ora", "Settimana ISO", "Operatore", "Note / Prodotti"]
        col_widths_mm = [32, 44, 40, 66]
        for r in recs:
            sett_txt = f"Sett. {r['settimana_numero']}/{r['anno']}"
            if r.get("data_inizio_settimana") and r.get("data_fine_settimana"):
                sett_txt += f" ({_fmt_date(r['data_inizio_settimana'])} - {_fmt_date(r['data_fine_settimana'])})"
            rows_out.append([
                _fmt_datetime(r["data_pulizia"], r["ora_pulizia"]),
                sett_txt,
                r.get("operatore") or "-",
                r.get("note") or "-",
            ])

    elif sec in ("cleaning_walls", "cleaning_windows", "cleaning_warehouse", "cleaning_pantry"):
        cfg_map = {
            "cleaning_walls": ("muri", "Pulizia Muri e Pareti", "Mensile (1 mese)", "#6d28d9", "Pulizia_Muri"),
            "cleaning_windows": ("vetri", "Pulizia Vetri e Infissi", "Mensile (1 mese)", "#1d4ed8", "Pulizia_Vetri"),
            "cleaning_warehouse": ("magazzino", "Pulizia Magazzino e Scorte", "Settimanale (7 giorni)", "#0f766e", "Pulizia_Magazzino"),
            "cleaning_pantry": ("dispensa", "Pulizia Dispensa", "Settimanale (7 giorni)", "#b45309", "Pulizia_Dispensa"),
        }
        tipo_db, section_title, cadenza_lbl, accent_hex, file_slug = cfg_map[sec]
        area_label = "AREA CUCINA"
        subtitle_note = f"Registro sanificazione periodica - cadenza {cadenza_lbl.lower()}."

        cursor.execute("""
            SELECT data_esecuzione, ora_esecuzione, operatore, prossima_scadenza, note
            FROM haccp_pulizie
            WHERE sede_id = ? AND tipo_pulizia = ? AND data_esecuzione >= ? AND data_esecuzione <= ?
            ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC
        """, (sede_id, tipo_db, d_from, d_to))
        recs = [dict(r) for r in cursor.fetchall()]

        summary_items = [
            ("Totale interventi", str(len(recs))),
            ("Cadenza prevista", cadenza_lbl),
        ]
        headers = ["Data & Ora", "Operatore", "Prossima Scadenza", "Note / Prodotti Utilizzati"]
        col_widths_mm = [34, 44, 30, 74]
        for r in recs:
            rows_out.append([
                _fmt_datetime(r["data_esecuzione"], r["ora_esecuzione"]),
                {"text": r.get("operatore") or "-", "bold": True},
                {"text": _fmt_date(r.get("prossima_scadenza")), "align": "center", "color": "#047857", "bold": True},
                r.get("note") or "-",
            ])

    elif sec == "pests":
        section_title = "Monitoraggio Infestanti"
        area_label = "AREA CUCINA"
        accent_hex = "#be123c"
        subtitle_note = "Controllo periodico mensile infestanti (8 voci di verifica HACCP)."
        file_slug = "Monitoraggio_Infestanti"

        cursor.execute("""
            SELECT data_controllo, ora_controllo, operatore, has_presenze, risposte_json, note_generali, prossima_scadenza
            FROM haccp_infestanti
            WHERE sede_id = ? AND data_controllo >= ? AND data_controllo <= ?
            ORDER BY data_controllo DESC, ora_controllo DESC, id DESC
        """, (sede_id, d_from, d_to))
        recs = [dict(r) for r in cursor.fetchall()]

        tot_pres = sum(1 for r in recs if r.get("has_presenze"))
        summary_items = [
            ("Totale verifiche", str(len(recs))),
            ("Esiti regolari", str(len(recs) - tot_pres)),
            ("Con segnalazioni", str(tot_pres)),
        ]
        headers = ["Data & Ora", "Esito", "Dettaglio Verifica / Segnalazioni", "Operatore", "Prossima Scad."]
        col_widths_mm = [28, 22, 74, 32, 26]
        for r in recs:
            has_p = bool(r.get("has_presenze"))
            detail_parts = []
            try:
                risposte = json.loads(r.get("risposte_json") or "[]")
            except Exception:
                risposte = []
            if has_p and risposte:
                pres_list = []
                for item in risposte:
                    es = str(item.get("esito") or "").upper()
                    if es == "PRESENZA":
                        v_name = item.get("voce") or item.get("nome") or "Voce"
                        zona = item.get("zona") or ""
                        note_i = item.get("note") or ""
                        extra = " - ".join([x for x in [zona, note_i] if x])
                        pres_list.append(f"{v_name}" + (f" ({extra})" if extra else ""))
                if pres_list:
                    detail_parts.append("Presenze rilevate: " + "; ".join(pres_list))
            else:
                detail_parts.append("Tutte le 8 voci regolari (nessuna presenza rilevata)")

            if r.get("note_generali"):
                detail_parts.append(f"Note: {r['note_generali']}")

            rows_out.append([
                _fmt_datetime(r["data_controllo"], r["ora_controllo"]),
                {
                    "text": "SEGNALAZIONE" if has_p else "REGOLARE",
                    "bold": True,
                    "align": "center",
                    "color": "#be123c" if has_p else "#047857",
                },
                " | ".join(detail_parts),
                r.get("operatore") or "-",
                {"text": _fmt_date(r.get("prossima_scadenza")), "align": "center"},
            ])

    elif sec in ("furniture", "bar_furniture", "pizzeria_furniture"):
        if sec == "bar_furniture":
            area_val = "bar"
            section_title = "Pulizia Mobili Bar"
            area_label = "AREA BAR"
            accent_hex = "#7e22ce"
            file_slug = "Pulizia_Mobili_Bar"
        elif sec == "pizzeria_furniture":
            area_val = "pizzeria"
            section_title = "Pulizia Mobili Pizzeria"
            area_label = "AREA PIZZERIA"
            accent_hex = "#be123c"
            file_slug = "Pulizia_Mobili_Pizzeria"
        else:
            area_val = "cucina"
            section_title = "Pulizia Mobili Cucina"
            area_label = "AREA CUCINA"
            accent_hex = "#7e22ce"
            file_slug = "Pulizia_Mobili_Cucina"
        subtitle_note = "Registro sanificazione settimanale (7 giorni) mobili e piani numerati."

        cursor.execute("""
            SELECT p.data_pulizia, p.ora_pulizia, p.operatore, p.note, m.codice, m.nome as mobile_nome
            FROM haccp_pulizia_mobili p
            JOIN haccp_mobili m ON p.mobile_id = m.id
            WHERE p.sede_id = ? AND COALESCE(m.area, 'cucina') = ?
              AND p.data_pulizia >= ? AND p.data_pulizia <= ?
            ORDER BY p.data_pulizia DESC, p.ora_pulizia DESC, p.id DESC
        """, (sede_id, area_val, d_from, d_to))
        recs = [dict(r) for r in cursor.fetchall()]

        distinct_mob = len(set(r["codice"] for r in recs))
        summary_items = [
            ("Totale pulizie mobili", str(len(recs))),
            ("Mobili sanificati", str(distinct_mob)),
            ("Cadenza prevista", "Ogni 7 giorni"),
        ]
        headers = ["Data & Ora", "Codice", "Mobile / Piano di Lavoro", "Operatore", "Note / Prodotti"]
        col_widths_mm = [30, 18, 50, 34, 50]
        for r in recs:
            rows_out.append([
                _fmt_datetime(r["data_pulizia"], r["ora_pulizia"]),
                {"text": r.get("codice") or "-", "bold": True, "align": "center", "color": "#6b21a8"},
                {"text": r.get("mobile_nome") or "-", "bold": True},
                r.get("operatore") or "-",
                r.get("note") or "-",
            ])

    elif sec == "bar_cleaning":
        section_title = "Pulizie del Bar"
        area_label = "AREA BAR"
        accent_hex = "#d97706"
        subtitle_note = "Registro pulizie attrezzature, vetrine e zone Bar."
        file_slug = "Pulizie_Bar"

        all_bar_items = _get_bar_cleaning_items(cursor, sede_id, active_only=False)
        active_bar_count = sum(1 for i in all_bar_items if i.get("is_active"))
        bar_map = {item["key"]: item for item in all_bar_items}
        bar_keys = list(bar_map.keys())
        recs = []
        if bar_keys:
            placeholders = ",".join(["?"] * len(bar_keys))
            cursor.execute(f"""
                SELECT tipo_pulizia, data_esecuzione, ora_esecuzione, operatore, prossima_scadenza, note
                FROM haccp_pulizie
                WHERE sede_id = ? AND tipo_pulizia IN ({placeholders})
                  AND data_esecuzione >= ? AND data_esecuzione <= ?
                ORDER BY data_esecuzione DESC, ora_esecuzione DESC, id DESC
            """, [sede_id] + bar_keys + [d_from, d_to])
            recs = [dict(r) for r in cursor.fetchall()]

        summary_items = [
            ("Totale pulizie Bar", str(len(recs))),
            ("Attività attive monitorate", str(active_bar_count)),
        ]
        headers = ["Data & Ora", "Attività / Zona Bar", "Operatore", "Prossima Scad.", "Note / Prodotti"]
        col_widths_mm = [29, 50, 32, 25, 46]
        for r in recs:
            cfg = bar_map.get(r["tipo_pulizia"], {})
            rows_out.append([
                _fmt_datetime(r["data_esecuzione"], r["ora_esecuzione"]),
                {"text": cfg.get("nome", r["tipo_pulizia"]), "bold": True},
                r.get("operatore") or "-",
                {"text": _fmt_date(r.get("prossima_scadenza")), "align": "center", "color": "#047857", "bold": True},
                r.get("note") or "-",
            ])

    conn.close()

    pdf_bytes = build_haccp_section_pdf(
        section_title=section_title,
        area_label=area_label,
        venue_info=venue_info,
        date_from=d_from,
        date_to=d_to,
        generated_by=generated_by,
        headers=headers,
        rows=rows_out,
        col_widths_mm=col_widths_mm,
        summary_items=summary_items,
        accent_hex=accent_hex,
        subtitle_note=subtitle_note,
    )

    filename = f"HACCP_{file_slug}_{venue_slug}_{d_from}_{d_to}.pdf"
    disposition = "inline" if inline else "attachment"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'{disposition}; filename="{filename}"',
            "X-Filename": filename,
        },
    )
