/* ==========================================================================
   Kaudal Firme - Lógica de la aplicación
   ========================================================================== */
const STORAGE_KEY_BASE = 'kaudal_firme_unified_v1';
const IDB_NAME = 'KaudalFirmeUnifiedDB';
const IDB_STORE = 'appStateStore';
const PAYMENT_METHODS = ['Pago Móvil', 'Efectivo Bs.', 'Efectivo $', 'Punto de Venta', 'BioPago'];
const PAGE_SIZE = 50;

function safeLsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function safeLsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }

let appState = null;
let currentAuthUserId = '';
function getStorageKey() { return STORAGE_KEY_BASE + ':' + (currentAuthUserId || 'anonymous'); }
function getSyncMetaKey() { return SYNC_META_KEY_BASE + ':' + (currentAuthUserId || 'anonymous'); }
function setUserStorageScope(userId) {
  currentAuthUserId = String(userId || '');
  const base = { pending: false, serverVersion: '', lastSyncAt: '' };
  try {
    let raw = safeLsGet(getSyncMetaKey());
    if (!raw) {
      raw = safeLsGet(SYNC_META_KEY_BASE); // migración de la sincronización anterior sin usuarios
      if (raw) { safeLsSet(getSyncMetaKey(), raw); try { localStorage.removeItem(SYNC_META_KEY_BASE); } catch (e) {} }
    }
    if (raw) syncMeta = Object.assign(base, JSON.parse(raw)); else syncMeta = base;
  } catch (e) { syncMeta = base; }
  syncedSnapshot = null; syncRunning = false; syncAgain = false; localRevision = 0;
}
let currentProductType = 'unit';   // 'unit' | 'bulk' | 'box'
let currentPurchaseType = 'unit';  // 'unit' | 'bulk' | 'box'
let currentHistorySubTab = 'compras';
let restockTargetMarginRatio = null;

let invPage = 1;
let salesPage = 1;
let histPurchasePage = 1;
let flowPage = 1;
let capPage = 1;

let saveDebounceTimer = null;
let autoBackupIntervalId = null;
let autoBackupSecondsLeft = 5 * 60;
let autoBackupEnabled = safeLsGet('kaudal_firme_autobackup_enabled') !== 'false';

/* ==========================================================================
   UTILIDADES DE FECHA
   ========================================================================== */
function getTodayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/* ==========================================================================
   ESTADO Y ALMACENAMIENTO (IndexedDB + LocalStorage fallback)
   ========================================================================== */
function createEmptyState() {
  const today = getTodayISO(0);
  return {
    schemaVersion: 1,
    profile: {
      businessName: 'Mi Negocio Ordenado',
      ownerName: 'Emprendedor',
      currency: 'Bs.',
      exchangeRate: 900.00
    },
    exchangeRateHistory: [
      { date: today, rate: 900.00, note: 'Tasa inicial del sistema', updatedAt: new Date().toISOString() }
    ],
    products: [],
    purchaseHistory: [],
    sales: [],
    capitalMovements: []
  };
}

function openIDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) { reject(new Error('No IndexedDB')); return; }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetState() {
  try {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get('userState:' + (currentAuthUserId || 'anonymous'));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    return null;
  }
}

async function idbGetLegacyState() {
  try {
    const db = await openIDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get('mainState');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (e) { return null; }
}

async function idbDeleteLegacyState() {
  try {
    const db = await openIDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).delete('mainState');
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  } catch (e) { return false; }
}

async function idbSaveState(stateObj) {
  try {
    const db = await openIDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(stateObj, 'userState:' + (currentAuthUserId || 'anonymous'));
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    return false;
  }
}

function normalizeState(parsed) {
  const empty = createEmptyState();
  if (!parsed || typeof parsed !== 'object') return empty;
  const state = {
    schemaVersion: 1,
    profile: { ...empty.profile, ...(parsed.profile || {}) },
    exchangeRateHistory: Array.isArray(parsed.exchangeRateHistory) ? parsed.exchangeRateHistory : [],
    products: Array.isArray(parsed.products) ? parsed.products : [],
    purchaseHistory: Array.isArray(parsed.purchaseHistory) ? parsed.purchaseHistory : [],
    sales: Array.isArray(parsed.sales) ? parsed.sales : [],
    capitalMovements: Array.isArray(parsed.capitalMovements) ? parsed.capitalMovements : []
  };
  if (!state.profile.exchangeRate || state.profile.exchangeRate <= 0) {
    state.profile.exchangeRate = 900.00;
  }
  if (state.exchangeRateHistory.length === 0) {
    state.exchangeRateHistory.push({
      date: getTodayISO(0),
      rate: Number(state.profile.exchangeRate),
      note: 'Tasa base',
      updatedAt: new Date().toISOString()
    });
  }
  return state;
}

async function loadStateAsync() {
  let data = await idbGetState();
  let migratedLegacy = false;
  if (!data && currentAuthUserId) {
    data = await idbGetLegacyState();
    migratedLegacy = !!data;
  }
  if (!data) {
    const scoped = safeLsGet(getStorageKey());
    const legacyRaw = scoped ? null : (safeLsGet(STORAGE_KEY_BASE) ||
      safeLsGet('kaudal_firme_enterprise_v7') || safeLsGet('kaudal_firme_bs_v7'));
    const raw = scoped || legacyRaw;
    if (raw) {
      try { data = JSON.parse(raw); migratedLegacy = !scoped; } catch (e) { console.error(e); }
    }
  }
  const normalized = normalizeState(data);
  await idbSaveState(normalized);
  safeLsSet(getStorageKey(), JSON.stringify(normalized));
  // Migra el caché antiguo una sola vez a la cuenta que lo adopta y elimina la clave global.
  if (migratedLegacy) {
    await idbDeleteLegacyState();
    [STORAGE_KEY_BASE, 'kaudal_firme_enterprise_v7', 'kaudal_firme_bs_v7'].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
  }
  return normalized;
}

/* ==========================================================================
   PERSISTENCIA LOCAL (IndexedDB + localStorage) Y SINCRONIZACIÓN CON
   GOOGLE SHEETS (google.script.run -> Code.gs)
   ========================================================================== */
const SYNC_COLLECTIONS = ['exchangeRateHistory', 'products', 'purchaseHistory', 'sales', 'capitalMovements'];
const SYNC_UPLOAD_CHUNK = 1500;
const SYNC_META_KEY_BASE = 'kaudal_firme_sync_meta_v1';
const SYNC_DEBOUNCE_MS = 2000;
const SYNC_RETRY_MS = 30000;

let syncMeta = { pending: false, serverVersion: '', lastSyncAt: '' };

let syncedSnapshot = null;   // copia (JSON por colección) de lo último sincronizado con Sheets
let syncRunning = false;
let syncAgain = false;
let syncTimer = null;
let localRevision = 0;
let syncMode = 'local';
let syncErrorText = '';
let sheetsInfo = { url: '', name: '' };

function hasGas() {
  return typeof google !== 'undefined' && !!google && !!google.script && !!google.script.run;
}

/** Llama a una función de Code.gs y devuelve una promesa. */
function gas(fnName, ...args) {
  return AuthClient.call(fnName, ...args);
}

function persistSyncMeta() {
  safeLsSet(getSyncMetaKey(), JSON.stringify(syncMeta));
}

/** Guarda el estado en el caché del navegador (IndexedDB + localStorage). */
async function persistLocal() {
  await idbSaveState(appState);
  safeLsSet(getStorageKey(), JSON.stringify(appState));
  const t = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const el = document.getElementById('cacheStatusText');
  if (el) el.textContent = `Caché local guardado (${t})`;
}

/** Se llama tras cada cambio de datos: guarda en caché y programa la subida a Sheets. */
function saveState() {
  localRevision++;
  if (hasGas()) {
    syncMeta.pending = true;
    persistSyncMeta();
    setSyncStatus(syncRunning ? 'syncing' : 'pending');
  }
  clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(async () => {
    await persistLocal();
    scheduleSync();
  }, 150);
}

function buildSnapshot(state) {
  const snap = { profile: JSON.stringify(state.profile || {}) };
  SYNC_COLLECTIONS.forEach(c => { snap[c] = JSON.stringify(state[c] || []); });
  return snap;
}

function scheduleSync(delay = SYNC_DEBOUNCE_MS) {
  if (!hasGas()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(false), delay);
}

function setSyncProgress(text) {
  const el = document.getElementById('syncStatusText');
  if (el) el.textContent = text;
}

async function uploadCollection(name, rows, syncId) {
  const total = rows.length;
  if (total === 0) {
    await gas('apiSaveChunk', syncId, name, [], 0, 0);
    return;
  }
  for (let i = 0; i < total; i += SYNC_UPLOAD_CHUNK) {
    await gas('apiSaveChunk', syncId, name, rows.slice(i, i + SYNC_UPLOAD_CHUNK), i, total);
    setSyncProgress(`⬆️ ${name}: ${Math.min(i + SYNC_UPLOAD_CHUNK, total)}/${total}`);
  }
}

/** Sube a Sheets solo lo que cambió (o todo si force = true). */
async function runSync(force = false) {
  if (!hasGas()) { setSyncStatus('local'); return false; }
  if (!force && !syncedSnapshot) return loadFromServerAndMerge();   // primero hay que conocer el estado de Sheets
  if (syncRunning) { syncAgain = true; return false; }

  syncRunning = true;
  syncAgain = false;
  const revAtStart = localRevision;
  setSyncStatus('syncing');

  try {
    const snap = buildSnapshot(appState);
    const base = (force || !syncedSnapshot) ? {} : syncedSnapshot;
    const dirtyProfile = snap.profile !== base.profile;
    const dirtyCols = SYNC_COLLECTIONS.filter(c => snap[c] !== base[c]);

    if (dirtyProfile || dirtyCols.length > 0) {
      const lease = await gas('apiStartSync', syncMeta.serverVersion || '', !!force, dirtyCols, dirtyProfile);
      const syncId = lease.syncId;
      try {
        if (dirtyProfile) await gas('apiSaveProfile', syncId, JSON.parse(snap.profile));
        for (const c of dirtyCols) await uploadCollection(c, JSON.parse(snap[c]), syncId);
        const fin = await gas('apiFinishSync', syncId);
        syncMeta.serverVersion = fin.version;
      } catch (writeErr) {
        try { await gas('apiAbortSync', syncId); } catch (abortErr) {}
        throw writeErr;
      }
    }

    syncedSnapshot = snap;
    syncMeta.lastSyncAt = new Date().toISOString();
    if (localRevision === revAtStart) syncMeta.pending = false;
    persistSyncMeta();
    syncErrorText = '';
    setSyncStatus(syncMeta.pending ? 'pending' : 'ok');
    return true;
  } catch (err) {
    syncErrorText = err && err.message ? err.message : String(err);
    syncMeta.pending = true;
    persistSyncMeta();
    setSyncStatus(navigator.onLine === false ? 'offline' : 'error');
    return false;
  } finally {
    syncRunning = false;
    if (syncAgain) { syncAgain = false; scheduleSync(500); }
  }
}

/** Descarga todo el estado desde Sheets, por bloques. */
async function fetchServerState(boot) {
  const st = { schemaVersion: 1, profile: boot.profile };
  const size = boot.chunkSize || 3000;
  for (const c of SYNC_COLLECTIONS) {
    const total = (boot.counts && boot.counts[c]) || 0;
    let list = [];
    for (let off = 0; off < total; off += size) {
      const part = await gas('apiLoadChunk', c, off, size);
      list = list.concat(part);
      setSyncProgress(`⬇️ ${c}: ${Math.min(off + size, total)}/${total}`);
    }
    st[c] = list;
  }
  return normalizeState(st);
}

async function adoptServerState(serverState, version) {
  const oldSnap = buildSnapshot(appState);
  const newSnap = buildSnapshot(serverState);
  const changed = Object.keys(newSnap).some(k => newSnap[k] !== oldSnap[k]);

  appState = serverState;
  syncedSnapshot = newSnap;
  syncMeta.pending = false;
  syncMeta.serverVersion = version || '';
  syncMeta.lastSyncAt = new Date().toISOString();
  persistSyncMeta();
  await persistLocal();
  syncErrorText = '';
  setSyncStatus('ok');
  if (changed) refreshAllViews();
}

/**
 * Arranque / sincronización completa.
 *  - Con cambios locales pendientes: la copia local gana y se sube a Sheets.
 *  - Si Sheets aún no tiene datos: se sube la copia local.
 *  - En otro caso: Sheets es la fuente de verdad y reemplaza el caché local.
 */
function reconcileReadOnlyCollections(serverState) {
  // Los cambios locales de una colección sin permiso de escritura se descartan
  // frente a la versión del servidor; nunca se intentan subir con otro rol.
  if (!AuthClient.can('inventory.manage') || !AuthClient.can('inventory.view')) appState.products = serverState.products;
  if (!AuthClient.can('sales.manage') || !AuthClient.can('sales.view')) appState.sales = serverState.sales;
  if (!AuthClient.can('inventory.manage') || !AuthClient.can('history.view')) appState.purchaseHistory = serverState.purchaseHistory;
  if (!AuthClient.can('capital.manage') || !AuthClient.can('capital.view')) appState.capitalMovements = serverState.capitalMovements;
  if (!AuthClient.can('settings.manage') || !AuthClient.can('settings.view')) {
    appState.exchangeRateHistory = serverState.exchangeRateHistory;
    appState.profile = serverState.profile;
  }
}

async function loadFromServerAndMerge(opts = {}) {
  if (!hasGas()) { setSyncStatus('local'); return false; }
  if (syncRunning) return false;
  syncRunning = true;
  setSyncStatus('syncing');
  let pushAfter = false;

  try {
    const boot = await gas('apiBootstrap', !!opts.force);
    sheetsInfo = { url: boot.spreadsheetUrl, name: boot.spreadsheetName };

    if (!opts.force && syncMeta.pending && boot.initialized && syncMeta.serverVersion && boot.version !== syncMeta.serverVersion) {
      showToast('Conflicto de sincronización: Sheets cambió desde tu última sesión. Tus cambios locales se conservaron; descarga la versión actual y reconcilia antes de volver a guardar.', 'error');
      syncErrorText = 'SYNC_CONFLICT: La versión local no coincide con la versión del servidor.';
      syncRunning = false;
      return false;
    }

    if (!opts.force && (syncMeta.pending || !boot.initialized)) {
      // Recupera la base de comparación y sube sólo las colecciones realmente
      // modificadas y permitidas. No exige privilegio de reemplazo total al operador.
      const serverState = await fetchServerState(boot);
      reconcileReadOnlyCollections(serverState);
      syncedSnapshot = buildSnapshot(serverState);
      syncMeta.serverVersion = boot.version || '';
      syncMeta.pending = true;
      await persistLocal();
      persistSyncMeta();
      pushAfter = true;
    } else if (!boot.initialized) {
      showToast('Sheets está vacío: usa "Forzar subida" para enviar tus datos locales', 'warn');
    } else {
      const serverState = await fetchServerState(boot);
      await adoptServerState(serverState, boot.version);
    }
  } catch (err) {
    syncErrorText = err && err.message ? err.message : String(err);
    setSyncStatus(navigator.onLine === false ? 'offline' : 'error');
    syncRunning = false;
    return false;
  }

  syncRunning = false;
  if (pushAfter) return runSync(false);
  return true;
}

async function manualSync() {
  if (!hasGas()) {
    showToast('Esta página no está conectada a Apps Script: solo funciona el caché local', 'warn');
    return;
  }
  if (syncRunning) { showToast('Ya hay una sincronización en curso', 'warn'); return; }
  await persistLocal();
  let ok = true;
  if (syncMeta.pending) ok = await runSync(false);
  if (ok) ok = await loadFromServerAndMerge();
  if (ok) showToast('☁️ Sincronización completada con Google Sheets');
  else showToast(`No se pudo sincronizar: ${syncErrorText || 'error desconocido'}`, 'error');
}

function confirmForcePush() {
  openConfirmModal('Forzar subida a Sheets',
    'Se reemplazarán TODOS los datos de Google Sheets con la copia local de este navegador. ¿Continuar?',
    async () => {
      const ok = await runSync(true);
      if (ok) showToast('Datos locales subidos a Google Sheets');
      else showToast(`No se pudo subir: ${syncErrorText}`, 'error');
    });
}

function confirmForcePull() {
  openConfirmModal('Forzar descarga desde Sheets',
    'Se reemplazarán TODOS los datos locales con lo que hay en Google Sheets. Los cambios locales sin subir se perderán. ¿Continuar?',
    async () => {
      const ok = await loadFromServerAndMerge({ force: true });
      if (ok) showToast('Datos descargados desde Google Sheets');
      else showToast(`No se pudo descargar: ${syncErrorText}`, 'error');
    });
}

async function setupSheetsFromUI() {
  if (!hasGas()) { showToast('Disponible solo cuando la app corre como Web App de Apps Script', 'warn'); return; }
  try {
    const r = await gas('apiSetup');
    sheetsInfo = { url: r.spreadsheetUrl, name: r.spreadsheetName };
    renderSheetsInfo();
    showToast(r.created.length > 0
      ? `Hojas creadas: ${r.created.join(', ')}`
      : 'Las hojas y columnas ya existen; encabezados verificados');
  } catch (err) {
    showToast(`No se pudieron crear las hojas: ${err.message}`, 'error');
  }
}

const SYNC_MODE_UI = {
  syncing: { cls: 'warn',  text: '🔄 Sincronizando con Sheets…',        label: 'Sincronizando' },
  ok:      { cls: '',      text: '☁️ Sheets al día',                    label: 'Al día' },
  pending: { cls: 'warn',  text: '⏳ Cambios por subir a Sheets',        label: 'Pendiente' },
  offline: { cls: 'error', text: '📴 Sin conexión · guardado local',     label: 'Sin conexión' },
  error:   { cls: 'error', text: '⚠️ Error de sincronización',          label: 'Error' },
  local:   { cls: 'muted', text: '💾 Solo caché local (sin Apps Script)', label: 'Modo local' }
};

function setSyncStatus(mode) {
  if (!hasGas()) mode = 'local';
  syncMode = mode;
  const ui = SYNC_MODE_UI[mode] || SYNC_MODE_UI.local;
  const suffix = ui.cls ? ' ' + ui.cls : '';

  const pill = document.getElementById('syncPill');
  const dot = document.getElementById('syncDot');
  const txt = document.getElementById('syncStatusText');
  const badge = document.getElementById('syncBadge');
  const icon = document.getElementById('syncNowIcon');

  if (pill) pill.className = 'offline-pill' + suffix;
  if (dot) dot.className = 'pulse-dot' + suffix;
  if (txt) { txt.textContent = ui.text; txt.title = syncErrorText || ''; }
  if (badge) badge.textContent = ui.label;
  if (icon) icon.className = mode === 'syncing' ? 'spin' : '';
  renderSheetsInfo();
}

function renderSheetsInfo() {
  const link = document.getElementById('openSheetLink');
  if (link) {
    if (sheetsInfo.url) { link.href = sheetsInfo.url; link.style.display = 'inline-flex'; }
    else link.style.display = 'none';
  }
  const box = document.getElementById('sheetsInfoBox');
  if (!box) return;
  const ui = SYNC_MODE_UI[syncMode] || SYNC_MODE_UI.local;
  const last = syncMeta.lastSyncAt ? new Date(syncMeta.lastSyncAt).toLocaleString('es-VE') : '—';
  const sheetName = sheetsInfo.name || (hasGas() ? 'por conectar…' : 'no conectada (modo local)');
  box.innerHTML = `
    <div>Hoja de cálculo: <strong>${escapeHtml(sheetName)}</strong></div>
    <div>Estado: <strong>${escapeHtml(ui.label)}</strong> · Última sincronización: <strong>${escapeHtml(last)}</strong></div>
    <div>Cambios pendientes por subir: <strong>${syncMeta.pending ? 'Sí' : 'No'}</strong>${syncErrorText ? ` · <span style="color:#ff8a9e;">${escapeHtml(syncErrorText)}</span>` : ''}</div>
    <div style="color:var(--text-muted);">Las ediciones hechas directamente en la hoja se leen con "Sincronizar ahora".</div>`;
}

function retryTick() {
  if (!hasGas() || syncRunning) return;
  if (!syncedSnapshot) loadFromServerAndMerge();
  else if (syncMeta.pending) runSync(false);
}

function initSyncLayer() {
  if (!hasGas()) { setSyncStatus('local'); return; }
  setSyncStatus(syncMeta.pending ? 'pending' : 'syncing');
  loadFromServerAndMerge();
  setInterval(retryTick, SYNC_RETRY_MS);
  window.addEventListener('online', retryTick);
  window.addEventListener('offline', () => setSyncStatus('offline'));
  window.addEventListener('beforeunload', (e) => {
    if (syncMeta.pending && hasGas()) { e.preventDefault(); e.returnValue = ''; }
  });
}


/* ==========================================================================
   SISTEMA DE TASA CAMBIARIA POR DÍA
   ========================================================================== */
function getRateForDateFromHistory(stateObj, dateStr) {
  const targetDate = dateStr || getTodayISO(0);
  const history = (stateObj.exchangeRateHistory || [])
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  if (history.length === 0) {
    return Number(stateObj.profile.exchangeRate) || 900.00;
  }

  let effectiveRate = Number(history[0].rate);
  for (let i = 0; i < history.length; i++) {
    if (history[i].date <= targetDate) {
      effectiveRate = Number(history[i].rate);
    } else {
      break;
    }
  }
  return effectiveRate > 0 ? effectiveRate : (Number(stateObj.profile.exchangeRate) || 900.00);
}

function getRateForDate(dateStr) {
  if (!appState) return 900.00;
  return getRateForDateFromHistory(appState, dateStr);
}

function getRate() {
  const selectedDate = document.getElementById('globalRateDate')?.value || getTodayISO(0);
  return getRateForDate(selectedDate);
}

function handleRateDateSelect(dateStr) {
  if (!dateStr) return;
  const r = getRateForDate(dateStr);
  document.getElementById('globalExchangeRate').value = r.toFixed(2);
  refreshAllViews();
}

function setExchangeRateForDate(dateStr, newRate, note = '') {
  const parsed = parseFloat(newRate);
  if (isNaN(parsed) || parsed <= 0) return false;
  const targetDate = dateStr || getTodayISO(0);

  const idx = appState.exchangeRateHistory.findIndex(item => item.date === targetDate);
  if (idx !== -1) {
    appState.exchangeRateHistory[idx].rate = parsed;
    if (note) appState.exchangeRateHistory[idx].note = note;
    appState.exchangeRateHistory[idx].updatedAt = new Date().toISOString();
  } else {
    appState.exchangeRateHistory.push({
      date: targetDate,
      rate: parsed,
      note: note || 'Actualización diaria de tasa',
      updatedAt: new Date().toISOString()
    });
  }
  appState.exchangeRateHistory.sort((a, b) => a.date.localeCompare(b.date));
  appState.profile.exchangeRate = getRateForDate(getTodayISO(0));
  saveState();
  return true;
}

function commitRateForSelectedDate() {
  const dateStr = document.getElementById('globalRateDate').value || getTodayISO(0);
  const val = parseFloat(document.getElementById('globalExchangeRate').value);
  if (isNaN(val) || val <= 0) {
    showToast('Ingresa un precio de dólar válido mayor a 0', 'error');
    return;
  }
  setExchangeRateForDate(dateStr, val, 'Actualización desde barra superior');
  refreshAllViews();
  showToast(`💱 Tasa fijada en ${fmtBs(val)}/$ para el día ${dateStr} y días posteriores`);
}

function saveCustomDateRate(e) {
  e.preventDefault();
  const dateStr = document.getElementById('rateHistoryDateInput').value;
  const val = parseFloat(document.getElementById('rateHistoryValueInput').value);
  const note = document.getElementById('rateHistoryNoteInput').value.trim();
  if (!dateStr || isNaN(val) || val <= 0) {
    showToast('Completa una fecha y tasa válida', 'error');
    return;
  }
  setExchangeRateForDate(dateStr, val, note || 'Actualización manual en historial');
  document.getElementById('globalRateDate').value = dateStr;
  document.getElementById('globalExchangeRate').value = val.toFixed(2);
  document.getElementById('rateHistoryValueInput').value = '';
  document.getElementById('rateHistoryNoteInput').value = '';
  refreshAllViews();
  showToast(`Tasa del día ${dateStr} actualizada a ${fmtBs(val)}/$`);
}

function deleteDateRate(dateStr) {
  if (appState.exchangeRateHistory.length <= 1) {
    showToast('Debe existir al menos una tasa base en el sistema', 'warn');
    return;
  }
  openConfirmModal('Eliminar tasa del día', `¿Eliminar el registro cambiario del ${dateStr}? Ese día heredará la tasa del día anterior.`, () => {
    appState.exchangeRateHistory = appState.exchangeRateHistory.filter(r => r.date !== dateStr);
    appState.profile.exchangeRate = getRateForDate(getTodayISO(0));
    saveState();
    refreshAllViews();
    showToast(`Registro de tasa del ${dateStr} eliminado`, 'warn');
  });
}

/* ==========================================================================
   FORMATO Y CONVERSIÓN
   ========================================================================== */
function toUsd(bsAmount, customRate = null) {
  const r = customRate && customRate > 0 ? customRate : getRate();
  return Number(bsAmount || 0) / r;
}

function fmtBs(num) {
  const val = Number(num || 0);
  return `Bs. ${val.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtUsd(bsAmount, customRate = null) {
  const usd = toUsd(bsAmount, customRate);
  return `$ ${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtUsdDirect(usdAmount) {
  const val = Number(usdAmount || 0);
  return `$ ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDualCell(bsAmount, color = '', customRate = null) {
  const styleColor = color ? `color:${color};` : '';
  return `<span class="mono" style="font-weight:700; ${styleColor}">${fmtBs(bsAmount)}</span><span class="usd-sub">${fmtUsd(bsAmount, customRate)}</span>`;
}

function fmtMoney(num) { return fmtBs(num); }

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, m => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
}

function xmlEscape(str) {
  return String(str ?? '').replace(/[<>&"']/g, c => ({ '<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;' }[c]));
}

function getPackageBadgeHtml(type) {
  if (type === 'bulk') return '<span class="badge badge-purple">🎁 Bulto</span>';
  if (type === 'box') return '<span class="badge badge-cyan">📦 Caja</span>';
  return '<span class="badge badge-blue">📦 Individual</span>';
}

function getProductTypeLabel(type) {
  if (type === 'bulk') return '🎁 Bulto';
  if (type === 'box') return '📦 Caja';
  return '📦 Individual';
}

/* ==========================================================================
   REVERSIÓN RETROACTIVA DE COMPRAS Y AJUSTE DE STOCK
   ========================================================================== */
function revertPurchaseHistoryAndAdjustStock({ movementId = null, productId = null }) {
  const purchases = appState.purchaseHistory || [];
  const matching = purchases.filter(p => {
    if (movementId && p.movementId === movementId) return true;
    if (productId && p.productId === productId) return true;
    return false;
  });

  let reversedUnitsTotal = 0;
  let clampedProductsCount = 0;

  matching.forEach(entry => {
    const unitsToRevert = Number(entry.totalUnits || 0);
    reversedUnitsTotal += unitsToRevert;

    if (entry.productId) {
      const pIdx = appState.products.findIndex(p => p.id === entry.productId);
      if (pIdx !== -1) {
        const currentStock = Number(appState.products[pIdx].stock || 0);
        const nextStock = currentStock - unitsToRevert;
        if (nextStock < 0) {
          appState.products[pIdx].stock = 0;
          clampedProductsCount += 1;
        } else {
          appState.products[pIdx].stock = nextStock;
        }
      }
    }
  });

  if (movementId) {
    appState.purchaseHistory = purchases.filter(p => p.movementId !== movementId);
  } else if (productId) {
    appState.purchaseHistory = purchases.filter(p => p.productId !== productId);
  }

  return {
    reversedEntries: matching.length,
    reversedUnitsTotal,
    clampedProductsCount
  };
}

/* ==========================================================================
   CÁLCULOS FINANCIEROS
   ========================================================================== */
function computeFinancialMetrics() {
  const products = appState.products || [];
  const sales = appState.sales || [];
  const moves = appState.capitalMovements || [];

  const inventoryCostValue = products.reduce((acc, p) => acc + (Number(p.cost) * Number(p.stock)), 0);
  const inventoryRetailValue = products.reduce((acc, p) => acc + (Number(p.price) * Number(p.stock)), 0);
  const totalUnits = products.reduce((acc, p) => acc + Number(p.stock), 0);
  const lowStockProducts = products.filter(p => Number(p.stock) <= Number(p.minStock));

  const totalSalesRevenue = sales.reduce((acc, s) => acc + Number(s.total), 0);
  const totalSalesRevenueUsdHist = sales.reduce((acc, s) => acc + (s.totalUsd !== undefined ? Number(s.totalUsd) : toUsd(s.total, s.rateAtSale)), 0);
  const recoveredCostFromSales = sales.reduce((acc, s) => acc + Number(s.totalCost), 0);
  const grossProfitFromSales = sales.reduce((acc, s) => acc + Number(s.profit), 0);

  const capitalInjections = moves.filter(m => m.type === 'aporte_capital').reduce((acc, m) => acc + Number(m.amount), 0);
  const inventoryPurchases = moves.filter(m => m.type === 'ajuste_compra').reduce((acc, m) => acc + Number(m.amount), 0);
  const operatingExpenses = moves.filter(m => m.type === 'gasto_operativo').reduce((acc, m) => acc + Number(m.amount), 0);
  const ownerWithdrawals = moves.filter(m => m.type === 'retiro_ganancia').reduce((acc, m) => acc + Number(m.amount), 0);

  const liquidCapitalAvailable = capitalInjections + recoveredCostFromSales - inventoryPurchases;
  const totalCapitalPatrimony = liquidCapitalAvailable + inventoryCostValue;
  const netProfitReal = grossProfitFromSales - operatingExpenses;
  const netWithdrawableProfit = netProfitReal - ownerWithdrawals;

  return {
    inventoryCostValue, inventoryRetailValue, totalUnits, lowStockProducts,
    totalSalesRevenue, totalSalesRevenueUsdHist, recoveredCostFromSales, grossProfitFromSales,
    capitalInjections, inventoryPurchases, operatingExpenses, ownerWithdrawals,
    liquidCapitalAvailable, totalCapitalPatrimony, netProfitReal, netWithdrawableProfit
  };
}

/* ==========================================================================
   ANÁLISIS INTELIGENTE (INSIGHTS)
   ========================================================================== */
function generateInsights() {
  const m = computeFinancialMetrics();
  const products = appState.products || [];
  const sales = appState.sales || [];

  const chips = [];
  const healthBars = [];
  let title = '';
  let message = '';

  if (products.length === 0 && sales.length === 0) {
    title = '🌱 Comienza a construir tu negocio';
    message = 'Fija el precio del dólar del día, agrega productos, bultos o cajas en Registro de Inventario y registra ventas para activar el análisis histórico.';
    return { title, message, chips, healthBars };
  }

  let capitalHealth = 0;
  if (m.liquidCapitalAvailable <= 0 && m.inventoryCostValue <= 0) {
    capitalHealth = 5;
    chips.push({ type: 'bad', icon: '🚨', text: 'Capital agotado' });
  } else if (m.liquidCapitalAvailable <= 0) {
    capitalHealth = 30;
    chips.push({ type: 'warn', icon: '⚠️', text: 'Capital líquido en 0' });
  } else if (m.liquidCapitalAvailable < m.inventoryCostValue * 0.2) {
    capitalHealth = 50;
    chips.push({ type: 'warn', icon: '💧', text: 'Liquidez ajustada' });
  } else if (m.liquidCapitalAvailable < m.inventoryCostValue * 0.5) {
    capitalHealth = 75;
    chips.push({ type: 'good', icon: '✅', text: 'Liquidez estable' });
  } else {
    capitalHealth = 100;
    chips.push({ type: 'good', icon: '💪', text: 'Liquidez excelente' });
  }
  healthBars.push({ label: 'Capital líquido', value: capitalHealth, color: capitalHealth >= 70 ? '#00d48a' : (capitalHealth >= 40 ? '#ffb300' : '#ff4d6d') });

  let inventoryHealth = 100;
  if (products.length > 0) {
    const lowCount = m.lowStockProducts.length;
    const lowRatio = lowCount / products.length;
    if (lowRatio === 0) { inventoryHealth = 100; chips.push({ type: 'good', icon: '📦', text: 'Inventario saludable' }); }
    else if (lowRatio <= 0.25) { inventoryHealth = 75; chips.push({ type: 'warn', icon: '📉', text: `${lowCount} artículo(s) con stock bajo` }); }
    else if (lowRatio <= 0.5) { inventoryHealth = 50; chips.push({ type: 'warn', icon: '⚠️', text: `${lowCount} artículos requieren reposición` }); }
    else { inventoryHealth = 25; chips.push({ type: 'bad', icon: '🚨', text: 'Más de la mitad del stock está bajo' }); }
  } else {
    inventoryHealth = 0;
    chips.push({ type: 'warn', icon: '📭', text: 'Sin artículos en catálogo' });
  }
  healthBars.push({ label: 'Inventario', value: inventoryHealth, color: inventoryHealth >= 70 ? '#00d48a' : (inventoryHealth >= 40 ? '#ffb300' : '#ff4d6d') });

  let profitHealth = 0;
  if (sales.length > 0 && m.totalSalesRevenue > 0) {
    const marginPct = (m.grossProfitFromSales / m.totalSalesRevenue) * 100;
    if (marginPct >= 50) { profitHealth = 100; chips.push({ type: 'good', icon: '📈', text: `Margen bruto alto (${marginPct.toFixed(0)}%)` }); }
    else if (marginPct >= 30) { profitHealth = 75; chips.push({ type: 'good', icon: '📊', text: `Margen bruto aceptable (${marginPct.toFixed(0)}%)` }); }
    else if (marginPct >= 15) { profitHealth = 50; chips.push({ type: 'warn', icon: '📉', text: `Margen bruto ajustado (${marginPct.toFixed(0)}%)` }); }
    else { profitHealth = 25; chips.push({ type: 'bad', icon: '⚠️', text: `Margen bruto crítico (${marginPct.toFixed(0)}%)` }); }
  } else {
    profitHealth = 0;
    chips.push({ type: 'info', icon: '🧾', text: 'Sin ventas registradas' });
  }
  healthBars.push({ label: 'Rentabilidad', value: profitHealth, color: profitHealth >= 70 ? '#00d48a' : (profitHealth >= 40 ? '#ffb300' : '#ff4d6d') });

  let expenseHealth = 100;
  if (m.grossProfitFromSales > 0) {
    const expenseRatio = (m.operatingExpenses / m.grossProfitFromSales) * 100;
    if (expenseRatio <= 20) { expenseHealth = 100; chips.push({ type: 'good', icon: '🧾', text: 'Gastos operativos controlados' }); }
    else if (expenseRatio <= 40) { expenseHealth = 75; chips.push({ type: 'info', icon: '📋', text: 'Gastos moderados' }); }
    else if (expenseRatio <= 60) { expenseHealth = 50; chips.push({ type: 'warn', icon: '⚠️', text: 'Gastos operativos elevados' }); }
    else { expenseHealth = 25; chips.push({ type: 'bad', icon: '🔥', text: 'Gastos altos frente a ganancia' }); }
  } else if (m.operatingExpenses > 0) {
    expenseHealth = 20;
    chips.push({ type: 'bad', icon: '💸', text: 'Gastos sin ventas que los respalden' });
  }
  healthBars.push({ label: 'Control de gastos', value: expenseHealth, color: expenseHealth >= 70 ? '#00d48a' : (expenseHealth >= 40 ? '#ffb300' : '#ff4d6d') });

  chips.push({ type: 'info', icon: '💱', text: `${appState.exchangeRateHistory.length} tasa(s) diaria(s) registradas` });

  const avgHealth = healthBars.reduce((a, b) => a + b.value, 0) / healthBars.length;
  if (avgHealth >= 75) title = '💚 Tu negocio está en excelente forma';
  else if (avgHealth >= 55) title = '💛 Tu negocio va bien, con áreas de mejora';
  else if (avgHealth >= 35) title = '🧡 Atención: hay indicadores que requieren acción';
  else title = '🔴 Tu negocio necesita atención prioritaria';

  const parts = [];
  if (m.liquidCapitalAvailable > 0) parts.push(`Capital líquido: ${fmtBs(m.liquidCapitalAvailable)} (${fmtUsd(m.liquidCapitalAvailable)}).`);
  if (m.lowStockProducts.length > 0) parts.push(`${m.lowStockProducts.length} artículo(s) necesitan reposición.`);
  if (m.netProfitReal > 0) parts.push(`Ganancia neta acumulada: ${fmtBs(m.netProfitReal)}.`);
  message = parts.length > 0 ? parts.join(' ') : 'Registra movimientos, compras y ventas para ampliar el diagnóstico.';

  return { title, message, chips, healthBars };
}

function renderInsightBanner() {
  const insight = generateInsights();
  document.getElementById('insightTitle').textContent = insight.title;
  document.getElementById('insightMessage').textContent = insight.message;
  document.getElementById('insightChips').innerHTML = insight.chips.map(c =>
    `<span class="insight-chip ${c.type}">${c.icon} ${escapeHtml(c.text)}</span>`
  ).join('');
  document.getElementById('healthBars').innerHTML = insight.healthBars.map(b => `
    <div class="health-bar-row">
      <span class="health-bar-label">${escapeHtml(b.label)}</span>
      <div class="health-bar-track"><div class="health-bar-fill" style="width:${b.value}%; background:${b.color};"></div></div>
      <span class="health-bar-value" style="color:${b.color};">${b.value}%</span>
    </div>
  `).join('');
}

/* ==========================================================================
   NAVEGACIÓN Y PAGINACIÓN AUXILIAR
   ========================================================================== */
function switchTab(tabId) {
  const permissionByTab = { dashboard:'dashboard.view', inventario:'inventory.view', ventas:'sales.view', historial:'history.view', capital:'capital.view', exportar:'exports.run' };
  const requiredPermission = permissionByTab[tabId];
  if (requiredPermission && !AuthClient.can(requiredPermission)) { showToast('No tienes permiso para acceder a este módulo.', 'error'); return; }
  document.querySelectorAll('.section-view').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
  const targetView = document.getElementById(`view-${tabId}`);
  const targetBtn = document.querySelector(`.nav-btn[data-tab="${tabId}"]`);
  if (targetView) targetView.classList.add('active');
  if (targetBtn) targetBtn.classList.add('active');
  toggleSidebar(false);
  refreshAllViews();
}

function switchHistorySubTab(sub) {
  currentHistorySubTab = sub;
  ['compras', 'analisis', 'tasas'].forEach(key => {
    document.getElementById(`histSub-${key}`).style.display = key === sub ? 'block' : 'none';
    document.getElementById(`subTabBtn-${key}`).classList.toggle('active', key === sub);
  });
  renderHistorySection();
}

function toggleSidebar(open) {
  const sb = document.getElementById('sidebar');
  const ov = document.getElementById('sidebarOverlay');
  if (open) { sb.classList.add('open'); ov.style.display = 'block'; }
  else { sb.classList.remove('open'); ov.style.display = 'none'; }
}

function renderPaginationControls(containerId, totalItems, currentPage, onPageChangeFnName) {
  const container = document.getElementById(containerId);
  if (!container) return;
  if (totalItems <= PAGE_SIZE) {
    container.innerHTML = totalItems > 0 ? `<span>Mostrando ${totalItems} de ${totalItems} registros</span>` : '';
    return;
  }
  const totalPages = Math.ceil(totalItems / PAGE_SIZE);
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const start = (safePage - 1) * PAGE_SIZE + 1;
  const end = Math.min(totalItems, safePage * PAGE_SIZE);

  container.innerHTML = `
    <span>Mostrando <strong>${start}–${end}</strong> de <strong>${totalItems}</strong> registros (Página ${safePage}/${totalPages})</span>
    <div style="display:flex; gap:0.4rem;">
      <button type="button" class="btn btn-sm" ${safePage <= 1 ? 'disabled' : ''} onclick="${onPageChangeFnName}(${safePage - 1})">◀ Anterior</button>
      <button type="button" class="btn btn-sm" ${safePage >= totalPages ? 'disabled' : ''} onclick="${onPageChangeFnName}(${safePage + 1})">Siguiente ▶</button>
    </div>
  `;
}

function goInvPage(p) { invPage = p; renderInventory(); }
function goSalesPage(p) { salesPage = p; renderSalesHistory(); }
function goHistPurchasePage(p) { histPurchasePage = p; renderPurchaseHistory(); }
function goFlowPage(p) { flowPage = p; renderMarginFlowAnalysis(); }
function goCapPage(p) { capPage = p; renderCapitalSection(); }

/* ==========================================================================
   DASHBOARD
   ========================================================================== */
function renderDashboard() {
  const m = computeFinancialMetrics();
  const rate = getRate();

  document.getElementById('dashBusinessTitle').textContent = `${appState.profile.businessName} — Panel de Control`;
  document.getElementById('sidebarRateLabel').textContent = `${rate.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Bs./$`;
  const totalRecs = (appState.products?.length || 0) + (appState.purchaseHistory?.length || 0) + (appState.sales?.length || 0) + (appState.capitalMovements?.length || 0);
  document.getElementById('sidebarTotalRecords').textContent = totalRecs.toLocaleString('es-VE');

  document.getElementById('kpiCapital').textContent = fmtBs(m.liquidCapitalAvailable);
  document.getElementById('kpiCapitalSub').innerHTML = `<strong>${fmtUsd(m.liquidCapitalAvailable)}</strong> · Patrimonio total: ${fmtBs(m.totalCapitalPatrimony)}`;
  document.getElementById('kpiNetProfit').textContent = fmtBs(m.netProfitReal);
  document.getElementById('kpiNetProfitSub').innerHTML = `<strong>${fmtUsd(m.netProfitReal)}</strong> · En caja: ${fmtBs(m.netWithdrawableProfit)}`;
  document.getElementById('kpiInventoryValue').textContent = fmtBs(m.inventoryCostValue);
  document.getElementById('kpiInventorySub').innerHTML = `<strong>${fmtUsd(m.inventoryCostValue)}</strong> · ${m.totalUnits} uds en stock`;
  document.getElementById('kpiTotalSales').textContent = fmtBs(m.totalSalesRevenue);
  document.getElementById('kpiTotalSalesSub').innerHTML = `<strong>${fmtUsdDirect(m.totalSalesRevenueUsdHist)}</strong> (hist.) · ${appState.sales.length} ventas`;

  const navBadge = document.getElementById('lowStockNavBadge');
  if (m.lowStockProducts.length > 0) { navBadge.style.display = 'inline-block'; navBadge.textContent = m.lowStockProducts.length; }
  else navBadge.style.display = 'none';

  const lowBody = document.getElementById('dashLowStockBody');
  if (m.lowStockProducts.length === 0) {
    lowBody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:var(--text-secondary); padding:1.25rem;">✅ Todo el inventario tiene niveles saludables.</td></tr>`;
  } else {
    lowBody.innerHTML = m.lowStockProducts.slice(0, 6).map(p => {
      const pType = p.packageType || (p.isBulk ? 'bulk' : 'unit');
      return `<tr>
        <td><strong>${escapeHtml(p.name)}</strong><br><span style="font-size:0.72rem; color:var(--text-muted);">${escapeHtml(p.sku)}</span></td>
        <td>${getPackageBadgeHtml(pType)}</td>
        <td><span class="badge ${p.stock === 0 ? 'badge-rose' : 'badge-amber'} mono">${p.stock} uds</span></td>
        <td>${fmtDualCell(p.cost)}</td>
      </tr>`;
    }).join('');
  }

  const productProfitMap = {};
  appState.sales.forEach(s => {
    if (!productProfitMap[s.productName]) productProfitMap[s.productName] = { name: s.productName, qty: 0, revenue: 0, profit: 0 };
    productProfitMap[s.productName].qty += Number(s.qty);
    productProfitMap[s.productName].revenue += Number(s.total);
    productProfitMap[s.productName].profit += Number(s.profit);
  });
  const topList = Object.values(productProfitMap).sort((a, b) => b.profit - a.profit).slice(0, 5);
  const topBody = document.getElementById('dashTopProductsBody');
  if (topList.length === 0) {
    topBody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:var(--text-secondary); padding:1.25rem;">Registra ventas para ver los artículos más rentables.</td></tr>`;
  } else {
    topBody.innerHTML = topList.map(item => {
      const marginPct = item.revenue > 0 ? ((item.profit / item.revenue) * 100).toFixed(0) : 0;
      return `<tr><td><strong>${escapeHtml(item.name)}</strong></td><td class="mono">${item.qty}</td><td><span class="badge badge-blue mono">${marginPct}%</span></td><td>${fmtDualCell(item.profit, '#00d48a')}</td></tr>`;
    }).join('');
  }

  renderInsightBanner();
  renderSalesBarSVG();
  renderPaymentDonutSVG();
}

function renderSalesBarSVG() {
  const container = document.getElementById('salesBarChart');
  const sales = appState.sales || [];
  if (sales.length === 0) {
    container.innerHTML = `<div style="text-align:center; color:var(--text-secondary); font-size:0.84rem; padding:2rem;">Aún no hay ventas registradas para graficar.</div>`;
    return;
  }
  const byDate = {};
  sales.forEach(s => {
    if (!byDate[s.date]) byDate[s.date] = { date: s.date, total: 0, cost: 0, profit: 0 };
    byDate[s.date].total += Number(s.total);
    byDate[s.date].cost += Number(s.totalCost);
    byDate[s.date].profit += Number(s.profit);
  });
  const days = Object.values(byDate).sort((a, b) => a.date.localeCompare(b.date)).slice(-6);
  const maxVal = Math.max(...days.map(d => d.total), 10);
  const width = 560, height = 210, padLeft = 58, padBottom = 32, padTop = 16;
  const chartH = height - padBottom - padTop;
  const chartW = width - padLeft - 16;
  const groupW = chartW / days.length;
  const barW = Math.min(18, (groupW - 18) / 3);

  let gridLines = '';
  for (let i = 0; i <= 4; i++) {
    const y = padTop + (chartH / 4) * i;
    const val = maxVal - (maxVal / 4) * i;
    const label = val >= 1000 ? `${(val / 1000).toFixed(1)}k` : Math.round(val);
    gridLines += `<line x1="${padLeft}" y1="${y}" x2="${width - 10}" y2="${y}" stroke="#2a3a5a" stroke-dasharray="3,3" /><text x="${padLeft - 6}" y="${y + 4}" fill="#748296" font-size="10" text-anchor="end" font-family="monospace">${label}</text>`;
  }

  let bars = '';
  days.forEach((d, idx) => {
    const centerX = padLeft + groupW * idx + groupW / 2;
    const hTotal = (d.total / maxVal) * chartH;
    const hCost = (d.cost / maxVal) * chartH;
    const hProfit = (d.profit / maxVal) * chartH;
    const shortDate = d.date.slice(5);
    bars += `<g>
      <rect x="${centerX - barW * 1.6}" y="${padTop + chartH - hTotal}" width="${barW}" height="${Math.max(hTotal, 2)}" rx="3" fill="#4d90ff"><title>Ventas: ${fmtBs(d.total)}</title></rect>
      <rect x="${centerX - barW * 0.45}" y="${padTop + chartH - hCost}" width="${barW}" height="${Math.max(hCost, 2)}" rx="3" fill="#ffb300"><title>Costo: ${fmtBs(d.cost)}</title></rect>
      <rect x="${centerX + barW * 0.7}" y="${padTop + chartH - hProfit}" width="${barW}" height="${Math.max(hProfit, 2)}" rx="3" fill="#00d48a"><title>Ganancia: ${fmtBs(d.profit)}</title></rect>
      <text x="${centerX}" y="${height - 10}" fill="#748296" font-size="10.5" text-anchor="middle" font-family="monospace">${shortDate}</text>
    </g>`;
  });

  container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" style="width:100%; height:auto; overflow:visible;">${gridLines}${bars}</svg>`;
}

function renderPaymentDonutSVG() {
  const container = document.getElementById('capitalDonutChart');
  const sales = appState.sales || [];
  const colors = { 'Pago Móvil': '#4d90ff', 'Efectivo Bs.': '#ffb300', 'Efectivo $': '#00d48a', 'Punto de Venta': '#9b5cf6', 'BioPago': '#ff4d6d' };
  const totals = {};
  PAYMENT_METHODS.forEach(pm => totals[pm] = 0);
  let grandTotal = 0;
  sales.forEach(s => { const key = PAYMENT_METHODS.includes(s.method) ? s.method : 'Pago Móvil'; totals[key] += Number(s.total); grandTotal += Number(s.total); });

  if (grandTotal <= 0) {
    container.innerHTML = `<div style="text-align:center; color:var(--text-secondary); font-size:0.84rem; padding:2rem;">Registra ventas para visualizar la distribución.</div>`;
    return;
  }

  const slices = PAYMENT_METHODS.map(pm => ({ label: pm, val: totals[pm], color: colors[pm] }));
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  const circles = slices.map(s => {
    const pct = s.val / grandTotal;
    const dash = pct * circumference;
    const circle = `<circle r="${radius}" cx="80" cy="80" fill="transparent" stroke="${s.color}" stroke-width="20" stroke-dasharray="${dash} ${circumference}" stroke-dashoffset="${-offset}" transform="rotate(-90 80 80)"><title>${s.label}: ${fmtBs(s.val)}</title></circle>`;
    offset += dash;
    return circle;
  }).join('');

  const legendHtml = slices.map(s => {
    const pct = ((s.val / grandTotal) * 100).toFixed(1);
    return `<div style="display:flex; align-items:center; justify-content:space-between; font-size:0.78rem; padding:0.25rem 0; border-bottom:1px solid rgba(42,58,90,0.4);">
      <div style="display:flex; align-items:center; gap:0.45rem;"><span style="width:10px; height:10px; border-radius:3px; background:${s.color}; display:inline-block;"></span><span style="color:var(--text-secondary);">${s.label}</span></div>
      <div class="mono" style="text-align:right;"><strong>${fmtBs(s.val)}</strong> <span style="color:#00d48a; font-size:0.71rem;">(${fmtUsd(s.val)} · ${pct}%)</span></div>
    </div>`;
  }).join('');

  container.innerHTML = `<div style="display:flex; flex-wrap:wrap; align-items:center; gap:1rem;">
    <svg width="155" height="155" viewBox="0 0 160 160" style="flex-shrink:0; margin:0 auto;">
      <circle r="${radius}" cx="80" cy="80" fill="transparent" stroke="#161b2a" stroke-width="20"></circle>
      ${circles}
      <text x="80" y="75" text-anchor="middle" fill="#748296" font-size="9">TOTAL COBRADO</text>
      <text x="80" y="92" text-anchor="middle" fill="#00d48a" font-size="11.5" font-weight="bold" font-family="monospace">${fmtUsd(grandTotal)}</text>
    </svg>
    <div style="flex:1; min-width:205px;">${legendHtml}</div>
  </div>`;
}

/* ==========================================================================
   INVENTARIO
   ========================================================================== */
function updateProductFormRateDisplay() {
  const d = document.getElementById('prodDate').value || getTodayISO(0);
  const r = getRateForDate(d);
  document.getElementById('prodFormRateIndicator').textContent = `${r.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Bs./$`;
}

function setProductType(type) {
  currentProductType = ['unit', 'bulk', 'box'].includes(type) ? type : 'unit';
  document.getElementById('btnTypeUnit').classList.toggle('active', currentProductType === 'unit');
  document.getElementById('btnTypeBulk').classList.toggle('active', currentProductType === 'bulk');
  document.getElementById('btnTypeBox').classList.toggle('active', currentProductType === 'box');

  const isPack = (currentProductType === 'bulk' || currentProductType === 'box');
  document.getElementById('bulkPanel').classList.toggle('hidden', !isPack);

  if (currentProductType === 'box') {
    document.getElementById('bulkPanelHeading').textContent = '📦 Desglose de Caja (independiente de Individual y Bulto)';
    document.getElementById('lblBulkCount').textContent = 'Cantidad de cajas';
    document.getElementById('lblBulkQty').textContent = 'Unidades por caja';
    document.getElementById('lblBulkCost').innerHTML = 'Costo por caja (Bs.) <span id="prodBulkCostUsdHint" class="usd-inline">($ 0,00)</span>';
    document.getElementById('stockUnitHint').textContent = '(calculado: cajas × uds)';
  } else if (currentProductType === 'bulk') {
    document.getElementById('bulkPanelHeading').textContent = '🎁 Desglose de Bulto (independiente de Individual y Caja)';
    document.getElementById('lblBulkCount').textContent = 'Cantidad de bultos';
    document.getElementById('lblBulkQty').textContent = 'Unidades por bulto';
    document.getElementById('lblBulkCost').innerHTML = 'Costo por bulto (Bs.) <span id="prodBulkCostUsdHint" class="usd-inline">($ 0,00)</span>';
    document.getElementById('stockUnitHint').textContent = '(calculado: bultos × uds)';
  } else {
    document.getElementById('stockUnitHint').textContent = '(unidades individuales)';
  }

  if (isPack) {
    updateProductBulkCalculations();
  } else {
    updateLiveMarginPreview();
  }
}

function updateProductBulkCalculations() {
  if (currentProductType === 'unit') return;
  const d = document.getElementById('prodDate').value || getTodayISO(0);
  const rateForDay = getRateForDate(d);

  const bulkCount = parseInt(document.getElementById('prodBulkCount').value, 10) || 0;
  const bulkQty = parseInt(document.getElementById('prodBulkQty').value, 10) || 0;
  const bulkCost = parseFloat(document.getElementById('prodBulkCost').value) || 0;

  const totalUnits = bulkCount * bulkQty;
  const totalCost = bulkCount * bulkCost;
  const unitCost = bulkQty > 0 ? bulkCost / bulkQty : 0;

  document.getElementById('prodBulkUnitCostDisplay').textContent = fmtBs(unitCost);
  document.getElementById('prodBulkUnitCostUsdDisplay').textContent = fmtUsd(unitCost, rateForDay);
  document.getElementById('prodBulkTotalStockDisplay').textContent = `${totalUnits} uds`;
  document.getElementById('prodBulkTotalCostDisplay').textContent = fmtBs(totalCost);
  document.getElementById('prodBulkTotalCostUsdDisplay').textContent = fmtUsd(totalCost, rateForDay);
  const hintEl = document.getElementById('prodBulkCostUsdHint');
  if (hintEl) hintEl.textContent = `(${fmtUsd(bulkCost, rateForDay)})`;

  document.getElementById('prodStock').value = totalUnits;
  document.getElementById('prodCost').value = unitCost.toFixed(2);
  updateLiveMarginPreview();
}

function updateLiveMarginPreview() {
  const d = document.getElementById('prodDate').value || getTodayISO(0);
  const rateForDay = getRateForDate(d);

  const cost = parseFloat(document.getElementById('prodCost').value) || 0;
  const price = parseFloat(document.getElementById('prodPrice').value) || 0;
  const profit = price - cost;
  const margin = price > 0 ? ((profit / price) * 100).toFixed(1) : 0;
  const color = profit >= 0 ? '#00d48a' : '#ff4d6d';
  document.getElementById('prodCostUsdHint').textContent = `(${fmtUsd(cost, rateForDay)})`;
  document.getElementById('prodPriceUsdHint').textContent = `(${fmtUsd(price, rateForDay)})`;
  document.getElementById('liveMarginPreview').innerHTML =
    `Ganancia/ud: <strong class="mono" style="color:${color};">${fmtBs(profit)} (${fmtUsd(profit, rateForDay)} · ${margin}%)</strong> · Tasa ${d}: <strong>${fmtBs(rateForDay)}/$</strong>`;
}

function recordPurchaseEntry({ date, movementId = null, productId, sku, productName, category, packageType, bulkCount, unitsPerPack, packCostBs, totalUnits, unitCostBs, totalCostBs, note }) {
  const purDate = date || getTodayISO(0);
  const rate = getRateForDate(purDate);
  const totalUsd = rate > 0 ? totalCostBs / rate : 0;
  appState.purchaseHistory.unshift({
    id: 'pur_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
    date: purDate,
    movementId: movementId || null,
    productId: productId || null,
    sku,
    productName,
    category,
    packageType: packageType || 'unit',
    bulkCount: Number(bulkCount || 0),
    unitsPerPack: Number(unitsPerPack || 1),
    packCostBs: Number(packCostBs || unitCostBs),
    totalUnits: Number(totalUnits),
    unitCostBs: Number(unitCostBs),
    totalCostBs: Number(totalCostBs),
    rateAtPurchase: rate,
    totalCostUsd: totalUsd,
    note: note || ''
  });
}

function saveProduct(e) {
  e.preventDefault();
  const id = document.getElementById('prodId').value;
  const prodDate = document.getElementById('prodDate').value || getTodayISO(0);
  const skuPrefix = document.getElementById('prodSkuPrefix').value.trim();
  const skuNumeric = document.getElementById('prodSkuNumeric').value.trim();
  const sku = skuPrefix ? `${skuPrefix}-${skuNumeric}` : skuNumeric;
  const name = document.getElementById('prodName').value.trim();
  const category = document.getElementById('prodCategory').value.trim();
  const cost = parseFloat(document.getElementById('prodCost').value) || 0;
  const price = parseFloat(document.getElementById('prodPrice').value) || 0;
  const stock = parseInt(document.getElementById('prodStock').value, 10) || 0;
  const minStock = parseInt(document.getElementById('prodMinStock').value, 10) || 0;
  const deductCapital = document.getElementById('prodDeductCapital').checked;
  const rateAtDay = getRateForDate(prodDate);

  // Validar SKU duplicado solo en creación
  if (!id) {
    const dup = appState.products.find(p => p.sku.toLowerCase() === sku.toLowerCase());
    if (dup) {
      showToast(`Ya existe un producto con el SKU "${sku}"`, 'error');
      return;
    }
  }

  let bulkInfo = null;
  const isPack = (currentProductType === 'bulk' || currentProductType === 'box');
  if (isPack) {
    const bulkCount = parseInt(document.getElementById('prodBulkCount').value, 10) || 0;
    const bulkQty = parseInt(document.getElementById('prodBulkQty').value, 10) || 0;
    const bulkCost = parseFloat(document.getElementById('prodBulkCost').value) || 0;
    if (bulkCount > 0 && bulkQty > 0 && bulkCost > 0) {
      bulkInfo = {
        packType: currentProductType,
        bulkCount,
        bulkQty,
        bulkCost,
        unitCost: bulkCost / bulkQty
      };
    }
  }

  if (id) {
    const idx = appState.products.findIndex(p => p.id === id);
    if (idx !== -1) {
      appState.products[idx] = {
        ...appState.products[idx],
        sku, name, category, cost, price, stock, minStock,
        packageType: currentProductType,
        isBulk: isPack,
        bulkInfo
      };
      showToast('Artículo actualizado correctamente');
    }
  } else {
    const newId = 'prod_' + Date.now();
    appState.products.push({
      id: newId,
      createdDate: prodDate,
      sku, name, category, cost, price, stock, minStock,
      packageType: currentProductType,
      isBulk: isPack,
      bulkInfo
    });

    if (stock > 0 && cost > 0) {
      const totalInventoryCost = cost * stock;
      const packLabel = currentProductType === 'box' ? 'cajas' : 'bultos';
      const detailText = bulkInfo
        ? `${bulkInfo.bulkCount} ${packLabel} × ${bulkInfo.bulkQty} uds (${stock} uds total)`
        : `${stock} uds individuales`;

      let linkedMoveId = null;
      if (deductCapital) {
        linkedMoveId = 'mov_' + Date.now();
        appState.capitalMovements.unshift({
          id: linkedMoveId,
          date: prodDate,
          type: 'ajuste_compra',
          category: `Compra mercancía: ${name}`,
          amount: totalInventoryCost,
          rateAtMove: rateAtDay,
          amountUsd: totalInventoryCost / rateAtDay,
          note: `${detailText} a ${fmtMoney(cost)} c/u (Tasa: ${fmtBs(rateAtDay)}/$)`
        });
      }

      recordPurchaseEntry({
        date: prodDate,
        movementId: linkedMoveId,
        productId: newId,
        sku,
        productName: name,
        category,
        packageType: currentProductType,
        bulkCount: bulkInfo ? bulkInfo.bulkCount : 0,
        unitsPerPack: bulkInfo ? bulkInfo.bulkQty : 1,
        packCostBs: bulkInfo ? bulkInfo.bulkCost : cost,
        totalUnits: stock,
        unitCostBs: cost,
        totalCostBs: totalInventoryCost,
        note: `Compra inicial (${detailText})`
      });

      showToast(`Registrado: ${fmtBs(totalInventoryCost)} (${fmtUsd(totalInventoryCost, rateAtDay)}) en historial del ${prodDate}.`);
    } else {
      showToast('Artículo agregado al catálogo');
    }
  }

  saveState();
  resetProductForm();
  refreshAllViews();
}

function editProduct(id) {
  const p = appState.products.find(item => item.id === id);
  if (!p) return;
  document.getElementById('prodId').value = p.id;
  document.getElementById('prodDate').value = p.createdDate || getTodayISO(0);
  // Separar SKU en prefijo y numérico
  const skuParts = String(p.sku).split('-');
  document.getElementById('prodSkuPrefix').value = skuParts.length > 1 ? skuParts.slice(0, -1).join('-') : 'PRD';
  document.getElementById('prodSkuNumeric').value = skuParts[skuParts.length - 1] || '';
  document.getElementById('prodName').value = p.name;
  document.getElementById('prodCategory').value = p.category;
  document.getElementById('prodCost').value = p.cost;
  document.getElementById('prodPrice').value = p.price;
  document.getElementById('prodStock').value = p.stock;
  document.getElementById('prodMinStock').value = p.minStock;

  const pType = p.packageType || (p.isBulk ? 'bulk' : 'unit');
  setProductType(pType);
  if ((pType === 'bulk' || pType === 'box') && p.bulkInfo) {
    document.getElementById('prodBulkCount').value = p.bulkInfo.bulkCount;
    document.getElementById('prodBulkQty').value = p.bulkInfo.bulkQty;
    document.getElementById('prodBulkCost').value = p.bulkInfo.bulkCost;
    updateProductBulkCalculations();
  }

  document.getElementById('productFormTitle').textContent = `✏️ Editando: ${p.name}`;
  document.getElementById('saveProdBtn').textContent = 'Actualizar Artículo';
  document.getElementById('cancelEditProdBtn').style.display = 'inline-flex';
  updateProductFormRateDisplay();
  updateLiveMarginPreview();
  document.getElementById('productForm').scrollIntoView({ behavior: 'smooth' });
}

function resetProductForm() {
  document.getElementById('productForm').reset();
  document.getElementById('prodId').value = '';
  document.getElementById('prodDate').value = getTodayISO(0);
  document.getElementById('prodMinStock').value = 5;
  document.getElementById('prodDeductCapital').checked = true;
  document.getElementById('prodBulkCount').value = 1;
  document.getElementById('prodBulkQty').value = 24;
  document.getElementById('prodBulkCost').value = '';
  document.getElementById('prodBulkUnitCostDisplay').textContent = 'Bs. 0,00';
  document.getElementById('prodBulkUnitCostUsdDisplay').textContent = '$ 0,00';
  document.getElementById('prodBulkTotalStockDisplay').textContent = '0 uds';
  document.getElementById('prodBulkTotalCostDisplay').textContent = 'Bs. 0,00';
  document.getElementById('prodBulkTotalCostUsdDisplay').textContent = '$ 0,00';
  setProductType('unit');
  document.getElementById('productFormTitle').textContent = '➕ Registrar Producto / Bulto / Caja';
  document.getElementById('saveProdBtn').textContent = 'Guardar en Inventario';
  document.getElementById('cancelEditProdBtn').style.display = 'none';
  updateProductFormRateDisplay();
  updateLiveMarginPreview();
}

function deleteProduct(id) {
  const p = appState.products.find(item => item.id === id);
  if (!p) return;
  const relatedPurchases = (appState.purchaseHistory || []).filter(pur => pur.productId === id);
  const extraWarning = relatedPurchases.length > 0
    ? ` Se revertirán automáticamente ${relatedPurchases.length} entrada(s) en el historial de compras y se ajustará el stock retroactivamente.`
    : '';

  openConfirmModal('Eliminar artículo', `¿Seguro que deseas eliminar "${p.name}" del inventario?${extraWarning}`, () => {
    const rev = revertPurchaseHistoryAndAdjustStock({ productId: id });
    appState.products = appState.products.filter(item => item.id !== id);
    saveState();
    refreshAllViews();
    if (rev.reversedEntries > 0) {
      showToast(`"${p.name}" eliminado: revertidas ${rev.reversedEntries} entrada(s) (${rev.reversedUnitsTotal} uds) en historial de compras`, 'warn');
    } else {
      showToast('Artículo eliminado del catálogo', 'warn');
    }
  });
}

/* ==========================================================================
   RESTOCK (REPOSICIÓN INTELIGENTE)
   ========================================================================== */
function openRestockModal(id) {
  const p = appState.products.find(item => item.id === id);
  if (!p) return;

  const pType = p.packageType || (p.isBulk ? 'bulk' : 'unit');
  const cost = Number(p.cost || 0);
  const price = Number(p.price || 0);

  if (price > 0 && cost >= 0) {
    restockTargetMarginRatio = (price - cost) / price;
  } else {
    restockTargetMarginRatio = null;
  }

  document.getElementById('restockProdId').value = p.id;
  document.getElementById('restockPackType').value = pType;
  document.getElementById('restockProdLabel').textContent = `${p.name} · Presentación: ${pType === 'box' ? 'Caja' : (pType === 'bulk' ? 'Bulto' : 'Individual')} · Stock actual: ${p.stock} uds`;
  document.getElementById('restockDate').value = getTodayISO(0);
  document.getElementById('restockUnitCost').value = cost > 0 ? cost.toFixed(2) : '';
  document.getElementById('restockSalePrice').value = price > 0 ? price.toFixed(2) : '';

  const isPack = (pType === 'bulk' || pType === 'box');
  document.getElementById('restockUnitQtyGroup').style.display = isPack ? 'none' : 'flex';
  document.getElementById('restockPackFields').classList.toggle('hidden', !isPack);

  if (isPack) {
    const prevUnitsPerPack = (p.bulkInfo && Number(p.bulkInfo.bulkQty) > 0) ? Number(p.bulkInfo.bulkQty) : 24;
    const packWordSing = pType === 'box' ? 'caja' : 'bulto';
    const packWordPlur = pType === 'box' ? 'cajas' : 'bultos';
    document.getElementById('restockPackHeading').textContent = pType === 'box'
      ? '📦 Reposición por Caja (toma unidades por caja registradas)'
      : '🎁 Reposición por Bulto (toma unidades por bulto registradas)';
    document.getElementById('lblRestockPackCount').textContent = `Cantidad de ${packWordPlur} a reponer`;
    document.getElementById('lblRestockUnitsPerPack').textContent = `Unidades por ${packWordSing} (registradas)`;
    document.getElementById('lblRestockCostInput').innerHTML = `Costo Unitario Compra (Bs.) <span id="restockRateHint" class="usd-inline"></span>`;
    document.getElementById('restockPackCount').value = 1;
    document.getElementById('restockUnitsPerPack').value = prevUnitsPerPack;
  } else {
    document.getElementById('lblRestockCostInput').innerHTML = `Costo Unitario Compra (Bs.) <span id="restockRateHint" class="usd-inline"></span>`;
    document.getElementById('restockUnitQty').value = 10;
  }

  updateRestockCalculations();
  document.getElementById('restockModal').classList.add('open');
}

function updateRestockCalculations() {
  const pType = document.getElementById('restockPackType').value || 'unit';
  const restockDate = document.getElementById('restockDate').value || getTodayISO(0);
  const rateForDay = getRateForDate(restockDate);
  document.getElementById('restockRateHint').textContent = `(Tasa ${restockDate}: ${fmtBs(rateForDay)}/$)`;

  let incomingUnits = 0;
  if (pType === 'bulk' || pType === 'box') {
    const packCount = parseInt(document.getElementById('restockPackCount').value, 10) || 0;
    const unitsPerPack = parseInt(document.getElementById('restockUnitsPerPack').value, 10) || 0;
    incomingUnits = packCount * unitsPerPack;
    const packLabel = pType === 'box' ? 'cajas' : 'bultos';
    document.getElementById('restockCalculatedUnitsText').textContent = `${incomingUnits} uds (${packCount} ${packLabel} × ${unitsPerPack} uds)`;
  } else {
    incomingUnits = parseInt(document.getElementById('restockUnitQty').value, 10) || 0;
  }

  const unitCost = parseFloat(document.getElementById('restockUnitCost').value) || 0;

  if (restockTargetMarginRatio !== null && restockTargetMarginRatio < 0.99 && unitCost > 0) {
    const maintainedPrice = unitCost / (1 - restockTargetMarginRatio);
    document.getElementById('restockSalePrice').value = maintainedPrice.toFixed(2);
  }

  const salePrice = parseFloat(document.getElementById('restockSalePrice').value) || 0;
  const totalPurchaseCost = incomingUnits * unitCost;
  const profitPerUnit = salePrice - unitCost;
  const marginPct = salePrice > 0 ? ((profitPerUnit / salePrice) * 100) : 0;

  document.getElementById('restockSummaryUnits').textContent = `${incomingUnits} uds`;
  document.getElementById('restockSummaryTotalCost').textContent = fmtBs(totalPurchaseCost);
  document.getElementById('restockSummaryTotalCostUsd').textContent = fmtUsd(totalPurchaseCost, rateForDay);
  document.getElementById('restockSummaryMargin').textContent = `${marginPct.toFixed(1)}%`;
  document.getElementById('restockSummaryProfitUd').textContent = `Gan./ud: ${fmtBs(profitPerUnit)}`;
  document.getElementById('restockMarginBadge').textContent = `(Margen: ${marginPct.toFixed(1)}%)`;
}

function updateRestockMarginFromPrice() {
  const unitCost = parseFloat(document.getElementById('restockUnitCost').value) || 0;
  const salePrice = parseFloat(document.getElementById('restockSalePrice').value) || 0;
  if (salePrice > 0) {
    restockTargetMarginRatio = (salePrice - unitCost) / salePrice;
  }
  const profitPerUnit = salePrice - unitCost;
  const marginPct = salePrice > 0 ? ((profitPerUnit / salePrice) * 100) : 0;
  document.getElementById('restockSummaryMargin').textContent = `${marginPct.toFixed(1)}%`;
  document.getElementById('restockSummaryProfitUd').textContent = `Gan./ud: ${fmtBs(profitPerUnit)}`;
  document.getElementById('restockMarginBadge').textContent = `(Margen: ${marginPct.toFixed(1)}%)`;
}

function submitRestock(e) {
  e.preventDefault();
  const id = document.getElementById('restockProdId').value;
  const restockDate = document.getElementById('restockDate').value || getTodayISO(0);
  const unitCost = parseFloat(document.getElementById('restockUnitCost').value) || 0;
  const salePrice = parseFloat(document.getElementById('restockSalePrice').value) || 0;
  const deductCapital = document.getElementById('restockDeductCapital').checked;

  const idx = appState.products.findIndex(p => p.id === id);
  if (idx === -1) return;

  const prod = appState.products[idx];
  const pType = prod.packageType || (prod.isBulk ? 'bulk' : 'unit');
  const isPack = (pType === 'bulk' || pType === 'box');

  let qty = 0;
  let packCount = 0;
  let unitsPerPack = 1;
  let detailLabel = '';

  if (isPack) {
    packCount = parseInt(document.getElementById('restockPackCount').value, 10) || 0;
    unitsPerPack = parseInt(document.getElementById('restockUnitsPerPack').value, 10) || 0;
    qty = packCount * unitsPerPack;
    const packWord = pType === 'box' ? 'cajas' : 'bultos';
    detailLabel = `${packCount} ${packWord} × ${unitsPerPack} uds (${qty} uds)`;
  } else {
    qty = parseInt(document.getElementById('restockUnitQty').value, 10) || 0;
    detailLabel = `${qty} uds individuales`;
  }

  if (qty <= 0) {
    showToast('La cantidad a reponer debe ser mayor a 0', 'error');
    return;
  }

  const totalPurchase = qty * unitCost;
  const rateAtDay = getRateForDate(restockDate);

  prod.stock += qty;
  prod.cost = unitCost;
  if (salePrice > 0) prod.price = salePrice;

  if (isPack) {
    prod.bulkInfo = {
      packType: pType,
      bulkCount: packCount,
      bulkQty: unitsPerPack,
      bulkCost: unitCost * unitsPerPack,
      unitCost
    };
  }

  let linkedMoveId = null;
  if (deductCapital && totalPurchase > 0) {
    linkedMoveId = 'mov_' + Date.now();
    appState.capitalMovements.unshift({
      id: linkedMoveId,
      date: restockDate,
      type: 'ajuste_compra',
      category: `Reposición: ${prod.name}`,
      amount: totalPurchase,
      rateAtMove: rateAtDay,
      amountUsd: totalPurchase / rateAtDay,
      note: `Entrada de ${detailLabel} a ${fmtMoney(unitCost)} c/u · Venta: ${fmtMoney(prod.price)} (Tasa: ${fmtBs(rateAtDay)}/$)`
    });
  }

  recordPurchaseEntry({
    date: restockDate,
    movementId: linkedMoveId,
    productId: prod.id,
    sku: prod.sku,
    productName: prod.name,
    category: prod.category,
    packageType: pType,
    bulkCount: isPack ? packCount : 0,
    unitsPerPack: isPack ? unitsPerPack : 1,
    packCostBs: isPack ? unitCost * unitsPerPack : unitCost,
    totalUnits: qty,
    unitCostBs: unitCost,
    totalCostBs: totalPurchase,
    note: `Reposición (${detailLabel})`
  });

  saveState();
  closeModal('restockModal');
  refreshAllViews();
  showToast(`+${qty} unidades (${detailLabel}) repuestas el ${restockDate} · Precio venta: ${fmtBs(prod.price)}`);
}

function renderInventory() {
  const search = (document.getElementById('invSearchInput').value || '').toLowerCase();
  const filter = document.getElementById('invFilterSelect').value;
  const typeFilter = document.getElementById('invTypeFilter').value;

  const filtered = (appState.products || []).filter(p => {
    const pType = p.packageType || (p.isBulk ? 'bulk' : 'unit');
    if (typeFilter !== 'all' && pType !== typeFilter) return false;
    const matchesText = p.name.toLowerCase().includes(search) || p.sku.toLowerCase().includes(search) || p.category.toLowerCase().includes(search);
    if (!matchesText) return false;
    if (filter === 'low') return Number(p.stock) <= Number(p.minStock);
    if (filter === 'ok') return Number(p.stock) > Number(p.minStock);
    return true;
  });

  document.getElementById('invTotalCountBadge').textContent = filtered.length.toLocaleString('es-VE');

  const tbody = document.getElementById('inventoryTableBody');
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; color:var(--text-secondary); padding:1.5rem;">No se encontraron artículos con ese filtro.</td></tr>`;
    renderPaginationControls('inventoryPagination', 0, 1, 'goInvPage');
    return;
  }

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  if (invPage > totalPages) invPage = totalPages;
  const slice = filtered.slice((invPage - 1) * PAGE_SIZE, invPage * PAGE_SIZE);

  tbody.innerHTML = slice.map(p => {
    const pType = p.packageType || (p.isBulk ? 'bulk' : 'unit');
    const marginPct = p.price > 0 ? (((p.price - p.cost) / p.price) * 100).toFixed(1) : '0.0';
    const isLow = Number(p.stock) <= Number(p.minStock);
    const totalCostVal = Number(p.cost) * Number(p.stock);
    const packWord = pType === 'box' ? 'cajas' : 'bultos';
    const stockLabel = (pType === 'bulk' || pType === 'box') && p.bulkInfo && p.bulkInfo.bulkQty > 0
      ? `${p.stock} uds (${Math.floor(p.stock / p.bulkInfo.bulkQty)} ${packWord} + ${p.stock % p.bulkInfo.bulkQty})`
      : `${p.stock} uds`;

    return `<tr>
      <td class="mono" style="color:var(--text-secondary);">${escapeHtml(p.sku)}</td>
      <td><strong>${escapeHtml(p.name)}</strong></td>
      <td><span class="badge badge-blue">${escapeHtml(p.category)}</span></td>
      <td>${getPackageBadgeHtml(pType)}</td>
      <td>${fmtDualCell(p.cost)}</td>
      <td>${fmtDualCell(p.price, '#e2e8f0')}</td>
      <td class="mono" style="color:#00d48a;">${marginPct}%</td>
      <td><span class="badge ${p.stock === 0 ? 'badge-rose' : (isLow ? 'badge-amber' : 'badge-emerald')} mono">${stockLabel} ${isLow ? '⚠️' : ''}</span></td>
      <td>${fmtDualCell(totalCostVal)}</td>
      <td><div style="display:flex; gap:0.35rem;">
        ${AuthClient.can('inventory.manage') ? `<button class="btn btn-emerald btn-sm" title="Reponer stock" onclick="openRestockModal('${p.id}')">+ Stock</button><button class="btn btn-sm" title="Editar" onclick="editProduct('${p.id}')">✏️</button><button class="btn btn-danger btn-sm" title="Eliminar" onclick="deleteProduct('${p.id}')">🗑️</button>` : '<span class="kf-auth-small">Solo lectura</span>'}
      </div></td>
    </tr>`;
  }).join('');

  renderPaginationControls('inventoryPagination', filtered.length, invPage, 'goInvPage');
}

/* ==========================================================================
   VENTAS
   ========================================================================== */
function populateSaleProductSelect() {
  const select = document.getElementById('saleProductSelect');
  const products = appState.products || [];
  if (products.length === 0) {
    select.innerHTML = `<option value="">-- Primero agrega productos, bultos o cajas en Registro de Inventario --</option>`;
    return;
  }
  select.innerHTML = products.map(p => {
    const pType = p.packageType || (p.isBulk ? 'bulk' : 'unit');
    const tag = pType === 'box' ? '[Caja]' : (pType === 'bulk' ? '[Bulto]' : '[Ud]');
    return `<option value="${p.id}">${tag} ${escapeHtml(p.name)} (Disp: ${p.stock} uds · ${fmtBs(p.price)})</option>`;
  }).join('');
  updateSaleCalculator(true);
}

function updateSaleCalculator(resetPrice = false) {
  const prodId = document.getElementById('saleProductSelect').value;
  const p = appState.products.find(item => item.id === prodId);
  const qty = parseInt(document.getElementById('saleQty').value, 10) || 0;
  const priceInput = document.getElementById('saleUnitPrice');
  const saleDate = document.getElementById('saleDate').value || getTodayISO(0);
  const rateForDay = getRateForDate(saleDate);

  document.getElementById('saleDateRateHint').textContent = `(Tasa: ${fmtBs(rateForDay)}/$)`;

  if (!p) {
    document.getElementById('saleUnitUsdHint').textContent = '($ 0,00)';
    document.getElementById('prevSaleTotal').textContent = 'Bs. 0,00';
    document.getElementById('prevSaleTotalUsd').textContent = '$ 0,00';
    document.getElementById('prevSaleCost').textContent = 'Bs. 0,00';
    document.getElementById('prevSaleCostUsd').textContent = '$ 0,00';
    document.getElementById('prevSaleProfit').textContent = 'Bs. 0,00';
    document.getElementById('prevSaleProfitUsd').textContent = '$ 0,00';
    return;
  }

  if (resetPrice || !priceInput.value) priceInput.value = p.price;
  const unitPrice = parseFloat(priceInput.value) || 0;
  const total = unitPrice * qty;
  const totalCost = Number(p.cost) * qty;
  const profit = total - totalCost;

  document.getElementById('saleUnitUsdHint').textContent = `(${fmtUsd(unitPrice, rateForDay)})`;
  document.getElementById('prevSaleTotal').textContent = fmtBs(total);
  document.getElementById('prevSaleTotalUsd').textContent = fmtUsd(total, rateForDay);
  document.getElementById('prevSaleCost').textContent = fmtBs(totalCost);
  document.getElementById('prevSaleCostUsd').textContent = fmtUsd(totalCost, rateForDay);
  document.getElementById('prevSaleProfit').textContent = fmtBs(profit);
  document.getElementById('prevSaleProfitUsd').textContent = fmtUsd(profit, rateForDay);
}

function registerSale(e) {
  e.preventDefault();
  const prodId = document.getElementById('saleProductSelect').value;
  const pIdx = appState.products.findIndex(item => item.id === prodId);
  if (pIdx === -1) { showToast('Selecciona un artículo válido', 'error'); return; }

  const prod = appState.products[pIdx];
  const pType = prod.packageType || (prod.isBulk ? 'bulk' : 'unit');
  const qty = parseInt(document.getElementById('saleQty').value, 10) || 0;
  const unitPrice = parseFloat(document.getElementById('saleUnitPrice').value) || 0;
  const method = document.getElementById('salePaymentMethod').value;
  const date = document.getElementById('saleDate').value || getTodayISO(0);
  const rateAtSale = getRateForDate(date);

  if (qty <= 0) { showToast('La cantidad debe ser mayor a 0', 'error'); return; }
  if (prod.stock < qty) { showToast(`Stock insuficiente. Solo quedan ${prod.stock} unidades.`, 'error'); return; }

  const total = unitPrice * qty;
  const totalCost = Number(prod.cost) * qty;
  const profit = total - totalCost;

  appState.products[pIdx].stock -= qty;
  appState.sales.unshift({
    id: 'sale_' + Date.now(),
    date,
    productId: prod.id,
    productName: prod.name,
    packageType: pType,
    qty,
    unitCost: Number(prod.cost),
    unitPrice,
    total,
    totalCost,
    profit,
    rateAtSale,
    totalUsd: total / rateAtSale,
    profitUsd: profit / rateAtSale,
    method
  });

  saveState();
  document.getElementById('saleQty').value = 1;
  refreshAllViews();
  showToast(`Venta (${date} · Tasa ${fmtBs(rateAtSale)}): +${fmtBs(profit)} Ganancia`);
}

function deleteSale(id) {
  const s = appState.sales.find(item => item.id === id);
  if (!s) return;
  openConfirmModal('Anular venta', `¿Anular esta venta de "${s.productName}" (${s.qty} uds) y devolver unidades al inventario?`, () => {
    const pIdx = appState.products.findIndex(p => p.id === s.productId);
    if (pIdx !== -1) appState.products[pIdx].stock += Number(s.qty);
    appState.sales = appState.sales.filter(item => item.id !== id);
    saveState();
    refreshAllViews();
    showToast('Venta anulada e inventario restaurado', 'warn');
  });
}

function renderSalesHistory() {
  const query = (document.getElementById('salesSearchInput').value || '').toLowerCase();
  const methodFilter = document.getElementById('salesMethodFilter').value;
  const sales = (appState.sales || []).filter(s => {
    const matchesQuery = s.productName.toLowerCase().includes(query) || s.date.toLowerCase().includes(query);
    if (!matchesQuery) return false;
    if (methodFilter !== 'all' && s.method !== methodFilter) return false;
    return true;
  });

  document.getElementById('salesTotalCountBadge').textContent = sales.length.toLocaleString('es-VE');

  const methodMap = {};
  const methodUsdMap = {};
  PAYMENT_METHODS.forEach(pm => { methodMap[pm] = 0; methodUsdMap[pm] = 0; });
  let grandTotal = 0;
  (appState.sales || []).forEach(s => {
    const key = PAYMENT_METHODS.includes(s.method) ? s.method : 'Pago Móvil';
    const r = s.rateAtSale || getRateForDate(s.date);
    methodMap[key] += Number(s.total);
    methodUsdMap[key] += (s.totalUsd !== undefined ? Number(s.totalUsd) : Number(s.total) / r);
    grandTotal += Number(s.total);
  });

  const methodIcons = { 'Pago Móvil': '📲', 'Efectivo Bs.': '💵', 'Efectivo $': '💲', 'Punto de Venta': '💳', 'BioPago': '🖐️' };
  document.getElementById('paymentMethodsBreakdown').innerHTML = PAYMENT_METHODS.map(method => {
    const amount = methodMap[method] || 0;
    const usdAmt = methodUsdMap[method] || 0;
    const pct = grandTotal > 0 ? ((amount / grandTotal) * 100).toFixed(1) : '0.0';
    return `<div style="padding:0.55rem 0.7rem; background:var(--bg-input); border-radius:8px; border:1px solid var(--border-subtle);">
      <div style="display:flex; justify-content:space-between; align-items:center; font-size:0.82rem; margin-bottom:0.3rem;">
        <span style="font-weight:600;">${methodIcons[method]} ${escapeHtml(method)}</span>
        <span class="mono" style="text-align:right;"><strong>${fmtBs(amount)}</strong><span style="color:#00d48a; font-size:0.74rem;"> (${fmtUsdDirect(usdAmt)} · ${pct}%)</span></span>
      </div>
      <div style="width:100%; height:6px; background:#070a14; border-radius:999px; overflow:hidden;">
        <div style="width:${pct}%; height:100%; background:linear-gradient(90deg, #4d90ff, #00d48a);"></div>
      </div>
    </div>`;
  }).join('');

  const tbody = document.getElementById('salesTableBody');
  if (sales.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--text-secondary); padding:1.5rem;">No hay ventas registradas que coincidan.</td></tr>`;
    renderPaginationControls('salesPagination', 0, 1, 'goSalesPage');
    return;
  }

  const totalPages = Math.ceil(sales.length / PAGE_SIZE);
  if (salesPage > totalPages) salesPage = totalPages;
  const slice = sales.slice((salesPage - 1) * PAGE_SIZE, salesPage * PAGE_SIZE);

  const methodBadgeClass = { 'Pago Móvil': 'badge-blue', 'Efectivo Bs.': 'badge-amber', 'Efectivo $': 'badge-emerald', 'Punto de Venta': 'badge-purple', 'BioPago': 'badge-rose' };
  tbody.innerHTML = slice.map(s => {
    const r = s.rateAtSale || getRateForDate(s.date);
    return `<tr>
      <td><span class="mono" style="color:var(--text-primary); font-weight:600;">${escapeHtml(s.date)}</span><span class="usd-sub">Tasa: ${fmtBs(r)}</span></td>
      <td><strong>${escapeHtml(s.productName)}</strong></td>
      <td class="mono">${s.qty} uds</td>
      <td>${fmtDualCell(s.total, '', r)}</td>
      <td>${fmtDualCell(s.totalCost, '#4d90ff', r)}</td>
      <td>${fmtDualCell(s.profit, '#00d48a', r)}</td>
      <td><span class="badge ${methodBadgeClass[s.method] || 'badge-blue'}">${escapeHtml(s.method)}</span></td>
      <td>${AuthClient.can('sales.manage') ? `<button class="btn btn-danger btn-sm" onclick="deleteSale('${s.id}')">Anular</button>` : '<span class="kf-auth-small">Solo lectura</span>'}</td>
    </tr>`;
  }).join('');

  renderPaginationControls('salesPagination', sales.length, salesPage, 'goSalesPage');
}

/* ==========================================================================
   HISTORIAL
   ========================================================================== */
function renderHistorySection() {
  if (currentHistorySubTab === 'compras') renderPurchaseHistory();
  else if (currentHistorySubTab === 'analisis') {
    renderMarginFlowAnalysis();
    renderDailyCashFlow();
    renderPurchaseDateComparison();
  } else if (currentHistorySubTab === 'tasas') {
    renderRateHistoryView();
  }
}

function renderPurchaseHistory() {
  const purchases = appState.purchaseHistory || [];
  const currentRate = getRate();

  const totalPurchasedBs = purchases.reduce((acc, p) => acc + Number(p.totalCostBs || 0), 0);
  const totalPurchasedUsdHist = purchases.reduce((acc, p) => {
    const r = p.rateAtPurchase || getRateForDate(p.date);
    return acc + (p.totalCostUsd !== undefined ? Number(p.totalCostUsd) : Number(p.totalCostBs || 0) / r);
  }, 0);
  const totalUnitsBought = purchases.reduce((acc, p) => acc + Number(p.totalUnits || 0), 0);
  const repositionTodayBs = totalPurchasedUsdHist * currentRate;
  const diffBs = repositionTodayBs - totalPurchasedBs;

  document.getElementById('histTotalPurchasedBs').textContent = fmtBs(totalPurchasedBs);
  document.getElementById('histTotalPurchasedUsd').textContent = `Equiv. real al día de compra: ${fmtUsdDirect(totalPurchasedUsdHist)}`;
  document.getElementById('histRepositionTodayBs').textContent = fmtBs(repositionTodayBs);
  document.getElementById('histRepositionDiffSub').textContent = `Impacto cambiario: ${diffBs >= 0 ? '+' : ''}${fmtBs(diffBs)} respecto al gasto original`;
  document.getElementById('histTotalUnitsBought').textContent = `${totalUnitsBought.toLocaleString('es-VE')} uds`;
  document.getElementById('histPurchasesCountSub').textContent = `${purchases.length.toLocaleString('es-VE')} compras registradas en el historial`;

  const byDayMap = {};
  purchases.forEach(p => {
    if (!byDayMap[p.date]) {
      byDayMap[p.date] = {
        date: p.date,
        rate: p.rateAtPurchase || getRateForDate(p.date),
        count: 0,
        units: 0,
        totalBs: 0,
        totalUsd: 0,
        itemsPreview: []
      };
    }
    const entry = byDayMap[p.date];
    const r = p.rateAtPurchase || getRateForDate(p.date);
    const usdVal = p.totalCostUsd !== undefined ? Number(p.totalCostUsd) : Number(p.totalCostBs) / r;
    entry.count += 1;
    entry.units += Number(p.totalUnits || 0);
    entry.totalBs += Number(p.totalCostBs || 0);
    entry.totalUsd += usdVal;
    if (entry.itemsPreview.length < 3 && !entry.itemsPreview.includes(p.productName)) {
      entry.itemsPreview.push(p.productName);
    }
  });

  const dayRows = Object.values(byDayMap).sort((a, b) => b.date.localeCompare(a.date));
  const summaryBody = document.getElementById('dailyPurchasesSummaryBody');
  if (dayRows.length === 0) {
    summaryBody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:var(--text-secondary); padding:1.3rem;">No hay compras registradas aún. Agrega mercancía en Registro de Inventario o Balance de Capital.</td></tr>`;
  } else {
    summaryBody.innerHTML = dayRows.map(d => {
      const todayEquivBs = d.totalUsd * currentRate;
      return `<tr>
        <td class="mono" style="font-weight:700; color:#8ab4ff;">${escapeHtml(d.date)}</td>
        <td class="mono">${fmtBs(d.rate)}/$</td>
        <td class="mono">${d.count} comp. (${d.units} uds)</td>
        <td style="font-size:0.79rem; color:var(--text-secondary);">${escapeHtml(d.itemsPreview.join(', '))}${d.count > 3 ? '...' : ''}</td>
        <td class="mono" style="font-weight:700; color:#e2e8f0;">${fmtBs(d.totalBs)}</td>
        <td class="mono" style="color:#3fffae; font-weight:700;">${fmtUsdDirect(d.totalUsd)}</td>
        <td class="mono" style="color:#ffb300;">${fmtBs(todayEquivBs)}</td>
      </tr>`;
    }).join('');
  }

  const dateFilter = document.getElementById('histPurchaseDateFilter').value;
  const typeFilter = document.getElementById('histPurchaseTypeFilter').value;
  const query = (document.getElementById('histPurchaseSearch').value || '').toLowerCase();

  const filtered = purchases.filter(p => {
    if (dateFilter && p.date !== dateFilter) return false;
    const pType = p.packageType || 'unit';
    if (typeFilter !== 'all' && pType !== typeFilter) return false;
    if (query && !(p.productName.toLowerCase().includes(query) || (p.sku || '').toLowerCase().includes(query) || (p.note || '').toLowerCase().includes(query))) return false;
    return true;
  });

  const detailBody = document.getElementById('detailedPurchasesBody');
  if (filtered.length === 0) {
    detailBody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--text-secondary); padding:1.3rem;">Sin registros que coincidan con el filtro seleccionado.</td></tr>`;
    renderPaginationControls('detailedPurchasesPagination', 0, 1, 'goHistPurchasePage');
    return;
  }

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  if (histPurchasePage > totalPages) histPurchasePage = totalPages;
  const slice = filtered.slice((histPurchasePage - 1) * PAGE_SIZE, histPurchasePage * PAGE_SIZE);

  detailBody.innerHTML = slice.map(p => {
    const pType = p.packageType || 'unit';
    const r = p.rateAtPurchase || getRateForDate(p.date);
    const usdVal = p.totalCostUsd !== undefined ? Number(p.totalCostUsd) : Number(p.totalCostBs) / r;
    let qtyDetail = `${p.totalUnits} uds`;
    if ((pType === 'bulk' || pType === 'box') && p.bulkCount > 0) {
      const label = pType === 'box' ? 'cajas' : 'bultos';
      qtyDetail = `${p.bulkCount} ${label} × ${p.unitsPerPack} uds = ${p.totalUnits} uds`;
    }
    return `<tr>
      <td class="mono">${escapeHtml(p.date)}</td>
      <td><strong>${escapeHtml(p.productName)}</strong><br><span style="font-size:0.71rem; color:var(--text-muted);">${escapeHtml(p.sku || '')}</span></td>
      <td>${getPackageBadgeHtml(pType)}</td>
      <td style="font-size:0.79rem;">${escapeHtml(qtyDetail)}</td>
      <td class="mono">${fmtBs(p.unitCostBs)}</td>
      <td class="mono" style="font-weight:700;">${fmtBs(p.totalCostBs)}</td>
      <td class="mono" style="color:var(--text-secondary);">${fmtBs(r)}</td>
      <td class="mono" style="color:#3fffae; font-weight:700;">${fmtUsdDirect(usdVal)}</td>
    </tr>`;
  }).join('');

  renderPaginationControls('detailedPurchasesPagination', filtered.length, histPurchasePage, 'goHistPurchasePage');
}

function renderMarginFlowAnalysis() {
  const products = appState.products || [];
  const purchases = appState.purchaseHistory || [];
  const sales = appState.sales || [];

  const groups = {
    unit: { title: '📦 Productos Individuales', count: 0, stockUnits: 0, investedBs: 0, revenueBs: 0, profitBs: 0 },
    bulk: { title: '🎁 Bultos', count: 0, stockUnits: 0, investedBs: 0, revenueBs: 0, profitBs: 0 },
    box:  { title: '📦 Cajas', count: 0, stockUnits: 0, investedBs: 0, revenueBs: 0, profitBs: 0 }
  };

  const itemStatsMap = {};
  products.forEach(p => {
    const t = p.packageType || (p.isBulk ? 'bulk' : 'unit');
    if (groups[t]) {
      groups[t].count += 1;
      groups[t].stockUnits += Number(p.stock || 0);
    }
    itemStatsMap[p.id] = {
      id: p.id,
      sku: p.sku,
      name: p.name,
      type: t,
      currentStock: Number(p.stock || 0),
      currentCost: Number(p.cost || 0),
      currentPrice: Number(p.price || 0),
      unitsBought: 0,
      investedBs: 0,
      unitsSold: 0,
      revenueBs: 0,
      cogsBs: 0,
      profitBs: 0,
      profitUsd: 0
    };
  });

  purchases.forEach(pur => {
    const t = pur.packageType || 'unit';
    if (groups[t]) groups[t].investedBs += Number(pur.totalCostBs || 0);
    if (pur.productId && itemStatsMap[pur.productId]) {
      itemStatsMap[pur.productId].unitsBought += Number(pur.totalUnits || 0);
      itemStatsMap[pur.productId].investedBs += Number(pur.totalCostBs || 0);
    }
  });

  sales.forEach(s => {
    const prod = products.find(p => p.id === s.productId);
    const t = s.packageType || (prod ? (prod.packageType || (prod.isBulk ? 'bulk' : 'unit')) : 'unit');
    const r = s.rateAtSale || getRateForDate(s.date);
    if (groups[t]) {
      groups[t].revenueBs += Number(s.total || 0);
      groups[t].profitBs += Number(s.profit || 0);
    }
    if (s.productId && itemStatsMap[s.productId]) {
      itemStatsMap[s.productId].unitsSold += Number(s.qty || 0);
      itemStatsMap[s.productId].revenueBs += Number(s.total || 0);
      itemStatsMap[s.productId].cogsBs += Number(s.totalCost || 0);
      itemStatsMap[s.productId].profitBs += Number(s.profit || 0);
      itemStatsMap[s.productId].profitUsd += (s.profitUsd !== undefined ? Number(s.profitUsd) : Number(s.profit || 0) / r);
    }
  });

  document.getElementById('packageTypeFlowCards').innerHTML = Object.values(groups).map(g => {
    const avgMargin = g.revenueBs > 0 ? ((g.profitBs / g.revenueBs) * 100).toFixed(1) : '0.0';
    return `<div class="card" style="background:var(--bg-input);">
      <div class="card-title"><span>${g.title}</span><span class="badge badge-blue">${g.count} ítems</span></div>
      <div style="display:flex; flex-direction:column; gap:0.42rem; font-size:0.8rem; margin-top:0.5rem;">
        <div style="display:flex; justify-content:space-between;"><span style="color:var(--text-secondary);">Stock actual:</span><strong class="mono">${g.stockUnits} uds</strong></div>
        <div style="display:flex; justify-content:space-between;"><span style="color:var(--text-secondary);">Comprado (Entrada):</span><strong class="mono">${fmtBs(g.investedBs)}</strong></div>
        <div style="display:flex; justify-content:space-between;"><span style="color:var(--text-secondary);">Vendido (Salida):</span><strong class="mono" style="color:#8ab4ff;">${fmtBs(g.revenueBs)}</strong></div>
        <div style="display:flex; justify-content:space-between;"><span style="color:var(--text-secondary);">Margen / Utilidad:</span><strong class="mono" style="color:#00d48a;">${fmtBs(g.profitBs)} (${avgMargin}%)</strong></div>
      </div>
    </div>`;
  }).join('');

  const typeFilter = document.getElementById('flowTypeFilter').value;
  const query = (document.getElementById('flowSearchInput').value || '').toLowerCase();

  const rows = Object.values(itemStatsMap).filter(item => {
    if (typeFilter !== 'all' && item.type !== typeFilter) return false;
    if (query && !(item.name.toLowerCase().includes(query) || (item.sku || '').toLowerCase().includes(query))) return false;
    return true;
  }).sort((a, b) => b.profitBs - a.profitBs);

  const tbody = document.getElementById('marginFlowTableBody');
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; color:var(--text-secondary); padding:1.4rem;">No hay artículos para analizar con ese filtro.</td></tr>`;
    renderPaginationControls('marginFlowPagination', 0, 1, 'goFlowPage');
    return;
  }

  const totalPages = Math.ceil(rows.length / PAGE_SIZE);
  if (flowPage > totalPages) flowPage = totalPages;
  const slice = rows.slice((flowPage - 1) * PAGE_SIZE, flowPage * PAGE_SIZE);

  tbody.innerHTML = slice.map(item => {
    const marginPct = item.revenueBs > 0
      ? ((item.profitBs / item.revenueBs) * 100)
      : (item.currentPrice > 0 ? (((item.currentPrice - item.currentCost) / item.currentPrice) * 100) : 0);
    const roiPct = item.cogsBs > 0 ? ((item.profitBs / item.cogsBs) * 100) : 0;
    const rotationRate = (item.unitsBought > 0) ? Math.min(100, Math.round((item.unitsSold / item.unitsBought) * 100)) : (item.unitsSold > 0 ? 100 : 0);

    let flowBadge = '<span class="badge badge-blue">Sin rotación</span>';
    if (rotationRate >= 70) flowBadge = `<span class="badge badge-emerald">Alta (${rotationRate}%)</span>`;
    else if (rotationRate >= 30) flowBadge = `<span class="badge badge-amber">Media (${rotationRate}%)</span>`;
    else if (item.unitsSold > 0) flowBadge = `<span class="badge badge-purple">Baja (${rotationRate}%)</span>`;

    return `<tr>
      <td><strong>${escapeHtml(item.name)}</strong><br><span class="mono" style="font-size:0.71rem; color:var(--text-muted);">${escapeHtml(item.sku)}</span></td>
      <td>${getPackageBadgeHtml(item.type)}</td>
      <td class="mono" style="font-size:0.79rem;">+${item.unitsBought} / -${item.unitsSold} / <strong>${item.currentStock}</strong></td>
      <td class="mono">${fmtBs(item.investedBs)}</td>
      <td class="mono" style="color:#8ab4ff;">${fmtBs(item.revenueBs)}</td>
      <td><span class="mono" style="font-weight:700; color:#00d48a;">${fmtBs(item.profitBs)}</span><span class="usd-sub">${fmtUsdDirect(item.profitUsd)}</span></td>
      <td class="mono" style="color:${marginPct >= 20 ? '#00d48a' : '#ffb300'};">${marginPct.toFixed(1)}%</td>
      <td class="mono">${roiPct.toFixed(1)}%</td>
      <td>${flowBadge}</td>
    </tr>`;
  }).join('');

  renderPaginationControls('marginFlowPagination', rows.length, flowPage, 'goFlowPage');
}

function renderDailyCashFlow() {
  const tbody = document.getElementById('dailyCashFlowBody');
  if (!tbody) return;

  const dayMap = {};
  const ensureDay = (d) => {
    if (!dayMap[d]) {
      dayMap[d] = { date: d, inflowsBs: 0, purchasesBs: 0, outflowsOtherBs: 0 };
    }
  };

  (appState.sales || []).forEach(s => {
    ensureDay(s.date);
    dayMap[s.date].inflowsBs += Number(s.total || 0);
  });

  (appState.purchaseHistory || []).forEach(p => {
    ensureDay(p.date);
    dayMap[p.date].purchasesBs += Number(p.totalCostBs || 0);
  });

  (appState.capitalMovements || []).forEach(m => {
    ensureDay(m.date);
    if (m.type === 'aporte_capital') {
      dayMap[m.date].inflowsBs += Number(m.amount || 0);
    } else if (m.type === 'gasto_operativo' || m.type === 'retiro_ganancia') {
      dayMap[m.date].outflowsOtherBs += Number(m.amount || 0);
    }
  });

  const days = Object.values(dayMap).sort((a, b) => b.date.localeCompare(a.date));
  if (days.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-secondary); padding:1.2rem;">Aún no hay movimientos diarios de flujo de caja.</td></tr>`;
    return;
  }

  tbody.innerHTML = days.map(d => {
    const netDay = d.inflowsBs - d.purchasesBs - d.outflowsOtherBs;
    const rateDay = getRateForDate(d.date);
    const netUsd = rateDay > 0 ? netDay / rateDay : 0;
    const netColor = netDay >= 0 ? '#00d48a' : '#ff4d6d';
    return `<tr>
      <td class="mono" style="font-weight:700; color:#8ab4ff;">${escapeHtml(d.date)}</td>
      <td class="mono" style="color:#00d48a;">+${fmtBs(d.inflowsBs)}</td>
      <td class="mono" style="color:#ffb300;">-${fmtBs(d.purchasesBs)}</td>
      <td class="mono" style="color:#ff4d6d;">-${fmtBs(d.outflowsOtherBs)}</td>
      <td class="mono" style="font-weight:700; color:${netColor};">${netDay >= 0 ? '+' : ''}${fmtBs(netDay)}</td>
      <td class="mono" style="color:${netColor};">${netUsd >= 0 ? '+' : ''}${fmtUsdDirect(netUsd)}</td>
    </tr>`;
  }).join('');
}

function renderPurchaseDateComparison() {
  const container = document.getElementById('purchaseDateComparisonResult');
  if (!container) return;

  const purchases = appState.purchaseHistory || [];
  const availableDates = Array.from(new Set(purchases.map(p => p.date))).sort();

  const inputA = document.getElementById('compareDateA');
  const inputB = document.getElementById('compareDateB');

  if (!inputA.value && availableDates.length > 0) inputA.value = availableDates[0];
  if (!inputB.value && availableDates.length > 0) inputB.value = availableDates[availableDates.length - 1];

  const dateA = inputA.value;
  const dateB = inputB.value;

  if (!dateA || !dateB) {
    container.innerHTML = `<div style="padding:1rem; background:var(--bg-input); border-radius:8px; color:var(--text-secondary); font-size:0.82rem;">Selecciona dos fechas para comparar compras en Bs.</div>`;
    return;
  }

  const summarizeDate = (d) => {
    const list = purchases.filter(p => p.date === d);
    const totalBs = list.reduce((acc, item) => acc + Number(item.totalCostBs || 0), 0);
    const units = list.reduce((acc, item) => acc + Number(item.totalUnits || 0), 0);
    const rate = list.length > 0 && list[0].rateAtPurchase ? Number(list[0].rateAtPurchase) : getRateForDate(d);
    const totalUsd = rate > 0 ? totalBs / rate : 0;
    return { date: d, count: list.length, units, totalBs, totalUsd, rate };
  };

  const a = summarizeDate(dateA);
  const b = summarizeDate(dateB);
  const diffBs = b.totalBs - a.totalBs;
  const diffPct = a.totalBs > 0 ? ((diffBs / a.totalBs) * 100) : (b.totalBs > 0 ? 100 : 0);
  const diffUsd = b.totalUsd - a.totalUsd;

  container.innerHTML = `
    <div class="grid-3" style="margin-bottom:0;">
      <div style="padding:0.85rem; background:var(--bg-input); border-radius:8px; border-left:3px solid #4d90ff;">
        <div style="font-size:0.75rem; color:var(--text-secondary);">Fecha A (${escapeHtml(a.date)})</div>
        <div class="mono" style="font-size:1.1rem; font-weight:700; margin-top:0.2rem;">${fmtBs(a.totalBs)}</div>
        <div class="mono" style="font-size:0.76rem; color:#00d48a;">${fmtUsdDirect(a.totalUsd)} · Tasa: ${fmtBs(a.rate)}</div>
        <div style="font-size:0.74rem; color:var(--text-muted); margin-top:0.2rem;">${a.count} compra(s) · ${a.units} uds</div>
      </div>
      <div style="padding:0.85rem; background:var(--bg-input); border-radius:8px; border-left:3px solid #9b5cf6;">
        <div style="font-size:0.75rem; color:var(--text-secondary);">Fecha B (${escapeHtml(b.date)})</div>
        <div class="mono" style="font-size:1.1rem; font-weight:700; margin-top:0.2rem;">${fmtBs(b.totalBs)}</div>
        <div class="mono" style="font-size:0.76rem; color:#00d48a;">${fmtUsdDirect(b.totalUsd)} · Tasa: ${fmtBs(b.rate)}</div>
        <div style="font-size:0.74rem; color:var(--text-muted); margin-top:0.2rem;">${b.count} compra(s) · ${b.units} uds</div>
      </div>
      <div style="padding:0.85rem; background:var(--bg-input); border-radius:8px; border-left:3px solid ${diffBs >= 0 ? '#ffb300' : '#00d48a'};">
        <div style="font-size:0.75rem; color:var(--text-secondary);">Diferencia (Fecha B vs Fecha A)</div>
        <div class="mono" style="font-size:1.1rem; font-weight:700; color:${diffBs >= 0 ? '#ffb300' : '#00d48a'}; margin-top:0.2rem;">${diffBs >= 0 ? '+' : ''}${fmtBs(diffBs)}</div>
        <div class="mono" style="font-size:0.76rem; color:var(--text-secondary);">Variación: ${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(1)}% · ${diffUsd >= 0 ? '+' : ''}${fmtUsdDirect(diffUsd)}</div>
      </div>
    </div>
  `;
}

function renderRateHistoryView() {
  const history = (appState.exchangeRateHistory || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const purchases = appState.purchaseHistory || [];
  const sales = appState.sales || [];

  if (!document.getElementById('rateHistoryDateInput').value) {
    document.getElementById('rateHistoryDateInput').value = getTodayISO(0);
  }

  const firstRate = history.length > 0 ? Number(history[0].rate) : getRate();
  const latestRate = history.length > 0 ? Number(history[history.length - 1].rate) : getRate();
  const maxRate = history.length > 0 ? Math.max(...history.map(h => Number(h.rate))) : latestRate;
  const minRate = history.length > 0 ? Math.min(...history.map(h => Number(h.rate))) : firstRate;
  const totalChangePct = firstRate > 0 ? (((latestRate - firstRate) / firstRate) * 100).toFixed(2) : '0.00';

  const evolutionStepsHtml = history.slice(-5).map((h, i, arr) => {
    const prev = i > 0 ? Number(arr[i - 1].rate) : Number(h.rate);
    const delta = Number(h.rate) - prev;
    const deltaBadge = i === 0
      ? '<span class="badge badge-blue">Inicio</span>'
      : `<span class="badge ${delta >= 0 ? 'badge-rose' : 'badge-emerald'} mono">${delta >= 0 ? '+' : ''}${delta.toFixed(2)} Bs.</span>`;
    return `<div style="display:flex; justify-content:space-between; align-items:center; font-size:0.78rem; padding:0.35rem 0; border-bottom:1px dashed rgba(42,58,90,0.6);">
      <span class="mono" style="color:var(--text-secondary);">${escapeHtml(h.date)}</span>
      <span class="mono" style="font-weight:700;">${fmtBs(h.rate)}/$</span>
      ${deltaBadge}
    </div>`;
  }).join('');

  document.getElementById('rateEvolutionSummary').innerHTML = `
    <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.6rem;">
      <div style="padding:0.7rem; background:var(--bg-input); border-radius:8px; border-left:3px solid #4d90ff;">
        <div style="font-size:0.74rem; color:var(--text-secondary);">Inicial (${history[0]?.date || '—'})</div>
        <div class="mono" style="font-size:1.05rem; font-weight:700;">${fmtBs(firstRate)} / $</div>
      </div>
      <div style="padding:0.7rem; background:var(--bg-input); border-radius:8px; border-left:3px solid #00d48a;">
        <div style="font-size:0.74rem; color:var(--text-secondary);">Última (${history[history.length - 1]?.date || '—'})</div>
        <div class="mono" style="font-size:1.05rem; font-weight:700; color:#00d48a;">${fmtBs(latestRate)} / $</div>
      </div>
    </div>
    <div style="padding:0.7rem; background:var(--bg-input); border-radius:8px; border-left:3px solid #ffb300; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.4rem;">
      <span style="font-size:0.78rem; color:var(--text-secondary);">Variación Acumulada: <strong class="mono" style="color:#ffb300;">${Number(totalChangePct) >= 0 ? '+' : ''}${totalChangePct}%</strong></span>
      <span class="mono" style="font-size:0.75rem; color:var(--text-muted);">Mín: ${fmtBs(minRate)} · Máx: ${fmtBs(maxRate)}</span>
    </div>
    <div style="padding:0.65rem 0.8rem; background:var(--bg-input); border-radius:8px;">
      <div style="font-size:0.75rem; font-weight:700; color:#8ab4ff; margin-bottom:0.35rem;">Trayectoria Reciente Registrada</div>
      ${evolutionStepsHtml}
    </div>
  `;

  const tbody = document.getElementById('rateHistoryTableBody');
  const descHistory = history.slice().reverse();
  tbody.innerHTML = descHistory.map((item, idx) => {
    const prevItem = descHistory[idx + 1];
    let diffHtml = '<span class="badge badge-blue">Base</span>';
    if (prevItem) {
      const diff = Number(item.rate) - Number(prevItem.rate);
      const pct = Number(prevItem.rate) > 0 ? ((diff / Number(prevItem.rate)) * 100).toFixed(2) : '0.00';
      const cls = diff > 0 ? 'badge-rose' : (diff < 0 ? 'badge-emerald' : 'badge-blue');
      diffHtml = `<span class="badge ${cls} mono">${diff >= 0 ? '+' : ''}${diff.toFixed(2)} Bs. (${diff >= 0 ? '+' : ''}${pct}%)</span>`;
    }
    const dayPurchasesBs = purchases.filter(p => p.date === item.date).reduce((a, b) => a + Number(b.totalCostBs || 0), 0);
    const daySalesBs = sales.filter(s => s.date === item.date).reduce((a, b) => a + Number(b.total || 0), 0);

    return `<tr>
      <td class="mono" style="font-weight:700;">${escapeHtml(item.date)}</td>
      <td class="mono" style="color:#00d48a; font-weight:700;">${fmtBs(item.rate)}</td>
      <td>${diffHtml}</td>
      <td class="mono">${fmtBs(dayPurchasesBs)}</td>
      <td class="mono">${fmtBs(daySalesBs)}</td>
      <td style="font-size:0.79rem; color:var(--text-secondary);">${escapeHtml(item.note || '—')}</td>
      <td>${AuthClient.can('settings.manage') ? `<button class="btn btn-danger btn-sm" onclick="deleteDateRate('${item.date}')">🗑️</button>` : '<span class="kf-auth-small">Solo lectura</span>'}</td>
    </tr>`;
  }).join('');
}

/* ==========================================================================
   CAPITAL
   ========================================================================== */
function handleMoveTypeChange() {
  const type = document.getElementById('moveType').value;
  const panel = document.getElementById('purchaseInventoryPanel');
  if (type === 'ajuste_compra') {
    panel.classList.remove('hidden');
  } else {
    panel.classList.add('hidden');
    document.getElementById('purchaseAddToInventory').checked = false;
    document.getElementById('purchaseInventoryFields').style.display = 'none';
  }
}

function togglePurchaseFields() {
  const checked = document.getElementById('purchaseAddToInventory').checked;
  document.getElementById('purchaseInventoryFields').style.display = checked ? 'block' : 'none';
  if (checked) setPurchaseType('unit');
}

function setPurchaseType(type) {
  currentPurchaseType = ['unit', 'bulk', 'box'].includes(type) ? type : 'unit';
  document.getElementById('btnPurchaseUnit').classList.toggle('active', currentPurchaseType === 'unit');
  document.getElementById('btnPurchaseBulk').classList.toggle('active', currentPurchaseType === 'bulk');
  document.getElementById('btnPurchaseBox').classList.toggle('active', currentPurchaseType === 'box');

  const isPack = (currentPurchaseType === 'bulk' || currentPurchaseType === 'box');
  document.getElementById('purchaseBulkPanel').classList.toggle('hidden', !isPack);

  if (currentPurchaseType === 'box') {
    document.getElementById('lblPurchBulkCount').textContent = 'Cantidad de cajas';
    document.getElementById('lblPurchBulkQty').textContent = 'Unidades por caja';
    document.getElementById('lblPurchBulkCost').textContent = 'Costo por caja (Bs.)';
    document.getElementById('purchaseStockUnitHint').textContent = '(calculado: cajas × uds)';
  } else if (currentPurchaseType === 'bulk') {
    document.getElementById('lblPurchBulkCount').textContent = 'Cantidad de bultos';
    document.getElementById('lblPurchBulkQty').textContent = 'Unidades por bulto';
    document.getElementById('lblPurchBulkCost').textContent = 'Costo por bulto (Bs.)';
    document.getElementById('purchaseStockUnitHint').textContent = '(calculado: bultos × uds)';
  } else {
    document.getElementById('purchaseStockUnitHint').textContent = '(unidades)';
  }

  if (isPack) updatePurchaseBulkCalculations();
  else updatePurchaseUnitCost();
}

function updatePurchaseBulkCalculations() {
  if (currentPurchaseType === 'unit') return;
  const moveDate = document.getElementById('moveDate').value || getTodayISO(0);
  const rateForDay = getRateForDate(moveDate);

  const bulkCount = parseInt(document.getElementById('purchaseBulkCount').value, 10) || 0;
  const bulkQty = parseInt(document.getElementById('purchaseBulkQty').value, 10) || 0;
  const bulkCost = parseFloat(document.getElementById('purchaseBulkCost').value) || 0;

  const totalUnits = bulkCount * bulkQty;
  const totalCost = bulkCount * bulkCost;
  const unitCost = bulkQty > 0 ? bulkCost / bulkQty : 0;

  document.getElementById('purchaseBulkUnitCostDisplay').textContent = fmtBs(unitCost);
  document.getElementById('purchaseBulkUnitCostUsdDisplay').textContent = fmtUsd(unitCost, rateForDay);
  document.getElementById('purchaseBulkTotalStockDisplay').textContent = `${totalUnits} uds`;
  document.getElementById('purchaseBulkTotalCostDisplay').textContent = fmtBs(totalCost);
  document.getElementById('purchaseBulkTotalCostUsdDisplay').textContent = fmtUsd(totalCost, rateForDay);

  document.getElementById('purchaseStockQty').value = totalUnits;
  document.getElementById('moveAmount').value = totalCost.toFixed(2);
  updateMoveUsdHint();
  updatePurchaseUnitCost();
}

function updatePurchaseUnitCost() {
  const moveDate = document.getElementById('moveDate').value || getTodayISO(0);
  const rateForDay = getRateForDate(moveDate);
  const bulkQty = parseInt(document.getElementById('purchaseBulkQty').value, 10) || 0;
  const bulkCost = parseFloat(document.getElementById('purchaseBulkCost').value) || 0;
  const totalAmount = parseFloat(document.getElementById('moveAmount').value) || 0;
  const stockQty = parseInt(document.getElementById('purchaseStockQty').value, 10) || 1;

  let unitCost = 0;
  if ((currentPurchaseType === 'bulk' || currentPurchaseType === 'box') && bulkQty > 0 && bulkCost > 0) {
    unitCost = bulkCost / bulkQty;
  } else if (totalAmount > 0 && stockQty > 0) {
    unitCost = totalAmount / stockQty;
  }

  document.getElementById('purchaseUnitCostDisplay').textContent = fmtBs(unitCost);
  document.getElementById('purchaseUnitCostUsdDisplay').textContent = fmtUsd(unitCost, rateForDay);
}

function updateMoveUsdHint() {
  const moveDate = document.getElementById('moveDate').value || getTodayISO(0);
  const rateForDay = getRateForDate(moveDate);
  const amount = parseFloat(document.getElementById('moveAmount').value) || 0;
  document.getElementById('moveDateRateHint').textContent = `(Tasa: ${fmtBs(rateForDay)}/$)`;
  document.getElementById('moveAmountUsdHint').textContent = `(${fmtUsd(amount, rateForDay)})`;
  updatePurchaseUnitCost();
}

function registerCapitalMovement(e) {
  e.preventDefault();
  const type = document.getElementById('moveType').value;
  const amount = parseFloat(document.getElementById('moveAmount').value) || 0;
  const date = document.getElementById('moveDate').value || getTodayISO(0);
  const category = document.getElementById('moveCategory').value.trim();
  const note = document.getElementById('moveNote').value.trim();
  const rateAtMove = getRateForDate(date);

  if (amount <= 0) { showToast('El monto debe ser mayor a 0', 'error'); return; }

  const newMoveId = 'mov_' + Date.now();
  appState.capitalMovements.unshift({
    id: newMoveId,
    date,
    type,
    category,
    amount,
    rateAtMove,
    amountUsd: amount / rateAtMove,
    note
  });

  const addToInventory = type === 'ajuste_compra' && document.getElementById('purchaseAddToInventory').checked;
  if (addToInventory) {
    const sku = document.getElementById('purchaseSku').value.trim() || `SKU-${Date.now().toString().slice(-5)}`;
    const name = document.getElementById('purchaseName').value.trim();
    const cat = document.getElementById('purchaseCategory').value.trim() || 'General';
    const stockQty = parseInt(document.getElementById('purchaseStockQty').value, 10) || 0;
    const minStock = parseInt(document.getElementById('purchaseMinStock').value, 10) || 5;
    const salePrice = parseFloat(document.getElementById('purchaseSalePrice').value) || 0;
    const isPack = (currentPurchaseType === 'bulk' || currentPurchaseType === 'box');

    let unitCost = 0;
    let bulkInfo = null;

    if (isPack) {
      const bulkCount = parseInt(document.getElementById('purchaseBulkCount').value, 10) || 0;
      const bulkQty = parseInt(document.getElementById('purchaseBulkQty').value, 10) || 0;
      const bulkCost = parseFloat(document.getElementById('purchaseBulkCost').value) || 0;
      if (bulkCount > 0 && bulkQty > 0 && bulkCost > 0) {
        unitCost = bulkCost / bulkQty;
        bulkInfo = { packType: currentPurchaseType, bulkCount, bulkQty, bulkCost, unitCost };
      }
    } else {
      unitCost = stockQty > 0 ? amount / stockQty : 0;
    }

    if (name && stockQty > 0 && unitCost > 0) {
      const newProdId = 'prod_' + Date.now();
      appState.products.push({
        id: newProdId,
        createdDate: date,
        sku,
        name,
        category: cat,
        cost: unitCost,
        price: salePrice,
        stock: stockQty,
        minStock,
        packageType: currentPurchaseType,
        isBulk: isPack,
        bulkInfo
      });

      recordPurchaseEntry({
        date,
        movementId: newMoveId,
        productId: newProdId,
        sku,
        productName: name,
        category: cat,
        packageType: currentPurchaseType,
        bulkCount: bulkInfo ? bulkInfo.bulkCount : 0,
        unitsPerPack: bulkInfo ? bulkInfo.bulkQty : 1,
        packCostBs: bulkInfo ? bulkInfo.bulkCost : unitCost,
        totalUnits: stockQty,
        unitCostBs: unitCost,
        totalCostBs: amount,
        note: note || `Compra registrada desde Capital (${date})`
      });

      showToast(`Compra del ${date} registrada en Capital, Inventario e Historial`);
    } else {
      showToast('Movimiento registrado. Completa nombre, cantidad y costo para sumar al inventario.', 'warn');
    }
  } else if (type === 'ajuste_compra') {
    recordPurchaseEntry({
      date,
      movementId: newMoveId,
      productId: null,
      sku: 'COMP-DIR',
      productName: category,
      category: 'Compra General',
      packageType: 'unit',
      bulkCount: 0,
      unitsPerPack: 1,
      packCostBs: amount,
      totalUnits: 1,
      unitCostBs: amount,
      totalCostBs: amount,
      note: note || 'Compra directa de mercancía'
    });
    showToast('Compra registrada en Capital e Historial de Compras');
  } else {
    showToast('Movimiento financiero registrado correctamente');
  }

  saveState();
  document.getElementById('moveAmount').value = '';
  document.getElementById('moveCategory').value = '';
  document.getElementById('moveNote').value = '';
  document.getElementById('purchaseAddToInventory').checked = false;
  document.getElementById('purchaseInventoryFields').style.display = 'none';
  document.getElementById('purchaseName').value = '';
  document.getElementById('purchaseSku').value = '';
  document.getElementById('purchaseCategory').value = '';
  document.getElementById('purchaseSalePrice').value = '';
  document.getElementById('purchaseBulkCost').value = '';
  updateMoveUsdHint();
  refreshAllViews();
}

function deleteCapitalMovement(id) {
  const mv = appState.capitalMovements.find(m => m.id === id);
  if (!mv) return;
  const linkedPurchases = (appState.purchaseHistory || []).filter(p => p.movementId === id);
  const revInfo = linkedPurchases.length > 0
    ? ` Se revertirán ${linkedPurchases.length} entrada(s) en el historial de compras y se ajustará el stock retroactivamente.`
    : '';

  openConfirmModal('Eliminar movimiento', `¿Deseas eliminar este movimiento ("${mv.category}") del libro de capital?${revInfo}`, () => {
    const rev = revertPurchaseHistoryAndAdjustStock({ movementId: id });
    appState.capitalMovements = appState.capitalMovements.filter(m => m.id !== id);
    saveState();
    refreshAllViews();
    if (rev.reversedEntries > 0) {
      showToast(`Movimiento eliminado: revertidas ${rev.reversedEntries} entrada(s) (${rev.reversedUnitsTotal} uds) y ajustado stock`, 'warn');
    } else {
      showToast('Movimiento eliminado', 'warn');
    }
  });
}

function renderCapitalSection() {
  const m = computeFinancialMetrics();
  document.getElementById('capLiquidAvailable').textContent = fmtBs(m.liquidCapitalAvailable);
  document.getElementById('capLiquidAvailableUsd').innerHTML = `<strong>${fmtUsd(m.liquidCapitalAvailable)}</strong> · Listo para reponer mercancía`;
  document.getElementById('capInStock').textContent = fmtBs(m.inventoryCostValue);
  document.getElementById('capInStockUsd').innerHTML = `<strong>${fmtUsd(m.inventoryCostValue)}</strong> · Valorizado al costo actual`;
  document.getElementById('capTotalPatrimony').textContent = fmtBs(m.totalCapitalPatrimony);
  document.getElementById('capTotalPatrimonyUsd').innerHTML = `<strong>${fmtUsd(m.totalCapitalPatrimony)}</strong> · Salud operativa total`;
  document.getElementById('capNetWithdrawable').textContent = fmtBs(m.netWithdrawableProfit);
  document.getElementById('capNetWithdrawableUsd').innerHTML = `<strong>${fmtUsd(m.netWithdrawableProfit)}</strong> · Ganancia limpia retirable`;

  document.getElementById('capitalEquationBreakdown').innerHTML = `
    <div style="padding:0.65rem 0.8rem; background:var(--bg-input); border-radius:8px; border-left:3px solid #4d90ff;">
      <div style="font-weight:700; color:#8ab4ff; margin-bottom:0.25rem;">1. Capital de Reposición (Intocable)</div>
      <div style="color:var(--text-secondary); font-size:0.8rem;">
        Aportes (<span class="mono">${fmtBs(m.capitalInjections)}</span>) + Costo Recuperado (<span class="mono">${fmtBs(m.recoveredCostFromSales)}</span>) − Compras (<span class="mono">${fmtBs(m.inventoryPurchases)}</span>) = <strong class="mono" style="color:#e2e8f0;">${fmtBs(m.liquidCapitalAvailable)}</strong>
      </div>
    </div>
    <div style="padding:0.65rem 0.8rem; background:var(--bg-input); border-radius:8px; border-left:3px solid #00d48a;">
      <div style="font-weight:700; color:#3fffae; margin-bottom:0.25rem;">2. Ganancia Neta Real</div>
      <div style="color:var(--text-secondary); font-size:0.8rem;">
        Ganancia Bruta (<span class="mono">${fmtBs(m.grossProfitFromSales)}</span>) − Gastos (<span class="mono">${fmtBs(m.operatingExpenses)}</span>) = <strong class="mono" style="color:#00d48a;">${fmtBs(m.netProfitReal)}</strong>
      </div>
    </div>
    <div style="padding:0.65rem 0.8rem; background:var(--bg-input); border-radius:8px; border-left:3px solid #ffb300;">
      <div style="font-weight:700; color:#ffc933; margin-bottom:0.25rem;">3. Ganancia Disponible para Retirar</div>
      <div style="color:var(--text-secondary); font-size:0.8rem;">
        Utilidad Neta (<span class="mono">${fmtBs(m.netProfitReal)}</span>) − Retiros (<span class="mono">${fmtBs(m.ownerWithdrawals)}</span>) = <strong class="mono" style="color:#ffb300;">${fmtBs(m.netWithdrawableProfit)}</strong>
      </div>
    </div>`;

  const typeBadges = {
    aporte_capital: '<span class="badge badge-blue">💰 Aporte Capital</span>',
    gasto_operativo: '<span class="badge badge-rose">🧾 Gasto Operativo</span>',
    retiro_ganancia: '<span class="badge badge-amber">🏦 Retiro Ganancia</span>',
    ajuste_compra: '<span class="badge badge-purple">📦 Compra Mercancía</span>'
  };

  const tbody = document.getElementById('capitalTableBody');
  const moves = appState.capitalMovements || [];
  document.getElementById('capMovesCountBadge').textContent = moves.length.toLocaleString('es-VE');

  if (moves.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-secondary); padding:1.5rem;">No hay movimientos registrados.</td></tr>`;
    renderPaginationControls('capitalPagination', 0, 1, 'goCapPage');
    return;
  }

  const totalPages = Math.ceil(moves.length / PAGE_SIZE);
  if (capPage > totalPages) capPage = totalPages;
  const slice = moves.slice((capPage - 1) * PAGE_SIZE, capPage * PAGE_SIZE);

  tbody.innerHTML = slice.map(mv => {
    const r = mv.rateAtMove || getRateForDate(mv.date);
    return `<tr>
      <td><span class="mono" style="color:var(--text-primary); font-weight:600;">${escapeHtml(mv.date)}</span><span class="usd-sub">Tasa: ${fmtBs(r)}</span></td>
      <td>${typeBadges[mv.type] || escapeHtml(mv.type)}</td>
      <td><strong>${escapeHtml(mv.category)}</strong></td>
      <td style="color:var(--text-secondary); font-size:0.8rem;">${escapeHtml(mv.note || '—')}</td>
      <td>${fmtDualCell(mv.amount, '', r)}</td>
      <td>${AuthClient.can('capital.manage') ? `<button class="btn btn-danger btn-sm" onclick="deleteCapitalMovement('${mv.id}')">🗑️</button>` : '<span class="kf-auth-small">Solo lectura</span>'}</td>
    </tr>`;
  }).join('');

  renderPaginationControls('capitalPagination', moves.length, capPage, 'goCapPage');
}

/* ==========================================================================
   EXPORTACIÓN (.JSON Y EXCEL)
   ========================================================================== */
function renderStorageStats() {
  const box = document.getElementById('storageStatsBox');
  if (!box || !appState) return;
  const pCount = appState.products?.length || 0;
  const purCount = appState.purchaseHistory?.length || 0;
  const sCount = appState.sales?.length || 0;
  const mCount = appState.capitalMovements?.length || 0;
  const rCount = appState.exchangeRateHistory?.length || 0;
  const approxBytes = new Blob([JSON.stringify(appState)]).size;
  const kb = (approxBytes / 1024).toFixed(1);

  box.innerHTML = `
    <strong>Capacidad y Volumen Actual:</strong><br>
    • Artículos (Productos/Bultos/Cajas): <strong>${pCount.toLocaleString('es-VE')}</strong> · Compras en Bs.: <strong>${purCount.toLocaleString('es-VE')}</strong><br>
    • Ventas: <strong>${sCount.toLocaleString('es-VE')}</strong> · Movimientos Capital: <strong>${mCount.toLocaleString('es-VE')}</strong> · Tasas Diarias: <strong>${rCount.toLocaleString('es-VE')}</strong><br>
    • Tamaño estimado del dataset: <strong>${kb} KB</strong> (Motor IndexedDB soporta cientos de MB)
  `;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportToJSON(isAutomatic = false) {
  const totalRecords = (appState.products?.length || 0) + (appState.purchaseHistory?.length || 0) + (appState.sales?.length || 0);
  const payload = {
    exportedAt: new Date().toISOString(),
    schemaVersion: 1,
    backupType: isAutomatic ? 'automatic_5min' : 'manual',
    exchangeRateCurrent: getRate(),
    stats: {
      productsCount: appState.products?.length || 0,
      purchasesCount: appState.purchaseHistory?.length || 0,
      salesCount: appState.sales?.length || 0,
      ratesCount: appState.exchangeRateHistory?.length || 0
    },
    app: 'Kaudal Firme Unified Offline',
    data: appState
  };
  const jsonStr = totalRecords > 5000 ? JSON.stringify(payload) : JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const slug = (appState.profile.businessName || 'negocio').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const now = new Date();
  const hhmm = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  triggerDownload(blob, `respaldo_${slug}_${getTodayISO(0)}_${hhmm}.json`);
  if (isAutomatic) showToast('⏱️ Auto-respaldo .JSON (5 min) descargado');
  else showToast(`Respaldo .JSON descargado (${totalRecords.toLocaleString('es-VE')} registros)`);
}

function importFromJSON(event) {
  const required = ['settings.manage','inventory.manage','sales.manage','capital.manage'];
  if (!required.every(p => AuthClient.can(p))) {
    showToast('Importar un respaldo completo requiere permisos de escritura para todas las colecciones.', 'error');
    event.target.value = '';
    return;
  }
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async function (e) {
    try {
      const parsed = JSON.parse(e.target.result);
      const importedData = parsed.data ? parsed.data : parsed;
      if (!importedData.products || !importedData.sales) throw new Error('Estructura inválida');
      appState = normalizeState(importedData);
      await idbSaveState(appState);
      saveState();
      refreshAllViews();
      showToast(`Datos restaurados: ${appState.products.length} artículos y ${appState.purchaseHistory.length} compras`);
    } catch (err) {
      showToast('El archivo JSON no tiene un formato válido', 'error');
    }
    event.target.value = '';
  };
  reader.readAsText(file);
}

function exportToExcel() {
  const m = computeFinancialMetrics();
  const rate = getRate();
  const today = getTodayISO(0);

  const cellStr = (val, style = 'sDefault') => `<Cell ss:StyleID="${style}"><Data ss:Type="String">${xmlEscape(String(val ?? ''))}</Data></Cell>`;
  const cellBs = (val, style = 'sBs') => `<Cell ss:StyleID="${style}"><Data ss:Type="Number">${Number(val || 0)}</Data></Cell>`;
  const cellUsdDirect = (val, style = 'sUsd') => `<Cell ss:StyleID="${style}"><Data ss:Type="Number">${Number(val || 0)}</Data></Cell>`;
  const cellUsd = (bsVal, style = 'sUsd') => `<Cell ss:StyleID="${style}"><Data ss:Type="Number">${Number(toUsd(bsVal) || 0)}</Data></Cell>`;
  const cellInt = (val, style = 'sInt') => `<Cell ss:StyleID="${style}"><Data ss:Type="Number">${Number(val || 0)}</Data></Cell>`;

  const sheet1Rows = [
    `<Row>${cellStr('REPORTE INTEGRAL DE INVENTARIO, HISTORIAL CAMBIARIO Y FLUJO', 'sTitle')}</Row>`,
    `<Row>${cellStr('Negocio:', 'sBold')}${cellStr(appState.profile.businessName)}${cellStr('Fecha:', 'sBold')}${cellStr(today)}</Row>`,
    `<Row>${cellStr('Responsable:', 'sBold')}${cellStr(appState.profile.ownerName)}${cellStr('Tasa Vigente:', 'sBold')}${cellStr(`1 $ = ${rate.toFixed(2)} Bs.`)}</Row>`,
    `<Row></Row>`,
    `<Row>${cellStr('INDICADOR', 'sHeader')}${cellStr('MONTO (Bs.)', 'sHeader')}${cellStr('EQUIVALENTE ($)', 'sHeader')}${cellStr('INTERPRETACIÓN', 'sHeader')}</Row>`,
    `<Row>${cellStr('Capital Líquido Disponible', 'sBold')}${cellBs(m.liquidCapitalAvailable)}${cellUsd(m.liquidCapitalAvailable)}${cellStr('Fondo para reponer mercancía')}</Row>`,
    `<Row>${cellStr('Valor del Inventario (Costo)', 'sBold')}${cellBs(m.inventoryCostValue)}${cellUsd(m.inventoryCostValue)}${cellStr('Mercancía física al costo')}</Row>`,
    `<Row>${cellStr('Patrimonio Total Capital', 'sBold')}${cellBs(m.totalCapitalPatrimony)}${cellUsd(m.totalCapitalPatrimony)}${cellStr('Capital operativo total')}</Row>`,
    `<Row>${cellStr('Ingresos Totales por Ventas', 'sBold')}${cellBs(m.totalSalesRevenue)}${cellUsdDirect(m.totalSalesRevenueUsdHist)}${cellStr('Total facturado (USD históricos)')}</Row>`,
    `<Row>${cellStr('Costo de Mercancía Vendida', 'sBold')}${cellBs(m.recoveredCostFromSales)}${cellUsd(m.recoveredCostFromSales)}${cellStr('Porción que retorna al capital')}</Row>`,
    `<Row>${cellStr('Ganancia Bruta en Ventas', 'sBold')}${cellBs(m.grossProfitFromSales)}${cellUsd(m.grossProfitFromSales)}${cellStr('Margen antes de gastos')}</Row>`,
    `<Row>${cellStr('Gastos Operativos', 'sBold')}${cellBs(m.operatingExpenses)}${cellUsd(m.operatingExpenses)}${cellStr('Empaques, envíos, etc.')}</Row>`,
    `<Row>${cellStr('UTILIDAD NETA REAL', 'sTotalLabel')}${cellBs(m.netProfitReal, 'sTotalBs')}${cellUsd(m.netProfitReal, 'sTotalUsd')}${cellStr('Ganancia limpia del negocio')}</Row>`,
    `<Row>${cellStr('Retiros de Ganancia', 'sBold')}${cellBs(m.ownerWithdrawals)}${cellUsd(m.ownerWithdrawals)}${cellStr('Utilidades retiradas')}</Row>`,
    `<Row>${cellStr('UTILIDAD NETA DISPONIBLE', 'sTotalLabel')}${cellBs(m.netWithdrawableProfit, 'sTotalBs')}${cellUsd(m.netWithdrawableProfit, 'sTotalUsd')}${cellStr('Saldo disponible para retirar')}</Row>`
  ].join('');

  const sheet2Header = `<Row>
    ${cellStr('SKU', 'sHeader')}${cellStr('Producto', 'sHeader')}${cellStr('Categoría', 'sHeader')}
    ${cellStr('Presentación', 'sHeader')}${cellStr('Costo Unit. (Bs.)', 'sHeader')}${cellStr('Precio Venta (Bs.)', 'sHeader')}
    ${cellStr('Margen %', 'sHeader')}${cellStr('Stock (Uds)', 'sHeader')}${cellStr('Valor Costo (Bs.)', 'sHeader')}
  </Row>`;

  const sheet2Data = (appState.products || []).map(p => {
    const pType = p.packageType || (p.isBulk ? 'bulk' : 'unit');
    const typeText = pType === 'box' ? 'Caja' : (pType === 'bulk' ? 'Bulto' : 'Individual');
    const marginPct = p.price > 0 ? (((p.price - p.cost) / p.price) * 100).toFixed(1) + '%' : '0%';
    const totalCost = Number(p.cost) * Number(p.stock);
    return `<Row>
      ${cellStr(p.sku)}${cellStr(p.name)}${cellStr(p.category)}
      ${cellStr(typeText)}${cellBs(p.cost)}${cellBs(p.price)}
      ${cellStr(marginPct)}${cellInt(p.stock)}${cellBs(totalCost)}
    </Row>`;
  }).join('');

  const sheet3Header = `<Row>
    ${cellStr('Fecha', 'sHeader')}${cellStr('Tasa Día (Bs./$)', 'sHeader')}${cellStr('Artículo', 'sHeader')}${cellStr('Cantidad', 'sHeader')}
    ${cellStr('Total Venta (Bs.)', 'sHeader')}${cellStr('Total Venta ($ Día)', 'sHeader')}
    ${cellStr('Capital Costo (Bs.)', 'sHeader')}${cellStr('Ganancia (Bs.)', 'sHeader')}${cellStr('Método', 'sHeader')}
  </Row>`;

  const sheet3Data = (appState.sales || []).map(s => {
    const r = s.rateAtSale || getRateForDate(s.date);
    const usd = s.totalUsd !== undefined ? s.totalUsd : s.total / r;
    return `<Row>
      ${cellStr(s.date)}${cellBs(r)}${cellStr(s.productName)}${cellInt(s.qty)}
      ${cellBs(s.total)}${cellUsdDirect(usd)}${cellBs(s.totalCost)}${cellBs(s.profit)}${cellStr(s.method)}
    </Row>`;
  }).join('');

  const sheet4Header = `<Row>
    ${cellStr('Fecha Compra', 'sHeader')}${cellStr('Artículo', 'sHeader')}${cellStr('Presentación', 'sHeader')}
    ${cellStr('Unidades Totales', 'sHeader')}${cellStr('Costo Unit. (Bs.)', 'sHeader')}${cellStr('Total Compra (Bs.)', 'sHeader')}
    ${cellStr('Tasa Día (Bs./$)', 'sHeader')}${cellStr('Equiv. $ Real', 'sHeader')}${cellStr('Nota', 'sHeader')}
  </Row>`;

  const sheet4Data = (appState.purchaseHistory || []).map(pur => {
    const pType = pur.packageType || 'unit';
    const typeText = pType === 'box' ? 'Caja' : (pType === 'bulk' ? 'Bulto' : 'Individual');
    const r = pur.rateAtPurchase || getRateForDate(pur.date);
    const usd = pur.totalCostUsd !== undefined ? pur.totalCostUsd : pur.totalCostBs / r;
    return `<Row>
      ${cellStr(pur.date)}${cellStr(pur.productName)}${cellStr(typeText)}
      ${cellInt(pur.totalUnits)}${cellBs(pur.unitCostBs)}${cellBs(pur.totalCostBs)}
      ${cellBs(r)}${cellUsdDirect(usd)}${cellStr(pur.note || '')}
    </Row>`;
  }).join('');

  const sheet5Header = `<Row>
    ${cellStr('Fecha', 'sHeader')}${cellStr('Tasa Fijada (Bs./$)', 'sHeader')}${cellStr('Observación', 'sHeader')}
  </Row>`;

  const sheet5Data = (appState.exchangeRateHistory || []).map(rh => `<Row>
    ${cellStr(rh.date)}${cellBs(rh.rate)}${cellStr(rh.note || '')}
  </Row>`).join('');

  const xmlWorkbook = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="sDefault"><Font ss:FontName="Calibri" ss:Size="11"/></Style>
  <Style ss:ID="sBold"><Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1"/></Style>
  <Style ss:ID="sTitle"><Font ss:FontName="Calibri" ss:Size="14" ss:Bold="1" ss:Color="#1E3A8A"/></Style>
  <Style ss:ID="sHeader"><Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E293B" ss:Pattern="Solid"/></Style>
  <Style ss:ID="sBs"><Font ss:FontName="Calibri" ss:Size="11"/><NumberFormat ss:Format="&quot;Bs. &quot;#,##0.00"/></Style>
  <Style ss:ID="sUsd"><Font ss:FontName="Calibri" ss:Size="11" ss:Color="#00d48a"/><NumberFormat ss:Format="&quot;$ &quot;#,##0.00"/></Style>
  <Style ss:ID="sInt"><Font ss:FontName="Calibri" ss:Size="11"/><NumberFormat ss:Format="#,##0"/></Style>
  <Style ss:ID="sTotalLabel"><Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1" ss:Color="#065F46"/><Interior ss:Color="#D1FAE5" ss:Pattern="Solid"/></Style>
  <Style ss:ID="sTotalBs"><Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1" ss:Color="#065F46"/><Interior ss:Color="#D1FAE5" ss:Pattern="Solid"/><NumberFormat ss:Format="&quot;Bs. &quot;#,##0.00"/></Style>
  <Style ss:ID="sTotalUsd"><Font ss:FontName="Calibri" ss:Size="11" ss:Bold="1" ss:Color="#065F46"/><Interior ss:Color="#D1FAE5" ss:Pattern="Solid"/><NumberFormat ss:Format="&quot;$ &quot;#,##0.00"/></Style>
 </Styles>
 <Worksheet ss:Name="1_Resumen_Balance"><Table>${sheet1Rows}</Table></Worksheet>
 <Worksheet ss:Name="2_Inventario_Costos"><Table>${sheet2Header}${sheet2Data}</Table></Worksheet>
 <Worksheet ss:Name="3_Registro_Ventas"><Table>${sheet3Header}${sheet3Data}</Table></Worksheet>
 <Worksheet ss:Name="4_Historial_Compras_Bs"><Table>${sheet4Header}${sheet4Data}</Table></Worksheet>
 <Worksheet ss:Name="5_Tasas_Diarias"><Table>${sheet5Header}${sheet5Data}</Table></Worksheet>
</Workbook>`;

  const blob = new Blob([xmlWorkbook], { type: 'application/vnd.ms-excel;charset=utf-8' });
  triggerDownload(blob, `reporte_integral_${(appState.profile.businessName || 'negocio').toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${today}.xls`);
  showToast('Reporte Excel de 5 hojas descargado');
}

/* ==========================================================================
   AUTO-RESPALDO
   ========================================================================== */
function formatCountdown(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function updateAutoBackupUI() {
  const btn = document.getElementById('autoBackupToggleBtn');
  const iconEl = document.getElementById('autoBackupIcon');
  const statusEl = document.getElementById('autoBackupStatusText');
  const timerEl = document.getElementById('autoBackupCountdown');
  if (!btn || !timerEl) return;
  timerEl.textContent = formatCountdown(autoBackupSecondsLeft);
  if (autoBackupEnabled) {
    btn.classList.remove('paused');
    iconEl.textContent = '⏱️';
    statusEl.textContent = 'Auto-JSON';
  } else {
    btn.classList.add('paused');
    iconEl.textContent = '⏸️';
    statusEl.textContent = 'Pausado';
  }
}

function toggleAutoBackup() {
  autoBackupEnabled = !autoBackupEnabled;
  safeLsSet('kaudal_firme_autobackup_enabled', String(autoBackupEnabled));
  if (autoBackupEnabled) {
    autoBackupSecondsLeft = 5 * 60;
    showToast('Auto-respaldo .JSON activado (cada 5 min)');
  } else {
    showToast('Auto-respaldo .JSON pausado', 'warn');
  }
  updateAutoBackupUI();
}

function startAutoBackupTimer() {
  if (autoBackupIntervalId) clearInterval(autoBackupIntervalId);
  if (!AuthClient.can('exports.run')) return;
  updateAutoBackupUI();
  autoBackupIntervalId = setInterval(() => {
    if (!autoBackupEnabled) return;
    autoBackupSecondsLeft -= 1;
    if (autoBackupSecondsLeft <= 0) {
      exportToJSON(true);
      autoBackupSecondsLeft = 5 * 60;
    }
    updateAutoBackupUI();
  }, 1000);
}

/* ==========================================================================
   MODALES & TOAST
   ========================================================================== */
function openConfirmModal(title, message, onConfirm) {
  document.getElementById('confirmModalTitle').textContent = title;
  document.getElementById('confirmModalMessage').textContent = message;
  const btn = document.getElementById('confirmModalActionBtn');
  const newBtn = btn.cloneNode(true);
  btn.parentNode.replaceChild(newBtn, btn);
  newBtn.addEventListener('click', () => {
    closeModal('confirmModal');
    onConfirm();
  });
  document.getElementById('confirmModal').classList.add('open');
}

function closeModal(id) { document.getElementById(id).classList.remove('open'); }

function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast ${type === 'warn' ? 'warn' : (type === 'error' ? 'error' : '')}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(18px)';
    toast.style.transition = 'all 0.25s ease';
    setTimeout(() => toast.remove(), 250);
  }, 3800);
}

function confirmClearCurrentEnv() {
  const required = ['inventory.manage','sales.manage','capital.manage','settings.manage'];
  if (!required.every(p => AuthClient.can(p))) { showToast('Necesitas permisos de administración completos para vaciar todas las colecciones.', 'error'); return; }
  openConfirmModal('Vaciar todos los datos', '¿Estás seguro de que deseas eliminar TODOS los productos, bultos, cajas, historial de compras, ventas y tasas? Esta acción no se puede deshacer.', async () => {
    appState = createEmptyState();
    await idbSaveState(appState);
    saveState();
    refreshAllViews();
    showToast('Entorno vaciado. Listo para comenzar.', 'warn');
  });
}

function saveBusinessProfile(e) {
  e.preventDefault();
  appState.profile.businessName = document.getElementById('cfgBusinessName').value.trim() || 'Mi Negocio';
  appState.profile.ownerName = document.getElementById('cfgOwnerName').value.trim() || 'Emprendedor';
  const rate = parseFloat(document.getElementById('cfgExchangeRate').value) || 900;
  const today = getTodayISO(0);
  setExchangeRateForDate(today, rate, 'Actualización desde perfil del negocio');
  document.getElementById('globalRateDate').value = today;
  document.getElementById('globalExchangeRate').value = rate.toFixed(2);
  saveState();
  refreshAllViews();
  showToast('Perfil y tasa de hoy guardados correctamente');
}

/* ==========================================================================
   REFRESCO GENERAL
   ========================================================================== */
function refreshAllViews() {
  if (!appState) return;
  const selectedDate = document.getElementById('globalRateDate').value || getTodayISO(0);
  const rate = getRateForDate(selectedDate);
  document.getElementById('globalExchangeRate').value = rate.toFixed(2);
  document.getElementById('cfgBusinessName').value = appState.profile.businessName || '';
  document.getElementById('cfgOwnerName').value = appState.profile.ownerName || '';
  document.getElementById('cfgExchangeRate').value = getRateForDate(getTodayISO(0)).toFixed(2);

  updateProductFormRateDisplay();
  renderDashboard();
  renderInventory();
  populateSaleProductSelect();
  renderSalesHistory();
  renderHistorySection();
  renderCapitalSection();
  renderStorageStats();

  if (!document.getElementById('saleDate').value) document.getElementById('saleDate').value = getTodayISO(0);
  if (!document.getElementById('moveDate').value) document.getElementById('moveDate').value = getTodayISO(0);
  if (!document.getElementById('prodDate').value) document.getElementById('prodDate').value = getTodayISO(0);
}

/* ==========================================================================
   INICIALIZACIÓN
   ========================================================================== */
async function startAuthenticatedApp(user, permissions) {
  setUserStorageScope(user.userId);
  const granted = new Set(Array.isArray(permissions) ? permissions : []);
  const today = getTodayISO(0);
  document.getElementById('globalRateDate').value = today;
  document.getElementById('prodDate').value = today;
  document.getElementById('saleDate').value = today;
  document.getElementById('moveDate').value = today;
  document.getElementById('rateHistoryDateInput').value = today;

  appState = await loadStateAsync();
  // El caché legado puede contener datos recibidos antes de una reducción de permisos.
  // Nunca se muestran ni se conservan localmente colecciones que el rol actual no puede leer.
  if (!granted.has('inventory.view')) appState.products = [];
  if (!granted.has('sales.view')) appState.sales = [];
  if (!granted.has('history.view')) appState.purchaseHistory = [];
  if (!granted.has('capital.view')) appState.capitalMovements = [];
  if (!granted.has('settings.view')) {
    appState.exchangeRateHistory = [];
    appState.profile = { businessName: 'Kaudal Firme', ownerName: '', currency: 'Bs.', exchangeRate: 900 };
  }
  await persistLocal();
  document.getElementById('globalExchangeRate').value = getRateForDate(today).toFixed(2);
  setProductType('unit');
  updateProductFormRateDisplay();
  updateLiveMarginPreview();
  updateMoveUsdHint();
  refreshAllViews();
  AuthUI.applyPermissions && AuthUI.applyPermissions();
  startAutoBackupTimer();
  initSyncLayer();
}

function stopAuthenticatedApp() {
  clearTimeout(saveDebounceTimer);
  clearTimeout(syncTimer);
  if (autoBackupIntervalId) clearInterval(autoBackupIntervalId);
  syncRunning = false; syncAgain = false; syncedSnapshot = null;
  appState = null;
  currentAuthUserId = '';
  syncMeta = { pending:false, serverVersion:'', lastSyncAt:'' };
}

async function init() { await AuthUI.initialize(); }
window.startAuthenticatedApp = startAuthenticatedApp;
window.stopAuthenticatedApp = stopAuthenticatedApp;
init();

document.querySelectorAll('.modal-backdrop').forEach(modal => {
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.remove('open');
  });
});

window.addEventListener('resize', () => {
  if (window.innerWidth > 960) toggleSidebar(false);
});
