# Smart XML Invoice Line Classifier & Supplier/Product Normalizer
# Distinguishes real food/beverage/consumable products from ancillary/non-product invoice lines
import re
from typing import Tuple, Optional

# FatturaPA TipoCessionePrestazione values that are NOT products
NON_PRODUCT_TIPO_CESSIONE = {"SC", "PR", "AB", "AC"}

# Non-product patterns (ancillary charges, transport, deposits/empties, notes, utilities, services, discounts)
_EXCLUSION_PATTERNS = [
    # 1. Riferimenti DDT / bolle / ordini / documenti / diciture fiscali
    (re.compile(r"^\s*(rif\.?|riferimento|vs\.?|ns\.?)\s+(ddt|d\.d\.t\.|bolla|ordine|fattura|contratto|doc\.?|documento|preventivo)\b", re.I), "Riferimento documento/DDT"),
    (re.compile(r"^\s*(ddt|d\.d\.t\.|bolla)\s*(n\.?|nr\.?|num\.?)?\s*[\d/\-]+", re.I), "Riferimento DDT"),
    (re.compile(r"\b(dichiarazione\s+d['’]intento|split\s+payment|reverse\s+charge|inversione\s+contabile|esente\s+iva\s+art|non\s+imponibile\s+art|operazione\s+non\s+soggetta|fuori\s+campo\s+iva)\b", re.I), "Dicitura fiscale"),

    # 2. Spese accessorie: trasporto, spedizione, consegna, imballo, incasso, bollo, CONAI
    (re.compile(r"\b(spes[ae]\s+(di\s+)?(trasporto|spedizione|consegna|imballo|imballaggio|incasso|bancar[ie]|amministrativ[ae]|gestione|istruttoria|postali|segreteria|bollo|varie|accessori[ae]|fatturazione))\b", re.I), "Spese accessorie"),
    (re.compile(r"\b(contributo\s+(di\s+)?(trasporto|spedizione|consegna|logistico|logistica|conai|ambientale|raee|energetico|carburante|gestione|incasso|spese|imballo))\b", re.I), "Contributo/spesa accessoria"),
    (re.compile(r"^\s*(trasporto|spedizione|consegna\s+merce|consegna\s+a\s+domicilio|porto\s+franco|porto\s+assegnato|diritto\s+di\s+chiamata|diritti\s+di\s+incasso|diritti\s+di\s+segreteria|costo\s+trasporto|costo\s+consegna|addebito\s+trasporto|addebito\s+spese|nolo\s+mezzo|imballo|imballaggio|spese\s+fisse)\b", re.I), "Trasporto/spese"),
    (re.compile(r"\b(conai|ecocontributo|eco[\-\s]?contributo|contributo\s+raee|raee|pfu)\b", re.I), "Contributo CONAI/ambientale"),
    (re.compile(r"\b(imposta\s+di\s+bollo|bollo\s+virtuale|bollo\s+in\s+fattura|marca\s+da\s+bollo|rivalsa\s+bollo)\b", re.I), "Imposta di bollo"),

    # 3. Cauzioni, vuoti a rendere, fusti/casse/bancali vuoti
    (re.compile(r"\b(cauzion[ei]|deposito\s+cauzionale|vuot[oi]\s+a\s+rendere|reso\s+vuot[oi]|addebito\s+vuot[oi]|accredito\s+vuot[oi]|storno\s+vuot[oi]|cauz\.)\b", re.I), "Cauzione/vuoti"),
    (re.compile(r"\b(fust[oi]\s+vuot[oi]|cass[ae]\s+vuot[ae]|bottigli[ae]\s+vuot[ae]|bancal[ei]\s+epal|pallet\s+epal|pedan[ae]\s+epal|reso\s+fust[oi]|reso\s+cass[ae]|reso\s+bancal[ei]|reso\s+pallet)\b", re.I), "Vuoti/pallet"),

    # 4. Sconti, abbuoni, arrotondamenti, commissioni, addebiti bancari
    (re.compile(r"^\s*(scont[oi]|abbuon[oi]|arrotondament[oi]|maggiorazion[ei]|commission[ei]|interessi\s+di\s+mora|spese\s+riba|spese\s+rid|spese\s+sdd|incasso\s+riba|incasso\s+effetto|addebito\s+bancario|recupero\s+spese|storno|accredito|nota\s+di\s+credito)\b", re.I), "Sconto/abbuono/commissione"),
    (re.compile(r"\b(sconto\s+(incondizionato|commerciale|cassa|fine\s+anno|extra|forfait)|omaggio\s+senza\s+rivalsa)\b", re.I), "Sconto/omaggio"),

    # 5. Servizi non di consumo, canoni, noleggi, manutenzioni, utenze, consulenze, tasse
    (re.compile(r"\b(canone\s+(mensile|annuale|trimestrale|bimestrale|semestrale|noleggio|locazione|affitto|assistenza|manutenzione|abbonamento|pos|software|gestionale|cloud|internet|telefonico|rai|siae|acqua|luce|gas|servizio))\b", re.I), "Canone/abbonamento"),
    (re.compile(r"\b(noleggio\s+(attrezzatur|impianto|spillat|macchina|registratore|pos|cassa|lavastovigli|auto|furgon|biancheri|tovagli|capp))\b", re.I), "Noleggio attrezzature/servizi"),
    (re.compile(r"\b(manutenzione\s+(ordinaria|straordinaria|impianto|caldaia|estintor|frigorifer|cappa|registratore|cassa|spillat)|intervento\s+tecnico|uscita\s+tecnico|chiamata\s+tecnico|manodopera|ore\s+lavoro|assistenza\s+tecnica|consulenza\s+(fiscale|del\s+lavoro|legale|haccp|amministrativa)|onorari[o]?|compenso\s+professionale|tenuta\s+contabilit|elaborazione\s+paghe|cedolini)\b", re.I), "Servizio/manutenzione/consulenza"),
    (re.compile(r"\b(energia\s+elettrica|materia\s+energia|trasporto\s+e\s+gestione\s+contatore|oneri\s+di\s+sistema|quota\s+fissa|quota\s+potenza|accis[ae]\s+(energia|gas|elettric)|fornitura\s+gas\s+naturale|consumo\s+gas\s+metano|servizio\s+idrico|fognatura|depurazione|tariffa\s+rifiuti|\btari\b)\b", re.I), "Utenza/tributo"),
    (re.compile(r"\b(abbonamento|licenza\s+software|rinnovo\s+dominio|hosting|pubblicit[aà]|sponsorizzazione|assicurazione|polizza|premio\s+assicurativo|affitto\s+local[ei]|locazione\s+immobile|diritti\s+siae|tassa\s+di\s+soggiorno|diritto\s+camerale|tributi|sanzioni|rivalsa\s+inps|cassa\s+previdenza)\b", re.I), "Servizio amministrativo/canone"),
]

# Normalization map for common Italian units of measure
_UM_ALIASES = {
    "NR": "PZ", "N": "PZ", "N.": "PZ", "NUM": "PZ", "PZ": "PZ", "PZI": "PZ", "PEZZI": "PZ", "PEZZO": "PZ", "UN": "PZ", "UNIT": "PZ", "UNI": "PZ", "PCE": "PZ", "C62": "PZ",
    "KG": "KG", "KGM": "KG", "CHILI": "KG", "CHILO": "KG",
    "G": "GR", "GR": "GR", "GRM": "GR", "GRAMMI": "GR",
    "L": "LT", "LT": "LT", "LTR": "LT", "LITRI": "LT", "LITRO": "LT",
    "CL": "CL", "ML": "ML", "HL": "HL",
    "CT": "CT", "CRT": "CT", "CART": "CT", "CARTONE": "CT", "CARTONI": "CT", "BX": "CT", "BOX": "CT",
    "CF": "CF", "CONF": "CF", "CONFEZIONE": "CF", "CONFEZIONI": "CF", "PK": "CF", "PACK": "CF",
    "BT": "BT", "BOTT": "BT", "BOTTIGLIA": "BT", "BOTTIGLIE": "BT",
    "FS": "FUSTO", "FUSTO": "FUSTO", "FUSTI": "FUSTO", "KEG": "FUSTO",
    "CS": "CASSA", "CASSA": "CASSA", "CASSE": "CASSA",
    "SC": "SCAT", "SCAT": "SCAT", "SCATOLA": "SCAT",
    "VS": "VAS", "VAS": "VAS", "VASCHETTA": "VAS",
    "BZ": "BUSTA", "BUSTA": "BUSTA", "BUSTE": "BUSTA", "SAC": "SACCO", "SACCO": "SACCO",
}

_TRAILING_DDT_RE = re.compile(r"\s*[\(\-\|,]?\s*(rif\.?\s*)?(ddt|d\.d\.t\.|bolla)\s*(n\.?|nr\.?)?\s*[\d/\-]+.*$", re.I)


def normalize_unit(unita_misura: Optional[str]) -> str:
    raw = (unita_misura or "").strip().upper()
    if not raw:
        return "PZ"
    return _UM_ALIASES.get(raw, raw)


def normalize_supplier_key(denominazione: Optional[str], piva: Optional[str] = None) -> str:
    """Chiave univoca normalizzata per raggruppare lo stesso fornitore tra più fatture."""
    p = re.sub(r"[^A-Z0-9]", "", (piva or "").strip().upper())
    if p:
        return f"PIVA:{p}"
    name = " ".join((denominazione or "FORNITORE").strip().upper().split())
    return f"NAME:{name}"


def normalize_product_display_and_key(descrizione: Optional[str], unita_misura: Optional[str] = None) -> Tuple[str, str, str]:
    """
    Normalizza la descrizione del prodotto di un fornitore per il raggruppamento
    e l'ordinamento alfabetico mantenendo leggibilità e unità di misura separata.
    """
    raw = " ".join((descrizione or "").strip().split())
    cleaned = _TRAILING_DDT_RE.sub("", raw).strip(" -/|;,.")
    if not cleaned:
        cleaned = raw
    um = normalize_unit(unita_misura)
    key_name = re.sub(r"\s+", " ", cleaned.upper()).strip()
    group_key = f"{key_name}||{um}"
    return cleaned, group_key, um


def extract_tipo_cessione_from_note(note: Optional[str]) -> str:
    if not note:
        return ""
    m = re.search(r"TIPO_CESSIONE:([A-Z]{2})", str(note).upper())
    return m.group(1) if m else ""


def classify_invoice_line(
    descrizione: Optional[str],
    quantita: float,
    prezzo_unitario_netto: float,
    prezzo_totale_netto: float,
    prezzo_unitario_lordo: Optional[float] = None,
    unita_misura: Optional[str] = None,
    tipo_cessione: Optional[str] = None,
    tipo_documento: Optional[str] = "TD01",
    note: Optional[str] = None,
) -> Tuple[bool, str]:
    """
    Analizza una singola riga di fattura XML e determina se rappresenta un prodotto
    reale (alimentare o di consumo) oppure una riga accessoria/descrittiva/non-prodotto.
    Restituisce (is_product, motivo).
    """
    doc_type = (tipo_documento or "TD01").strip().upper()
    if doc_type in ("TD04", "TD08"):
        return False, "Nota di credito"

    tc = (tipo_cessione or extract_tipo_cessione_from_note(note) or "").strip().upper()
    if tc in NON_PRODUCT_TIPO_CESSIONE:
        labels = {
            "SC": "Sconto riga (XML)",
            "PR": "Premio (XML)",
            "AB": "Abbuono (XML)",
            "AC": "Spesa accessoria (XML)",
        }
        return False, labels.get(tc, "Riga accessoria XML")

    desc = " ".join((descrizione or "").strip().split())
    if not desc or not re.search(r"[A-Za-zÀ-ÖØ-öø-ÿ]", desc):
        return False, "Riga vuota o separatore"

    qty = float(quantita or 0.0)
    pu_net = float(prezzo_unitario_netto or 0.0)
    pt_net = float(prezzo_totale_netto or 0.0)
    pu_lordo = float(prezzo_unitario_lordo) if prezzo_unitario_lordo is not None else pu_net

    # Righe descrittive / note / omaggi a valore zero o storni negativi
    if pt_net == 0.0 and pu_net == 0.0 and pu_lordo == 0.0:
        return False, "Riga descrittiva/nota (importo 0)"
    if pt_net <= 0.0 or pu_net <= 0.0 or qty <= 0.0:
        return False, "Sconto, storno o omaggio (importo <= 0)"

    # Controllo semantico su spese accessorie, trasporti, cauzioni, servizi, utenze
    for pattern, reason in _EXCLUSION_PATTERNS:
        if pattern.search(desc):
            return False, reason

    return True, "Prodotto"
