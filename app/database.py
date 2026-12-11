# Database and core models for Fatture Locali & HACCP (Krügel – Lavis & Cafè L’Incontro – Pergine)
import sqlite3
import os
import json
from datetime import datetime, timedelta
from app.services.auth_service import hash_password, verify_password

DB_PATH = os.environ.get("DB_PATH", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "fatture_locali.db"))

ALL_PERMISSIONS = [
    # Fatture e prezzi
    ("fatture.view", "Fatture e prezzi", "Consultare fatture, fornitori e tutti i prezzi"),
    ("fatture.view_best_period", "Fatture e prezzi", "Consultare solo elenco fornitori e periodo prezzo più basso (senza mostrare alcun prezzo)"),
    ("fatture.import", "Fatture e prezzi", "Importare ed eliminare fatture XML / ZIP"),
    # HACCP Cucina - Etichette
    ("haccp.labels.view", "HACCP Cucina – Etichette", "Consultare lo storico"),
    ("haccp.labels.create", "HACCP Cucina – Etichette", "Creare etichette e lotti"),
    ("haccp.labels.print", "HACCP Cucina – Etichette", "Stampare e ristampare"),
    # HACCP Cucina - Temperature
    ("haccp.temp.view", "HACCP Cucina – Temperature", "Consultare lo storico"),
    ("haccp.temp.record", "HACCP Cucina – Temperature", "Registrare i controlli"),
    ("haccp.temp.bulk_record", "HACCP Cucina – Temperature", "Registrazione cumulativa rapida di tutti i frigoriferi cucina"),
    ("haccp.temp.manage", "HACCP Cucina – Temperature", "Gestire e rinominare i frigoriferi"),
    # HACCP Cucina - Cambio olio
    ("haccp.oil.view", "HACCP Cucina – Cambio olio", "Consultare lo storico"),
    ("haccp.oil.record", "HACCP Cucina – Cambio olio", "Registrare i cambi"),
    ("haccp.oil.manage", "HACCP Cucina – Cambio olio", "Configurare le friggitrici"),
    # HACCP Cucina - Pulizia cappa
    ("haccp.hood.view", "HACCP Cucina – Pulizia cappa", "Consultare lo storico"),
    ("haccp.hood.record", "HACCP Cucina – Pulizia cappa", "Registrare la pulizia"),
    # HACCP Cucina - Pulizia muri
    ("haccp.cleaning.walls.view", "HACCP Cucina – Pulizia muri", "Consultare lo storico"),
    ("haccp.cleaning.walls.record", "HACCP Cucina – Pulizia muri", "Registrare la pulizia"),
    # HACCP Cucina - Pulizia vetri
    ("haccp.cleaning.windows.view", "HACCP Cucina – Pulizia vetri", "Consultare lo storico"),
    ("haccp.cleaning.windows.record", "HACCP Cucina – Pulizia vetri", "Registrare la pulizia"),
    # HACCP Cucina - Pulizia magazzino
    ("haccp.cleaning.warehouse.view", "HACCP Cucina – Pulizia magazzino", "Consultare lo storico"),
    ("haccp.cleaning.warehouse.record", "HACCP Cucina – Pulizia magazzino", "Registrare la pulizia"),
    # HACCP Cucina - Pulizia dispensa
    ("haccp.cleaning.pantry.view", "HACCP Cucina – Pulizia dispensa", "Consultare lo storico"),
    ("haccp.cleaning.pantry.record", "HACCP Cucina – Pulizia dispensa", "Registrare la pulizia"),
    # HACCP Cucina - Monitoraggio infestanti
    ("haccp.pests.view", "HACCP Cucina – Monitoraggio infestanti", "Consultare lo storico"),
    ("haccp.pests.record", "HACCP Cucina – Monitoraggio infestanti", "Registrare la verifica"),
    # HACCP Cucina - Pulizia mobili
    ("haccp.furniture.view", "HACCP Cucina – Pulizia mobili", "Consultare lo storico pulizia mobili cucina"),
    ("haccp.furniture.record", "HACCP Cucina – Pulizia mobili", "Registrare la pulizia mobili cucina"),
    ("haccp.furniture.manage", "HACCP Cucina – Pulizia mobili", "Configurare e aggiungere mobili cucina"),
    # HACCP Bar - Pulizie Bar (settimanali)
    ("haccp.bar.cleaning.view", "HACCP Bar – Pulizie del Bar", "Consultare stato e storico pulizie bar"),
    ("haccp.bar.cleaning.record", "HACCP Bar – Pulizie del Bar", "Registrare le pulizie settimanali bar"),
    ("haccp.bar.cleaning.manage", "HACCP Bar – Pulizie del Bar", "Aggiungere, modificare o eliminare attività di pulizia bar"),
    # HACCP Bar - Pulizia mobili Bar
    ("haccp.bar.furniture.view", "HACCP Bar – Pulizia mobili Bar", "Consultare lo storico pulizia mobili bar"),
    ("haccp.bar.furniture.record", "HACCP Bar – Pulizia mobili Bar", "Registrare la pulizia mobili bar"),
    ("haccp.bar.furniture.manage", "HACCP Bar – Pulizia mobili Bar", "Configurare e aggiungere mobili bar"),
    # HACCP Bar - Temperature Frigoriferi Bar
    ("haccp.bar.temp.view", "HACCP Bar – Temperature Frigo Bar", "Consultare lo storico temperature bar"),
    ("haccp.bar.temp.record", "HACCP Bar – Temperature Frigo Bar", "Registrare i controlli temperature bar"),
    ("haccp.bar.temp.bulk_record", "HACCP Bar – Temperature Frigo Bar", "Registrazione cumulativa rapida di tutti i frigoriferi bar"),
    ("haccp.bar.temp.manage", "HACCP Bar – Temperature Frigo Bar", "Gestire e configurare i frigoriferi bar"),
    # HACCP Pizzeria - Etichette
    ("haccp.pizzeria.labels.view", "HACCP Pizzeria – Etichette", "Consultare lo storico etichette pizzeria"),
    ("haccp.pizzeria.labels.create", "HACCP Pizzeria – Etichette", "Creare etichette e lotti pizzeria"),
    ("haccp.pizzeria.labels.print", "HACCP Pizzeria – Etichette", "Stampare e ristampare etichette pizzeria"),
    # HACCP Pizzeria - Pulizia mobili
    ("haccp.pizzeria.furniture.view", "HACCP Pizzeria – Pulizia mobili", "Consultare lo storico pulizia mobili pizzeria"),
    ("haccp.pizzeria.furniture.record", "HACCP Pizzeria – Pulizia mobili", "Registrare la pulizia mobili pizzeria"),
    ("haccp.pizzeria.furniture.manage", "HACCP Pizzeria – Pulizia mobili", "Configurare e aggiungere mobili pizzeria"),
]

def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 10000;")
    return conn

def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True) if os.path.dirname(DB_PATH) else None
    conn = get_db()
    conn.execute("PRAGMA journal_mode = WAL;")
    cursor = conn.cursor()

    # Sedi di consegna (Krügel – Lavis, Cafè L’Incontro – Pergine)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS sedi (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL UNIQUE,
        codice TEXT NOT NULL UNIQUE,
        indirizzo TEXT NOT NULL,
        cap TEXT,
        comune TEXT NOT NULL,
        provincia TEXT,
        parole_chiave TEXT,
        colore_badge TEXT DEFAULT '#3b82f6',
        is_active INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Regole di assegnazione automatica personalizzabili
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS regole_assegnazione (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        tipo_campo TEXT NOT NULL,
        operatore TEXT NOT NULL DEFAULT 'CONTIENE',
        valore_match TEXT NOT NULL,
        priorita INTEGER DEFAULT 10,
        descrizione TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # Fatture importate
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS documenti (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL,
        file_hash TEXT UNIQUE NOT NULL,
        sdi_identificativo TEXT,
        tipo_documento TEXT NOT NULL,
        numero_documento TEXT NOT NULL,
        data_documento DATE NOT NULL,
        cedente_denominazione TEXT NOT NULL,
        cedente_piva TEXT,
        cedente_codice_fiscale TEXT,
        cedente_indirizzo TEXT,
        cedente_comune TEXT,
        cessionario_piva TEXT,
        cessionario_denominazione TEXT,
        importo_totale REAL NOT NULL,
        imponibile_totale REAL,
        iva_totale REAL,
        divisa TEXT DEFAULT 'EUR',
        sede_id INTEGER,
        stato_assegnazione TEXT DEFAULT 'DA_ASSEGNARE',
        metodo_assegnazione TEXT,
        ddt_elenco_json TEXT,
        indirizzo_resa_estratto TEXT,
        raw_xml TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE SET NULL
    );
    """)

    # Righe di fattura
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS righe_fattura (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        documento_id INTEGER NOT NULL,
        numero_linea INTEGER NOT NULL,
        codice_articolo TEXT,
        descrizione TEXT NOT NULL,
        quantita REAL NOT NULL,
        unita_misura TEXT,
        prezzo_unitario_lordo REAL NOT NULL,
        sconto_percentuale REAL DEFAULT 0,
        sconto_importo REAL DEFAULT 0,
        prezzo_unitario_netto REAL NOT NULL,
        prezzo_totale_netto REAL NOT NULL,
        aliquota_iva REAL DEFAULT 0,
        riferimento_ddt_numero TEXT,
        riferimento_ddt_data DATE,
        sede_id INTEGER,
        metodo_assegnazione TEXT DEFAULT 'DA_ASSEGNARE',
        prodotto_id INTEGER,
        note TEXT,
        FOREIGN KEY (documento_id) REFERENCES documenti (id) ON DELETE CASCADE,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE SET NULL,
        FOREIGN KEY (prodotto_id) REFERENCES prodotti (id) ON DELETE SET NULL
    );
    """)

    # Prodotti canonici
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS prodotti (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome_canonico TEXT NOT NULL UNIQUE,
        categoria TEXT NOT NULL,
        unita_base TEXT NOT NULL,
        descrizione TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # Mappature descrizioni/codici fornitori
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS mappature_prodotto (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        prodotto_id INTEGER NOT NULL,
        fornitore_piva TEXT,
        fornitore_denominazione TEXT,
        pattern_testo TEXT NOT NULL,
        tipo_match TEXT DEFAULT 'CONTIENE',
        fattore_conversione REAL NOT NULL DEFAULT 1.0,
        unita_confezione TEXT,
        note TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (prodotto_id) REFERENCES prodotti (id) ON DELETE CASCADE
    );
    """)

    # Configurazione TeamSystem Digital
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS teamsystem_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        is_enabled INTEGER DEFAULT 0,
        environment TEXT DEFAULT 'sandbox',
        client_id TEXT DEFAULT '',
        client_secret TEXT DEFAULT '',
        company_id TEXT DEFAULT '',
        last_sync_at TIMESTAMP,
        last_sync_status TEXT,
        last_sync_message TEXT,
        auto_sync_interval_hours INTEGER DEFAULT 24,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    # ========================================================
    # TABELLE ACCOUNT & PERMESSI
    # ========================================================
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS utenti (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        password_plain TEXT,
        nome_completo TEXT NOT NULL,
        is_admin INTEGER DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        privacy_accepted INTEGER DEFAULT 0,
        privacy_accepted_at TEXT,
        privacy_version TEXT,
        privacy_accepted_ip TEXT,
        privacy_text_snapshot TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    """)

    cursor.execute("""
    CREATE TABLE IF NOT EXISTS sessioni (
        token TEXT PRIMARY KEY,
        utente_id INTEGER NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NOT NULL,
        FOREIGN KEY (utente_id) REFERENCES utenti (id) ON DELETE CASCADE
    );
    """)

    cursor.execute("""
    CREATE TABLE IF NOT EXISTS log_accessi_utenti (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        utente_id INTEGER,
        username TEXT NOT NULL,
        nome_completo TEXT NOT NULL,
        is_admin INTEGER DEFAULT 0,
        session_token TEXT,
        login_at TEXT NOT NULL,
        logout_at TEXT,
        logout_reason TEXT,
        ip_address TEXT,
        user_agent TEXT,
        FOREIGN KEY (utente_id) REFERENCES utenti (id) ON DELETE SET NULL
    );
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_log_accessi_login_at ON log_accessi_utenti (login_at DESC);")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_log_accessi_token ON log_accessi_utenti (session_token);")

    cursor.execute("""
    CREATE TABLE IF NOT EXISTS permessi_utente (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        utente_id INTEGER NOT NULL,
        sede_id INTEGER NOT NULL,
        permesso TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(utente_id, sede_id, permesso),
        FOREIGN KEY (utente_id) REFERENCES utenti (id) ON DELETE CASCADE,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # ========================================================
    # TABELLE MODULO HACCP
    # ========================================================
    # 1. Configurazione Prodotti per Etichette Alimenti (durata personalizzata per sede)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_prodotti_etichette (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        nome_prodotto TEXT NOT NULL,
        durata_ore INTEGER NOT NULL DEFAULT 48, -- default 48 ore secondo piano HACCP
        categoria TEXT DEFAULT 'Generale',
        note TEXT,
        is_active INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 2. Storico Etichette Alimenti Stampate
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_etichette (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        prodotto TEXT NOT NULL,
        preparato_da TEXT NOT NULL,
        data_preparazione TEXT NOT NULL, -- YYYY-MM-DD HH:MM
        data_scadenza TEXT NOT NULL, -- YYYY-MM-DD HH:MM
        durata_ore INTEGER NOT NULL DEFAULT 48,
        larghezza_mm INTEGER DEFAULT 60,
        altezza_mm INTEGER DEFAULT 40,
        avviso_scadenza INTEGER DEFAULT 0,
        stato_scadenza TEXT DEFAULT 'ATTIVO',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 3. Anagrafica Frigoriferi / Celle
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_frigoriferi (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        nome TEXT NOT NULL,
        area TEXT NOT NULL DEFAULT 'cucina', -- 'cucina' | 'bar'
        temperatura_target REAL DEFAULT 4.0,
        temperatura_min REAL DEFAULT 0.0,
        temperatura_max REAL DEFAULT 4.0,
        is_active INTEGER DEFAULT 1,
        ordine INTEGER DEFAULT 10,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 4. Registrazioni Temperature Frigoriferi
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_temperature (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        frigorifero_id INTEGER NOT NULL,
        data_controllo DATE NOT NULL,
        ora_controllo TIME NOT NULL,
        temperatura REAL NOT NULL,
        operatore TEXT NOT NULL,
        esito TEXT NOT NULL, -- 'CONFORME' o 'NON_CONFORME'
        azione_correttiva TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE,
        FOREIGN KEY (frigorifero_id) REFERENCES haccp_frigoriferi (id) ON DELETE CASCADE
    );
    """)

    # 5. Anagrafica Friggitrici
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_friggitrici (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        nome TEXT NOT NULL,
        is_active INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 6. Registrazioni Cambio Olio Friggitrici
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_cambio_olio (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        friggitrice_id INTEGER NOT NULL,
        data_cambio DATE NOT NULL,
        ora_cambio TIME NOT NULL,
        operatore TEXT NOT NULL,
        note TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE,
        FOREIGN KEY (friggitrice_id) REFERENCES haccp_friggitrici (id) ON DELETE CASCADE
    );
    """)

    # 7. Registrazioni Pulizia Settimanale Cappa
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_pulizia_cappa (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        anno INTEGER NOT NULL,
        settimana_numero INTEGER NOT NULL, -- numero settimana ISO (1-53)
        data_inizio_settimana DATE NOT NULL,
        data_fine_settimana DATE NOT NULL,
        data_pulizia DATE NOT NULL,
        ora_pulizia TIME NOT NULL,
        operatore TEXT NOT NULL,
        note TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 8. Lotti Alimenti Preparati (condivisi per preparazione e pezzi)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_lotti (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        lotto_interno TEXT NOT NULL UNIQUE,
        lotto_originale TEXT NOT NULL,
        prodotto TEXT NOT NULL,
        prodotto_id INTEGER,
        preparato_da TEXT NOT NULL,
        data_preparazione TEXT NOT NULL,
        data_scadenza TEXT NOT NULL,
        durata_ore INTEGER NOT NULL DEFAULT 48,
        numero_pezzi INTEGER NOT NULL DEFAULT 1,
        larghezza_mm INTEGER DEFAULT 60,
        altezza_mm INTEGER DEFAULT 40,
        avviso_scadenza INTEGER DEFAULT 0,
        stato_scadenza TEXT DEFAULT 'ATTIVO',
        idempotency_key TEXT UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 9. Contatore Sequenziale Univoco Lotti per Sede (LAV-000001, PER-000001)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_lotti_contatore (
        sede_id INTEGER PRIMARY KEY,
        ultimo_progressivo INTEGER NOT NULL DEFAULT 0,
        prefisso TEXT NOT NULL,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 10. Registri Pulizie Generali (Muri - mensile, Vetri - mensile, Magazzino - settimanale)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_pulizie (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        tipo_pulizia TEXT NOT NULL, -- 'muri', 'vetri', 'magazzino'
        data_esecuzione DATE NOT NULL,
        ora_esecuzione TIME NOT NULL,
        operatore TEXT NOT NULL,
        note TEXT,
        prossima_scadenza DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 11. Monitoraggio Infestanti (Questionario guidato a cascata 8 voci)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_infestanti (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        data_controllo DATE NOT NULL,
        ora_controllo TIME NOT NULL,
        operatore TEXT NOT NULL,
        has_presenze INTEGER NOT NULL DEFAULT 0,
        risposte_json TEXT NOT NULL, -- JSON con le 8 voci e dettagli
        note_generali TEXT,
        prossima_scadenza DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 12. Anagrafica Mobili & Piani di Lavoro (Codici M1, M2... Cucina / MB1, MB2... Bar)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_mobili (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        codice TEXT NOT NULL, -- es. M1, M2, M3 (cucina) / MB1, MB2 (bar)
        nome TEXT NOT NULL,   -- es. Banco Bar, Mobile Acciaio Cucina 1
        area TEXT NOT NULL DEFAULT 'cucina', -- 'cucina' | 'bar'
        is_active INTEGER DEFAULT 1,
        ordine INTEGER DEFAULT 10,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # 13. Registrazioni Pulizia Mobili (avviso scadenza ogni 7 giorni)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_pulizia_mobili (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        mobile_id INTEGER NOT NULL,
        data_pulizia DATE NOT NULL,
        ora_pulizia TIME NOT NULL,
        operatore TEXT NOT NULL,
        note TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE,
        FOREIGN KEY (mobile_id) REFERENCES haccp_mobili (id) ON DELETE CASCADE
    );
    """)

    # 14. Anagrafica Attività / Sottosezioni Pulizie del Bar (personalizzabili per locale)
    cursor.execute("""
    CREATE TABLE IF NOT EXISTS haccp_bar_pulizie_attivita (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sede_id INTEGER NOT NULL,
        task_key TEXT NOT NULL,
        nome TEXT NOT NULL,
        icon TEXT DEFAULT '🧽',
        descrizione TEXT DEFAULT '',
        cadenza_giorni INTEGER NOT NULL DEFAULT 7,
        ordine INTEGER DEFAULT 10,
        is_active INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(sede_id, task_key),
        FOREIGN KEY (sede_id) REFERENCES sedi (id) ON DELETE CASCADE
    );
    """)

    # Migrazioni dinamiche colonne haccp_etichette (protette da concorrenza multi-worker)
    try:
        cursor.execute("PRAGMA table_info(haccp_etichette)")
        cols_etichette = [r["name"] for r in cursor.fetchall()]
        if "lotto_originale" not in cols_etichette:
            cursor.execute("ALTER TABLE haccp_etichette ADD COLUMN lotto_originale TEXT")
        if "lotto_interno" not in cols_etichette:
            cursor.execute("ALTER TABLE haccp_etichette ADD COLUMN lotto_interno TEXT")
        if "numero_pezzi" not in cols_etichette:
            cursor.execute("ALTER TABLE haccp_etichette ADD COLUMN numero_pezzi INTEGER DEFAULT 1")
        if "numero_pezzo" not in cols_etichette:
            cursor.execute("ALTER TABLE haccp_etichette ADD COLUMN numero_pezzo INTEGER DEFAULT 1")
        if "lotto_id" not in cols_etichette:
            cursor.execute("ALTER TABLE haccp_etichette ADD COLUMN lotto_id INTEGER")
        if "avviso_scadenza" not in cols_etichette:
            cursor.execute("ALTER TABLE haccp_etichette ADD COLUMN avviso_scadenza INTEGER DEFAULT 0")
        if "stato_scadenza" not in cols_etichette:
            cursor.execute("ALTER TABLE haccp_etichette ADD COLUMN stato_scadenza TEXT DEFAULT 'ATTIVO'")
        if "area" not in cols_etichette:
            cursor.execute("ALTER TABLE haccp_etichette ADD COLUMN area TEXT NOT NULL DEFAULT 'cucina'")
        cursor.execute("UPDATE haccp_etichette SET area = 'cucina' WHERE area IS NULL OR TRIM(area) = ''")
        conn.commit()
    except Exception as e:
        print(f"[Init DB] Nota migrazione etichette: {e}")

    # Migrazione dinamica colonna area su haccp_prodotti_etichette (cucina vs pizzeria)
    try:
        cursor.execute("PRAGMA table_info(haccp_prodotti_etichette)")
        cols_prod_et = [r["name"] for r in cursor.fetchall()]
        if "area" not in cols_prod_et:
            cursor.execute("ALTER TABLE haccp_prodotti_etichette ADD COLUMN area TEXT NOT NULL DEFAULT 'cucina'")
        cursor.execute("UPDATE haccp_prodotti_etichette SET area = 'cucina' WHERE area IS NULL OR TRIM(area) = ''")
        conn.commit()
    except Exception as e:
        print(f"[Init DB] Nota migrazione prodotti etichette: {e}")

    # Migrazioni dinamiche colonne haccp_lotti (protette da concorrenza multi-worker)
    try:
        cursor.execute("PRAGMA table_info(haccp_lotti)")
        cols_lotti = [r["name"] for r in cursor.fetchall()]
        if "avviso_scadenza" not in cols_lotti:
            cursor.execute("ALTER TABLE haccp_lotti ADD COLUMN avviso_scadenza INTEGER DEFAULT 0")
        if "stato_scadenza" not in cols_lotti:
            cursor.execute("ALTER TABLE haccp_lotti ADD COLUMN stato_scadenza TEXT DEFAULT 'ATTIVO'")
        if "area" not in cols_lotti:
            cursor.execute("ALTER TABLE haccp_lotti ADD COLUMN area TEXT NOT NULL DEFAULT 'cucina'")
        cursor.execute("UPDATE haccp_lotti SET area = 'cucina' WHERE area IS NULL OR TRIM(area) = ''")
        conn.commit()
    except Exception as e:
        print(f"[Init DB] Nota migrazione lotti: {e}")

    # Migrazione dinamica colonne e allineamento temperature haccp_frigoriferi (protette da concorrenza multi-worker)
    try:
        cursor.execute("PRAGMA table_info(haccp_frigoriferi)")
        cols_frigoriferi = [r["name"] for r in cursor.fetchall()]
        if "temperatura_target" not in cols_frigoriferi:
            cursor.execute("ALTER TABLE haccp_frigoriferi ADD COLUMN temperatura_target REAL DEFAULT 4.0")
        if "area" not in cols_frigoriferi:
            cursor.execute("ALTER TABLE haccp_frigoriferi ADD COLUMN area TEXT NOT NULL DEFAULT 'cucina'")
        cursor.execute("UPDATE haccp_frigoriferi SET area = 'cucina' WHERE area IS NULL OR TRIM(area) = ''")
        conn.commit()
    except Exception as e:
        print(f"[Init DB] Colonna temperatura_target/area già presente o gestita: {e}")

    # Migrazione dinamica colonna area su haccp_mobili (cucina vs bar, protetta da concorrenza multi-worker)
    try:
        cursor.execute("PRAGMA table_info(haccp_mobili)")
        cols_mobili = [r["name"] for r in cursor.fetchall()]
        if "area" not in cols_mobili:
            cursor.execute("ALTER TABLE haccp_mobili ADD COLUMN area TEXT NOT NULL DEFAULT 'cucina'")
        cursor.execute("UPDATE haccp_mobili SET area = 'cucina' WHERE area IS NULL OR TRIM(area) = ''")
        conn.commit()
    except Exception as e:
        print(f"[Init DB] Nota migrazione area haccp_mobili: {e}")

    # Migrazione dinamica colonne utenti (password_plain + tracciamento conferma informativa privacy)
    try:
        cursor.execute("PRAGMA table_info(utenti)")
        cols_utenti = [r["name"] for r in cursor.fetchall()]
        if "password_plain" not in cols_utenti:
            cursor.execute("ALTER TABLE utenti ADD COLUMN password_plain TEXT")
        if "privacy_accepted" not in cols_utenti:
            cursor.execute("ALTER TABLE utenti ADD COLUMN privacy_accepted INTEGER DEFAULT 0")
        if "privacy_accepted_at" not in cols_utenti:
            cursor.execute("ALTER TABLE utenti ADD COLUMN privacy_accepted_at TEXT")
        if "privacy_version" not in cols_utenti:
            cursor.execute("ALTER TABLE utenti ADD COLUMN privacy_version TEXT")
        if "privacy_accepted_ip" not in cols_utenti:
            cursor.execute("ALTER TABLE utenti ADD COLUMN privacy_accepted_ip TEXT")
        if "privacy_text_snapshot" not in cols_utenti:
            cursor.execute("ALTER TABLE utenti ADD COLUMN privacy_text_snapshot TEXT")
        # Valorizza eventuali account predefiniti se ancora con password standard
        for def_user, def_pw in [("admin", "admin"), ("cucina.lavis", "cucina")]:
            cursor.execute("SELECT id, password_hash, salt, password_plain FROM utenti WHERE username = ?", (def_user,))
            urow = cursor.fetchone()
            if urow and not urow["password_plain"]:
                if verify_password(def_pw, urow["password_hash"], urow["salt"]):
                    cursor.execute("UPDATE utenti SET password_plain = ? WHERE id = ?", (def_pw, urow["id"]))
        conn.commit()
    except Exception as e:
        print(f"[Init DB] Nota migrazione colonne utenti: {e}")

    # Tabella tracciamento migrazioni di sistema
    try:
        cursor.execute("""
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        """)
        conn.commit()

        # Allineamento una-tantum: tutti i frighi positivi a 4.0°C (range 0.0 - 4.0) e i freezer a -18.0°C (range -24.0 - -18.0)
        cursor.execute("SELECT version FROM schema_migrations WHERE version = '20261128_fridge_target_4_and_minus18'")
        if not cursor.fetchone():
            # Aggiorna tutti i freezer / surgelati
            cursor.execute("""
                UPDATE haccp_frigoriferi
                SET temperatura_target = -18.0,
                    temperatura_min = -24.0,
                    temperatura_max = -18.0
                WHERE LOWER(nome) LIKE '%freezer%' 
                   OR LOWER(nome) LIKE '%surgelat%' 
                   OR LOWER(nome) LIKE '%congelat%' 
                   OR LOWER(nome) LIKE '%pozzetto%'
                   OR temperatura_max <= 0
                   OR temperatura_min < -5
            """)
            # Aggiorna tutti i frigoriferi positivi
            cursor.execute("""
                UPDATE haccp_frigoriferi
                SET temperatura_target = 4.0,
                    temperatura_min = 0.0,
                    temperatura_max = 4.0
                WHERE NOT (
                    LOWER(nome) LIKE '%freezer%' 
                    OR LOWER(nome) LIKE '%surgelat%' 
                    OR LOWER(nome) LIKE '%congelat%' 
                    OR LOWER(nome) LIKE '%pozzetto%'
                    OR temperatura_max <= 0
                    OR temperatura_min < -5
                )
            """)
            cursor.execute("INSERT OR REPLACE INTO schema_migrations (version) VALUES ('20261128_fridge_target_4_and_minus18')")
            conn.commit()
    except Exception as e:
        print(f"[Init DB] Nota allineamento schema_migrations: {e}")

    # Indici prestazionali per storico etichette, lotti, temperature e mobili (evita scansioni complete)
    try:
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_haccp_etichette_lotto_id ON haccp_etichette (lotto_id, numero_pezzo);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_haccp_etichette_sede_area ON haccp_etichette (sede_id, area, id DESC);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_haccp_lotti_sede_area ON haccp_lotti (sede_id, area, id DESC);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_haccp_lotti_expiring ON haccp_lotti (sede_id, avviso_scadenza, stato_scadenza, data_scadenza);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_haccp_lotti_idem ON haccp_lotti (idempotency_key);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_haccp_temp_frigo_dt ON haccp_temperature (frigorifero_id, data_controllo DESC, ora_controllo DESC, id DESC);")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_haccp_mob_clean_dt ON haccp_pulizia_mobili (mobile_id, data_pulizia DESC, ora_pulizia DESC, id DESC);")
        conn.commit()
    except Exception as e:
        print(f"[Init DB] Nota creazione indici HACCP: {e}")

    conn.commit()

    # Inizializzazioni e seed
    seed_sedi(cursor)
    seed_default_products(cursor)
    seed_default_teamsystem(cursor)
    seed_default_users(cursor)
    seed_default_haccp(cursor)

    conn.commit()
    conn.close()

def seed_sedi(cursor):
    cursor.execute("SELECT COUNT(*) as cnt FROM sedi")
    cnt = cursor.fetchone()["cnt"]
    if cnt == 0:
        cursor.execute("""
        INSERT INTO sedi (nome, codice, indirizzo, cap, comune, provincia, parole_chiave, colore_badge)
        VALUES 
        ('Krügel – Lavis', 'KRUGEL', 'Via Nazionale', '38015', 'Lavis', 'TN', 'krugel,krügel,lavis,via nazionale,ristorante krugel,pizzeria krugel,birreria krugel,38015', '#d97706'),
        ('Cafè L’Incontro – Pergine', 'INCONTRO', 'Via Tamarisi 2', '38057', 'Pergine Valsugana', 'TN', 'incontro,cafè incontro,cafe incontro,tamarisi,via tamarisi,pergine,pergine valsugana,38057', '#059669')
        """)

        cursor.execute("""
        INSERT INTO regole_assegnazione (sede_id, tipo_campo, operatore, valore_match, priorita, descrizione)
        VALUES 
        (1, 'INDIRIZZO_RESA', 'CONTIENE', 'Lavis', 1, 'Comune Lavis (Krügel)'),
        (1, 'INDIRIZZO_RESA', 'CONTIENE', 'Via Nazionale', 2, 'Via Nazionale Lavis (Krügel)'),
        (1, 'NOTE_DDT', 'CONTIENE', 'KRUGEL', 3, 'Riferimento Krügel nel DDT'),
        (2, 'INDIRIZZO_RESA', 'CONTIENE', 'Pergine', 1, 'Comune Pergine Valsugana (Cafè Incontro)'),
        (2, 'INDIRIZZO_RESA', 'CONTIENE', 'Tamarisi', 2, 'Via Tamarisi Pergine (Cafè Incontro)'),
        (2, 'NOTE_DDT', 'CONTIENE', 'INCONTRO', 3, 'Riferimento Incontro nel DDT')
        """)
    else:
        # Assicura che i nomi riflettano esattamente la dicitura richiesta
        cursor.execute("UPDATE sedi SET nome = 'Krügel – Lavis' WHERE id = 1 OR codice = 'KRUGEL'")
        cursor.execute("UPDATE sedi SET nome = 'Cafè L’Incontro – Pergine' WHERE id = 2 OR codice = 'INCONTRO'")

def seed_default_products(cursor):
    cursor.execute("SELECT COUNT(*) as cnt FROM prodotti")
    if cursor.fetchone()["cnt"] == 0:
        prodotti = [
            ("Heineken Birra Fusto", "Birre & Fusti", "LT", "Birra chiara lager Heineken"),
            ("Ichnusa Non Filtrata Fusto", "Birre & Fusti", "LT", "Birra Ichnusa bionda non filtrata"),
            ("Paulaner Salvator Fusto", "Birre & Fusti", "LT", "Birra doppio malto Paulaner Salvator"),
            ("Corona Extra Bottiglia", "Birre & Fusti", "BT", "Birra Corona 33cl"),
            ("Prosecco Valdobbiadene Superiore DOCG", "Vini & Bollicine", "BT", "Spumante prosecco millesimato"),
            ("Franciacorta Brut DOCG", "Vini & Bollicine", "BT", "Metodo classico Franciacorta"),
            ("Ripasso della Valpolicella DOC", "Vini & Bollicine", "BT", "Vino rosso veneto"),
            ("Gin Mare 70cl", "Spirits & Liquori", "BT", "Gin mediterraneo"),
            ("Aperol 1L", "Spirits & Liquori", "BT", "Aperitivo Aperol"),
            ("Campari Bitter 1L", "Spirits & Liquori", "BT", "Bitter Campari"),
            ("Rum Zacapa 23 70cl", "Spirits & Liquori", "BT", "Rum invecchiato Zacapa Centenario"),
            ("Caffè in Grani Gourmet 100% Arabica", "Caffè & Bar", "KG", "Miscela caffè espresso premium"),
            ("Latte Intero Fresco Alta Qualità", "Caffè & Bar", "LT", "Latte fresco bar"),
            ("Brioche / Croissant Surgelati", "Caffè & Bar", "PZ", "Croissant burro surgelati"),
            ("Hamburger Black Angus 200g", "Food & Cucina", "PZ", "Polpetta hamburger gourmet"),
            ("Patate Fritte Da Frittura", "Food & Cucina", "KG", "Patate prefritte surgelate"),
            ("Pane Hamburger Brioche Bun", "Food & Cucina", "PZ", "Panini per hamburger")
        ]
        for nome, cat, um, desc in prodotti:
            cursor.execute("INSERT INTO prodotti (nome_canonico, categoria, unita_base, descrizione) VALUES (?, ?, ?, ?)",
                           (nome, cat, um, desc))

def seed_default_teamsystem(cursor):
    cursor.execute("SELECT COUNT(*) as cnt FROM teamsystem_config WHERE id = 1")
    if cursor.fetchone()["cnt"] == 0:
        env = os.environ.get("TEAMSYSTEM_ENVIRONMENT", "sandbox")
        cid = os.environ.get("TEAMSYSTEM_CLIENT_ID", "")
        csec = os.environ.get("TEAMSYSTEM_CLIENT_SECRET", "")
        comp_id = os.environ.get("TEAMSYSTEM_COMPANY_ID", "")
        is_en = 1 if (cid and csec) else 0
        cursor.execute("""
        INSERT INTO teamsystem_config (id, is_enabled, environment, client_id, client_secret, company_id, last_sync_status, last_sync_message)
        VALUES (1, ?, ?, ?, ?, ?, 'READY', 'Configurazione API TeamSystem Digital')
        """, (is_en, env, cid, csec, comp_id))

def seed_default_users(cursor):
    # Utente Amministratore (admin / admin o da env ADMIN_DEFAULT_PASSWORD)
    cursor.execute("SELECT id FROM utenti WHERE username = 'admin'")
    admin_row = cursor.fetchone()
    if not admin_row:
        admin_pwd = os.environ.get("ADMIN_DEFAULT_PASSWORD", "admin")
        pw_hash, salt = hash_password(admin_pwd)
        cursor.execute("""
        INSERT INTO utenti (username, password_hash, salt, password_plain, nome_completo, is_admin, is_active)
        VALUES ('admin', ?, ?, ?, 'Amministratore di Sistema', 1, 1)
        """, (pw_hash, salt, admin_pwd))
        admin_id = cursor.lastrowid
    else:
        admin_id = admin_row["id"]

    # Assegna tutti i permessi ad admin per entrambe le sedi
    for sede_id in [1, 2]:
        for perm_code, _, _ in ALL_PERMISSIONS:
            cursor.execute("""
            INSERT OR IGNORE INTO permessi_utente (utente_id, sede_id, permesso)
            VALUES (?, ?, ?)
            """, (admin_id, sede_id, perm_code))

    # Utente Cucina Lavis (cucina.lavis / cucina o da env CUCINA_DEFAULT_PASSWORD)
    # Abilitato ESCLUSIVAMENTE all'HACCP di Krügel - Lavis (Sede 1)
    cursor.execute("SELECT id FROM utenti WHERE username = 'cucina.lavis'")
    cucina_row = cursor.fetchone()
    if not cucina_row:
        cucina_pwd = os.environ.get("CUCINA_DEFAULT_PASSWORD", "cucina")
        pw_hash, salt = hash_password(cucina_pwd)
        cursor.execute("""
        INSERT INTO utenti (username, password_hash, salt, password_plain, nome_completo, is_admin, is_active)
        VALUES ('cucina.lavis', ?, ?, ?, 'Cucina Krügel – Lavis', 0, 1)
        """, (pw_hash, salt, cucina_pwd))
        cucina_id = cursor.lastrowid
    else:
        cucina_id = cucina_row["id"]

    # Permessi HACCP SOLO per Sede 1 (Krügel - Lavis)
    haccp_perms = [
        "haccp.labels.view", "haccp.labels.create", "haccp.labels.print",
        "haccp.temp.view", "haccp.temp.record", "haccp.temp.manage",
        "haccp.oil.view", "haccp.oil.record", "haccp.oil.manage",
        "haccp.hood.view", "haccp.hood.record",
        "haccp.cleaning.walls.view", "haccp.cleaning.walls.record",
        "haccp.cleaning.windows.view", "haccp.cleaning.windows.record",
        "haccp.cleaning.warehouse.view", "haccp.cleaning.warehouse.record",
        "haccp.cleaning.pantry.view", "haccp.cleaning.pantry.record",
        "haccp.pests.view", "haccp.pests.record",
        "haccp.furniture.view", "haccp.furniture.record", "haccp.furniture.manage"
    ]
    for p in haccp_perms:
        cursor.execute("""
        INSERT OR IGNORE INTO permessi_utente (utente_id, sede_id, permesso)
        VALUES (?, 1, ?)
        """, (cucina_id, p))

def seed_default_haccp(cursor):
    # Inizializza contatori lotti per Sede 1 e Sede 2 se assenti
    cursor.execute("INSERT OR IGNORE INTO haccp_lotti_contatore (sede_id, ultimo_progressivo, prefisso) VALUES (1, 0, 'LAV')")
    cursor.execute("INSERT OR IGNORE INTO haccp_lotti_contatore (sede_id, ultimo_progressivo, prefisso) VALUES (2, 0, 'PER')")

    # Inizializza Frigoriferi CUCINA di default per entrambe le sedi se assenti
    for sede_id in [1, 2]:
        cursor.execute("SELECT COUNT(*) as cnt FROM haccp_frigoriferi WHERE sede_id = ? AND COALESCE(area, 'cucina') = 'cucina'", (sede_id,))
        if cursor.fetchone()["cnt"] == 0:
            frigos = [
                ("Frigo 1 - Carni e Cucina", 4.0, 0.0, 4.0, 1),
                ("Frigo 2 - Latticini e Formaggi", 4.0, 0.0, 4.0, 2),
                ("Frigo 3 - Verdure e Gastronomia", 4.0, 0.0, 4.0, 3),
                ("Frigo 4 - Bar e Bevande", 4.0, 0.0, 4.0, 4),
                ("Cella Surgelati / Freezer", -18.0, -24.0, -18.0, 5)
            ]
            for nome, ttarget, tmin, tmax, ordn in frigos:
                cursor.execute("""
                INSERT INTO haccp_frigoriferi (sede_id, nome, area, temperatura_target, temperatura_min, temperatura_max, ordine)
                VALUES (?, ?, 'cucina', ?, ?, ?, ?)
                """, (sede_id, nome, ttarget, tmin, tmax, ordn))

    # Inizializza Frigoriferi BAR di default per entrambe le sedi se assenti
    frigos_bar_default = [
        ("Frigo Succhi", 4.0, 0.0, 4.0, 1),
        ("Frigo Acqua", 4.0, 0.0, 4.0, 2),
        ("Frigo Bibite e Vini", 4.0, 0.0, 4.0, 3),
        ("Frigo Vetrina Panini", 4.0, 0.0, 4.0, 4),
        ("Freezer Gelati", -18.0, -24.0, -18.0, 5),
        ("Frigorifero Dolci", 4.0, 0.0, 4.0, 6),
    ]
    for sede_id in [1, 2]:
        cursor.execute("SELECT COUNT(*) as cnt FROM haccp_frigoriferi WHERE sede_id = ? AND area = 'bar'", (sede_id,))
        if cursor.fetchone()["cnt"] == 0:
            now_d = datetime.now().strftime("%Y-%m-%d")
            now_t = datetime.now().strftime("%H:%M")
            for nome, ttarget, tmin, tmax, ordn in frigos_bar_default:
                cursor.execute("""
                INSERT INTO haccp_frigoriferi (sede_id, nome, area, temperatura_target, temperatura_min, temperatura_max, ordine)
                VALUES (?, ?, 'bar', ?, ?, ?, ?)
                """, (sede_id, nome, ttarget, tmin, tmax, ordn))
                f_id = cursor.lastrowid
                cursor.execute("""
                INSERT INTO haccp_temperature (
                    sede_id, frigorifero_id, data_controllo, ora_controllo,
                    temperatura, operatore, esito, azione_correttiva
                ) VALUES (?, ?, ?, ?, ?, 'Amministratore di Sistema', 'CONFORME', NULL)
                """, (sede_id, f_id, now_d, now_t, ttarget))

    # Inizializza Friggitrice 1 e Friggitrice 2 per ciascun locale se assenti
    for sede_id in [1, 2]:
        cursor.execute("SELECT COUNT(*) as cnt FROM haccp_friggitrici WHERE sede_id = ?", (sede_id,))
        if cursor.fetchone()["cnt"] == 0:
            cursor.execute("INSERT INTO haccp_friggitrici (sede_id, nome) VALUES (?, 'Friggitrice 1')", (sede_id,))
            cursor.execute("INSERT INTO haccp_friggitrici (sede_id, nome) VALUES (?, 'Friggitrice 2')", (sede_id,))

    # Assicura la presenza di Friggitrice 3 per Krügel (sede_id = 1)
    cursor.execute("SELECT id FROM haccp_friggitrici WHERE sede_id = 1 AND (nome = 'Friggitrice 3' OR nome LIKE 'Friggitrice 3%')")
    f3_row = cursor.fetchone()
    if not f3_row:
        cursor.execute("INSERT INTO haccp_friggitrici (sede_id, nome, is_active) VALUES (1, 'Friggitrice 3', 1)")
        f3_id = cursor.lastrowid
        now_d = datetime.now().strftime("%Y-%m-%d")
        now_t = datetime.now().strftime("%H:%M")
        cursor.execute("""
            INSERT INTO haccp_cambio_olio (sede_id, friggitrice_id, data_cambio, ora_cambio, operatore, note)
            VALUES (1, ?, ?, ?, 'Amministratore di Sistema', 'Attivazione iniziale Friggitrice 3')
        """, (f3_id, now_d, now_t))

    # Prodotti etichette HACCP: non pre-popolare prodotti demo (ogni locale inserisce i propri)

    # Inizializza Mobili & Piani di Lavoro di default per ciascun locale se assenti
    mobili_sede1 = [
        ("M1", "Banco Bar & Spina Birre", 1),
        ("M2", "Mobile Acciaio Cucina 1 (Zona Fuochi)", 2),
        ("M3", "Mobile Acciaio Cucina 2 (Zona Impiattamento)", 3),
        ("M4", "Tavolo Lavoro Pizzeria & Banco Pizze", 4),
        ("M5", "Mobile Lavaggio & Zona Stoviglie", 5),
    ]
    mobili_sede2 = [
        ("M1", "Banco Bar & Macchina Caffè", 1),
        ("M2", "Mobile Retrobanco & Esposizione", 2),
        ("M3", "Tavolo Acciaio Cucina & Preparazioni", 3),
        ("M4", "Mobile Dispensa & Scorte", 4),
    ]
    for sede_id, mob_list in [(1, mobili_sede1), (2, mobili_sede2)]:
        cursor.execute("SELECT COUNT(*) as cnt FROM haccp_mobili WHERE sede_id = ? AND COALESCE(area, 'cucina') = 'cucina'", (sede_id,))
        if cursor.fetchone()["cnt"] == 0:
            now_d = datetime.now().strftime("%Y-%m-%d")
            now_t = datetime.now().strftime("%H:%M")
            for cod, nome, ordn in mob_list:
                cursor.execute("""
                    INSERT INTO haccp_mobili (sede_id, codice, nome, area, ordine)
                    VALUES (?, ?, ?, 'cucina', ?)
                """, (sede_id, cod, nome, ordn))
                m_id = cursor.lastrowid
                cursor.execute("""
                    INSERT INTO haccp_pulizia_mobili (sede_id, mobile_id, data_pulizia, ora_pulizia, operatore, note)
                    VALUES (?, ?, ?, ?, 'Amministratore di Sistema', 'Attivazione iniziale e sanificazione mobile')
                """, (sede_id, m_id, now_d, now_t))

    # Inizializza Mobili BAR di default per ciascun locale se assenti
    mobili_bar_default = [
        ("MB1", "Banco Bar Principale & Spina", 1),
        ("MB2", "Retrobanco & Zona Caffetteria", 2),
        ("MB3", "Mobile Sottobanco & Lavatazze", 3),
    ]
    for sede_id in [1, 2]:
        cursor.execute("SELECT COUNT(*) as cnt FROM haccp_mobili WHERE sede_id = ? AND area = 'bar'", (sede_id,))
        if cursor.fetchone()["cnt"] == 0:
            now_d = datetime.now().strftime("%Y-%m-%d")
            now_t = datetime.now().strftime("%H:%M")
            for cod, nome, ordn in mobili_bar_default:
                cursor.execute("""
                    INSERT INTO haccp_mobili (sede_id, codice, nome, area, ordine)
                    VALUES (?, ?, ?, 'bar', ?)
                """, (sede_id, cod, nome, ordn))
                m_id = cursor.lastrowid
                cursor.execute("""
                    INSERT INTO haccp_pulizia_mobili (sede_id, mobile_id, data_pulizia, ora_pulizia, operatore, note)
                    VALUES (?, ?, ?, ?, 'Amministratore di Sistema', 'Attivazione iniziale e sanificazione mobile bar')
                """, (sede_id, m_id, now_d, now_t))

    # Inizializza pulizia dispensa di default per ciascun locale se assente
    for sede_id in [1, 2]:
        cursor.execute("SELECT COUNT(*) as cnt FROM haccp_pulizie WHERE sede_id = ? AND tipo_pulizia = 'dispensa'", (sede_id,))
        if cursor.fetchone()["cnt"] == 0:
            now_dt = datetime.now()
            now_d = now_dt.strftime("%Y-%m-%d")
            now_t = now_dt.strftime("%H:%M")
            next_d = (now_dt + timedelta(days=7)).strftime("%Y-%m-%d")
            cursor.execute("""
                INSERT INTO haccp_pulizie (sede_id, tipo_pulizia, data_esecuzione, ora_esecuzione, operatore, note, prossima_scadenza)
                VALUES (?, 'dispensa', ?, ?, 'Amministratore di Sistema', 'Attivazione iniziale e pulizia dispensa', ?)
            """, (sede_id, now_d, now_t, next_d))

    # Inizializza Anagrafica Attività Pulizie BAR di default per ciascun locale se assenti
    default_bar_cleaning_tasks = [
        ("bar_macchina_orzo", "Macchina Orzo", "☕", "Pulizia e igienizzazione settimanale macchina orzo, contenitori e ugelli", 7, 1),
        ("bar_mensole_bicchieri_amari", "Mensole Bicchieri e Amari", "🥃", "Detersione e sanificazione settimanale mensole bicchieri, calici e bottigliera amari", 7, 2),
        ("bar_frigo_succhi", "Frigorifero Succhi di Frutta", "🧃", "Pulizia interna ripiani, guarnizioni e vetri del frigorifero succhi di frutta", 7, 3),
        ("bar_vetrina_brioches", "Vetrina Brioches", "🥐", "Detersione e sanificazione settimanale vetrina brioches, vassoi e vetri", 7, 4),
        ("bar_frigo_gelati", "Frigorifero Gelati", "🍨", "Pulizia e igienizzazione settimanale frigorifero / pozzetto gelati e guarnizioni", 7, 5),
        ("bar_sala_verde", "Spolverare Sala Verde", "🌿", "Spolveratura settimanale arredi, superfici, mensole e davanzali Sala Verde", 7, 6),
        ("bar_tavoli_sgabelli_bancone", "Gambe Tavoli, Sgabelli e Bancone Esterno", "🪑", "Pulizia settimanale basamenti tavoli, sgabelli e rivestimento esterno del bancone", 7, 7),
    ]
    for sede_id in [1, 2]:
        cursor.execute("SELECT COUNT(*) as cnt FROM haccp_bar_pulizie_attivita WHERE sede_id = ?", (sede_id,))
        if cursor.fetchone()["cnt"] == 0:
            now_dt = datetime.now()
            now_d = now_dt.strftime("%Y-%m-%d")
            now_t = now_dt.strftime("%H:%M")
            for task_key, nome, icon, desc, cad_gg, ordn in default_bar_cleaning_tasks:
                cursor.execute("""
                    INSERT OR IGNORE INTO haccp_bar_pulizie_attivita (
                        sede_id, task_key, nome, icon, descrizione, cadenza_giorni, ordine, is_active
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
                """, (sede_id, task_key, nome, icon, desc, cad_gg, ordn))
                cursor.execute("SELECT COUNT(*) as cnt FROM haccp_pulizie WHERE sede_id = ? AND tipo_pulizia = ?", (sede_id, task_key))
                if cursor.fetchone()["cnt"] == 0:
                    next_d = (now_dt + timedelta(days=cad_gg)).strftime("%Y-%m-%d")
                    cursor.execute("""
                        INSERT INTO haccp_pulizie (sede_id, tipo_pulizia, data_esecuzione, ora_esecuzione, operatore, note, prossima_scadenza)
                        VALUES (?, ?, ?, ?, 'Amministratore di Sistema', NULL, ?)
                    """, (sede_id, task_key, now_d, now_t, next_d))
