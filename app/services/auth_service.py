# Authentication and Authorization Service for Fatture Locali & HACCP
import os
import hashlib
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Dict, Any, List, Optional
from fastapi import HTTPException, Security, Depends, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

security = HTTPBearer(auto_error=False)

def hash_password(password: str, salt: Optional[str] = None) -> tuple[str, str]:
    """Genera hash sicuro della password utilizzando PBKDF2-HMAC-SHA256 con salt casuale"""
    if not salt:
        salt = secrets.token_hex(16)
    pw_hash = hashlib.pbkdf2_hmac(
        'sha256',
        password.encode('utf-8'),
        salt.encode('utf-8'),
        100000
    ).hex()
    return pw_hash, salt

def verify_password(password: str, stored_hash: str, salt: str) -> bool:
    """Verifica se la password corrisponde all'hash salvato"""
    computed_hash, _ = hash_password(password, salt)
    return secrets.compare_digest(computed_hash, stored_hash)

def create_session(
    conn: sqlite3.Connection,
    user_id: int,
    days_valid: int = 7,
    minutes_valid: Optional[int] = None,
    extra_seconds: int = 0
) -> str:
    """Crea una nuova sessione e restituisce il token univoco"""
    token = secrets.token_urlsafe(32)
    if minutes_valid is not None:
        delta = timedelta(minutes=minutes_valid, seconds=extra_seconds)
    else:
        delta = timedelta(days=days_valid, seconds=extra_seconds)
    expires_at = (datetime.now() + delta).strftime("%Y-%m-%d %H:%M:%S")
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO sessioni (token, utente_id, expires_at)
        VALUES (?, ?, ?)
    """, (token, user_id, expires_at))
    conn.commit()
    return token


def extend_session(
    conn: sqlite3.Connection,
    token: str,
    minutes_valid: int = 10,
    extra_seconds: int = 15
) -> Optional[str]:
    """Rinnova la scadenza lato server di una sessione attiva (es. dopo conferma 'Rimani connesso')."""
    if not token:
        return None
    new_exp = (datetime.now() + timedelta(minutes=minutes_valid, seconds=extra_seconds)).strftime("%Y-%m-%d %H:%M:%S")
    cursor = conn.cursor()
    cursor.execute("UPDATE sessioni SET expires_at = ? WHERE token = ?", (new_exp, token))
    conn.commit()
    return new_exp


def close_expired_non_admin_sessions(conn: sqlite3.Connection) -> int:
    """
    Chiude automaticamente lato server tutte le sessioni non-admin scadute (anche se l'utente ha chiuso
    il browser o spento lo schermo del tablet/smartphone senza inviare /api/auth/logout),
    aggiornando l'orario di uscita nel registro log_accessi_utenti e ripulendo sessioni.
    Gli account amministratore (is_admin = 1) restano sempre connessi e non vengono mai toccati.
    """
    now_srv = datetime.now()
    now_it = get_italy_now()
    tz_offset = now_it - now_srv

    cursor = conn.cursor()
    cursor.execute("""
        SELECT l.id, l.session_token, l.login_at, s.expires_at AS sess_exp
        FROM log_accessi_utenti l
        LEFT JOIN sessioni s ON l.session_token = s.token
        WHERE l.is_admin = 0 AND l.logout_at IS NULL
    """)
    open_rows = cursor.fetchall()
    closed_count = 0

    for row in open_rows:
        log_id = row["id"]
        tok = row["session_token"]
        login_str = str(row["login_at"] or "")[:19]
        sess_exp_str = str(row["sess_exp"] or "")[:19] if row["sess_exp"] else None

        try:
            login_dt_it = datetime.strptime(login_str, "%Y-%m-%d %H:%M:%S")
        except Exception:
            login_dt_it = now_it

        should_close = False
        logout_dt_it = now_it

        if not sess_exp_str:
            # Sessione già rimossa dalla tabella sessioni ma log rimasto aperto
            should_close = True
            est = login_dt_it + timedelta(minutes=10, seconds=10)
            logout_dt_it = est if est <= now_it else now_it
        else:
            try:
                exp_srv = datetime.strptime(sess_exp_str, "%Y-%m-%d %H:%M:%S")
                if exp_srv <= now_srv:
                    # Sessione regolarmente scaduta lato server dopo i 10 minuti (+ grazia)
                    should_close = True
                    logout_dt_it = exp_srv + tz_offset
                elif exp_srv > now_srv + timedelta(minutes=20) and (now_it - login_dt_it) >= timedelta(minutes=10, seconds=15):
                    # Vecchia sessione legacy (pre-aggiornamento con scadenza 7 giorni): chiude a login + 10m10s
                    should_close = True
                    logout_dt_it = login_dt_it + timedelta(minutes=10, seconds=10)
            except Exception:
                pass

        if should_close:
            if logout_dt_it < login_dt_it:
                logout_dt_it = login_dt_it
            if logout_dt_it > now_it:
                logout_dt_it = now_it
            cursor.execute("""
                UPDATE log_accessi_utenti
                SET logout_at = ?, logout_reason = 'TIMEOUT_10MIN'
                WHERE id = ? AND logout_at IS NULL
            """, (logout_dt_it.strftime("%Y-%m-%d %H:%M:%S"), log_id))
            if tok:
                cursor.execute("DELETE FROM sessioni WHERE token = ?", (tok,))
            closed_count += 1

    # Pulizia di eventuali token scaduti residui in sessioni
    cursor.execute("DELETE FROM sessioni WHERE expires_at <= ?", (now_srv.strftime("%Y-%m-%d %H:%M:%S"),))
    if closed_count > 0 or cursor.rowcount > 0:
        conn.commit()
    return closed_count

def get_italy_now() -> datetime:
    """Restituisce data/ora locale italiana (Europe/Rome, CET/CEST) indipendentemente dal fuso del server."""
    utc_now = datetime.now(timezone.utc)
    year = utc_now.year

    # Ultima domenica di marzo (inizio ora legale 01:00 UTC)
    mar_31 = datetime(year, 3, 31, 1, 0, tzinfo=timezone.utc)
    dst_start = mar_31 - timedelta(days=(mar_31.weekday() + 1) % 7)

    # Ultima domenica di ottobre (fine ora legale 01:00 UTC)
    oct_31 = datetime(year, 10, 31, 1, 0, tzinfo=timezone.utc)
    dst_end = oct_31 - timedelta(days=(oct_31.weekday() + 1) % 7)

    offset_hours = 2 if dst_start <= utc_now < dst_end else 1
    return (utc_now + timedelta(hours=offset_hours)).replace(tzinfo=None)


def record_login_log(
    conn: sqlite3.Connection,
    user_id: int,
    username: str,
    nome_completo: str,
    is_admin: bool,
    token: str,
    ip_address: Optional[str] = None,
    user_agent: Optional[str] = None,
) -> None:
    """Registra un nuovo accesso utente nel log accessi (ora italiana)."""
    now_it = get_italy_now().strftime("%Y-%m-%d %H:%M:%S")
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO log_accessi_utenti (
            utente_id, username, nome_completo, is_admin,
            session_token, login_at, ip_address, user_agent
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        user_id,
        username,
        nome_completo or username,
        1 if is_admin else 0,
        token,
        now_it,
        (ip_address or "")[:64] or None,
        (user_agent or "")[:240] or None,
    ))
    conn.commit()


def record_logout_log(conn: sqlite3.Connection, token: str, reason: str = "MANUALE") -> None:
    """Aggiorna l'orario di uscita per la sessione specificata."""
    if not token:
        return
    norm_reason = (reason or "MANUALE").strip().upper()[:32]
    if norm_reason not in ("MANUALE", "TIMEOUT_10MIN", "DISATTIVATO", "SESSIONE_REVOCATA"):
        norm_reason = "MANUALE"
    now_it = get_italy_now().strftime("%Y-%m-%d %H:%M:%S")
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE log_accessi_utenti
        SET logout_at = ?, logout_reason = ?
        WHERE session_token = ? AND logout_at IS NULL
    """, (now_it, norm_reason, token))
    conn.commit()


def revoke_session(conn: sqlite3.Connection, token: str) -> None:
    """Elimina una sessione (logout)"""
    cursor = conn.cursor()
    cursor.execute("DELETE FROM sessioni WHERE token = ?", (token,))
    conn.commit()

def revoke_all_user_sessions(conn: sqlite3.Connection, user_id: int, reason: str = "SESSIONE_REVOCATA") -> None:
    """Revoca tutte le sessioni di un utente (es. disattivazione o cambio password)"""
    now_it = get_italy_now().strftime("%Y-%m-%d %H:%M:%S")
    cursor = conn.cursor()
    cursor.execute("""
        UPDATE log_accessi_utenti
        SET logout_at = ?, logout_reason = ?
        WHERE utente_id = ? AND logout_at IS NULL
    """, (now_it, reason, user_id))
    cursor.execute("DELETE FROM sessioni WHERE utente_id = ?", (user_id,))
    conn.commit()

def get_user_permissions_map(conn: sqlite3.Connection, user_id: int) -> Dict[int, List[str]]:
    """Restituisce la mappa dei permessi per sede: {sede_id: ['fatture.view', ...]}"""
    cursor = conn.cursor()
    cursor.execute("""
        SELECT sede_id, permesso
        FROM permessi_utente
        WHERE utente_id = ?
    """, (user_id,))
    res: Dict[int, List[str]] = {}
    for row in cursor.fetchall():
        s_id = row["sede_id"]
        perm = row["permesso"]
        if s_id not in res:
            res[s_id] = []
        res[s_id].append(perm)
    return res

def get_current_user_from_token(conn: sqlite3.Connection, token: str) -> Optional[Dict[str, Any]]:
    """Recupera l'utente associato al token se valido e attivo"""
    if not token:
        return None
    cursor = conn.cursor()
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    cursor.execute("""
        SELECT u.id, u.username, u.nome_completo, u.is_admin, u.is_active,
               COALESCE(u.privacy_accepted, 0) AS privacy_accepted,
               u.privacy_accepted_at, u.privacy_version,
               s.expires_at
        FROM sessioni s
        JOIN utenti u ON s.utente_id = u.id
        WHERE s.token = ? AND s.expires_at > ?
    """, (token, now_str))
    user_row = cursor.fetchone()
    if not user_row:
        return None
    
    user = dict(user_row)
    user["is_admin"] = bool(user.get("is_admin"))
    user["is_active"] = bool(user.get("is_active"))
    user["privacy_accepted"] = bool(user.get("privacy_accepted"))
    user["full_name"] = user.get("nome_completo")

    if not user.get("is_active"):
        # Se l'utente è stato disattivato, revoca la sessione immediatamente
        revoke_session(conn, token)
        return None

    # Carica le sedi a cui l'utente ha accesso
    user_id = user["id"]
    is_admin = user["is_admin"]

    if is_admin:
        # L'amministratore ha tutte le sedi e tutti i permessi
        cursor.execute("SELECT id, nome, codice, comune FROM sedi WHERE is_active = 1 ORDER BY id")
        sedi_list = [dict(r) for r in cursor.fetchall()]
        user["authorized_sedi"] = [s["id"] for s in sedi_list]
        user["authorized_sedi_details"] = sedi_list
        user["permissions"] = {s["id"]: ["*"] for s in sedi_list}
        user["permissions_list"] = [{"sede_id": s["id"], "permesso": "*"} for s in sedi_list]
    else:
        perms_map = get_user_permissions_map(conn, user_id)
        user["permissions"] = perms_map
        if perms_map:
            sedi_ids = list(perms_map.keys())
            placeholders = ",".join(["?"] * len(sedi_ids))
            cursor.execute(f"SELECT id, nome, codice, comune FROM sedi WHERE id IN ({placeholders}) AND is_active = 1 ORDER BY id", sedi_ids)
            sedi_list = [dict(r) for r in cursor.fetchall()]
            user["authorized_sedi"] = [s["id"] for s in sedi_list]
            user["authorized_sedi_details"] = sedi_list
        else:
            user["authorized_sedi"] = []
            user["authorized_sedi_details"] = []

        perms_list = []
        for sid, perms in perms_map.items():
            for p in perms:
                perms_list.append({"sede_id": sid, "permesso": p})
        user["permissions_list"] = perms_list

    return user

def user_has_permission(user: Dict[str, Any], sede_id: Optional[int], permission_name: str) -> bool:
    """Verifica se l'utente possiede il permesso per la sede specificata"""
    if not user:
        return False
    if user.get("is_admin"):
        return True
    if sede_id is None:
        # Se non è specificata una sede, controlla se ha il permesso in almeno una sede autorizzata
        for perms in user.get("permissions", {}).values():
            if permission_name in perms or "*" in perms:
                return True
        return False

    sede_perms = user.get("permissions", {}).get(sede_id, [])
    return (permission_name in sede_perms) or ("*" in sede_perms)
