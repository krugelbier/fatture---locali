# Authentication API Routes
from fastapi import APIRouter, HTTPException, Request, Header, Depends
from pydantic import BaseModel
from typing import Optional
from app.database import get_db
from app.services.auth_service import (
    verify_password, hash_password, create_session, extend_session,
    revoke_session, get_current_user_from_token,
    record_login_log, record_logout_log, close_expired_non_admin_sessions
)

router = APIRouter(prefix="/api/auth", tags=["Autenticazione"])

class LoginRequest(BaseModel):
    username: str
    password: str

class LogoutRequest(BaseModel):
    reason: Optional[str] = "MANUALE"

class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str

def get_current_user(authorization: Optional[str] = Header(None)) -> dict:
    token = None
    if authorization and authorization.startswith("Bearer "):
        token = authorization[7:].strip()
    
    if not token:
        raise HTTPException(status_code=401, detail="Sessione non valida o mancante. Effettua l'accesso.")

    conn = get_db()
    user = get_current_user_from_token(conn, token)
    if not user:
        close_expired_non_admin_sessions(conn)
        conn.close()
        raise HTTPException(status_code=401, detail="Sessione scaduta o account disattivato. Riaccedi.")
    conn.close()
    return user

@router.post("/login")
def login(req: LoginRequest, request: Request):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, username, password_hash, salt, password_plain, nome_completo, is_admin, is_active
        FROM utenti
        WHERE username = ?
    """, (req.username.strip(),))
    user_row = cursor.fetchone()

    if not user_row:
        conn.close()
        raise HTTPException(status_code=401, detail="Nome utente o password errati.")

    user = dict(user_row)
    if not user.get("is_active"):
        conn.close()
        raise HTTPException(status_code=403, detail="Account disattivato. Contatta l'amministratore.")

    if not verify_password(req.password, user["password_hash"], user["salt"]):
        conn.close()
        raise HTTPException(status_code=401, detail="Nome utente o password errati.")

    # Aggiorna password_plain se era mancante (per account creati prima dell'aggiornamento)
    if not user.get("password_plain"):
        cursor.execute("UPDATE utenti SET password_plain = ? WHERE id = ?", (req.password, user["id"]))
        conn.commit()

    # L'amministratore resta sempre connesso (365 gg); gli utenti standard scadono lato server dopo 10 min + 15 sec (rinnovabili da conferma 'Rimani connesso')
    if user.get("is_admin"):
        token = create_session(conn, user["id"], days_valid=365)
    else:
        token = create_session(conn, user["id"], minutes_valid=10, extra_seconds=15)

    # Estrae IP reale (anche dietro proxy Railway) e User-Agent per il registro accessi
    forwarded_for = request.headers.get("x-forwarded-for") if request else None
    if forwarded_for:
        client_ip = forwarded_for.split(",")[0].strip()
    elif request and request.client:
        client_ip = request.client.host
    else:
        client_ip = None
    user_agent = request.headers.get("user-agent") if request else None

    record_login_log(
        conn,
        user_id=user["id"],
        username=user["username"],
        nome_completo=user.get("nome_completo") or user["username"],
        is_admin=bool(user.get("is_admin")),
        token=token,
        ip_address=client_ip,
        user_agent=user_agent,
    )

    full_user = get_current_user_from_token(conn, token)
    conn.close()

    return {
        "success": True,
        "session_token": token,
        "token": token,
        "user": full_user
    }

@router.get("/me")
def get_me(user: dict = Depends(get_current_user)):
    return {"user": user}

@router.post("/keep-alive")
def keep_alive_session(
    authorization: Optional[str] = Header(None),
    user: dict = Depends(get_current_user)
):
    """Rinnova lato server la sessione di un utente standard per altri 10 minuti dopo conferma."""
    if not user.get("is_admin") and authorization and authorization.startswith("Bearer "):
        token = authorization[7:].strip()
        conn = get_db()
        extend_session(conn, token, minutes_valid=10, extra_seconds=15)
        conn.close()
    return {"success": True, "extended_minutes": 10}

@router.post("/logout")
def logout(
    req: Optional[LogoutRequest] = None,
    authorization: Optional[str] = Header(None)
):
    if authorization and authorization.startswith("Bearer "):
        token = authorization[7:].strip()
        reason = (req.reason if req and req.reason else "MANUALE")
        conn = get_db()
        record_logout_log(conn, token, reason=reason)
        revoke_session(conn, token)
        conn.close()
    return {"success": True, "message": "Disconnesso con successo."}

@router.post("/change-password")
def change_password(req: ChangePasswordRequest, user: dict = Depends(get_current_user)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT password_hash, salt FROM utenti WHERE id = ?", (user["id"],))
    row = cursor.fetchone()
    if not row or not verify_password(req.current_password, row["password_hash"], row["salt"]):
        conn.close()
        raise HTTPException(status_code=400, detail="Password attuale non corretta.")

    new_hash, new_salt = hash_password(req.new_password)
    cursor.execute("""
        UPDATE utenti
        SET password_hash = ?, salt = ?, password_plain = ?
        WHERE id = ?
    """, (new_hash, new_salt, req.new_password, user["id"]))
    conn.commit()
    conn.close()
    return {"success": True, "message": "Password aggiornata con successo."}
