# Admin User Management API Routes
from datetime import datetime
from fastapi import APIRouter, HTTPException, Depends, Query
from pydantic import BaseModel
from typing import List, Dict, Optional, Any, Union
from app.database import get_db, ALL_PERMISSIONS
from app.routes.auth import get_current_user
from app.services.auth_service import hash_password, revoke_all_user_sessions, get_italy_now, close_expired_non_admin_sessions
from app.services.privacy_policy import (
    PRIVACY_POLICY_VERSION,
    PRIVACY_POLICY_TITLE,
    PRIVACY_CONSENT_DECLARATION,
    PRIVACY_POLICY_TEXT,
)

router = APIRouter(prefix="/api/users", tags=["Gestione Utenti"])

def require_admin(user: dict = Depends(get_current_user)) -> dict:
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="Accesso riservato all'amministratore.")
    return user

class UserCreateRequest(BaseModel):
    username: str
    password: str
    nome_completo: Optional[str] = None
    full_name: Optional[str] = None
    is_admin: bool = False
    is_active: bool = True
    permessi_per_sede: Optional[List[Any]] = []
    permissions: Optional[List[Any]] = []

class UserUpdateRequest(BaseModel):
    nome_completo: Optional[str] = None
    full_name: Optional[str] = None
    password: Optional[str] = None
    is_admin: Optional[bool] = None
    is_active: Optional[bool] = None
    permessi_per_sede: Optional[List[Any]] = None
    permissions: Optional[List[Any]] = None

class PasswordResetRequest(BaseModel):
    new_password: str

@router.get("/permissions-catalog")
def get_permissions_catalog(_: dict = Depends(require_admin)):
    """Restituisce l'elenco completo dei permessi configurabili raggruppati per sezione"""
    grouped: Dict[str, List[Dict[str, str]]] = {}
    catalog_list = []
    
    for code, section, desc in ALL_PERMISSIONS:
        if section not in grouped:
            grouped[section] = []
        item = {"code": code, "codice": code, "label": desc, "descrizione": desc}
        grouped[section].append(item)

    for section, perms in grouped.items():
        catalog_list.append({
            "section": section,
            "permissions": perms
        })

    return {
        "catalog": catalog_list,
        "grouped": grouped,
        "all": [{"code": c, "codice": c, "section": s, "sezione": s, "label": d, "descrizione": d} for c, s, d in ALL_PERMISSIONS]
    }


def _parse_device_label(ua: Optional[str]) -> str:
    if not ua:
        return "Dispositivo sconosciuto"
    u = ua.lower()
    if "ipad" in u or "tablet" in u:
        return "Tablet / iPad"
    if "iphone" in u:
        return "iPhone"
    if "android" in u and "mobile" in u:
        return "Smartphone Android"
    if "android" in u:
        return "Tablet Android"
    if "windows" in u:
        return "PC Windows"
    if "macintosh" in u or "mac os" in u:
        return "Mac"
    if "linux" in u:
        return "PC Linux"
    return "Browser Web"


def _format_duration_seconds(total_seconds: int) -> str:
    secs = max(0, int(total_seconds))
    if secs < 60:
        return f"{secs}s"
    mins, rem_s = divmod(secs, 60)
    if mins < 60:
        return f"{mins}m {rem_s:02d}s"
    hours, rem_m = divmod(mins, 60)
    if hours < 24:
        return f"{hours}h {rem_m:02d}m"
    days, rem_h = divmod(hours, 24)
    return f"{days}g {rem_h}h"


@router.get("/access-logs")
def get_users_access_logs(
    utente_id: Optional[int] = Query(None),
    date_from: Optional[str] = Query(None),
    date_to: Optional[str] = Query(None),
    status: Optional[str] = Query(None),  # 'active' | 'closed' | ''
    limit: int = Query(250, ge=1, le=1000),
    _: dict = Depends(require_admin),
):
    """Restituisce i log di accesso e uscita degli utenti (riservato esclusivamente all'amministratore)."""
    conn = get_db()
    # Chiude automaticamente eventuali sessioni non-admin scadute lato server (es. browser chiuso/standby > 10 min)
    close_expired_non_admin_sessions(conn)
    cursor = conn.cursor()

    now_utc_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    now_it = get_italy_now()

    where_clauses = []
    params: List[Any] = []

    if utente_id is not None:
        where_clauses.append("l.utente_id = ?")
        params.append(utente_id)
    if date_from:
        where_clauses.append("substr(l.login_at, 1, 10) >= ?")
        params.append(date_from.strip()[:10])
    if date_to:
        where_clauses.append("substr(l.login_at, 1, 10) <= ?")
        params.append(date_to.strip()[:10])

    where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""

    cursor.execute(f"""
        SELECT
            l.id, l.utente_id, l.username, l.nome_completo, l.is_admin,
            l.session_token, l.login_at, l.logout_at, l.logout_reason,
            l.ip_address, l.user_agent,
            CASE WHEN s.token IS NOT NULL AND s.expires_at > ? THEN 1 ELSE 0 END AS session_still_active
        FROM log_accessi_utenti l
        LEFT JOIN sessioni s ON l.session_token = s.token
        {where_sql}
        ORDER BY l.login_at DESC, l.id DESC
        LIMIT ?
    """, [now_utc_str] + params + [limit])

    logs = []
    attualmente_connessi = 0
    logout_manuali = 0
    logout_timeout = 0

    for row in cursor.fetchall():
        d = dict(row)
        is_online = (d["logout_at"] is None) and bool(d["session_still_active"])
        d["is_online"] = is_online
        d["is_admin"] = bool(d.get("is_admin"))
        d["dispositivo"] = _parse_device_label(d.get("user_agent"))

        # Calcolo durata sessione
        durata_label = "--"
        try:
            login_dt = datetime.strptime(str(d["login_at"])[:19], "%Y-%m-%d %H:%M:%S")
            if d["logout_at"]:
                logout_dt = datetime.strptime(str(d["logout_at"])[:19], "%Y-%m-%d %H:%M:%S")
                durata_label = _format_duration_seconds(int((logout_dt - login_dt).total_seconds()))
            elif is_online:
                durata_label = f"In corso ({_format_duration_seconds(int((now_it - login_dt).total_seconds()))})"
            else:
                durata_label = "Scaduta"
        except Exception:
            durata_label = "--"

        d["durata_label"] = durata_label

        reason = (d.get("logout_reason") or "").upper()
        if is_online:
            d["stato_label"] = "Connesso ora"
            d["stato_code"] = "ONLINE"
        elif reason == "TIMEOUT_10MIN":
            d["stato_label"] = "Logout auto (10 min)"
            d["stato_code"] = "TIMEOUT_10MIN"
        elif reason == "MANUALE":
            d["stato_label"] = "Logout manuale"
            d["stato_code"] = "MANUALE"
        elif reason in ("DISATTIVATO", "SESSIONE_REVOCATA"):
            d["stato_label"] = "Sessione revocata"
            d["stato_code"] = "REVOCATA"
        elif d["logout_at"] is None:
            d["stato_label"] = "Sessione scaduta"
            d["stato_code"] = "SCADUTA"
        else:
            d["stato_label"] = "Disconnesso"
            d["stato_code"] = "CLOSED"

        # Filtro stato opzionale
        if status == "active" and not is_online:
            continue
        if status == "closed" and is_online:
            continue

        if is_online:
            attualmente_connessi += 1
        elif reason == "TIMEOUT_10MIN":
            logout_timeout += 1
        elif reason == "MANUALE":
            logout_manuali += 1

        # Non espone il token di sessione al client
        d.pop("session_token", None)
        d.pop("session_still_active", None)
        logs.append(d)

    # Elenco utenti per tendina filtro
    cursor.execute("""
        SELECT id, username, nome_completo, is_admin, is_active
        FROM utenti
        ORDER BY is_admin DESC, nome_completo ASC
    """)
    users_filter = [dict(r) for r in cursor.fetchall()]
    conn.close()

    return {
        "logs": logs,
        "count": len(logs),
        "users": users_filter,
        "summary": {
            "totale_accessi": len(logs),
            "attualmente_connessi": attualmente_connessi,
            "logout_manuali": logout_manuali,
            "logout_timeout": logout_timeout,
        },
    }


@router.delete("/access-logs")
def clear_users_access_logs(
    utente_id: Optional[int] = Query(None),
    _: dict = Depends(require_admin),
):
    """Elimina lo storico dei log accessi (tutti o di un singolo utente) - solo Admin."""
    conn = get_db()
    cursor = conn.cursor()
    if utente_id is not None:
        cursor.execute("DELETE FROM log_accessi_utenti WHERE utente_id = ?", (utente_id,))
    else:
        cursor.execute("DELETE FROM log_accessi_utenti")
    deleted = max(0, cursor.rowcount)
    conn.commit()
    conn.close()
    return {
        "success": True,
        "deleted": deleted,
        "message": f"Eliminate {deleted} voci dal registro log accessi."
    }

@router.get("")
def list_users(_: dict = Depends(require_admin)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, username, nome_completo, password_plain, is_admin, is_active,
               COALESCE(privacy_accepted, 0) AS privacy_accepted,
               privacy_accepted_at, privacy_version, privacy_accepted_ip,
               created_at
        FROM utenti
        ORDER BY is_admin DESC, username ASC
    """)
    users = []
    for r in cursor.fetchall():
        u = dict(r)
        u["is_admin"] = bool(u.get("is_admin"))
        u["is_active"] = bool(u.get("is_active"))
        u["privacy_accepted"] = bool(u.get("privacy_accepted"))
        u["full_name"] = u.get("nome_completo")
        u["password_visible"] = u.pop("password_plain", None)

        # Carica permessi per ciascuna sede
        cursor.execute("""
            SELECT p.sede_id, s.nome as sede_nome, p.permesso
            FROM permessi_utente p
            JOIN sedi s ON p.sede_id = s.id
            WHERE p.utente_id = ?
        """, (u["id"],))
        
        perms_rows = cursor.fetchall()
        p_by_sede: Dict[int, Dict[str, Any]] = {}
        flat_perms = []
        authorized_sedi = set()

        for pr in perms_rows:
            sid = pr["sede_id"]
            authorized_sedi.add(sid)
            flat_perms.append({"sede_id": sid, "permesso": pr["permesso"]})
            if sid not in p_by_sede:
                p_by_sede[sid] = {"sede_id": sid, "sede_nome": pr["sede_nome"], "permessi": []}
            p_by_sede[sid]["permessi"].append(pr["permesso"])

        u["permessi_per_sede"] = list(p_by_sede.values())
        u["permissions"] = flat_perms
        u["authorized_sedi"] = list(authorized_sedi) if not u["is_admin"] else [1, 2]
        users.append(u)

    conn.close()
    return {"users": users}

@router.post("")
def create_user(req: UserCreateRequest, _: dict = Depends(require_admin)):
    username = req.username.strip().lower()
    full_name = (req.full_name or req.nome_completo or username).strip()
    if not username or not req.password:
        raise HTTPException(status_code=400, detail="Nome utente e password sono obbligatori.")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id FROM utenti WHERE username = ?", (username,))
    if cursor.fetchone():
        conn.close()
        raise HTTPException(status_code=400, detail=f"L'utente '{username}' esiste già.")

    pw_hash, salt = hash_password(req.password)
    cursor.execute("""
        INSERT INTO utenti (username, password_hash, salt, password_plain, nome_completo, is_admin, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (username, pw_hash, salt, req.password, full_name, 1 if req.is_admin else 0, 1 if req.is_active else 0))
    new_user_id = cursor.lastrowid

    # Salva permessi per sede
    perms_to_insert = []
    if req.permissions:
        for p in req.permissions:
            if isinstance(p, dict) and "sede_id" in p and "permesso" in p:
                perms_to_insert.append((p["sede_id"], p["permesso"]))
    if req.permessi_per_sede:
        for entry in req.permessi_per_sede:
            if isinstance(entry, dict) and "sede_id" in entry:
                sid = entry["sede_id"]
                for perm in entry.get("permessi", []):
                    perms_to_insert.append((sid, perm))

    for sid, perm in perms_to_insert:
        cursor.execute("""
            INSERT OR IGNORE INTO permessi_utente (utente_id, sede_id, permesso)
            VALUES (?, ?, ?)
        """, (new_user_id, sid, perm))

    conn.commit()
    conn.close()
    return {"success": True, "user_id": new_user_id, "message": f"Utente '{username}' creato con successo."}

@router.put("/{user_id}")
def update_user(user_id: int, req: UserUpdateRequest, _: dict = Depends(require_admin)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, username, nome_completo, is_admin, is_active FROM utenti WHERE id = ?", (user_id,))
    existing = cursor.fetchone()
    if not existing:
        conn.close()
        raise HTTPException(status_code=404, detail="Utente non trovato.")

    user_dict = dict(existing)
    full_name = (req.full_name or req.nome_completo or user_dict["nome_completo"]).strip()
    is_admin_val = req.is_admin if req.is_admin is not None else user_dict["is_admin"]
    is_active_val = req.is_active if req.is_active is not None else user_dict["is_active"]

    # Se viene disattivato, revoca subito tutte le sessioni attive
    if is_active_val == 0 or is_active_val is False:
        revoke_all_user_sessions(conn, user_id)

    cursor.execute("""
        UPDATE utenti
        SET nome_completo = ?, is_admin = ?, is_active = ?
        WHERE id = ?
    """, (full_name, 1 if is_admin_val else 0, 1 if is_active_val else 0, user_id))

    if req.password:
        pw_hash, salt = hash_password(req.password)
        cursor.execute("""
            UPDATE utenti
            SET password_hash = ?, salt = ?, password_plain = ?
            WHERE id = ?
        """, (pw_hash, salt, req.password, user_id))
        revoke_all_user_sessions(conn, user_id)

    # Aggiorna permessi solo se esplicitamente forniti
    if req.permissions is not None or req.permessi_per_sede is not None:
        cursor.execute("DELETE FROM permessi_utente WHERE utente_id = ?", (user_id,))
        perms_to_insert = []
        if req.permissions:
            for p in req.permissions:
                if isinstance(p, dict) and "sede_id" in p and "permesso" in p:
                    perms_to_insert.append((p["sede_id"], p["permesso"]))
        if req.permessi_per_sede:
            for entry in req.permessi_per_sede:
                if isinstance(entry, dict) and "sede_id" in entry:
                    sid = entry["sede_id"]
                    for perm in entry.get("permessi", []):
                        perms_to_insert.append((sid, perm))

        for sid, perm in perms_to_insert:
            cursor.execute("""
                INSERT OR IGNORE INTO permessi_utente (utente_id, sede_id, permesso)
                VALUES (?, ?, ?)
            """, (user_id, sid, perm))

    conn.commit()
    conn.close()
    return {"success": True, "message": "Utente e permessi aggiornati con successo."}

@router.delete("/{user_id}")
def delete_user(user_id: int, current_admin: dict = Depends(require_admin)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT username, is_admin FROM utenti WHERE id = ?", (user_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Utente non trovato.")
    if row["username"] == "admin":
        conn.close()
        raise HTTPException(status_code=400, detail="Impossibile eliminare l'amministratore principale.")
    if current_admin and current_admin.get("id") == user_id:
        conn.close()
        raise HTTPException(status_code=400, detail="Non puoi eliminare l'account con cui sei attualmente connesso.")

    revoke_all_user_sessions(conn, user_id)
    cursor.execute("DELETE FROM permessi_utente WHERE utente_id = ?", (user_id,))
    cursor.execute("DELETE FROM utenti WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()
    return {"success": True, "message": f"Account '{row['username']}' eliminato definitivamente."}

@router.post("/{user_id}/reset-password")
def reset_password(user_id: int, req: PasswordResetRequest, _: dict = Depends(require_admin)):
    if not req.new_password:
        raise HTTPException(status_code=400, detail="La nuova password non può essere vuota.")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, username FROM utenti WHERE id = ?", (user_id,))
    existing = cursor.fetchone()
    if not existing:
        conn.close()
        raise HTTPException(status_code=404, detail="Utente non trovato.")

    pw_hash, salt = hash_password(req.new_password)
    cursor.execute("""
        UPDATE utenti
        SET password_hash = ?, salt = ?, password_plain = ?
        WHERE id = ?
    """, (pw_hash, salt, req.new_password, user_id))

    revoke_all_user_sessions(conn, user_id)
    conn.commit()
    conn.close()
    return {"success": True, "message": f"Password reimpostata con successo per l'utente '{existing['username']}'."}

@router.post("/{user_id}/toggle-active")
def toggle_user_active(user_id: int, _: dict = Depends(require_admin)):
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, username, is_active FROM utenti WHERE id = ?", (user_id,))
    existing = cursor.fetchone()
    if not existing:
        conn.close()
        raise HTTPException(status_code=404, detail="Utente non trovato.")

    new_state = 0 if existing["is_active"] else 1
    cursor.execute("UPDATE utenti SET is_active = ? WHERE id = ?", (new_state, user_id))
    if new_state == 0:
        revoke_all_user_sessions(conn, user_id)

    conn.commit()
    conn.close()
    stato_msg = "attivato" if new_state == 1 else "disattivato (e disconnesso da tutte le sessioni)"
    return {"success": True, "is_active": bool(new_state), "message": f"Utente {existing['username']} {stato_msg}."}


@router.get("/{user_id}/privacy")
def get_user_privacy_record(user_id: int, _: dict = Depends(require_admin)):
    """Restituisce l'informativa sulla privacy archiviata e la ricevuta di conferma per l'utente (Solo Admin)."""
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, username, nome_completo, is_admin,
               COALESCE(privacy_accepted, 0) AS privacy_accepted,
               privacy_accepted_at, privacy_version, privacy_accepted_ip,
               privacy_text_snapshot, created_at
        FROM utenti
        WHERE id = ?
    """, (user_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        raise HTTPException(status_code=404, detail="Utente non trovato.")

    u = dict(row)
    accepted = bool(u.get("privacy_accepted"))
    return {
        "user_id": u["id"],
        "username": u["username"],
        "full_name": u["nome_completo"],
        "is_admin": bool(u.get("is_admin")),
        "privacy_accepted": accepted,
        "privacy_accepted_at": u.get("privacy_accepted_at"),
        "privacy_version": u.get("privacy_version") or PRIVACY_POLICY_VERSION,
        "privacy_accepted_ip": u.get("privacy_accepted_ip"),
        "title": PRIVACY_POLICY_TITLE,
        "declaration": PRIVACY_CONSENT_DECLARATION,
        "policy_text": u.get("privacy_text_snapshot") or PRIVACY_POLICY_TEXT,
        "current_version": PRIVACY_POLICY_VERSION,
    }
