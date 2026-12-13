// ============================================================================
// CLABEL CT221D - MOTORE STAMPA TERMICA BLUETOOTH (50x40 mm @ 203 DPI)
// Supporta Android Chrome / Edge Web Bluetooth (TSPL + ESC/POS) e fallback Browser/USB
// ============================================================================

const CLABEL_STORAGE_KEY = 'clabel_ct221d_config_v2';

const CLABEL_DEFAULT_CONFIG = {
  model: 'Clabel CT221D',
  widthMm: 50,
  heightMm: 40,
  gapMm: 2,
  dpi: 203,           // 8 dots/mm (testina CT221D: larghezza utile max 48mm = 384 dot)
  maxHeadWidthMm: 48,
  protocol: 'TSPL',   // 'TSPL' (consigliato CT221D) | 'ESCPOS' | 'BROWSER'
  density: 10,        // 1..15 (10 = nero nitido su etichette termiche)
  direction: 1,       // 0 o 1 (capovolge 180° se il rotolo esce al contrario)
  offsetX: -2,        // mm spostamento orizzontale (negativo = sinistra, positivo = destra; tarato CT221D 50x40)
  offsetY: 0,         // mm spostamento verticale (negativo = su, positivo = giù)
  invertBitmap: false,// solo se il firmware inverte bianco/nero
  tabletCompatMode: false, // Modalità compatibilità BLE (Huawei MediaPad / Android meno recenti)
  bleChunkSize: 0     // 0 = Auto (180 veloce / 100-60 compat. tablet), oppure 20/60/100/180 manuale
};

function _isLegacyHuaweiOrAndroidTablet() {
  try {
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    if (/BAH2|MediaPad/i.test(ua)) return true;
    if (/HUAWEI/i.test(ua) && /Android/i.test(ua)) return true;
    const m = ua.match(/Android\s+(\d+)/i);
    if (m && parseInt(m[1], 10) <= 9) return true;
  } catch (e) {}
  return false;
}

// Tutti i principali UUID BLE usati da stampanti termiche Clabel / TSPL / UART
const CLABEL_OPTIONAL_SERVICES = [
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '000018f0-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f',
  '0000fff0-0000-1000-8000-00805f9b34fb',
  '0000fee7-0000-1000-8000-00805f9b34fb'
];

const CLABEL_SERVICE_PRIORITY = [
  '0000ff00',
  '49535343',
  '0000ae30',
  '0000ffe0',
  '000018f0',
  'e7810a71',
  'bef8d6c9',
  '0000fff0',
  '0000fee7'
];

const CLABEL_CHUNK_LADDER = [180, 120, 80, 40, 20];
const CLABEL_COMPAT_CHUNK_LADDER = [100, 60, 40, 20];

const clabelState = {
  device: null,
  server: null,
  characteristic: null,
  serviceUuid: null,
  charUuid: null,
  isPrinting: false,
  chunkSize: 180,
  lastWriteAt: 0,
  lastPrintDurationMs: null,
  lastWriteMode: '',
  idleReleaseTimer: null,
  listenerAttached: false
};

const CLABEL_IDLE_RELEASE_MS = 90000; // Rilascia pulitamente GATT dopo 90s di inattività (evita blocchi CT221D e leak Android 8)

function _cancelClabelIdleRelease() {
  if (clabelState.idleReleaseTimer) {
    clearTimeout(clabelState.idleReleaseTimer);
    clabelState.idleReleaseTimer = null;
  }
}

function _scheduleClabelIdleRelease() {
  _cancelClabelIdleRelease();
  if (!isClabelConnected()) return;
  clabelState.idleReleaseTimer = setTimeout(() => {
    if (!clabelState.isPrinting && clabelPrintQueue.length === 0) {
      releaseClabelConnectionSoft();
    }
  }, CLABEL_IDLE_RELEASE_MS);
}

/**
 * Chiude pulitamente la connessione GATT senza dimenticare il dispositivo (clabelState.device):
 * - Libera subito la CT221D (che accetta 1 sola connessione BLE alla volta)
 * - Evita accumuli/leak di connessioni GATT su Android 8 / Huawei EMUI
 * - Alla stampa successiva si riconnette in automatico senza chiedere di nuovo il selettore.
 */
function releaseClabelConnectionSoft() {
  _cancelClabelIdleRelease();
  try {
    if (clabelState.device && clabelState.device.gatt && clabelState.device.gatt.connected) {
      clabelState.device.gatt.disconnect();
    }
  } catch (e) {}
  clabelState.server = null;
  clabelState.characteristic = null;
  updateClabelStatusBadges();
}

const clabelPrintQueue = [];

function _withTimeout(promise, ms, errMsg = 'Timeout comunicazione Bluetooth') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(errMsg)), ms);
    Promise.resolve(promise).then(
      val => { clearTimeout(timer); resolve(val); },
      err => { clearTimeout(timer); reject(err); }
    );
  });
}

function getClabelConfig() {
  const autoCompat = _isLegacyHuaweiOrAndroidTablet();
  try {
    const raw = localStorage.getItem(CLABEL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const merged = { ...CLABEL_DEFAULT_CONFIG, ...parsed };
      if (parsed.tabletCompatMode === undefined) {
        merged.tabletCompatMode = autoCompat;
      }
      return merged;
    }
  } catch (e) {
    console.warn('Config Clabel non valida, uso default:', e);
  }
  return { ...CLABEL_DEFAULT_CONFIG, tabletCompatMode: autoCompat };
}

function saveClabelConfig(partial) {
  const prev = getClabelConfig();
  const merged = { ...prev, ...partial };
  merged.widthMm = Math.max(20, Math.min(100, parseInt(merged.widthMm, 10) || 50));
  merged.heightMm = Math.max(15, Math.min(120, parseInt(merged.heightMm, 10) || 40));
  merged.gapMm = Math.max(0, Math.min(10, parseInt(merged.gapMm, 10) ?? 2));
  merged.density = Math.max(1, Math.min(15, parseInt(merged.density, 10) || 10));
  merged.direction = parseInt(merged.direction, 10) === 0 ? 0 : 1;
  merged.offsetX = Math.max(-12, Math.min(12, parseInt(merged.offsetX, 10) || 0));
  merged.offsetY = Math.max(-12, Math.min(12, parseInt(merged.offsetY, 10) || 0));
  merged.invertBitmap = Boolean(merged.invertBitmap);
  merged.tabletCompatMode = Boolean(merged.tabletCompatMode);
  const rawChunk = parseInt(merged.bleChunkSize, 10) || 0;
  merged.bleChunkSize = [0, 20, 60, 100, 180].includes(rawChunk) ? rawChunk : 0;

  localStorage.setItem(CLABEL_STORAGE_KEY, JSON.stringify(merged));

  // Aggiorna subito il chunk iniziale se l'utente ha cambiato compatibilità/dimensione pacchetto
  if (merged.bleChunkSize > 0) {
    clabelState.chunkSize = merged.bleChunkSize;
  } else if (prev.tabletCompatMode !== merged.tabletCompatMode) {
    clabelState.chunkSize = merged.tabletCompatMode ? CLABEL_COMPAT_CHUNK_LADDER[0] : CLABEL_CHUNK_LADDER[0];
  }
  if (prev.tabletCompatMode !== merged.tabletCompatMode && clabelState.characteristic) {
    // Forza la riselezione della caratteristica GATT ottimale (ACK vs veloce) alla prossima stampa
    clabelState.characteristic = null;
  }

  // Sincronizza gli input del form Etichette Alimenti
  const wEl = document.getElementById('label-width-mm');
  const hEl = document.getElementById('label-height-mm');
  if (wEl) wEl.value = String(merged.widthMm);
  if (hEl) hEl.value = String(merged.heightMm);
  if (typeof updateLabelPreviewDimensions === 'function') {
    updateLabelPreviewDimensions();
  }
  updateClabelStatusBadges();
  return merged;
}

function isWebBluetoothSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.bluetooth);
}

function isClabelConnected() {
  return Boolean(
    clabelState.device &&
    clabelState.device.gatt &&
    clabelState.device.gatt.connected &&
    clabelState.characteristic
  );
}

function _sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function _scoreBleService(uuid) {
  const low = String(uuid || '').toLowerCase();
  const idx = CLABEL_SERVICE_PRIORITY.findIndex(prefix => low.startsWith(prefix));
  return idx === -1 ? 999 : idx;
}

async function _resolveWritableCharacteristic(server, preferWithResponse = false) {
  const services = await server.getPrimaryServices();
  if (!services || services.length === 0) {
    throw new Error('Nessun servizio Bluetooth GATT trovato sulla stampante.');
  }

  // Ordina i servizi dando priorità ai canali dati stampanti termiche
  const sortedServices = [...services].sort((a, b) => _scoreBleService(a.uuid) - _scoreBleService(b.uuid));
  const candidates = [];

  for (const svc of sortedServices) {
    // Salta servizi standard di sistema (Generic Access, Generic Attribute, Device Info)
    const u = String(svc.uuid || '').toLowerCase();
    if (u.startsWith('00001800') || u.startsWith('00001801') || u.startsWith('0000180a') || u.startsWith('0000180f')) {
      continue;
    }
    try {
      const chars = await svc.getCharacteristics();
      for (const ch of chars) {
        if (ch.properties && (ch.properties.writeWithoutResponse || ch.properties.write)) {
          const modePenalty = preferWithResponse
            ? (ch.properties.write ? 0 : 1)
            : (ch.properties.writeWithoutResponse ? 0 : 1);
          candidates.push({
            serviceUuid: svc.uuid,
            charUuid: ch.uuid,
            characteristic: ch,
            score: _scoreBleService(svc.uuid) * 10 + modePenalty
          });
        }
      }
    } catch (e) {
      // Alcuni servizi protetti non espongono caratteristiche: continua
    }
  }

  if (candidates.length === 0) {
    throw new Error('Nessuna caratteristica Bluetooth scrivibile trovata. Assicurati di aver selezionato la stampante Clabel CT221D.');
  }

  candidates.sort((a, b) => a.score - b.score);
  return candidates[0];
}

function _attachClabelDisconnectListener(device) {
  if (!device || device._clabelDisconnectBound) return;
  device._clabelDisconnectBound = true;
  device.addEventListener('gattserverdisconnected', () => {
    clabelState.server = null;
    clabelState.characteristic = null;
    updateClabelStatusBadges();
  });
}

async function _connectKnownDevice(device, silent = false) {
  if (!device || !device.gatt) {
    throw new Error('Dispositivo Bluetooth non valido.');
  }
  _attachClabelDisconnectListener(device);
  clabelState.device = device;

  if (!silent && typeof showToast === 'function') {
    showToast(`Connessione a ${device.name || 'Clabel CT221D'}...`, 'info');
  }

  const cfg = getClabelConfig();
  const server = await _withTimeout(device.gatt.connect(), 8000, 'Timeout connessione GATT alla Clabel CT221D.');
  const resolved = await _withTimeout(
    _resolveWritableCharacteristic(server, Boolean(cfg.tabletCompatMode)),
    8000,
    'Timeout ricerca canale stampa Bluetooth.'
  );

  clabelState.server = server;
  clabelState.characteristic = resolved.characteristic;
  clabelState.serviceUuid = resolved.serviceUuid;
  clabelState.charUuid = resolved.charUuid;
  if (cfg.bleChunkSize > 0) {
    clabelState.chunkSize = cfg.bleChunkSize;
  } else {
    clabelState.chunkSize = cfg.tabletCompatMode ? CLABEL_COMPAT_CHUNK_LADDER[0] : CLABEL_CHUNK_LADDER[0];
  }
  clabelState.lastWriteAt = Date.now();

  updateClabelStatusBadges();
  _scheduleClabelIdleRelease();
  if (!silent && typeof showToast === 'function') {
    showToast(`Stampante ${device.name || 'Clabel CT221D'} connessa via Bluetooth!`, 'success');
  }
  return true;
}

async function _tryReconnectPreviouslyPermittedDevice() {
  if (!isWebBluetoothSupported() || typeof navigator.bluetooth.getDevices !== 'function') {
    return false;
  }
  try {
    const devices = await navigator.bluetooth.getDevices();
    if (!devices || devices.length === 0) return false;
    // Prioritizza dispositivi Clabel / CT221D / stampanti termiche già autorizzati
    const sorted = [...devices].sort((a, b) => {
      const na = String(a.name || '').toLowerCase();
      const nb = String(b.name || '').toLowerCase();
      const sa = (na.includes('ct221') || na.includes('clabel')) ? 0 : 1;
      const sb = (nb.includes('ct221') || nb.includes('clabel')) ? 0 : 1;
      return sa - sb;
    });
    for (const dev of sorted) {
      try {
        await _withTimeout(_connectKnownDevice(dev, true), 3500, 'Timeout riconnessione rapida');
        return true;
      } catch (e) {
        // Prova il prossimo dispositivo autorizzato
      }
    }
  } catch (e) {
    // getDevices() non disponibile o permesso non presente
  }
  return false;
}

async function connectClabelBluetooth(silentIfKnown = false) {
  if (!isWebBluetoothSupported()) {
    if (typeof showToast === 'function') {
      showToast('Web Bluetooth non supportato su questo browser. Usa Chrome su Android oppure la modalità Stampa Browser/USB.', 'error');
    }
    return false;
  }

  try {
    let device = clabelState.device;
    if (!device) {
      device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: CLABEL_OPTIONAL_SERVICES
      });
      _attachClabelDisconnectListener(device);
      clabelState.device = device;
    }

    return await _connectKnownDevice(device, silentIfKnown && Boolean(clabelState.device));
  } catch (err) {
    if (err && err.name === 'NotFoundError') {
      // L'utente ha annullato il selettore Bluetooth
      return false;
    }
    console.error('Errore connessione Bluetooth Clabel:', err);
    if (typeof showToast === 'function') {
      showToast(err.message || 'Errore connessione Bluetooth alla Clabel CT221D.', 'error');
    }
    return false;
  }
}

/**
 * Da chiamare IMMEDIATAMENTE dentro il click dell'utente (PRIMA di qualsiasi await fetch())
 * così Chrome mantiene attivo il "user gesture" per il selettore Web Bluetooth ed evita
 * errori silenziosi SecurityError quando si salva e stampa una nuova etichetta.
 */
async function ensureClabelReadyForPrint(customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  if (cfg.protocol === 'BROWSER' || !isWebBluetoothSupported()) {
    return true;
  }
  if (isClabelConnected()) {
    return true;
  }
  if (clabelState.device) {
    try {
      return await _connectKnownDevice(clabelState.device, true);
    } catch (e) {
      console.warn('Riconnessione automatica Clabel fallita, ritento selezione:', e);
      clabelState.device = null;
      clabelState.server = null;
      clabelState.characteristic = null;
    }
  }
  // Prova riconnessione silenziosa a stampante già autorizzata in precedenza
  const autoOk = await _tryReconnectPreviouslyPermittedDevice();
  if (autoOk) return true;

  // Chiede il selettore Bluetooth SUBITO mentre il click dell'utente è ancora valido
  return await connectClabelBluetooth(false);
}

function disconnectClabelBluetooth() {
  _cancelClabelIdleRelease();
  try {
    if (clabelState.device && clabelState.device.gatt && clabelState.device.gatt.connected) {
      clabelState.device.gatt.disconnect();
    }
  } catch (e) {
    // Ignora errori in chiusura
  }
  clabelState.device = null;
  clabelState.server = null;
  clabelState.characteristic = null;
  clabelState.serviceUuid = null;
  clabelState.charUuid = null;
  updateClabelStatusBadges();
  if (typeof showToast === 'function') {
    showToast('Stampante Bluetooth disconnessa.', 'info');
  }
}

function _isBleChunkSizeError(err) {
  const name = String((err && err.name) || '');
  const msg = String((err && err.message) || '').toLowerCase();
  if (name === 'TypeError' || name === 'NotSupportedError' || name === 'InvalidModificationError') {
    return true;
  }
  return msg.includes('too long') || msg.includes('length') || msg.includes('exceed') || msg.includes('mtu') || msg.includes('size');
}

function _isBleBusyError(err) {
  const msg = String((err && err.message) || '').toLowerCase();
  return msg.includes('in progress') || msg.includes('busy') || msg.includes('pending');
}

function _nextSmallerChunkSize(cur, isCompat = false) {
  const ladder = isCompat ? CLABEL_COMPAT_CHUNK_LADDER : CLABEL_CHUNK_LADDER;
  for (let i = 0; i < ladder.length; i++) {
    if (ladder[i] < cur) return ladder[i];
  }
  return 20;
}

async function _writeCharacteristicSlice(ch, slice, preferWithResponse) {
  const canWithResp = Boolean(ch.properties && ch.properties.write);
  const canWithoutResp = Boolean(ch.properties && ch.properties.writeWithoutResponse && typeof ch.writeValueWithoutResponse === 'function');

  if (preferWithResponse && canWithResp) {
    clabelState.lastWriteMode = 'ACK';
    if (typeof ch.writeValueWithResponse === 'function') {
      await _withTimeout(ch.writeValueWithResponse(slice), 5000, 'Timeout conferma pacchetto Bluetooth (ACK).');
    } else {
      await _withTimeout(ch.writeValue(slice), 5000, 'Timeout conferma pacchetto Bluetooth (ACK).');
    }
    return 'ACK';
  }

  if (canWithoutResp) {
    clabelState.lastWriteMode = 'NO_RESP';
    await _withTimeout(ch.writeValueWithoutResponse(slice), 5000, 'Timeout invio dati Bluetooth (connessione bloccata).');
    return 'NO_RESP';
  }

  clabelState.lastWriteMode = 'ACK';
  if (typeof ch.writeValueWithResponse === 'function') {
    await _withTimeout(ch.writeValueWithResponse(slice), 5000, 'Timeout invio dati Bluetooth (connessione bloccata).');
  } else {
    await _withTimeout(ch.writeValue(slice), 5000, 'Timeout invio dati Bluetooth (connessione bloccata).');
  }
  return 'ACK';
}

async function _writeBlePayload(bytes, customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  const isCompat = Boolean(cfg.tabletCompatMode);

  if (!isClabelConnected()) {
    if (clabelState.device) {
      await _connectKnownDevice(clabelState.device, true);
    } else {
      throw new Error('Stampante Bluetooth non connessa.');
    }
  }

  const ch = clabelState.characteristic;
  const hasWriteWithResp = Boolean(ch.properties && ch.properties.write);
  const preferWithResp = isCompat && hasWriteWithResp;
  const defaultStartChunk = cfg.bleChunkSize > 0
    ? cfg.bleChunkSize
    : (isCompat ? (hasWriteWithResp ? 100 : 60) : CLABEL_CHUNK_LADDER[0]);
  let chunkSize = cfg.bleChunkSize > 0
    ? cfg.bleChunkSize
    : Math.min(clabelState.chunkSize || defaultStartChunk, defaultStartChunk);
  let offset = 0;
  let bytesSincePause = 0;
  let busyRetries = 0;

  while (offset < bytes.length) {
    const end = Math.min(offset + chunkSize, bytes.length);
    const slice = bytes.subarray(offset, end);

    try {
      const modeUsed = await _writeCharacteristicSlice(ch, slice, preferWithResp);
      const sentLen = end - offset;
      offset = end;
      busyRetries = 0;
      clabelState.lastWriteAt = Date.now();

      if (modeUsed === 'NO_RESP') {
        bytesSincePause += sentLen;
        // In modalità compatibilità senza ACK: controllo di flusso più prudente per chip BLE tablet (Huawei EMUI 8)
        if (isCompat) {
          if (bytesSincePause >= 240) {
            bytesSincePause = 0;
            await _sleepMs(18);
          }
        } else if (bytesSincePause >= 1024) {
          bytesSincePause = 0;
          await _sleepMs(10);
        }
      } else if (isCompat) {
        // In modalità ACK l'hardware controlla già il flusso: micro-respiro ogni 1KB per tenere fluida la UI su Android 8
        bytesSincePause += sentLen;
        if (bytesSincePause >= 1024) {
          bytesSincePause = 0;
          await _sleepMs(4);
        }
      }
    } catch (err) {
      // 1. Errore transitorio "GATT operation already in progress": attendi brevemente senza ridurre chunkSize
      if (_isBleBusyError(err) && busyRetries < 10) {
        busyRetries += 1;
        await _sleepMs(isCompat ? 40 : 25);
        continue;
      }

      // 2. Errore reale di dimensione pacchetto / MTU: scala gradualmente
      if (_isBleChunkSizeError(err) && chunkSize > 20) {
        chunkSize = _nextSmallerChunkSize(chunkSize, isCompat);
        clabelState.chunkSize = chunkSize;
        await _sleepMs(25);
        continue;
      }

      // 3. Connessione GATT caduta / stampante in standby / timeout: delega riconnessione automatica al chiamante
      const reErr = new Error(err && err.message ? err.message : 'Connessione Bluetooth interrotta');
      reErr.clabelReconnectNeeded = true;
      throw reErr;
    }
  }
}

// ============================================================================
// RENDERING MONOCROMATICO 203 DPI (8 DOT/MM) SU CANVAS PER ETICHETTE 50x40 MM
// ============================================================================
function _wrapCanvasText(ctx, text, maxWidth, maxLines) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) {
        lines.push(current);
        current = word;
      } else {
        // Parola singola più lunga della riga: tronca pulito
        let cut = word;
        while (cut.length > 2 && ctx.measureText(cut + '.').width > maxWidth) {
          cut = cut.slice(0, -1);
        }
        lines.push(cut);
        current = '';
      }
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function _createLabelCanvas(cfg) {
  const dotsPerMm = 8; // 203 DPI
  const printableWmm = Math.min(cfg.widthMm || 50, cfg.maxHeadWidthMm || 48);
  const wPx = Math.max(160, Math.floor((printableWmm * dotsPerMm) / 8) * 8); // multiplo esatto di 8
  const hPx = Math.max(120, Math.round((cfg.heightMm || 40) * dotsPerMm));

  const canvas = document.createElement('canvas');
  canvas.width = wPx;
  canvas.height = hPx;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, wPx, hPx);
  ctx.imageSmoothingEnabled = false;
  return { canvas, ctx, w: wPx, h: hPx };
}

function _fitSingleLineFont(ctx, text, maxWidth, startPx, minPx, fontTemplate) {
  let sz = startPx;
  while (sz > minPx) {
    ctx.font = fontTemplate(sz);
    if (ctx.measureText(text).width <= maxWidth) break;
    sz -= 1;
  }
  ctx.font = fontTemplate(sz);
  return sz;
}

function renderFoodLabelToCanvas(lbl, venueName, customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  const { canvas, ctx, w, h } = _createLabelCanvas(cfg);
  const pad = 6;
  const innerW = w - pad * 2;
  const scale = h / 320; // 320px = 40mm di riferimento

  // Bordo esterno nitido (minimo margine per massimizzare area utile 50x40)
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(3, 3, w - 6, h - 6);

  // 1. Intestazione compatta ma grande: Locale breve + Lotto Interno
  const headerY = Math.round(20 * scale);
  const headerLineY = Math.round(35 * scale);
  const lotCode = String(lbl.lotto_interno || '').trim();
  const venueRaw = String(venueName || 'HACCP OK').toUpperCase();
  const venueShort = venueRaw.includes('KRÜGEL') || venueRaw.includes('KRUGEL')
    ? 'KRÜGEL'
    : (venueRaw.includes('INCONTRO') ? "L'INCONTRO" : venueRaw.slice(0, 12));

  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'middle';
  const hdrMaxRightW = Math.round(innerW * 0.56);
  const hdrMaxLeftW = innerW - hdrMaxRightW - 8;

  _fitSingleLineFont(ctx, venueShort, hdrMaxLeftW, Math.round(21 * scale), Math.round(14 * scale), (s) => `900 ${s}px Arial, Helvetica, sans-serif`);
  ctx.textAlign = 'left';
  ctx.fillText(venueShort, pad + 4, headerY);

  if (lotCode) {
    _fitSingleLineFont(ctx, lotCode, hdrMaxRightW, Math.round(22 * scale), Math.round(15 * scale), (s) => `900 ${s}px Arial, Helvetica, sans-serif`);
    ctx.textAlign = 'right';
    ctx.fillText(lotCode, w - pad - 4, headerY);
  }
  ctx.fillRect(pad, headerLineY, innerW, 2);

  // 4. Calcolo zone dal basso verso l'alto così nulla si sovrappone mai nei 50x40mm
  const scadBoxH = Math.round(64 * scale);
  const scadBoxY = h - pad - scadBoxH - 1;
  const prepRowY = scadBoxY - Math.round(18 * scale);
  const dashLineY = prepRowY - Math.round(15 * scale);

  const hasLotOrig = Boolean(lbl.lotto_originale && String(lbl.lotto_originale).trim());
  const lotOrigRowY = hasLotOrig ? (dashLineY - Math.round(16 * scale)) : dashLineY;
  const opRowY = (hasLotOrig ? lotOrigRowY : dashLineY) - Math.round(25 * scale);

  // 2. Zona Prodotto (tra headerLineY e opRowY): GRANDE IL DOPPIO con auto-fit su 1-2 righe
  const prodZoneTop = headerLineY + Math.round(5 * scale);
  const prodZoneBottom = opRowY - Math.round(16 * scale);
  const prodZoneH = Math.max(36, prodZoneBottom - prodZoneTop);
  const prodText = String(lbl.prodotto_nome || lbl.prodotto || 'PRODOTTO HACCP').toUpperCase();
  const maxProdW = innerW - 8;

  let prodFont = Math.round(46 * scale); // quasi 2x rispetto ai 25px precedenti
  let prodLines = [prodText];
  while (prodFont >= Math.round(22 * scale)) {
    ctx.font = `900 ${prodFont}px Arial, Helvetica, sans-serif`;
    const cand = _wrapCanvasText(ctx, prodText, maxProdW, 2);
    const step = Math.round(prodFont * 1.05);
    const fitsW = cand.every(l => ctx.measureText(l).width <= maxProdW);
    const fitsH = cand.length * step <= prodZoneH;
    const normOrig = prodText.split(/\s+/).filter(Boolean).join(' ');
    const normWrap = cand.join(' ');
    if (fitsW && fitsH && normWrap.length >= normOrig.length - 1) {
      prodLines = cand;
      break;
    }
    prodFont -= 2;
    prodLines = cand;
  }

  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${prodFont}px Arial, Helvetica, sans-serif`;
  const prodStep = Math.round(prodFont * 1.05);
  const prodBlockH = prodLines.length * prodStep;
  let py = prodZoneTop + (prodZoneH - prodBlockH) / 2 + prodStep / 2;
  prodLines.forEach(line => {
    ctx.fillText(line, w / 2, py);
    py += prodStep;
  });

  // 3. Riga Operatore + Pillola Pezzo (es. 1/4) ingranditi
  const pzLabel = lbl.numero_pezzi
    ? `PZ ${lbl.numero_pezzo || 1}/${lbl.numero_pezzi}`
    : String(lbl.pezzo_label || 'PZ 1/1').replace(/Pezzo\s+/i, 'PZ ').replace(/\s+di\s+/i, '/');

  const pzFont = _fitSingleLineFont(ctx, pzLabel, Math.round(118 * scale), Math.round(21 * scale), Math.round(14 * scale), (s) => `900 ${s}px Arial, Helvetica, sans-serif`);
  const pzW = Math.min(Math.round(126 * scale), Math.ceil(ctx.measureText(pzLabel).width) + 12);
  const pzH = Math.round(26 * scale);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2;
  ctx.strokeRect(w - pad - pzW - 2, opRowY - pzH / 2, pzW, pzH);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pzLabel, w - pad - pzW / 2 - 2, opRowY + 1);

  const opMaxW = innerW - pzW - 14;
  const opStr = `OP: ${String(lbl.preparato_da || '-').trim()}`;
  _fitSingleLineFont(ctx, opStr, opMaxW, Math.round(22 * scale), Math.round(14 * scale), (s) => `900 ${s}px Arial, Helvetica, sans-serif`);
  ctx.textAlign = 'left';
  ctx.fillText(opStr, pad + 4, opRowY + 1);

  // Lotto originale (se presente) ingrandito
  if (hasLotOrig) {
    const lotOrigStr = `LOT.ORIG: ${String(lbl.lotto_originale).trim()}`;
    _fitSingleLineFont(ctx, lotOrigStr, innerW - 8, Math.round(21 * scale), Math.round(14 * scale), (s) => `900 ${s}px Arial, Helvetica, sans-serif`);
    ctx.textAlign = 'left';
    ctx.fillText(lotOrigStr, pad + 4, lotOrigRowY);
  }

  // Linea tratteggiata sopra le date
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(pad, dashLineY);
  ctx.lineTo(w - pad, dashLineY);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#000000';
  ctx.stroke();
  ctx.restore();

  const prepFmt = typeof formatDisplayDateTime === 'function' ? formatDisplayDateTime(lbl.data_preparazione) : String(lbl.data_preparazione || '');
  const expFmt = typeof formatDisplayDateTime === 'function' ? formatDisplayDateTime(lbl.data_scadenza) : String(lbl.data_scadenza || '');

  // Riga PREPARAZIONE ingrandita
  const prepLine = `PREP: ${prepFmt}`;
  _fitSingleLineFont(ctx, prepLine, innerW - 8, Math.round(24 * scale), Math.round(16 * scale), (s) => `900 ${s}px Arial, Helvetica, sans-serif`);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(prepLine, w / 2, prepRowY);

  // Riquadro bianco con bordo nero nitido per SCADENZA (testo nero grande il doppio su bianco)
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(pad, scadBoxY, innerW, scadBoxH);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(pad, scadBoxY, innerW, scadBoxH);

  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `900 ${Math.round(16 * scale)}px Arial, Helvetica, sans-serif`;
  ctx.fillText('SCADENZA', w / 2, scadBoxY + Math.round(4 * scale));

  ctx.textBaseline = 'middle';
  _fitSingleLineFont(ctx, expFmt, innerW - 12, Math.round(35 * scale), Math.round(22 * scale), (s) => `900 ${s}px Arial, Helvetica, sans-serif`);
  ctx.fillText(expFmt, w / 2, scadBoxY + Math.round(scadBoxH * 0.67));

  return canvas;
}

function renderFurnitureLabelToCanvas(item, venueName, areaTag = 'HACCP', customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  const { canvas, ctx, w, h } = _createLabelCanvas(cfg);
  const pad = 8;
  const innerW = w - pad * 2;
  const scale = h / 320;

  // Bordo esterno nitido (identico alle etichette frigoriferi cucina)
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  // 1. Intestazione compatta in alto
  const headerY = Math.round(18 * scale);
  ctx.fillStyle = '#000000';
  ctx.font = `900 ${Math.round(11 * scale)}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(venueName || 'HACCP OK').toUpperCase().slice(0, 22), pad + 4, headerY);

  ctx.textAlign = 'right';
  ctx.fillText(String(areaTag || 'HACCP').toUpperCase().slice(0, 14), w - pad - 4, headerY);

  const headerLineY = Math.round(30 * scale);
  ctx.fillRect(pad, headerLineY, innerW, 1.5);

  // 2. Riquadro inferiore su sfondo bianco (stesse dimensioni e font dei frigoriferi cucina)
  const infoBoxH = Math.round(114 * scale);
  const infoBoxY = h - pad - infoBoxH - 2;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(pad, infoBoxY, innerW, infoBoxH);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(pad, infoBoxY, innerW, infoBoxH);

  // Didascalia compatta in cima al riquadro inferiore
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `900 ${Math.round(13 * scale)}px Arial, Helvetica, sans-serif`;
  ctx.fillText('PULIZIA OGNI 7 GIORNI', w / 2, infoBoxY + Math.round(7 * scale));

  // Codice identificativo gigante (stessa scala 68px della temperatura frigoriferi)
  const codeStr = String((item && item.codice) || 'M1').toUpperCase();
  let codeFont = Math.round(68 * scale);
  ctx.textBaseline = 'middle';
  while (codeFont > Math.round(32 * scale)) {
    ctx.font = `900 ${codeFont}px Arial, Helvetica, sans-serif`;
    if (ctx.measureText(codeStr).width <= innerW - 16) break;
    codeFont -= 3;
  }
  ctx.fillText(codeStr, w / 2, infoBoxY + Math.round(infoBoxH * 0.62));

  // 3. Zona centrale: NOME MOBILE GRANDE (stessa scala 52px del nome frigorifero cucina)
  const nameZoneTop = headerLineY + Math.round(6 * scale);
  const nameZoneBottom = infoBoxY - Math.round(6 * scale);
  const nameZoneH = Math.max(40, nameZoneBottom - nameZoneTop);
  const nomeMobile = String((item && item.nome) || 'MOBILE HACCP').toUpperCase();

  let nameFont = Math.round(52 * scale);
  let nameLines = [nomeMobile];
  const maxNameW = innerW - 10;

  while (nameFont >= Math.round(24 * scale)) {
    ctx.font = `900 ${nameFont}px Arial, Helvetica, sans-serif`;
    const candidateLines = _wrapCanvasText(ctx, nomeMobile, maxNameW, 3);
    const totalWords = nomeMobile.split(/\s+/).filter(Boolean).join(' ');
    const wrappedWords = candidateLines.join(' ');
    const lineStep = Math.round(nameFont * 1.08);
    const totalH = candidateLines.length * lineStep;
    const fitsWidth = candidateLines.every(l => ctx.measureText(l).width <= maxNameW);
    const allWordsIncluded = wrappedWords.length >= totalWords.length - 1;

    if (fitsWidth && allWordsIncluded && totalH <= nameZoneH) {
      nameLines = candidateLines;
      break;
    }
    nameFont -= 3;
    nameLines = candidateLines;
  }

  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${nameFont}px Arial, Helvetica, sans-serif`;
  const lineStep = Math.round(nameFont * 1.08);
  const blockH = nameLines.length * lineStep;
  let cy = nameZoneTop + (nameZoneH - blockH) / 2 + lineStep / 2;
  nameLines.forEach(line => {
    ctx.fillText(line, w / 2, cy);
    cy += lineStep;
  });

  return canvas;
}

function _formatFridgeTempValue(val) {
  const num = Number(val);
  if (isNaN(num)) return '--°C';
  const rounded = Math.abs(num - Math.round(num)) < 0.05 ? num.toFixed(0) : num.toFixed(1);
  return `${num > 0 ? '+' : ''}${rounded}°C`;
}

function renderFridgeLabelToCanvas(fridge, venueName, areaTag = 'HACCP', customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  const { canvas, ctx, w, h } = _createLabelCanvas(cfg);
  const pad = 8;
  const innerW = w - pad * 2;
  const scale = h / 320;

  const targetVal = (fridge.temperatura_target !== undefined && fridge.temperatura_target !== null)
    ? Number(fridge.temperatura_target)
    : Number(fridge.temperatura_massima !== undefined ? fridge.temperatura_massima : 4.0);
  const tempStr = _formatFridgeTempValue(targetVal);

  const hasMin = fridge.temperatura_minima !== undefined && fridge.temperatura_minima !== null;
  const hasMax = fridge.temperatura_massima !== undefined && fridge.temperatura_massima !== null;
  const rangeCaption = (hasMin && hasMax)
    ? `CONTROLLO (${_formatFridgeTempValue(fridge.temperatura_minima)} / ${_formatFridgeTempValue(fridge.temperatura_massima)})`
    : 'TEMPERATURA DI CONTROLLO';

  // Bordo esterno nitido
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  // 1. Intestazione compatta in alto per lasciare massimo spazio a nome e temperatura
  const headerY = Math.round(18 * scale);
  ctx.fillStyle = '#000000';
  ctx.font = `900 ${Math.round(11 * scale)}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(venueName || 'HACCP OK').toUpperCase().slice(0, 22), pad + 4, headerY);

  ctx.textAlign = 'right';
  ctx.fillText(String(areaTag || 'HACCP').toUpperCase().slice(0, 14), w - pad - 4, headerY);

  const headerLineY = Math.round(30 * scale);
  ctx.fillRect(pad, headerLineY, innerW, 1.5);

  // 2. Riquadro inferiore Temperatura di Controllo (GRANDE IL DOPPIO, su sfondo bianco)
  const tempBoxH = Math.round(114 * scale);
  const tempBoxY = h - pad - tempBoxH - 2;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(pad, tempBoxY, innerW, tempBoxH);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(pad, tempBoxY, innerW, tempBoxH);

  // Didascalia compatta in cima al riquadro temperatura
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `900 ${Math.round(13 * scale)}px Arial, Helvetica, sans-serif`;
  ctx.fillText(rangeCaption, w / 2, tempBoxY + Math.round(7 * scale));

  // Valore temperatura gigante (fino a 68px = doppio rispetto ai 34px precedenti) con auto-fit in larghezza
  let tempFont = Math.round(68 * scale);
  ctx.textBaseline = 'middle';
  while (tempFont > Math.round(38 * scale)) {
    ctx.font = `900 ${tempFont}px Arial, Helvetica, sans-serif`;
    if (ctx.measureText(tempStr).width <= innerW - 16) break;
    tempFont -= 3;
  }
  ctx.fillText(tempStr, w / 2, tempBoxY + Math.round(tempBoxH * 0.62));

  // 3. Zona centrale: NOME FRIGORIFERO GRANDE IL DOPPIO (auto-fit su 1-3 righe centrato)
  const nameZoneTop = headerLineY + Math.round(6 * scale);
  const nameZoneBottom = tempBoxY - Math.round(6 * scale);
  const nameZoneH = Math.max(40, nameZoneBottom - nameZoneTop);
  const nomeFrigo = String(fridge.nome_frigorifero || fridge.nome || 'FRIGORIFERO').toUpperCase();

  let nameFont = Math.round(52 * scale); // doppio rispetto ai 26px precedenti
  let nameLines = [nomeFrigo];
  const maxNameW = innerW - 10;

  while (nameFont >= Math.round(24 * scale)) {
    ctx.font = `900 ${nameFont}px Arial, Helvetica, sans-serif`;
    const candidateLines = _wrapCanvasText(ctx, nomeFrigo, maxNameW, 3);
    const totalWords = nomeFrigo.split(/\s+/).filter(Boolean).join(' ');
    const wrappedWords = candidateLines.join(' ');
    const lineStep = Math.round(nameFont * 1.08);
    const totalH = candidateLines.length * lineStep;
    const fitsWidth = candidateLines.every(l => ctx.measureText(l).width <= maxNameW);
    const allWordsIncluded = wrappedWords.length >= totalWords.length - 1;

    if (fitsWidth && allWordsIncluded && totalH <= nameZoneH) {
      nameLines = candidateLines;
      break;
    }
    nameFont -= 3;
    nameLines = candidateLines;
  }

  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${nameFont}px Arial, Helvetica, sans-serif`;
  const lineStep = Math.round(nameFont * 1.08);
  const blockH = nameLines.length * lineStep;
  let cy = nameZoneTop + (nameZoneH - blockH) / 2 + lineStep / 2;
  nameLines.forEach(line => {
    ctx.fillText(line, w / 2, cy);
    cy += lineStep;
  });

  return canvas;
}

function _formatFryerDateShort(isoDate) {
  if (!isoDate) return '';
  const s = String(isoDate).trim().slice(0, 10);
  const parts = s.split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return s;
}

function _computeNextFryerChangeDate(isoDate) {
  if (!isoDate) return '';
  const s = String(isoDate).trim().slice(0, 10);
  const d = new Date(`${s}T12:00:00`);
  if (isNaN(d.getTime())) return '';
  d.setDate(d.getDate() + 7);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function renderFryerLabelToCanvas(fryer, venueName, customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  const { canvas, ctx, w, h } = _createLabelCanvas(cfg);
  const pad = 8;
  const innerW = w - pad * 2;
  const scale = h / 320;

  // Bordo esterno nitido
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  // 1. Intestazione compatta
  const headerY = Math.round(18 * scale);
  ctx.fillStyle = '#000000';
  ctx.font = `900 ${Math.round(11 * scale)}px Arial, Helvetica, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(venueName || 'HACCP OK').toUpperCase().slice(0, 22), pad + 4, headerY);

  ctx.textAlign = 'right';
  ctx.fillText('FRIGGITRICE', w - pad - 4, headerY);

  const headerLineY = Math.round(30 * scale);
  ctx.fillRect(pad, headerLineY, innerW, 1.5);

  // 2. Riquadro inferiore Controllo Cambio Olio (su sfondo bianco, grande e leggibile)
  const infoBoxH = Math.round(114 * scale);
  const infoBoxY = h - pad - infoBoxH - 2;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(pad, infoBoxY, innerW, infoBoxH);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(pad, infoBoxY, innerW, infoBoxH);

  const hasChange = Boolean(fryer && fryer.ultimo_cambio_data);
  const capTxt = (fryer && fryer.capacita_litri) ? `VASCA ${fryer.capacita_litri}L • ` : '';
  const topCaption = hasChange
    ? `CAMBIO OLIO: ${_formatFryerDateShort(fryer.ultimo_cambio_data)}`
    : `${capTxt}CONTROLLO OLIO HACCP`;
  const nextDateFull = hasChange ? _computeNextFryerChangeDate(fryer.ultimo_cambio_data) : '';
  const nextDateCompact = nextDateFull ? `${nextDateFull.slice(0, 6)}${nextDateFull.slice(8, 10)}` : '';
  const mainValue = hasChange
    ? `SCAD ${nextDateCompact}`
    : 'OGNI 7 GG';

  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = `900 ${Math.round(13 * scale)}px Arial, Helvetica, sans-serif`;
  ctx.fillText(topCaption, w / 2, infoBoxY + Math.round(7 * scale));

  // Valore principale gigante (stessa scala 68px dei frigoriferi cucina con auto-fit)
  let valFont = Math.round(68 * scale);
  ctx.textBaseline = 'middle';
  while (valFont > Math.round(28 * scale)) {
    ctx.font = `900 ${valFont}px Arial, Helvetica, sans-serif`;
    if (ctx.measureText(mainValue).width <= innerW - 14) break;
    valFont -= 3;
  }
  ctx.fillText(mainValue, w / 2, infoBoxY + Math.round(infoBoxH * 0.62));

  // 3. Zona centrale: NOME FRIGGITRICE GRANDE (stessa scala 52px dei frigoriferi cucina)
  const nameZoneTop = headerLineY + Math.round(6 * scale);
  const nameZoneBottom = infoBoxY - Math.round(6 * scale);
  const nameZoneH = Math.max(40, nameZoneBottom - nameZoneTop);
  const nomeFryer = String((fryer && (fryer.nome_friggitrice || fryer.nome)) || 'FRIGGITRICE').toUpperCase();

  let nameFont = Math.round(52 * scale);
  let nameLines = [nomeFryer];
  const maxNameW = innerW - 10;

  while (nameFont >= Math.round(24 * scale)) {
    ctx.font = `900 ${nameFont}px Arial, Helvetica, sans-serif`;
    const candidateLines = _wrapCanvasText(ctx, nomeFryer, maxNameW, 3);
    const totalWords = nomeFryer.split(/\s+/).filter(Boolean).join(' ');
    const wrappedWords = candidateLines.join(' ');
    const lineStep = Math.round(nameFont * 1.08);
    const totalH = candidateLines.length * lineStep;
    const fitsWidth = candidateLines.every(l => ctx.measureText(l).width <= maxNameW);
    const allWordsIncluded = wrappedWords.length >= totalWords.length - 1;

    if (fitsWidth && allWordsIncluded && totalH <= nameZoneH) {
      nameLines = candidateLines;
      break;
    }
    nameFont -= 3;
    nameLines = candidateLines;
  }

  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${nameFont}px Arial, Helvetica, sans-serif`;
  const lineStep = Math.round(nameFont * 1.08);
  const blockH = nameLines.length * lineStep;
  let cy = nameZoneTop + (nameZoneH - blockH) / 2 + lineStep / 2;
  nameLines.forEach(line => {
    ctx.fillText(line, w / 2, cy);
    cy += lineStep;
  });

  return canvas;
}

// ============================================================================
// ENCODER BINARI TSPL (CLABEL CT221D) & ESC/POS
// ============================================================================
function _concatUint8Arrays(arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    out.set(a, pos);
    pos += a.length;
  }
  return out;
}

function buildTsplBitmapPayload(canvas, customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  const w = canvas.width;
  const h = canvas.height;
  const widthBytes = Math.ceil(w / 8);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h).data;

  // In TSPL BITMAP mode 0: bit 0 = punto NERO, bit 1 = BIANCO (salvo invertBitmap)
  const bitmap = new Uint8Array(widthBytes * h);
  bitmap.fill(cfg.invertBitmap ? 0x00 : 0xFF);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const lum = imgData[idx] * 0.299 + imgData[idx + 1] * 0.587 + imgData[idx + 2] * 0.114;
      const isBlack = lum < 175;
      if (isBlack) {
        const byteIndex = y * widthBytes + (x >> 3);
        const bitMask = 0x80 >> (x & 7);
        if (cfg.invertBitmap) {
          bitmap[byteIndex] |= bitMask;
        } else {
          bitmap[byteIndex] &= ~bitMask;
        }
      }
    }
  }

  const encoder = new TextEncoder();
  // Usa la larghezza effettiva della testina (max 48mm = 384 dot) per evitare lo spostamento a destra dovuto al mismatch 50mm vs 48mm
  const tsplWidthMm = Math.min(cfg.widthMm || 50, cfg.maxHeadWidthMm || 48);
  const xDots = Math.round((cfg.offsetX || 0) * 8);
  const yDots = Math.round((cfg.offsetY || 0) * 8);

  // Supporta anche offset negativi (spostamento a sinistra / in alto):
  // - xDots/yDots negativi vengono applicati sia tramite coordinate firmate BITMAP sia tramite taglio pulito del bordo sinistro se necessario
  const bmpX = xDots;
  const bmpY = yDots;

  const headerStr = [
    `SIZE ${tsplWidthMm} mm,${cfg.heightMm} mm`,
    `GAP ${cfg.gapMm} mm,0 mm`,
    `SPEED 4`,
    `DENSITY ${cfg.density}`,
    `DIRECTION ${cfg.direction}`,
    `REFERENCE 0,0`,
    `CLS`,
    `BITMAP ${bmpX},${bmpY},${widthBytes},${h},0,`
  ].join('\r\n');

  const footerStr = `\r\nPRINT 1,1\r\n`;

  return _concatUint8Arrays([
    encoder.encode(headerStr),
    bitmap,
    encoder.encode(footerStr)
  ]);
}

function buildEscPosRasterPayload(canvas, customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  const w = canvas.width;
  const h = canvas.height;
  const widthBytes = Math.ceil(w / 8);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h).data;

  // In ESC/POS GS v 0: bit 1 = punto NERO, bit 0 = BIANCO
  const bitmap = new Uint8Array(widthBytes * h);
  bitmap.fill(cfg.invertBitmap ? 0xFF : 0x00);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const lum = imgData[idx] * 0.299 + imgData[idx + 1] * 0.587 + imgData[idx + 2] * 0.114;
      if (lum < 175) {
        const byteIndex = y * widthBytes + (x >> 3);
        const bitMask = 0x80 >> (x & 7);
        if (cfg.invertBitmap) bitmap[byteIndex] &= ~bitMask;
        else bitmap[byteIndex] |= bitMask;
      }
    }
  }

  const initCmd = new Uint8Array([0x1B, 0x40]); // ESC @
  const gsV0 = new Uint8Array([
    0x1D, 0x76, 0x30, 0x00,
    widthBytes & 0xFF, (widthBytes >> 8) & 0xFF,
    h & 0xFF, (h >> 8) & 0xFF
  ]);
  const feedCmd = new Uint8Array([0x1B, 0x64, 0x03]); // ESC d 3

  return _concatUint8Arrays([initCmd, gsV0, bitmap, feedCmd]);
}

async function _writeSingleLabelWithAutoReconnect(payload, cfg = null) {
  const effectiveCfg = cfg || getClabelConfig();
  const isCompat = Boolean(effectiveCfg.tabletCompatMode);
  const maxAttempts = isCompat ? 3 : 2;
  const reconnectCooldownMs = isCompat ? 320 : 200;

  // Su Huawei/Android 8, se il canale BLE è rimasto inattivo > 45s verifica subito con micro-ping (2 byte)
  // prima di trasmettere l'intera etichetta, così una connessione "zombie" viene ripristinata all'istante.
  if (isCompat && isClabelConnected() && clabelState.lastWriteAt > 0 && (Date.now() - clabelState.lastWriteAt) > 45000) {
    try {
      const ch = clabelState.characteristic;
      const probe = new Uint8Array([0x0D, 0x0A]);
      if (ch.properties && ch.properties.write) {
        if (typeof ch.writeValueWithResponse === 'function') {
          await _withTimeout(ch.writeValueWithResponse(probe), 1500, 'Connessione BLE inattiva');
        } else {
          await _withTimeout(ch.writeValue(probe), 1500, 'Connessione BLE inattiva');
        }
      }
      clabelState.lastWriteAt = Date.now();
    } catch (probeErr) {
      console.warn('Connessione BLE addormentata rilevata prima della stampa, riconnessione preventiva...');
      try {
        if (clabelState.device && clabelState.device.gatt && clabelState.device.gatt.connected) {
          clabelState.device.gatt.disconnect();
        }
      } catch (e) {}
      clabelState.server = null;
      clabelState.characteristic = null;
      await _sleepMs(reconnectCooldownMs);
      if (clabelState.device) {
        await _connectKnownDevice(clabelState.device, true);
        await _sleepMs(100);
      }
    }
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const t0 = Date.now();
    try {
      await _writeBlePayload(payload, effectiveCfg);
      clabelState.lastPrintDurationMs = Date.now() - t0;
      return;
    } catch (err) {
      const canRetry = attempt < maxAttempts && Boolean(clabelState.device);
      if (!canRetry) throw err;

      // Forza reset connessione GATT addormentata/stantia e riconnetti pulito
      console.warn(`Tentativo stampa #${attempt} interrotto (${err.message}). Riconnessione automatica Clabel...`);
      try {
        if (clabelState.device && clabelState.device.gatt && clabelState.device.gatt.connected) {
          clabelState.device.gatt.disconnect();
        }
      } catch (e) {}
      clabelState.server = null;
      clabelState.characteristic = null;
      await _sleepMs(reconnectCooldownMs);
      await _connectKnownDevice(clabelState.device, true);
      await _sleepMs(isCompat ? 140 : 80);
    }
  }
}

async function _executePrintJobNow(canvases, cfg) {
  if (!isClabelConnected()) {
    const ok = await ensureClabelReadyForPrint(cfg);
    if (!ok) return false;
  }

  try {
    for (let i = 0; i < canvases.length; i++) {
      if (typeof showToast === 'function' && (canvases.length > 1 || i === 0)) {
        showToast(
          canvases.length > 1
            ? `Stampa CT221D: etichetta ${i + 1} di ${canvases.length}...`
            : `Invio etichetta ${cfg.widthMm}×${cfg.heightMm} mm alla Clabel CT221D...`,
          'info'
        );
      }
      const payload = cfg.protocol === 'ESCPOS'
        ? buildEscPosRasterPayload(canvases[i], cfg)
        : buildTsplBitmapPayload(canvases[i], cfg);

      await _writeSingleLabelWithAutoReconnect(payload, cfg);
      if (i < canvases.length - 1) {
        await _sleepMs(cfg.tabletCompatMode ? 220 : 120); // pausa tecnica tra un'etichetta e la successiva
      }
    }
    updateClabelStatusBadges();
    if (typeof showToast === 'function') {
      const secTxt = clabelState.lastPrintDurationMs ? ` (${(clabelState.lastPrintDurationMs / 1000).toFixed(1)}s)` : '';
      showToast(
        canvases.length > 1
          ? `Stampate ${canvases.length} etichette su Clabel CT221D!`
          : `Etichetta stampata su Clabel CT221D!${secTxt}`,
        'success'
      );
    }
    return true;
  } catch (err) {
    console.error('Errore stampa Bluetooth Clabel CT221D:', err);
    if (typeof showToast === 'function') {
      showToast(`Errore stampa Bluetooth: ${err.message || 'verifica connessione stampante'}`, 'error');
    }
    return false;
  }
}

async function _drainClabelPrintQueue() {
  if (clabelState.isPrinting) return;
  _cancelClabelIdleRelease();
  clabelState.isPrinting = true;
  try {
    while (clabelPrintQueue.length > 0) {
      const job = clabelPrintQueue.shift();
      let ok = false;
      try {
        ok = await _executePrintJobNow(job.canvases, job.cfg);
      } catch (e) {
        ok = false;
      }
      job.resolve(ok);
      if (clabelPrintQueue.length > 0) {
        await _sleepMs(150);
      }
    }
  } finally {
    clabelState.isPrinting = false;
    _scheduleClabelIdleRelease();
  }
}

function printCanvasesViaClabelBluetooth(canvases, customCfg = null) {
  const cfg = customCfg || getClabelConfig();
  if (!canvases || canvases.length === 0) return Promise.resolve(false);

  if (clabelState.isPrinting && typeof showToast === 'function') {
    showToast(`Stampa aggiunta in coda (${canvases.length} ${canvases.length === 1 ? 'etichetta' : 'etichette'})...`, 'info');
  }

  return new Promise(resolve => {
    clabelPrintQueue.push({ canvases, cfg, resolve });
    _drainClabelPrintQueue();
  });
}

// ============================================================================
// UI BARRA STATO & MODALE CONFIGURAZIONE CLABEL CT221D
// ============================================================================
function updateClabelStatusBadges() {
  const cfg = getClabelConfig();
  const connected = isClabelConnected();
  const btSupported = isWebBluetoothSupported();
  const devName = clabelState.device ? (clabelState.device.name || 'Clabel CT221D') : 'Clabel CT221D';

  const compatSuffix = cfg.tabletCompatMode ? ' • Compat. Tablet' : '';
  const statusHtml = connected
    ? `<span class="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
         <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
         <span>${escapeHtml(devName)} connessa (${cfg.widthMm}×${cfg.heightMm}mm • ${cfg.protocol}${compatSuffix})</span>
       </span>`
    : (cfg.protocol === 'BROWSER'
        ? `<span class="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-300">
             <span>🖨️ Modalità Browser / USB (${cfg.widthMm}×${cfg.heightMm}mm)</span>
           </span>`
        : `<span class="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
             <span>🔵 Clabel CT221D non collegata (${cfg.widthMm}×${cfg.heightMm}mm${compatSuffix})</span>
           </span>`);

  document.querySelectorAll('.clabel-status-slot').forEach(el => {
    el.innerHTML = statusHtml;
  });

  document.querySelectorAll('.clabel-btn-connect').forEach(btn => {
    if (connected) {
      btn.classList.add('hidden');
    } else {
      btn.classList.remove('hidden');
      if (!btSupported) {
        btn.title = 'Web Bluetooth richiede Chrome su Android o PC';
      }
    }
  });

  document.querySelectorAll('.clabel-btn-disconnect').forEach(btn => {
    if (connected) btn.classList.remove('hidden');
    else btn.classList.add('hidden');
  });

  // Aggiorna info diagnostica nella modale impostazioni
  const diagEl = document.getElementById('clabel-diag-info');
  if (diagEl) {
    const modeLine = cfg.tabletCompatMode
      ? `Modalità: <strong>Compatibilità Tablet (ACK sicuro)</strong>`
      : `Modalità: <strong>Standard Veloce</strong>`;
    const speedInfo = clabelState.lastPrintDurationMs
      ? ` | Ultima stampa: <strong>${(clabelState.lastPrintDurationMs / 1000).toFixed(1)}s</strong> (${clabelState.chunkSize}B${clabelState.lastWriteMode ? ' ' + clabelState.lastWriteMode : ''})`
      : ` | Pacchetto: ${cfg.bleChunkSize > 0 ? cfg.bleChunkSize + 'B (manuale)' : clabelState.chunkSize + 'B (auto)'}`;
    if (connected) {
      diagEl.innerHTML = `<strong>Connessa:</strong> ${escapeHtml(devName)} &bull; ${modeLine}${speedInfo}<br><span class="font-mono text-[10px] text-slate-500">Service: ${escapeHtml(clabelState.serviceUuid || '-')} | Char: ${escapeHtml(clabelState.charUuid || '-')}</span>`;
    } else if (!btSupported) {
      diagEl.innerHTML = `<span class="text-amber-800">Questo browser non supporta Web Bluetooth (usa <strong>Chrome su tablet/smartphone Android</strong> per la stampa Bluetooth diretta, oppure seleziona <em>Stampa Browser / USB</em>).</span>`;
    } else {
      diagEl.innerHTML = `<span class="text-slate-600">Web Bluetooth pronto &bull; ${modeLine}${speedInfo}. Accendi la <strong>Clabel CT221D</strong> e clicca <em>Collega Bluetooth</em>.</span>`;
    }
  }
}

function openClabelSettingsModal() {
  const cfg = getClabelConfig();
  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = String(v);
  };
  setVal('clabel-cfg-width', cfg.widthMm);
  setVal('clabel-cfg-height', cfg.heightMm);
  setVal('clabel-cfg-gap', cfg.gapMm);
  setVal('clabel-cfg-protocol', cfg.protocol);
  setVal('clabel-cfg-density', cfg.density);
  setVal('clabel-cfg-direction', cfg.direction);
  setVal('clabel-cfg-offset-x', cfg.offsetX);
  setVal('clabel-cfg-offset-y', cfg.offsetY);
  setVal('clabel-cfg-ble-chunk', cfg.bleChunkSize || 0);

  const invEl = document.getElementById('clabel-cfg-invert');
  if (invEl) invEl.checked = Boolean(cfg.invertBitmap);

  const compatEl = document.getElementById('clabel-cfg-tablet-compat');
  if (compatEl) compatEl.checked = Boolean(cfg.tabletCompatMode);

  const densLbl = document.getElementById('clabel-cfg-density-val');
  if (densLbl) densLbl.textContent = String(cfg.density);

  updateClabelStatusBadges();
  refreshClabelModalPreview();
  if (typeof openModal === 'function') openModal('modal-clabel-printer');
}

function applyClabelSizePreset(wMm, hMm) {
  const wEl = document.getElementById('clabel-cfg-width');
  const hEl = document.getElementById('clabel-cfg-height');
  if (wEl) wEl.value = String(wMm);
  if (hEl) hEl.value = String(hMm);
  saveClabelSettingsFromModal(false);
}

function _readClabelSettingsFromModal() {
  return {
    widthMm: parseInt(document.getElementById('clabel-cfg-width')?.value || '50', 10) || 50,
    heightMm: parseInt(document.getElementById('clabel-cfg-height')?.value || '40', 10) || 40,
    gapMm: parseInt(document.getElementById('clabel-cfg-gap')?.value ?? '2', 10),
    protocol: document.getElementById('clabel-cfg-protocol')?.value || 'TSPL',
    density: parseInt(document.getElementById('clabel-cfg-density')?.value || '10', 10) || 10,
    direction: parseInt(document.getElementById('clabel-cfg-direction')?.value || '1', 10),
    offsetX: parseInt(document.getElementById('clabel-cfg-offset-x')?.value || '0', 10) || 0,
    offsetY: parseInt(document.getElementById('clabel-cfg-offset-y')?.value || '0', 10) || 0,
    invertBitmap: Boolean(document.getElementById('clabel-cfg-invert')?.checked),
    tabletCompatMode: Boolean(document.getElementById('clabel-cfg-tablet-compat')?.checked),
    bleChunkSize: parseInt(document.getElementById('clabel-cfg-ble-chunk')?.value || '0', 10) || 0
  };
}

function adjustClabelOffset(axis, deltaMm) {
  const id = axis === 'x' ? 'clabel-cfg-offset-x' : 'clabel-cfg-offset-y';
  const el = document.getElementById(id);
  if (!el) return;
  const cur = parseInt(el.value || '0', 10) || 0;
  const next = Math.max(-12, Math.min(12, cur + deltaMm));
  el.value = String(next);
  saveClabelSettingsFromModal(false);
}

function saveClabelSettingsFromModal(showFeedback = true) {
  const cfg = saveClabelConfig(_readClabelSettingsFromModal());
  const densLbl = document.getElementById('clabel-cfg-density-val');
  if (densLbl) densLbl.textContent = String(cfg.density);
  refreshClabelModalPreview();
  if (showFeedback && typeof showToast === 'function') {
    showToast(`Impostazioni Clabel CT221D salvate (${cfg.widthMm}×${cfg.heightMm} mm • ${cfg.protocol}).`, 'success');
  }
}

function _buildTestFoodLabelObj(cfg) {
  const venueName = (typeof activeVenueId !== 'undefined' && activeVenueId === 2)
    ? 'Cafè L’Incontro – Pergine'
    : 'Krügel – Lavis';
  const now = new Date();
  const exp = new Date(now.getTime() + 48 * 3600 * 1000);
  return {
    venue_name: venueName,
    prodotto_nome: 'SUGO AL POMODORO FRESCO',
    preparato_da: (typeof currentUser !== 'undefined' && currentUser) ? (currentUser.full_name || currentUser.username) : 'Operatore',
    lotto_originale: 'LOT-TEST-01',
    lotto_interno: (typeof activeVenueId !== 'undefined' && activeVenueId === 2) ? 'PER-PROVA' : 'LAV-PROVA',
    numero_pezzo: 1,
    numero_pezzi: 1,
    pezzo_label: 'Pezzo 1 di 1',
    data_preparazione: now.toISOString(),
    data_scadenza: exp.toISOString(),
    formato_larghezza_mm: cfg.widthMm,
    formato_altezza_mm: cfg.heightMm
  };
}

function refreshClabelModalPreview() {
  const host = document.getElementById('clabel-canvas-preview-host');
  if (!host) return;
  const cfg = _readClabelSettingsFromModal();
  const sample = _buildTestFoodLabelObj(cfg);
  const canvas = renderFoodLabelToCanvas(sample, sample.venue_name, cfg);
  canvas.style.width = '100%';
  canvas.style.maxWidth = '280px';
  canvas.style.height = 'auto';
  canvas.style.borderRadius = '4px';
  canvas.style.boxShadow = '0 4px 12px rgba(0,0,0,0.12)';
  host.innerHTML = '';
  host.appendChild(canvas);
}

async function testPrintClabelFromModal() {
  const cfg = saveClabelConfig(_readClabelSettingsFromModal());
  const sample = _buildTestFoodLabelObj(cfg);
  if (cfg.protocol === 'BROWSER') {
    if (typeof printLabelsBatch === 'function') printLabelsBatch([sample], true);
    return;
  }
  const canvas = renderFoodLabelToCanvas(sample, sample.venue_name, cfg);
  await printCanvasesViaClabelBluetooth([canvas], cfg);
}

function downloadClabelTestPng() {
  const cfg = saveClabelConfig(_readClabelSettingsFromModal());
  const sample = _buildTestFoodLabelObj(cfg);
  const canvas = renderFoodLabelToCanvas(sample, sample.venue_name, cfg);
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `Etichetta_CT221D_${cfg.widthMm}x${cfg.heightMm}mm.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (typeof showToast === 'function') {
    showToast(`Immagine etichetta ${cfg.widthMm}×${cfg.heightMm} mm scaricata (pronta anche per app Clabel Trade).`, 'success');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const cfg = getClabelConfig();
  const wEl = document.getElementById('label-width-mm');
  const hEl = document.getElementById('label-height-mm');
  if (wEl) wEl.value = String(cfg.widthMm);
  if (hEl) hEl.value = String(cfg.heightMm);
  updateClabelStatusBadges();
});

// Rilascia sempre la connessione BLE quando si chiude/ricarica la scheda per non lasciare bloccata la CT221D
window.addEventListener('pagehide', () => {
  releaseClabelConnectionSoft();
});
window.addEventListener('beforeunload', () => {
  releaseClabelConnectionSoft();
});
