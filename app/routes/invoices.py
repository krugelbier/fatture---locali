# Invoices Routes with Granular Permission Enforcement
import json
from fastapi import APIRouter, UploadFile, File, Form, HTTPException, Query, Depends
from typing import List, Optional, Dict, Any
from app.database import get_db
from app.services.importer.xml_importer import XmlFileImporter
from app.services.invoice_product_classifier import (
    classify_invoice_line,
    normalize_product_display_and_key,
    normalize_supplier_key,
)
from app.routes.auth import get_current_user
from app.services.auth_service import user_has_permission

router = APIRouter(prefix="/api/invoices", tags=["Fatture"])

_MONTHS_FULL_IT = [
    "", "Gennaio", "Febbraio", "Marzo", "Aprile", "Maggio", "Giugno",
    "Luglio", "Agosto", "Settembre", "Ottobre", "Novembre", "Dicembre"
]
_MONTHS_SHORT_IT = [
    "", "Gen", "Feb", "Mar", "Apr", "Mag", "Giu",
    "Lug", "Ago", "Set", "Ott", "Nov", "Dic"
]

def _format_ddmmyyyy(iso_date: str) -> str:
    s = str(iso_date or "")[:10]
    parts = s.split("-")
    if len(parts) == 3:
        return f"{parts[2]}/{parts[1]}/{parts[0]}"
    return s

def _compute_min_price_period(storico: List[Dict[str, Any]], prezzo_min: float, prezzo_max: float) -> Dict[str, Optional[str]]:
    """
    Calcola il periodo leggibile in italiano in cui il prodotto ha registrato il prezzo più basso.
    """
    min_dates_set = set()
    for h in storico:
        p = float(h.get("prezzo_unitario_netto") or 0.0)
        d = str(h.get("data_documento") or "")[:10]
        if len(d) == 10 and abs(p - prezzo_min) <= 0.0005:
            min_dates_set.add(d)

    if not min_dates_set:
        return {
            "periodo_prezzo_min": "--",
            "periodo_prezzo_min_dettaglio": "",
            "data_prezzo_min_prima": None,
            "data_prezzo_min_ultima": None,
        }

    min_dates = sorted(min_dates_set)
    first_d = min_dates[0]
    last_d = min_dates[-1]
    is_constant = (len(storico) > 1 and (prezzo_max - prezzo_min) <= 0.0005)

    ym_pairs = []
    for d in min_dates:
        try:
            y, m, _ = map(int, d.split("-"))
            if 1 <= m <= 12 and (y, m) not in ym_pairs:
                ym_pairs.append((y, m))
        except Exception:
            pass

    if not ym_pairs:
        return {
            "periodo_prezzo_min": _format_ddmmyyyy(first_d),
            "periodo_prezzo_min_dettaglio": "",
            "data_prezzo_min_prima": first_d,
            "data_prezzo_min_ultima": last_d,
        }

    if len(ym_pairs) == 1:
        y, m = ym_pairs[0]
        periodo = f"{_MONTHS_FULL_IT[m]} {y}"
        if len(min_dates) == 1:
            dettaglio = _format_ddmmyyyy(first_d)
        elif is_constant:
            dettaglio = f"Prezzo costante ({_format_ddmmyyyy(first_d)} – {_format_ddmmyyyy(last_d)})"
        else:
            dettaglio = f"{_format_ddmmyyyy(first_d)} – {_format_ddmmyyyy(last_d)}"
    else:
        # Verifica se i mesi sono contigui
        month_indices = [y * 12 + (m - 1) for y, m in ym_pairs]
        is_contiguous = all(month_indices[i + 1] - month_indices[i] == 1 for i in range(len(month_indices) - 1))
        y1, m1 = ym_pairs[0]
        y_last, m_last = ym_pairs[-1]
        same_year = (y1 == y_last)

        if len(ym_pairs) <= 3 and not is_contiguous:
            if same_year:
                periodo = ", ".join(_MONTHS_SHORT_IT[m] for _, m in ym_pairs) + f" {y1}"
            else:
                periodo = ", ".join(f"{_MONTHS_SHORT_IT[m]} {y}" for y, m in ym_pairs)
        else:
            if same_year:
                periodo = f"{_MONTHS_SHORT_IT[m1]} – {_MONTHS_SHORT_IT[m_last]} {y1}"
            else:
                periodo = f"{_MONTHS_SHORT_IT[m1]} {y1} – {_MONTHS_SHORT_IT[m_last]} {y_last}"

        if is_constant:
            dettaglio = f"Prezzo costante ({_format_ddmmyyyy(first_d)} – {_format_ddmmyyyy(last_d)})"
        else:
            dettaglio = f"{_format_ddmmyyyy(first_d)} – {_format_ddmmyyyy(last_d)}"

    return {
        "periodo_prezzo_min": periodo,
        "periodo_prezzo_min_dettaglio": dettaglio,
        "data_prezzo_min_prima": first_d,
        "data_prezzo_min_ultima": last_d,
    }


def _user_can_see_invoice_prices(user: dict, sede_id: Optional[int]) -> bool:
    if user.get("is_admin"):
        return True
    return user_has_permission(user, sede_id, "fatture.view")

def _get_allowed_invoice_sede_ids(user: dict, allow_best_period_only: bool = False) -> List[int]:
    if user.get("is_admin"):
        return []
    res = []
    for s in user.get("authorized_sedi", []):
        sid = s["id"] if isinstance(s, dict) else s
        perms = user.get("permissions", {}).get(sid, [])
        if "fatture.view" in perms or "*" in perms or (allow_best_period_only and "fatture.view_best_period" in perms):
            res.append(sid)
    return res

def _verify_invoices_view_access(user: dict, sede_id: Optional[int], allow_best_period_only: bool = False) -> List[int]:
    if sede_id:
        has_full = user_has_permission(user, sede_id, "fatture.view")
        has_limited = allow_best_period_only and user_has_permission(user, sede_id, "fatture.view_best_period")
        if not (has_full or has_limited):
            raise HTTPException(status_code=403, detail="Permesso non accordato per visualizzare le fatture di questa sede.")
        return [sede_id]
    has_full = user_has_permission(user, None, "fatture.view")
    has_limited = allow_best_period_only and user_has_permission(user, None, "fatture.view_best_period")
    if not (has_full or has_limited):
        raise HTTPException(status_code=403, detail="Non hai i permessi per accedere alla sezione Fatture.")
    allowed = _get_allowed_invoice_sede_ids(user, allow_best_period_only=allow_best_period_only)
    if not user.get("is_admin") and not allowed:
        raise HTTPException(status_code=403, detail="Nessuna sede autorizzata per la consultazione fatture.")
    return allowed

@router.get("/suppliers")
def list_suppliers_summary(
    sede_id: Optional[int] = None,
    search: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    user: dict = Depends(get_current_user)
):
    """
    Restituisce l'elenco alfabetico dei fornitori risultanti dalle fatture XML caricate,
    con conteggio automatico dei prodotti reali estratti (escludendo righe non di prodotto).
    """
    allowed_sede_ids = _verify_invoices_view_access(user, sede_id, allow_best_period_only=True)
    can_see_prices = _user_can_see_invoice_prices(user, sede_id)

    conn = get_db()
    cursor = conn.cursor()

    query = """
        SELECT
            d.id AS documento_id,
            d.tipo_documento,
            d.numero_documento,
            d.data_documento,
            d.cedente_denominazione,
            d.cedente_piva,
            r.id AS riga_id,
            r.codice_articolo,
            r.descrizione,
            r.quantita,
            r.unita_misura,
            r.prezzo_unitario_lordo,
            r.prezzo_unitario_netto,
            r.prezzo_totale_netto,
            r.note
        FROM documenti d
        LEFT JOIN righe_fattura r ON r.documento_id = d.id
        WHERE 1=1
    """
    params: List[Any] = []

    if sede_id:
        query += " AND (r.sede_id = ? OR (r.sede_id IS NULL AND (d.sede_id = ? OR d.sede_id IS NULL)))"
        params.extend([sede_id, sede_id])
    elif not user.get("is_admin") and allowed_sede_ids:
        ph = ",".join(["?"] * len(allowed_sede_ids))
        query += f" AND (r.sede_id IN ({ph}) OR (r.sede_id IS NULL AND (d.sede_id IN ({ph}) OR d.sede_id IS NULL)))"
        params.extend(allowed_sede_ids + allowed_sede_ids)

    if date_from:
        query += " AND d.data_documento >= ?"
        params.append(date_from)
    if date_to:
        query += " AND d.data_documento <= ?"
        params.append(date_to)

    cursor.execute(query, params)
    rows = cursor.fetchall()
    conn.close()

    suppliers_map: Dict[str, Dict[str, Any]] = {}
    all_doc_ids = set()

    for row in rows:
        doc_id = row["documento_id"]
        all_doc_ids.add(doc_id)
        den = (row["cedente_denominazione"] or "Fornitore non specificato").strip()
        piva = (row["cedente_piva"] or "").strip()
        s_key = normalize_supplier_key(den, piva)

        if s_key not in suppliers_map:
            suppliers_map[s_key] = {
                "supplier_key": s_key,
                "denominazione": den,
                "piva": piva,
                "doc_ids": set(),
                "product_keys": set(),
                "num_righe_prodotti": 0,
                "num_righe_escluse": 0,
                "totale_prodotti_netto": 0.0,
                "prima_fattura_data": row["data_documento"],
                "ultima_fattura_data": row["data_documento"],
            }

        entry = suppliers_map[s_key]
        # Preferisce la denominazione più completa se varia tra fatture
        if len(den) > len(entry["denominazione"]):
            entry["denominazione"] = den
        if piva and not entry["piva"]:
            entry["piva"] = piva
        entry["doc_ids"].add(doc_id)

        dt = row["data_documento"] or ""
        if dt and (not entry["prima_fattura_data"] or dt < entry["prima_fattura_data"]):
            entry["prima_fattura_data"] = dt
        if dt and (not entry["ultima_fattura_data"] or dt > entry["ultima_fattura_data"]):
            entry["ultima_fattura_data"] = dt

        if row["riga_id"] is not None:
            is_prod, _ = classify_invoice_line(
                descrizione=row["descrizione"],
                quantita=row["quantita"],
                prezzo_unitario_netto=row["prezzo_unitario_netto"],
                prezzo_totale_netto=row["prezzo_totale_netto"],
                prezzo_unitario_lordo=row["prezzo_unitario_lordo"],
                unita_misura=row["unita_misura"],
                tipo_documento=row["tipo_documento"],
                note=row["note"],
            )
            if is_prod:
                _, p_key, _ = normalize_product_display_and_key(row["descrizione"], row["unita_misura"])
                entry["product_keys"].add(p_key)
                entry["num_righe_prodotti"] += 1
                entry["totale_prodotti_netto"] += float(row["prezzo_totale_netto"] or 0.0)
            else:
                entry["num_righe_escluse"] += 1

    search_term = (search or "").strip().upper()
    suppliers_list = []
    total_distinct_products = 0

    for entry in suppliers_map.values():
        if search_term:
            if search_term not in entry["denominazione"].upper() and search_term not in (entry["piva"] or "").upper():
                continue
        num_prod = len(entry["product_keys"])
        total_distinct_products += num_prod
        suppliers_list.append({
            "supplier_key": entry["supplier_key"],
            "denominazione": entry["denominazione"],
            "piva": entry["piva"],
            "num_fatture": len(entry["doc_ids"]),
            "num_prodotti": num_prod,
            "num_righe_prodotti": entry["num_righe_prodotti"],
            "num_righe_escluse": entry["num_righe_escluse"] if can_see_prices else 0,
            "totale_prodotti_netto": round(entry["totale_prodotti_netto"], 2) if can_see_prices else None,
            "prima_fattura_data": entry["prima_fattura_data"],
            "ultima_fattura_data": entry["ultima_fattura_data"],
        })

    # Ordine alfabetico rigoroso A -> Z
    suppliers_list.sort(key=lambda x: x["denominazione"].lower())

    return {
        "suppliers": suppliers_list,
        "total_suppliers": len(suppliers_list),
        "total_products": total_distinct_products,
        "total_invoices": len(all_doc_ids),
        "hide_prices": not can_see_prices,
    }


@router.get("/suppliers/products")
def get_supplier_products(
    supplier_key: str = Query(...),
    sede_id: Optional[int] = None,
    search: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    user: dict = Depends(get_current_user)
):
    """
    Restituisce tutti i prodotti reali di un singolo fornitore in ordine alfabetico (A -> Z),
    con prezzo più basso, prezzo medio ponderato, prezzo più alto e quantitativo fatturato.
    Nessuna assegnazione manuale richiesta.
    """
    allowed_sede_ids = _verify_invoices_view_access(user, sede_id, allow_best_period_only=True)
    can_see_prices = _user_can_see_invoice_prices(user, sede_id)

    conn = get_db()
    cursor = conn.cursor()

    query = """
        SELECT
            d.id AS documento_id,
            d.tipo_documento,
            d.numero_documento,
            d.data_documento,
            d.cedente_denominazione,
            d.cedente_piva,
            r.id AS riga_id,
            r.numero_linea,
            r.codice_articolo,
            r.descrizione,
            r.quantita,
            r.unita_misura,
            r.prezzo_unitario_lordo,
            r.prezzo_unitario_netto,
            r.prezzo_totale_netto,
            r.note
        FROM documenti d
        JOIN righe_fattura r ON r.documento_id = d.id
        WHERE 1=1
    """
    params: List[Any] = []

    if sede_id:
        query += " AND (r.sede_id = ? OR (r.sede_id IS NULL AND (d.sede_id = ? OR d.sede_id IS NULL)))"
        params.extend([sede_id, sede_id])
    elif not user.get("is_admin") and allowed_sede_ids:
        ph = ",".join(["?"] * len(allowed_sede_ids))
        query += f" AND (r.sede_id IN ({ph}) OR (r.sede_id IS NULL AND (d.sede_id IN ({ph}) OR d.sede_id IS NULL)))"
        params.extend(allowed_sede_ids + allowed_sede_ids)

    if date_from:
        query += " AND d.data_documento >= ?"
        params.append(date_from)
    if date_to:
        query += " AND d.data_documento <= ?"
        params.append(date_to)

    query += " ORDER BY d.data_documento DESC, d.id DESC, r.numero_linea ASC"
    cursor.execute(query, params)
    rows = cursor.fetchall()
    conn.close()

    supplier_den = ""
    supplier_piva = ""
    doc_ids = set()
    products_map: Dict[str, Dict[str, Any]] = {}
    excluded_lines: List[Dict[str, Any]] = []

    for row in rows:
        den = (row["cedente_denominazione"] or "Fornitore non specificato").strip()
        piva = (row["cedente_piva"] or "").strip()
        if normalize_supplier_key(den, piva) != supplier_key:
            continue

        if len(den) > len(supplier_den):
            supplier_den = den
        if piva and not supplier_piva:
            supplier_piva = piva
        doc_ids.add(row["documento_id"])

        is_prod, reason = classify_invoice_line(
            descrizione=row["descrizione"],
            quantita=row["quantita"],
            prezzo_unitario_netto=row["prezzo_unitario_netto"],
            prezzo_totale_netto=row["prezzo_totale_netto"],
            prezzo_unitario_lordo=row["prezzo_unitario_lordo"],
            unita_misura=row["unita_misura"],
            tipo_documento=row["tipo_documento"],
            note=row["note"],
        )

        if not is_prod:
            excluded_lines.append({
                "documento_id": row["documento_id"],
                "data_documento": row["data_documento"],
                "numero_documento": row["numero_documento"],
                "descrizione": (row["descrizione"] or "").strip(),
                "quantita": float(row["quantita"] or 0.0),
                "unita_misura": row["unita_misura"] or "",
                "prezzo_totale_netto": round(float(row["prezzo_totale_netto"] or 0.0), 2),
                "motivo_esclusione": reason,
            })
            continue

        display_name, p_key, um_norm = normalize_product_display_and_key(row["descrizione"], row["unita_misura"])
        qty = float(row["quantita"] or 0.0)
        pu_net = float(row["prezzo_unitario_netto"] or 0.0)
        pt_net = float(row["prezzo_totale_netto"] or 0.0)
        # Prezzo unitario effettivo dalla riga (coerente con eventuali sconti di riga)
        effective_unit_price = round(pt_net / qty, 4) if qty > 0 else round(pu_net, 4)
        if effective_unit_price <= 0:
            effective_unit_price = round(pu_net, 4)

        if p_key not in products_map:
            products_map[p_key] = {
                "nome": display_name,
                "codice_articolo": (row["codice_articolo"] or "").strip(),
                "unita_misura": um_norm,
                "prezzo_min": effective_unit_price,
                "prezzo_max": effective_unit_price,
                "quantita_totale": 0.0,
                "totale_speso": 0.0,
                "num_acquisti": 0,
                "ultimo_prezzo": effective_unit_price,
                "ultima_data": row["data_documento"],
                "storico": [],
            }

        p_entry = products_map[p_key]
        if effective_unit_price < p_entry["prezzo_min"]:
            p_entry["prezzo_min"] = effective_unit_price
        if effective_unit_price > p_entry["prezzo_max"]:
            p_entry["prezzo_max"] = effective_unit_price
        if not p_entry["codice_articolo"] and row["codice_articolo"]:
            p_entry["codice_articolo"] = row["codice_articolo"].strip()

        p_entry["quantita_totale"] += qty
        p_entry["totale_speso"] += pt_net
        p_entry["num_acquisti"] += 1
        p_entry["storico"].append({
            "documento_id": row["documento_id"],
            "data_documento": row["data_documento"],
            "numero_documento": row["numero_documento"],
            "quantita": round(qty, 3),
            "unita_misura": um_norm,
            "prezzo_unitario_netto": effective_unit_price,
            "prezzo_totale_netto": round(pt_net, 2),
        })

    search_term = (search or "").strip().upper()
    products_list = []
    tot_spend_supplier = 0.0

    for p_entry in products_map.values():
        if search_term:
            if search_term not in p_entry["nome"].upper() and search_term not in (p_entry["codice_articolo"] or "").upper():
                continue

        qty_tot = p_entry["quantita_totale"]
        tot_speso = p_entry["totale_speso"]
        tot_spend_supplier += tot_speso
        p_min = round(p_entry["prezzo_min"], 4)
        p_max = round(p_entry["prezzo_max"], 4)
        avg_price = round(tot_speso / qty_tot, 4) if qty_tot > 0 else p_min
        period_info = _compute_min_price_period(p_entry["storico"], p_min, p_max)

        storico_out = []
        for h in p_entry["storico"]:
            is_min_row = abs(float(h.get("prezzo_unitario_netto") or 0.0) - p_min) <= 0.0005
            if can_see_prices:
                storico_out.append({**h, "is_min_price": is_min_row})
            else:
                storico_out.append({
                    "documento_id": None,
                    "data_documento": h["data_documento"],
                    "numero_documento": h["numero_documento"],
                    "quantita": h["quantita"],
                    "unita_misura": h["unita_misura"],
                    "prezzo_unitario_netto": None,
                    "prezzo_totale_netto": None,
                    "is_min_price": is_min_row,
                })

        products_list.append({
            "nome": p_entry["nome"],
            "codice_articolo": p_entry["codice_articolo"],
            "unita_misura": p_entry["unita_misura"],
            "prezzo_min": p_min if can_see_prices else None,
            "prezzo_medio": avg_price if can_see_prices else None,
            "prezzo_max": p_max if can_see_prices else None,
            "periodo_prezzo_min": period_info["periodo_prezzo_min"],
            "periodo_prezzo_min_dettaglio": period_info["periodo_prezzo_min_dettaglio"],
            "data_prezzo_min_prima": period_info["data_prezzo_min_prima"],
            "data_prezzo_min_ultima": period_info["data_prezzo_min_ultima"],
            "quantita_totale": round(qty_tot, 3),
            "totale_speso": round(tot_speso, 2) if can_see_prices else None,
            "num_acquisti": p_entry["num_acquisti"],
            "ultimo_prezzo": p_entry["ultimo_prezzo"] if can_see_prices else None,
            "ultima_data": p_entry["ultima_data"],
            "storico": storico_out,
        })

    # Ordine alfabetico rigoroso A -> Z
    products_list.sort(key=lambda x: (x["nome"].lower(), x["unita_misura"].lower()))

    return {
        "supplier": {
            "supplier_key": supplier_key,
            "denominazione": supplier_den or "Fornitore",
            "piva": supplier_piva,
            "num_fatture": len(doc_ids),
            "num_prodotti": len(products_list),
            "num_righe_escluse": len(excluded_lines) if can_see_prices else 0,
            "totale_prodotti_netto": round(tot_spend_supplier, 2) if can_see_prices else None,
        },
        "products": products_list,
        "excluded_lines": excluded_lines if can_see_prices else [],
        "hide_prices": not can_see_prices,
    }


@router.delete("/suppliers")
def delete_supplier_invoices(
    supplier_key: str = Query(...),
    sede_id: Optional[int] = None,
    user: dict = Depends(get_current_user)
):
    """
    Elimina un fornitore dalla lista cancellando tutte le sue fatture (o le sole righe del locale attivo
    in caso di fatture miste) così non compare più nell'Elenco Fornitori.
    """
    if not (
        user.get("is_admin")
        or user_has_permission(user, sede_id, "fatture.import")
        or user_has_permission(user, sede_id, "fatture.assign")
    ):
        raise HTTPException(status_code=403, detail="Permesso non accordato per eliminare fornitori.")

    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT id, sede_id, cedente_denominazione, cedente_piva FROM documenti")
    all_docs = cursor.fetchall()

    matched_docs = []
    supplier_name = ""
    for d in all_docs:
        den = (d["cedente_denominazione"] or "Fornitore non specificato").strip()
        piva = (d["cedente_piva"] or "").strip()
        if normalize_supplier_key(den, piva) == supplier_key:
            matched_docs.append(d)
            if len(den) > len(supplier_name):
                supplier_name = den

    if not matched_docs:
        conn.close()
        raise HTTPException(status_code=404, detail="Fornitore non trovato.")

    deleted_invoices = 0
    deleted_lines = 0

    for d in matched_docs:
        doc_id = d["id"]
        if sede_id is None:
            cursor.execute("DELETE FROM documenti WHERE id = ?", (doc_id,))
            deleted_invoices += cursor.rowcount
            continue

        # Verifica se la fattura ha righe appartenenti ad un'altra sede
        cursor.execute(
            "SELECT COUNT(*) FROM righe_fattura WHERE documento_id = ? AND sede_id IS NOT NULL AND sede_id != ?",
            (doc_id, sede_id),
        )
        other_venue_lines = cursor.fetchone()[0]

        cursor.execute(
            "SELECT COUNT(*) FROM righe_fattura WHERE documento_id = ? AND (sede_id = ? OR sede_id IS NULL)",
            (doc_id, sede_id),
        )
        this_venue_lines = cursor.fetchone()[0]

        belongs_to_this_venue = (d["sede_id"] == sede_id) or (d["sede_id"] is None) or (this_venue_lines > 0)
        if not belongs_to_this_venue:
            continue

        if other_venue_lines == 0:
            cursor.execute("DELETE FROM documenti WHERE id = ?", (doc_id,))
            deleted_invoices += cursor.rowcount
        else:
            cursor.execute(
                "DELETE FROM righe_fattura WHERE documento_id = ? AND (sede_id = ? OR sede_id IS NULL)",
                (doc_id, sede_id),
            )
            deleted_lines += cursor.rowcount
            cursor.execute("SELECT COUNT(*) FROM righe_fattura WHERE documento_id = ?", (doc_id,))
            if cursor.fetchone()[0] == 0:
                cursor.execute("DELETE FROM documenti WHERE id = ?", (doc_id,))
                deleted_invoices += cursor.rowcount

    conn.commit()
    conn.close()

    if deleted_invoices == 0 and deleted_lines == 0:
        raise HTTPException(status_code=404, detail="Nessuna fattura del fornitore trovata per questo locale.")

    return {
        "success": True,
        "supplier_key": supplier_key,
        "deleted_invoices": deleted_invoices,
        "deleted_lines": deleted_lines,
        "message": f"Fornitore '{supplier_name}' eliminato ({deleted_invoices} {'fattura rimossa' if deleted_invoices == 1 else 'fatture rimosse'})."
    }

@router.get("")
def list_invoices(
    sede_id: Optional[int] = None,
    stato: Optional[str] = None,
    tipo: Optional[str] = None,
    search: Optional[str] = None,
    fornitore: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    user: dict = Depends(get_current_user)
):
    # Verifica permessi utente per consultare le fatture
    if sede_id:
        if not user_has_permission(user, sede_id, "fatture.view"):
            raise HTTPException(status_code=403, detail="Permesso non accordato per visualizzare le fatture di questa sede.")
    else:
        # Se non specifica la sede, verifica che abbia fatture.view in almeno una sede
        if not user_has_permission(user, None, "fatture.view"):
            raise HTTPException(status_code=403, detail="Non hai i permessi per accedere alla sezione Fatture e prezzi.")

    conn = get_db()
    cursor = conn.cursor()

    # Se l'utente non è admin, filtra per le sedi a cui ha effettivamente accesso
    allowed_sede_ids = _get_allowed_invoice_sede_ids(user)
    if not user.get("is_admin") and not allowed_sede_ids:
        conn.close()
        raise HTTPException(status_code=403, detail="Nessuna sede autorizzata per la consultazione fatture.")

    query = """
    SELECT 
        d.id, d.filename, d.tipo_documento, d.numero_documento, d.data_documento,
        d.cedente_denominazione, d.cedente_piva, d.importo_totale, d.imponibile_totale,
        d.iva_totale, d.divisa, d.sede_id, d.stato_assegnazione, d.metodo_assegnazione,
        d.indirizzo_resa_estratto, d.created_at,
        s.nome as sede_nome, s.colore_badge as sede_colore,
        (SELECT COUNT(*) FROM righe_fattura r WHERE r.documento_id = d.id) as tot_righe,
        (SELECT COUNT(*) FROM righe_fattura r WHERE r.documento_id = d.id AND r.sede_id IS NULL) as righe_da_assegnare,
        (SELECT COUNT(*) FROM righe_fattura r WHERE r.documento_id = d.id AND r.prodotto_id IS NULL) as righe_non_mappate
    FROM documenti d
    LEFT JOIN sedi s ON d.sede_id = s.id
    WHERE 1=1
    """
    params = []

    if sede_id:
        query += " AND (d.sede_id = ? OR d.sede_id IS NULL OR EXISTS (SELECT 1 FROM righe_fattura r WHERE r.documento_id = d.id AND r.sede_id = ?))"
        params.extend([sede_id, sede_id])
    elif not user.get("is_admin") and allowed_sede_ids:
        placeholders = ",".join(["?"] * len(allowed_sede_ids))
        query += f" AND (d.sede_id IN ({placeholders}) OR d.sede_id IS NULL OR EXISTS (SELECT 1 FROM righe_fattura r WHERE r.documento_id = d.id AND r.sede_id IN ({placeholders})))"
        params.extend(allowed_sede_ids + allowed_sede_ids)

    if stato:
        query += " AND d.stato_assegnazione = ?"
        params.append(stato)

    if tipo:
        query += " AND d.tipo_documento = ?"
        params.append(tipo)

    if fornitore:
        query += " AND UPPER(d.cedente_denominazione) LIKE ?"
        params.append(f"%{fornitore.upper()}%")

    if search:
        query += """ AND (
            UPPER(d.numero_documento) LIKE ? 
            OR UPPER(d.cedente_denominazione) LIKE ? 
            OR UPPER(d.cedente_piva) LIKE ?
            OR UPPER(d.indirizzo_resa_estratto) LIKE ?
        )"""
        s_term = f"%{search.upper()}%"
        params.extend([s_term, s_term, s_term, s_term])

    if date_from:
        query += " AND d.data_documento >= ?"
        params.append(date_from)

    if date_to:
        query += " AND d.data_documento <= ?"
        params.append(date_to)

    query += " ORDER BY d.data_documento DESC, d.numero_documento DESC"

    cursor.execute(query, params)
    invoices = [dict(row) for row in cursor.fetchall()]
    conn.close()
    return {"invoices": invoices, "total": len(invoices)}

@router.get("/{invoice_id}")
def get_invoice_detail(invoice_id: int, user: dict = Depends(get_current_user)):
    if not user_has_permission(user, None, "fatture.view"):
        raise HTTPException(status_code=403, detail="Permesso di consultazione fatture non accordato.")

    conn = get_db()
    cursor = conn.cursor()

    cursor.execute("""
    SELECT 
        d.*, 
        s.nome as sede_nome, s.colore_badge as sede_colore
    FROM documenti d
    LEFT JOIN sedi s ON d.sede_id = s.id
    WHERE d.id = ?
    """, (invoice_id,))
    doc = cursor.fetchone()
    if not doc:
        conn.close()
        raise HTTPException(status_code=404, detail="Documento non trovato")

    doc_dict = dict(doc)
    doc_sede_id = doc_dict.get("sede_id")

    # Verifica se l'utente ha accesso a questa sede
    if doc_sede_id and not user_has_permission(user, doc_sede_id, "fatture.view"):
        conn.close()
        raise HTTPException(status_code=403, detail="Non sei autorizzato a consultare i documenti di questo locale.")

    doc_dict["ddt_list"] = json.loads(doc_dict["ddt_elenco_json"] or "[]")

    cursor.execute("""
    SELECT 
        r.*,
        s.nome as sede_nome, s.colore_badge as sede_colore,
        p.nome_canonico as prodotto_nome, p.categoria as prodotto_categoria, p.unita_base as prodotto_um_base,
        m.fattore_conversione, m.unita_confezione
    FROM righe_fattura r
    LEFT JOIN sedi s ON r.sede_id = s.id
    LEFT JOIN prodotti p ON r.prodotto_id = p.id
    LEFT JOIN mappature_prodotto m ON (
        m.prodotto_id = p.id 
        AND (m.fornitore_piva IS NULL OR m.fornitore_piva = '' OR m.fornitore_piva = ?)
        AND (UPPER(r.descrizione) LIKE '%' || UPPER(m.pattern_testo) || '%')
    )
    WHERE r.documento_id = ?
    ORDER BY r.numero_linea ASC
    """, (doc_dict["cedente_piva"], invoice_id))

    rows = []
    for r in cursor.fetchall():
        row_dict = dict(r)
        is_prod, reason = classify_invoice_line(
            descrizione=row_dict.get("descrizione"),
            quantita=row_dict.get("quantita", 0),
            prezzo_unitario_netto=row_dict.get("prezzo_unitario_netto", 0),
            prezzo_totale_netto=row_dict.get("prezzo_totale_netto", 0),
            prezzo_unitario_lordo=row_dict.get("prezzo_unitario_lordo", 0),
            unita_misura=row_dict.get("unita_misura"),
            tipo_documento=doc_dict.get("tipo_documento"),
            note=row_dict.get("note"),
        )
        row_dict["is_product"] = is_prod
        row_dict["classification_reason"] = reason
        factor = row_dict["fattore_conversione"] or 1.0
        row_dict["quantita_base"] = round(row_dict["quantita"] * factor, 2)
        if row_dict["quantita"] * factor != 0:
            row_dict["prezzo_unitario_base"] = round(row_dict["prezzo_totale_netto"] / (row_dict["quantita"] * factor), 4)
        else:
            row_dict["prezzo_unitario_base"] = row_dict["prezzo_unitario_netto"]
        rows.append(row_dict)

    doc_dict["righe"] = rows
    conn.close()
    return doc_dict

@router.post("/upload")
async def upload_invoices(
    files: List[UploadFile] = File(...),
    sede_id: Optional[int] = Form(None),
    user: dict = Depends(get_current_user)
):
    # Verifica permesso di importazione
    if not user_has_permission(user, sede_id, "fatture.import"):
        raise HTTPException(status_code=403, detail="Permesso non accordato per importare fatture.")

    conn = get_db()
    results = []
    duplicates = 0
    imported = 0
    errors = 0

    for file in files:
        fname = file.filename or "file_senza_nome"
        fname_lower = fname.lower()
        try:
            content = await file.read()
            if fname_lower.endswith(".zip") or file.content_type in ["application/zip", "application/x-zip-compressed"]:
                zip_res = XmlFileImporter.process_zip_bytes(conn, content, fname, default_sede_id=sede_id)
                results.append(zip_res)
                imported += zip_res.get("imported", 0)
                duplicates += zip_res.get("duplicates", 0)
                errors += zip_res.get("errors", 0)
            else:
                res = XmlFileImporter.process_file_bytes(conn, content, fname, default_sede_id=sede_id)
                results.append(res)
                if res.get("is_duplicate"):
                    duplicates += 1
                elif res.get("success"):
                    imported += 1
                else:
                    errors += 1
        except Exception as e:
            errors += 1
            results.append({
                "filename": fname,
                "success": False,
                "is_duplicate": False,
                "message": f"Errore durante l'elaborazione di {fname}: {str(e)}"
            })

    conn.close()
    return {
        "total_files": len(files),
        "imported": imported,
        "duplicates": duplicates,
        "errors": errors,
        "details": results
    }

@router.post("/{invoice_id}/assign")
def assign_invoice_to_venue(
    invoice_id: int,
    sede_id: int = Form(...),
    apply_to_all_lines: bool = Form(True),
    user: dict = Depends(get_current_user)
):
    if not user_has_permission(user, sede_id, "fatture.assign"):
        raise HTTPException(status_code=403, detail="Permesso non accordato per assegnare fatture a questa sede.")

    conn = get_db()
    cursor = conn.cursor()

    cursor.execute("SELECT id, nome FROM sedi WHERE id = ?", (sede_id,))
    sede = cursor.fetchone()
    if not sede:
        conn.close()
        raise HTTPException(status_code=404, detail="Sede specificata non valida")

    cursor.execute("""
    UPDATE documenti 
    SET sede_id = ?, stato_assegnazione = 'COMPLETA', metodo_assegnazione = 'MANUALE'
    WHERE id = ?
    """, (sede_id, invoice_id))

    if apply_to_all_lines:
        cursor.execute("""
        UPDATE righe_fattura
        SET sede_id = ?, metodo_assegnazione = 'MANUALE'
        WHERE documento_id = ?
        """, (sede_id, invoice_id))

    conn.commit()
    conn.close()
    return {"success": True, "message": f"Fattura assegnata con successo a {sede['nome']}."}

@router.delete("/{invoice_id}")
def delete_invoice(invoice_id: int, user: dict = Depends(get_current_user)):
    if not (user.get("is_admin") or user_has_permission(user, None, "fatture.assign") or user_has_permission(user, None, "fatture.import")):
        raise HTTPException(status_code=403, detail="Permesso non accordato per eliminare fatture.")
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM documenti WHERE id = ?", (invoice_id,))
    conn.commit()
    conn.close()
    return {"success": True, "message": "Fattura eliminata con successo."}
