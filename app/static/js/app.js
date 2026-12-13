// Fatture Locali & HACCP - Frontend Application Logic
// Krügel – Lavis & Cafè L’Incontro – Pergine
// P.IVA 02562290227

// ==========================================
// 1. STATO GLOBALE DELL'APPLICAZIONE
// ==========================================
let authToken = localStorage.getItem('fl_auth_token') || null;
let currentUser = null;
let activeVenueId = null; // 1 = Krügel – Lavis, 2 = Cafè L’Incontro – Pergine
let activeSection = null; // 'invoices' | 'haccp'

let currentInvoicesTab = 'analytics'; // 'analytics' | 'invoices' | 'unassigned' | 'settings'
let currentHaccpTab = 'labels'; // 'labels' | 'temp' | 'oil' | 'hood' | 'cleaning_walls' | 'cleaning_windows' | 'cleaning_warehouse' | 'pests'

let cachedPermissionsCatalog = [];
let cachedUsers = [];
let cachedProducts = [];
let cachedHaccpProducts = [];
let cachedFridges = [];
let cachedFryers = [];

let cachedLastSavedLotLabels = [];
let cachedHistoryLots = [];
let selectedLotForReprint = null;
let currentHaccpAlerts = [];
let alertsPollingTimer = null;
let pestWizardState = { currentStep: 1, answers: {}, isDirty: false };
let cachedPestInspections = [];

const VOCI_INFESTANTI_ORDINE = [
  "Peli o piume",
  "Segni di roditori",
  "Insetti vivi",
  "Insetti morti",
  "Roditori",
  "Contenitori danneggiati da animali o insetti",
  "Feci o escrementi",
  "Animali infestanti nelle esche"
];

let currentTempEsito = 'CONFORME';
let currentDrilldownContext = null;
let currentDetailInvoiceId = null;
let selectedUnassignedLineIds = new Set();
let filesToUpload = [];

// ==========================================
// 2. UTILITY & FORMATTAZIONE
// ==========================================
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function debounce(func, wait) {
  let timeout;
  return function(...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), wait);
  };
}

function formatCurrency(val) {
  if (val === null || val === undefined || isNaN(val)) return '€ 0,00';
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(val);
}

function formatQty(val) {
  if (val === null || val === undefined || isNaN(val)) return '0';
  return new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 }).format(val);
}

function formatForDatetimeLocal(d) {
  const pad = (n) => String(n).padStart(2, '0');
  const year = d.getFullYear();
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hours = pad(d.getHours());
  const minutes = pad(d.getMinutes());
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}
const formatDateTimeLocal = formatForDatetimeLocal;

function formatDisplayDateTime(dtStr) {
  if (!dtStr) return '--';
  const d = new Date(dtStr);
  if (isNaN(d.getTime())) return dtStr;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDisplayDate(dStr) {
  if (!dStr) return '--';
  const parts = String(dStr).slice(0, 10).split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dStr;
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  const bg = type === 'success' ? 'bg-emerald-600 text-white' : (type === 'error' ? 'bg-rose-600 text-white' : 'bg-slate-800 text-white');
  const icon = type === 'success' ? 'check-circle' : (type === 'error' ? 'alert-octagon' : 'info');

  toast.className = `flex items-center space-x-2 px-4 py-3 rounded-xl shadow-xl text-xs font-semibold ${bg} transition-all duration-300 transform translate-y-2 opacity-0 pointer-events-auto`;
  toast.innerHTML = `<i data-lucide="${icon}" class="w-4 h-4 flex-shrink-0"></i><span>${message}</span>`;
  container.appendChild(toast);
  lucide.createIcons();

  setTimeout(() => {
    toast.classList.remove('translate-y-2', 'opacity-0');
  }, 10);

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 350);
  }, 4000);
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) {
    el.classList.remove('hidden');
    el.style.display = 'flex';
    if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  }
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) {
    el.classList.add('hidden');
    el.style.display = 'none';
  }
}

// ==========================================
// 3. RETE & CLIENT HTTP AUTENTICATO
// ==========================================
async function authFetch(url, options = {}) {
  const headers = options.headers ? { ...options.headers } : {};
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  if (options.body && typeof options.body === 'string' && !headers['Content-Type'] && !headers['content-type']) {
    headers['Content-Type'] = 'application/json';
  }

  const fetchOptions = {
    ...options,
    headers: headers
  };

  try {
    const res = await fetch(url, fetchOptions);

    if (res.status === 401) {
      // Sessione non valida o scaduta
      stopSessionTimeoutMonitor();
      if (alertsPollingTimer) {
        clearInterval(alertsPollingTimer);
        alertsPollingTimer = null;
      }
      authToken = null;
      localStorage.removeItem('fl_auth_token');
      localStorage.removeItem('fl_session_prompt_at');
      currentUser = null;
      showLoginScreen();
      showToast('Sessione scaduta o non valida. Effettua nuovamente l\'accesso.', 'error');
      throw new Error('Non autorizzato');
    }

    if (res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      showToast(errData.detail || 'Accesso non consentito con i permessi correnti per questo locale.', 'error');
      throw new Error(errData.detail || 'Accesso negato');
    }

    return res;
  } catch (err) {
    if (err.message !== 'Non autorizzato' && err.message !== 'Accesso negato') {
      console.error(`Errore di rete su ${url}:`, err);
    }
    throw err;
  }
}

// Verifica permessi utente
function userHasPermission(permCode, venueId = null) {
  if (!currentUser) return false;
  if (currentUser.is_admin) return true;
  const vid = venueId || activeVenueId;

  if (currentUser.permissions_list && Array.isArray(currentUser.permissions_list)) {
    return currentUser.permissions_list.some(p => (p.permesso === permCode || p.permesso === '*') && p.sede_id === vid);
  }
  if (currentUser.permissions) {
    if (Array.isArray(currentUser.permissions)) {
      return currentUser.permissions.some(p => (p.permesso === permCode || p.permesso === '*') && p.sede_id === vid);
    }
    const map = currentUser.permissions[vid] || [];
    return map.includes(permCode) || map.includes('*');
  }
  return false;
}

function userHasAnyPermission(permCodes, venueId = null) {
  if (!currentUser) return false;
  if (currentUser.is_admin) return true;
  return permCodes.some(code => userHasPermission(code, venueId));
}

// ==========================================
// 4.0 TIMER AUTO-LOGOUT SESSIONE (10 MINUTI + 10 SECONDI CONFERMA, ESCLUSO ADMIN)
// ==========================================
const SESSION_TIMEOUT_DURATION_MS = 10 * 60 * 1000; // 10 minuti
const SESSION_WARNING_COUNTDOWN_MS = 10 * 1000;     // 10 secondi di risposta

let sessionMonitorInterval = null;
let sessionPromptAt = null;
let sessionLogoutAt = null;
let isSessionWarningOpen = false;
let sessionAutoLogoutInProgress = false;

function stopSessionTimeoutMonitor() {
  if (sessionMonitorInterval) {
    clearInterval(sessionMonitorInterval);
    sessionMonitorInterval = null;
  }
  sessionPromptAt = null;
  sessionLogoutAt = null;
  isSessionWarningOpen = false;
  closeModal('modal-session-timeout');
}

function updateSessionWarningUI(remainingMs) {
  const secs = Math.max(0, Math.ceil(remainingMs / 1000));
  const pct = Math.max(0, Math.min(100, (remainingMs / SESSION_WARNING_COUNTDOWN_MS) * 100));
  const secBadge = document.getElementById('session-timeout-seconds');
  const secInline = document.getElementById('session-timeout-seconds-inline');
  const bar = document.getElementById('session-timeout-progress');
  if (secBadge) secBadge.textContent = String(secs);
  if (secInline) secInline.textContent = String(secs);
  if (bar) bar.style.width = `${pct}%`;
}

function openSessionTimeoutWarning() {
  if (isSessionWarningOpen || !currentUser || currentUser.is_admin) return;
  isSessionWarningOpen = true;
  sessionLogoutAt = Date.now() + SESSION_WARNING_COUNTDOWN_MS;
  updateSessionWarningUI(SESSION_WARNING_COUNTDOWN_MS);
  openModal('modal-session-timeout');
}

function checkSessionTimeoutTick() {
  if (!currentUser || !authToken || currentUser.is_admin) {
    stopSessionTimeoutMonitor();
    return;
  }
  if (!sessionPromptAt || sessionAutoLogoutInProgress) return;

  const now = Date.now();
  if (!isSessionWarningOpen) {
    // Se il dispositivo è stato in standby ben oltre i 10 minuti + 10 secondi, disconnette subito
    if (now >= sessionPromptAt + SESSION_WARNING_COUNTDOWN_MS) {
      sessionAutoLogoutInProgress = true;
      handleLogout(true);
      return;
    }
    if (now >= sessionPromptAt) {
      openSessionTimeoutWarning();
    }
  } else {
    const remaining = (sessionLogoutAt || now) - now;
    updateSessionWarningUI(remaining);
    if (remaining <= 0) {
      sessionAutoLogoutInProgress = true;
      handleLogout(true);
    }
  }
}

function startSessionTimeoutMonitor(resetDeadline = true) {
  stopSessionTimeoutMonitor();
  sessionAutoLogoutInProgress = false;

  // L'account amministratore resta sempre connesso (nessun timer di logout)
  if (!currentUser || currentUser.is_admin) {
    localStorage.removeItem('fl_session_prompt_at');
    return;
  }

  const now = Date.now();
  if (resetDeadline) {
    sessionPromptAt = now + SESSION_TIMEOUT_DURATION_MS;
    localStorage.setItem('fl_session_prompt_at', String(sessionPromptAt));
  } else {
    const saved = parseInt(localStorage.getItem('fl_session_prompt_at') || '0', 10);
    if (saved && saved > 0) {
      sessionPromptAt = saved;
    } else {
      sessionPromptAt = now + SESSION_TIMEOUT_DURATION_MS;
      localStorage.setItem('fl_session_prompt_at', String(sessionPromptAt));
    }
  }

  // Controllo immediato (utile al risveglio o refresh pagina) e poi ogni 250ms per countdown fluido
  checkSessionTimeoutTick();
  if (currentUser && !currentUser.is_admin && !sessionAutoLogoutInProgress) {
    sessionMonitorInterval = setInterval(checkSessionTimeoutTick, 250);
  }
}

async function confirmStayLoggedIn() {
  if (!currentUser || currentUser.is_admin) {
    closeModal('modal-session-timeout');
    return;
  }
  isSessionWarningOpen = false;
  sessionLogoutAt = null;
  closeModal('modal-session-timeout');
  try {
    await authFetch('/api/auth/keep-alive', { method: 'POST' });
  } catch (e) {
    // Se il token era già scaduto lato server, authFetch ha già gestito il 401
    return;
  }
  startSessionTimeoutMonitor(true);
  showToast('Sessione confermata e rinnovata per altri 10 minuti.', 'success');
}

function logoutFromTimeoutModal() {
  closeModal('modal-session-timeout');
  handleLogout(false);
}

// Verifica immediata quando il tablet/browser torna attivo dallo standby
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && currentUser && !currentUser.is_admin) {
    checkSessionTimeoutTick();
  }
});
window.addEventListener('focus', () => {
  if (currentUser && !currentUser.is_admin) {
    checkSessionTimeoutTick();
  }
});

// ==========================================
// 4. AUTENTICAZIONE E GESTIONE SCHERMATE
// ==========================================
function hideAllScreens() {
  document.getElementById('screen-login').classList.add('hidden');
  document.getElementById('screen-choose-venue').classList.add('hidden');
  document.getElementById('screen-choose-section').classList.add('hidden');
  document.getElementById('screen-main-app').classList.add('hidden');
}

function showLoginScreen() {
  stopSessionTimeoutMonitor();
  hideAllScreens();
  const privModal = document.getElementById('modal-privacy-consent');
  if (privModal) {
    privModal.classList.add('hidden');
    privModal.style.display = 'none';
  }
  document.getElementById('screen-login').classList.remove('hidden');
  document.getElementById('login-username').value = '';
  const pwInput = document.getElementById('login-password');
  if (pwInput) {
    pwInput.value = '';
    pwInput.classList.add('login-pw-masked');
    pwInput.type = 'text';
  }
  document.getElementById('login-error-msg').classList.add('hidden');
  lucide.createIcons();
}

function handleLoginInputKeydown(event) {
  if (event && event.key === 'Enter') {
    event.preventDefault();
    handleLoginSubmit(event);
  }
}

function toggleLoginPasswordVisibility() {
  const pwInput = document.getElementById('login-password');
  if (!pwInput) return;
  pwInput.classList.toggle('login-pw-masked');
}

async function handleLoginSubmit(event) {
  if (event && event.preventDefault) event.preventDefault();
  const usernameEl = document.getElementById('login-username');
  const passwordEl = document.getElementById('login-password');
  const username = (usernameEl ? usernameEl.value : '').trim();
  const password = passwordEl ? passwordEl.value : '';
  const errBox = document.getElementById('login-error-msg');
  const btn = document.getElementById('btn-login-submit');

  if (!username || !password) {
    errBox.textContent = 'Inserisci nome utente e password per accedere.';
    errBox.classList.remove('hidden');
    return;
  }

  errBox.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Verifica in corso...';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();

    if (!res.ok) {
      errBox.textContent = data.detail || 'Credenziali non valide. Riprova.';
      errBox.classList.remove('hidden');
      return;
    }

    // Svuota subito i campi login prima del cambio vista per non attivare prompt del browser
    if (usernameEl) usernameEl.value = '';
    if (passwordEl) {
      passwordEl.value = '';
      passwordEl.classList.add('login-pw-masked');
    }

    authToken = data.session_token;
    localStorage.setItem('fl_auth_token', authToken);
    currentUser = data.user;

    startSessionTimeoutMonitor(true);
    if (currentUser && !currentUser.is_admin && !currentUser.privacy_accepted) {
      await openPrivacyConsentModal();
      return;
    }

    showToast(`Benvenuto, ${currentUser.full_name || currentUser.username}!`);
    navigateToChooseVenue();
  } catch (err) {
    errBox.textContent = 'Errore di connessione al server.';
    errBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<span>Accedi alla Suite</span><i data-lucide="arrow-right" class="w-4 h-4"></i>';
    if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  }
}

// ----------------------------------------------------
// INFORMATIVA PRIVACY AL PRIMO ACCESSO (GDPR)
// ----------------------------------------------------
let cachedPrivacyPolicy = null;

async function fetchPrivacyPolicyData() {
  if (cachedPrivacyPolicy) return cachedPrivacyPolicy;
  const res = await fetch('/api/auth/privacy-policy');
  if (!res.ok) throw new Error('Impossibile caricare l\'informativa sulla privacy.');
  cachedPrivacyPolicy = await res.json();
  return cachedPrivacyPolicy;
}

async function openPrivacyConsentModal() {
  hideAllScreens();
  const modal = document.getElementById('modal-privacy-consent');
  if (!modal) return;

  const userLabel = document.getElementById('privacy-consent-user-label');
  if (userLabel && currentUser) {
    userLabel.textContent = `${currentUser.full_name || currentUser.username} (@${currentUser.username})`;
  }
  const chk = document.getElementById('chk-accept-privacy');
  if (chk) chk.checked = false;
  const errEl = document.getElementById('privacy-consent-error');
  if (errEl) {
    errEl.textContent = '';
    errEl.classList.add('hidden');
  }
  updatePrivacyConfirmButton();

  modal.classList.remove('hidden');
  modal.style.display = 'flex';
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();

  try {
    const policy = await fetchPrivacyPolicyData();
    const titleEl = document.getElementById('privacy-consent-title');
    const verEl = document.getElementById('privacy-consent-version');
    const textEl = document.getElementById('privacy-consent-text');
    const declEl = document.getElementById('privacy-consent-declaration');
    if (titleEl && policy.title) titleEl.textContent = policy.title;
    if (verEl && policy.version) verEl.textContent = policy.version;
    if (textEl && policy.text) textEl.textContent = policy.text;
    if (declEl && policy.declaration) declEl.textContent = policy.declaration;
  } catch (err) {
    const textEl = document.getElementById('privacy-consent-text');
    if (textEl) textEl.textContent = 'Errore nel caricamento del testo informativa. Riprova a ricaricare la pagina.';
  }
}

function updatePrivacyConfirmButton() {
  const chk = document.getElementById('chk-accept-privacy');
  const btn = document.getElementById('btn-confirm-privacy');
  if (btn) {
    btn.disabled = !(chk && chk.checked);
  }
}

async function submitPrivacyAcceptance() {
  const chk = document.getElementById('chk-accept-privacy');
  const errEl = document.getElementById('privacy-consent-error');
  const btn = document.getElementById('btn-confirm-privacy');

  if (!chk || !chk.checked) {
    if (errEl) {
      errEl.textContent = 'Devi spuntare la casella di conferma sull\'informativa privacy per procedere.';
      errEl.classList.remove('hidden');
    }
    return;
  }

  if (errEl) errEl.classList.add('hidden');
  if (btn) btn.disabled = true;

  try {
    const res = await authFetch('/api/auth/accept-privacy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accepted: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || 'Impossibile salvare la conferma privacy.');
    }

    if (currentUser) {
      currentUser.privacy_accepted = true;
      currentUser.privacy_accepted_at = data.privacy_accepted_at;
      currentUser.privacy_version = data.privacy_version;
    }

    const modal = document.getElementById('modal-privacy-consent');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }

    showToast('Informativa sulla privacy confermata e archiviata. Benvenuto!', 'success');
    navigateToChooseVenue();
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || 'Errore durante la registrazione della conferma privacy.';
      errEl.classList.remove('hidden');
    }
    updatePrivacyConfirmButton();
  }
}

async function handleLogout(isAutoTimeout = false) {
  stopSessionTimeoutMonitor();
  if (typeof releaseClabelConnectionSoft === 'function') {
    releaseClabelConnectionSoft();
  }
  if (alertsPollingTimer) {
    clearInterval(alertsPollingTimer);
    alertsPollingTimer = null;
  }

  const tokenToRevoke = authToken;
  authToken = null;
  localStorage.removeItem('fl_auth_token');
  localStorage.removeItem('fl_session_prompt_at');
  currentUser = null;
  activeVenueId = null;
  activeSection = null;
  sessionAutoLogoutInProgress = false;

  if (tokenToRevoke) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${tokenToRevoke}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ reason: isAutoTimeout === true ? 'TIMEOUT_10MIN' : 'MANUALE' })
      });
    } catch (e) {
      // Ignora errori di rete su logout
    }
  }

  // Chiude eventuali modali rimaste aperte
  document.querySelectorAll('[id^="modal-"]').forEach(m => {
    m.classList.add('hidden');
    m.style.display = 'none';
  });

  showLoginScreen();
  if (isAutoTimeout === true) {
    showToast('Logout automatico effettuato dopo 10 minuti senza conferma.', 'info');
  } else {
    showToast('Disconnessione effettuata con successo.');
  }
}

// 4.2 Schermata Scegli il Locale
function navigateToChooseVenue() {
  if (!currentUser) {
    showLoginScreen();
    return;
  }
  if (!currentUser.is_admin && !currentUser.privacy_accepted) {
    openPrivacyConsentModal();
    return;
  }

  hideAllScreens();
  document.getElementById('screen-choose-venue').classList.remove('hidden');

  const userBadge = document.getElementById('venue-user-name');
  if (userBadge) {
    userBadge.textContent = `${currentUser.full_name || currentUser.username} ${currentUser.is_admin ? '(Admin)' : ''}`;
  }

  const container = document.getElementById('venue-buttons-container');
  container.innerHTML = '';

  const authSedi = currentUser.authorized_sedi || [];

  if (authSedi.length === 0 && !currentUser.is_admin) {
    container.innerHTML = `
      <div class="col-span-full p-8 bg-white rounded-2xl border border-rose-200 text-center">
        <i data-lucide="shield-alert" class="w-12 h-12 text-rose-500 mx-auto mb-3"></i>
        <h3 class="text-base font-bold text-slate-800">Nessun locale autorizzato</h3>
        <p class="text-xs text-slate-500 mt-1">Il tuo account non ha permessi attivi per alcun locale. Rivolgiti all'amministratore.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  // Definizioni locali
  const venues = [
    {
      id: 1,
      name: 'Krügel – Lavis',
      address: 'Via Nazionale, Lavis (TN) 38015',
      piva: '02562290227',
      icon: 'pizza',
      color: 'amber',
      borderClass: 'border-amber-300 hover:border-amber-500 bg-gradient-to-br from-white to-amber-50/50',
      badgeClass: 'badge-krugel',
      desc: 'Ristorante Pizzeria Krügel • Specialità gastronomiche e birreria'
    },
    {
      id: 2,
      name: 'Cafè L’Incontro – Pergine',
      address: 'Via Tamarisi 2, Pergine Valsugana (TN) 38057',
      piva: '02562290227',
      icon: 'coffee',
      color: 'emerald',
      borderClass: 'border-emerald-300 hover:border-emerald-500 bg-gradient-to-br from-white to-emerald-50/50',
      badgeClass: 'badge-incontro',
      desc: 'Cafè L’Incontro • Caffetteria, bar e ristorazione veloce'
    }
  ];

  venues.forEach(v => {
    const isAuthorized = currentUser.is_admin || authSedi.includes(v.id);
    if (!isAuthorized) return; // Mostra solo i locali autorizzati per quell'account

    const card = document.createElement('div');
    card.className = `p-6 rounded-2xl border-2 ${v.borderClass} shadow-md hover:shadow-xl transition-all cursor-pointer flex flex-col justify-between group`;
    card.onclick = () => selectVenue(v.id);

    const accentText = v.id === 1 ? 'text-amber-700' : 'text-emerald-700';
    const hoverTitle = v.id === 1 ? 'group-hover:text-amber-700' : 'group-hover:text-emerald-700';

    card.innerHTML = `
      <div>
        <div class="flex items-center justify-between mb-4">
          <span class="px-2.5 py-1 rounded-md text-xs font-bold ${v.badgeClass}">Sede ${v.id}</span>
          <i data-lucide="arrow-right" class="w-5 h-5 text-slate-400 group-hover:translate-x-1.5 transition-transform"></i>
        </div>
        <h3 class="text-xl font-black text-slate-900 ${hoverTitle} transition-colors">${v.name}</h3>
        <p class="text-xs text-slate-600 mt-2 font-medium flex items-center space-x-1">
          <i data-lucide="map-pin" class="w-3.5 h-3.5 text-slate-400 flex-shrink-0"></i>
          <span>${v.address}</span>
        </p>
        <p class="text-[11px] text-slate-400 mt-1 font-mono">P.IVA: ${v.piva}</p>
        <p class="text-xs text-slate-500 mt-3 pt-3 border-t border-slate-100">${v.desc}</p>
      </div>
      <div class="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-slate-800">
        <span>Seleziona questo locale</span>
        <span class="${accentText}">Entra &rarr;</span>
      </div>
    `;
    container.appendChild(card);
  });

  lucide.createIcons();
}

function selectVenue(venueId) {
  activeVenueId = venueId;
  navigateToChooseSection();
}

// 4.3 Schermata Scegli la Sezione
function navigateToChooseSection() {
  if (!currentUser || !activeVenueId) {
    navigateToChooseVenue();
    return;
  }

  hideAllScreens();
  document.getElementById('screen-choose-section').classList.remove('hidden');

  // Aggiorna badge locale attivo
  const venueBadge = document.getElementById('section-venue-badge');
  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  if (venueBadge) {
    venueBadge.textContent = venueName;
    venueBadge.className = activeVenueId === 1 ? 'px-2.5 py-1 rounded-md text-sm font-bold badge-krugel' : 'px-2.5 py-1 rounded-md text-sm font-bold badge-incontro';
  }

  // Mostra pulsante cambia locale se ha accesso a entrambi
  const btnChangeVenue = document.getElementById('btn-change-venue-from-section');
  if (btnChangeVenue) {
    const hasMultipleVenues = currentUser.is_admin || (currentUser.authorized_sedi && currentUser.authorized_sedi.length > 1);
    if (hasMultipleVenues) btnChangeVenue.classList.remove('hidden');
    else btnChangeVenue.classList.add('hidden');
  }

  // Verifica permessi per mostrare le due schede (Fatture e prezzi vs HACCP)
  const cardInvoices = document.getElementById('card-section-invoices');
  const cardHaccp = document.getElementById('card-section-haccp');

  const hasInvoices = currentUser.is_admin || userHasAnyPermission([
    'fatture.view', 'fatture.view_best_period', 'fatture.import', 'fatture.assign', 'fatture.products'
  ], activeVenueId);

  const hasHaccp = currentUser.is_admin || userHasAnyPermission([
    ...KITCHEN_HACCP_PERMS,
    ...BAR_HACCP_PERMS,
    ...PIZZERIA_HACCP_PERMS,
    'haccp.temp.bulk_record',
    'haccp.bar.temp.bulk_record'
  ], activeVenueId);

  if (cardInvoices) {
    if (hasInvoices) cardInvoices.classList.remove('hidden');
    else cardInvoices.classList.add('hidden');
  }

  if (cardHaccp) {
    if (hasHaccp) cardHaccp.classList.remove('hidden');
    else cardHaccp.classList.add('hidden');
  }

  lucide.createIcons();
}

function enterSection(sectionName) {
  activeSection = sectionName;
  hideAllScreens();
  document.getElementById('screen-main-app').classList.remove('hidden');

  // Aggiorna intestazione
  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  document.getElementById('active-venue-name-header').textContent = venueName;

  const sectionLabel = sectionName === 'invoices' ? 'Sezione: Fatture e prezzi' : 'Sezione: Autocontrollo HACCP OK';
  const sectionLabelEl = document.getElementById('active-section-name-header');
  sectionLabelEl.textContent = sectionLabel;
  sectionLabelEl.className = sectionName === 'invoices' ? 'text-xs font-semibold text-[#F5C542] truncate' : 'text-xs font-semibold text-emerald-400 truncate';

  // Pulsante Cambia Locale visibile per chi accede a entrambi
  const btnChangeVenue = document.getElementById('btn-change-venue-header');
  const hasMultipleVenues = currentUser.is_admin || (currentUser.authorized_sedi && currentUser.authorized_sedi.length > 1);
  if (hasMultipleVenues) btnChangeVenue.classList.remove('hidden');
  else btnChangeVenue.classList.add('hidden');

  // Pulsanti Gestione Utenti e Log Accessi riservati all'amministratore
  const btnManageUsers = document.getElementById('btn-manage-users-header');
  if (btnManageUsers) {
    if (currentUser.is_admin) btnManageUsers.classList.remove('hidden');
    else btnManageUsers.classList.add('hidden');
  }
  const btnAccessLogs = document.getElementById('btn-access-logs-header');
  if (btnAccessLogs) {
    if (currentUser.is_admin) btnAccessLogs.classList.remove('hidden');
    else btnAccessLogs.classList.add('hidden');
  }

  // Nasconde i vecchi nav tabs a scorrimento
  const navInv = document.getElementById('nav-tabs-invoices');
  if (navInv) navInv.classList.add('hidden');
  const navHaccp = document.getElementById('nav-tabs-haccp');
  if (navHaccp) navHaccp.classList.add('hidden');

  if (sectionName === 'invoices') {
    document.getElementById('section-invoices-content').classList.remove('hidden');
    document.getElementById('section-haccp-content').classList.add('hidden');

    const seePrices = canUserSeeInvoicePrices();
    const subEl = document.getElementById('invoices-subtitle-text');
    if (subEl) {
      subEl.innerHTML = seePrices
        ? `Prezzi e quantitativi estratti automaticamente dai file XML per <span id="invoices-venue-label" class="font-bold text-slate-800">${escapeHtml(venueName)}</span>`
        : `Elenco fornitori e periodo con prezzo più basso (senza prezzi) per <span id="invoices-venue-label" class="font-bold text-slate-800">${escapeHtml(venueName)}</span>`;
    } else {
      const vl = document.getElementById('invoices-venue-label');
      if (vl) vl.textContent = venueName;
    }

    const btnDocsMode = document.getElementById('btn-inv-mode-documents');
    if (btnDocsMode) {
      btnDocsMode.classList.toggle('hidden', !seePrices);
    }

    // Controlla permessi per bottoni fatture
    const btnUpload = document.getElementById('btn-open-upload-modal');
    if (btnUpload) {
      if (userHasPermission('fatture.import')) btnUpload.classList.remove('hidden');
      else btnUpload.classList.add('hidden');
    }

    const btnDemo = document.getElementById('btn-load-demo');
    if (btnDemo) {
      btnDemo.classList.add('hidden');
    }

    openInvoicesView('suppliers');
  } else {
    document.getElementById('section-invoices-content').classList.add('hidden');
    document.getElementById('section-haccp-content').classList.remove('hidden');

    if (alertsPollingTimer) clearInterval(alertsPollingTimer);
    alertsPollingTimer = setInterval(loadHaccpAlerts, 30000);

    updateAdminPdfButtonsVisibility();
    backToHaccpMacroHub();
  }

  lucide.createIcons();
}

const KITCHEN_HACCP_PERMS = [
  'haccp.labels.view', 'haccp.labels.create', 'haccp.labels.print',
  'haccp.temp.view', 'haccp.temp.record', 'haccp.temp.manage',
  'haccp.oil.view', 'haccp.oil.record', 'haccp.oil.manage',
  'haccp.hood.view', 'haccp.hood.record',
  'haccp.cleaning.walls.view', 'haccp.cleaning.walls.record',
  'haccp.cleaning.windows.view', 'haccp.cleaning.windows.record',
  'haccp.cleaning.warehouse.view', 'haccp.cleaning.warehouse.record',
  'haccp.cleaning.pantry.view', 'haccp.cleaning.pantry.record',
  'haccp.pests.view', 'haccp.pests.record',
  'haccp.furniture.view', 'haccp.furniture.record', 'haccp.furniture.manage'
];

const BAR_HACCP_PERMS = [
  'haccp.bar.cleaning.view', 'haccp.bar.cleaning.record', 'haccp.bar.cleaning.manage',
  'haccp.bar.furniture.view', 'haccp.bar.furniture.record', 'haccp.bar.furniture.manage',
  'haccp.bar.temp.view', 'haccp.bar.temp.record', 'haccp.bar.temp.manage'
];

const PIZZERIA_HACCP_PERMS = [
  'haccp.pizzeria.labels.view', 'haccp.pizzeria.labels.create', 'haccp.pizzeria.labels.print',
  'haccp.pizzeria.furniture.view', 'haccp.pizzeria.furniture.record', 'haccp.pizzeria.furniture.manage'
];

let activeLabelsArea = 'cucina'; // 'cucina' | 'pizzeria'

function userHasLabelsPermission(action, area = activeLabelsArea) {
  const perm = area === 'pizzeria' ? `haccp.pizzeria.labels.${action}` : `haccp.labels.${action}`;
  return userHasPermission(perm);
}

const ALL_HACCP_TABS = [
  'labels', 'temp', 'oil', 'hood',
  'cleaning_walls', 'cleaning_windows', 'cleaning_warehouse', 'cleaning_pantry',
  'pests', 'furniture', 'bar_cleaning', 'bar_furniture', 'bar_temp',
  'pizzeria_furniture'
];

/**
 * Gestione navigazione Macro-Hub (Cucina, Bar, Pizzeria) e Hub interni per HACCP
 */
function hideAllHaccpViews() {
  const macroHub = document.getElementById('haccp-macro-hub-view');
  if (macroHub) macroHub.classList.add('hidden');
  const cucinaHub = document.getElementById('haccp-hub-view');
  if (cucinaHub) cucinaHub.classList.add('hidden');
  const barHub = document.getElementById('haccp-bar-hub-view');
  if (barHub) barHub.classList.add('hidden');
  const pizzeriaHub = document.getElementById('haccp-pizzeria-hub-view');
  if (pizzeriaHub) pizzeriaHub.classList.add('hidden');

  ALL_HACCP_TABS.forEach(t => {
    const view = document.getElementById(`haccp-subview-${t}`);
    if (view) view.classList.add('hidden');
  });
}

function backToHaccpMacroHub() {
  currentHaccpTab = null;
  hideAllHaccpViews();

  const macroHub = document.getElementById('haccp-macro-hub-view');
  if (macroHub) macroHub.classList.remove('hidden');

  updateHaccpMacroHubPermissions();
  loadHaccpAlerts();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function updateHaccpMacroHubPermissions() {
  const canCucina = !currentUser || currentUser.is_admin || userHasAnyPermission([...KITCHEN_HACCP_PERMS, 'haccp.temp.bulk_record']);
  const canBar = !currentUser || currentUser.is_admin || userHasAnyPermission([...BAR_HACCP_PERMS, 'haccp.bar.temp.bulk_record']);
  const canPizzeria = !currentUser || currentUser.is_admin || userHasAnyPermission(PIZZERIA_HACCP_PERMS);

  const cardCucina = document.getElementById('haccp-macro-card-cucina');
  const cardBar = document.getElementById('haccp-macro-card-bar');
  const cardPizzeria = document.getElementById('haccp-macro-card-pizzeria');
  if (cardCucina) {
    if (canCucina) cardCucina.classList.remove('hidden');
    else cardCucina.classList.add('hidden');
  }
  if (cardBar) {
    if (canBar) cardBar.classList.remove('hidden');
    else cardBar.classList.add('hidden');
  }
  if (cardPizzeria) {
    if (canPizzeria) cardPizzeria.classList.remove('hidden');
    else cardPizzeria.classList.add('hidden');
  }
}

function openHaccpMacro(area) {
  if (area === 'bar') {
    backToHaccpBarHub();
  } else if (area === 'pizzeria') {
    backToHaccpPizzeriaHub();
  } else {
    backToHaccpHub();
  }
}

function backFromLabelsView() {
  if (activeLabelsArea === 'pizzeria') {
    backToHaccpPizzeriaHub();
  } else {
    backToHaccpHub();
  }
}

function openHaccpFunction(tab) {
  hideAllHaccpViews();
  switchHaccpTab(tab);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function backToHaccpHub() {
  currentHaccpTab = null;
  hideAllHaccpViews();

  const hub = document.getElementById('haccp-hub-view');
  if (hub) hub.classList.remove('hidden');

  updateHaccpHubCardPermissions();
  loadHaccpAlerts();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function backToHaccpBarHub() {
  currentHaccpTab = null;
  hideAllHaccpViews();

  const barHub = document.getElementById('haccp-bar-hub-view');
  if (barHub) barHub.classList.remove('hidden');

  updateHaccpBarHubCardPermissions();
  loadHaccpAlerts();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function backToHaccpPizzeriaHub() {
  currentHaccpTab = null;
  hideAllHaccpViews();

  const pizzeriaHub = document.getElementById('haccp-pizzeria-hub-view');
  if (pizzeriaHub) pizzeriaHub.classList.remove('hidden');

  updateHaccpPizzeriaHubCardPermissions();
  loadHaccpAlerts();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function updateHaccpPizzeriaHubCardPermissions() {
  const permMap = {
    'haccp-card-pizzeria_labels': ['haccp.pizzeria.labels.view', 'haccp.pizzeria.labels.create', 'haccp.pizzeria.labels.print'],
    'haccp-card-pizzeria_furniture': ['haccp.pizzeria.furniture.view', 'haccp.pizzeria.furniture.record', 'haccp.pizzeria.furniture.manage'],
  };
  Object.keys(permMap).forEach(cardId => {
    const el = document.getElementById(cardId);
    if (el) {
      const allowed = !currentUser || currentUser.is_admin || userHasAnyPermission(permMap[cardId]);
      if (allowed) el.classList.remove('hidden');
      else el.classList.add('hidden');
    }
  });
}

function updateHaccpHubCardPermissions() {
  const permMap = {
    'haccp-card-labels': ['haccp.labels.view', 'haccp.labels.create', 'haccp.labels.print'],
    'haccp-card-temp': ['haccp.temp.view', 'haccp.temp.record', 'haccp.temp.bulk_record', 'haccp.temp.manage'],
    'haccp-card-oil': ['haccp.oil.view', 'haccp.oil.record', 'haccp.oil.manage'],
    'haccp-card-hood': ['haccp.hood.view', 'haccp.hood.record'],
    'haccp-card-cleaning_walls': ['haccp.cleaning.walls.view', 'haccp.cleaning.walls.record'],
    'haccp-card-cleaning_windows': ['haccp.cleaning.windows.view', 'haccp.cleaning.windows.record'],
    'haccp-card-cleaning_warehouse': ['haccp.cleaning.warehouse.view', 'haccp.cleaning.warehouse.record'],
    'haccp-card-cleaning_pantry': ['haccp.cleaning.pantry.view', 'haccp.cleaning.pantry.record'],
    'haccp-card-pests': ['haccp.pests.view', 'haccp.pests.record'],
    'haccp-card-furniture': ['haccp.furniture.view', 'haccp.furniture.record', 'haccp.furniture.manage'],
  };
  Object.keys(permMap).forEach(cardId => {
    const el = document.getElementById(cardId);
    if (el) {
      const allowed = !currentUser || currentUser.is_admin || userHasAnyPermission(permMap[cardId]);
      if (allowed) el.classList.remove('hidden');
      else el.classList.add('hidden');
    }
  });
}

function updateHaccpBarHubCardPermissions() {
  const permMap = {
    'haccp-card-bar_temp': ['haccp.bar.temp.view', 'haccp.bar.temp.record', 'haccp.bar.temp.bulk_record', 'haccp.bar.temp.manage'],
    'haccp-card-bar_cleaning': ['haccp.bar.cleaning.view', 'haccp.bar.cleaning.record', 'haccp.bar.cleaning.manage'],
    'haccp-card-bar_furniture': ['haccp.bar.furniture.view', 'haccp.bar.furniture.record', 'haccp.bar.furniture.manage'],
  };
  Object.keys(permMap).forEach(cardId => {
    const el = document.getElementById(cardId);
    if (el) {
      const allowed = !currentUser || currentUser.is_admin || userHasAnyPermission(permMap[cardId]);
      if (allowed) el.classList.remove('hidden');
      else el.classList.add('hidden');
    }
  });
}

/**
 * Navigazione Sezione Fatture semplificata: Elenco Fornitori -> Prodotti Fornitore | Fatture Caricate
 */
let currentInvoicesView = 'suppliers'; // 'suppliers' | 'supplier-products' | 'documents'
let selectedSupplierKey = null;
let cachedSupplierProducts = [];

function formatUnitPrice(val) {
  const num = Number(val || 0);
  const abs = Math.abs(num);
  const decimals = (abs > 0 && abs < 1 && Math.round(abs * 100) !== abs * 100) ? 4 : 2;
  return new Intl.NumberFormat('it-IT', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: decimals
  }).format(num);
}

function canUserSeeInvoicePrices() {
  return Boolean(currentUser && (currentUser.is_admin || userHasPermission('fatture.view')));
}

function openInvoicesView(viewName) {
  if (viewName === 'documents' && !canUserSeeInvoicePrices()) {
    viewName = 'suppliers';
  }
  currentInvoicesView = viewName;
  currentInvoicesTab = viewName;
  if (alertsPollingTimer) { clearInterval(alertsPollingTimer); alertsPollingTimer = null; }

  const vSuppliers = document.getElementById('invoices-view-suppliers');
  const vProd = document.getElementById('invoices-view-supplier-products');
  const vDocs = document.getElementById('invoices-view-documents');
  if (vSuppliers) vSuppliers.classList.toggle('hidden', viewName !== 'suppliers');
  if (vProd) vProd.classList.toggle('hidden', viewName !== 'supplier-products');
  if (vDocs) vDocs.classList.toggle('hidden', viewName !== 'documents');

  const btnSup = document.getElementById('btn-inv-mode-suppliers');
  const btnDoc = document.getElementById('btn-inv-mode-documents');
  const isSupActive = (viewName === 'suppliers' || viewName === 'supplier-products');
  if (btnSup) {
    btnSup.className = isSupActive
      ? 'px-3.5 py-2 text-xs font-bold rounded-lg bg-[#0B0C10] text-[#F5C542] shadow-xs flex items-center space-x-1.5 transition-all cursor-pointer'
      : 'px-3.5 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 flex items-center space-x-1.5 transition-all cursor-pointer';
  }
  if (btnDoc) {
    btnDoc.className = !isSupActive
      ? 'px-3.5 py-2 text-xs font-bold rounded-lg bg-[#0B0C10] text-[#F5C542] shadow-xs flex items-center space-x-1.5 transition-all cursor-pointer'
      : 'px-3.5 py-2 text-xs font-semibold rounded-lg text-slate-600 hover:text-slate-900 flex items-center space-x-1.5 transition-all cursor-pointer';
  }

  if (viewName === 'suppliers') {
    loadSuppliersList();
  } else if (viewName === 'supplier-products') {
    loadSelectedSupplierProducts();
  } else if (viewName === 'documents') {
    loadInvoices();
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function backToSuppliersList() {
  selectedSupplierKey = null;
  const exBox = document.getElementById('supplier-excluded-lines-box');
  if (exBox) exBox.classList.add('hidden');
  openInvoicesView('suppliers');
}

function openSupplierProducts(supplierKey) {
  selectedSupplierKey = supplierKey;
  const sSearch = document.getElementById('supplier-products-search');
  if (sSearch) sSearch.value = '';
  const supFrom = document.getElementById('suppliers-date-from');
  const supTo = document.getElementById('suppliers-date-to');
  const pFrom = document.getElementById('supplier-products-date-from');
  const pTo = document.getElementById('supplier-products-date-to');
  if (pFrom && supFrom) pFrom.value = supFrom.value;
  if (pTo && supTo) pTo.value = supTo.value;
  const exBox = document.getElementById('supplier-excluded-lines-box');
  if (exBox) exBox.classList.add('hidden');
  openInvoicesView('supplier-products');
}

function resetSuppliersFilters() {
  const s = document.getElementById('suppliers-search-input');
  const f = document.getElementById('suppliers-date-from');
  const t = document.getElementById('suppliers-date-to');
  if (s) s.value = '';
  if (f) f.value = '';
  if (t) t.value = '';
  loadSuppliersList();
}

function resetSupplierProductsFilters() {
  const s = document.getElementById('supplier-products-search');
  const f = document.getElementById('supplier-products-date-from');
  const t = document.getElementById('supplier-products-date-to');
  if (s) s.value = '';
  if (f) f.value = '';
  if (t) t.value = '';
  loadSelectedSupplierProducts();
}

async function loadSuppliersList() {
  const container = document.getElementById('suppliers-list-container');
  if (!container) return;

  const search = (document.getElementById('suppliers-search-input')?.value || '').trim();
  const dateFrom = document.getElementById('suppliers-date-from')?.value || '';
  const dateTo = document.getElementById('suppliers-date-to')?.value || '';

  let url = `/api/invoices/suppliers?`;
  if (activeVenueId) url += `sede_id=${activeVenueId}&`;
  if (search) url += `search=${encodeURIComponent(search)}&`;
  if (dateFrom) url += `date_from=${encodeURIComponent(dateFrom)}&`;
  if (dateTo) url += `date_to=${encodeURIComponent(dateTo)}&`;

  container.innerHTML = `<div class="col-span-full py-10 text-center text-slate-400 text-xs">Caricamento elenco fornitori...</div>`;

  try {
    const res = await authFetch(url);
    const data = await res.json();

    const kpiSup = document.getElementById('suppliers-kpi-count');
    const kpiProd = document.getElementById('suppliers-kpi-products');
    const kpiInv = document.getElementById('suppliers-kpi-invoices');
    const navCount = document.getElementById('nav-count-invoices');
    if (kpiSup) kpiSup.textContent = data.total_suppliers ?? 0;
    if (kpiProd) kpiProd.textContent = data.total_products ?? 0;
    if (kpiInv) kpiInv.textContent = data.total_invoices ?? 0;
    if (navCount) navCount.textContent = data.total_invoices ?? 0;

    const suppliers = data.suppliers || [];
    if (suppliers.length === 0) {
      const canImport = userHasPermission('fatture.import');
      container.innerHTML = `
        <div class="col-span-full bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
          <div class="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
            <i data-lucide="truck" class="w-6 h-6"></i>
          </div>
          <div>
            <p class="font-bold text-slate-800 text-sm">Nessun fornitore trovato</p>
            <p class="text-xs text-slate-500 mt-1">Carica le fatture elettroniche XML o ZIP per visualizzare automaticamente i fornitori e i prezzi dei prodotti.</p>
          </div>
          ${canImport ? `
            <button type="button" onclick="openUploadModal()" class="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-black rounded-xl btn-brand-gold shadow-sm cursor-pointer">
              <i data-lucide="upload" class="w-4 h-4"></i>
              <span>Importa XML / ZIP</span>
            </button>
          ` : ''}
        </div>
      `;
      lucide.createIcons();
      return;
    }

    const canDeleteSupplier = currentUser && (currentUser.is_admin || userHasPermission('fatture.import') || userHasPermission('fatture.assign'));

    container.innerHTML = '';
    suppliers.forEach(sup => {
      const card = document.createElement('div');
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.onclick = () => openSupplierProducts(sup.supplier_key);
      card.className = 'text-left bg-white p-4 rounded-2xl border-2 border-slate-200 hover:border-amber-400 hover:shadow-md transition-all cursor-pointer group flex flex-col justify-between';
      card.innerHTML = `
        <div class="w-full">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <h3 class="font-black text-slate-900 group-hover:text-amber-700 text-sm leading-snug break-words">${escapeHtml(sup.denominazione)}</h3>
              <p class="text-[11px] text-slate-400 font-mono mt-0.5">${sup.piva ? `P.IVA ${escapeHtml(sup.piva)}` : 'P.IVA n.d.'}</p>
            </div>
            <div class="w-8 h-8 rounded-lg bg-amber-50 text-amber-600 group-hover:bg-[#0B0C10] group-hover:text-[#F5C542] flex items-center justify-center flex-shrink-0 transition-colors">
              <i data-lucide="chevron-right" class="w-4 h-4"></i>
            </div>
          </div>
          <div class="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span class="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
              ${sup.num_prodotti} ${sup.num_prodotti === 1 ? 'prodotto' : 'prodotti'}
            </span>
            <span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 font-semibold">
              ${sup.num_fatture} ${sup.num_fatture === 1 ? 'fattura' : 'fatture'}
            </span>
          </div>
        </div>
        <div class="mt-3 pt-2.5 border-t border-slate-100 w-full flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span class="truncate">Ultima: <strong class="font-mono text-slate-700">${sup.ultima_fattura_data ? formatDisplayDate(sup.ultima_fattura_data) : '--'}</strong></span>
          <div class="flex items-center space-x-2 flex-shrink-0">
            ${canDeleteSupplier ? `
              <button type="button" class="btn-del-supplier px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold inline-flex items-center space-x-1 transition-colors cursor-pointer" title="Elimina fornitore dalla lista">
                <i data-lucide="trash-2" class="w-3 h-3"></i>
                <span>Elimina</span>
              </button>
            ` : ''}
            <span class="font-bold text-amber-700 group-hover:underline">Prodotti →</span>
          </div>
        </div>
      `;
      if (canDeleteSupplier) {
        const delBtn = card.querySelector('.btn-del-supplier');
        if (delBtn) {
          delBtn.onclick = (e) => {
            e.stopPropagation();
            deleteSupplierFromList(sup.supplier_key, sup.denominazione, sup.num_fatture);
          };
        }
      }
      container.appendChild(card);
    });

    lucide.createIcons();
  } catch (err) {
    console.error('Errore caricamento elenco fornitori:', err);
    container.innerHTML = `<div class="col-span-full py-8 text-center text-rose-500 text-xs">Errore durante il caricamento dell'elenco fornitori.</div>`;
  }
}

let selectedSupplierMeta = null;

async function deleteSupplierFromList(supplierKey, supplierName, numFatture = 0) {
  const canDel = currentUser && (currentUser.is_admin || userHasPermission('fatture.import') || userHasPermission('fatture.assign'));
  if (!canDel) {
    showToast('Non hai il permesso di eliminare fornitori.', 'error');
    return;
  }

  const fattTxt = numFatture > 0 ? ` (${numFatture} ${numFatture === 1 ? 'fattura' : 'fatture'})` : '';
  if (!confirm(`Vuoi eliminare il fornitore "${supplierName}"${fattTxt} dalla lista?\n\nVerranno eliminate anche le relative fatture caricate per questo locale. L'operazione non è annullabile.`)) {
    return;
  }

  try {
    let url = `/api/invoices/suppliers?supplier_key=${encodeURIComponent(supplierKey)}`;
    if (activeVenueId) url += `&sede_id=${activeVenueId}`;
    const res = await authFetch(url, { method: 'DELETE' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(d.detail || 'Impossibile eliminare il fornitore.');
    }
    showToast(d.message || `Fornitore "${supplierName}" eliminato.`, 'success');
    if (selectedSupplierKey === supplierKey) {
      backToSuppliersList();
    } else {
      loadSuppliersList();
    }
  } catch (err) {
    console.error('Errore eliminazione fornitore:', err);
    showToast(err.message || 'Errore durante l\'eliminazione del fornitore.', 'error');
  }
}

function deleteCurrentSupplier() {
  if (!selectedSupplierKey) return;
  const name = selectedSupplierMeta?.denominazione || 'Fornitore';
  const numFatt = selectedSupplierMeta?.num_fatture || 0;
  deleteSupplierFromList(selectedSupplierKey, name, numFatt);
}

async function loadSelectedSupplierProducts() {
  if (!selectedSupplierKey) {
    backToSuppliersList();
    return;
  }

  const tbody = document.getElementById('supplier-products-table-body');
  if (!tbody) return;
  tbody.innerHTML = `<tr><td colspan="6" class="py-10 text-center text-slate-400 text-xs">Analisi prodotti del fornitore...</td></tr>`;

  const search = (document.getElementById('supplier-products-search')?.value || '').trim();
  const dateFrom = document.getElementById('supplier-products-date-from')?.value || '';
  const dateTo = document.getElementById('supplier-products-date-to')?.value || '';

  let url = `/api/invoices/suppliers/products?supplier_key=${encodeURIComponent(selectedSupplierKey)}`;
  if (activeVenueId) url += `&sede_id=${activeVenueId}`;
  if (search) url += `&search=${encodeURIComponent(search)}`;
  if (dateFrom) url += `&date_from=${encodeURIComponent(dateFrom)}`;
  if (dateTo) url += `&date_to=${encodeURIComponent(dateTo)}`;

  try {
    const res = await authFetch(url);
    const data = await res.json();

    const sup = data.supplier || {};
    selectedSupplierMeta = sup;
    const hidePrices = Boolean(data.hide_prices) || !canUserSeeInvoicePrices();
    const visibleColSpan = hidePrices ? 3 : 6;
    const products = data.products || [];
    const excluded = hidePrices ? [] : (data.excluded_lines || []);
    cachedSupplierProducts = products;

    // Mostra o nasconde le colonne prezzo in base al permesso dell'account
    ['th-col-price-min', 'th-col-price-avg', 'th-col-price-max'].forEach(thId => {
      const th = document.getElementById(thId);
      if (th) th.classList.toggle('hidden', hidePrices);
    });
    const tableHint = document.getElementById('supplier-products-table-hint');
    if (tableHint) {
      tableHint.innerHTML = hidePrices
        ? 'Elenco prodotti in ordine alfabetico (<strong class="text-slate-800">A → Z</strong>) — periodo migliore d\'acquisto (prezzi nascosti)'
        : 'Elenco prodotti in ordine alfabetico (<strong class="text-slate-800">A → Z</strong>) — prezzi unitari netti (esclusi trasporto, cauzioni e note)';
    }

    const nameEl = document.getElementById('supplier-detail-name');
    const metaEl = document.getElementById('supplier-detail-meta');
    const prodBadge = document.getElementById('supplier-detail-products-badge');
    const invBadge = document.getElementById('supplier-detail-invoices-badge');
    const btnExcl = document.getElementById('btn-toggle-excluded-lines');
    const btnDelCur = document.getElementById('btn-delete-current-supplier');
    if (btnDelCur) {
      const canDel = currentUser && (currentUser.is_admin || userHasPermission('fatture.import') || userHasPermission('fatture.assign'));
      btnDelCur.classList.toggle('hidden', !canDel);
    }

    if (nameEl) nameEl.textContent = sup.denominazione || 'Fornitore';
    if (metaEl) {
      if (hidePrices) {
        metaEl.textContent = sup.piva ? `P.IVA ${sup.piva} • Visualizzazione periodo migliore (senza prezzi)` : 'Visualizzazione periodo migliore (senza prezzi)';
      } else {
        metaEl.textContent = `${sup.piva ? 'P.IVA ' + sup.piva + ' • ' : ''}Totale prodotti fatturati: ${formatCurrency(sup.totale_prodotti_netto || 0)}`;
      }
    }
    if (prodBadge) prodBadge.textContent = `${products.length} ${products.length === 1 ? 'prodotto' : 'prodotti'}`;
    if (invBadge) invBadge.textContent = `${sup.num_fatture || 0} ${(sup.num_fatture || 0) === 1 ? 'fattura' : 'fatture'}`;

    if (btnExcl) {
      if (!hidePrices && excluded.length > 0) {
        btnExcl.textContent = `Righe escluse (${excluded.length})`;
        btnExcl.classList.remove('hidden');
      } else {
        btnExcl.classList.add('hidden');
      }
    }

    // Popola eventuale tabella righe escluse
    const exclBody = document.getElementById('supplier-excluded-lines-body');
    if (exclBody) {
      exclBody.innerHTML = excluded.map(ex => `
        <tr class="hover:bg-slate-100/70">
          <td class="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">${formatDisplayDate(ex.data_documento)} • N.${escapeHtml(ex.numero_documento || '')}</td>
          <td class="py-2 px-3 text-slate-700">${escapeHtml(ex.descrizione || '(vuota)')}</td>
          <td class="py-2 px-3"><span class="px-2 py-0.5 rounded bg-slate-200 text-slate-700 font-semibold text-[10px]">${escapeHtml(ex.motivo_esclusione)}</span></td>
          <td class="py-2 px-3 text-right font-mono text-slate-600">${formatCurrency(ex.prezzo_totale_netto)}</td>
        </tr>
      `).join('');
    }

    if (products.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="${visibleColSpan}" class="py-10 text-center text-slate-400 text-xs">
            Nessun prodotto trovato per questo fornitore con i filtri selezionati.
          </td>
        </tr>
      `;
      lucide.createIcons();
      return;
    }

    tbody.innerHTML = '';
    products.forEach((p, idx) => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-amber-50/40 transition-colors cursor-pointer';
      tr.onclick = () => toggleSupplierProductHistory(idx);

      const hasVariation = !hidePrices && (p.prezzo_max > p.prezzo_min + 0.0001);
      const periodLabel = p.periodo_prezzo_min || '--';
      const periodDetail = p.periodo_prezzo_min_dettaglio || '';

      tr.innerHTML = `
        <td class="py-3 px-4">
          <div class="flex items-start space-x-2">
            <i id="prod-chev-${idx}" data-lucide="chevron-right" class="w-4 h-4 text-slate-400 mt-0.5 flex-shrink-0 transition-transform"></i>
            <div class="min-w-0">
              <strong class="font-bold text-slate-900 block leading-snug">${escapeHtml(p.nome)}</strong>
              <div class="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-500">
                ${p.codice_articolo ? `<span class="font-mono">Cod: ${escapeHtml(p.codice_articolo)}</span>` : ''}
                <span>${p.num_acquisti} ${p.num_acquisti === 1 ? 'acquisto' : 'acquisti'}</span>
                ${!hidePrices ? `<span>• Totale: <strong class="font-mono text-slate-700">${formatCurrency(p.totale_speso)}</strong></span>` : ''}
              </div>
            </div>
          </div>
        </td>
        ${!hidePrices ? `
        <td class="py-3 px-4 text-right whitespace-nowrap">
          <span class="font-mono font-bold text-emerald-700 text-sm">${formatUnitPrice(p.prezzo_min)}</span>
          <span class="block text-[10px] text-slate-400">al ${escapeHtml(p.unita_misura)}</span>
        </td>` : ''}
        <td class="py-3 px-4 text-left bg-emerald-50/40 whitespace-nowrap">
          <span class="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-emerald-100/80 text-emerald-900 border border-emerald-200 font-bold text-xs">
            <i data-lucide="calendar" class="w-3 h-3 text-emerald-700"></i>
            <span>${escapeHtml(periodLabel)}</span>
          </span>
          ${periodDetail ? `<span class="block text-[10px] text-emerald-800/80 font-mono mt-0.5">${escapeHtml(periodDetail)}</span>` : ''}
        </td>
        ${!hidePrices ? `
        <td class="py-3 px-4 text-right whitespace-nowrap bg-amber-50/50">
          <span class="font-mono font-black text-amber-900 text-sm">${formatUnitPrice(p.prezzo_medio)}</span>
          <span class="block text-[10px] text-amber-700/80">media / ${escapeHtml(p.unita_misura)}</span>
        </td>
        <td class="py-3 px-4 text-right whitespace-nowrap">
          <span class="font-mono font-bold ${hasVariation ? 'text-rose-700' : 'text-slate-700'} text-sm">${formatUnitPrice(p.prezzo_max)}</span>
          <span class="block text-[10px] text-slate-400">al ${escapeHtml(p.unita_misura)}</span>
        </td>` : ''}
        <td class="py-3 px-4 text-right whitespace-nowrap">
          <span class="inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 font-mono font-black text-slate-900 text-sm">
            ${formatQty(p.quantita_totale)} ${escapeHtml(p.unita_misura)}
          </span>
        </td>
      `;
      tbody.appendChild(tr);

      // Riga espandibile con lo storico acquisti del singolo prodotto
      const histTr = document.createElement('tr');
      histTr.id = `prod-hist-row-${idx}`;
      histTr.className = 'hidden bg-slate-50/90';
      const rowsHtml = (p.storico || []).map(h => {
        const isMinRow = Boolean(h.is_min_price) || (!hidePrices && Math.abs((h.prezzo_unitario_netto || 0) - (p.prezzo_min || 0)) <= 0.0005);
        if (hidePrices) {
          return `
          <tr class="border-t border-slate-200/70 ${isMinRow ? 'bg-emerald-50/50' : ''}">
            <td class="py-1.5 px-3 font-mono text-slate-700">${formatDisplayDate(h.data_documento)}</td>
            <td class="py-1.5 px-3 font-mono text-slate-600">Fatt. ${escapeHtml(h.numero_documento || '')}</td>
            <td class="py-1.5 px-3 text-right font-mono font-semibold text-slate-800">${formatQty(h.quantita)} ${escapeHtml(h.unita_misura)}</td>
            <td class="py-1.5 px-3 text-right">
              ${isMinRow ? '<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">Periodo migliore</span>' : '<span class="text-slate-400 text-[10px]">—</span>'}
            </td>
          </tr>
          `;
        }
        return `
        <tr class="border-t border-slate-200/70 ${isMinRow && hasVariation ? 'bg-emerald-50/50' : ''}">
          <td class="py-1.5 px-3 font-mono text-slate-700">${formatDisplayDate(h.data_documento)}</td>
          <td class="py-1.5 px-3 font-mono text-slate-700">
            <button type="button" onclick="event.stopPropagation(); openInvoiceDetail(${h.documento_id})" class="text-indigo-700 hover:underline font-semibold cursor-pointer">
              Fatt. ${escapeHtml(h.numero_documento || '')}
            </button>
          </td>
          <td class="py-1.5 px-3 text-right font-mono font-semibold text-slate-800">${formatQty(h.quantita)} ${escapeHtml(h.unita_misura)}</td>
          <td class="py-1.5 px-3 text-right font-mono font-bold ${isMinRow ? 'text-emerald-700' : 'text-slate-900'}">
            ${formatUnitPrice(h.prezzo_unitario_netto)} / ${escapeHtml(h.unita_misura)}
            ${isMinRow && hasVariation ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold">MIN</span>' : ''}
          </td>
          <td class="py-1.5 px-3 text-right font-mono text-slate-600">${formatCurrency(h.prezzo_totale_netto)}</td>
        </tr>
      `;
      }).join('');

      histTr.innerHTML = `
        <td colspan="${visibleColSpan}" class="px-6 py-3">
          <div class="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table class="w-full text-left text-xs border-collapse">
              <thead>
                <tr class="bg-slate-100 text-slate-500 uppercase text-[10px]">
                  <th class="py-1.5 px-3">Data Fattura</th>
                  <th class="py-1.5 px-3">Documento</th>
                  <th class="py-1.5 px-3 text-right">Quantità</th>
                  ${hidePrices
                    ? '<th class="py-1.5 px-3 text-right">Indicazione</th>'
                    : '<th class="py-1.5 px-3 text-right">Prezzo Unit. Netto</th><th class="py-1.5 px-3 text-right">Totale Riga</th>'}
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </td>
      `;
      tbody.appendChild(histTr);
    });

    lucide.createIcons();
  } catch (err) {
    console.error('Errore caricamento prodotti fornitore:', err);
    tbody.innerHTML = `<tr><td colspan="${canUserSeeInvoicePrices() ? 6 : 3}" class="py-8 text-center text-rose-500 text-xs">Errore durante il caricamento dei prodotti del fornitore.</td></tr>`;
  }
}

function toggleSupplierProductHistory(idx) {
  const row = document.getElementById(`prod-hist-row-${idx}`);
  const chev = document.getElementById(`prod-chev-${idx}`);
  if (!row) return;
  const isHidden = row.classList.contains('hidden');
  row.classList.toggle('hidden', !isHidden);
  if (chev) {
    chev.style.transform = isHidden ? 'rotate(90deg)' : 'rotate(0deg)';
  }
}

function toggleSupplierExcludedLines() {
  const box = document.getElementById('supplier-excluded-lines-box');
  if (box) box.classList.toggle('hidden');
}

function backToInvoicesHub() {
  openInvoicesView('suppliers');
}

function openInvoicesFunction(tab) {
  if (tab === 'invoices' || tab === 'documents') openInvoicesView('documents');
  else openInvoicesView('suppliers');
}

function switchInvoicesTab(tab) {
  openInvoicesFunction(tab);
}

// Switcher Tab Sezione HACCP
function switchHaccpTab(tab) {
  const isPizzeriaLabels = (tab === 'pizzeria_labels');
  const effectiveViewTab = isPizzeriaLabels ? 'labels' : tab;
  if (tab === 'labels' || isPizzeriaLabels) {
    const prevArea = activeLabelsArea;
    activeLabelsArea = isPizzeriaLabels ? 'pizzeria' : 'cucina';
    // Aggiorna intestazione e tasto Indietro del subview Etichette
    const backTextEl = document.getElementById('labels-back-btn-text');
    const areaEl = document.getElementById('labels-breadcrumb-area');
    const titleEl = document.getElementById('labels-breadcrumb-title');
    if (backTextEl) {
      backTextEl.textContent = isPizzeriaLabels ? '← Torna al Menù Pizzeria' : '← Torna al Menù Cucina';
    }
    if (areaEl) {
      areaEl.textContent = isPizzeriaLabels ? 'HACCP PIZZERIA' : 'HACCP CUCINA';
    }
    if (titleEl) {
      titleEl.textContent = isPizzeriaLabels ? '🏷️ Etichette Pizzeria & Lotti' : '🏷️ Etichette Alimenti & Lotti';
      titleEl.className = isPizzeriaLabels ? 'text-sm font-extrabold text-rose-700' : 'text-sm font-extrabold text-emerald-800';
    }
    if (prevArea !== activeLabelsArea) {
      cachedLastSavedLotLabels = [];
      const resBox = document.getElementById('label-save-result-box');
      if (resBox) resBox.classList.add('hidden');
      const customInp = document.getElementById('label-custom-product');
      if (customInp) customInp.value = '';
      const lottoInp = document.getElementById('label-lotto-originale');
      if (lottoInp) lottoInp.value = '';
      const catSel = document.getElementById('label-select-category');
      if (catSel) catSel.value = '';
      const pzInp = document.getElementById('label-numero-pezzi');
      if (pzInp) pzInp.value = '1';
    }
  }

  currentHaccpTab = tab;
  hideAllHaccpViews();

  ALL_HACCP_TABS.forEach(t => {
    const view = document.getElementById(`haccp-subview-${t}`);
    const btn = document.getElementById(`tab-btn-haccp-${t}`);
    if (view) {
      if (t === effectiveViewTab) view.classList.remove('hidden');
      else view.classList.add('hidden');
    }
    if (btn) {
      if (t === effectiveViewTab) {
        btn.className = 'haccp-tab-link py-3 px-2 sm:px-3 border-b-2 font-bold text-sm flex items-center space-x-2 border-emerald-600 text-emerald-700 flex-shrink-0';
      } else {
        btn.className = 'haccp-tab-link py-3 px-2 sm:px-3 border-b-2 font-semibold text-sm flex items-center space-x-2 border-transparent text-slate-500 hover:text-slate-800 flex-shrink-0';
      }
    }
  });

  if (tab === 'labels' || tab === 'pizzeria_labels') loadHaccpLabels();
  else if (tab === 'temp') loadHaccpTemperature('cucina');
  else if (tab === 'oil') loadHaccpOil();
  else if (tab === 'hood') loadHaccpHood();
  else if (tab === 'cleaning_walls') loadHaccpCleaning('muri');
  else if (tab === 'cleaning_windows') loadHaccpCleaning('vetri');
  else if (tab === 'cleaning_warehouse') loadHaccpCleaning('magazzino');
  else if (tab === 'cleaning_pantry') loadHaccpCleaning('dispensa');
  else if (tab === 'pests') loadHaccpPests();
  else if (tab === 'furniture') loadHaccpFurniture('cucina');
  else if (tab === 'bar_cleaning') loadHaccpBarCleaning();
  else if (tab === 'bar_furniture') loadHaccpFurniture('bar');
  else if (tab === 'bar_temp') loadHaccpTemperature('bar');
  else if (tab === 'pizzeria_furniture') loadHaccpFurniture('pizzeria');

  updateAdminPdfButtonsVisibility();
  renderTabSpecificAlerts();
  lucide.createIcons();
}

// ==========================================
// 5. HACCP: ETICHETTE ALIMENTI & LOTTI (CONFORME HACCP)
// ==========================================
function adjustPiecesInput(delta) {
  const el = document.getElementById('label-numero-pezzi');
  if (!el) return;
  let val = parseInt(el.value) || 1;
  val = Math.max(1, val + delta);
  el.value = val;
  updateLabelPreviewFromForm();
}

const LABEL_PRODUCT_CATEGORIES = [
  'Primi', 'Secondi', 'Pesce', 'Sughi', 'Salse',
  'Contorni', 'Affettati', 'Dessert', 'Verdure', 'Formaggi'
];

function formatDurationDaysLabel(hours) {
  const h = parseInt(hours, 10) || 48;
  if (h === 1440) return '2 mesi';
  if (h === 720) return '1 mese';
  if (h === 24) return '1 giorno';
  if (h % 24 === 0) {
    const d = h / 24;
    return d === 1 ? '1 giorno' : `${d} giorni`;
  }
  return `${h} ore`;
}

function _normalizeProdCategoryKey(cat) {
  return String(cat || '').trim().toLowerCase();
}

function _populateLabelCategoryDropdown(selectedCategory = '') {
  const catSel = document.getElementById('label-select-category');
  if (!catSel) return;

  const countsByKey = {};
  const extraCategories = [];
  const standardKeys = new Set(LABEL_PRODUCT_CATEGORIES.map(c => c.toLowerCase()));

  (cachedHaccpProducts || []).forEach(p => {
    const rawCat = String(p.categoria || '').trim() || 'Generale';
    const key = rawCat.toLowerCase();
    countsByKey[key] = (countsByKey[key] || 0) + 1;
    if (!standardKeys.has(key) && !extraCategories.some(e => e.toLowerCase() === key)) {
      extraCategories.push(rawCat);
    }
  });

  const allCats = [...LABEL_PRODUCT_CATEGORIES, ...extraCategories];
  catSel.innerHTML = '<option value="">-- 1. Scegli la categoria --</option>';
  allCats.forEach(cat => {
    const cnt = countsByKey[cat.toLowerCase()] || 0;
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cnt > 0 ? `${cat} (${cnt})` : cat;
    catSel.appendChild(opt);
  });

  if (selectedCategory) {
    const match = allCats.find(c => c.toLowerCase() === selectedCategory.toLowerCase());
    catSel.value = match || '';
  } else {
    catSel.value = '';
  }
}

function _populateLabelProductsForCategory(selectedCategory, selectProductId = null) {
  const selectEl = document.getElementById('label-select-product');
  if (!selectEl) return;

  const normCat = _normalizeProdCategoryKey(selectedCategory);
  if (!normCat) {
    selectEl.innerHTML = '<option value="">-- 2. Scegli prima la categoria --</option>';
    selectEl.value = '';
    selectEl.disabled = true;
    handleLabelProductSelect(selectEl);
    return;
  }

  const filtered = (cachedHaccpProducts || []).filter(p => {
    const pCat = _normalizeProdCategoryKey(p.categoria || 'Generale');
    return pCat === normCat;
  });

  selectEl.disabled = false;
  if (filtered.length === 0) {
    selectEl.innerHTML = '<option value="">-- Nessun prodotto in questa categoria --</option>';
    selectEl.value = '';
    handleLabelProductSelect(selectEl);
    return;
  }

  selectEl.innerHTML = '<option value="">-- 2. Seleziona prodotto --</option>';
  filtered.forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.nome_prodotto} (${formatDurationDaysLabel(p.durata_ore)})`;
    opt.dataset.duration = p.durata_ore;
    opt.dataset.name = p.nome_prodotto;
    opt.dataset.category = p.categoria || '';
    selectEl.appendChild(opt);
  });

  if (selectProductId && filtered.some(p => String(p.id) === String(selectProductId))) {
    selectEl.value = String(selectProductId);
  } else {
    selectEl.value = String(filtered[0].id);
  }
  handleLabelProductSelect(selectEl);
}

function handleLabelCategoryFilterChange(catSelectEl) {
  const catVal = catSelectEl ? catSelectEl.value : '';
  _populateLabelProductsForCategory(catVal, null);
}

async function loadHaccpLabels(selectProductId = null) {
  try {
    // 0. Carica eventuale banner lampeggiante scadenze oggi
    loadLabelsExpiringAlert();

    // 1. Carica lista prodotti con durate per l'area attiva (cucina o pizzeria)
    const pRes = await authFetch(`/api/haccp/labels/products?sede_id=${activeVenueId}&area=${encodeURIComponent(activeLabelsArea)}`);
    const pData = await pRes.json();
    cachedHaccpProducts = pData.products || [];

    // Determina quale categoria mostrare selezionata
    const catSel = document.getElementById('label-select-category');
    let targetCategory = catSel ? catSel.value : '';
    if (selectProductId) {
      const createdProd = cachedHaccpProducts.find(p => String(p.id) === String(selectProductId));
      if (createdProd) {
        targetCategory = createdProd.categoria || 'Generale';
      }
    }

    // 2. Proponi data e ora correnti (mantenendo quella già impostata se si sta solo aggiungendo un prodotto)
    const now = new Date();
    const dtPrepEl = document.getElementById('label-dt-prep');
    if (dtPrepEl && (!selectProductId || !dtPrepEl.value)) {
      dtPrepEl.value = formatForDatetimeLocal(now);
    }

    // Operatore predefinito dall'account
    const opEl = document.getElementById('label-preparato-da');
    if (!opEl.value && currentUser) {
      opEl.value = currentUser.full_name || currentUser.username;
    }

    // Prefisso lotto interno previsto
    const lottoPrevEl = document.getElementById('label-lotto-interno-preview');
    if (lottoPrevEl) {
      const pref = activeVenueId === 1 ? 'LAV-XXXXXX' : 'PER-XXXXXX';
      lottoPrevEl.textContent = `${pref} (generato al salvataggio)`;
    }

    // Popola tendina Categoria (Step 1) e poi tendina Prodotti filtrati per quella categoria (Step 2)
    _populateLabelCategoryDropdown(targetCategory);
    const activeCat = catSel ? catSel.value : '';
    _populateLabelProductsForCategory(activeCat, selectProductId);

    updateAdminDeleteSelectedProductBtn();
    renderAdminConfiguredProductsList();

    // 3. Carica storico etichette e lotti
    loadHaccpLabelsHistory();
  } catch (err) {
    console.error('Errore caricamento etichette HACCP:', err);
  }
}

function updateAdminDeleteSelectedProductBtn() {
  const btn = document.getElementById('btn-admin-delete-selected-label-product');
  const selectEl = document.getElementById('label-select-product');
  if (!btn) return;
  const show = Boolean(currentUser && currentUser.is_admin && selectEl && selectEl.value);
  btn.classList.toggle('hidden', !show);
}

function handleLabelProductSelect(selectEl) {
  const customInput = document.getElementById('label-custom-product');
  const durationHoursEl = document.getElementById('label-duration-hours');
  const durationDaysEl = document.getElementById('label-duration-days-label');

  let duration = 48;
  if (selectEl && selectEl.value) {
    if (customInput) customInput.value = '';
    const selectedOpt = selectEl.options[selectEl.selectedIndex];
    duration = parseInt(selectedOpt?.dataset?.duration, 10) || 48;
  }
  if (durationHoursEl) durationHoursEl.textContent = String(duration);
  if (durationDaysEl) durationDaysEl.textContent = formatDurationDaysLabel(duration);

  updateAdminDeleteSelectedProductBtn();
  recalculateLabelExpiry();
}

function recalculateLabelExpiry() {
  const dtPrepVal = document.getElementById('label-dt-prep').value;
  if (!dtPrepVal) return;

  const durationHours = parseInt(document.getElementById('label-duration-hours').textContent) || 48;
  const prepDate = new Date(dtPrepVal);
  if (isNaN(prepDate.getTime())) return;

  // Calcolo esatto aggiungendo ore effettive (timedelta(hours=48))
  const expDate = new Date(prepDate.getTime() + durationHours * 3600 * 1000);
  document.getElementById('label-dt-exp').value = formatForDatetimeLocal(expDate);

  updateLabelPreviewFromForm();
}

function updateLabelPreviewDimensions(persistToPrinterCfg = false) {
  const wMm = parseInt(document.getElementById('label-width-mm').value) || 50;
  const hMm = parseInt(document.getElementById('label-height-mm').value) || 40;

  if (persistToPrinterCfg && typeof saveClabelConfig === 'function') {
    saveClabelConfig({ widthMm: wMm, heightMm: hMm });
  }

  // Scala grafica a schermo proporzionata in mm
  const previewBox = document.getElementById('label-preview-box');
  if (previewBox) {
    previewBox.style.width = `${Math.max(220, Math.min(360, wMm * 5.0))}px`;
    previewBox.style.minHeight = `${Math.max(160, Math.min(280, hMm * 5.0))}px`;
  }
}

function updateLabelPreviewFromForm() {
  const prepVal = document.getElementById('label-dt-prep').value;
  const expVal = document.getElementById('label-dt-exp').value;
  const opVal = document.getElementById('label-preparato-da').value.trim() || 'Nome Operatore';
  const lottoOrig = document.getElementById('label-lotto-originale').value.trim() || 'LOT-ORIG-01';
  const numPezzi = Math.max(1, parseInt(document.getElementById('label-numero-pezzi').value) || 1);

  const selectEl = document.getElementById('label-select-product');
  const customVal = document.getElementById('label-custom-product').value.trim();
  let prodName = customVal;
  if (!prodName && selectEl.value) {
    prodName = selectEl.options[selectEl.selectedIndex].dataset.name;
  }
  if (!prodName) prodName = 'Prodotto Alimentare';

  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  const pref = activeVenueId === 1 ? 'LAV-000001' : 'PER-000001';

  const prevVenue = document.getElementById('prev-venue-name');
  if (prevVenue) prevVenue.textContent = venueName;
  const prevProd = document.getElementById('prev-prodotto');
  if (prevProd) prevProd.textContent = prodName;
  const prevOp = document.getElementById('prev-operatore');
  if (prevOp) prevOp.textContent = opVal;
  const prevPezzo = document.getElementById('prev-pezzo-num');
  if (prevPezzo) prevPezzo.textContent = `Pezzo 1 di ${numPezzi}`;
  const prevLottoOrig = document.getElementById('prev-lotto-originale');
  if (prevLottoOrig) prevLottoOrig.textContent = lottoOrig;
  const prevLottoInt = document.getElementById('prev-lotto-interno');
  if (prevLottoInt && (!prevLottoInt.dataset.saved || prevLottoInt.dataset.saved !== 'true')) {
    prevLottoInt.textContent = pref;
  }
  const prevPrep = document.getElementById('prev-dt-prep');
  if (prevPrep) prevPrep.textContent = formatDisplayDateTime(prepVal);
  const prevExp = document.getElementById('prev-dt-exp');
  if (prevExp) prevExp.textContent = formatDisplayDateTime(expVal);

  const btnSaveText = document.getElementById('btn-save-print-label-text');
  if (btnSaveText) {
    btnSaveText.textContent = numPezzi > 1 ? `Salva e Stampa tutte le ${numPezzi} Etichette` : 'Salva e Stampa Etichetta';
  }

  updateLabelPreviewDimensions();
}

async function handleCreateLabelSubmit(event) {
  event.preventDefault();
  if (!userHasLabelsPermission('create')) {
    showToast('Non hai il permesso di registrare nuove etichette.', 'error');
    return;
  }

  const selectEl = document.getElementById('label-select-product');
  const customVal = document.getElementById('label-custom-product').value.trim();
  let prodName = customVal;
  let prodId = null;
  if (!prodName && selectEl.value) {
    prodId = parseInt(selectEl.value);
    prodName = selectEl.options[selectEl.selectedIndex].dataset.name;
  }

  if (!prodName) {
    showToast('Seleziona o specifica il nome del prodotto alimentare.', 'error');
    return;
  }

  const lottoOrig = document.getElementById('label-lotto-originale').value.trim();
  if (!lottoOrig) {
    showToast('Il campo Lotto originale è obbligatorio.', 'error');
    document.getElementById('label-lotto-originale').focus();
    return;
  }

  const numPezzi = Math.max(1, parseInt(document.getElementById('label-numero-pezzi').value) || 1);
  const preparatoDa = document.getElementById('label-preparato-da').value.trim();
  const dtPrep = document.getElementById('label-dt-prep').value;
  const dtExp = document.getElementById('label-dt-exp').value;
  const durationHours = parseInt(document.getElementById('label-duration-hours').textContent) || 48;
  const widthMm = parseInt(document.getElementById('label-width-mm').value) || 50;
  const heightMm = parseInt(document.getElementById('label-height-mm').value) || 40;
  const avvisoScadenza = document.getElementById('label-avviso-scadenza') ? document.getElementById('label-avviso-scadenza').checked : true;

  // Chiave di idempotenza per prevenire doppi tocchi accidentali
  const idempotencyKey = `lot_${activeVenueId}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  const submitBtn = document.getElementById('btn-print-label');
  if (submitBtn) submitBtn.disabled = true;

  // 0. Pre-connessione Bluetooth IMMEDIATA dentro il click dell'utente (prima della fetch al server)
  // per evitare che Chrome perda il "user gesture" e blocchi la stampa della nuova etichetta.
  if (userHasLabelsPermission('print') && typeof ensureClabelReadyForPrint === 'function') {
    try {
      await ensureClabelReadyForPrint();
    } catch (btErr) {
      console.warn('Pre-connessione Bluetooth non riuscita prima del salvataggio:', btErr);
    }
  }

  const payload = {
    sede_id: activeVenueId,
    area: activeLabelsArea,
    prodotto_id: prodId,
    prodotto_nome: prodName,
    preparato_da: preparatoDa,
    lotto_originale: lottoOrig,
    numero_pezzi: numPezzi,
    data_preparazione: dtPrep,
    data_scadenza: dtExp,
    durata_ore: durationHours,
    formato_larghezza_mm: widthMm,
    formato_altezza_mm: heightMm,
    avviso_scadenza: avvisoScadenza,
    idempotency_key: idempotencyKey
  };

  try {
    const res = await authFetch('/api/haccp/labels/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const errData = await res.json();
      throw new Error(errData.detail || 'Errore durante la creazione del lotto.');
    }

    const data = await res.json();
    showToast(`Lotto ${data.lotto_interno} creato con successo (${data.numero_pezzi} etichette)!`);

    // Aggiorna stato e anteprima
    cachedLastSavedLotLabels = data.labels || [];
    const prevLottoInt = document.getElementById('prev-lotto-interno');
    if (prevLottoInt) {
      prevLottoInt.textContent = data.lotto_interno;
      prevLottoInt.dataset.saved = 'true';
    }

    const resBox = document.getElementById('label-save-result-box');
    const resLotto = document.getElementById('res-lotto-interno');
    const resCount = document.getElementById('res-lotto-count');
    const resBtnText = document.getElementById('btn-print-all-saved-text');
    if (resBox && resLotto && resCount && resBtnText) {
      resLotto.textContent = data.lotto_interno;
      resCount.textContent = `${data.numero_pezzi} ${data.numero_pezzi === 1 ? 'etichetta creata' : 'etichette create'}`;
      resBtnText.textContent = `Stampa tutte le ${data.numero_pezzi} etichette`;
      resBox.classList.remove('hidden');
    }

    // Invia alla stampa un'etichetta per ciascun pezzo generato
    let printOk = true;
    if (userHasLabelsPermission('print')) {
      try {
        printOk = await printLabelsBatch(cachedLastSavedLotLabels);
      } catch (printErr) {
        printOk = false;
        console.error('Errore durante la stampa del lotto:', printErr);
      }
      if (printOk === false) {
        showToast(`Lotto ${data.lotto_interno} salvato ma stampa non avviata: collega la CT221D e premi "Stampa tutte le ${data.numero_pezzi} etichette".`, 'error');
      }
    }

    // Azzera il numero di lotto originale e riporta a 1 la quantità di pezzi una volta salvata e stampata l'etichetta
    const lottoOrigInput = document.getElementById('label-lotto-originale');
    if (lottoOrigInput) {
      lottoOrigInput.value = '';
    }
    const numPezziInput = document.getElementById('label-numero-pezzi');
    if (numPezziInput) {
      numPezziInput.value = '1';
    }
    if (prevLottoInt) {
      prevLottoInt.dataset.saved = 'false';
    }
    updateLabelPreviewFromForm();

    loadHaccpLabelsHistory();
    loadLabelsExpiringAlert();
    if (typeof loadHaccpAlerts === 'function') {
      loadHaccpAlerts();
    }
  } catch (err) {
    console.error('Errore creazione etichetta:', err);
    showToast(err.message || 'Errore durante il salvataggio del lotto.', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function printAllLabelsFromLastBatch() {
  if (!cachedLastSavedLotLabels || cachedLastSavedLotLabels.length === 0) {
    showToast('Nessun lotto salvato di recente da stampare.', 'error');
    return;
  }
  printLabelsBatch(cachedLastSavedLotLabels);
}

function _applyDynamicPrintPageSize(wMm, hMm) {
  let styleEl = document.getElementById('dynamic-label-page-style');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'dynamic-label-page-style';
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = `@media print { @page { size: ${wMm}mm ${hMm}mm; margin: 0; } }`;
}

async function printLabelsBatch(labels, forceBrowserPrint = false) {
  if (!labels || labels.length === 0) return;

  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  const cfg = (typeof getClabelConfig === 'function')
    ? getClabelConfig()
    : { widthMm: 50, heightMm: 40, protocol: 'BROWSER' };

  // 1. Stampa diretta Bluetooth su Clabel CT221D (Android Chrome / Web Bluetooth)
  if (!forceBrowserPrint && cfg.protocol !== 'BROWSER' && typeof isWebBluetoothSupported === 'function' && isWebBluetoothSupported()) {
    const first = labels[0];
    const effectiveCfg = {
      ...cfg,
      widthMm: first.formato_larghezza_mm || first.larghezza_mm || cfg.widthMm || 50,
      heightMm: first.formato_altezza_mm || first.altezza_mm || cfg.heightMm || 40
    };
    const canvases = labels.map(lbl => renderFoodLabelToCanvas(lbl, venueName, effectiveCfg));
    return await printCanvasesViaClabelBluetooth(canvases, effectiveCfg);
  }

  // 2. Fallback stampa di sistema / Browser / Driver USB PC calibrata sui mm esatti
  const wrapper = document.getElementById('printable-label-wrapper');
  if (!wrapper) return;
  wrapper.innerHTML = '';

  const pageW = labels[0].formato_larghezza_mm || labels[0].larghezza_mm || cfg.widthMm || 50;
  const pageH = labels[0].formato_altezza_mm || labels[0].altezza_mm || cfg.heightMm || 40;
  _applyDynamicPrintPageSize(pageW, pageH);

  labels.forEach(lbl => {
    const wMm = lbl.formato_larghezza_mm || lbl.larghezza_mm || cfg.widthMm || 50;
    const hMm = lbl.formato_altezza_mm || lbl.altezza_mm || cfg.heightMm || 40;
    const pezzoTxt = lbl.pezzo_label || `PZ ${lbl.numero_pezzo || 1}/${lbl.numero_pezzi || 1}`;

    const div = document.createElement('div');
    div.className = 'haccp-printable-single-label';
    div.style.width = `${wMm}mm`;
    div.style.height = `${hMm}mm`;
    div.style.border = '1.5px solid #000';
    div.style.padding = '2mm 2.5mm';
    div.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    div.style.boxSizing = 'border-box';
    div.style.display = 'flex';
    div.style.flexDirection = 'column';
    div.style.justifyContent = 'space-between';
    div.style.background = '#fff';
    div.style.color = '#000';
    div.style.overflow = 'hidden';

    div.innerHTML = `
      <div>
        <div style="font-size: 7.5pt; font-weight: 900; text-transform: uppercase; border-bottom: 1.5px solid #000; padding-bottom: 0.4mm; display: flex; justify-content: space-between; align-items: center;">
          <span>${escapeHtml(venueName.includes('Krügel') ? 'KRÜGEL' : (venueName.includes('Incontro') ? "L'INCONTRO" : venueName))}</span>
          <span style="font-size: 8pt; font-weight: 900;">${escapeHtml(lbl.lotto_interno || '')}</span>
        </div>
        <div style="font-size: 13pt; font-weight: 900; line-height: 1.05; margin-top: 1mm; text-align: center; text-transform: uppercase; word-break: break-word;">
          ${escapeHtml(lbl.prodotto_nome || lbl.prodotto)}
        </div>
        <div style="font-size: 8pt; font-weight: 800; margin-top: 0.8mm; display: flex; justify-content: space-between; align-items: center;">
          <span>OP: ${escapeHtml(lbl.preparato_da)}</span>
          <strong style="font-size: 8pt; border: 1.5px solid #000; padding: 0.2mm 1.2mm;">${escapeHtml(pezzoTxt)}</strong>
        </div>
        ${lbl.lotto_originale ? `
        <div style="font-size: 7.5pt; font-weight: 800; margin-top: 0.4mm; color: #000;">
          LOT.ORIG: ${escapeHtml(lbl.lotto_originale)}
        </div>` : ''}
      </div>
      <div style="border-top: 1.5px dashed #000; padding-top: 0.6mm; margin-top: 0.6mm; text-align: center;">
        <div style="font-size: 8.5pt; font-weight: 900;">
          PREP: ${formatDisplayDateTime(lbl.data_preparazione)}
        </div>
        <div style="margin-top: 0.6mm; padding: 0.6mm 1mm; background: #fff; color: #000; border: 1.8px solid #000;">
          <div style="font-size: 6pt; font-weight: 900; line-height: 1;">SCADENZA</div>
          <div style="font-size: 12.5pt; font-weight: 900; line-height: 1.1;">${formatDisplayDateTime(lbl.data_scadenza)}</div>
        </div>
      </div>
    `;
    wrapper.appendChild(div);
  });

  // Mostra wrapper per il print engine e invoca window.print() senza nasconderlo prematuramente
  wrapper.classList.remove('hidden');
  let hideTimer = null;
  const cleanupPrintWrapper = () => {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    wrapper.classList.add('hidden');
  };
  window.addEventListener('afterprint', cleanupPrintWrapper, { once: true });
  hideTimer = setTimeout(cleanupPrintWrapper, 15000);
  window.print();
  return true;
}

function executeTestPrint() {
  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  const now = new Date();
  const exp = new Date(now.getTime() + 48 * 3600 * 1000);
  const wMm = parseInt(document.getElementById('label-width-mm').value) || 50;
  const hMm = parseInt(document.getElementById('label-height-mm').value) || 40;

  printLabelsBatch([{
    venue_name: venueName,
    prodotto_nome: 'PRODOTTO PROVA HACCP',
    preparato_da: currentUser ? currentUser.full_name : 'Operatore Test',
    lotto_originale: 'TEST-ORIG-001',
    lotto_interno: activeVenueId === 1 ? 'LAV-PROVA' : 'PER-PROVA',
    numero_pezzo: 1,
    numero_pezzi: 1,
    pezzo_label: 'PZ 1/1',
    data_preparazione: now.toISOString(),
    data_scadenza: exp.toISOString(),
    formato_larghezza_mm: wMm,
    formato_altezza_mm: hMm
  }]);
}

function _getExpiryUrgencyBadgeHtml(lot) {
  if (!lot || lot.stato_scadenza === 'CONSUMATO' || lot.stato_scadenza === 'RINNOVATO' || !lot.data_scadenza) return '';
  const norm = String(lot.data_scadenza).trim().replace(' ', 'T');
  const expDt = new Date(norm);
  if (isNaN(expDt.getTime())) return '';

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const expDayStart = new Date(expDt.getFullYear(), expDt.getMonth(), expDt.getDate());
  const diffDays = Math.round((expDayStart - todayStart) / (24 * 60 * 60 * 1000));

  if (expDt < now) {
    return `<span class="inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300">⚠️ Scaduto</span>`;
  }
  if (diffDays === 0) {
    return `<span class="inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">⏳ Scade oggi</span>`;
  }
  if (diffDays === 1) {
    return `<span class="inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded bg-yellow-50 text-yellow-800 border border-yellow-300">⏳ Scade domani</span>`;
  }
  return '';
}

function syncLabelsExpirySortUI() {
  const sel = document.getElementById('labels-sort-select');
  const btn = document.getElementById('btn-labels-sort-expiry');
  if (!btn) return;
  const val = sel ? sel.value : 'recent';
  const isExpirySort = (val === 'scadenza_attive' || val === 'scadenza_asc');
  if (isExpirySort) {
    btn.className = 'px-3 py-1.5 rounded-lg font-bold text-white bg-amber-600 hover:bg-amber-700 border border-amber-700 shadow-xs flex items-center space-x-1.5 transition-all cursor-pointer whitespace-nowrap';
  } else {
    btn.className = 'px-3 py-1.5 rounded-lg font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-300 flex items-center space-x-1.5 transition-all cursor-pointer whitespace-nowrap';
  }
}

function toggleLabelsExpirySort() {
  const sel = document.getElementById('labels-sort-select');
  if (!sel) return;
  if (sel.value === 'scadenza_attive' || sel.value === 'scadenza_asc') {
    sel.value = 'recent';
  } else {
    sel.value = 'scadenza_attive';
  }
  syncLabelsExpirySortUI();
  loadHaccpLabelsHistory();
}

function onLabelsSortChange() {
  syncLabelsExpirySortUI();
  loadHaccpLabelsHistory();
}

async function loadHaccpLabelsHistory() {
  try {
    const sInput = document.getElementById('labels-search-input');
    const dFromInput = document.getElementById('labels-date-from');
    const dToInput = document.getElementById('labels-date-to');
    const sortSelect = document.getElementById('labels-sort-select');
    const sortBy = sortSelect ? sortSelect.value : 'recent';
    syncLabelsExpirySortUI();

    let url = `/api/haccp/labels/history?sede_id=${activeVenueId}&area=${encodeURIComponent(activeLabelsArea)}&sort_by=${encodeURIComponent(sortBy)}`;
    if (sInput && sInput.value.trim()) url += `&search=${encodeURIComponent(sInput.value.trim())}`;
    if (dFromInput && dFromInput.value) url += `&data_from=${encodeURIComponent(dFromInput.value)}`;
    if (dToInput && dToInput.value) url += `&data_to=${encodeURIComponent(dToInput.value)}`;

    const res = await authFetch(url);
    const data = await res.json();
    cachedHistoryLots = data.labels || data.lotti || [];

    const tbody = document.getElementById('labels-history-table-body');
    tbody.innerHTML = '';

    const countEl = document.getElementById('labels-history-count');
    if (countEl) {
      const cnt = data.count ?? cachedHistoryLots.length;
      const suffix = sortBy === 'scadenza_attive' ? ' attivi (per scadenza)' : (sortBy === 'scadenza_asc' ? ' (per scadenza)' : ' registrati');
      countEl.textContent = `${cnt} ${cnt === 1 ? 'lotto' : 'lotti'}${suffix}`;
    }

    if (!cachedHistoryLots || cachedHistoryLots.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="py-6 text-center text-slate-400">Nessun lotto o etichetta trovata per questo locale.</td></tr>`;
      return;
    }

    cachedHistoryLots.forEach(lot => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition-colors';
      const lotId = lot.lotto_id || lot.id;
      const isLegacy = !lot.lotto_id;
      const numPezzi = lot.numero_pezzi || 1;
      const urgencyBadge = _getExpiryUrgencyBadgeHtml(lot);

      tr.innerHTML = `
        <td class="py-2.5 px-4 font-mono font-bold text-slate-900">
          <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">${escapeHtml(lot.lotto_interno || 'PRE-AGGIORNAMENTO')}</span>
        </td>
        <td class="py-2.5 px-4 font-mono text-slate-700">${escapeHtml(lot.lotto_originale || '--')}</td>
        <td class="py-2.5 px-4 font-bold text-slate-900">${escapeHtml(lot.prodotto_nome || lot.prodotto)}</td>
        <td class="py-2.5 px-4 font-medium text-slate-700">${escapeHtml(lot.preparato_da)}</td>
        <td class="py-2.5 px-4 text-slate-600">
          <div>Prep: <span class="font-mono">${formatDisplayDateTime(lot.data_preparazione)}</span></div>
          <div class="font-bold text-emerald-900">Scad: <span class="font-mono">${formatDisplayDateTime(lot.data_scadenza)}</span></div>
          ${(lot.avviso_scadenza || urgencyBadge) ? `
            <div class="mt-1 flex flex-wrap items-center gap-1">
              ${urgencyBadge}
              ${lot.avviso_scadenza ? (lot.stato_scadenza === 'CONSUMATO' ? `
                <span class="inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200">
                  ✅ Consumato
                </span>
              ` : (lot.stato_scadenza === 'RINNOVATO' ? `
                <span class="inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                  🔄 Rinnovato
                </span>
              ` : `
                <span class="inline-flex items-center text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                  🔔 Avviso Attivo
                </span>
              `)) : ''}
            </div>
          ` : ''}
        </td>
        <td class="py-2.5 px-4 text-center font-bold text-slate-700">
          <span class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs">
            ${numPezzi} ${numPezzi === 1 ? 'pezzo' : 'pezzi'}
          </span>
        </td>
        <td class="py-2.5 px-4 text-right">
          <div class="flex items-center justify-end space-x-1.5">
            ${!isLegacy && lot.avviso_scadenza && lot.stato_scadenza === 'ATTIVO' ? `
              <button onclick="handleConsumeLot(${lotId})" class="px-2 py-1 rounded-lg text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 flex items-center space-x-1 transition-all" title="Segna come consumato / rimuovi avviso">
                <span>✅ Consumato</span>
              </button>
            ` : ''}
            ${isLegacy ? `
              <button onclick="reprintSinglePiece(${lot.id})" class="px-2.5 py-1 rounded-lg text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 flex items-center space-x-1">
                <i data-lucide="printer" class="w-3.5 h-3.5 text-emerald-600"></i>
                <span>Ristampa</span>
              </button>
            ` : `
              <button onclick="reprintEntireLot(${lotId})" class="px-2.5 py-1 rounded-lg text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 shadow-xs flex items-center space-x-1" title="Stampa tutte le etichette del lotto">
                <i data-lucide="printer" class="w-3.5 h-3.5"></i>
                <span>Stampa lotto (${numPezzi})</span>
              </button>
              <button onclick="openReprintPiecesModal(${lotId})" class="px-2 py-1 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 flex items-center space-x-1" title="Seleziona e ristampa singolo pezzo">
                <i data-lucide="layers" class="w-3.5 h-3.5 text-slate-500"></i>
                <span>Pezzi...</span>
              </button>
            `}
            ${userHasLabelsPermission('create') ? `
              <button onclick="handleDeleteHistoryLabel(${lotId}, ${isLegacy})" class="px-2 py-1 rounded-lg text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 flex items-center space-x-1 transition-all cursor-pointer" title="Elimina definitivamente dallo storico">
                <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                <span>Elimina</span>
              </button>
            ` : ''}
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    lucide.createIcons();
  } catch (err) {
    console.error('Errore storico etichette:', err);
  }
}

async function handleDeleteHistoryLabel(id, isLegacy = false) {
  if (!userHasLabelsPermission('create')) {
    showToast('Non hai il permesso di eliminare etichette dallo storico.', 'error');
    return;
  }

  const lot = cachedHistoryLots.find(l => (isLegacy ? l.id === id : (l.lotto_id || l.id) === id));
  const prodName = lot ? (lot.prodotto_nome || lot.prodotto || 'Prodotto') : 'questa etichetta';
  const lotCode = lot && lot.lotto_interno ? ` (${lot.lotto_interno})` : '';

  if (!confirm(`Vuoi eliminare definitivamente dallo storico l'etichetta "${prodName}"${lotCode}?\n\nVerranno rimossi anche eventuali avvisi di scadenza associati. L'operazione non è annullabile.`)) {
    return;
  }

  try {
    const endpoint = isLegacy ? `/api/haccp/labels/${id}` : `/api/haccp/labels/lots/${id}`;
    const res = await authFetch(endpoint, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || 'Errore durante l\'eliminazione dell\'etichetta.');
    }

    // Se corrispondeva all'ultimo lotto salvato in memoria, nasconde il box di ristampa rapida
    if (cachedLastSavedLotLabels && cachedLastSavedLotLabels.length > 0) {
      const firstSaved = cachedLastSavedLotLabels[0];
      if ((!isLegacy && firstSaved.lotto_id === id) || (isLegacy && firstSaved.id === id)) {
        cachedLastSavedLotLabels = [];
        const resBox = document.getElementById('label-save-result-box');
        if (resBox) resBox.classList.add('hidden');
      }
    }

    showToast(data.message || 'Etichetta eliminata dallo storico.', 'success');
    loadHaccpLabelsHistory();
    loadLabelsExpiringAlert();
    if (typeof loadHaccpAlerts === 'function') {
      loadHaccpAlerts();
    }
  } catch (err) {
    console.error('Errore eliminazione etichetta storico:', err);
    showToast(err.message || 'Impossibile eliminare l\'etichetta.', 'error');
  }
}

function resetLabelSearchFilters() {
  const s = document.getElementById('labels-search-input');
  const f = document.getElementById('labels-date-from');
  const t = document.getElementById('labels-date-to');
  const sortSel = document.getElementById('labels-sort-select');
  if (s) s.value = '';
  if (f) f.value = '';
  if (t) t.value = '';
  if (sortSel) sortSel.value = 'recent';
  syncLabelsExpirySortUI();
  loadHaccpLabelsHistory();
}

function openReprintPiecesModal(lotId) {
  const lot = cachedHistoryLots.find(l => (l.lotto_id || l.id) === lotId);
  if (!lot) return;

  selectedLotForReprint = lot;
  document.getElementById('reprint-modal-lot-label').textContent = `Lotto: ${lot.lotto_interno} (${lot.lotto_originale ? `Orig: ${lot.lotto_originale}` : ''})`;
  document.getElementById('reprint-modal-prod-name').textContent = lot.prodotto_nome || lot.prodotto;
  document.getElementById('reprint-modal-meta').textContent = `Prep: ${formatDisplayDateTime(lot.data_preparazione)} • Scad: ${formatDisplayDateTime(lot.data_scadenza)} • Operatore: ${lot.preparato_da}`;
  document.getElementById('reprint-modal-all-btn-text').textContent = `Stampa tutte le ${lot.numero_pezzi || 1} etichette`;

  const listContainer = document.getElementById('reprint-modal-pieces-list');
  listContainer.innerHTML = '';

  const pezzi = lot.pezzi || [];
  if (pezzi.length === 0) {
    listContainer.innerHTML = `<div class="p-3 text-center text-slate-400">Nessun singolo pezzo registrato. Usa la ristampa lotto.</div>`;
  } else {
    pezzi.forEach(p => {
      const item = document.createElement('div');
      item.className = 'p-2.5 bg-white border border-slate-200 rounded-lg flex items-center justify-between text-xs hover:border-emerald-300 transition-colors';
      item.innerHTML = `
        <div class="flex items-center space-x-2">
          <span class="font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded font-mono text-[11px]">${p.pezzo_label || `Pezzo ${p.numero_pezzo} di ${p.numero_pezzi}`}</span>
          <span class="text-slate-500 font-mono text-[11px]">${lot.lotto_interno}</span>
        </div>
        <button onclick="reprintSinglePiece(${p.id})" class="px-3 py-1 rounded-md text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 flex items-center space-x-1">
          <i data-lucide="printer" class="w-3.5 h-3.5 text-emerald-600"></i>
          <span>Ristampa Pezzo ${p.numero_pezzo}</span>
        </button>
      `;
      listContainer.appendChild(item);
    });
  }

  openModal('modal-reprint-pieces');
  lucide.createIcons();
}

function executeReprintEntireLotFromModal() {
  if (selectedLotForReprint) {
    reprintEntireLot(selectedLotForReprint.lotto_id || selectedLotForReprint.id);
    closeModal('modal-reprint-pieces');
  }
}

async function reprintEntireLot(lotId) {
  if (!userHasLabelsPermission('print')) {
    showToast('Non hai il permesso di stampare etichette.', 'error');
    return;
  }
  try {
    if (typeof ensureClabelReadyForPrint === 'function') {
      await ensureClabelReadyForPrint();
    }
    const res = await authFetch(`/api/haccp/labels/lots/${lotId}/reprint`);
    if (!res.ok) throw new Error('Errore durante il recupero del lotto.');
    const data = await res.json();
    const lottoCode = (data.lot && data.lot.lotto_interno) || data.lotto_interno || '';
    const countPezzi = (data.labels && data.labels.length) || data.count || 1;
    const ok = await printLabelsBatch(data.labels);
    if (ok !== false) {
      showToast(`Ristampa intero lotto ${lottoCode} (${countPezzi} ${countPezzi === 1 ? 'pezzo' : 'pezzi'})`);
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore ristampa lotto', 'error');
  }
}

async function reprintSinglePiece(labelId) {
  if (!userHasLabelsPermission('print')) {
    showToast('Non hai il permesso di stampare etichette.', 'error');
    return;
  }
  try {
    if (typeof ensureClabelReadyForPrint === 'function') {
      await ensureClabelReadyForPrint();
    }
    const res = await authFetch(`/api/haccp/labels/${labelId}/reprint`);
    if (!res.ok) throw new Error('Errore durante il recupero dell\'etichetta.');
    const data = await res.json();
    const lbl = data.label;
    const ok = await printLabelsBatch([lbl]);
    if (ok !== false) {
      showToast(`Ristampato ${lbl.pezzo_label || `Pezzo ${lbl.numero_pezzo || 1}`} con dati originali`);
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore ristampa etichetta', 'error');
  }
}

function openNewHaccpProductModal() {
  document.getElementById('hprod-name').value = '';
  document.getElementById('hprod-hours').value = '48';
  const currentCat = document.getElementById('label-select-category')?.value || '';
  const hprodCatEl = document.getElementById('hprod-cat');
  if (hprodCatEl) {
    const hasOpt = Array.from(hprodCatEl.options).some(o => o.value === currentCat);
    hprodCatEl.value = hasOpt ? currentCat : '';
  }
  renderAdminConfiguredProductsList();
  openModal('modal-haccp-product');
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function renderAdminConfiguredProductsList() {
  const sec = document.getElementById('admin-configured-products-section');
  const listEl = document.getElementById('admin-configured-products-list');
  const countEl = document.getElementById('admin-configured-products-count');
  if (!sec || !listEl) return;

  if (!currentUser || !currentUser.is_admin) {
    sec.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }

  sec.classList.remove('hidden');
  const prods = cachedHaccpProducts || [];
  if (countEl) {
    countEl.textContent = `${prods.length} ${prods.length === 1 ? 'prodotto' : 'prodotti'}`;
  }

  if (prods.length === 0) {
    listEl.innerHTML = `<div class="p-3 text-center text-xs text-slate-400 bg-white rounded-xl border border-dashed border-slate-200">Nessun prodotto configurato per questo reparto.</div>`;
    return;
  }

  listEl.innerHTML = prods.map(p => {
    const catBadge = p.categoria
      ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-semibold">${escapeHtml(p.categoria)}</span>`
      : '';
    return `
      <div class="flex items-center justify-between gap-2 p-2.5 bg-white rounded-xl border border-slate-200 hover:border-slate-300 transition-colors">
        <div class="min-w-0">
          <div class="font-bold text-xs text-slate-900 truncate">${escapeHtml(p.nome_prodotto)}</div>
          <div class="flex items-center space-x-1.5 mt-0.5">
            <span class="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">${escapeHtml(formatDurationDaysLabel(p.durata_ore))} (${parseInt(p.durata_ore, 10) || 48}h)</span>
            ${catBadge}
          </div>
        </div>
        <button type="button" onclick="handleDeleteHaccpProduct(${p.id})" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 flex items-center space-x-1 flex-shrink-0 cursor-pointer transition-colors" title="Elimina definitivamente questo prodotto">
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          <span>Elimina</span>
        </button>
      </div>
    `;
  }).join('');

  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function handleDeleteSelectedHaccpProduct() {
  const selectEl = document.getElementById('label-select-product');
  if (!selectEl || !selectEl.value) {
    showToast('Seleziona prima un prodotto alimentare da eliminare.', 'info');
    return;
  }
  handleDeleteHaccpProduct(parseInt(selectEl.value, 10));
}

async function handleDeleteHaccpProduct(productId) {
  if (!currentUser || !currentUser.is_admin) {
    showToast("Operazione riservata esclusivamente all'amministratore.", 'error');
    return;
  }
  const prod = (cachedHaccpProducts || []).find(p => Number(p.id) === Number(productId));
  const prodName = prod ? prod.nome_prodotto : `ID ${productId}`;

  if (!confirm(`Vuoi eliminare definitivamente il prodotto alimentare "${prodName}" dalla lista configurata?\n\nLe etichette già stampate nello storico resteranno comunque intatte.`)) {
    return;
  }

  try {
    const res = await authFetch(`/api/haccp/labels/products/${productId}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || "Impossibile eliminare il prodotto alimentare.");
    }
    showToast(data.message || `Prodotto "${prodName}" eliminato definitivamente.`, 'success');
    await loadHaccpLabels();
  } catch (err) {
    console.error('Errore eliminazione prodotto etichetta:', err);
    showToast(err.message || "Errore durante l'eliminazione del prodotto.", 'error');
  }
}

async function handleSaveHaccpProductSubmit(event) {
  event.preventDefault();
  const nome = document.getElementById('hprod-name').value.trim();
  const categoria = document.getElementById('hprod-cat').value.trim();
  if (!nome) {
    showToast('Inserisci il nome del prodotto alimentare.', 'error');
    document.getElementById('hprod-name').focus();
    return;
  }
  if (!categoria) {
    showToast('Seleziona una categoria obbligatoria per il prodotto.', 'error');
    document.getElementById('hprod-cat').focus();
    return;
  }

  const payload = {
    sede_id: activeVenueId,
    area: activeLabelsArea,
    nome_prodotto: nome,
    durata_ore: parseInt(document.getElementById('hprod-hours').value) || 48,
    categoria: categoria
  };

  try {
    const res = await authFetch('/api/haccp/labels/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.detail || 'Errore durante il salvataggio del prodotto.', 'error');
      return;
    }
    closeModal('modal-haccp-product');
    showToast(`Prodotto "${nome}" salvato e selezionato per l'etichetta!`, 'success');
    await loadHaccpLabels(data.id);
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante il salvataggio del prodotto.', 'error');
  }
}

// ----------------------------------------------------
// BANNER LAMPEGGIANTE COMPATTO + POPUP SCADENZE ETICHETTE & RINNOVO
// ----------------------------------------------------
let cachedExpiringLabels = [];

async function loadLabelsExpiringAlert() {
  const container = document.getElementById('labels-expiring-alert-banner');
  if (!container) return;

  if (!activeVenueId || !userHasAnyPermission([
    'haccp.labels.view', 'haccp.labels.create',
    'haccp.pizzeria.labels.view', 'haccp.pizzeria.labels.create'
  ])) {
    cachedExpiringLabels = [];
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  try {
    const res = await authFetch(`/api/haccp/labels/expiring?sede_id=${activeVenueId}`);
    if (!res.ok) {
      cachedExpiringLabels = [];
      container.classList.add('hidden');
      return;
    }
    const data = await res.json();
    const expiring = data.expiring || [];
    cachedExpiringLabels = expiring;

    const modalEl = document.getElementById('modal-expiring-labels');
    const isModalOpen = modalEl && !modalEl.classList.contains('hidden');

    if (expiring.length === 0) {
      container.classList.add('hidden');
      container.innerHTML = '';
      if (isModalOpen) {
        closeExpiringLabelsModal();
      }
      return;
    }

    container.classList.remove('hidden');
    const qtyText = expiring.length === 1
      ? '1 PRODOTTO IN SCADENZA O SCADUTO'
      : `${expiring.length} PRODOTTI IN SCADENZA O SCADUTI`;

    container.innerHTML = `
      <div onclick="openExpiringLabelsModal()" role="button" tabindex="0"
        class="banner-blinking-haccp p-3.5 sm:p-4 rounded-2xl border-2 border-red-500 bg-red-900 hover:bg-red-800 text-white shadow-xl flex items-center justify-between gap-3 cursor-pointer transition-all active:scale-[0.99]">
        <div class="flex items-center space-x-3 min-w-0">
          <div class="flex-shrink-0 w-10 h-10 rounded-xl bg-red-950/80 border border-red-400/50 flex items-center justify-center text-xl shadow-inner animate-bounce">
            ⚠️
          </div>
          <div class="min-w-0">
            <div class="flex items-center space-x-2 flex-wrap gap-y-1">
              <span class="px-2.5 py-0.5 rounded-full text-xs font-black tracking-wider uppercase bg-white text-red-700 shadow-sm">
                ${qtyText}
              </span>
              <span class="text-xs text-red-200 font-bold uppercase tracking-wider hidden sm:inline">Avviso HACCP Etichette</span>
            </div>
            <p class="text-xs text-red-100 mt-1">
              Tocca questo banner per aprire l'elenco dei prodotti in scadenza, segnarli consumati o rinnovare e stampare la nuova etichetta.
            </p>
          </div>
        </div>
        <div class="flex-shrink-0 px-3.5 py-2 rounded-xl bg-white text-red-800 font-black text-xs shadow-sm flex items-center space-x-1.5 whitespace-nowrap">
          <span>Gestisci (${expiring.length})</span>
          <i data-lucide="chevron-right" class="w-4 h-4"></i>
        </div>
      </div>
    `;

    if (isModalOpen) {
      renderExpiringLabelsModalList();
    }
    lucide.createIcons();
  } catch (err) {
    console.error('Errore caricamento banner scadenze etichette:', err);
    container.classList.add('hidden');
  }
}

function openExpiringLabelsModal() {
  cancelRenewLotPanel();
  renderExpiringLabelsModalList();
  openModal('modal-expiring-labels');
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function closeExpiringLabelsModal() {
  cancelRenewLotPanel();
  closeModal('modal-expiring-labels');
}

function renderExpiringLabelsModalList() {
  const listEl = document.getElementById('expiring-modal-list');
  const badgeEl = document.getElementById('expiring-modal-count-badge');
  if (badgeEl) badgeEl.textContent = String(cachedExpiringLabels.length);
  if (!listEl) return;

  if (!cachedExpiringLabels || cachedExpiringLabels.length === 0) {
    listEl.innerHTML = `<div class="p-8 text-center text-slate-400 text-xs">Nessun prodotto in scadenza al momento.</div>`;
    return;
  }

  listEl.innerHTML = cachedExpiringLabels.map(item => {
    const itemArea = item.area === 'pizzeria' ? 'pizzeria' : 'cucina';
    const canModify = userHasLabelsPermission('create', itemArea);
    const durata = parseInt(item.durata_ore) || 48;
    const isDanger = item.urgenza === 'danger';
    const badgeClass = isDanger
      ? 'bg-rose-100 text-rose-800 border border-rose-300'
      : 'bg-amber-100 text-amber-900 border border-amber-300';
    const areaChip = itemArea === 'pizzeria'
      ? '<span class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-200 font-bold text-[10px]">🍕 Pizzeria</span>'
      : '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-[10px]">🍳 Cucina</span>';

    return `
      <div class="p-3.5 rounded-xl border ${isDanger ? 'border-rose-200 bg-rose-50/40' : 'border-amber-200 bg-amber-50/40'} flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div class="min-w-0 space-y-1">
          <div class="flex items-center flex-wrap gap-1.5">
            ${areaChip}
            <span class="px-2 py-0.5 rounded bg-slate-900 text-[#F5C542] font-mono font-black text-[11px]">${escapeHtml(item.lotto_interno)}</span>
            <strong class="text-sm font-black text-slate-900">${escapeHtml(item.prodotto)}</strong>
          </div>
          <div class="flex items-center flex-wrap gap-1.5 text-[11px]">
            <span class="px-2 py-0.5 rounded font-bold ${badgeClass}">${escapeHtml(item.stato_txt)}</span>
            <span class="text-slate-500 font-medium">Durata: <strong class="text-slate-700">${durata} ore</strong></span>
            <span class="text-slate-500">• ${item.numero_pezzi} ${item.numero_pezzi === 1 ? 'pz' : 'pz'}</span>
            ${item.lotto_originale ? `<span class="text-slate-500 font-mono">• Orig: ${escapeHtml(item.lotto_originale)}</span>` : ''}
          </div>
        </div>
        ${canModify ? `
          <div class="flex items-center gap-2 flex-shrink-0 self-end sm:self-center">
            <button type="button" onclick="handleConsumeLot(${item.lotto_id})"
              class="px-3 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-all cursor-pointer flex items-center space-x-1 whitespace-nowrap active:scale-95">
              <span>✅ Prodotto Consumato</span>
            </button>
            <button type="button" onclick="openRenewLotPanel(${item.lotto_id})"
              class="px-3 py-2 rounded-xl text-xs font-black btn-brand-gold shadow-xs transition-all cursor-pointer flex items-center space-x-1 whitespace-nowrap active:scale-95"
              title="Rinnova l'etichetta spostando la scadenza in avanti di +${durata} ore">
              <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
              <span>Rinnova</span>
            </button>
          </div>
        ` : ''}
      </div>
    `;
  }).join('');

  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function openRenewLotPanel(lotId) {
  const lot = cachedExpiringLabels.find(x => Number(x.lotto_id) === Number(lotId));
  if (!lot) return;

  const panel = document.getElementById('expiring-renew-panel');
  if (!panel) return;

  const durataOre = Math.max(1, parseInt(lot.durata_ore) || 48);
  const now = new Date();
  let origExp = null;
  if (lot.data_scadenza) {
    const parsed = new Date(String(lot.data_scadenza).trim().replace(' ', 'T'));
    if (!isNaN(parsed.getTime())) origExp = parsed;
  }

  // Sposta la scadenza in avanti delle stesse ore impostate sulla prima etichetta
  // (se la scadenza originale è ancora futura parte da quella, altrimenti da ora così la nuova etichetta è valida)
  const baseDate = (origExp && origExp > now) ? origExp : now;
  const newExpDate = new Date(baseDate.getTime() + durataOre * 3600 * 1000);

  document.getElementById('renew-lot-id').value = String(lot.lotto_id);
  document.getElementById('renew-panel-product-title').textContent = `${lot.prodotto} (da ${lot.lotto_interno})`;
  document.getElementById('renew-panel-subtitle').textContent = `Durata originale: ${durataOre} ore • Nuova scadenza calcolata automaticamente (+${durataOre} ore). Clicca Salva per rinnovare e stampare.`;
  document.getElementById('renew-dt-prep').value = formatForDatetimeLocal(now);
  document.getElementById('renew-dt-exp').value = formatForDatetimeLocal(newExpDate);
  document.getElementById('renew-num-pezzi').value = String(Math.max(1, parseInt(lot.numero_pezzi) || 1));
  document.getElementById('renew-operatore').value = (currentUser && (currentUser.full_name || currentUser.username)) || lot.preparato_da || '';

  panel.classList.remove('hidden');
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function cancelRenewLotPanel() {
  const panel = document.getElementById('expiring-renew-panel');
  if (panel) panel.classList.add('hidden');
}

async function submitRenewLotForm(event) {
  event.preventDefault();
  const lotId = parseInt(document.getElementById('renew-lot-id').value);
  if (!lotId) return;

  const btn = document.getElementById('btn-confirm-renew-lot');
  if (btn) btn.disabled = true;

  if (typeof ensureClabelReadyForPrint === 'function') {
    try {
      await ensureClabelReadyForPrint();
    } catch (btErr) {
      console.warn('Pre-connessione Bluetooth su rinnovo:', btErr);
    }
  }

  const payload = {
    data_preparazione: document.getElementById('renew-dt-prep').value,
    data_scadenza: document.getElementById('renew-dt-exp').value,
    preparato_da: document.getElementById('renew-operatore').value.trim(),
    numero_pezzi: Math.max(1, parseInt(document.getElementById('renew-num-pezzi').value) || 1)
  };

  try {
    const res = await authFetch(`/api/haccp/labels/lots/${lotId}/renew`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || 'Impossibile rinnovare l\'etichetta.');
    }

    cancelRenewLotPanel();
    showToast(data.message || 'Etichetta rinnovata! Stampa in corso...', 'success');

    // Stampa subito la nuova etichetta appena salvata
    const renewedArea = data.area || activeLabelsArea;
    if (data.labels && data.labels.length > 0 && userHasLabelsPermission('print', renewedArea)) {
      try {
        await printLabelsBatch(data.labels);
      } catch (printErr) {
        console.error('Errore stampa etichetta rinnovata:', printErr);
      }
    }

    await loadLabelsExpiringAlert();
    await loadHaccpLabelsHistory();
    if (typeof loadHaccpAlerts === 'function') {
      await loadHaccpAlerts();
    }
  } catch (err) {
    console.error('Errore rinnovo etichetta:', err);
    showToast(err.message || 'Errore durante il rinnovo dell\'etichetta.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function handleConsumeLot(lotId) {
  if (!confirm('Vuoi contrassegnare questo lotto come consumato/smaltito?\nL\'avviso e il banner lampeggiante verranno disattivati.')) {
    return;
  }
  try {
    const res = await authFetch(`/api/haccp/labels/lots/${lotId}/consume`, {
      method: 'POST'
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Impossibile aggiornare lo stato del lotto.');
    }
    const data = await res.json();
    showToast(data.message || 'Lotto contrassegnato come consumato.');
    await loadLabelsExpiringAlert();
    await loadHaccpLabelsHistory();
    if (typeof loadHaccpAlerts === 'function') {
      await loadHaccpAlerts();
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante l\'aggiornamento.', 'error');
  }
}

// ==========================================
// 6. HACCP: TEMPERATURE FRIGORIFERI (CUCINA & BAR)
// ==========================================
let cachedFridgesByArea = { cucina: [], bar: [] };
let currentTempEsitoByArea = { cucina: 'CONFORME', bar: 'CONFORME' };

function _tempAreaCfg(area) {
  const norm = area === 'bar' ? 'bar' : 'cucina';
  if (norm === 'bar') {
    return {
      area: 'bar',
      permPrefix: 'haccp.bar.temp',
      btnAddId: 'btn-add-bar-fridge',
      btnBulkRecordId: 'btn-bulk-record-temp-bar',
      cardsContainerId: 'bar-fridges-cards-container',
      recordCardId: 'card-record-bar-temp',
      selectId: 'bar-temp-select-fridge',
      opInputId: 'bar-temp-operatore',
      valInputId: 'bar-temp-valore',
      btnCId: 'bar-btn-esito-c',
      btnNCId: 'bar-btn-esito-nc',
      ncBoxId: 'bar-temp-nc-action-box',
      ncInputId: 'bar-temp-azione-correttiva',
      filterId: 'bar-temp-history-fridge-filter',
      tbodyId: 'bar-temp-history-table-body'
    };
  }
  return {
    area: 'cucina',
    permPrefix: 'haccp.temp',
    btnAddId: 'btn-add-fridge',
    btnBulkRecordId: 'btn-bulk-record-temp-cucina',
    cardsContainerId: 'fridges-cards-container',
    recordCardId: 'card-record-temp',
    selectId: 'temp-select-fridge',
    opInputId: 'temp-operatore',
    valInputId: 'temp-valore',
    btnCId: 'btn-esito-c',
    btnNCId: 'btn-esito-nc',
    ncBoxId: 'temp-nc-action-box',
    ncInputId: 'temp-azione-correttiva',
    filterId: 'temp-history-fridge-filter',
    tbodyId: 'temp-history-table-body'
  };
}

async function loadHaccpTemperature(area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  try {
    // 1. Carica lista frighi per questo locale e area
    const res = await authFetch(`/api/haccp/temperature/fridges?sede_id=${activeVenueId}&area=${cfg.area}`);
    const data = await res.json();
    const list = data.fridges || [];
    cachedFridgesByArea[cfg.area] = list;
    if (cfg.area === 'cucina') cachedFridges = list;

    // Mostra bottone gestisci frighi se ha permesso
    const btnAdd = document.getElementById(cfg.btnAddId);
    if (btnAdd) {
      if (userHasPermission(`${cfg.permPrefix}.manage`)) btnAdd.classList.remove('hidden');
      else btnAdd.classList.add('hidden');
    }

    // Mostra bottone registrazione cumulativa SOLO agli utenti autorizzati per questa area (o admin)
    const btnBulk = document.getElementById(cfg.btnBulkRecordId);
    if (btnBulk) {
      if (userHasPermission(`${cfg.permPrefix}.bulk_record`)) btnBulk.classList.remove('hidden');
      else btnBulk.classList.add('hidden');
    }

    const recordCard = document.getElementById(cfg.recordCardId);
    if (recordCard) {
      if (userHasPermission(`${cfg.permPrefix}.record`)) recordCard.classList.remove('hidden');
      else recordCard.classList.add('hidden');
    }

    // Popola cards frighi
    const container = document.getElementById(cfg.cardsContainerId);
    if (container) container.innerHTML = '';

    const selFridge = document.getElementById(cfg.selectId);
    if (selFridge) selFridge.innerHTML = `<option value="">-- Seleziona Frigorifero / Freezer ${cfg.area === 'bar' ? 'Bar' : ''} --</option>`;

    const selFilter = document.getElementById(cfg.filterId);
    if (selFilter) selFilter.innerHTML = `<option value="">Tutti i frigoriferi${cfg.area === 'bar' ? ' Bar' : ''}</option>`;

    list.forEach(f => {
      const targetVal = (f.temperatura_target !== undefined && f.temperatura_target !== null)
        ? Number(f.temperatura_target)
        : Number(f.temperatura_massima !== undefined ? f.temperatura_massima : 4.0);
      const isFreezer = targetVal <= 0 || (f.nome_frigorifero || '').toLowerCase().includes('freezer') || (f.nome_frigorifero || '').toLowerCase().includes('surgelat');

      if (selFridge) {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = `${f.nome_frigorifero} (Controllo: ${targetVal > 0 ? '+' : ''}${targetVal.toFixed(1)}°C)`;
        opt.dataset.target = targetVal;
        opt.dataset.tmin = f.temperatura_minima;
        opt.dataset.tmax = f.temperatura_massima;
        selFridge.appendChild(opt);
      }

      if (selFilter) {
        const optF = document.createElement('option');
        optF.value = f.id;
        optF.textContent = f.nome_frigorifero;
        selFilter.appendChild(optF);
      }

      if (container) {
        const card = document.createElement('div');
        const isOk = f.ultimo_esito === 'CONFORME';
        const hasRec = f.ultima_temperatura !== null && f.ultima_temperatura !== undefined;
        let statusBadge = `<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-500">Nessuna lettura</span>`;
        let borderCol = 'border-slate-200';

        if (hasRec) {
          if (isOk) {
            statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">C – Conforme</span>`;
            borderCol = 'border-emerald-300 bg-emerald-50/20';
          } else {
            statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">NC – Non conforme</span>`;
            borderCol = 'border-rose-300 bg-rose-50/30';
          }
        }

        const typeBadge = isFreezer
          ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-cyan-100 text-cyan-800">🧊 Freezer (${targetVal.toFixed(0)}°C)</span>`
          : `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-sky-100 text-sky-800">❄️ Positivo (+${targetVal.toFixed(0)}°C)</span>`;

        card.className = `p-5 rounded-2xl border-2 ${borderCol} bg-white shadow-xs flex flex-col justify-between`;
        card.innerHTML = `
          <div>
            <div class="flex items-center justify-between mb-2">
              <div class="flex items-center space-x-1.5">
                ${typeBadge}
              </div>
              ${statusBadge}
            </div>
            <h4 class="text-base font-extrabold text-slate-900">${escapeHtml(f.nome_frigorifero)}</h4>
            <div class="mt-2 flex items-center justify-between bg-slate-50 px-3 py-1.5 rounded-xl border border-slate-100 text-xs">
              <span class="text-slate-600 font-medium">Controllo impostato:</span>
              <span class="font-black text-slate-900">${targetVal > 0 ? '+' : ''}${targetVal.toFixed(1)}°C</span>
            </div>
            <div class="mt-4 flex items-baseline space-x-2">
              <span class="text-3xl font-black ${hasRec ? (isOk ? 'text-slate-900' : 'text-rose-600') : 'text-slate-300'}">
                ${hasRec ? `${Number(f.ultima_temperatura).toFixed(1)}°C` : '--'}
              </span>
              <span class="text-xs text-slate-500">${f.ultima_data ? formatDisplayDateTime(f.ultima_data) : ''}</span>
            </div>
            <p class="text-xs text-slate-500 mt-1">${f.ultimo_operatore ? `Operatore: ${escapeHtml(f.ultimo_operatore)}` : 'In attesa di registrazione'}</p>
          </div>
          <div class="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1.5">
            <button onclick="quickSelectFridgeForTemp(${f.id}, '${cfg.area}')" class="flex-1 py-2 px-3 text-xs font-bold rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 transition-colors cursor-pointer whitespace-nowrap">
              Registra Lettura &rarr;
            </button>
            <button type="button" onclick="printFridgeLabel(${f.id}, '${cfg.area}')" class="py-2 px-2.5 text-xs font-bold rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 transition-colors flex items-center space-x-1 cursor-pointer" title="Stampa etichetta frigorifero (nome e temperatura di controllo)">
              <i data-lucide="printer" class="w-3.5 h-3.5"></i>
              <span>Etichetta</span>
            </button>
            ${userHasPermission(`${cfg.permPrefix}.manage`) ? `
            <button onclick="openRenameFridgeModal(${f.id}, '${escapeHtml(f.nome_frigorifero).replace(/'/g, "\\'")}', ${targetVal}, '${cfg.area}')" class="py-2 px-2.5 text-xs font-bold rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer" title="Modifica nome e temperatura impostata">
              ⚙️ Configura
            </button>` : ''}
          </div>
        `;
        container.appendChild(card);
      }
    });

    // Seleziona il primo frigo
    if (list.length > 0 && selFridge && !selFridge.value) {
      selFridge.value = list[0].id;
      handleFridgeSelectionForTemp(selFridge, cfg.area);
    }

    // Imposta operatore
    const opEl = document.getElementById(cfg.opInputId);
    if (opEl && currentUser) {
      opEl.value = currentUser.full_name || currentUser.username;
    }

    setTempEsito('CONFORME', cfg.area);
    loadTemperatureHistory(cfg.area);
    renderTabSpecificAlerts();
    if (typeof updateClabelStatusBadges === 'function') updateClabelStatusBadges();
    lucide.createIcons();
  } catch (err) {
    console.error('Errore temperature HACCP:', err);
  }
}

function printFridgeLabel(fridgeId, area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  const list = cachedFridgesByArea[cfg.area] || [];
  const fridge = list.find(f => Number(f.id) === Number(fridgeId));
  if (!fridge) {
    showToast('Frigorifero non trovato.', 'error');
    return;
  }
  const areaTag = cfg.area === 'bar' ? 'HACCP BAR' : 'HACCP CUCINA';
  renderAndPrintFridgeLabels([fridge], areaTag);
}

function printAllFridgeLabels(area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  const list = cachedFridgesByArea[cfg.area] || [];
  if (!list || list.length === 0) {
    showToast('Nessun frigorifero presente da stampare.', 'info');
    return;
  }
  const areaTag = cfg.area === 'bar' ? 'HACCP BAR' : 'HACCP CUCINA';
  renderAndPrintFridgeLabels(list, areaTag);
}

async function renderAndPrintFridgeLabels(items, areaTag = 'HACCP', forceBrowserPrint = false) {
  if (!items || items.length === 0) return;

  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  const cfg = (typeof getClabelConfig === 'function')
    ? getClabelConfig()
    : { widthMm: 50, heightMm: 40, protocol: 'BROWSER' };

  // 1. Stampa diretta Bluetooth su Clabel CT221D (Android Chrome / Web Bluetooth)
  if (!forceBrowserPrint && cfg.protocol !== 'BROWSER' && typeof isWebBluetoothSupported === 'function' && isWebBluetoothSupported()) {
    const canvases = items.map(f => renderFridgeLabelToCanvas(f, venueName, areaTag, cfg));
    await printCanvasesViaClabelBluetooth(canvases, cfg);
    return;
  }

  // 2. Fallback stampa di sistema / Browser / Driver USB PC (50x40 mm su sfondo bianco)
  const wrapper = document.getElementById('printable-label-wrapper');
  if (!wrapper) return;
  wrapper.innerHTML = '';

  const wMm = cfg.widthMm || 50;
  const hMm = cfg.heightMm || 40;
  _applyDynamicPrintPageSize(wMm, hMm);

  const fmtT = (v) => {
    const num = Number(v);
    if (isNaN(num)) return '--°C';
    const r = Math.abs(num - Math.round(num)) < 0.05 ? num.toFixed(0) : num.toFixed(1);
    return `${num > 0 ? '+' : ''}${r}°C`;
  };

  items.forEach(f => {
    const targetVal = (f.temperatura_target !== undefined && f.temperatura_target !== null)
      ? Number(f.temperatura_target)
      : Number(f.temperatura_massima !== undefined ? f.temperatura_massima : 4.0);
    const rangeTxt = (f.temperatura_minima !== undefined && f.temperatura_massima !== undefined)
      ? `Range: ${fmtT(f.temperatura_minima)} / ${fmtT(f.temperatura_massima)}`
      : 'Controllo giornaliero HACCP';

    const div = document.createElement('div');
    div.className = 'haccp-printable-single-label';
    div.style.width = `${wMm}mm`;
    div.style.height = `${hMm}mm`;
    div.style.border = '1.5px solid #000';
    div.style.padding = '2mm 2.5mm';
    div.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    div.style.boxSizing = 'border-box';
    div.style.display = 'flex';
    div.style.flexDirection = 'column';
    div.style.justifyContent = 'space-between';
    div.style.background = '#fff';
    div.style.color = '#000';
    div.style.pageBreakAfter = 'always';
    div.style.overflow = 'hidden';

    div.innerHTML = `
      <div style="font-size: 5.5pt; font-weight: 900; text-transform: uppercase; border-bottom: 1px solid #000; padding-bottom: 0.4mm; display: flex; justify-content: space-between; align-items: center;">
        <span>${escapeHtml(venueName)}</span>
        <span>${escapeHtml(areaTag)}</span>
      </div>
      <div style="flex: 1; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0.8mm 0;">
        <div style="font-size: 16pt; font-weight: 900; text-transform: uppercase; line-height: 1.05; word-break: break-word;">
          ${escapeHtml(f.nome_frigorifero || f.nome || 'FRIGORIFERO')}
        </div>
      </div>
      <div style="border: 1.8px solid #000; background: #fff; color: #000; padding: 0.8mm 1.5mm; text-align: center;">
        <div style="font-size: 5.8pt; font-weight: 900; text-transform: uppercase;">${escapeHtml(rangeTxt)}</div>
        <div style="font-size: 24pt; font-weight: 900; line-height: 1.05;">${escapeHtml(fmtT(targetVal))}</div>
      </div>
    `;
    wrapper.appendChild(div);
  });

  wrapper.classList.remove('hidden');
  window.print();
  setTimeout(() => {
    wrapper.classList.add('hidden');
  }, 1000);
}

async function handleBulkRecordTemperatures(area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  if (!userHasPermission(`${cfg.permPrefix}.bulk_record`)) {
    showToast('Non hai il permesso per la registrazione cumulativa delle temperature di questa area.', 'error');
    return;
  }

  const list = cachedFridgesByArea[cfg.area] || [];
  if (list.length === 0) {
    showToast('Nessun frigorifero attivo da registrare in questa area.', 'info');
    return;
  }

  const areaLabel = cfg.area === 'bar' ? 'Bar' : 'Cucina';
  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  const opInput = document.getElementById(cfg.opInputId);
  const operatore = (opInput && opInput.value.trim())
    ? opInput.value.trim()
    : (currentUser?.full_name || currentUser?.username || 'Operatore');

  const ok = confirm(
    `Vuoi registrare cumulativamente TUTTI i ${list.length} frigoriferi ${areaLabel} di ${venueName} come CONFORMI alla temperatura di controllo impostata?\n\nOperatore: ${operatore}\n\nVerranno azzerati gli avvisi di scadenza temperature ${areaLabel}.`
  );
  if (!ok) return;

  const btn = document.getElementById(cfg.btnBulkRecordId);
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>Registrazione...</span>`;
    if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  }

  try {
    const res = await authFetch('/api/haccp/temperature/bulk-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sede_id: activeVenueId,
        area: cfg.area,
        operatore: operatore
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || 'Errore nella registrazione cumulativa delle temperature.');
    }
    const data = await res.json();
    showToast(data.message || `Registrate tutte le temperature frigoriferi ${areaLabel}!`, 'success');

    await loadHaccpTemperature(cfg.area);
    await loadHaccpAlerts();
  } catch (err) {
    console.error('Errore registrazione cumulativa temperature:', err);
    showToast(err.message || 'Errore registrazione cumulativa.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
      if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
    }
  }
}

function openRenameFridgeModal(fridgeId, currentName, currentTarget, area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  if (!userHasPermission(`${cfg.permPrefix}.manage`)) {
    showToast('Non hai il permesso di modificare i frigoriferi.', 'error');
    return;
  }
  document.getElementById('rename-fridge-id').value = fridgeId;
  const areaEl = document.getElementById('rename-fridge-area');
  if (areaEl) areaEl.value = cfg.area;
  document.getElementById('rename-fridge-name').value = currentName || '';

  const targetVal = (currentTarget !== undefined && currentTarget !== null && !isNaN(currentTarget))
    ? parseFloat(currentTarget)
    : 4.0;
  document.getElementById('rename-fridge-target').value = targetVal.toFixed(1);
  updateEditFridgeLimitsHint();
  openModal('modal-rename-fridge');
}

function setEditFridgeTarget(val) {
  document.getElementById('rename-fridge-target').value = parseFloat(val).toFixed(1);
  updateEditFridgeLimitsHint();
}

function adjustEditFridgeTarget(delta) {
  const targetInput = document.getElementById('rename-fridge-target');
  let val = parseFloat(targetInput.value) || 0.0;
  val = Math.round((val + delta) * 10) / 10;
  targetInput.value = val.toFixed(1);
  updateEditFridgeLimitsHint();
}

function updateEditFridgeLimitsHint() {
  const target = parseFloat(document.getElementById('rename-fridge-target').value) || 0.0;
  const hintEl = document.getElementById('rename-fridge-limits-hint');
  if (!hintEl) return;
  if (target > 0) {
    hintEl.innerHTML = `Controllo impostato: <strong>+${target.toFixed(1)} °C</strong> &bull; Conforme fino a +${target.toFixed(1)} °C (range sicurezza 0.0 °C / +${target.toFixed(1)} °C).`;
  } else {
    hintEl.innerHTML = `Controllo impostato: <strong>${target.toFixed(1)} °C</strong> &bull; Conforme fino a ${target.toFixed(1)} °C (non conforme se supera ${target.toFixed(1)} °C).`;
  }
}

async function handleRenameFridgeSubmit(event) {
  event.preventDefault();
  const fridgeId = parseInt(document.getElementById('rename-fridge-id').value);
  const area = document.getElementById('rename-fridge-area')?.value || 'cucina';
  const newName = document.getElementById('rename-fridge-name').value.trim();
  const newTarget = parseFloat(document.getElementById('rename-fridge-target').value);

  if (!newName) {
    showToast('Inserisci il nome per il frigorifero.', 'error');
    return;
  }
  if (isNaN(newTarget)) {
    showToast('Specifica la temperatura di controllo impostata.', 'error');
    return;
  }

  const payload = {
    nome: newName,
    temperatura_target: newTarget,
    temperatura_max: newTarget,
    temperatura_min: newTarget > 0 ? 0.0 : (newTarget - 6.0)
  };

  try {
    const res = await authFetch(`/api/haccp/temperature/fridges/${fridgeId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore nella modifica del frigorifero.');
    }
    const data = await res.json();
    closeModal('modal-rename-fridge');
    showToast(data.message || 'Frigorifero e temperatura aggiornati con successo.');
    loadHaccpTemperature(area);
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante la modifica del frigorifero.', 'error');
  }
}

async function handleDeactivateFridge() {
  const fridgeId = parseInt(document.getElementById('rename-fridge-id').value);
  const area = document.getElementById('rename-fridge-area')?.value || 'cucina';
  const fridgeName = document.getElementById('rename-fridge-name').value;
  if (!confirm(`Sei sicuro di voler disattivare il frigorifero '${fridgeName}'? Non comparirà più nell'elenco attivo dei controlli giornalieri.`)) {
    return;
  }

  try {
    const res = await authFetch(`/api/haccp/temperature/fridges/${fridgeId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: false })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore nella disattivazione del frigorifero.');
    }
    closeModal('modal-rename-fridge');
    showToast(`Frigorifero '${fridgeName}' disattivato con successo.`);
    loadHaccpTemperature(area);
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante la disattivazione.', 'error');
  }
}

function quickSelectFridgeForTemp(fridgeId, area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  const sel = document.getElementById(cfg.selectId);
  if (sel) {
    sel.value = fridgeId;
    handleFridgeSelectionForTemp(sel, cfg.area);
  }
  const card = document.getElementById(cfg.recordCardId);
  if (card) card.scrollIntoView({ behavior: 'smooth' });
}

function handleFridgeSelectionForTemp(selectEl, area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  if (!selectEl || !selectEl.value) return;
  const opt = selectEl.options[selectEl.selectedIndex];
  const target = parseFloat(opt.dataset.target);
  const tmax = parseFloat(opt.dataset.tmax);

  const tempInput = document.getElementById(cfg.valInputId);
  if (tempInput) {
    if (!isNaN(target)) tempInput.value = target.toFixed(1);
    else if (!isNaN(tmax)) tempInput.value = tmax.toFixed(1);
    else tempInput.value = '4.0';
  }
  evaluateTempConformance(cfg.area);
}

function evaluateTempConformance(area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  const tempInput = document.getElementById(cfg.valInputId);
  const sel = document.getElementById(cfg.selectId);
  if (!sel || !sel.value || !tempInput || tempInput.value === '') return;

  const opt = sel.options[sel.selectedIndex];
  const tmin = parseFloat(opt.dataset.tmin);
  const tmax = parseFloat(opt.dataset.tmax);
  const current = parseFloat(tempInput.value);

  if (isNaN(current)) return;

  if (!isNaN(tmin) && !isNaN(tmax)) {
    if (current < tmin || current > tmax) {
      setTempEsito('NON_CONFORME', cfg.area);
    } else {
      setTempEsito('CONFORME', cfg.area);
    }
  }
}

function adjustTempInput(delta, area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  const input = document.getElementById(cfg.valInputId);
  if (!input) return;
  let current = parseFloat(input.value) || 0.0;
  current = Math.round((current + delta) * 10) / 10;
  input.value = current.toFixed(1);
  evaluateTempConformance(cfg.area);
}

function setTempEsito(esito, area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  currentTempEsitoByArea[cfg.area] = esito;
  if (cfg.area === 'cucina') currentTempEsito = esito;

  const btnC = document.getElementById(cfg.btnCId);
  const btnNC = document.getElementById(cfg.btnNCId);
  const actionBox = document.getElementById(cfg.ncBoxId);
  const actionInput = document.getElementById(cfg.ncInputId);
  if (!btnC || !btnNC || !actionBox || !actionInput) return;

  if (esito === 'CONFORME') {
    btnC.className = 'py-4 px-6 rounded-2xl text-lg font-black border-3 border-emerald-500 bg-emerald-50 text-emerald-800 shadow-md transition-all flex items-center justify-center space-x-2 cursor-pointer';
    btnNC.className = 'py-4 px-6 rounded-2xl text-lg font-bold border-2 border-slate-300 bg-white text-slate-600 hover:bg-slate-50 transition-all flex items-center justify-center space-x-2 cursor-pointer';
    actionBox.classList.add('hidden');
    actionInput.required = false;
  } else {
    btnNC.className = 'py-4 px-6 rounded-2xl text-lg font-black border-3 border-rose-500 bg-rose-50 text-rose-800 shadow-md transition-all flex items-center justify-center space-x-2 cursor-pointer';
    btnC.className = 'py-4 px-6 rounded-2xl text-lg font-bold border-2 border-slate-300 bg-white text-slate-600 hover:bg-slate-50 transition-all flex items-center justify-center space-x-2 cursor-pointer';
    actionBox.classList.remove('hidden');
    actionInput.required = true;
  }
  lucide.createIcons();
}

async function handleRecordTempSubmit(event, area = 'cucina') {
  event.preventDefault();
  const cfg = _tempAreaCfg(area);
  if (!userHasPermission(`${cfg.permPrefix}.record`)) {
    showToast('Non hai il permesso di registrare controlli temperatura.', 'error');
    return;
  }

  const fridgeId = parseInt(document.getElementById(cfg.selectId).value);
  const operatore = document.getElementById(cfg.opInputId).value.trim();
  const temperatura = parseFloat(document.getElementById(cfg.valInputId).value);
  const azione = document.getElementById(cfg.ncInputId).value.trim();
  const esitoVal = currentTempEsitoByArea[cfg.area] || 'CONFORME';

  if (!fridgeId) {
    showToast('Seleziona il frigorifero o la cella.', 'error');
    return;
  }

  if (esitoVal === 'NON_CONFORME' && !azione) {
    showToast('Per i controlli Non Conformi è obbligatorio specificare l\'azione correttiva.', 'error');
    document.getElementById(cfg.ncInputId).focus();
    return;
  }

  const payload = {
    sede_id: activeVenueId,
    frigorifero_id: fridgeId,
    temperatura: temperatura,
    esito: esitoVal,
    azione_correttiva: esitoVal === 'NON_CONFORME' ? azione : null,
    operatore: operatore
  };

  try {
    const res = await authFetch('/api/haccp/temperature/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore durante la registrazione della temperatura.');
    }
    const data = await res.json();
    showToast(data.message);

    // Reset parziale form
    document.getElementById(cfg.ncInputId).value = '';
    setTempEsito('CONFORME', cfg.area);

    // Ricarica cards e storico
    loadHaccpTemperature(cfg.area);
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore registrazione temperatura.', 'error');
  }
}

async function loadTemperatureHistory(area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  const filterEl = document.getElementById(cfg.filterId);
  const fridgeFilter = filterEl ? filterEl.value : '';
  let url = `/api/haccp/temperature/history?sede_id=${activeVenueId}&area=${cfg.area}`;
  if (fridgeFilter) url += `&frigorifero_id=${fridgeFilter}`;

  try {
    const res = await authFetch(url);
    const data = await res.json();
    const tbody = document.getElementById(cfg.tbodyId);
    if (!tbody) return;
    tbody.innerHTML = '';

    if (!data.records || data.records.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-slate-400">Nessuna registrazione di temperatura trovata per i filtri selezionati.</td></tr>`;
      return;
    }

    data.records.forEach(r => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition-colors';
      const isC = r.esito === 'CONFORME';
      const esitoBadge = isC
        ? `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-100 text-emerald-800">C</span>`
        : `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-800">NC</span>`;

      tr.innerHTML = `
        <td class="py-2.5 px-4 font-mono text-slate-600">${formatDisplayDateTime(r.data_ora)}</td>
        <td class="py-2.5 px-4 font-bold text-slate-900">${escapeHtml(r.frigorifero_nome)}</td>
        <td class="py-2.5 px-4 text-center font-mono font-bold text-sm ${isC ? 'text-slate-900' : 'text-rose-600'}">${Number(r.temperatura).toFixed(1)}°C</td>
        <td class="py-2.5 px-4 text-center">${esitoBadge}</td>
        <td class="py-2.5 px-4 text-slate-700">${escapeHtml(r.azione_correttiva || '-')}</td>
        <td class="py-2.5 px-4 font-medium text-slate-600">${escapeHtml(r.operatore)}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error(err);
  }
}

function openNewFridgeModal(area = 'cucina') {
  const cfg = _tempAreaCfg(area);
  if (!userHasPermission(`${cfg.permPrefix}.manage`)) {
    showToast('Non hai il permesso di aggiungere frigoriferi.', 'error');
    return;
  }
  const areaInput = document.getElementById('hfridge-area');
  if (areaInput) areaInput.value = cfg.area;
  const titleEl = document.getElementById('modal-new-fridge-title');
  if (titleEl) titleEl.textContent = cfg.area === 'bar' ? 'Aggiungi Nuovo Frigorifero o Freezer Bar' : 'Aggiungi Nuovo Frigorifero o Freezer Cucina';

  document.getElementById('hfridge-name').value = '';
  selectNewFridgeType('positivo');
  openModal('modal-haccp-fridge');
}

function selectNewFridgeType(type) {
  const btnPos = document.getElementById('btn-fridge-type-pos');
  const btnNeg = document.getElementById('btn-fridge-type-neg');
  const targetInput = document.getElementById('hfridge-target');

  if (type === 'positivo') {
    btnPos.className = 'p-3 rounded-xl border-2 border-emerald-500 bg-emerald-50 text-emerald-800 font-bold flex flex-col items-center justify-center text-center transition-all cursor-pointer shadow-xs';
    btnNeg.className = 'p-3 rounded-xl border-2 border-slate-200 bg-white text-slate-700 font-bold flex flex-col items-center justify-center text-center hover:bg-slate-50 transition-all cursor-pointer';
    targetInput.value = '4.0';
  } else {
    btnNeg.className = 'p-3 rounded-xl border-2 border-cyan-600 bg-cyan-50 text-cyan-900 font-bold flex flex-col items-center justify-center text-center transition-all cursor-pointer shadow-xs';
    btnPos.className = 'p-3 rounded-xl border-2 border-slate-200 bg-white text-slate-700 font-bold flex flex-col items-center justify-center text-center hover:bg-slate-50 transition-all cursor-pointer';
    targetInput.value = '-18.0';
  }
  updateNewFridgeLimitsHint();
}

function adjustNewFridgeTarget(delta) {
  const targetInput = document.getElementById('hfridge-target');
  let val = parseFloat(targetInput.value) || 0.0;
  val = Math.round((val + delta) * 10) / 10;
  targetInput.value = val.toFixed(1);
  updateNewFridgeLimitsHint();
}

function updateNewFridgeLimitsHint() {
  const target = parseFloat(document.getElementById('hfridge-target').value) || 0.0;
  const hintEl = document.getElementById('hfridge-limits-hint');
  const tminInput = document.getElementById('hfridge-tmin');
  const tmaxInput = document.getElementById('hfridge-tmax');
  if (!hintEl) return;

  if (target > 0) {
    tminInput.value = '0.0';
    tmaxInput.value = target.toFixed(1);
    hintEl.innerHTML = `Soglia di controllo conforme: max <strong>+${target.toFixed(1)} °C</strong> (intervallo di sicurezza HACCP: 0.0 °C / +${target.toFixed(1)} °C).`;
  } else {
    tminInput.value = (target - 6.0).toFixed(1);
    tmaxInput.value = target.toFixed(1);
    hintEl.innerHTML = `Soglia di controllo conforme: max <strong>${target.toFixed(1)} °C</strong> (non conforme se sale sopra ${target.toFixed(1)} °C; intervallo sicurezza: ${(target - 6.0).toFixed(1)} °C / ${target.toFixed(1)} °C).`;
  }
}

async function handleSaveFridgeSubmit(event) {
  event.preventDefault();
  const area = document.getElementById('hfridge-area')?.value || 'cucina';
  const name = document.getElementById('hfridge-name').value.trim();
  const target = parseFloat(document.getElementById('hfridge-target').value);
  const tmin = parseFloat(document.getElementById('hfridge-tmin').value);
  const tmax = parseFloat(document.getElementById('hfridge-tmax').value);

  if (!name) {
    showToast('Inserisci il nome del frigorifero.', 'error');
    return;
  }
  if (isNaN(target)) {
    showToast('Specifica la temperatura di controllo predefinita.', 'error');
    return;
  }

  const payload = {
    sede_id: activeVenueId,
    nome_frigorifero: name,
    area: area,
    temperatura_target: target,
    temperatura_minima: !isNaN(tmin) ? tmin : (target > 0 ? 0.0 : target - 6.0),
    temperatura_massima: !isNaN(tmax) ? tmax : target
  };

  try {
    const res = await authFetch('/api/haccp/temperature/fridges', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore nel salvataggio.');
    }
    const data = await res.json();
    closeModal('modal-haccp-fridge');
    showToast(data.message || 'Frigorifero aggiunto con successo.');
    loadHaccpTemperature(area);
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante l\'aggiunta del frigorifero.', 'error');
  }
}

// ==========================================
// 7. HACCP: CAMBIO OLIO FRIGGITRICI
// ==========================================
async function loadHaccpOil() {
  try {
    const res = await authFetch(`/api/haccp/oil/fryers?sede_id=${activeVenueId}`);
    const data = await res.json();
    cachedFryers = data.fryers || [];

    // Mostra bottone configurazione friggitrici se ha permesso
    const btnCfg = document.getElementById('btn-config-fryers');
    if (userHasPermission('haccp.oil.manage')) btnCfg.classList.remove('hidden');
    else btnCfg.classList.add('hidden');

    const container = document.getElementById('fryers-cards-container');
    container.innerHTML = '';

    cachedFryers.forEach(fryer => {
      const card = document.createElement('div');
      const hasChange = !!fryer.ultimo_cambio_data;
      let statusColor = 'border-slate-200 bg-white';
      let statusBadge = `<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-500">Nessun cambio registrato</span>`;

      if (hasChange) {
        const days = fryer.giorni_da_ultimo_cambio || 0;
        if (days <= 3) {
          statusColor = 'border-emerald-300 bg-emerald-50/20';
          statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">Olio Fresco (${days} gg fa)</span>`;
        } else if (days < 7) {
          statusColor = 'border-amber-300 bg-amber-50/20';
          statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800">In Uso (${days} gg fa)</span>`;
        } else if (days === 7) {
          statusColor = 'border-rose-400 bg-rose-50/30';
          statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">⚠️ Scade oggi (7 gg)</span>`;
        } else {
          statusColor = 'border-rose-300 bg-rose-50/30';
          statusBadge = `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">Da Sostituire (${days} gg fa)</span>`;
        }
      }

      card.className = `p-6 rounded-2xl border-2 ${statusColor} shadow-sm flex flex-col justify-between`;
      card.innerHTML = `
        <div>
          <div class="flex items-center justify-between mb-3">
            <span class="text-xs font-bold text-slate-400 uppercase tracking-wider">${fryer.codice_identificativo}</span>
            ${statusBadge}
          </div>
          <h4 class="text-xl font-black text-slate-900">${fryer.nome_friggitrice}</h4>
          <p class="text-xs text-slate-500 mt-1">${fryer.capacita_litri ? `Capacità vasca: ${fryer.capacita_litri}L` : 'Vasca standard'}</p>

          <div class="mt-5 p-4 rounded-xl bg-white border border-slate-200 space-y-1 text-xs">
            <div class="flex justify-between">
              <span class="text-slate-500">Ultimo cambio olio:</span>
              <strong class="text-slate-800">${hasChange ? `${fryer.ultimo_cambio_data} ore ${fryer.ultimo_cambio_ora || ''}` : 'Mai'}</strong>
            </div>
            <div class="flex justify-between">
              <span class="text-slate-500">Addetto al cambio:</span>
              <span class="font-medium text-slate-700">${fryer.ultimo_operatore || '--'}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-slate-500">Tipologia / Note:</span>
              <span class="text-slate-700 truncate max-w-[200px]">${fryer.ultime_note || 'Olio frittura standard'}</span>
            </div>
          </div>
        </div>

        <div class="mt-6 pt-4 border-t border-slate-100 flex flex-wrap items-center gap-2">
          <button onclick="openRecordOilModal(${fryer.id}, '${fryer.nome_friggitrice.replace(/'/g, "\\'")}')"
            class="flex-1 min-w-[180px] py-3 px-4 rounded-xl text-sm font-bold text-white bg-slate-900 hover:bg-slate-800 active:bg-slate-950 transition-all flex items-center justify-center space-x-2 shadow-sm cursor-pointer">
            <i data-lucide="droplet" class="w-4 h-4 text-amber-400"></i>
            <span>Registra Nuovo Cambio Olio</span>
          </button>
          <button type="button" onclick="printFryerLabel(${fryer.id})"
            class="py-3 px-3.5 rounded-xl text-xs font-bold border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 transition-colors flex items-center justify-center space-x-1.5 cursor-pointer whitespace-nowrap"
            title="Stampa etichetta friggitrice (nome e scadenza cambio olio)">
            <i data-lucide="printer" class="w-4 h-4"></i>
            <span>Etichetta</span>
          </button>
        </div>
      `;
      container.appendChild(card);
    });

    loadHaccpOilHistory();
    lucide.createIcons();
  } catch (err) {
    console.error('Errore cambio olio:', err);
  }
}

function printFryerLabel(fryerId) {
  const fryer = (cachedFryers || []).find(f => Number(f.id) === Number(fryerId));
  if (!fryer) {
    showToast('Friggitrice non trovata.', 'error');
    return;
  }
  renderAndPrintFryerLabels([fryer]);
}

function printAllFryerLabels() {
  if (!cachedFryers || cachedFryers.length === 0) {
    showToast('Nessuna friggitrice presente da stampare.', 'info');
    return;
  }
  renderAndPrintFryerLabels(cachedFryers);
}

async function renderAndPrintFryerLabels(items, forceBrowserPrint = false) {
  if (!items || items.length === 0) return;

  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  const cfg = (typeof getClabelConfig === 'function')
    ? getClabelConfig()
    : { widthMm: 50, heightMm: 40, protocol: 'BROWSER' };

  // 1. Stampa diretta Bluetooth su Clabel CT221D (Android Chrome / Web Bluetooth)
  if (!forceBrowserPrint && cfg.protocol !== 'BROWSER' && typeof isWebBluetoothSupported === 'function' && isWebBluetoothSupported() && typeof renderFryerLabelToCanvas === 'function') {
    const canvases = items.map(f => renderFryerLabelToCanvas(f, venueName, cfg));
    await printCanvasesViaClabelBluetooth(canvases, cfg);
    return;
  }

  // 2. Fallback stampa di sistema / Browser / Driver USB PC (50x40 mm su sfondo bianco)
  const wrapper = document.getElementById('printable-label-wrapper');
  if (!wrapper) return;
  wrapper.innerHTML = '';

  const wMm = cfg.widthMm || 50;
  const hMm = cfg.heightMm || 40;
  _applyDynamicPrintPageSize(wMm, hMm);

  const fmtDateIt = (iso) => {
    if (!iso) return '';
    const p = String(iso).trim().slice(0, 10).split('-');
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : iso;
  };
  const nextDateIt = (iso) => {
    if (!iso) return '';
    const d = new Date(`${String(iso).trim().slice(0, 10)}T12:00:00`);
    if (isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + 7);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  };

  items.forEach(f => {
    const hasChange = Boolean(f.ultimo_cambio_data);
    const capTxt = f.capacita_litri ? `VASCA ${f.capacita_litri}L • ` : '';
    const topCaption = hasChange ? `CAMBIO OLIO: ${fmtDateIt(f.ultimo_cambio_data)}` : `${capTxt}CONTROLLO OLIO HACCP`;
    const nextFull = hasChange ? nextDateIt(f.ultimo_cambio_data) : '';
    const nextCompact = nextFull ? `${nextFull.slice(0, 6)}${nextFull.slice(8, 10)}` : '';
    const mainVal = hasChange ? `SCAD ${nextCompact}` : 'OGNI 7 GG';

    const div = document.createElement('div');
    div.className = 'haccp-printable-single-label';
    div.style.width = `${wMm}mm`;
    div.style.height = `${hMm}mm`;
    div.style.border = '1.5px solid #000';
    div.style.padding = '2mm 2.5mm';
    div.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    div.style.boxSizing = 'border-box';
    div.style.display = 'flex';
    div.style.flexDirection = 'column';
    div.style.justifyContent = 'space-between';
    div.style.background = '#fff';
    div.style.color = '#000';
    div.style.pageBreakAfter = 'always';
    div.style.overflow = 'hidden';

    div.innerHTML = `
      <div style="font-size: 5.5pt; font-weight: 900; text-transform: uppercase; border-bottom: 1px solid #000; padding-bottom: 0.4mm; display: flex; justify-content: space-between; align-items: center;">
        <span>${escapeHtml(venueName)}</span>
        <span>FRIGGITRICE</span>
      </div>
      <div style="flex: 1; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0.8mm 0;">
        <div style="font-size: 16pt; font-weight: 900; text-transform: uppercase; line-height: 1.05; word-break: break-word;">
          ${escapeHtml(f.nome_friggitrice || f.nome || 'FRIGGITRICE')}
        </div>
      </div>
      <div style="border: 1.8px solid #000; background: #fff; color: #000; padding: 0.8mm 1.5mm; text-align: center;">
        <div style="font-size: 5.8pt; font-weight: 900; text-transform: uppercase;">${escapeHtml(topCaption)}</div>
        <div style="font-size: 18pt; font-weight: 900; line-height: 1.05; margin-top: 0.3mm;">${escapeHtml(mainVal)}</div>
      </div>
    `;
    wrapper.appendChild(div);
  });

  wrapper.classList.remove('hidden');
  window.print();
  setTimeout(() => {
    wrapper.classList.add('hidden');
  }, 1000);
}

function openRecordOilModal(fryerId, fryerName) {
  if (!userHasPermission('haccp.oil.record')) {
    showToast('Non hai il permesso di registrare il cambio olio.', 'error');
    return;
  }

  document.getElementById('oil-modal-fryer-id').value = fryerId;
  document.getElementById('oil-modal-fryer-name').textContent = fryerName;

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  document.getElementById('oil-modal-date').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  document.getElementById('oil-modal-time').value = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  document.getElementById('oil-modal-operator').value = currentUser ? currentUser.full_name : '';
  document.getElementById('oil-modal-notes').value = '';

  openModal('modal-record-oil');
}

async function handleRecordOilSubmit(event) {
  event.preventDefault();
  const fryerId = parseInt(document.getElementById('oil-modal-fryer-id').value);
  const dataCambio = document.getElementById('oil-modal-date').value;
  const oraCambio = document.getElementById('oil-modal-time').value;
  const operatore = document.getElementById('oil-modal-operator').value.trim();
  const note = document.getElementById('oil-modal-notes').value.trim();

  const payload = {
    sede_id: activeVenueId,
    friggitrice_id: fryerId,
    data_cambio: dataCambio,
    ora_cambio: oraCambio,
    operatore: operatore,
    note: note || null
  };

  try {
    const res = await authFetch('/api/haccp/oil/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    closeModal('modal-record-oil');
    showToast(data.message);
    loadHaccpOil();
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
  }
}

async function loadHaccpOilHistory() {
  try {
    const res = await authFetch(`/api/haccp/oil/history?sede_id=${activeVenueId}`);
    const data = await res.json();
    const tbody = document.getElementById('oil-history-table-body');
    tbody.innerHTML = '';

    document.getElementById('oil-history-count').textContent = `${data.count} cambi registrati`;

    if (!data.records || data.records.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400">Nessun cambio olio registrato nello storico.</td></tr>`;
      return;
    }

    data.records.forEach(r => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition-colors';
      tr.innerHTML = `
        <td class="py-2.5 px-4 font-bold text-slate-900">${r.friggitrice_nome}</td>
        <td class="py-2.5 px-4 font-mono font-medium text-slate-700">${r.data_cambio}</td>
        <td class="py-2.5 px-4 font-mono text-slate-600">${r.ora_cambio || '--:--'}</td>
        <td class="py-2.5 px-4 font-semibold text-slate-800">${r.operatore}</td>
        <td class="py-2.5 px-4 text-slate-600">${r.note || '-'}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error(err);
  }
}

function openConfigureFryersModal() {
  const container = document.getElementById('fryers-rename-list');
  if (!container) return;
  container.innerHTML = '';

  const inputNew = document.getElementById('new-fryer-name');
  if (inputNew) inputNew.value = '';

  if (cachedFryers.length === 0) {
    container.innerHTML = `<p class="text-xs text-slate-400 text-center py-2">Nessuna friggitrice attiva. Aggiungine una sopra.</p>`;
  } else {
    cachedFryers.forEach(f => {
      const row = document.createElement('div');
      row.className = 'p-3 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between space-x-2';
      row.innerHTML = `
        <div class="flex-1">
          <label class="block text-[11px] font-bold text-slate-500 uppercase">${f.nome_friggitrice || f.nome}</label>
          <input type="text" id="rename-fryer-${f.id}" value="${f.nome_friggitrice || f.nome}" class="w-full text-sm font-semibold px-2.5 py-1.5 rounded-lg border border-slate-300">
        </div>
        <button onclick="saveFryerRename(${f.id})" class="px-3 py-2 text-xs font-bold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 mt-4 cursor-pointer">
          Salva
        </button>
        <button onclick="deleteFryer(${f.id})" class="p-2 text-slate-400 hover:text-rose-600 rounded-lg hover:bg-rose-50 mt-4 cursor-pointer" title="Rimuovi">
          <i data-lucide="trash-2" class="w-4 h-4"></i>
        </button>
      `;
      container.appendChild(row);
    });
  }

  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  openModal('modal-config-fryers');
}

async function handleAddNewFryer() {
  const input = document.getElementById('new-fryer-name');
  const name = input ? input.value.trim() : '';
  if (!name) {
    showToast('Inserisci un nome per la friggitrice.', 'error');
    return;
  }
  const vId = activeVenueId || 1;
  try {
    const res = await authFetch('/api/haccp/oil/fryers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sede_id: vId, nome: name })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore durante la creazione.');
    }
    const d = await res.json();
    showToast(d.message || 'Friggitrice aggiunta!', 'success');
    if (input) input.value = '';
    await loadHaccpOil();
    openConfigureFryersModal();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteFryer(fryerId) {
  if (!confirm('Vuoi rimuovere questa friggitrice dall\'elenco attivo?')) return;
  try {
    const res = await authFetch(`/api/haccp/oil/fryers/${fryerId}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore durante la rimozione.');
    }
    const d = await res.json();
    showToast(d.message || 'Friggitrice rimossa.', 'success');
    await loadHaccpOil();
    openConfigureFryersModal();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function saveFryerRename(fryerId) {
  const newName = document.getElementById(`rename-fryer-${fryerId}`).value.trim();
  if (!newName) return;

  try {
    const res = await authFetch(`/api/haccp/oil/fryers/${fryerId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome_friggitrice: newName })
    });
    const data = await res.json();
    showToast(data.message);
    loadHaccpOil();
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
  }
}

// ==========================================
// 8. HACCP: PULIZIA SETTIMANALE CAPPA
// ==========================================
let currentWeekIso = null;

async function loadHaccpHood() {
  try {
    const res = await authFetch(`/api/haccp/hood/status?sede_id=${activeVenueId}`);
    const data = await res.json();
    currentWeekIso = data.week_iso;

    const card = document.getElementById('hood-current-week-card');
    const isDone = data.status === 'ESEGUITA';
    const rec = data.current_record;

    if (isDone) {
      card.className = 'p-6 rounded-2xl border-2 border-emerald-300 bg-emerald-50/30 transition-all flex flex-col md:flex-row md:items-center justify-between gap-4';
      card.innerHTML = `
        <div>
          <div class="flex items-center space-x-2">
            <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">✅ ESEGUITA</span>
            <span class="text-xs font-mono text-slate-500">${data.week_iso} (Settimana ${data.week_number} del ${data.year})</span>
          </div>
          <h4 class="text-xl font-black text-slate-900 mt-1">Pulizia Cappa Settimanale Eseguita</h4>
          <p class="text-xs text-slate-600 mt-1">
            Effettuata il <strong>${formatDisplayDate(rec.data_pulizia)}</strong>${rec.ora_pulizia ? ` ore <strong>${rec.ora_pulizia}</strong>` : ''} da <strong>${escapeHtml(rec.operatore)}</strong>
            ${data.prossima_scadenza_label ? ` &bull; Prossima scadenza: <strong class="text-emerald-700">${data.prossima_scadenza_label}</strong>` : ''}
          </p>
          ${rec.note ? `<p class="text-xs text-slate-500 mt-0.5">Note: ${escapeHtml(rec.note)}</p>` : ''}
        </div>
        <div>
          <button onclick="openRecordHoodModal('${data.week_iso}')" class="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 transition-colors shadow-xs cursor-pointer">
            Registra Nuova Pulizia
          </button>
        </div>
      `;
    } else {
      card.className = 'p-6 rounded-2xl border-2 border-rose-300 bg-rose-50/40 transition-all flex flex-col md:flex-row md:items-center justify-between gap-4';
      card.innerHTML = `
        <div>
          <div class="flex items-center space-x-2">
            <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">⚠️ ${escapeHtml((data.overdue_text || 'DA FARE').toUpperCase())}</span>
            ${data.prossima_scadenza_label ? `<span class="text-xs font-mono text-slate-500">Scadenza: ${data.prossima_scadenza_label}</span>` : ''}
          </div>
          <h4 class="text-xl font-black text-slate-900 mt-1">Pulizia Cappa da Effettuare</h4>
          <p class="text-xs text-slate-600 mt-1">
            ${rec ? `Ultima pulizia: <strong>${formatDisplayDate(rec.data_pulizia)}</strong> (${escapeHtml(rec.operatore)}). ` : ''}Sanificazione e lavaggio filtri della cappa d'aspirazione (cadenza: ogni 7 giorni).
          </p>
        </div>
        <div>
          <button onclick="openRecordHoodModal('${data.week_iso}')" class="w-full md:w-auto px-6 py-3.5 rounded-xl text-sm font-bold text-white bg-slate-900 hover:bg-slate-800 transition-all shadow-md flex items-center justify-center space-x-2">
            <i data-lucide="check-circle" class="w-4 h-4 text-emerald-400"></i>
            <span>Registra Pulizia Eseguita</span>
          </button>
        </div>
      `;
    }

    // Carica storico settimane precedenti
    loadHaccpHoodHistory();
    lucide.createIcons();
  } catch (err) {
    console.error('Errore stato cappa:', err);
  }
}

function openRecordHoodModal(weekIso) {
  if (!userHasPermission('haccp.hood.record')) {
    showToast('Non hai il permesso di registrare la pulizia della cappa.', 'error');
    return;
  }

  document.getElementById('hood-modal-week-label').textContent = weekIso || currentWeekIso;
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  document.getElementById('hood-modal-date').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  document.getElementById('hood-modal-time').value = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  document.getElementById('hood-modal-operator').value = currentUser ? currentUser.full_name : '';
  document.getElementById('hood-modal-notes').value = '';

  openModal('modal-record-hood');
}

async function handleRecordHoodSubmit(event) {
  event.preventDefault();
  const weekIso = document.getElementById('hood-modal-week-label').textContent;
  const dataPulizia = document.getElementById('hood-modal-date').value;
  const oraPulizia = document.getElementById('hood-modal-time').value;
  const operatore = document.getElementById('hood-modal-operator').value.trim();
  const note = document.getElementById('hood-modal-notes').value.trim();

  const payload = {
    sede_id: activeVenueId,
    settimana_riferimento: weekIso,
    data_pulizia: dataPulizia,
    ora_pulizia: oraPulizia,
    operatore: operatore,
    note: note || null
  };

  try {
    const res = await authFetch('/api/haccp/hood/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    closeModal('modal-record-hood');
    showToast(data.message);
    loadHaccpHood();
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
  }
}

async function loadHaccpHoodHistory() {
  try {
    const res = await authFetch(`/api/haccp/hood/history?sede_id=${activeVenueId}`);
    const data = await res.json();
    const tbody = document.getElementById('hood-history-table-body');
    tbody.innerHTML = '';

    if (!data.records || data.records.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" class="py-6 text-center text-slate-400">Nessuna registrazione precedente per la pulizia cappa.</td></tr>`;
      return;
    }

    data.records.forEach(r => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition-colors';
      tr.innerHTML = `
        <td class="py-2.5 px-4 font-mono font-bold text-slate-900">${r.settimana_riferimento}</td>
        <td class="py-2.5 px-4 font-mono text-slate-700">${r.data_pulizia} ${r.ora_pulizia ? `ore ${r.ora_pulizia}` : ''}</td>
        <td class="py-2.5 px-4 font-semibold text-slate-800">${r.operatore}</td>
        <td class="py-2.5 px-4 text-slate-600">${escapeHtml(r.note || '--')}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error(err);
  }
}

// ==========================================
// 8.1 HACCP: REGISTRI PULIZIE (MURI, VETRI, MAGAZZINO)
// ==========================================
const CLEANING_CONFIG = {
  muri: {
    label: 'Pulizia muri e pareti lavabili',
    tab: 'cleaning_walls',
    perm: 'haccp.cleaning.walls',
    frequencyText: 'Mensile (1 mese solare esatto con arrotondamento fine mese)',
    btnId: 'btn-record-cleaning-walls',
    cardId: 'status-card-cleaning-muri',
    tableId: 'cleaning-muri-table-body',
    countId: 'cleaning-muri-count'
  },
  vetri: {
    label: 'Pulizia vetri e infissi',
    tab: 'cleaning_windows',
    perm: 'haccp.cleaning.windows',
    frequencyText: 'Mensile (1 mese solare esatto con arrotondamento fine mese)',
    btnId: 'btn-record-cleaning-windows',
    cardId: 'status-card-cleaning-vetri',
    tableId: 'cleaning-vetri-table-body',
    countId: 'cleaning-vetri-count'
  },
  magazzino: {
    label: 'Pulizia magazzino e scorte',
    tab: 'cleaning_warehouse',
    perm: 'haccp.cleaning.warehouse',
    frequencyText: 'Settimanale (frequenza standard: 7 giorni)',
    btnId: 'btn-record-cleaning-warehouse',
    cardId: 'status-card-cleaning-magazzino',
    tableId: 'cleaning-magazzino-table-body',
    countId: 'cleaning-magazzino-count'
  },
  dispensa: {
    label: 'Pulizia dispensa',
    tab: 'cleaning_pantry',
    perm: 'haccp.cleaning.pantry',
    frequencyText: 'Settimanale (frequenza standard: 7 giorni)',
    btnId: 'btn-record-cleaning-dispensa',
    cardId: 'status-card-cleaning-dispensa',
    tableId: 'cleaning-dispensa-table-body',
    countId: 'cleaning-dispensa-count'
  }
};

async function loadHaccpCleaning(tipo) {
  const cfg = CLEANING_CONFIG[tipo];
  if (!cfg) return;

  // Mostra pulsante registrazione se ha permesso
  const btnRec = document.getElementById(cfg.btnId);
  if (btnRec) {
    if (userHasPermission(`${cfg.perm}.record`)) btnRec.classList.remove('hidden');
    else btnRec.classList.add('hidden');
  }

  try {
    let histUrl = `/api/haccp/cleaning/history?sede_id=${activeVenueId}&tipo_pulizia=${tipo}`;
    const dFrom = document.getElementById(`cleaning-${tipo}-date-from`)?.value;
    const dTo = document.getElementById(`cleaning-${tipo}-date-to`)?.value;
    if (dFrom) histUrl += `&date_from=${encodeURIComponent(dFrom)}`;
    if (dTo) histUrl += `&date_to=${encodeURIComponent(dTo)}`;

    const [statusRes, histRes] = await Promise.all([
      authFetch(`/api/haccp/cleaning/status?sede_id=${activeVenueId}&tipo_pulizia=${tipo}`),
      authFetch(histUrl)
    ]);

    const statusData = await statusRes.json();
    const histData = await histRes.json();

    // Render Status Card
    const cardEl = document.getElementById(cfg.cardId);
    if (cardEl) {
      if (!statusData.has_record) {
        cardEl.className = 'p-5 rounded-2xl border-2 border-rose-300 bg-rose-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4';
        cardEl.innerHTML = `
          <div>
            <div class="flex items-center space-x-2">
              <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">⚠️ PRIMA REGISTRAZIONE</span>
              <span class="text-xs text-slate-500">${cfg.frequencyText}</span>
            </div>
            <h4 class="text-lg font-black text-slate-900 mt-1">${cfg.label}: Prima registrazione da effettuare</h4>
            <p class="text-xs text-slate-600 mt-0.5">Non sono presenti registrazioni storiche per questa sanificazione nel locale selezionato.</p>
          </div>
          ${userHasPermission(`${cfg.perm}.record`) ? `
            <button onclick="openRecordCleaningModal('${tipo}')" class="px-5 py-3 rounded-xl text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 transition-all shadow-md flex items-center justify-center space-x-2 flex-shrink-0">
              <i data-lucide="plus-circle" class="w-4 h-4 text-emerald-400"></i>
              <span>Esegui Prima Registrazione</span>
            </button>
          ` : ''}
        `;
      } else {
        const isOverdue = statusData.is_overdue;
        const borderCol = isOverdue ? 'border-rose-300 bg-rose-50/40' : 'border-emerald-300 bg-emerald-50/30';
        const badge = isOverdue
          ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">⚠️ ${statusData.due_today || !statusData.giorni_scaduti ? 'SCADE OGGI' : `SCADUTA DA ${statusData.giorni_scaduti} GG`}</span>`
          : `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">CONFORME HACCP</span>`;

        cardEl.className = `p-5 rounded-2xl border-2 ${borderCol} flex flex-col sm:flex-row sm:items-center justify-between gap-4`;
        const lastRec = statusData.last_record || {};
        const uData = statusData.ultima_data || lastRec.data_esecuzione || '--';
        const uOra = statusData.ultima_ora || lastRec.ora_esecuzione || '';
        const uOp = statusData.ultimo_operatore || lastRec.operatore || '--';
        const displayLastExec = uData !== '--' ? formatDisplayDateTime(`${uData} ${uOra || '00:00'}`) : '--';

        cardEl.innerHTML = `
          <div>
            <div class="flex items-center space-x-2">
              ${badge}
              <span class="text-xs text-slate-500">${cfg.frequencyText}</span>
            </div>
            <h4 class="text-lg font-black text-slate-900 mt-1">${cfg.label}</h4>
            <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-700">
              <div>Ultima esecuzione: <strong class="font-mono text-slate-900">${displayLastExec}</strong></div>
              <div>Addetto: <strong class="text-slate-900">${escapeHtml(uOp)}</strong></div>
              <div>Prossima scadenza: <strong class="font-mono text-emerald-900 font-black">${statusData.prossima_scadenza || '--'}</strong></div>
            </div>
          </div>
          ${userHasPermission(`${cfg.perm}.record`) ? `
            <button onclick="openRecordCleaningModal('${tipo}')" class="px-5 py-3 rounded-xl text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 transition-all shadow-md flex items-center justify-center space-x-2 flex-shrink-0">
              <i data-lucide="check-circle" class="w-4 h-4 text-emerald-400"></i>
              <span>Registra Pulizia Eseguita</span>
            </button>
          ` : ''}
        `;
      }
    }

    // Render Table
    const tbody = document.getElementById(cfg.tableId);
    if (tbody) {
      tbody.innerHTML = '';
      const countEl = document.getElementById(cfg.countId);
      if (countEl) countEl.textContent = `${histData.count || (histData.records ? histData.records.length : 0)} registrazioni`;

      if (!histData.records || histData.records.length === 0) {
        tbody.innerHTML = `<tr><td colspan="4" class="py-6 text-center text-slate-400">Nessuna registrazione precedente per questa pulizia.</td></tr>`;
      } else {
        histData.records.forEach(r => {
          const tr = document.createElement('tr');
          tr.className = 'hover:bg-slate-50 transition-colors';
          tr.innerHTML = `
            <td class="py-2.5 px-4 font-mono font-bold text-slate-900">${r.data_esecuzione} ${r.ora_esecuzione ? `ore ${r.ora_esecuzione}` : ''}</td>
            <td class="py-2.5 px-4 font-semibold text-slate-800">${escapeHtml(r.operatore)}</td>
            <td class="py-2.5 px-4 font-mono font-bold text-emerald-900 bg-emerald-50/40">${r.prossima_scadenza || '--'}</td>
            <td class="py-2.5 px-4 text-slate-600">${escapeHtml(r.note || '--')}</td>
          `;
          tbody.appendChild(tr);
        });
      }
    }

    lucide.createIcons();
  } catch (err) {
    console.error(`Errore caricamento pulizia ${tipo}:`, err);
  }
}

function resetCleaningDateFilter(tipo) {
  const fromEl = document.getElementById(`cleaning-${tipo}-date-from`);
  const toEl = document.getElementById(`cleaning-${tipo}-date-to`);
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  loadHaccpCleaning(tipo);
}

function openRecordCleaningModal(tipo) {
  const cfg = CLEANING_CONFIG[tipo];
  if (!cfg) return;

  if (!userHasPermission(`${cfg.perm}.record`)) {
    showToast('Non hai il permesso di registrare questa pulizia.', 'error');
    return;
  }

  document.getElementById('cleaning-modal-tipo').value = tipo;
  document.getElementById('modal-cleaning-title').textContent = `Registra ${cfg.label}`;
  document.getElementById('cleaning-modal-info').innerHTML = `
    <div class="flex items-center space-x-1.5 text-xs text-slate-700">
      <i data-lucide="info" class="w-4 h-4 text-indigo-500"></i>
      <span>Frequenza prevista da piano HACCP: <strong>${cfg.frequencyText}</strong>. La prossima scadenza viene calcolata e salvata automaticamente.</span>
    </div>
  `;

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  document.getElementById('cleaning-modal-date').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  document.getElementById('cleaning-modal-time').value = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  document.getElementById('cleaning-modal-operator').value = currentUser ? (currentUser.full_name || currentUser.username) : '';
  document.getElementById('cleaning-modal-notes').value = '';

  openModal('modal-record-general-cleaning');
  lucide.createIcons();
}

async function handleRecordGeneralCleaningSubmit(event) {
  event.preventDefault();
  const tipo = document.getElementById('cleaning-modal-tipo').value;
  const cfg = CLEANING_CONFIG[tipo];
  if (!cfg) return;

  const dataExec = document.getElementById('cleaning-modal-date').value;
  const oraExec = document.getElementById('cleaning-modal-time').value;
  const operatore = document.getElementById('cleaning-modal-operator').value.trim();
  const note = document.getElementById('cleaning-modal-notes').value.trim();

  if (!operatore) {
    showToast('Inserisci il nome dell\'operatore.', 'error');
    return;
  }

  const payload = {
    sede_id: activeVenueId,
    tipo_pulizia: tipo,
    data_esecuzione: dataExec,
    ora_esecuzione: oraExec,
    operatore: operatore,
    note: note || null
  };

  try {
    const res = await authFetch('/api/haccp/cleaning/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore nel salvataggio della pulizia.');
    }

    const data = await res.json();
    closeModal('modal-record-general-cleaning');
    showToast(data.message || 'Pulizia salvata con successo.');
    loadHaccpCleaning(tipo);
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante la registrazione.', 'error');
  }
}

// ==========================================
// 8.2 HACCP: MONITORAGGIO INFESTANTI (8 VOCI SEQUENZIALI)
// ==========================================
async function loadHaccpPests() {
  const btnStart = document.getElementById('btn-start-pest-inspection');
  if (btnStart) {
    if (userHasPermission('haccp.pests.record')) btnStart.classList.remove('hidden');
    else btnStart.classList.add('hidden');
  }

  try {
    let histUrl = `/api/haccp/pests/history?sede_id=${activeVenueId}`;
    const dFrom = document.getElementById('pests-date-from')?.value;
    const dTo = document.getElementById('pests-date-to')?.value;
    if (dFrom) histUrl += `&date_from=${encodeURIComponent(dFrom)}`;
    if (dTo) histUrl += `&date_to=${encodeURIComponent(dTo)}`;

    const [statusRes, histRes] = await Promise.all([
      authFetch(`/api/haccp/pests/status?sede_id=${activeVenueId}`),
      authFetch(histUrl)
    ]);

    const statusData = await statusRes.json();
    const histData = await histRes.json();
    cachedPestInspections = histData.records || [];

    // Render Status Card
    const cardEl = document.getElementById('status-card-pests');
    if (cardEl) {
      if (!statusData.has_record) {
        cardEl.className = 'p-5 rounded-2xl border-2 border-rose-300 bg-rose-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4';
        cardEl.innerHTML = `
          <div>
            <div class="flex items-center space-x-2">
              <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">⚠️ PRIMA REGISTRAZIONE</span>
              <span class="text-xs text-slate-500">Cadenza: 1 mese solare</span>
            </div>
            <h4 class="text-lg font-black text-slate-900 mt-1">Monitoraggio infestanti: Prima registrazione da effettuare</h4>
            <p class="text-xs text-slate-600 mt-0.5">Nessun controllo delle 8 voci obbligatorie è ancora stato registrato per questo locale.</p>
          </div>
          ${userHasPermission('haccp.pests.record') ? `
            <button onclick="startNewPestInspection()" class="px-5 py-3 rounded-xl text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 transition-all shadow-md flex items-center justify-center space-x-2 flex-shrink-0">
              <i data-lucide="clipboard-check" class="w-4 h-4 text-emerald-400"></i>
              <span>Inizia Prima Ispezione</span>
            </button>
          ` : ''}
        `;
      } else {
        const isOverdue = statusData.is_overdue;
        const borderCol = isOverdue ? 'border-rose-300 bg-rose-50/40' : 'border-emerald-300 bg-emerald-50/30';
        const badge = isOverdue
          ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">⚠️ ${statusData.due_today || !statusData.days_overdue ? 'SCADE OGGI' : `SCADUTO DA ${statusData.days_overdue} GG`}</span>`
          : `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">CONFORME HACCP</span>`;
        const outcomeBadge = statusData.has_presenze
          ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">Presenze rilevate nell'ultimo controllo</span>`
          : `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">Nessuna presenza rilevata (Regolare)</span>`;

        cardEl.className = `p-5 rounded-2xl border-2 ${borderCol} flex flex-col sm:flex-row sm:items-center justify-between gap-4`;
        cardEl.innerHTML = `
          <div>
            <div class="flex items-center space-x-2">
              ${badge}
              ${outcomeBadge}
            </div>
            <h4 class="text-lg font-black text-slate-900 mt-1">Monitoraggio Infestanti e Roditori</h4>
            <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-700">
              <div>Ultimo controllo: <strong class="font-mono text-slate-900">${formatDisplayDateTime(`${statusData.ultima_data} ${statusData.ultima_ora || '00:00'}`)}</strong></div>
              <div>Operatore: <strong class="text-slate-900">${escapeHtml(statusData.ultimo_operatore || '--')}</strong></div>
              <div>Prossima scadenza: <strong class="font-mono text-emerald-900 font-black">${statusData.prossima_scadenza || '--'}</strong></div>
            </div>
          </div>
          ${userHasPermission('haccp.pests.record') ? `
            <button onclick="startNewPestInspection()" class="px-5 py-3 rounded-xl text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 transition-all shadow-md flex items-center justify-center space-x-2 flex-shrink-0">
              <i data-lucide="plus-circle" class="w-4 h-4 text-emerald-400"></i>
              <span>Nuovo Controllo Mensile</span>
            </button>
          ` : ''}
        `;
      }
    }

    // Render Table
    const tbody = document.getElementById('pests-history-table-body');
    if (tbody) {
      tbody.innerHTML = '';
      const countEl = document.getElementById('pests-history-count');
      if (countEl) countEl.textContent = `${histData.count || cachedPestInspections.length} controlli`;

      if (!cachedPestInspections || cachedPestInspections.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-slate-400">Nessun controllo registrato.</td></tr>`;
      } else {
        cachedPestInspections.forEach(r => {
          const tr = document.createElement('tr');
          tr.className = 'hover:bg-slate-50 transition-colors';
          const outcomeBadge = r.has_presenze
            ? `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-200">⚠️ Rilevata presenza</span>`
            : `<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">✓ Regolare (Assenza)</span>`;

          tr.innerHTML = `
            <td class="py-2.5 px-4 font-mono font-bold text-slate-900">${r.data_controllo} ${r.ora_controllo ? `ore ${r.ora_controllo}` : ''}</td>
            <td class="py-2.5 px-4 font-semibold text-slate-800">${escapeHtml(r.operatore)}</td>
            <td class="py-2.5 px-4 text-center">${outcomeBadge}</td>
            <td class="py-2.5 px-4 font-mono font-bold text-emerald-900 bg-emerald-50/40">${r.prossima_scadenza || '--'}</td>
            <td class="py-2.5 px-4 text-slate-600 truncate max-w-[200px]">${escapeHtml(r.note_generali || '--')}</td>
            <td class="py-2.5 px-4 text-right">
              <button onclick="openPestInspectionDetail(${r.id})" class="px-2.5 py-1 text-xs font-bold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300">
                Dettaglio
              </button>
            </td>
          `;
          tbody.appendChild(tr);
        });
      }
    }

    lucide.createIcons();
  } catch (err) {
    console.error('Errore monitoraggio infestanti:', err);
  }
}

function resetPestsDateFilter() {
  const fromEl = document.getElementById('pests-date-from');
  const toEl = document.getElementById('pests-date-to');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  loadHaccpPests();
}

function startNewPestInspection() {
  if (!userHasPermission('haccp.pests.record')) {
    showToast('Non hai il permesso di registrare il controllo infestanti.', 'error');
    return;
  }

  pestWizardState = {
    currentStep: 1,
    answers: {},
    isDirty: true
  };

  const container = document.getElementById('pest-wizard-container');
  if (container) {
    container.classList.remove('hidden');
    container.scrollIntoView({ behavior: 'smooth' });
  }

  renderPestWizardStep(1);
}

function cancelPestInspection() {
  pestWizardState = { currentStep: 1, answers: {}, isDirty: false };
  const container = document.getElementById('pest-wizard-container');
  if (container) container.classList.add('hidden');
}

function renderPestWizardStep(step) {
  const total = VOCI_INFESTANTI_ORDINE.length; // 8
  const title = VOCI_INFESTANTI_ORDINE[step - 1];

  document.getElementById('pest-wizard-step-label').textContent = `Voce ${step} di ${total}`;
  document.getElementById('pest-wizard-item-title').textContent = title;
  document.getElementById('pest-wizard-item-target').textContent = title;

  const percent = Math.round((step / total) * 100);
  document.getElementById('pest-wizard-progress-percent').textContent = `${percent}%`;
  document.getElementById('pest-wizard-progress-bar').style.width = `${(step / total) * 100}%`;

  // Resetta pulsanti touch a stato neutro
  const btnAssenza = document.getElementById('pest-btn-assenza');
  const btnPresenza = document.getElementById('pest-btn-presenza');
  btnAssenza.className = 'py-5 px-6 rounded-2xl text-lg font-black border-2 border-slate-300 bg-white text-slate-700 hover:border-emerald-500 hover:bg-emerald-50 transition-all flex items-center justify-center space-x-2';
  btnPresenza.className = 'py-5 px-6 rounded-2xl text-lg font-black border-2 border-slate-300 bg-white text-slate-700 hover:border-rose-500 hover:bg-rose-50 transition-all flex items-center justify-center space-x-2';

  // Campi presenza
  const presFields = document.getElementById('pest-presence-fields');
  presFields.classList.add('hidden');
  document.getElementById('pest-input-zona').value = '';
  document.getElementById('pest-input-note').value = '';
  document.getElementById('pest-input-azione').value = '';

  // Se risposta già presente in stato per questo step, ripristinala
  const existing = pestWizardState.answers[step];
  if (existing) {
    if (existing.esito === 'ASSENZA') {
      btnAssenza.className = 'py-5 px-6 rounded-2xl text-lg font-black border-3 border-emerald-500 bg-emerald-50 text-emerald-800 transition-all flex items-center justify-center space-x-2 shadow-xs';
    } else if (existing.esito === 'PRESENZA') {
      btnPresenza.className = 'py-5 px-6 rounded-2xl text-lg font-black border-3 border-rose-500 bg-rose-50 text-rose-800 transition-all flex items-center justify-center space-x-2 shadow-xs';
      presFields.classList.remove('hidden');
      document.getElementById('pest-input-zona').value = existing.zona || '';
      document.getElementById('pest-input-note').value = existing.note || '';
      document.getElementById('pest-input-azione').value = existing.azione || '';
    }
  }

  // Navigazione wizard
  const btnPrev = document.getElementById('pest-wizard-btn-prev');
  if (step > 1) btnPrev.classList.remove('hidden');
  else btnPrev.classList.add('hidden');

  document.getElementById('pest-wizard-question-pane').classList.remove('hidden');
  document.getElementById('pest-wizard-summary-pane').classList.add('hidden');
  document.getElementById('pest-wizard-btn-next').classList.remove('hidden');
  document.getElementById('pest-wizard-btn-save').classList.add('hidden');

  lucide.createIcons();
}

function setPestAnswer(esito) {
  const btnAssenza = document.getElementById('pest-btn-assenza');
  const btnPresenza = document.getElementById('pest-btn-presenza');
  const presFields = document.getElementById('pest-presence-fields');

  if (esito === 'ASSENZA') {
    btnAssenza.className = 'py-5 px-6 rounded-2xl text-lg font-black border-3 border-emerald-500 bg-emerald-50 text-emerald-800 transition-all flex items-center justify-center space-x-2 shadow-xs';
    btnPresenza.className = 'py-5 px-6 rounded-2xl text-lg font-black border-2 border-slate-300 bg-white text-slate-700 hover:border-rose-500 hover:bg-rose-50 transition-all flex items-center justify-center space-x-2';
    presFields.classList.add('hidden');
  } else if (esito === 'PRESENZA') {
    btnPresenza.className = 'py-5 px-6 rounded-2xl text-lg font-black border-3 border-rose-500 bg-rose-50 text-rose-800 transition-all flex items-center justify-center space-x-2 shadow-xs';
    btnAssenza.className = 'py-5 px-6 rounded-2xl text-lg font-black border-2 border-slate-300 bg-white text-slate-700 hover:border-emerald-500 hover:bg-emerald-50 transition-all flex items-center justify-center space-x-2';
    presFields.classList.remove('hidden');
    document.getElementById('pest-input-zona').focus();
  }

  // Memorizza temporaneamente nello stato
  const step = pestWizardState.currentStep;
  if (!pestWizardState.answers[step]) pestWizardState.answers[step] = {};
  pestWizardState.answers[step].esito = esito;
}

function pestWizardNextStep() {
  const step = pestWizardState.currentStep;

  if (step <= 8) {
    const curAns = pestWizardState.answers[step];
    if (!curAns || !curAns.esito) {
      showToast('Seleziona Assenza o Presenza per questa voce.', 'error');
      return;
    }

    if (curAns.esito === 'PRESENZA') {
      const zona = document.getElementById('pest-input-zona').value.trim();
      const note = document.getElementById('pest-input-note').value.trim();
      const azione = document.getElementById('pest-input-azione').value.trim();

      if (!zona) {
        showToast('La zona del ritrovamento è obbligatoria in caso di presenza.', 'error');
        document.getElementById('pest-input-zona').focus();
        return;
      }
      if (!azione) {
        showToast('L\'azione intrapresa o da intraprendere è obbligatoria in caso di presenza.', 'error');
        document.getElementById('pest-input-azione').focus();
        return;
      }

      curAns.zona = zona;
      curAns.note = note;
      curAns.azione = azione;
    } else {
      curAns.zona = '';
      curAns.note = '';
      curAns.azione = '';
    }

    if (step < 8) {
      pestWizardState.currentStep = step + 1;
      renderPestWizardStep(step + 1);
      return;
    } else {
      // Step 8 completato -> Passa a Step 9 (Riepilogo finale)
      pestWizardState.currentStep = 9;
      renderPestWizardSummary();
      return;
    }
  }
}

function pestWizardPrevStep() {
  const step = pestWizardState.currentStep;
  if (step === 9) {
    pestWizardState.currentStep = 8;
    renderPestWizardStep(8);
  } else if (step > 1) {
    pestWizardState.currentStep = step - 1;
    renderPestWizardStep(step - 1);
  }
}

function renderPestWizardSummary() {
  document.getElementById('pest-wizard-step-label').textContent = 'Riepilogo Finale (9 di 9)';
  document.getElementById('pest-wizard-item-title').textContent = 'Conferma Ispezione Mensile 8 Voci';
  document.getElementById('pest-wizard-progress-percent').textContent = '100%';
  document.getElementById('pest-wizard-progress-bar').style.width = '100%';

  document.getElementById('pest-wizard-question-pane').classList.add('hidden');
  document.getElementById('pest-wizard-summary-pane').classList.remove('hidden');
  document.getElementById('pest-wizard-btn-next').classList.add('hidden');
  document.getElementById('pest-wizard-btn-save').classList.remove('hidden');
  document.getElementById('pest-wizard-btn-prev').classList.remove('hidden');

  // Precompila operatore e data/ora
  document.getElementById('pest-summary-operator').value = currentUser ? (currentUser.full_name || currentUser.username) : '';
  document.getElementById('pest-summary-datetime').value = formatForDatetimeLocal(new Date());

  // Popola tabella riepilogo delle 8 voci
  const tbody = document.getElementById('pest-summary-items-body');
  tbody.innerHTML = '';

  VOCI_INFESTANTI_ORDINE.forEach((voce, idx) => {
    const num = idx + 1;
    const ans = pestWizardState.answers[num] || { esito: 'ASSENZA' };
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-slate-50 transition-colors';

    let badge = `<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">Assenza</span>`;
    let details = '<span class="text-slate-400">Nessuna traccia riscontrata</span>';

    if (ans.esito === 'PRESENZA') {
      badge = `<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">⚠️ Presenza</span>`;
      details = `<strong>Zona:</strong> ${escapeHtml(ans.zona || '--')}<br><strong>Azione:</strong> ${escapeHtml(ans.azione || '--')}${ans.note ? `<br><em>Note: ${escapeHtml(ans.note)}</em>` : ''}`;
    }

    tr.innerHTML = `
      <td class="py-2 px-3 font-bold text-slate-500">${num}</td>
      <td class="py-2 px-3 font-bold text-slate-900">${voce}</td>
      <td class="py-2 px-3 text-center">${badge}</td>
      <td class="py-2 px-3 text-slate-700 text-xs">${details}</td>
      <td class="py-2 px-3 text-right">
        <button type="button" onclick="jumpToPestWizardStep(${num})" class="text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline">
          Modifica
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  lucide.createIcons();
}

function jumpToPestWizardStep(stepNum) {
  pestWizardState.currentStep = stepNum;
  renderPestWizardStep(stepNum);
}

async function savePestInspection() {
  const op = document.getElementById('pest-summary-operator').value.trim();
  const dtVal = document.getElementById('pest-summary-datetime').value;
  const generalNotes = document.getElementById('pest-summary-general-notes').value.trim();

  if (!op) {
    showToast('Inserisci il nome dell\'operatore.', 'error');
    return;
  }
  if (!dtVal) {
    showToast('Seleziona la data e l\'ora del controllo.', 'error');
    return;
  }

  // Verifica che tutte le 8 risposte siano presenti
  const rispostePayload = [];
  for (let i = 1; i <= 8; i++) {
    const ans = pestWizardState.answers[i];
    if (!ans || !ans.esito) {
      showToast(`Manca la risposta per la voce ${i}: ${VOCI_INFESTANTI_ORDINE[i - 1]}`, 'error');
      jumpToPestWizardStep(i);
      return;
    }
    rispostePayload.push({
      voce: VOCI_INFESTANTI_ORDINE[i - 1],
      esito: ans.esito,
      zona: ans.zona || '',
      note: ans.note || '',
      azione: ans.azione || ''
    });
  }

  const dtObj = new Date(dtVal);
  const pad = (n) => String(n).padStart(2, '0');
  const dStr = `${dtObj.getFullYear()}-${pad(dtObj.getMonth() + 1)}-${pad(dtObj.getDate())}`;
  const tStr = `${pad(dtObj.getHours())}:${pad(dtObj.getMinutes())}`;

  const payload = {
    sede_id: activeVenueId,
    data_controllo: dStr,
    ora_controllo: tStr,
    operatore: op,
    note_generali: generalNotes || null,
    risposte: rispostePayload
  };

  const saveBtn = document.getElementById('pest-wizard-btn-save');
  if (saveBtn) saveBtn.disabled = true;

  try {
    const res = await authFetch('/api/haccp/pests/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore nel salvataggio dell\'ispezione.');
    }

    const data = await res.json();
    cancelPestInspection();
    showToast(data.message || 'Ispezione infestanti registrata con successo!');
    loadHaccpPests();
    loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante il salvataggio.', 'error');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function openPestInspectionDetail(inspectionId) {
  try {
    const res = await authFetch(`/api/haccp/pests/${inspectionId}`);
    if (!res.ok) throw new Error('Impossibile caricare il dettaglio dell\'ispezione.');
    const data = await res.json();
    const insp = data.inspection;

    document.getElementById('pest-modal-subtitle').textContent = `Controllo del ${insp.data_controllo} ore ${insp.ora_controllo || '--'} • Operatore: ${insp.operatore} • Prossima scadenza: ${insp.prossima_scadenza}`;

    const badgeBox = document.getElementById('pest-modal-status-badge');
    badgeBox.innerHTML = insp.has_presenze
      ? `<div class="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-900 font-bold flex items-center space-x-2"><i data-lucide="alert-triangle" class="w-4 h-4 text-rose-600"></i><span>Durante questo controllo sono state riscontrate tracce o presenze di infestanti. Verificare le azioni intraprese.</span></div>`
      : `<div class="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 font-bold flex items-center space-x-2"><i data-lucide="check-circle" class="w-4 h-4 text-emerald-600"></i><span>Ispezione conforme: assenza totale di infestanti riscontrata in tutte le 8 voci obbligatorie.</span></div>`;

    const notesBox = document.getElementById('pest-modal-notes-box');
    notesBox.innerHTML = `<strong>Note generali:</strong> ${escapeHtml(insp.note_generali || 'Nessuna nota aggiuntiva registrata.')}`;

    const tbody = document.getElementById('pest-modal-items-body');
    tbody.innerHTML = '';

    (insp.risposte || []).forEach(r => {
      const tr = document.createElement('tr');
      const isOk = r.esito === 'ASSENZA';
      const badge = isOk
        ? `<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">Assenza</span>`
        : `<span class="px-2 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800">⚠️ Presenza</span>`;

      tr.innerHTML = `
        <td class="py-2.5 px-3 font-bold text-slate-900">${r.numero ? `${r.numero}. ` : ''}${escapeHtml(r.voce)}</td>
        <td class="py-2.5 px-3 text-center">${badge}</td>
        <td class="py-2.5 px-3 text-slate-700">${escapeHtml(r.zona || '--')}</td>
        <td class="py-2.5 px-3 text-slate-700 text-xs">
          ${r.azione ? `<strong>Azione:</strong> ${escapeHtml(r.azione)}<br>` : ''}
          ${r.note ? `<em>Note: ${escapeHtml(r.note)}</em>` : (!r.azione ? '--' : '')}
        </td>
      `;
      tbody.appendChild(tr);
    });

    openModal('modal-pest-detail');
    lucide.createIcons();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore caricamento dettagli.', 'error');
  }
}

// ==========================================
// 8.3 HACCP: BANNER DEGLI AVVISI SCADUTI
// ==========================================
async function loadHaccpAlerts() {
  if (!activeVenueId || activeSection !== 'haccp') return;

  // Mostra il pulsante di Reset Rapido solo se l'utente corrente è amministratore
  const adminResetContainer = document.getElementById('haccp-admin-reset-container');
  if (adminResetContainer) {
    if (currentUser && currentUser.is_admin) {
      adminResetContainer.classList.remove('hidden');
    } else {
      adminResetContainer.classList.add('hidden');
    }
  }

  try {
    // Aggiorna anche l'unico banner lampeggiante compatto delle scadenze etichette
    if (typeof loadLabelsExpiringAlert === 'function') {
      loadLabelsExpiringAlert();
    }
    const res = await authFetch(`/api/haccp/alerts?sede_id=${activeVenueId}`);
    if (!res.ok) return;
    const data = await res.json();
    currentHaccpAlerts = data.alerts || [];

    const bannerContainer = document.getElementById('haccp-alerts-banner');
    if (!bannerContainer) return;

    if (currentHaccpAlerts.length === 0) {
      bannerContainer.classList.add('hidden');
      bannerContainer.innerHTML = '';
    } else {
      bannerContainer.classList.remove('hidden');
      bannerContainer.innerHTML = `
        <div class="p-4 rounded-2xl border-2 border-rose-500 bg-rose-50 text-rose-950 alert-banner-pulse shadow-md transition-all">
          <div class="flex items-center justify-between pb-2 border-b border-rose-200/80 mb-3">
            <div class="flex items-center space-x-2">
              <i data-lucide="alert-octagon" class="w-5 h-5 text-rose-600 animate-bounce"></i>
              <h4 class="font-black text-sm text-rose-900 uppercase tracking-wider">
                Attenzione: ${currentHaccpAlerts.length} ${currentHaccpAlerts.length === 1 ? 'controllo in scadenza oggi o scaduto' : 'controlli in scadenza oggi o scaduti'}
              </h4>
            </div>
            <span class="text-xs font-bold text-rose-700 bg-rose-100 px-2.5 py-0.5 rounded-full">
              Tocca un avviso per andare alla registrazione
            </span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            ${currentHaccpAlerts.map(a => {
              const targetArg = (a.target_id !== null && a.target_id !== undefined)
                ? (typeof a.target_id === 'string' ? `'${escapeHtml(a.target_id)}'` : a.target_id)
                : 'null';
              return `
              <div onclick="handleAlertBannerClick('${escapeHtml(a.tab)}', ${targetArg})"
                class="p-3 bg-white/90 hover:bg-white rounded-xl border border-rose-300 hover:border-rose-500 shadow-xs cursor-pointer transition-all flex items-start space-x-3 active:scale-[0.98]">
                <div class="w-7 h-7 rounded-lg bg-rose-100 text-rose-700 flex items-center justify-center flex-shrink-0 mt-0.5">
                  <i data-lucide="bell-ring" class="w-4 h-4"></i>
                </div>
                <div class="flex-1 min-w-0">
                  <div class="flex items-center justify-between gap-1">
                    <strong class="text-xs font-black text-slate-900 truncate">${escapeHtml(a.nome_attrezzatura || a.titolo)}</strong>
                    <span class="text-[10px] font-bold text-rose-700 uppercase bg-rose-100/70 px-1.5 py-0.5 rounded flex-shrink-0">
                      ${escapeHtml(a.overdue_text)}
                    </span>
                  </div>
                  <p class="text-[11px] text-slate-600 mt-0.5 leading-snug">
                    ${a.is_first_time ? 'Nessun controllo precedente inserito' : (a.ultima_registrazione ? `Ultimo controllo: <span class="font-mono font-semibold">${formatDisplayDate(a.ultima_registrazione)}</span>` : escapeHtml(a.messaggio || ''))}
                  </p>
                </div>
              </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }

    // Aggiorna i badge delle tre macro-card (Cucina, Bar, Pizzeria)
    const cucinaAlertsCount = currentHaccpAlerts.filter(a => (a.area || 'cucina') === 'cucina').length;
    const barAlertsCount = currentHaccpAlerts.filter(a => a.area === 'bar').length;
    const pizzeriaAlertsCount = currentHaccpAlerts.filter(a => a.area === 'pizzeria').length;
    const badgeCucina = document.getElementById('macro-badge-cucina');
    if (badgeCucina) {
      if (cucinaAlertsCount > 0) {
        badgeCucina.className = 'text-xs font-black px-3 py-1.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 animate-pulse';
        badgeCucina.textContent = `⚠️ ${cucinaAlertsCount} ${cucinaAlertsCount === 1 ? 'avviso' : 'avvisi'}`;
      } else {
        badgeCucina.className = 'text-xs font-bold px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200';
        badgeCucina.textContent = '✅ In regola';
      }
    }
    const badgeBar = document.getElementById('macro-badge-bar');
    if (badgeBar) {
      if (barAlertsCount > 0) {
        badgeBar.className = 'text-xs font-black px-3 py-1.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 animate-pulse';
        badgeBar.textContent = `⚠️ ${barAlertsCount} ${barAlertsCount === 1 ? 'avviso' : 'avvisi'}`;
      } else {
        badgeBar.className = 'text-xs font-bold px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200';
        badgeBar.textContent = '✅ In regola';
      }
    }
    const badgePizzeria = document.getElementById('macro-badge-pizzeria');
    if (badgePizzeria) {
      if (pizzeriaAlertsCount > 0) {
        badgePizzeria.className = 'text-xs font-black px-3 py-1.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 animate-pulse';
        badgePizzeria.textContent = `⚠️ ${pizzeriaAlertsCount} ${pizzeriaAlertsCount === 1 ? 'avviso' : 'avvisi'}`;
      } else {
        badgePizzeria.className = 'text-xs font-bold px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200';
        badgePizzeria.textContent = '✅ In regola';
      }
    }

    renderTabSpecificAlerts();
    lucide.createIcons();
  } catch (err) {
    console.error('Errore avvisi HACCP:', err);
  }
}

function handleAlertBannerClick(tabTarget, targetId) {
  switchHaccpTab(tabTarget);
  if (tabTarget === 'temp' && targetId) {
    setTimeout(() => {
      quickSelectFridgeForTemp(targetId);
    }, 150);
  } else if (tabTarget === 'oil' && targetId) {
    setTimeout(() => {
      const fry = cachedFryers ? cachedFryers.find(f => f.id === targetId) : null;
      if (fry) openRecordOilModal(fry.id, fry.nome_friggitrice || fry.nome);
      else openRecordOilModal(targetId, `Friggitrice ${targetId}`);
    }, 200);
  } else if (tabTarget === 'hood') {
    setTimeout(() => {
      if (typeof openRecordHoodModal === 'function') openRecordHoodModal();
    }, 150);
  } else if (tabTarget === 'cleaning_walls') {
    setTimeout(() => { openRecordCleaningModal('muri'); }, 150);
  } else if (tabTarget === 'cleaning_windows') {
    setTimeout(() => { openRecordCleaningModal('vetri'); }, 150);
  } else if (tabTarget === 'cleaning_warehouse') {
    setTimeout(() => { openRecordCleaningModal('magazzino'); }, 150);
  } else if (tabTarget === 'cleaning_pantry') {
    setTimeout(() => { openRecordCleaningModal('dispensa'); }, 150);
  } else if (tabTarget === 'pests') {
    setTimeout(() => { startNewPestInspection(); }, 150);
  } else if (tabTarget === 'furniture') {
    setTimeout(() => {
      if (targetId) quickSelectFurnitureForClean(targetId, 'cucina');
    }, 150);
  } else if (tabTarget === 'bar_furniture') {
    setTimeout(() => {
      if (targetId) quickSelectFurnitureForClean(targetId, 'bar');
    }, 200);
  } else if (tabTarget === 'pizzeria_furniture') {
    setTimeout(() => {
      if (targetId) quickSelectFurnitureForClean(targetId, 'pizzeria');
    }, 200);
  } else if (tabTarget === 'bar_cleaning') {
    setTimeout(() => {
      if (targetId) quickSelectBarCleaningTask(targetId);
    }, 200);
  } else if (tabTarget === 'bar_temp') {
    setTimeout(() => {
      if (targetId) quickSelectFridgeForTemp(targetId, 'bar');
    }, 200);
  } else if (tabTarget === 'labels' || tabTarget === 'pizzeria_labels') {
    setTimeout(() => {
      loadLabelsExpiringAlert();
    }, 150);
  }
}

function renderTabSpecificAlerts() {
  const tabsToCheck = [
    { tab: 'temp', elId: 'tab-alert-temp' },
    { tab: 'oil', elId: 'tab-alert-oil' },
    { tab: 'hood', elId: 'tab-alert-hood' },
    { tab: 'cleaning_walls', elId: 'tab-alert-cleaning_walls' },
    { tab: 'cleaning_windows', elId: 'tab-alert-cleaning_windows' },
    { tab: 'cleaning_warehouse', elId: 'tab-alert-cleaning_warehouse' },
    { tab: 'cleaning_pantry', elId: 'tab-alert-cleaning_pantry' },
    { tab: 'pests', elId: 'tab-alert-pests' },
    { tab: 'furniture', elId: 'tab-alert-furniture' },
    { tab: 'bar_cleaning', elId: 'tab-alert-bar_cleaning' },
    { tab: 'bar_furniture', elId: 'tab-alert-bar_furniture' },
    { tab: 'bar_temp', elId: 'tab-alert-bar_temp' },
    { tab: 'pizzeria_furniture', elId: 'tab-alert-pizzeria_furniture' }
  ];

  tabsToCheck.forEach(item => {
    const el = document.getElementById(item.elId);
    if (!el) return;

    const matchingAlerts = currentHaccpAlerts.filter(a => a.tab === item.tab);
    if (matchingAlerts.length === 0) {
      el.classList.add('hidden');
      el.innerHTML = '';
    } else {
      el.classList.remove('hidden');
      el.innerHTML = `
        <div class="p-3.5 bg-rose-50 border-2 border-rose-500 rounded-2xl text-rose-950 alert-banner-pulse flex items-center justify-between gap-3 text-xs mb-4">
          <div class="flex items-center space-x-2">
            <i data-lucide="alert-triangle" class="w-5 h-5 text-rose-600 flex-shrink-0"></i>
            <div>
              <strong class="font-black text-rose-900 block">${matchingAlerts.length === 1 ? 'Attenzione: controllo in scadenza oggi o scaduto per questa scheda' : `Attenzione: ${matchingAlerts.length} controlli in scadenza oggi o scaduti per questa scheda`}</strong>
              <span class="text-rose-800">${matchingAlerts.map(a => a.is_group_summary ? escapeHtml(a.messaggio || `${a.nome_attrezzatura}: ${a.overdue_text}`) : `${escapeHtml(a.nome_attrezzatura)}: ${escapeHtml(a.overdue_text)}`).join(' • ')}</span>
            </div>
          </div>
          <span class="text-[11px] font-bold text-rose-700 bg-rose-100 px-2 py-1 rounded-lg flex-shrink-0">Registrazione richiesta</span>
        </div>
      `;
    }
  });

  lucide.createIcons();
}

/**
 * Configurazione completa sezioni HACCP per Reset Scadenze selettivo & Cancellazione Storici (Solo Admin)
 */
const ADMIN_HACCP_SECTIONS = [
  // Area Cucina
  { key: 'temp',               area: 'cucina',   icon: '❄️', label: 'Temperature Frigoriferi (Cucina)' },
  { key: 'oil',                area: 'cucina',   icon: '🍟', label: 'Cambio Olio Friggitrici' },
  { key: 'hood',               area: 'cucina',   icon: '💨', label: 'Pulizia Cappa' },
  { key: 'cleaning_walls',     area: 'cucina',   icon: '🧱', label: 'Pulizia Muri' },
  { key: 'cleaning_windows',   area: 'cucina',   icon: '🪟', label: 'Pulizia Vetri' },
  { key: 'cleaning_warehouse', area: 'cucina',   icon: '📦', label: 'Pulizia Magazzino' },
  { key: 'cleaning_pantry',    area: 'cucina',   icon: '🥫', label: 'Pulizia Dispensa' },
  { key: 'pests',              area: 'cucina',   icon: '🐜', label: 'Monitoraggio Infestanti' },
  { key: 'furniture',          area: 'cucina',   icon: '🗄️', label: 'Pulizia Mobili (Cucina)' },
  { key: 'labels',             area: 'cucina',   icon: '🏷️', label: 'Etichette Alimenti / Lotti (Cucina)' },
  // Area Bar
  { key: 'bar_temp',           area: 'bar',      icon: '❄️', label: 'Temperature Frigoriferi (Bar)' },
  { key: 'bar_cleaning',       area: 'bar',      icon: '🧽', label: 'Pulizie del Bar' },
  { key: 'bar_furniture',      area: 'bar',      icon: '🗄️', label: 'Pulizia Mobili (Bar)' },
  // Area Pizzeria
  { key: 'pizzeria_labels',    area: 'pizzeria', icon: '🏷️', label: 'Etichette / Lotti (Pizzeria)' },
  { key: 'pizzeria_furniture', area: 'pizzeria', icon: '🗄️', label: 'Pulizia Mobili (Pizzeria)' },
];

function _getCurrentlyVisibleHaccpSubview() {
  const lblView = document.getElementById('haccp-subview-labels');
  if (lblView && !lblView.classList.contains('hidden')) {
    return activeLabelsArea === 'pizzeria' ? 'pizzeria_labels' : 'labels';
  }
  for (const sec of ADMIN_HACCP_SECTIONS) {
    if (sec.key === 'labels' || sec.key === 'pizzeria_labels') continue;
    const el = document.getElementById(`haccp-subview-${sec.key}`);
    if (el && !el.classList.contains('hidden')) {
      return sec.key;
    }
  }
  return null;
}

function _renderAdminSectionCheckboxes(mode, checkedKeysSet) {
  const isClear = mode === 'clear';
  const cucinaBox = document.getElementById(isClear ? 'admin-clear-sections-cucina' : 'admin-reset-sections-cucina');
  const barBox = document.getElementById(isClear ? 'admin-clear-sections-bar' : 'admin-reset-sections-bar');
  const pizzeriaBox = document.getElementById(isClear ? 'admin-clear-sections-pizzeria' : 'admin-reset-sections-pizzeria');
  const clsName = isClear ? 'chk-admin-clear-sec' : 'chk-admin-reset-sec';
  const accentRing = isClear ? 'text-rose-600 focus:ring-rose-500' : 'text-amber-600 focus:ring-amber-500';
  const hoverBorder = isClear ? 'hover:border-rose-300 hover:bg-rose-50/40' : 'hover:border-amber-300 hover:bg-amber-50/40';
  const onChangeFn = isClear ? 'updateAdminClearSelectionUI()' : 'updateAdminResetSelectionUI()';

  const buildItem = (sec) => {
    const isChecked = checkedKeysSet.has(sec.key) ? 'checked' : '';
    return `
      <label class="flex items-center space-x-2.5 p-2.5 rounded-xl border border-slate-200 bg-white ${hoverBorder} transition-colors cursor-pointer select-none">
        <input type="checkbox" class="${clsName} w-4 h-4 rounded border-slate-300 ${accentRing} cursor-pointer flex-shrink-0" value="${sec.key}" data-area="${sec.area}" ${isChecked} onchange="${onChangeFn}">
        <span class="text-base leading-none flex-shrink-0">${sec.icon}</span>
        <span class="text-xs font-bold text-slate-800 leading-tight">${escapeHtml(sec.label)}</span>
      </label>
    `;
  };

  if (cucinaBox) {
    cucinaBox.innerHTML = ADMIN_HACCP_SECTIONS.filter(s => s.area === 'cucina').map(buildItem).join('');
  }
  if (barBox) {
    barBox.innerHTML = ADMIN_HACCP_SECTIONS.filter(s => s.area === 'bar').map(buildItem).join('');
  }
  if (pizzeriaBox) {
    pizzeriaBox.innerHTML = ADMIN_HACCP_SECTIONS.filter(s => s.area === 'pizzeria').map(buildItem).join('');
  }
}

async function _reloadActiveHaccpSubviewAfterAdminAction() {
  await loadHaccpAlerts();

  const openKey = _getCurrentlyVisibleHaccpSubview() || currentHaccpTab;
  if ((openKey === 'labels' || openKey === 'pizzeria_labels') && typeof loadHaccpLabels === 'function') {
    await loadHaccpLabels();
  } else if (openKey === 'temp' && typeof loadHaccpTemperature === 'function') {
    await loadHaccpTemperature('cucina');
  } else if (openKey === 'bar_temp' && typeof loadHaccpTemperature === 'function') {
    await loadHaccpTemperature('bar');
  } else if (openKey === 'oil' && typeof loadHaccpOil === 'function') {
    await loadHaccpOil();
  } else if (openKey === 'hood' && typeof loadHaccpHood === 'function') {
    await loadHaccpHood();
  } else if (openKey === 'cleaning_walls' && typeof loadHaccpCleaning === 'function') {
    await loadHaccpCleaning('muri');
  } else if (openKey === 'cleaning_windows' && typeof loadHaccpCleaning === 'function') {
    await loadHaccpCleaning('vetri');
  } else if (openKey === 'cleaning_warehouse' && typeof loadHaccpCleaning === 'function') {
    await loadHaccpCleaning('magazzino');
  } else if (openKey === 'cleaning_pantry' && typeof loadHaccpCleaning === 'function') {
    await loadHaccpCleaning('dispensa');
  } else if (openKey === 'pests' && typeof loadHaccpPests === 'function') {
    await loadHaccpPests();
  } else if (openKey === 'furniture' && typeof loadHaccpFurniture === 'function') {
    await loadHaccpFurniture('cucina');
  } else if (openKey === 'bar_furniture' && typeof loadHaccpFurniture === 'function') {
    await loadHaccpFurniture('bar');
  } else if (openKey === 'pizzeria_furniture' && typeof loadHaccpFurniture === 'function') {
    await loadHaccpFurniture('pizzeria');
  } else if (openKey === 'bar_cleaning' && typeof loadHaccpBarCleaning === 'function') {
    await loadHaccpBarCleaning();
  }

  if (typeof lucide !== 'undefined' && lucide.createIcons) {
    lucide.createIcons();
  }
}

/**
 * Apre la modale di Reset Selettivo Scadenze HACCP per sezione (Riservato Admin)
 */
function handleAdminResetHaccp() {
  if (!currentUser || !currentUser.is_admin) {
    showToast("Azione riservata all'amministratore.", "error");
    return;
  }

  const vId = activeVenueId || 1;
  const venueName = vId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';

  const titleEl = document.getElementById('reset-modal-venue-name');
  if (titleEl) titleEl.textContent = venueName;

  const chkBoth = document.getElementById('chk-reset-both-venues');
  if (chkBoth) chkBoth.checked = false;

  const openSec = _getCurrentlyVisibleHaccpSubview();
  const btnCurrent = document.getElementById('btn-reset-preset-current');
  if (btnCurrent) {
    if (openSec) {
      const cfg = ADMIN_HACCP_SECTIONS.find(s => s.key === openSec);
      btnCurrent.textContent = `Solo sezione aperta (${cfg ? cfg.label : openSec})`;
      btnCurrent.classList.remove('hidden');
    } else {
      btnCurrent.classList.add('hidden');
    }
  }

  // Di default: se aperta una singola sezione preseleziona quella, altrimenti tutte le sezioni
  const defaultChecked = openSec ? new Set([openSec]) : new Set(ADMIN_HACCP_SECTIONS.map(s => s.key));
  _renderAdminSectionCheckboxes('reset', defaultChecked);
  updateAdminResetSelectionUI();

  openModal('modal-confirm-admin-reset');
}

function selectAdminResetPreset(preset) {
  const openSec = _getCurrentlyVisibleHaccpSubview();
  document.querySelectorAll('.chk-admin-reset-sec').forEach(chk => {
    if (preset === 'all') chk.checked = true;
    else if (preset === 'none') chk.checked = false;
    else if (preset === 'cucina') chk.checked = chk.dataset.area === 'cucina';
    else if (preset === 'bar') chk.checked = chk.dataset.area === 'bar';
    else if (preset === 'pizzeria') chk.checked = chk.dataset.area === 'pizzeria';
    else if (preset === 'current') chk.checked = (openSec && chk.value === openSec);
  });
  updateAdminResetSelectionUI();
}

function updateAdminResetSelectionUI() {
  const allChks = Array.from(document.querySelectorAll('.chk-admin-reset-sec'));
  const selected = allChks.filter(c => c.checked);
  const countEl = document.getElementById('reset-selected-count-label');
  const btn = document.getElementById('btn-modal-confirm-reset-action');
  const btnLabel = document.getElementById('btn-modal-confirm-reset-label');

  if (countEl) {
    countEl.textContent = `Selezionate: ${selected.length} di ${allChks.length}`;
  }
  if (btn) {
    btn.disabled = selected.length === 0;
  }
  if (btnLabel) {
    if (selected.length === allChks.length && allChks.length > 0) {
      btnLabel.textContent = `Resetta Tutto (${selected.length})`;
    } else if (selected.length > 0) {
      btnLabel.textContent = `Resetta Selezionate (${selected.length})`;
    } else {
      btnLabel.textContent = 'Seleziona almeno una sezione';
    }
  }
}

/**
 * Esegue il reset effettivo delle sole sezioni selezionate inviando la richiesta all'API
 */
async function executeAdminResetHaccp() {
  if (!currentUser || !currentUser.is_admin) {
    showToast("Azione riservata all'amministratore.", "error");
    return;
  }

  const selectedSections = Array.from(document.querySelectorAll('.chk-admin-reset-sec:checked')).map(c => c.value);
  if (selectedSections.length === 0) {
    showToast("Seleziona almeno una sezione da resettare.", "error");
    return;
  }

  const vId = activeVenueId || 1;
  const chkBoth = document.getElementById('chk-reset-both-venues');
  const resetBoth = chkBoth ? chkBoth.checked : false;

  const btn = document.getElementById('btn-modal-confirm-reset-action');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>Registrazione in corso...</span>`;
    if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  }

  try {
    const res = await authFetch('/api/haccp/admin-reset-alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sede_id: vId, both_sedi: resetBoth, sections: selectedSections })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      let errMsg = 'Errore durante il reset dei controlli.';
      if (err.detail) {
        if (typeof err.detail === 'string') errMsg = err.detail;
        else if (Array.isArray(err.detail) && err.detail[0] && err.detail[0].msg) errMsg = err.detail[0].msg;
      }
      throw new Error(errMsg);
    }
    const data = await res.json();
    closeModal('modal-confirm-admin-reset');
    showToast(data.message || 'Reset scadenze completato con successo!', 'success');

    await _reloadActiveHaccpSubviewAfterAdminAction();
  } catch (err) {
    console.error('Errore reset admin HACCP:', err);
    showToast(err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i data-lucide="check-check" class="w-4 h-4"></i><span id="btn-modal-confirm-reset-label">Resetta Sezioni Selezionate</span>`;
      if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
      updateAdminResetSelectionUI();
    }
  }
}

/**
 * Apre la modale di Cancellazione Storico per Sezione (Riservato Admin)
 */
function openAdminClearHistoryModal(preselectSection = null) {
  if (!currentUser || !currentUser.is_admin) {
    showToast("Azione riservata all'amministratore.", "error");
    return;
  }

  const vId = activeVenueId || 1;
  const venueName = vId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';

  const titleEl = document.getElementById('clear-history-modal-venue-name');
  if (titleEl) titleEl.textContent = venueName;

  const chkBoth = document.getElementById('chk-clear-both-venues');
  if (chkBoth) chkBoth.checked = false;

  const openSec = preselectSection || _getCurrentlyVisibleHaccpSubview();
  const btnCurrent = document.getElementById('btn-clear-preset-current');
  if (btnCurrent) {
    if (openSec) {
      const cfg = ADMIN_HACCP_SECTIONS.find(s => s.key === openSec);
      btnCurrent.textContent = `Solo sezione aperta (${cfg ? cfg.label : openSec})`;
      btnCurrent.classList.remove('hidden');
    } else {
      btnCurrent.classList.add('hidden');
    }
  }

  // Per sicurezza: se siamo dentro una singola sezione preseleziona solo quella, altrimenti 0 selezionate
  const defaultChecked = openSec ? new Set([openSec]) : new Set();
  _renderAdminSectionCheckboxes('clear', defaultChecked);
  updateAdminClearSelectionUI();

  openModal('modal-admin-clear-history');
}

function selectAdminClearPreset(preset) {
  const openSec = _getCurrentlyVisibleHaccpSubview();
  document.querySelectorAll('.chk-admin-clear-sec').forEach(chk => {
    if (preset === 'all') chk.checked = true;
    else if (preset === 'none') chk.checked = false;
    else if (preset === 'cucina') chk.checked = chk.dataset.area === 'cucina';
    else if (preset === 'bar') chk.checked = chk.dataset.area === 'bar';
    else if (preset === 'pizzeria') chk.checked = chk.dataset.area === 'pizzeria';
    else if (preset === 'current') chk.checked = (openSec && chk.value === openSec);
  });
  updateAdminClearSelectionUI();
}

function updateAdminClearSelectionUI() {
  const allChks = Array.from(document.querySelectorAll('.chk-admin-clear-sec'));
  const selected = allChks.filter(c => c.checked);
  const countEl = document.getElementById('clear-selected-count-label');
  const btn = document.getElementById('btn-modal-confirm-clear-action');
  const btnLabel = document.getElementById('btn-modal-confirm-clear-label');

  if (countEl) {
    countEl.textContent = `Selezionate: ${selected.length} di ${allChks.length}`;
  }
  if (btn) {
    btn.disabled = selected.length === 0;
  }
  if (btnLabel) {
    if (selected.length > 0) {
      btnLabel.textContent = `Elimina Storico (${selected.length})`;
    } else {
      btnLabel.textContent = 'Seleziona almeno una sezione';
    }
  }
}

async function executeAdminClearHistory() {
  if (!currentUser || !currentUser.is_admin) {
    showToast("Azione riservata all'amministratore.", "error");
    return;
  }

  const selectedSections = Array.from(document.querySelectorAll('.chk-admin-clear-sec:checked')).map(c => c.value);
  if (selectedSections.length === 0) {
    showToast("Seleziona almeno una sezione di cui cancellare lo storico.", "error");
    return;
  }

  const vId = activeVenueId || 1;
  const chkBoth = document.getElementById('chk-clear-both-venues');
  const clearBoth = chkBoth ? chkBoth.checked : false;
  const venueLabel = clearBoth
    ? 'ENTRAMBI I LOCALI (Krügel – Lavis e Cafè L’Incontro – Pergine)'
    : (vId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine');

  const namesList = selectedSections
    .map(k => (ADMIN_HACCP_SECTIONS.find(s => s.key === k)?.label || k))
    .join('\n- ');

  const confirmed = confirm(
    `ATTENZIONE: stai per eliminare DEFINITIVAMENTE lo storico delle seguenti sezioni per ${venueLabel}:\n\n- ${namesList}\n\nQuesta operazione non può essere annullata (le anagrafiche di frigo, mobili e attrezzature resteranno invariate).\n\nVuoi procedere?`
  );
  if (!confirmed) return;

  const btn = document.getElementById('btn-modal-confirm-clear-action');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>Eliminazione in corso...</span>`;
    if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  }

  try {
    const res = await authFetch('/api/haccp/admin-clear-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sede_id: vId, both_sedi: clearBoth, sections: selectedSections })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || 'Errore durante la cancellazione dello storico.');
    }
    const data = await res.json();
    closeModal('modal-admin-clear-history');
    showToast(data.message || 'Storico eliminato con successo.', 'success');

    await _reloadActiveHaccpSubviewAfterAdminAction();
  } catch (err) {
    console.error('Errore cancellazione storico admin HACCP:', err);
    showToast(err.message || 'Errore eliminazione storico.', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i data-lucide="trash-2" class="w-4 h-4"></i><span id="btn-modal-confirm-clear-label">Elimina Storico Selezionato</span>`;
      if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
      updateAdminClearSelectionUI();
    }
  }
}

// ==========================================
// 8.5 HACCP: PULIZIA MOBILI E PIANI DI LAVORO (CUCINA & BAR, CADENZA 7 GIORNI & ETICHETTE)
// ==========================================
let cachedFurnitureByArea = { cucina: [], bar: [], pizzeria: [] };
let cachedNextFurnitureCodeByArea = { cucina: 'M1', bar: 'MB1', pizzeria: 'MP1' };

function _furnitureAreaCfg(area) {
  const norm = area === 'bar' ? 'bar' : (area === 'pizzeria' ? 'pizzeria' : 'cucina');
  if (norm === 'bar') {
    return {
      area: 'bar',
      areaLabel: 'Bar',
      permPrefix: 'haccp.bar.furniture',
      btnAddId: 'btn-add-bar-furniture',
      recordCardId: 'card-record-bar-furniture',
      opInputId: 'bar-furniture-operatore',
      dtInputId: 'bar-furniture-datetime',
      noteInputId: 'bar-furniture-note',
      cardsContainerId: 'bar-furniture-cards-container',
      selectId: 'bar-furniture-select-mobile',
      filterId: 'bar-furniture-history-filter',
      historyTbodyId: 'bar-furniture-history-table-body',
      defaultPrefix: 'MB1',
      codeExample: 'MB1, MB2...',
      labelAreaTag: 'HACCP BAR'
    };
  }
  if (norm === 'pizzeria') {
    return {
      area: 'pizzeria',
      areaLabel: 'Pizzeria',
      permPrefix: 'haccp.pizzeria.furniture',
      btnAddId: 'btn-add-pizzeria-furniture',
      recordCardId: 'card-record-pizzeria-furniture',
      opInputId: 'pizzeria-furniture-operatore',
      dtInputId: 'pizzeria-furniture-datetime',
      noteInputId: 'pizzeria-furniture-note',
      cardsContainerId: 'pizzeria-furniture-cards-container',
      selectId: 'pizzeria-furniture-select-mobile',
      filterId: 'pizzeria-furniture-history-filter',
      historyTbodyId: 'pizzeria-furniture-history-table-body',
      defaultPrefix: 'MP1',
      codeExample: 'MP1, MP2...',
      labelAreaTag: 'HACCP PIZZERIA'
    };
  }
  return {
    area: 'cucina',
    areaLabel: 'Cucina',
    permPrefix: 'haccp.furniture',
    btnAddId: 'btn-add-furniture',
    recordCardId: 'card-record-furniture',
    opInputId: 'furniture-operatore',
    dtInputId: 'furniture-datetime',
    noteInputId: 'furniture-note',
    cardsContainerId: 'furniture-cards-container',
    selectId: 'furniture-select-mobile',
    filterId: 'furniture-history-filter',
    historyTbodyId: 'furniture-history-table-body',
    defaultPrefix: 'M1',
    codeExample: 'M1, M2...',
    labelAreaTag: 'HACCP CUCINA'
  };
}

async function loadHaccpFurniture(area = 'cucina') {
  const cfg = _furnitureAreaCfg(area);
  const btnAdd = document.getElementById(cfg.btnAddId);
  if (btnAdd) {
    if (userHasPermission(`${cfg.permPrefix}.manage`)) btnAdd.classList.remove('hidden');
    else btnAdd.classList.add('hidden');
  }

  const recordCard = document.getElementById(cfg.recordCardId);
  if (recordCard) {
    if (userHasPermission(`${cfg.permPrefix}.record`)) recordCard.classList.remove('hidden');
    else recordCard.classList.add('hidden');
  }

  // Pre-imposta operatore e data/ora nel form rapido
  const opInput = document.getElementById(cfg.opInputId);
  if (opInput && !opInput.value) {
    opInput.value = currentUser?.full_name || currentUser?.username || '';
  }
  const dtInput = document.getElementById(cfg.dtInputId);
  if (dtInput) {
    dtInput.value = formatForDatetimeLocal(new Date());
  }

  try {
    const res = await authFetch(`/api/haccp/furniture/list?sede_id=${activeVenueId}&area=${cfg.area}`);
    if (!res.ok) throw new Error('Impossibile caricare l\'elenco dei mobili.');
    const data = await res.json();
    const list = data.furniture || [];
    cachedFurnitureByArea[cfg.area] = list;
    cachedNextFurnitureCodeByArea[cfg.area] = data.prossimo_codice || cfg.defaultPrefix;

    const container = document.getElementById(cfg.cardsContainerId);
    const selectEl = document.getElementById(cfg.selectId);
    const filterEl = document.getElementById(cfg.filterId);

    if (container) {
      if (list.length === 0) {
        container.innerHTML = `
          <div class="col-span-full p-8 text-center bg-white rounded-2xl border border-dashed border-slate-300 text-slate-500">
            <p class="font-bold text-sm">Nessun mobile configurato per questa area (${cfg.areaLabel}).</p>
            <p class="text-xs mt-1 text-slate-400">Clicca su "+ Aggiungi Nuovo Mobile" per censire il primo piano (es. ${cfg.defaultPrefix}).</p>
          </div>
        `;
      } else {
        container.innerHTML = list.map(f => {
          const isOverdue = f.is_scaduto;
          const statusBadge = isOverdue
            ? `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-black bg-rose-100 text-rose-800 border border-rose-300 animate-pulse">
                <i data-lucide="alert-triangle" class="w-3.5 h-3.5"></i>
                <span>${escapeHtml(f.overdue_text || 'Scaduto: da pulire')}</span>
               </span>`
            : `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                <i data-lucide="check-circle" class="w-3.5 h-3.5"></i>
                <span>Pulito • Scade il ${f.prossima_scadenza_label}</span>
               </span>`;

          const lastDateStr = f.ultima_data ? formatDisplayDateTime(f.ultima_data) : 'Nessuna registrazione';
          const lastOpStr = f.ultimo_operatore ? escapeHtml(f.ultimo_operatore) : '--';

          return `
            <div class="bg-white rounded-2xl border-2 ${isOverdue ? 'border-rose-400 shadow-md bg-rose-50/20' : 'border-slate-200'} p-5 flex flex-col justify-between hover:shadow-lg transition-all space-y-4">
              <div>
                <div class="flex items-start justify-between gap-2">
                  <div class="flex items-center space-x-2.5">
                    <span class="px-3 py-1 rounded-xl bg-purple-600 text-white font-mono font-black text-sm tracking-wider shadow-xs">
                      ${escapeHtml(f.codice)}
                    </span>
                    <div>
                      <h4 class="font-extrabold text-slate-900 text-base leading-tight">${escapeHtml(f.nome)}</h4>
                      <span class="text-[11px] text-purple-700 font-semibold">Sanificazione settimanale (7gg)</span>
                    </div>
                  </div>
                  ${userHasPermission(`${cfg.permPrefix}.manage`) ? `
                    <button onclick="openEditFurnitureModal(${f.id}, '${cfg.area}')" title="Modifica mobile" class="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer">
                      <i data-lucide="pencil" class="w-4 h-4"></i>
                    </button>
                  ` : ''}
                </div>

                <div class="mt-3">
                  ${statusBadge}
                </div>

                <div class="mt-3.5 p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs space-y-1">
                  <div class="flex justify-between text-slate-600">
                    <span>Ultima pulizia:</span>
                    <strong class="font-mono text-slate-800">${lastDateStr}</strong>
                  </div>
                  <div class="flex justify-between text-slate-600">
                    <span>Operatore:</span>
                    <strong class="text-slate-800 truncate max-w-[150px]">${lastOpStr}</strong>
                  </div>
                  ${f.ultime_note ? `
                    <div class="text-[11px] text-slate-500 italic pt-1 border-t border-slate-200/60 truncate" title="${escapeHtml(f.ultime_note)}">
                      "${escapeHtml(f.ultime_note)}"
                    </div>
                  ` : ''}
                </div>
              </div>

              <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                <button type="button" onclick="printFurnitureLabel(${f.id}, '${cfg.area}')" class="px-3 py-2 rounded-xl text-xs font-bold text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200 flex items-center space-x-1.5 transition-colors cursor-pointer active:scale-95">
                  <i data-lucide="printer" class="w-3.5 h-3.5"></i>
                  <span>Etichetta</span>
                </button>
                <button type="button" onclick="quickSelectFurnitureForClean(${f.id}, '${cfg.area}')" class="flex-1 py-2 px-3 rounded-xl text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 shadow-xs flex items-center justify-center space-x-1.5 transition-all cursor-pointer active:scale-95">
                  <i data-lucide="sparkles" class="w-3.5 h-3.5 text-purple-300"></i>
                  <span>Registra Pulizia</span>
                </button>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    // Popola select del form registrazione
    if (selectEl) {
      const currentSelected = selectEl.value;
      selectEl.innerHTML = list.map(f => `
        <option value="${f.id}">${escapeHtml(f.codice)} - ${escapeHtml(f.nome)}</option>
      `).join('');
      if (currentSelected && list.some(f => f.id == currentSelected)) {
        selectEl.value = currentSelected;
      }
    }

    // Popola filtro storico
    if (filterEl) {
      const currentFilter = filterEl.value;
      filterEl.innerHTML = `
        <option value="">Tutti i mobili (${list.length})</option>
        ${list.map(f => `<option value="${f.id}">${escapeHtml(f.codice)} - ${escapeHtml(f.nome)}</option>`).join('')}
      `;
      if (currentFilter) filterEl.value = currentFilter;
    }

    await loadFurnitureHistory(cfg.area);
    renderTabSpecificAlerts();
    lucide.createIcons();
  } catch (err) {
    console.error('Errore caricamento mobili HACCP:', err);
    showToast(err.message || 'Errore nel caricamento dei mobili.', 'error');
  }
}

function quickSelectFurnitureForClean(furnitureId, area = 'cucina') {
  const cfg = _furnitureAreaCfg(area);
  const selectEl = document.getElementById(cfg.selectId);
  if (selectEl) {
    selectEl.value = furnitureId;
  }
  const dtInput = document.getElementById(cfg.dtInputId);
  if (dtInput) dtInput.value = formatForDatetimeLocal(new Date());

  const card = document.getElementById(cfg.recordCardId);
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('ring-4', 'ring-purple-400');
    setTimeout(() => {
      card.classList.remove('ring-4', 'ring-purple-400');
    }, 1200);
  }
}

function openNewFurnitureModal(area = 'cucina') {
  const cfg = _furnitureAreaCfg(area);
  if (!userHasPermission(`${cfg.permPrefix}.manage`)) {
    showToast('Non hai i permessi per configurare i mobili.', 'error');
    return;
  }
  const areaInput = document.getElementById('furniture-new-area');
  if (areaInput) areaInput.value = cfg.area;

  const titleEl = document.getElementById('modal-new-furniture-title');
  const subtitleEl = document.getElementById('modal-new-furniture-subtitle');
  if (titleEl) titleEl.textContent = `Aggiungi Nuovo Mobile ${cfg.areaLabel}`;
  if (subtitleEl) subtitleEl.textContent = `Assegna codice progressivo (${cfg.codeExample}) e nome`;

  const codeInput = document.getElementById('furniture-new-code');
  const nameInput = document.getElementById('furniture-new-name');
  if (codeInput) codeInput.value = cachedNextFurnitureCodeByArea[cfg.area] || cfg.defaultPrefix;
  if (nameInput) {
    nameInput.value = '';
    setTimeout(() => nameInput.focus(), 150);
  }
  openModal('modal-haccp-furniture');
}

async function handleSaveFurnitureSubmit(event) {
  event.preventDefault();
  const area = (document.getElementById('furniture-new-area')?.value || 'cucina').trim();
  const code = (document.getElementById('furniture-new-code')?.value || '').trim().toUpperCase();
  const name = (document.getElementById('furniture-new-name')?.value || '').trim();

  if (!code || !name) {
    showToast('Codice e nome del mobile sono obbligatori.', 'error');
    return;
  }

  try {
    const res = await authFetch('/api/haccp/furniture', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sede_id: activeVenueId,
        codice: code,
        nome: name,
        area: area
      })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore durante la creazione del mobile.');
    }
    const data = await res.json();
    closeModal('modal-haccp-furniture');
    showToast(data.message || 'Nuovo mobile aggiunto con successo!', 'success');
    await loadHaccpFurniture(area);
    await loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore nel salvataggio.', 'error');
  }
}

function openEditFurnitureModal(furnitureId, area = 'cucina') {
  const cfg = _furnitureAreaCfg(area);
  if (!userHasPermission(`${cfg.permPrefix}.manage`)) {
    showToast('Non hai i permessi per modificare i mobili.', 'error');
    return;
  }
  const f = (cachedFurnitureByArea[cfg.area] || []).find(item => item.id === furnitureId);
  if (!f) return;

  document.getElementById('furniture-edit-id').value = f.id;
  const editAreaEl = document.getElementById('furniture-edit-area');
  if (editAreaEl) editAreaEl.value = cfg.area;
  document.getElementById('furniture-edit-code').value = f.codice;
  document.getElementById('furniture-edit-name').value = f.nome;
  openModal('modal-edit-furniture');
}

async function handleEditFurnitureSubmit(event) {
  event.preventDefault();
  const id = document.getElementById('furniture-edit-id')?.value;
  const area = document.getElementById('furniture-edit-area')?.value || 'cucina';
  const code = (document.getElementById('furniture-edit-code')?.value || '').trim().toUpperCase();
  const name = (document.getElementById('furniture-edit-name')?.value || '').trim();

  if (!id || !code || !name) {
    showToast('Codice e nome sono obbligatori.', 'error');
    return;
  }

  try {
    const res = await authFetch(`/api/haccp/furniture/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codice: code, nome: name })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore durante l\'aggiornamento del mobile.');
    }
    const data = await res.json();
    closeModal('modal-edit-furniture');
    showToast(data.message || 'Mobile aggiornato con successo!', 'success');
    await loadHaccpFurniture(area);
    await loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante l\'aggiornamento.', 'error');
  }
}

async function handleDeactivateFurniture() {
  const id = document.getElementById('furniture-edit-id')?.value;
  const area = document.getElementById('furniture-edit-area')?.value || 'cucina';
  if (!id) return;
  if (!confirm('Sei sicuro di voler disattivare questo mobile? Non comparirà più nel registro attivo.')) return;

  try {
    const res = await authFetch(`/api/haccp/furniture/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore durante la disattivazione del mobile.');
    }
    const data = await res.json();
    closeModal('modal-edit-furniture');
    showToast(data.message || 'Mobile disattivato con successo.', 'info');
    await loadHaccpFurniture(area);
    await loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore durante la disattivazione.', 'error');
  }
}

async function handleRecordFurnitureSubmit(event, area = 'cucina') {
  event.preventDefault();
  const cfg = _furnitureAreaCfg(area);
  const mobileId = parseInt(document.getElementById(cfg.selectId)?.value);
  const operatore = (document.getElementById(cfg.opInputId)?.value || '').trim();
  const dtVal = document.getElementById(cfg.dtInputId)?.value;
  const note = (document.getElementById(cfg.noteInputId)?.value || '').trim();

  if (!mobileId || !operatore || !dtVal) {
    showToast('Tutti i campi obbligatori contrassegnati con * devono essere compilati.', 'error');
    return;
  }

  const datePart = dtVal.slice(0, 10);
  const timePart = dtVal.slice(11, 16);

  try {
    const res = await authFetch('/api/haccp/furniture/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sede_id: activeVenueId,
        mobile_id: mobileId,
        data_pulizia: datePart,
        ora_pulizia: timePart,
        operatore: operatore,
        note: note || undefined
      })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore durante il salvataggio della pulizia.');
    }
    const data = await res.json();
    showToast(data.message || 'Pulizia e sanificazione mobile registrata con successo!', 'success');
    const noteEl = document.getElementById(cfg.noteInputId);
    if (noteEl) noteEl.value = '';

    await loadHaccpFurniture(cfg.area);
    await loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore salvataggio registrazione.', 'error');
  }
}

async function loadFurnitureHistory(area = 'cucina') {
  const cfg = _furnitureAreaCfg(area);
  const filterEl = document.getElementById(cfg.filterId);
  const mobileId = filterEl ? filterEl.value : '';
  const tbody = document.getElementById(cfg.historyTbodyId);
  if (!tbody) return;

  try {
    let url = `/api/haccp/furniture/history?sede_id=${activeVenueId}&area=${cfg.area}`;
    if (mobileId) url += `&mobile_id=${encodeURIComponent(mobileId)}`;
    const res = await authFetch(url);
    if (!res.ok) return;
    const data = await res.json();
    const records = data.records || data.history || [];

    if (records.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="py-6 text-center text-slate-400 italic">
            Nessun intervento di pulizia registrato per la selezione.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = records.map(r => {
      const dtFormatted = formatDisplayDateTime(`${r.data_pulizia} ${r.ora_pulizia || '00:00'}`);
      return `
        <tr class="hover:bg-slate-50/80 transition-colors">
          <td class="py-3 px-4 font-mono font-medium text-slate-800 whitespace-nowrap">${dtFormatted}</td>
          <td class="py-3 px-4 whitespace-nowrap">
            <span class="px-2.5 py-0.5 rounded-lg bg-purple-100 text-purple-800 font-mono font-bold text-xs">
              ${escapeHtml(r.mobile_codice || '--')}
            </span>
          </td>
          <td class="py-3 px-4 font-bold text-slate-900">${escapeHtml(r.mobile_nome || '--')}</td>
          <td class="py-3 px-4 text-slate-700 whitespace-nowrap">${escapeHtml(r.operatore)}</td>
          <td class="py-3 px-4 text-slate-600 text-xs italic">${escapeHtml(r.note || '--')}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('Errore caricamento storico pulizia mobili:', err);
  }
}

function printFurnitureLabel(furnitureId, area = 'cucina') {
  const cfg = _furnitureAreaCfg(area);
  const f = (cachedFurnitureByArea[cfg.area] || []).find(item => item.id === furnitureId);
  if (!f) {
    showToast('Mobile non trovato per la stampa etichetta.', 'error');
    return;
  }
  renderAndPrintFurnitureLabels([f], cfg.labelAreaTag);
}

function printAllFurnitureLabels(area = 'cucina') {
  const cfg = _furnitureAreaCfg(area);
  const list = cachedFurnitureByArea[cfg.area] || [];
  if (!list || list.length === 0) {
    showToast('Nessun mobile presente da stampare.', 'info');
    return;
  }
  renderAndPrintFurnitureLabels(list, cfg.labelAreaTag);
}

async function renderAndPrintFurnitureLabels(items, areaTag = 'HACCP', forceBrowserPrint = false) {
  if (!items || items.length === 0) return;

  const venueName = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  const cfg = (typeof getClabelConfig === 'function')
    ? getClabelConfig()
    : { widthMm: 50, heightMm: 40, protocol: 'BROWSER' };

  // 1. Stampa diretta Bluetooth su Clabel CT221D (Android Chrome / Web Bluetooth)
  if (!forceBrowserPrint && cfg.protocol !== 'BROWSER' && typeof isWebBluetoothSupported === 'function' && isWebBluetoothSupported()) {
    const canvases = items.map(f => renderFurnitureLabelToCanvas(f, venueName, areaTag, cfg));
    await printCanvasesViaClabelBluetooth(canvases, cfg);
    return;
  }

  // 2. Fallback stampa di sistema / Browser / Driver USB PC (50x40 mm)
  const wrapper = document.getElementById('printable-label-wrapper');
  if (!wrapper) return;
  wrapper.innerHTML = '';

  const wMm = cfg.widthMm || 50;
  const hMm = cfg.heightMm || 40;
  _applyDynamicPrintPageSize(wMm, hMm);

  items.forEach(f => {
    const div = document.createElement('div');
    div.className = 'haccp-printable-single-label';
    div.style.width = `${wMm}mm`;
    div.style.height = `${hMm}mm`;
    div.style.border = '1.5px solid #000';
    div.style.padding = '2mm 2.5mm';
    div.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    div.style.boxSizing = 'border-box';
    div.style.display = 'flex';
    div.style.flexDirection = 'column';
    div.style.justifyContent = 'space-between';
    div.style.background = '#fff';
    div.style.color = '#000';
    div.style.pageBreakAfter = 'always';
    div.style.overflow = 'hidden';

    div.innerHTML = `
      <div style="font-size: 5.5pt; font-weight: 900; text-transform: uppercase; border-bottom: 1px solid #000; padding-bottom: 0.4mm; display: flex; justify-content: space-between; align-items: center;">
        <span>${escapeHtml(venueName)}</span>
        <span>${escapeHtml(areaTag)}</span>
      </div>
      <div style="flex: 1; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0.8mm 0;">
        <div style="font-size: 16pt; font-weight: 900; text-transform: uppercase; line-height: 1.05; word-break: break-word;">
          ${escapeHtml(f.nome || 'MOBILE HACCP')}
        </div>
      </div>
      <div style="border: 1.8px solid #000; background: #fff; color: #000; padding: 0.8mm 1.5mm; text-align: center;">
        <div style="font-size: 5.8pt; font-weight: 900; text-transform: uppercase;">PULIZIA OGNI 7 GIORNI</div>
        <div style="font-size: 24pt; font-weight: 900; line-height: 1.05;">${escapeHtml(f.codice || 'M1')}</div>
      </div>
    `;
    wrapper.appendChild(div);
  });

  wrapper.classList.remove('hidden');
  window.print();
  setTimeout(() => {
    wrapper.classList.add('hidden');
  }, 1000);
}

// ==========================================
// 8.6 HACCP BAR: PULIZIE DEL BAR (SOTTOSEZIONI PERSONALIZZABILI PER LOCALE)
// ==========================================
let cachedBarCleaningItems = [];

function _formatBarTaskCadenceLabel(days) {
  const d = parseInt(days, 10) || 7;
  if (d === 1) return 'Pulizia giornaliera (1g)';
  if (d === 7) return 'Pulizia settimanale (7gg)';
  if (d === 30) return 'Pulizia mensile (30gg)';
  return `Pulizia ogni ${d} giorni`;
}

async function loadHaccpBarCleaning() {
  const canRecord = userHasPermission('haccp.bar.cleaning.record');
  const canManage = userHasPermission('haccp.bar.cleaning.manage');

  const btnAdd = document.getElementById('btn-add-bar-cleaning-task');
  if (btnAdd) {
    if (canManage) btnAdd.classList.remove('hidden');
    else btnAdd.classList.add('hidden');
  }

  const recordCard = document.getElementById('card-record-bar-cleaning');
  if (recordCard) {
    if (canRecord) recordCard.classList.remove('hidden');
    else recordCard.classList.add('hidden');
  }

  const opInput = document.getElementById('bar-cleaning-operatore');
  if (opInput && !opInput.value) {
    opInput.value = currentUser?.full_name || currentUser?.username || '';
  }
  const dtInput = document.getElementById('bar-cleaning-datetime');
  if (dtInput) {
    dtInput.value = formatForDatetimeLocal(new Date());
  }

  try {
    const res = await authFetch(`/api/haccp/bar/cleaning/overview?sede_id=${activeVenueId}`);
    if (!res.ok) throw new Error('Impossibile caricare le pulizie del Bar.');
    const data = await res.json();
    cachedBarCleaningItems = data.items || [];

    const container = document.getElementById('bar-cleaning-cards-container');
    const selectEl = document.getElementById('bar-cleaning-select-task');
    const filterEl = document.getElementById('bar-cleaning-history-filter');

    if (container) {
      if (cachedBarCleaningItems.length === 0) {
        container.innerHTML = `
          <div class="col-span-full bg-white rounded-2xl border-2 border-dashed border-slate-300 p-8 text-center space-y-3">
            <div class="text-4xl">🧽</div>
            <h4 class="font-bold text-slate-800 text-base">Nessuna sottosezione di pulizia Bar configurata</h4>
            <p class="text-xs text-slate-500">Aggiungi le attività o zone del Bar da monitorare e sanificare periodicamente.</p>
            ${canManage ? `
              <button type="button" onclick="openBarCleaningTaskModal()" class="inline-flex items-center space-x-1.5 px-4 py-2.5 rounded-xl text-xs font-black btn-brand-gold cursor-pointer">
                <i data-lucide="plus" class="w-4 h-4"></i>
                <span>Aggiungi Prima Sottosezione</span>
              </button>
            ` : ''}
          </div>
        `;
      } else {
        container.innerHTML = cachedBarCleaningItems.map(item => {
          const isOverdue = item.is_scaduto;
          const statusBadge = isOverdue
            ? `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-black bg-rose-100 text-rose-800 border border-rose-300 animate-pulse">
                <i data-lucide="alert-triangle" class="w-3.5 h-3.5"></i>
                <span>${escapeHtml(item.overdue_text || 'Scaduta: da pulire')}</span>
               </span>`
            : `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                <i data-lucide="check-circle" class="w-3.5 h-3.5"></i>
                <span>Pulito • Scade il ${item.prossima_scadenza_label}</span>
               </span>`;

          const lastDateStr = item.ultima_data ? formatDisplayDateTime(item.ultima_data) : 'Nessuna registrazione';
          const lastOpStr = item.ultimo_operatore ? escapeHtml(item.ultimo_operatore) : '--';
          const cadenceLabel = _formatBarTaskCadenceLabel(item.cadenza_giorni);

          return `
            <div class="bg-white rounded-2xl border-2 ${isOverdue ? 'border-rose-400 shadow-md bg-rose-50/20' : 'border-slate-200'} p-5 flex flex-col justify-between hover:shadow-lg transition-all space-y-4">
              <div>
                <div class="flex items-start justify-between gap-2">
                  <div class="flex items-start space-x-3 min-w-0">
                    <div class="w-11 h-11 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 flex items-center justify-center text-2xl flex-shrink-0 shadow-xs">
                      ${item.icon || '🧽'}
                    </div>
                    <div class="min-w-0">
                      <h4 class="font-extrabold text-slate-900 text-base leading-tight break-words">${escapeHtml(item.nome)}</h4>
                      <span class="text-[11px] text-amber-700 font-semibold">${cadenceLabel}</span>
                    </div>
                  </div>
                  ${canManage ? `
                    <div class="flex items-center space-x-1 flex-shrink-0">
                      <button type="button" onclick="openBarCleaningTaskModal(${item.id})" class="p-1.5 rounded-lg text-slate-400 hover:text-amber-700 hover:bg-amber-50 border border-transparent hover:border-amber-200 transition-colors cursor-pointer" title="Modifica sottosezione">
                        <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
                      </button>
                      <button type="button" onclick="deleteBarCleaningTask(${item.id})" class="p-1.5 rounded-lg text-slate-400 hover:text-rose-700 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors cursor-pointer" title="Elimina sottosezione">
                        <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                      </button>
                    </div>
                  ` : ''}
                </div>

                ${item.descrizione ? `
                  <p class="mt-2 text-[11px] text-slate-500 leading-relaxed line-clamp-2" title="${escapeHtml(item.descrizione)}">
                    ${escapeHtml(item.descrizione)}
                  </p>
                ` : ''}

                <div class="mt-3">
                  ${statusBadge}
                </div>

                <div class="mt-3.5 p-3 rounded-xl bg-slate-50 border border-slate-100 text-xs space-y-1">
                  <div class="flex justify-between text-slate-600">
                    <span>Ultima pulizia:</span>
                    <strong class="font-mono text-slate-800">${lastDateStr}</strong>
                  </div>
                  <div class="flex justify-between text-slate-600">
                    <span>Operatore:</span>
                    <strong class="text-slate-800 truncate max-w-[150px]">${lastOpStr}</strong>
                  </div>
                  ${item.ultime_note ? `
                    <div class="text-[11px] text-slate-500 italic pt-1 border-t border-slate-200/60 truncate" title="${escapeHtml(item.ultime_note)}">
                      "${escapeHtml(item.ultime_note)}"
                    </div>
                  ` : ''}
                </div>
              </div>

              ${canRecord ? `
                <div class="pt-2 border-t border-slate-100">
                  <button type="button" onclick="quickSelectBarCleaningTask('${escapeHtml(item.key)}')" class="w-full py-2.5 px-3 rounded-xl text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 shadow-xs flex items-center justify-center space-x-1.5 transition-all cursor-pointer active:scale-95">
                    <i data-lucide="sparkles" class="w-3.5 h-3.5"></i>
                    <span>Registra Pulizia</span>
                  </button>
                </div>
              ` : ''}
            </div>
          `;
        }).join('');
      }
    }

    if (recordCard) {
      if (canRecord && cachedBarCleaningItems.length > 0) recordCard.classList.remove('hidden');
      else recordCard.classList.add('hidden');
    }

    if (selectEl) {
      const prevVal = selectEl.value;
      selectEl.innerHTML = cachedBarCleaningItems.map(item => `
        <option value="${escapeHtml(item.key)}">${item.icon || '🧽'} ${escapeHtml(item.nome)}</option>
      `).join('');
      if (prevVal && cachedBarCleaningItems.some(i => i.key === prevVal)) {
        selectEl.value = prevVal;
      }
    }

    if (filterEl) {
      const prevFilter = filterEl.value;
      filterEl.innerHTML = `
        <option value="">Tutte le attività Bar (${cachedBarCleaningItems.length})</option>
        ${cachedBarCleaningItems.map(item => `<option value="${escapeHtml(item.key)}">${item.icon || '🧽'} ${escapeHtml(item.nome)}</option>`).join('')}
      `;
      if (prevFilter && cachedBarCleaningItems.some(i => i.key === prevFilter)) {
        filterEl.value = prevFilter;
      }
    }

    await loadBarCleaningHistory();
    renderTabSpecificAlerts();
    lucide.createIcons();
  } catch (err) {
    console.error('Errore caricamento pulizie Bar:', err);
    showToast(err.message || 'Errore nel caricamento pulizie Bar.', 'error');
  }
}

function selectBarTaskIcon(emoji) {
  const input = document.getElementById('bar-task-icon');
  if (input) input.value = emoji;
  document.querySelectorAll('#bar-task-icon-picker .bar-icon-pill').forEach(btn => {
    const isMatch = btn.textContent.trim() === emoji;
    btn.classList.toggle('ring-2', isMatch);
    btn.classList.toggle('ring-amber-400', isMatch);
    btn.classList.toggle('bg-amber-50', isMatch);
  });
}

function setBarTaskCadence(days) {
  const input = document.getElementById('bar-task-cadenza');
  if (input) input.value = String(days);
}

function openBarCleaningTaskModal(taskId = null) {
  const titleEl = document.getElementById('modal-bar-task-title');
  const idEl = document.getElementById('bar-task-edit-id');
  const nomeEl = document.getElementById('bar-task-nome');
  const iconEl = document.getElementById('bar-task-icon');
  const cadEl = document.getElementById('bar-task-cadenza');
  const descEl = document.getElementById('bar-task-descrizione');

  if (taskId) {
    const existing = cachedBarCleaningItems.find(i => Number(i.id) === Number(taskId));
    if (!existing) {
      showToast('Attività non trovata.', 'error');
      return;
    }
    if (titleEl) titleEl.textContent = 'Modifica Sottosezione Pulizia';
    if (idEl) idEl.value = String(existing.id);
    if (nomeEl) nomeEl.value = existing.nome || '';
    selectBarTaskIcon(existing.icon || '🧽');
    if (cadEl) cadEl.value = String(existing.cadenza_giorni || 7);
    if (descEl) descEl.value = existing.descrizione || '';
  } else {
    if (titleEl) titleEl.textContent = 'Aggiungi Sottosezione Pulizia';
    if (idEl) idEl.value = '';
    if (nomeEl) nomeEl.value = '';
    selectBarTaskIcon('🧽');
    if (cadEl) cadEl.value = '7';
    if (descEl) descEl.value = '';
  }

  openModal('modal-bar-cleaning-task');
  setTimeout(() => {
    if (nomeEl) nomeEl.focus();
  }, 80);
}

async function handleSaveBarCleaningTask(event) {
  event.preventDefault();
  const editId = (document.getElementById('bar-task-edit-id')?.value || '').trim();
  const nome = (document.getElementById('bar-task-nome')?.value || '').trim();
  const icon = (document.getElementById('bar-task-icon')?.value || '🧽').trim() || '🧽';
  const cadenza = parseInt(document.getElementById('bar-task-cadenza')?.value || '7', 10) || 7;
  const descrizione = (document.getElementById('bar-task-descrizione')?.value || '').trim();

  if (!nome) {
    showToast('Inserisci il nome della sottosezione di pulizia.', 'error');
    return;
  }

  try {
    let res;
    if (editId) {
      res = await authFetch(`/api/haccp/bar/cleaning/tasks/${encodeURIComponent(editId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome, icon, cadenza_giorni: cadenza, descrizione })
      });
    } else {
      res = await authFetch('/api/haccp/bar/cleaning/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sede_id: activeVenueId, nome, icon, cadenza_giorni: cadenza, descrizione })
      });
    }

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || 'Errore nel salvataggio della sottosezione.');
    }
    const data = await res.json();
    closeModal('modal-bar-cleaning-task');
    showToast(data.message || 'Sottosezione salvata con successo!', 'success');

    await loadHaccpBarCleaning();
    await loadHaccpAlerts();
  } catch (err) {
    console.error('Errore salvataggio sottosezione Bar:', err);
    showToast(err.message || 'Errore durante il salvataggio.', 'error');
  }
}

async function deleteBarCleaningTask(taskId) {
  const existing = cachedBarCleaningItems.find(i => Number(i.id) === Number(taskId));
  const label = existing ? existing.nome : 'questa sottosezione';
  if (!confirm(`Vuoi eliminare "${label}" dalle Pulizie del Bar?\n\nVerrà rimossa dai controlli e dagli avvisi di scadenza di questo locale (lo storico passato resta comunque conservato nei registri PDF).`)) {
    return;
  }

  try {
    const res = await authFetch(`/api/haccp/bar/cleaning/tasks/${encodeURIComponent(taskId)}`, {
      method: 'DELETE'
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || 'Errore durante l\'eliminazione.');
    }
    const data = await res.json();
    showToast(data.message || 'Sottosezione eliminata con successo.', 'success');

    await loadHaccpBarCleaning();
    await loadHaccpAlerts();
  } catch (err) {
    console.error('Errore eliminazione sottosezione Bar:', err);
    showToast(err.message || 'Errore durante l\'eliminazione.', 'error');
  }
}

function quickSelectBarCleaningTask(taskKey) {
  const selectEl = document.getElementById('bar-cleaning-select-task');
  if (selectEl && taskKey) {
    selectEl.value = taskKey;
  }
  const dtInput = document.getElementById('bar-cleaning-datetime');
  if (dtInput) dtInput.value = formatForDatetimeLocal(new Date());

  const card = document.getElementById('card-record-bar-cleaning');
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('ring-4', 'ring-amber-400');
    setTimeout(() => {
      card.classList.remove('ring-4', 'ring-amber-400');
    }, 1200);
  }
}

async function handleRecordBarCleaningSubmit(event) {
  event.preventDefault();
  const tipoPulizia = document.getElementById('bar-cleaning-select-task')?.value;
  const operatore = (document.getElementById('bar-cleaning-operatore')?.value || '').trim();
  const dtVal = document.getElementById('bar-cleaning-datetime')?.value;
  const note = (document.getElementById('bar-cleaning-note')?.value || '').trim();

  if (!tipoPulizia || !operatore || !dtVal) {
    showToast('Tutti i campi obbligatori contrassegnati con * devono essere compilati.', 'error');
    return;
  }

  const datePart = dtVal.slice(0, 10);
  const timePart = dtVal.slice(11, 16);

  try {
    const res = await authFetch('/api/haccp/bar/cleaning/record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sede_id: activeVenueId,
        tipo_pulizia: tipoPulizia,
        data_esecuzione: datePart,
        ora_esecuzione: timePart,
        operatore: operatore,
        note: note
      })
    });
    if (!res.ok) {
      const err = await res.json();
      throw new Error(err.detail || 'Errore durante la registrazione della pulizia Bar.');
    }
    const data = await res.json();
    showToast(data.message || 'Pulizia Bar registrata con successo!', 'success');
    const noteEl = document.getElementById('bar-cleaning-note');
    if (noteEl) noteEl.value = '';

    await loadHaccpBarCleaning();
    await loadHaccpAlerts();
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Errore salvataggio pulizia Bar.', 'error');
  }
}

async function loadBarCleaningHistory() {
  const filterEl = document.getElementById('bar-cleaning-history-filter');
  const tipoFilter = filterEl ? filterEl.value : '';
  const tbody = document.getElementById('bar-cleaning-history-table-body');
  if (!tbody) return;

  try {
    let url = `/api/haccp/bar/cleaning/history?sede_id=${activeVenueId}`;
    if (tipoFilter) url += `&tipo_pulizia=${encodeURIComponent(tipoFilter)}`;
    const res = await authFetch(url);
    if (!res.ok) return;
    const data = await res.json();
    const records = data.records || data.history || [];

    if (records.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="py-6 text-center text-slate-400 italic">
            Nessun intervento di pulizia Bar registrato per la selezione.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = records.map(r => {
      const dtFormatted = formatDisplayDateTime(`${r.data_esecuzione} ${r.ora_esecuzione || '00:00'}`);
      const nextScad = r.prossima_scadenza ? formatDisplayDate(r.prossima_scadenza) : '--';
      return `
        <tr class="hover:bg-slate-50/80 transition-colors">
          <td class="py-3 px-4 font-mono font-medium text-slate-800 whitespace-nowrap">${dtFormatted}</td>
          <td class="py-3 px-4 font-bold text-slate-900">
            <span class="mr-1.5">${r.icon || '🧽'}</span>${escapeHtml(r.nome_attivita || r.tipo_pulizia)}
          </td>
          <td class="py-3 px-4 text-slate-700 whitespace-nowrap">${escapeHtml(r.operatore)}</td>
          <td class="py-3 px-4 font-mono text-xs text-emerald-700 font-bold whitespace-nowrap">${nextScad}</td>
          <td class="py-3 px-4 text-slate-600 text-xs italic">${escapeHtml(r.note || '--')}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('Errore caricamento storico pulizie Bar:', err);
  }
}

// ==========================================
// 9. GESTIONE UTENTI & PERMESSI (ADMIN)
// ==========================================
async function openUsersManagementModal() {
  if (!currentUser || !currentUser.is_admin) {
    showToast('Pannello riservato all\'amministratore.', 'error');
    return;
  }

  openModal('modal-manage-users');
  closeUserEditor();

  try {
    const [catRes, uRes] = await Promise.all([
      authFetch('/api/users/permissions-catalog'),
      authFetch('/api/users')
    ]);
    const catData = await catRes.json();
    const uData = await uRes.json();

    cachedPermissionsCatalog = catData.catalog || [];
    cachedUsers = uData.users || [];

    renderUsersTable();
  } catch (err) {
    console.error('Errore gestione utenti:', err);
  }
}

function renderUsersTable() {
  const tbody = document.getElementById('users-table-body');
  tbody.innerHTML = '';

  cachedUsers.forEach(u => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-slate-50 transition-colors';

    // Badge Sedi
    let sediHtml = '';
    if (u.is_admin) {
      sediHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-100 text-indigo-800">Tutti i locali (Admin)</span>`;
    } else if (u.authorized_sedi && u.authorized_sedi.length > 0) {
      u.authorized_sedi.forEach(sid => {
        if (sid === 1) sediHtml += `<span class="px-2 py-0.5 rounded text-[10px] font-bold badge-krugel mr-1">Krügel</span>`;
        if (sid === 2) sediHtml += `<span class="px-2 py-0.5 rounded text-[10px] font-bold badge-incontro mr-1">L’Incontro</span>`;
      });
    } else {
      sediHtml = `<span class="px-2 py-0.5 rounded text-[10px] font-semibold text-slate-400">Nessuna sede</span>`;
    }

    const statusBadge = u.is_active
      ? `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">Attivo</span>`
      : `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800">Disattivato</span>`;

    const hasPw = Boolean(u.password_visible);
    const pwCellHtml = hasPw
      ? `<div class="inline-flex items-center space-x-1.5">
           <span id="user-pw-text-${u.id}" data-revealed="0" class="font-mono text-xs font-bold text-slate-800 bg-slate-100 px-2 py-0.5 rounded border border-slate-200 select-all">••••••••</span>
           <button type="button" onclick="toggleUserRowPassword(${u.id})" class="p-1 rounded hover:bg-slate-200 text-slate-500 hover:text-slate-900 cursor-pointer" title="Mostra / Nascondi password">
             <i data-lucide="eye" class="w-3.5 h-3.5"></i>
           </button>
           <button type="button" onclick="copyUserRowPassword(${u.id})" class="p-1 rounded hover:bg-amber-100 text-slate-400 hover:text-amber-700 cursor-pointer" title="Copia password">
             <i data-lucide="copy" class="w-3.5 h-3.5"></i>
           </button>
         </div>`
      : `<span class="text-[11px] text-slate-400 italic" title="Password salvata in formato cifrato prima dell'aggiornamento: sarà visibile al prossimo accesso dell'utente oppure reimpostandola da Modifica">Non ancora registrata in chiaro</span>`;

    let privacyCellHtml = '';
    if (u.privacy_accepted) {
      const dtFmt = u.privacy_accepted_at ? formatDisplayDateTime(u.privacy_accepted_at) : '';
      privacyCellHtml = `
        <div class="flex flex-col items-start gap-1">
          <span class="inline-flex items-center space-x-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
            <span>✅ Confermata</span>
          </span>
          ${dtFmt ? `<span class="text-[10px] font-mono text-slate-500">${escapeHtml(dtFmt)}</span>` : ''}
          <button type="button" onclick="openUserPrivacyRecordModal(${u.id})" class="px-2 py-0.5 rounded text-[10px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 cursor-pointer inline-flex items-center space-x-1">
            <i data-lucide="file-text" class="w-3 h-3"></i>
            <span>Apri Informativa</span>
          </button>
        </div>
      `;
    } else if (u.is_admin) {
      privacyCellHtml = `
        <span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">Titolare (Admin)</span>
      `;
    } else {
      privacyCellHtml = `
        <span class="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">⏳ In attesa (1° accesso)</span>
      `;
    }

    tr.innerHTML = `
      <td class="py-2.5 px-3 font-mono font-bold text-slate-900">${escapeHtml(u.username)}</td>
      <td class="py-2.5 px-3 font-semibold text-slate-800">${escapeHtml(u.full_name)}</td>
      <td class="py-2.5 px-3">${pwCellHtml}</td>
      <td class="py-2.5 px-3">
        ${u.is_admin ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-800">Amministratore</span>' : '<span class="text-slate-600">Standard</span>'}
      </td>
      <td class="py-2.5 px-3">${sediHtml}</td>
      <td class="py-2.5 px-3">${privacyCellHtml}</td>
      <td class="py-2.5 px-3 text-center">${statusBadge}</td>
      <td class="py-2.5 px-3 text-right">
        <div class="inline-flex items-center space-x-1">
          <button onclick="openEditUserForm(${u.id})" class="px-2 py-1 rounded text-xs font-semibold text-indigo-600 hover:bg-indigo-50 border border-indigo-200 cursor-pointer">
            Modifica
          </button>
          ${u.username !== 'admin' ? `
            <button onclick="toggleUserActive(${u.id}, ${u.is_active})" class="px-2 py-1 rounded text-xs font-semibold cursor-pointer ${u.is_active ? 'text-amber-700 hover:bg-amber-50 border border-amber-200' : 'text-emerald-600 hover:bg-emerald-50 border border-emerald-200'}">
              ${u.is_active ? 'Disattiva' : 'Attiva'}
            </button>
            ${(!currentUser || Number(u.id) !== Number(currentUser.id)) ? `
              <button onclick="deleteUserAccount(${u.id}, '${escapeHtml(u.username).replace(/'/g, "\\'")}')" class="px-2 py-1 rounded text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-300 cursor-pointer inline-flex items-center space-x-1" title="Elimina definitivamente questo account">
                <i data-lucide="trash-2" class="w-3 h-3"></i>
                <span>Elimina</span>
              </button>
            ` : ''}
          ` : ''}
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function toggleUserRowPassword(userId) {
  const user = cachedUsers.find(u => Number(u.id) === Number(userId));
  const span = document.getElementById(`user-pw-text-${userId}`);
  if (!user || !span || !user.password_visible) return;
  const isRev = span.dataset.revealed === '1';
  if (isRev) {
    span.textContent = '••••••••';
    span.dataset.revealed = '0';
  } else {
    span.textContent = user.password_visible;
    span.dataset.revealed = '1';
  }
}

async function copyUserRowPassword(userId) {
  const user = cachedUsers.find(u => Number(u.id) === Number(userId));
  if (!user || !user.password_visible) return;
  try {
    await navigator.clipboard.writeText(user.password_visible);
    showToast(`Password di ${user.username} copiata negli appunti.`, 'success');
  } catch (e) {
    showToast(`Password di ${user.username}: ${user.password_visible}`, 'info');
  }
}

function toggleEditorPasswordVisibility() {
  const inp = document.getElementById('form-user-password');
  if (!inp) return;
  inp.type = inp.type === 'password' ? 'text' : 'password';
}

function openCreateUserForm() {
  document.getElementById('user-editor-container').classList.remove('hidden');
  document.getElementById('user-editor-title').textContent = 'Crea Nuovo Account Utente';
  document.getElementById('edit-user-id').value = '';
  document.getElementById('form-user-username').value = '';
  document.getElementById('form-user-username').disabled = false;
  document.getElementById('form-user-fullname').value = '';
  const pwInput = document.getElementById('form-user-password');
  pwInput.value = '';
  pwInput.type = 'password';
  pwInput.required = true;
  pwInput.placeholder = 'Minimo 4 caratteri';
  const hint = document.getElementById('form-user-current-pw-hint');
  if (hint) {
    hint.textContent = '';
    hint.classList.add('hidden');
  }
  document.getElementById('form-user-isadmin').checked = false;
  document.getElementById('form-user-isactive').checked = true;

  renderPermissionsMatrix({});
}

function openEditUserForm(userId) {
  const user = cachedUsers.find(u => u.id === userId);
  if (!user) return;

  document.getElementById('user-editor-container').classList.remove('hidden');
  document.getElementById('user-editor-title').textContent = `Modifica Account: ${user.username}`;
  document.getElementById('edit-user-id').value = user.id;
  document.getElementById('form-user-username').value = user.username;
  document.getElementById('form-user-username').disabled = true; // Non modificare username
  document.getElementById('form-user-fullname').value = user.full_name;
  const pwInput = document.getElementById('form-user-password');
  pwInput.value = '';
  pwInput.type = 'password';
  pwInput.required = false;
  pwInput.placeholder = 'Lascia vuoto per mantenere quella attuale';
  const hint = document.getElementById('form-user-current-pw-hint');
  if (hint) {
    if (user.password_visible) {
      hint.innerHTML = `Password attuale: <strong class="font-mono bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded text-slate-900 select-all">${escapeHtml(user.password_visible)}</strong>`;
      hint.classList.remove('hidden');
    } else {
      hint.textContent = 'Imposta una nuova password qui sopra per renderla visibile in elenco.';
      hint.classList.remove('hidden');
    }
  }
  document.getElementById('form-user-isadmin').checked = user.is_admin;
  document.getElementById('form-user-isactive').checked = user.is_active;

  // Mappa permessi esistenti: { sede_id: [permCode1, permCode2] }
  const assigned = {};
  if (user.permissions) {
    user.permissions.forEach(p => {
      if (!assigned[p.sede_id]) assigned[p.sede_id] = [];
      assigned[p.sede_id].push(p.permesso);
    });
  }

  renderPermissionsMatrix(assigned);
  toggleAdminCheckboxInEditor(document.getElementById('form-user-isadmin'));
}

function closeUserEditor() {
  document.getElementById('user-editor-container').classList.add('hidden');
}

function toggleAdminCheckboxInEditor(checkbox) {
  const matrix = document.getElementById('permissions-matrix-container');
  if (checkbox.checked) {
    matrix.classList.add('opacity-40', 'pointer-events-none');
  } else {
    matrix.classList.remove('opacity-40', 'pointer-events-none');
  }
}

function renderPermissionsMatrix(assignedMap = {}) {
  const container = document.getElementById('permissions-matrix-venues');
  container.innerHTML = '';

  const sedi = [
    { id: 1, name: 'Krügel – Lavis', badgeClass: 'badge-krugel' },
    { id: 2, name: 'Cafè L’Incontro – Pergine', badgeClass: 'badge-incontro' }
  ];

  sedi.forEach(s => {
    const venueCard = document.createElement('div');
    venueCard.className = 'p-4 rounded-xl border border-slate-200 bg-white space-y-3';

    let sectionsHtml = '';
    cachedPermissionsCatalog.forEach(cat => {
      let permsCheckboxes = '';
      cat.permissions.forEach(p => {
        const isChecked = assignedMap[s.id] && assignedMap[s.id].includes(p.code);
        permsCheckboxes += `
          <label class="flex items-center space-x-2 text-xs cursor-pointer hover:bg-slate-50 p-1 rounded">
            <input type="checkbox" data-sede="${s.id}" data-perm="${p.code}" ${isChecked ? 'checked' : ''}
              onchange="handlePermCheckboxConflict(this)"
              class="perm-checkbox rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5">
            <span class="text-slate-700">${p.label}</span>
          </label>
        `;
      });

      const secLower = (cat.section || '').toLowerCase();
      const isBarSec = secLower.includes('haccp bar');
      const isCucinaSec = secLower.includes('haccp cucina');
      const isPizzeriaSec = secLower.includes('haccp pizzeria');
      const secHeaderColor = isBarSec
        ? 'text-amber-700'
        : (isPizzeriaSec ? 'text-rose-700' : (isCucinaSec ? 'text-emerald-700' : 'text-slate-500'));

      sectionsHtml += `
        <div class="border-t border-slate-100 pt-2">
          <span class="font-bold text-[11px] uppercase tracking-wider ${secHeaderColor} block mb-1">${cat.section}</span>
          <div class="space-y-1 pl-1">
            ${permsCheckboxes}
          </div>
        </div>
      `;
    });

    venueCard.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
        <span class="font-bold text-xs ${s.badgeClass} px-2 py-0.5 rounded">${s.name}</span>
        <div class="flex flex-wrap items-center gap-1.5">
          <button type="button" onclick="selectPresetPermsForVenue(${s.id}, 'cucina')" class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 font-bold cursor-pointer">Solo Cucina</button>
          <button type="button" onclick="selectPresetPermsForVenue(${s.id}, 'bar')" class="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 hover:bg-amber-100 border border-amber-200 font-bold cursor-pointer">Solo Bar</button>
          <button type="button" onclick="selectPresetPermsForVenue(${s.id}, 'pizzeria')" class="text-[10px] px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 font-bold cursor-pointer">Solo Pizzeria</button>
          <button type="button" onclick="selectAllPermsForVenue(${s.id}, true)" class="text-[10px] text-indigo-600 hover:underline font-semibold cursor-pointer">Tutti</button>
          <span class="text-slate-300">&bull;</span>
          <button type="button" onclick="selectAllPermsForVenue(${s.id}, false)" class="text-[10px] text-slate-500 hover:underline cursor-pointer">Nessuno</button>
        </div>
      </div>
      <div class="space-y-2">
        ${sectionsHtml}
      </div>
    `;

    container.appendChild(venueCard);
  });
}

function handlePermCheckboxConflict(cb) {
  if (!cb || !cb.checked) return;
  const sedeId = cb.dataset.sede;
  const perm = cb.dataset.perm;
  // Evita conflitto tra "tutti i prezzi" e "solo periodo prezzo più basso senza prezzi"
  if (perm === 'fatture.view_best_period') {
    const fullCb = document.querySelector(`input[data-sede="${sedeId}"][data-perm="fatture.view"]`);
    if (fullCb) fullCb.checked = false;
  } else if (perm === 'fatture.view') {
    const limitedCb = document.querySelector(`input[data-sede="${sedeId}"][data-perm="fatture.view_best_period"]`);
    if (limitedCb) limitedCb.checked = false;
  }
}

function selectAllPermsForVenue(sedeId, checkState) {
  const checkboxes = document.querySelectorAll(`input[data-sede="${sedeId}"]`);
  checkboxes.forEach(cb => {
    if (checkState && cb.dataset.perm === 'fatture.view_best_period') {
      cb.checked = false; // "Tutti" abilita la vista completa fatture.view
    } else {
      cb.checked = checkState;
    }
  });
}

function selectPresetPermsForVenue(sedeId, preset) {
  const targetList = preset === 'bar'
    ? BAR_HACCP_PERMS
    : (preset === 'pizzeria' ? PIZZERIA_HACCP_PERMS : KITCHEN_HACCP_PERMS);
  const checkboxes = document.querySelectorAll(`input[data-sede="${sedeId}"]`);
  checkboxes.forEach(cb => {
    cb.checked = targetList.includes(cb.dataset.perm);
  });
}

async function handleSaveUserSubmit(event) {
  event.preventDefault();
  const editId = document.getElementById('edit-user-id').value;
  const username = document.getElementById('form-user-username').value.trim();
  const fullName = document.getElementById('form-user-fullname').value.trim();
  const password = document.getElementById('form-user-password').value;
  const isAdmin = document.getElementById('form-user-isadmin').checked;
  const isActive = document.getElementById('form-user-isactive').checked;

  // Raccogli permessi selezionati
  const permissions = [];
  if (!isAdmin) {
    const checkboxes = document.querySelectorAll('.perm-checkbox:checked');
    checkboxes.forEach(cb => {
      permissions.push({
        sede_id: parseInt(cb.dataset.sede),
        permesso: cb.dataset.perm
      });
    });
  }

  const payload = {
    username: username,
    full_name: fullName,
    is_admin: isAdmin,
    is_active: isActive,
    permissions: permissions
  };
  if (password) payload.password = password;

  try {
    let res;
    if (editId) {
      res = await authFetch(`/api/users/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      res = await authFetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    const data = await res.json();
    showToast(data.message);
    closeUserEditor();

    // Ricarica lista utenti
    const uRes = await authFetch('/api/users');
    const uData = await uRes.json();
    cachedUsers = uData.users || [];
    renderUsersTable();
  } catch (err) {
    console.error(err);
  }
}

async function toggleUserActive(userId, currentActive) {
  const actionText = currentActive ? 'disattivare' : 'riattivare';
  if (!confirm(`Sei sicuro di voler ${actionText} questo account? Tutte le sessioni attive verranno immediatamente revocate.`)) return;

  try {
    const res = await authFetch(`/api/users/${userId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !currentActive })
    });
    const data = await res.json();
    showToast(data.message);

    const uRes = await authFetch('/api/users');
    const uData = await uRes.json();
    cachedUsers = uData.users || [];
    renderUsersTable();
  } catch (err) {
    console.error(err);
  }
}

async function deleteUserAccount(userId, username) {
  if (!confirm(`ATTENZIONE: vuoi eliminare DEFINITIVAMENTE l'account "${username}"?\n\nVerranno revocate immediatamente tutte le sessioni attive e rimossi l'account e tutti i suoi permessi. L'operazione non può essere annullata.`)) {
    return;
  }

  try {
    const res = await authFetch(`/api/users/${userId}`, {
      method: 'DELETE'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.detail || 'Impossibile eliminare l\'account.');
    }

    // Se l'editor era aperto su questo utente, chiudilo
    const editIdEl = document.getElementById('edit-user-id');
    if (editIdEl && Number(editIdEl.value) === Number(userId)) {
      closeUserEditor();
    }

    showToast(data.message || `Account "${username}" eliminato definitivamente.`, 'success');

    const uRes = await authFetch('/api/users');
    const uData = await uRes.json();
    cachedUsers = uData.users || [];
    renderUsersTable();
  } catch (err) {
    console.error('Errore eliminazione account:', err);
    showToast(err.message || 'Errore durante l\'eliminazione dell\'account.', 'error');
  }
}

let activePrivacyArchiveRecord = null;

async function openUserPrivacyRecordModal(userId) {
  const bodyEl = document.getElementById('privacy-archive-modal-body');
  const titleEl = document.getElementById('privacy-archive-modal-title');
  const printBtn = document.getElementById('btn-print-privacy-archive');
  if (!bodyEl) return;

  activePrivacyArchiveRecord = null;
  if (titleEl) titleEl.textContent = 'Informativa sulla Privacy Conservata';
  if (printBtn) printBtn.classList.remove('hidden');
  bodyEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">Caricamento ricevuta privacy...</div>`;
  openModal('modal-privacy-archive');

  try {
    const res = await authFetch(`/api/users/${userId}/privacy`);
    const rec = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(rec.detail || 'Impossibile caricare i dati privacy dell\'utente.');
    }
    activePrivacyArchiveRecord = rec;
    if (titleEl) {
      titleEl.textContent = `Informativa Privacy – ${rec.full_name || rec.username}`;
    }

    const acceptedDateStr = rec.privacy_accepted_at ? formatDisplayDateTime(rec.privacy_accepted_at) : '--';
    const statusBanner = rec.privacy_accepted
      ? `<div class="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-start space-x-2.5">
           <i data-lucide="check-circle-2" class="w-5 h-5 text-emerald-600 flex-shrink-0 mt-0.5"></i>
           <div class="text-xs leading-relaxed">
             <strong class="block text-emerald-900">Conferma registrata e archiviata correttamente</strong>
             <span>L'utente ha confermato la presa visione dell'informativa il <strong class="font-mono">${escapeHtml(acceptedDateStr)}</strong>.</span>
           </div>
         </div>`
      : `<div class="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-start space-x-2.5">
           <i data-lucide="clock" class="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5"></i>
           <div class="text-xs leading-relaxed">
             <strong class="block">In attesa di conferma</strong>
             <span>L'utente non ha ancora effettuato il primo accesso per confermare questa informativa.</span>
           </div>
         </div>`;

    bodyEl.innerHTML = `
      ${statusBanner}
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200">
        <div>
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Utente / Operatore</span>
          <strong class="text-slate-900">${escapeHtml(rec.full_name || rec.username)}</strong>
          <span class="font-mono text-slate-500">(@${escapeHtml(rec.username)})</span>
        </div>
        <div>
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Data e Ora Conferma</span>
          <strong class="font-mono text-slate-900">${escapeHtml(acceptedDateStr)}</strong>
        </div>
        <div>
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Versione Informativa</span>
          <strong class="font-mono text-slate-800">${escapeHtml(rec.privacy_version || '--')}</strong>
        </div>
        <div>
          <span class="text-[10px] font-bold uppercase text-slate-400 block">Indirizzo IP Registrazione</span>
          <strong class="font-mono text-slate-800">${escapeHtml(rec.privacy_accepted_ip || 'Non rilevato')}</strong>
        </div>
      </div>

      ${rec.privacy_accepted ? `
        <div class="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 text-xs text-indigo-950">
          <span class="text-[10px] font-black uppercase tracking-wider text-indigo-700 block mb-1">☑ Dichiarazione spuntata dall'utente</span>
          <p class="italic leading-relaxed">"${escapeHtml(rec.declaration || '')}"</p>
        </div>
      ` : ''}

      <div>
        <span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 block mb-1.5">Testo integrale dell'informativa conservata</span>
        <div class="p-4 rounded-xl bg-white border border-slate-200 text-xs text-slate-700 leading-relaxed whitespace-pre-line max-h-[38vh] overflow-y-auto select-text">
          ${escapeHtml(rec.policy_text || '')}
        </div>
      </div>
    `;
    if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
  } catch (err) {
    bodyEl.innerHTML = `<div class="p-6 text-center text-xs text-rose-600 font-semibold">${escapeHtml(err.message || 'Errore nel caricamento.')}</div>`;
  }
}

async function openCurrentPrivacyPolicyPreview() {
  const bodyEl = document.getElementById('privacy-archive-modal-body');
  const titleEl = document.getElementById('privacy-archive-modal-title');
  const printBtn = document.getElementById('btn-print-privacy-archive');
  if (!bodyEl) return;

  activePrivacyArchiveRecord = null;
  if (titleEl) titleEl.textContent = 'Testo Ufficiale Informativa Privacy (GDPR)';
  if (printBtn) printBtn.classList.remove('hidden');
  bodyEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">Caricamento informativa...</div>`;
  openModal('modal-privacy-archive');

  try {
    const policy = await fetchPrivacyPolicyData();
    activePrivacyArchiveRecord = {
      is_preview: true,
      title: policy.title,
      privacy_version: policy.version,
      declaration: policy.declaration,
      policy_text: policy.text
    };
    bodyEl.innerHTML = `
      <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-center justify-between gap-2">
        <span>Testo mostrato obbligatoriamente a ogni utente al primo accesso.</span>
        <span class="font-mono font-bold px-2 py-0.5 rounded bg-white border border-slate-300 text-slate-800">${escapeHtml(policy.version || '')}</span>
      </div>
      <div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950">
        <span class="text-[10px] font-black uppercase tracking-wider text-emerald-700 block mb-1">Casella di conferma obbligatoria</span>
        <p class="font-semibold leading-relaxed">☑ ${escapeHtml(policy.declaration || '')}</p>
      </div>
      <div class="p-4 rounded-xl bg-white border border-slate-200 text-xs text-slate-700 leading-relaxed whitespace-pre-line max-h-[45vh] overflow-y-auto select-text">
        ${escapeHtml(policy.text || '')}
      </div>
    `;
  } catch (err) {
    bodyEl.innerHTML = `<div class="p-6 text-center text-xs text-rose-600 font-semibold">${escapeHtml(err.message || 'Errore nel caricamento.')}</div>`;
  }
}

function printPrivacyArchiveRecord() {
  if (!activePrivacyArchiveRecord) return;
  const r = activePrivacyArchiveRecord;
  const acceptedDateStr = r.privacy_accepted_at ? formatDisplayDateTime(r.privacy_accepted_at) : 'Non ancora confermata';
  const win = window.open('', '_blank', 'width=820,height=900');
  if (!win) {
    showToast('Consenti i popup nel browser per stampare o salvare in PDF l\'informativa.', 'warning');
    return;
  }
  const metaHtml = r.is_preview
    ? `<p><strong>Documento:</strong> Testo ufficiale informativa privacy &bull; <strong>Versione:</strong> ${escapeHtml(r.privacy_version || '')}</p>`
    : `
      <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:12px;">
        <tr>
          <td style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;width:32%;"><strong>Utente / Operatore</strong></td>
          <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(r.full_name || r.username)} (@${escapeHtml(r.username)})</td>
        </tr>
        <tr>
          <td style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;"><strong>Stato Conferma</strong></td>
          <td style="padding:8px;border:1px solid #cbd5e1;">${r.privacy_accepted ? 'CONFERMATA' : 'IN ATTESA'}</td>
        </tr>
        <tr>
          <td style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;"><strong>Data e Ora Conferma</strong></td>
          <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(acceptedDateStr)}</td>
        </tr>
        <tr>
          <td style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;"><strong>Versione Informativa</strong></td>
          <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(r.privacy_version || '')}</td>
        </tr>
        <tr>
          <td style="padding:8px;border:1px solid #cbd5e1;background:#f8fafc;"><strong>Indirizzo IP</strong></td>
          <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(r.privacy_accepted_ip || 'Non rilevato')}</td>
        </tr>
      </table>
      <div style="padding:10px 12px;border:1px solid #10b981;background:#ecfdf5;border-radius:8px;font-size:12px;margin-bottom:14px;">
        <strong>Dichiarazione confermata:</strong><br/>
        [X] ${escapeHtml(r.declaration || '')}
      </div>
    `;

  win.document.write(`<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8">
  <title>Informativa Privacy - ${escapeHtml(r.full_name || r.username || 'GDPR')}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; padding: 28px; line-height: 1.5; }
    h1 { font-size: 18px; margin: 0 0 4px 0; }
    .sub { font-size: 12px; color: #475569; margin: 0 0 16px 0; }
    pre { font-family: Arial, Helvetica, sans-serif; white-space: pre-wrap; font-size: 12px; background: #ffffff; border: 1px solid #cbd5e1; padding: 14px; border-radius: 8px; }
  </style>
</head>
<body>
  <h1>${escapeHtml(r.title || 'Informativa sul Trattamento dei Dati Personali (GDPR)')}</h1>
  <p class="sub">Krügel – Lavis &amp; Cafè L’Incontro – Pergine &bull; P.IVA 02562290227</p>
  ${metaHtml}
  <pre>${escapeHtml(r.policy_text || '')}</pre>
  <script>window.onload = function(){ window.print(); };</script>
</body>
</html>`);
  win.document.close();
}

// ==========================================
// 10. FATTURE & PREZZI (ESISTENTI PRESERVATE)
// ==========================================
async function loadAnalytics() {
  const months = document.getElementById('analytics-months').value || 6;
  const search = document.getElementById('analytics-search').value.trim();
  const categoria = document.getElementById('analytics-category-filter').value;

  let url = `/api/analytics/purchases?months=${months}`;
  if (activeVenueId) url += `&sede_id=${activeVenueId}`;
  if (categoria) url += `&categoria=${encodeURIComponent(categoria)}`;
  if (search) url += `&fornitore=${encodeURIComponent(search)}`;

  try {
    const [kpiRes, dataRes] = await Promise.all([
      authFetch(`/api/analytics/summary?months=${months}${activeVenueId ? `&sede_id=${activeVenueId}` : ''}`),
      authFetch(url)
    ]);

    const kpiData = await kpiRes.json();
    const tableData = await dataRes.json();

    document.getElementById('kpi-total-spend').textContent = formatCurrency(kpiData.kpi.spesa_netta_totale);
    document.getElementById('kpi-mapped-products').textContent = kpiData.kpi.prodotti_mappati;

    let krugelSpend = 0;
    let incontroSpend = 0;
    let krugelCount = 0;
    let incontroCount = 0;
    kpiData.spesa_sedi.forEach(s => {
      if (s.id === 1) {
        krugelSpend = s.spesa_sede || 0;
        krugelCount = s.num_fatture || 0;
      }
      if (s.id === 2) {
        incontroSpend = s.spesa_sede || 0;
        incontroCount = s.num_fatture || 0;
      }
    });

    document.getElementById('kpi-spend-krugel').textContent = formatCurrency(krugelSpend);
    document.getElementById('kpi-krugel-sub').textContent = `${krugelCount} fatture`;
    document.getElementById('kpi-spend-incontro').textContent = formatCurrency(incontroSpend);
    document.getElementById('kpi-incontro-sub').textContent = `${incontroCount} fatture`;

    loadCategoriesFilter();
    renderAnalyticsTable(tableData.items, search);
    updateUnassignedBadge();
  } catch (err) {
    console.error('Errore analisi acquisti:', err);
  }
}

async function loadCategoriesFilter() {
  const sel = document.getElementById('analytics-category-filter');
  if (sel.children.length > 1) return;

  try {
    const res = await authFetch('/api/analytics/categories');
    const d = await res.json();
    d.categories.forEach(cat => {
      const opt = document.createElement('option');
      opt.value = cat;
      opt.textContent = cat;
      sel.appendChild(opt);
    });
  } catch (err) {
    console.error(err);
  }
}

function renderAnalyticsTable(items, searchTerm = '') {
  const tbody = document.getElementById('analytics-table-body');
  tbody.innerHTML = '';

  let filtered = items;
  if (searchTerm) {
    const st = searchTerm.toLowerCase();
    filtered = items.filter(it =>
      it.prodotto_nome.toLowerCase().includes(st) ||
      it.fornitore.toLowerCase().includes(st) ||
      it.categoria.toLowerCase().includes(st)
    );
  }

  if (!filtered || filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="py-12 text-center text-slate-400">
          <div class="flex flex-col items-center justify-center space-y-2">
            <i data-lucide="package-search" class="w-8 h-8 text-slate-300"></i>
            <span class="text-sm font-medium">Nessun acquisto trovato per il periodo e i filtri selezionati.</span>
          </div>
        </td>
      </tr>
    `;
    lucide.createIcons();
    return;
  }

  let unmappedCount = 0;

  filtered.forEach(it => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-indigo-50/40 transition-colors cursor-pointer group';
    tr.onclick = () => openDrilldown(it);

    if (!it.is_mapped) unmappedCount++;

    let sediBadges = '';
    it.sedi.forEach(s => {
      if (s === 'Krügel') sediBadges += `<span class="px-2 py-0.5 rounded text-[10px] font-semibold badge-krugel mr-1">Krügel</span>`;
      else if (s === 'Cafè L’Incontro') sediBadges += `<span class="px-2 py-0.5 rounded text-[10px] font-semibold badge-incontro mr-1">L’Incontro</span>`;
      else sediBadges += `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 mr-1">${s}</span>`;
    });

    let deltaBadge = `<span class="text-slate-400 text-xs">0%</span>`;
    if (it.variazione_perc > 0) {
      const color = it.variazione_perc > 10 ? 'text-amber-600 bg-amber-50' : 'text-slate-600 bg-slate-50';
      deltaBadge = `<span class="px-2 py-0.5 rounded text-[11px] font-bold ${color}">+${it.variazione_perc}%</span>`;
    }

    const isUnmapped = !it.is_mapped;
    const cleanDesc = (it.prodotto_nome || '').replace('[Da Mappare] ', '').replace(/'/g, "\\'");
    const prodDisplay = isUnmapped
      ? `<div class="flex items-center space-x-1.5">
           <button onclick="event.stopPropagation(); openProductMappingModal({id: null, descrizione: '${cleanDesc}'})" title="Clicca qui per associare questo prodotto" class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-200 transition-colors shadow-xs">
             ⚠️ Da mappare
           </button>
           <span class="font-medium text-slate-800 truncate max-w-xs">${it.prodotto_nome.replace('[Da Mappare] ', '')}</span>
         </div>`
      : `<div><strong class="font-bold text-slate-900 block group-hover:text-indigo-600 transition-colors">${it.prodotto_nome}</strong><span class="text-[11px] text-slate-500">${it.categoria}</span></div>`;

    tr.innerHTML = `
      <td class="py-3 px-4">${prodDisplay}</td>
      <td class="py-3 px-4">
        <span class="font-medium text-slate-800 block">${it.fornitore}</span>
        <span class="text-[11px] text-slate-400">P.IVA: ${it.fornitore_piva || 'N.D.'}</span>
      </td>
      <td class="py-3 px-4">${sediBadges}</td>
      <td class="py-3 px-4 text-right">
        <span class="font-semibold text-slate-900">${formatQty(it.quantita_fatturata)}</span>
        <span class="text-xs font-bold text-indigo-700 ml-1">${it.unita_base}</span>
        <span class="block text-[10px] text-slate-400">${it.confezione_desc}</span>
      </td>
      <td class="py-3 px-4 text-right text-slate-600 font-mono">${formatCurrency(it.prezzo_min)} / ${it.unita_base}</td>
      <td class="py-3 px-4 text-right font-mono bg-indigo-50/40 text-indigo-900 font-black text-sm">
        ${formatCurrency(it.prezzo_medio_ponderato)} <span class="text-[10px] font-normal text-indigo-600">/ ${it.unita_base}</span>
      </td>
      <td class="py-3 px-4 text-right text-slate-600 font-mono">${formatCurrency(it.prezzo_max)} / ${it.unita_base}</td>
      <td class="py-3 px-4 text-right">${deltaBadge}</td>
      <td class="py-3 px-4 text-center">
        <span class="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-700 group-hover:bg-indigo-100 group-hover:text-indigo-800">
          ${it.num_fatture} doc <i data-lucide="chevron-right" class="w-3 h-3 ml-0.5"></i>
        </span>
      </td>
    `;
    tbody.appendChild(tr);
  });

  const unmappedEl = document.getElementById('kpi-unmapped-alert');
  if (unmappedEl) {
    unmappedEl.textContent = `${unmappedCount} righe da associare a prodotti`;
    if (unmappedCount > 0) unmappedEl.className = 'text-xs text-amber-600 mt-1 font-bold';
    else unmappedEl.className = 'text-xs text-slate-400 mt-1';
  }

  lucide.createIcons();
}

// Drilldown Tracciabilità Righe Prezzo
async function openDrilldown(item) {
  currentDrilldownContext = item;
  document.getElementById('drilldown-title').textContent = item.prodotto_nome;
  document.getElementById('drilldown-category').textContent = item.categoria;
  document.getElementById('drilldown-subtitle').textContent = `Fornitore: ${item.fornitore} (P.IVA ${item.fornitore_piva || 'N.D.'}) • Unità base: ${item.unita_base}`;

  if (!item.is_mapped) {
    document.getElementById('drilldown-banner-text').innerHTML = `
      <span class="font-bold text-amber-900">⚠️ Prodotto non ancora associato:</span>
      <span class="text-indigo-900 ml-1">clicca su "Associa Prodotto Ora" per normalizzare l'unità di misura e confrontare i prezzi.</span>
    `;
    const btnMap = document.querySelector('#drilldown-conversion-banner button');
    if (btnMap) btnMap.textContent = 'Associa Prodotto Ora';
  } else {
    document.getElementById('drilldown-banner-text').textContent = `Fattore di conversione confezione: ${item.confezione_desc} • Prezzo Medio Ponderato: ${formatCurrency(item.prezzo_medio_ponderato)} / ${item.unita_base}`;
    const btnMap = document.querySelector('#drilldown-conversion-banner button');
    if (btnMap) btnMap.textContent = 'Modifica Conversione';
  }

  const months = document.getElementById('analytics-months').value || 6;
  let url = `/api/analytics/drilldown?months=${months}&fornitore=${encodeURIComponent(item.fornitore)}`;
  if (item.prodotto_id) url += `&prodotto_id=${item.prodotto_id}`;
  else url += `&raw_description=${encodeURIComponent(item.prodotto_nome.replace('[Da Mappare] ', ''))}`;
  if (activeVenueId) url += `&sede_id=${activeVenueId}`;

  const tbody = document.getElementById('drilldown-table-body');
  tbody.innerHTML = `<tr><td colspan="10" class="py-8 text-center text-slate-400">Caricamento tracciabilità righe...</td></tr>`;
  openModal('modal-drilldown');

  try {
    const res = await authFetch(url);
    const d = await res.json();
    tbody.innerHTML = '';

    if (!d.lines || d.lines.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" class="py-8 text-center text-slate-400">Nessuna riga di fattura trovata.</td></tr>`;
      return;
    }

    d.lines.forEach(l => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition-colors';

      let venueBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-semibold badge-unassigned">Non assegnata</span>`;
      if (l.sede_nome === 'Krügel') venueBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-semibold badge-krugel">Krügel</span>`;
      else if (l.sede_nome === 'Cafè L’Incontro') venueBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-semibold badge-incontro">Cafè L’Incontro</span>`;

      let ncBadge = '';
      if (l.is_credit_note) {
        ncBadge = `<span class="ml-1 px-1.5 py-0.2 rounded text-[9px] font-bold badge-nc">NC (Storno)</span>`;
      }

      let scontoStr = '-';
      if (l.sconto_percentuale > 0) scontoStr = `-${l.sconto_percentuale}%`;
      else if (l.sconto_importo > 0) scontoStr = `-${formatCurrency(l.sconto_importo)}`;

      tr.innerHTML = `
        <td class="py-2.5 px-3">
          <span class="font-bold text-slate-800 block">${l.numero_documento} ${ncBadge}</span>
          <span class="text-[10px] text-slate-500">${l.data_documento}</span>
        </td>
        <td class="py-2.5 px-3">${venueBadge}</td>
        <td class="py-2.5 px-3 font-mono text-slate-600">${l.riferimento_ddt_numero ? `${l.riferimento_ddt_numero} (${l.riferimento_ddt_data || ''})` : '-'}</td>
        <td class="py-2.5 px-3">
          <span class="font-medium text-slate-900 block">${l.descrizione_originale}</span>
          <span class="text-[10px] text-slate-400 font-mono">Cod: ${l.codice_articolo || 'N.D.'} • Linea #${l.numero_linea}</span>
        </td>
        <td class="py-2.5 px-3 text-right font-medium text-slate-800">${formatQty(l.quantita_originale)} ${l.um_originale}</td>
        <td class="py-2.5 px-3 text-right text-slate-500">${formatCurrency(l.prezzo_unitario_lordo)}</td>
        <td class="py-2.5 px-3 text-right text-emerald-600 font-semibold">${scontoStr}</td>
        <td class="py-2.5 px-3 text-right font-medium text-slate-700">${formatCurrency(l.prezzo_unitario_netto)}</td>
        <td class="py-2.5 px-3 text-right font-bold text-indigo-900 bg-indigo-50/50">${formatQty(l.quantita_base)} ${l.prodotto_um_base}</td>
        <td class="py-2.5 px-3 text-right font-mono font-bold text-indigo-900 bg-indigo-50/50">${formatCurrency(l.prezzo_unitario_base)}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error(err);
  }
}

function openMappingFromDrilldown() {
  if (!currentDrilldownContext) return;
  closeModal('modal-drilldown');
  openProductMappingModal({
    descrizione: currentDrilldownContext.prodotto_nome.replace('[Da Mappare] ', ''),
    id: null
  });
}

// Vista Fatture Caricate (Archivio)
async function loadInvoices() {
  const search = (document.getElementById('invoices-search')?.value || '').trim();
  const tipo = document.getElementById('invoices-type-filter')?.value || '';

  let url = `/api/invoices?`;
  if (activeVenueId) url += `sede_id=${activeVenueId}&`;
  if (tipo) url += `tipo=${encodeURIComponent(tipo)}&`;
  if (search) url += `search=${encodeURIComponent(search)}&`;

  try {
    const res = await authFetch(url);
    const data = await res.json();

    const countLbl = document.getElementById('invoices-count-label');
    const navCnt = document.getElementById('nav-count-invoices');
    if (countLbl) countLbl.textContent = data.total;
    if (navCnt) navCnt.textContent = data.total;

    const tbody = document.getElementById('invoices-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    if (!data.invoices || data.invoices.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="py-12 text-center text-slate-400">
            <i data-lucide="inbox" class="w-8 h-8 text-slate-300 mx-auto mb-2"></i>
            <span>Nessuna fattura caricata per questo locale.</span>
          </td>
        </tr>
      `;
      lucide.createIcons();
      return;
    }

    const canDelete = currentUser && (currentUser.is_admin || userHasPermission('fatture.import') || userHasPermission('fatture.assign'));

    data.invoices.forEach(inv => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition-colors cursor-pointer';
      tr.onclick = (e) => {
        if (!e.target.closest('button')) openInvoiceDetail(inv.id);
      };

      let tipoBadge = `<span class="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-700">${escapeHtml(inv.tipo_documento)}</span>`;
      if (inv.tipo_documento === 'TD04') {
        tipoBadge = `<span class="px-2 py-0.5 rounded text-[11px] font-bold badge-nc">TD04 (Nota Credito)</span>`;
      } else if (inv.tipo_documento === 'TD24') {
        tipoBadge = `<span class="px-2 py-0.5 rounded text-[11px] font-medium bg-blue-50 text-blue-700">TD24 (Differita)</span>`;
      }

      const isNC = inv.tipo_documento === 'TD04';
      const totalDisplay = isNC ? `-${formatCurrency(inv.importo_totale)}` : formatCurrency(inv.importo_totale);
      const netDisplay = isNC ? `-${formatCurrency(inv.imponibile_totale)}` : formatCurrency(inv.imponibile_totale);
      const safeNum = escapeHtml(inv.numero_documento || '').replace(/'/g, "\\'");
      const safeSup = escapeHtml(inv.cedente_denominazione || '').replace(/'/g, "\\'");

      tr.innerHTML = `
        <td class="py-3 px-4">
          <strong class="font-bold text-slate-900 block text-sm">${escapeHtml(inv.numero_documento)}</strong>
          <span class="text-xs text-slate-500 font-mono">${formatDisplayDate(inv.data_documento)}</span>
        </td>
        <td class="py-3 px-4">${tipoBadge}</td>
        <td class="py-3 px-4">
          <span class="font-semibold text-slate-800 block">${escapeHtml(inv.cedente_denominazione)}</span>
          <span class="text-xs text-slate-400 font-mono">P.IVA: ${escapeHtml(inv.cedente_piva || 'N.D.')}</span>
        </td>
        <td class="py-3 px-4 text-right font-mono text-slate-600 text-xs">${netDisplay}</td>
        <td class="py-3 px-4 text-right font-mono font-bold text-slate-900 ${isNC ? 'text-purple-700' : ''}">${totalDisplay}</td>
        <td class="py-3 px-4 text-center">
          <span class="px-2 py-0.5 rounded text-xs bg-slate-100 text-slate-700 font-semibold">${inv.tot_righe}</span>
        </td>
        <td class="py-3 px-4 text-right">
          <div class="flex items-center justify-end space-x-1.5">
            <button type="button" onclick="openInvoiceDetail(${inv.id})" class="px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 inline-flex items-center space-x-1 cursor-pointer" title="Apri dettaglio righe XML">
              <i data-lucide="eye" class="w-3.5 h-3.5"></i>
              <span>Dettaglio</span>
            </button>
            ${canDelete ? `
              <button type="button" onclick="deleteInvoiceFromArchive(${inv.id}, '${safeNum}', '${safeSup}')" class="px-2 py-1 rounded-lg text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 inline-flex items-center space-x-1 cursor-pointer" title="Elimina fattura">
                <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
              </button>
            ` : ''}
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    lucide.createIcons();
  } catch (err) {
    console.error(err);
  }
}

async function deleteInvoiceFromArchive(invoiceId, numDoc, supplierName) {
  if (!confirm(`Vuoi eliminare definitivamente la fattura N. ${numDoc} di ${supplierName}?\n\nI relativi prodotti e prezzi verranno ricalcolati automaticamente.`)) {
    return;
  }
  try {
    const res = await authFetch(`/api/invoices/${invoiceId}`, { method: 'DELETE' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.detail || 'Impossibile eliminare la fattura.');
    showToast(d.message || 'Fattura eliminata con successo.', 'success');
    loadInvoices();
  } catch (err) {
    showToast(err.message || 'Errore durante l\'eliminazione della fattura.', 'error');
  }
}

async function openInvoiceDetail(invoiceId) {
  currentDetailInvoiceId = invoiceId;
  openModal('modal-invoice-detail');
  const tbody = document.getElementById('inv-modal-lines-body');
  tbody.innerHTML = `<tr><td colspan="9" class="py-8 text-center text-slate-400">Caricamento dettagli fattura...</td></tr>`;

  try {
    const res = await authFetch(`/api/invoices/${invoiceId}`);
    const doc = await res.json();

    document.getElementById('inv-modal-title').textContent = `Fattura N. ${doc.numero_documento}`;
    document.getElementById('inv-modal-supplier').textContent = `Cedente: ${doc.cedente_denominazione} • P.IVA: ${doc.cedente_piva || doc.cedente_codice_fiscale || 'N.D.'}`;
    document.getElementById('inv-modal-date').textContent = formatDisplayDate(doc.data_documento);
    document.getElementById('inv-modal-total').textContent = formatCurrency(doc.importo_totale);
    document.getElementById('inv-modal-net').textContent = formatCurrency(doc.imponibile_totale);
    document.getElementById('inv-modal-delivery').textContent = doc.indirizzo_resa_estratto || 'Nessun indirizzo resa esplicito';

    const tBadge = document.getElementById('inv-modal-type-badge');
    tBadge.textContent = doc.tipo_documento;
    if (doc.tipo_documento === 'TD04') tBadge.className = 'px-2 py-0.5 rounded text-xs font-bold badge-nc';
    else tBadge.className = 'px-2 py-0.5 rounded text-xs font-semibold bg-slate-200 text-slate-700';

    const vBadge = document.getElementById('inv-modal-venue-badge');
    if (vBadge) {
      if (doc.sede_nome) {
        vBadge.textContent = doc.sede_nome;
        vBadge.className = doc.sede_id === 1 ? 'px-2 py-0.5 rounded text-xs font-semibold badge-krugel' : 'px-2 py-0.5 rounded text-xs font-semibold badge-incontro';
      } else {
        vBadge.textContent = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
        vBadge.className = 'px-2 py-0.5 rounded text-xs font-semibold bg-slate-100 text-slate-700';
      }
    }

    tbody.innerHTML = '';
    doc.righe.forEach(r => {
      const tr = document.createElement('tr');
      tr.className = r.is_product ? 'hover:bg-slate-50 transition-colors' : 'bg-slate-50/70 text-slate-400';

      const classBadge = r.is_product
        ? `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">Prodotto</span>`
        : `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-600" title="${escapeHtml(r.classification_reason || '')}">Esclusa: ${escapeHtml(r.classification_reason || 'Non prodotto')}</span>`;

      let scontoStr = '-';
      if (r.sconto_percentuale > 0) scontoStr = `-${r.sconto_percentuale}%`;
      else if (r.sconto_importo > 0) scontoStr = `-${formatCurrency(r.sconto_importo)}`;

      tr.innerHTML = `
        <td class="py-2.5 px-3 font-mono text-slate-400">${r.numero_linea}</td>
        <td class="py-2.5 px-3">
          <span class="font-medium ${r.is_product ? 'text-slate-900' : 'text-slate-500'} block">${escapeHtml(r.descrizione)}</span>
          <span class="text-[10px] text-slate-400 font-mono">Cod: ${escapeHtml(r.codice_articolo || 'N.D.')}</span>
        </td>
        <td class="py-2.5 px-3 font-mono text-slate-500">${r.riferimento_ddt_numero ? escapeHtml(r.riferimento_ddt_numero) : '-'}</td>
        <td class="py-2.5 px-3">${classBadge}</td>
        <td class="py-2.5 px-3 text-right font-medium">${formatQty(r.quantita)} ${escapeHtml(r.unita_misura || '')}</td>
        <td class="py-2.5 px-3 text-right text-slate-500">${formatUnitPrice(r.prezzo_unitario_lordo)}</td>
        <td class="py-2.5 px-3 text-right text-emerald-600 font-semibold">${scontoStr}</td>
        <td class="py-2.5 px-3 text-right font-medium ${r.is_product ? 'text-slate-800' : 'text-slate-500'}">${formatUnitPrice(r.prezzo_unitario_netto)}</td>
        <td class="py-2.5 px-3 text-right font-mono font-bold ${r.is_product ? 'text-slate-900' : 'text-slate-500'}">${formatCurrency(r.prezzo_totale_netto)}</td>
      `;
      tbody.appendChild(tr);
    });

    lucide.createIcons();
  } catch (err) {
    console.error(err);
  }
}

// Vista Da Assegnare
async function loadUnassigned() {
  selectedUnassignedLineIds.clear();

  try {
    const [sumRes, invRes, linesRes] = await Promise.all([
      authFetch('/api/unassigned/summary'),
      authFetch('/api/unassigned/invoices'),
      authFetch('/api/unassigned/lines')
    ]);

    const summary = await sumRes.json();
    const invoicesData = await invRes.json();
    const linesData = await linesRes.json();

    const totWaiting = summary.fatture_da_assegnare + summary.righe_da_assegnare;
    const navBadge = document.getElementById('nav-count-unassigned');
    if (totWaiting > 0) {
      navBadge.textContent = totWaiting;
      navBadge.classList.remove('hidden');
    } else {
      navBadge.classList.add('hidden');
    }

    document.getElementById('unassigned-invoices-badge').textContent = `${invoicesData.count} in sospeso`;

    const invList = document.getElementById('unassigned-invoices-list');
    invList.innerHTML = '';

    if (!invoicesData.invoices || invoicesData.invoices.length === 0) {
      invList.innerHTML = `<p class="p-8 text-center text-slate-400 text-sm">Nessuna fattura intera da assegnare. Tutte le fatture hanno una sede definita!</p>`;
    } else {
      invoicesData.invoices.forEach(inv => {
        const item = document.createElement('div');
        item.className = 'p-4 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50 transition-colors';
        item.innerHTML = `
          <div>
            <div class="flex items-center space-x-2">
              <span class="font-bold text-slate-900 text-sm">Fattura ${inv.numero_documento}</span>
              <span class="text-xs text-slate-400">del ${inv.data_documento}</span>
              <span class="px-2 py-0.5 rounded text-[10px] font-bold badge-unassigned">${inv.stato_assegnazione}</span>
            </div>
            <p class="text-xs text-slate-600 mt-1">Fornitore: <strong>${inv.cedente_denominazione}</strong> • Importo: <strong>${formatCurrency(inv.importo_totale)}</strong> (${inv.tot_righe} righe)</p>
            <p class="text-xs text-amber-700 mt-0.5">Indirizzo rilevato: ${inv.indirizzo_resa_estratto || 'Nessun indirizzo resa specifico nel file XML'}</p>
          </div>
          <div class="flex items-center space-x-2">
            ${userHasPermission('fatture.assign') ? `
              <button onclick="quickAssignDoc(${inv.id}, 1)" class="px-3 py-1.5 text-xs font-bold rounded-lg text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 transition-colors">
                🍺 Assegna a Krügel
              </button>
              <button onclick="quickAssignDoc(${inv.id}, 2)" class="px-3 py-1.5 text-xs font-bold rounded-lg text-emerald-900 bg-emerald-100 hover:bg-emerald-200 border border-emerald-300 transition-colors">
                ☕ Assegna a Cafè L’Incontro
              </button>
            ` : ''}
            <button onclick="openInvoiceDetail(${inv.id})" class="px-2.5 py-1.5 text-xs rounded-lg text-slate-600 hover:bg-slate-200 border border-slate-300">
              Dettaglio
            </button>
          </div>
        `;
        invList.appendChild(item);
      });
    }

    const tbodyLines = document.getElementById('unassigned-lines-table-body');
    tbodyLines.innerHTML = '';

    if (!linesData.lines || linesData.lines.length === 0) {
      tbodyLines.innerHTML = `<tr><td colspan="8" class="py-8 text-center text-slate-400 text-sm">Nessuna singola riga in sospeso.</td></tr>`;
    } else {
      linesData.lines.forEach(line => {
        const tr = document.createElement('tr');
        tr.className = 'hover:bg-slate-50 transition-colors';
        tr.innerHTML = `
          <td class="py-2.5 px-4 text-center">
            <input type="checkbox" onchange="toggleSelectLine(${line.riga_id}, this.checked)" class="line-checkbox rounded border-slate-300 text-indigo-600 focus:ring-indigo-500">
          </td>
          <td class="py-2.5 px-4">
            <span class="font-bold text-slate-900 block">${line.numero_documento}</span>
            <span class="text-[10px] text-slate-400">${line.data_documento}</span>
          </td>
          <td class="py-2.5 px-4 text-xs font-medium text-slate-700">${line.cedente_denominazione}</td>
          <td class="py-2.5 px-4 font-mono text-xs text-slate-600">${line.riferimento_ddt_numero || '-'}</td>
          <td class="py-2.5 px-4">
            <span class="font-semibold text-slate-800 block text-xs">${line.descrizione}</span>
            <span class="text-[10px] text-slate-400">Riga #${line.numero_linea}</span>
          </td>
          <td class="py-2.5 px-4 text-right font-medium text-xs">${formatQty(line.quantita)} ${line.unita_misura}</td>
          <td class="py-2.5 px-4 text-right font-mono font-bold text-xs text-slate-900">${formatCurrency(line.prezzo_totale_netto)}</td>
          <td class="py-2.5 px-4 text-center">
            ${userHasPermission('fatture.assign') ? `
              <div class="inline-flex space-x-1">
                <button onclick="quickAssignSingleLine(${line.riga_id}, 1)" title="Assegna a Krügel" class="px-2 py-1 text-[11px] font-bold rounded bg-amber-100 text-amber-900 hover:bg-amber-200">
                  🍺 Krügel
                </button>
                <button onclick="quickAssignSingleLine(${line.riga_id}, 2)" title="Assegna a Cafè L’Incontro" class="px-2 py-1 text-[11px] font-bold rounded bg-emerald-100 text-emerald-900 hover:bg-emerald-200">
                  ☕ Incontro
                </button>
              </div>
            ` : '<span class="text-slate-400 text-xs">Sola lettura</span>'}
          </td>
        `;
        tbodyLines.appendChild(tr);
      });
    }

    lucide.createIcons();
  } catch (err) {
    console.error(err);
  }
}

async function quickAssignDoc(docId, sedeId) {
  try {
    const res = await authFetch('/api/unassigned/quick-assign-invoice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documento_id: docId, sede_id: sedeId })
    });
    const d = await res.json();
    showToast(d.message);
    loadUnassigned();
  } catch (err) {
    console.error(err);
  }
}

async function quickAssignSingleLine(lineId, sedeId) {
  try {
    const res = await authFetch(`/api/lines/${lineId}/assign-venue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sede_id: sedeId })
    });
    const d = await res.json();
    showToast(d.message);
    loadUnassigned();
  } catch (err) {
    console.error(err);
  }
}

function toggleSelectLine(lineId, checked) {
  if (checked) selectedUnassignedLineIds.add(lineId);
  else selectedUnassignedLineIds.delete(lineId);
}

function toggleSelectAllUnassigned(master) {
  const checkboxes = document.querySelectorAll('.line-checkbox');
  checkboxes.forEach(cb => {
    cb.checked = master.checked;
  });
  if (master.checked) {
    authFetch('/api/unassigned/lines').then(r => r.json()).then(d => {
      d.lines.forEach(l => selectedUnassignedLineIds.add(l.riga_id));
    });
  } else {
    selectedUnassignedLineIds.clear();
  }
}

async function batchAssignLines(sedeId) {
  if (!userHasPermission('fatture.assign')) {
    showToast('Non hai il permesso di assegnare le righe.', 'error');
    return;
  }
  if (selectedUnassignedLineIds.size === 0) {
    showToast('Seleziona almeno una riga con la casella di spunta', 'error');
    return;
  }

  try {
    const res = await authFetch('/api/unassigned/quick-assign-lines', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        riga_ids: Array.from(selectedUnassignedLineIds),
        sede_id: sedeId
      })
    });
    const d = await res.json();
    showToast(d.message);
    loadUnassigned();
  } catch (err) {
    console.error(err);
  }
}

async function updateUnassignedBadge() {
  try {
    const res = await authFetch('/api/unassigned/summary');
    const d = await res.json();
    const tot = d.fatture_da_assegnare + d.righe_da_assegnare;
    const badge = document.getElementById('nav-count-unassigned');
    if (badge) {
      if (tot > 0) {
        badge.textContent = tot;
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }
  } catch (err) {
    // Silenzioso
  }
}

// Configurazione & Sedi
async function loadSettings() {
  await Promise.all([
    loadSediSettings(),
    loadProductsSettings(),
    loadMappingsSettings()
  ]);
}

async function loadSediSettings() {
  const container = document.getElementById('sedi-cards-container');
  container.innerHTML = '';
  try {
    const res = await authFetch('/api/settings/sedi');
    const d = await res.json();

    d.sedi.forEach(s => {
      const card = document.createElement('div');
      const isK = s.nome.includes('Krügel');
      const borderCol = isK ? 'border-amber-300 bg-amber-50/30' : 'border-emerald-300 bg-emerald-50/30';
      const badgeClass = isK ? 'badge-krugel' : 'badge-incontro';

      card.className = `p-5 rounded-xl border ${borderCol} shadow-sm bg-white`;
      card.innerHTML = `
        <div class="flex items-center justify-between mb-2">
          <div class="flex items-center space-x-2">
            <span class="text-xl">${isK ? '🍕' : '☕'}</span>
            <h4 class="font-bold text-base text-slate-900">${s.nome}</h4>
          </div>
          <span class="px-2.5 py-0.5 rounded text-xs font-bold ${badgeClass}">Codice: ${s.codice}</span>
        </div>
        <div class="space-y-1 text-xs text-slate-600">
          <p><strong>Indirizzo Consegna:</strong> ${s.indirizzo}, ${s.cap} ${s.comune} (${s.provincia})</p>
          <p><strong>Parole Chiave Riconoscimento:</strong> <span class="font-mono text-slate-500">${s.parole_chiave || 'N.D.'}</span></p>
          <p class="pt-2 text-[11px] text-slate-400">Fatture associate: ${s.tot_fatture_assegnate} • Righe associate: ${s.tot_righe_assegnate}</p>
        </div>
      `;
      container.appendChild(card);
    });
  } catch (err) {
    console.error(err);
  }
}

async function loadProductsSettings() {
  try {
    const res = await authFetch('/api/settings/products');
    const d = await res.json();
    cachedProducts = d.products || [];

    const sel = document.getElementById('map-select-product');
    sel.innerHTML = '<option value="">-- Crea un nuovo prodotto sotto --</option>';
    cachedProducts.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.nome_canonico} (${p.categoria} - ${p.unita_base})`;
      sel.appendChild(opt);
    });
  } catch (err) {
    console.error(err);
  }
}

async function loadMappingsSettings() {
  const tbody = document.getElementById('mappings-table-body');
  tbody.innerHTML = '';
  try {
    const res = await authFetch('/api/settings/mappings');
    const d = await res.json();
    d.mappings.forEach(m => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="py-2.5 px-3 font-bold text-slate-900">${m.prodotto_nome}</td>
        <td class="py-2.5 px-3 font-bold text-indigo-700">${m.prodotto_um_base}</td>
        <td class="py-2.5 px-3 font-mono font-medium text-slate-700">${m.pattern_testo}</td>
        <td class="py-2.5 px-3 text-slate-600">${m.unita_confezione || '-'}</td>
        <td class="py-2.5 px-3 text-right font-mono font-bold text-indigo-900">${m.fattore_conversione}x</td>
        <td class="py-2.5 px-3 text-slate-500">${m.fornitore_denominazione || 'Tutti i fornitori'}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error(err);
  }
}

// Upload XML / ZIP
function openUploadModal() {
  if (!userHasPermission('fatture.import')) {
    showToast('Non hai il permesso di importare fatture.', 'error');
    return;
  }
  filesToUpload = [];
  document.getElementById('upload-file-list').innerHTML = '';
  document.getElementById('btn-submit-upload').disabled = true;
  openModal('modal-upload');

  const dropZone = document.getElementById('drop-zone');
  dropZone.onclick = () => document.getElementById('file-input').click();

  dropZone.ondragover = (e) => { e.preventDefault(); dropZone.classList.add('border-indigo-500', 'bg-indigo-50/30'); };
  dropZone.ondragleave = () => { dropZone.classList.remove('border-indigo-500', 'bg-indigo-50/30'); };
  dropZone.ondrop = (e) => {
    e.preventDefault();
    dropZone.classList.remove('border-indigo-500', 'bg-indigo-50/30');
    if (e.dataTransfer.files) handleFiles(e.dataTransfer.files);
  };
}

function handleFileSelect(e) {
  if (e.target.files) handleFiles(e.target.files);
}

function handleFiles(files) {
  filesToUpload = Array.from(files);
  const listEl = document.getElementById('upload-file-list');
  listEl.innerHTML = '';

  filesToUpload.forEach(f => {
    const div = document.createElement('div');
    div.className = 'flex items-center justify-between p-2 rounded bg-slate-100';
    const isZip = f.name.toLowerCase().endsWith('.zip');
    const icon = isZip ? 'archive' : 'file';
    const zipBadge = isZip ? '<span class="ml-2 px-1.5 py-0.2 rounded text-[10px] font-bold bg-indigo-100 text-indigo-700">Archivio ZIP</span>' : '';

    div.innerHTML = `
      <div class="flex items-center space-x-2 truncate">
        <i data-lucide="${icon}" class="w-4 h-4 ${isZip ? 'text-indigo-600' : 'text-slate-500'} flex-shrink-0"></i>
        <span class="truncate font-medium text-slate-700">${f.name}</span>
        ${zipBadge}
      </div>
      <span class="text-[11px] text-slate-400 font-mono">${(f.size / 1024).toFixed(1)} KB</span>
    `;
    listEl.appendChild(div);
  });

  document.getElementById('btn-submit-upload').disabled = filesToUpload.length === 0;
  lucide.createIcons();
}

async function executeUpload() {
  if (filesToUpload.length === 0) return;

  const btn = document.getElementById('btn-submit-upload');
  btn.disabled = true;
  btn.textContent = 'Importazione in corso...';

  const formData = new FormData();
  filesToUpload.forEach(f => formData.append('files', f));
  if (activeVenueId) {
    formData.append('sede_id', String(activeVenueId));
  }

  try {
    const res = await authFetch('/api/invoices/upload', {
      method: 'POST',
      body: formData
    });
    const d = await res.json();

    closeModal('modal-upload');
    showToast(`Importazione completata: ${d.imported} importate, ${d.duplicates} duplicati evitati.`, 'success');

    if (currentInvoicesView === 'documents') loadInvoices();
    else if (currentInvoicesView === 'supplier-products') loadSelectedSupplierProducts();
    else loadSuppliersList();
  } catch (err) {
    showToast('Errore durante il caricamento dei file XML o ZIP', 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Avvia Importazione';
  }
}

// Mappatura Prodotto
function openProductMappingModal(lineData) {
  if (!userHasPermission('fatture.products')) {
    showToast('Non hai il permesso di gestire le associazioni prodotto.', 'error');
    return;
  }
  document.getElementById('map-line-id').value = lineData.id || '';
  document.getElementById('map-original-desc').textContent = lineData.descrizione;
  document.getElementById('map-factor').value = '1.0';
  document.getElementById('map-package-desc').value = '';
  openModal('modal-map-product');
}

async function submitMapProduct(e) {
  e.preventDefault();
  const lineId = document.getElementById('map-line-id').value;
  const pId = document.getElementById('map-select-product').value;
  const factor = parseFloat(document.getElementById('map-factor').value) || 1.0;
  const packDesc = document.getElementById('map-package-desc').value;

  if (!pId) {
    showToast('Seleziona il prodotto canonico a cui associare la descrizione.', 'error');
    return;
  }

  const payload = {
    prodotto_id: parseInt(pId),
    fattore_conversione: factor,
    unita_confezione: packDesc,
    pattern_ricerca: document.getElementById('map-original-desc').textContent
  };

  try {
    let res;
    if (lineId) {
      res = await authFetch(`/api/lines/${lineId}/map-product`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } else {
      res = await authFetch('/api/settings/mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prodotto_id: payload.prodotto_id,
          pattern_testo: payload.pattern_ricerca,
          fattore_conversione: factor,
          unita_confezione: packDesc
        })
      });
    }

    const d = await res.json();
    closeModal('modal-map-product');
    showToast(d.message);

    loadProductsSettings();
    if (currentInvoicesTab === 'analytics') loadAnalytics();
    if (currentDetailInvoiceId) openInvoiceDetail(currentDetailInvoiceId);
  } catch (err) {
    console.error(err);
  }
}

function openNewMappingModal() {
  openProductMappingModal({ id: null, descrizione: '' });
}

// Caricamento Dati Demo
async function loadDemoData() {
  if (!currentUser.is_admin) return;
  const btn = document.getElementById('btn-load-demo');
  btn.disabled = true;
  btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin text-amber-500"></i><span>Caricamento...</span>`;
  lucide.createIcons();

  try {
    const res = await authFetch('/api/demo/load', { method: 'POST' });
    const d = await res.json();
    showToast(d.message);
    if (currentInvoicesTab === 'analytics') loadAnalytics();
    else if (currentInvoicesTab === 'invoices') loadInvoices();
    else if (currentInvoicesTab === 'unassigned') loadUnassigned();
  } catch (err) {
    showToast('Errore durante il caricamento dei dati demo', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i data-lucide="sparkles" class="w-4 h-4 text-amber-500"></i><span>Dati Demo</span>`;
    lucide.createIcons();
  }
}

// ==========================================
// 11. INIZIALIZZAZIONE ALL'AVVIO
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();

  if (authToken) {
    try {
      const res = await fetch('/api/auth/me', {
        headers: { 'Authorization': `Bearer ${authToken}` }
      });
      if (res.ok) {
        const data = await res.json();
        currentUser = data.user;
        startSessionTimeoutMonitor(false);
        // Se la sessione non-admin era già scaduta durante la chiusura, handleLogout() ha già riportato al login
        if (!currentUser) return;
        navigateToChooseVenue();
        return;
      } else {
        authToken = null;
        localStorage.removeItem('fl_auth_token');
      }
    } catch (e) {
      authToken = null;
      localStorage.removeItem('fl_auth_token');
    }
  }

  showLoginScreen();
});

// ==========================================
// 12. ESPORTAZIONE PDF STORICO SEZIONI HACCP (SOLO AMMINISTRATORE)
// ==========================================
const HACCP_PDF_SECTION_LABELS = {
  temp: '❄️ Temperature Frigoriferi (Cucina)',
  oil: '🍟 Cambio Olio Friggitrici (Cucina)',
  hood: '💨 Pulizia Cappa Aspirazione (Cucina)',
  cleaning_walls: '🧱 Pulizia Muri e Pareti (Cucina)',
  cleaning_windows: '🪟 Pulizia Vetri e Infissi (Cucina)',
  cleaning_warehouse: '📦 Pulizia Magazzino e Scorte (Cucina)',
  cleaning_pantry: '🥫 Pulizia Dispensa (Cucina)',
  pests: '🐜 Monitoraggio Infestanti (Cucina)',
  furniture: '🗄️ Pulizia Mobili (Cucina)',
  bar_temp: '❄️ Temperature Frigoriferi (Bar)',
  bar_cleaning: '🧽 Pulizie del Bar (Bar)',
  bar_furniture: '🗄️ Pulizia Mobili (Bar)',
  pizzeria_furniture: '🗄️ Pulizia Mobili (Pizzeria)'
};

function updateAdminPdfButtonsVisibility() {
  const isAdmin = Boolean(currentUser && currentUser.is_admin);
  document.querySelectorAll('.admin-only-pdf-btn').forEach(btn => {
    if (isAdmin) btn.classList.remove('hidden');
    else btn.classList.add('hidden');
  });
}

function _formatIsoDateLocal(d) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function openHaccpPdfModal(sectionKey) {
  if (!currentUser || !currentUser.is_admin) {
    showToast('Esportazione PDF riservata esclusivamente all\'amministratore.', 'error');
    return;
  }

  const secInput = document.getElementById('pdf-export-section-key');
  const secLabel = document.getElementById('pdf-export-section-label');
  const venueLabel = document.getElementById('pdf-export-venue-label');
  if (secInput) secInput.value = sectionKey;
  if (secLabel) secLabel.textContent = HACCP_PDF_SECTION_LABELS[sectionKey] || sectionKey;
  if (venueLabel) {
    venueLabel.textContent = activeVenueId === 1 ? 'Krügel – Lavis' : 'Cafè L’Incontro – Pergine';
  }

  setHaccpPdfPreset('30d');
  openModal('modal-export-haccp-pdf');
  if (typeof lucide !== 'undefined' && lucide.createIcons) lucide.createIcons();
}

function clearHaccpPdfPresetHighlight() {
  document.querySelectorAll('.pdf-preset-btn').forEach(btn => {
    btn.className = 'pdf-preset-btn px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-all cursor-pointer';
  });
}

function setHaccpPdfPreset(preset) {
  const now = new Date();
  let start = new Date(now);
  let end = new Date(now);

  if (preset === '7d') {
    start.setDate(now.getDate() - 7);
  } else if (preset === '30d') {
    start.setDate(now.getDate() - 30);
  } else if (preset === '60d') {
    start.setDate(now.getDate() - 60);
  } else if (preset === '90d') {
    start.setDate(now.getDate() - 90);
  } else if (preset === 'current_month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1);
  } else if (preset === 'prev_month') {
    start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    end = new Date(now.getFullYear(), now.getMonth(), 0);
  }

  const fromEl = document.getElementById('pdf-export-date-from');
  const toEl = document.getElementById('pdf-export-date-to');
  if (fromEl) fromEl.value = _formatIsoDateLocal(start);
  if (toEl) toEl.value = _formatIsoDateLocal(end);

  clearHaccpPdfPresetHighlight();
  const activeBtn = document.querySelector(`.pdf-preset-btn[data-pdf-preset="${preset}"]`);
  if (activeBtn) {
    activeBtn.className = 'pdf-preset-btn px-3 py-2 rounded-xl text-xs font-bold border-2 border-slate-900 bg-slate-900 text-white transition-all cursor-pointer shadow-xs';
  }
}

async function executeHaccpPdfExport(openInline = false) {
  if (!currentUser || !currentUser.is_admin) {
    showToast('Esportazione PDF riservata esclusivamente all\'amministratore.', 'error');
    return;
  }

  const section = document.getElementById('pdf-export-section-key')?.value;
  const dateFrom = document.getElementById('pdf-export-date-from')?.value;
  const dateTo = document.getElementById('pdf-export-date-to')?.value;

  if (!section || !dateFrom || !dateTo) {
    showToast('Seleziona correttamente le date Dal e Al.', 'error');
    return;
  }
  if (dateFrom > dateTo) {
    showToast('La data iniziale ("Dal") non può essere successiva alla data finale ("Al").', 'error');
    return;
  }

  const btnPrint = document.getElementById('btn-pdf-open-print');
  const btnDown = document.getElementById('btn-pdf-download');
  if (btnPrint) btnPrint.disabled = true;
  if (btnDown) btnDown.disabled = true;

  try {
    const params = new URLSearchParams({
      sede_id: String(activeVenueId || 1),
      section: section,
      date_from: dateFrom,
      date_to: dateTo,
      inline: openInline ? 'true' : 'false'
    });

    const res = await authFetch(`/api/haccp/export/pdf?${params.toString()}`);
    if (!res.ok) {
      let msg = 'Errore durante la generazione del PDF.';
      try {
        const err = await res.json();
        if (err.detail) msg = err.detail;
      } catch (_) {}
      throw new Error(msg);
    }

    const blob = await res.blob();
    const filename = res.headers.get('X-Filename') || `HACCP_${section}_${dateFrom}_${dateTo}.pdf`;
    const blobUrl = window.URL.createObjectURL(blob);

    if (openInline) {
      const win = window.open(blobUrl, '_blank');
      if (!win) {
        // Fallback se il popup è bloccato: avvia download diretto
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast('PDF scaricato (apri il file per stampare).', 'success');
      } else {
        showToast('PDF aperto in una nuova scheda pronto per la stampa!', 'success');
      }
    } else {
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast(`PDF scaricato: ${filename}`, 'success');
    }

    setTimeout(() => window.URL.revokeObjectURL(blobUrl), 60000);
    closeModal('modal-export-haccp-pdf');
  } catch (err) {
    console.error('Errore esportazione PDF HACCP:', err);
    showToast(err.message || 'Errore durante la generazione del PDF.', 'error');
  } finally {
    if (btnPrint) btnPrint.disabled = false;
    if (btnDown) btnDown.disabled = false;
  }
}

// ==========================================
// 13. LOG ACCESSI & USCITE UTENTI (SOLO AMMINISTRATORE)
// ==========================================
function _formatItalyTimestampFull(tsStr) {
  if (!tsStr) return '--';
  const s = String(tsStr).trim().replace('T', ' ');
  const datePart = s.slice(0, 10).split('-');
  const timePart = s.slice(11, 19);
  if (datePart.length === 3) {
    return `${datePart[2]}/${datePart[1]}/${datePart[0]}${timePart ? ' ' + timePart : ''}`;
  }
  return s;
}

function _formatLocalDateYmd(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function openAccessLogsModal() {
  if (!currentUser || !currentUser.is_admin) {
    showToast("Sezione riservata esclusivamente all'amministratore.", "error");
    return;
  }

  // Imposta di default gli ultimi 30 giorni se i filtri data sono vuoti
  const fromEl = document.getElementById('logs-filter-from');
  const toEl = document.getElementById('logs-filter-to');
  if (fromEl && toEl && !fromEl.value && !toEl.value) {
    const today = new Date();
    const from30 = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
    fromEl.value = _formatLocalDateYmd(from30);
    toEl.value = _formatLocalDateYmd(today);
  }

  openModal('modal-access-logs');
  loadAdminAccessLogs();
}

function setAccessLogsDatePreset(preset) {
  const fromEl = document.getElementById('logs-filter-from');
  const toEl = document.getElementById('logs-filter-to');
  if (!fromEl || !toEl) return;

  const today = new Date();
  if (preset === 'today') {
    const ymd = _formatLocalDateYmd(today);
    fromEl.value = ymd;
    toEl.value = ymd;
  } else if (preset === '7d') {
    const start = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
    fromEl.value = _formatLocalDateYmd(start);
    toEl.value = _formatLocalDateYmd(today);
  } else if (preset === '30d') {
    const start = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
    fromEl.value = _formatLocalDateYmd(start);
    toEl.value = _formatLocalDateYmd(today);
  } else {
    fromEl.value = '';
    toEl.value = '';
  }

  loadAdminAccessLogs();
}

async function loadAdminAccessLogs() {
  if (!currentUser || !currentUser.is_admin) return;

  const userSel = document.getElementById('logs-filter-user');
  const fromEl = document.getElementById('logs-filter-from');
  const toEl = document.getElementById('logs-filter-to');
  const statusEl = document.getElementById('logs-filter-status');
  const tbody = document.getElementById('admin-access-logs-tbody');

  const params = new URLSearchParams();
  if (userSel && userSel.value) params.set('utente_id', userSel.value);
  if (fromEl && fromEl.value) params.set('date_from', fromEl.value);
  if (toEl && toEl.value) params.set('date_to', toEl.value);
  if (statusEl && statusEl.value) params.set('status', statusEl.value);

  if (tbody) {
    tbody.innerHTML = `<tr><td colspan="6" class="py-8 text-center text-slate-400 italic">Caricamento log in corso...</td></tr>`;
  }

  try {
    const res = await authFetch(`/api/users/access-logs?${params.toString()}`);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || 'Impossibile caricare i log accessi.');
    }
    const data = await res.json();
    const logs = data.logs || [];
    const summary = data.summary || {};

    // Aggiorna KPI
    const setTxt = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val ?? 0);
    };
    setTxt('logs-kpi-total', summary.totale_accessi || 0);
    setTxt('logs-kpi-online', summary.attualmente_connessi || 0);
    setTxt('logs-kpi-manual', summary.logout_manuali || 0);
    setTxt('logs-kpi-timeout', summary.logout_timeout || 0);

    // Popola tendina utenti mantenendo la selezione corrente
    if (userSel && Array.isArray(data.users)) {
      const prevUserVal = userSel.value;
      userSel.innerHTML = `<option value="">Tutti gli utenti</option>` + data.users.map(u => `
        <option value="${u.id}">${escapeHtml(u.nome_completo || u.username)} (@${escapeHtml(u.username)})${u.is_admin ? ' [Admin]' : ''}</option>
      `).join('');
      if (prevUserVal) userSel.value = prevUserVal;
    }

    if (!tbody) return;
    if (logs.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="py-8 text-center text-slate-400 italic">
            Nessun accesso registrato per i filtri selezionati.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = logs.map(log => {
      const loginFmt = _formatItalyTimestampFull(log.login_at);
      const logoutCell = log.is_online
        ? `<span class="inline-flex items-center space-x-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
             <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
             <span>Connesso ora</span>
           </span>`
        : (log.logout_at
            ? `<span class="font-mono text-slate-800 font-medium">${_formatItalyTimestampFull(log.logout_at)}</span>`
            : `<span class="text-slate-400 italic">--</span>`);

      let statusBadge = '';
      if (log.stato_code === 'ONLINE') {
        statusBadge = `<span class="px-2 py-0.5 rounded-md text-[10px] font-black uppercase bg-emerald-50 text-emerald-700 border border-emerald-200">Attivo</span>`;
      } else if (log.stato_code === 'TIMEOUT_10MIN') {
        statusBadge = `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">⏱️ Auto 10 min</span>`;
      } else if (log.stato_code === 'MANUALE') {
        statusBadge = `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">Logout manuale</span>`;
      } else if (log.stato_code === 'REVOCATA') {
        statusBadge = `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">Revocata</span>`;
      } else {
        statusBadge = `<span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">${escapeHtml(log.stato_label || 'Chiusa')}</span>`;
      }

      const adminPill = log.is_admin
        ? `<span class="ml-1 px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-[#0B0C10] text-[#F5C542]">Admin</span>`
        : '';

      return `
        <tr class="hover:bg-slate-50/80 transition-colors">
          <td class="py-3 px-3.5">
            <div class="font-bold text-slate-900 flex items-center flex-wrap gap-1">
              <span>${escapeHtml(log.nome_completo || log.username)}</span>
              ${adminPill}
            </div>
            <div class="text-[11px] font-mono text-slate-400">@${escapeHtml(log.username)}</div>
          </td>
          <td class="py-3 px-3.5 font-mono text-slate-800 font-semibold whitespace-nowrap">${loginFmt}</td>
          <td class="py-3 px-3.5 whitespace-nowrap">${logoutCell}</td>
          <td class="py-3 px-3.5 font-mono text-slate-700 whitespace-nowrap">${escapeHtml(log.durata_label || '--')}</td>
          <td class="py-3 px-3.5 whitespace-nowrap">${statusBadge}</td>
          <td class="py-3 px-3.5">
            <div class="text-slate-700 font-medium">${escapeHtml(log.dispositivo || 'Web')}</div>
            <div class="text-[10px] font-mono text-slate-400">${escapeHtml(log.ip_address || '--')}</div>
          </td>
        </tr>
      `;
    }).join('');

    if (typeof lucide !== 'undefined' && lucide.createIcons) {
      lucide.createIcons();
    }
  } catch (err) {
    console.error('Errore caricamento log accessi:', err);
    showToast(err.message || 'Errore nel caricamento dei log accessi.', 'error');
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-rose-600 font-semibold">Errore caricamento log accessi.</td></tr>`;
    }
  }
}

async function handleClearAdminAccessLogs() {
  if (!currentUser || !currentUser.is_admin) return;
  const userSel = document.getElementById('logs-filter-user');
  const selectedUserId = userSel ? userSel.value : '';
  const selectedUserLabel = (userSel && selectedUserId)
    ? userSel.options[userSel.selectedIndex]?.text
    : 'TUTTI gli utenti';

  if (!confirm(`Vuoi eliminare lo storico dei log accessi per ${selectedUserLabel}?\n\nQuesta azione non disconnette gli utenti attualmente collegati.`)) {
    return;
  }

  try {
    const url = selectedUserId
      ? `/api/users/access-logs?utente_id=${encodeURIComponent(selectedUserId)}`
      : '/api/users/access-logs';
    const res = await authFetch(url, { method: 'DELETE' });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || 'Errore nella cancellazione dei log.');
    }
    const data = await res.json();
    showToast(data.message || 'Log accessi eliminati.', 'success');
    await loadAdminAccessLogs();
  } catch (err) {
    console.error('Errore svuotamento log accessi:', err);
    showToast(err.message || 'Errore eliminazione log.', 'error');
  }
}
