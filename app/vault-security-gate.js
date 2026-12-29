// Lightweight synchronous gate for Collector's Vault at-rest encryption.
// Avoids downloading collection-store.js and crypto.mjs on unencrypted cold visits while
// failing closed (isLocked() === true synchronously) whenever a sealed vault exists in storage.
const SEALED_KEY = 'mrtictoctalk:vault-sealed:v1';
const STAGING_KEY = 'mrtictoctalk:vault-sealed-staging:v1';

function hasSealedVault() {
  try {
    return Boolean(localStorage.getItem(SEALED_KEY) || localStorage.getItem(STAGING_KEY));
  } catch {
    return true;
  }
}

let realModule = null;
let loading = null;
let pendingLocked = hasSealedVault();
let startOptions = null;
let started = false;
const listeners = new Set();

let guardRestores = null;
let appHiddenForLoad = false;

function installLoadGuard() {
  if (guardRestores) return;
  const restores = [];
  const err = () => Error('Your Vault could not finish opening. Reload to try again.');
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      const proto = Object.getPrototypeOf(storage);
      for (const method of ['setItem', 'removeItem', 'clear']) {
        const orig = proto[method];
        proto[method] = function (...args) {
          if (this === globalThis.localStorage) throw err();
          return orig.apply(this, args);
        };
        restores.push(() => { proto[method] = orig; });
      }
    }
  } catch { /* Storage unavailable. */ }
  try {
    if (globalThis.IDBObjectStore?.prototype) {
      for (const method of ['put', 'add', 'delete', 'clear']) {
        const orig = globalThis.IDBObjectStore.prototype[method];
        globalThis.IDBObjectStore.prototype[method] = function () { throw err(); };
        restores.push(() => { globalThis.IDBObjectStore.prototype[method] = orig; });
      }
    }
    if (globalThis.IDBFactory?.prototype?.deleteDatabase) {
      const orig = globalThis.IDBFactory.prototype.deleteDatabase;
      globalThis.IDBFactory.prototype.deleteDatabase = function () { throw err(); };
      restores.push(() => { globalThis.IDBFactory.prototype.deleteDatabase = orig; });
    }
  } catch { /* IndexedDB unavailable. */ }
  guardRestores = restores;
}

function removeLoadGuard() {
  if (!guardRestores) return;
  const restores = guardRestores;
  guardRestores = null;
  for (let i = restores.length - 1; i >= 0; i--) {
    try { restores[i](); } catch { /* Best effort restore. */ }
  }
}

function hideAppWhileLoading() {
  if (typeof document === 'undefined' || appHiddenForLoad) return;
  appHiddenForLoad = true;
  const apply = () => {
    if (!appHiddenForLoad) return;
    const main = document.querySelector('main');
    if (main) { main.hidden = true; main.inert = true; }
    const nav = document.querySelector('.tab-bar');
    if (nav) { nav.hidden = true; nav.inert = true; }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, { once: true });
  else apply();
}

function restoreAppAfterLoad() {
  appHiddenForLoad = false;
  if (typeof document === 'undefined') return;
  const apply = () => {
    const main = document.querySelector('main');
    if (main) { main.hidden = false; main.inert = false; }
    const nav = document.querySelector('.tab-bar');
    if (nav) { nav.hidden = false; nav.inert = false; }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, { once: true });
  else apply();
}

function showSecurityBootError() {
  installLoadGuard();
  hideAppWhileLoading();
  if (typeof document === 'undefined') return;
  const render = () => {
    if (document.querySelector('[data-vault-boot-error]')) return;
    const box = document.createElement('div');
    box.id = 'vault-boot-error';
    box.dataset.vaultBootError = '1';
    box.className = 'vault-lock-screen surface';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');
    const h = document.createElement('h2');
    h.textContent = "Collector's Vault";
    const p = document.createElement('p');
    p.textContent = 'Your Vault could not finish opening. Your watches are still saved. Reload to try again.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'vault-boot-reload';
    btn.className = 'primary';
    btn.textContent = 'Reload';
    btn.addEventListener('click', () => location.reload());
    box.append(h, p, btn);
    document.body?.append(box);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render, { once: true });
  else render();
}

if (pendingLocked) installLoadGuard();

export function isLocked() {
  return realModule ? realModule.isLocked() : pendingLocked;
}

export function subscribe(fn) {
  if (realModule) return realModule.subscribe(fn);
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function ensureVaultSecurity() {
  if (realModule) return Promise.resolve(realModule);
  loading ??= import('./collection-store.js').then(mod => {
    removeLoadGuard();
    realModule = mod;
    for (const fn of listeners) mod.subscribe(fn);
    listeners.clear();
    if (startOptions && !started) {
      started = true;
      mod.startVaultSecurity(startOptions);
    }
    restoreAppAfterLoad();
    pendingLocked = false;
    return mod;
  }).catch(err => { loading = null; throw err; });
  return loading;
}

export function startVaultSecurity(options) {
  startOptions = options;
  if (pendingLocked) {
    installLoadGuard();
    hideAppWhileLoading();
    ensureVaultSecurity().catch(() => { showSecurityBootError(); });
  }
}

// ---------- backup change token ----------
// One fixed width record in CHANGE_TOKEN_KEY, 50 characters:
//   current change token (16) + verified backup token (16) + verified date (10) + verified collection fingerprint (8).
// Every user or import write of records, Wishlist, supporting data or photos replaces the current token
// before the write starts and again after it commits. A verified export writes its own starting token, date
// and collection fingerprint, only if the current token has not moved. A backup is needed whenever anything
// is unknown, failed, missing, corrupt or changed (including by a public page).
export const CHANGE_TOKEN_KEY = 'mrtictoctalk:bt:v1';
export const VERIFIED_KEY = CHANGE_TOKEN_KEY;
export const CHANGE_SEQ_KEY = CHANGE_TOKEN_KEY;
const TOKEN = /^[0-9a-f]{16}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FP = /^[0-9a-f]{8}$/;
const NO_DATE = '----------';
const NO_TOKEN = '----------------';
const NO_FP = '--------';
const WIDTH = 50;
const FAILED_RECORD = '-'.repeat(WIDTH);
const STATUS_KEY = 'mrtictoctalk:app-export-status:v1';
const LEGACY_BACKUP_KEY = 'mrtictoctalk:collection:v1:legacy-backup';
const COLLECTION_KEYS = ['mrtictoctalk:collection:v1', 'mrtictoctalk:/collector-vault/:v2', 'mrtictoctalk:my-collection'];
let memory = null;
let memoryFor = null;
let failed = false;
let failedFor = null;
let depth = 0;
const currentStorage = () => globalThis.localStorage;
function isFailed() { return failed && failedFor === currentStorage(); }
function setFailed() { failed = true; failedFor = currentStorage(); }
function clearFailed() { if (failedFor === currentStorage()) { failed = false; failedFor = null; } }
function memoryRecord() { return memory && memoryFor === currentStorage() ? memory : null; }

function randomToken(not) {
  let token;
  do {
    const bytes = new Uint8Array(8);
    if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < 8; i++) bytes[i] = Math.floor(Math.random() * 256);
    token = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  } while (token === not || token === NO_TOKEN);
  return token;
}

function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function diskGet(key) {
  const storage = globalThis.localStorage;
  if (!storage) return undefined;
  try {
    const proto = Object.getPrototypeOf(storage);
    if (typeof proto?.getItem === 'function') return proto.getItem.call(storage, key);
  } catch { /* Fall through to direct call on proxied/mocked storage. */ }
  try { return storage.getItem(key); } catch { return undefined; }
}

function diskSet(key, value) {
  const storage = globalThis.localStorage;
  if (!storage) return false;
  try {
    const proto = Object.getPrototypeOf(storage);
    if (typeof proto?.setItem === 'function') {
      proto.setItem.call(storage, key, value);
      return proto.getItem.call(storage, key) === value;
    }
  } catch { /* Fall through to direct call on proxied/mocked storage. */ }
  try {
    storage.setItem(key, value);
    return storage.getItem(key) === value;
  } catch { return false; }
}

function diskRemove(key) {
  const storage = globalThis.localStorage;
  if (!storage) return false;
  try {
    const proto = Object.getPrototypeOf(storage);
    if (typeof proto?.removeItem === 'function') { proto.removeItem.call(storage, key); return true; }
  } catch { /* Fall through. */ }
  try { storage.removeItem(key); return true; } catch { return false; }
}

// Compact fingerprint of the raw collection record on disk (excluding backed_up_on so receipt writes do not
// change it). Detects public-page adds, edits, deletes and restores even when only one page is open at a time.
function collectionFingerprint() {
  try {
    if (diskGet(SEALED_KEY)) return NO_FP;
    const raw = diskGet('mrtictoctalk:collection:v1');
    if (raw === undefined) return null;
    if (raw === null) return fnv1a('empty');
    const parsed = JSON.parse(raw);
    return fnv1a(JSON.stringify([parsed.watches ?? [], parsed.conflicts ?? [], parsed.held ?? []]));
  } catch { return null; }
}

function parseRecord(value) {
  if (typeof value !== 'string') return null;
  if (value === FAILED_RECORD || value === '-'.repeat(42)) return null;
  if (value.length !== WIDTH && value.length !== 42) return null;
  const current = value.slice(0, 16), verified = value.slice(16, 32), date = value.slice(32, 42);
  const fp = value.length === WIDTH ? value.slice(42, 50) : NO_FP;
  if (!TOKEN.test(current)) return null;
  if (!(TOKEN.test(verified) || verified === NO_TOKEN)) return null;
  if (!(DATE.test(date) || date === NO_DATE)) return null;
  if (!(FP.test(fp) || fp === NO_FP)) return null;
  return { current, verified, date: date === NO_DATE ? '' : date, fp };
}

function pack(current, verified, date, fp = NO_FP) {
  return current + (verified || NO_TOKEN) + (date && DATE.test(date) ? date : NO_DATE) + (fp && FP.test(fp) ? fp : NO_FP);
}

function legacyBackupNeeded() {
  try {
    const raw = diskGet(STATUS_KEY);
    if (!raw) return false;
    return JSON.parse(raw)?.backup_needed === true;
  } catch { return true; }
}

function savedDate() {
  try {
    if (diskGet(SEALED_KEY)) return null;
    for (const key of COLLECTION_KEYS) {
      const raw = diskGet(key);
      if (!raw) continue;
      const date = JSON.parse(raw)?.backed_up_on;
      if (typeof date === 'string' && DATE.test(date)) return date;
    }
    const legacy = diskGet(LEGACY_BACKUP_KEY);
    if (typeof legacy === 'string' && DATE.test(legacy)) return legacy;
  } catch { return null; }
  return '';
}

function diskRecord() {
  const raw = diskGet(CHANGE_TOKEN_KEY);
  if (raw === FAILED_RECORD || raw === '-'.repeat(42)) return 'failed';
  return parseRecord(raw);
}

function readRecord() {
  const onDisk = diskRecord();
  if (onDisk === 'failed') { setFailed(); return null; }
  if (onDisk) return onDisk;
  return memoryRecord();
}

function writeRecord(next) {
  const value = pack(next.current, next.verified, next.date, next.fp);
  if (diskSet(CHANGE_TOKEN_KEY, value)) {
    memory = null;
    memoryFor = null;
    clearFailed();
    return true;
  }
  memory = next;
  memoryFor = currentStorage();
  setFailed();
  // Leave durable evidence on disk: try the failed marker, or remove the stale record so reload treats
  // backup as needed rather than seeing old matching tokens.
  if (!diskSet(CHANGE_TOKEN_KEY, FAILED_RECORD)) diskRemove(CHANGE_TOKEN_KEY);
  return false;
}

function markReservationFailed() {
  setFailed();
  // Never delete EXPORT_STATUS (partial export dates / legacy pending flag).
  diskSet(CHANGE_TOKEN_KEY, FAILED_RECORD);
}

export function reserveBackupTracking(adoptDate) {
  const existing = diskRecord();
  if (existing && existing !== 'failed') return !isFailed();
  const pendingLegacy = legacyBackupNeeded();
  const date = adoptDate === undefined ? savedDate() : adoptDate;
  if (date === null) return false;
  const token = randomToken();
  // If an older build had backup_needed set, or if we are recovering from a failed record, keep verified
  // unset so the reminder stays on until a fresh verified backup completes.
  // A bare legacy backed_up_on date (which may have come from a records-only JSON export)
  // never counts as a verified Full Vault backup unless verified through recordVerifiedBackup.
  const canAdoptClean = false;
  const fp = canAdoptClean ? (collectionFingerprint() ?? NO_FP) : NO_FP;
  const value = pack(token, canAdoptClean ? token : NO_TOKEN, date, fp);
  if (diskSet(CHANGE_TOKEN_KEY, value)) {
    memory = null;
    memoryFor = null;
    clearFailed();
    return true;
  }
  markReservationFailed();
  return false;
}

export function adoptSavedDate(date) {
  const existing = diskRecord();
  if (existing && existing !== 'failed') return;
  if (memoryRecord()) return;
  const validDate = typeof date === 'string' && DATE.test(date) ? date : '';
  if (!validDate && !vaultHasData()) return;
  reserveBackupTracking(validDate);
}

export function noteChange() {
  let record = readRecord();
  if (!record) {
    // Recover from a missing or previously failed record if storage now allows writing an unverified token.
    if (!reserveBackupTracking('')) { setFailed(); return; }
    record = readRecord();
    if (!record) { setFailed(); return; }
  }
  writeRecord({ ...record, current: randomToken(record.current) });
}

export function beginChange() { depth++; noteChange(); }
export function endChange() { noteChange(); depth = Math.max(0, depth - 1); }
export const changeInProgress = () => depth > 0;

export function readChangeToken() {
  const existing = diskRecord();
  if (existing === 'failed') {
    // Try to reinitialize an unverified token when storage recovers, so a fresh export can verify.
    if (!reserveBackupTracking('')) return null;
  }
  return readRecord()?.current ?? null;
}
export const readChangeSeq = readChangeToken;
export const bumpChangeSeq = noteChange;

export function backupNeeded() {
  if (isFailed() || depth > 0) return true;
  const record = readRecord();
  if (!record || !record.date || record.verified === NO_TOKEN) return true;
  if (record.current !== record.verified) return true;
  // Detect public-page changes that bypassed this app's Storage.prototype hook.
  if (record.fp !== NO_FP) {
    const liveFp = collectionFingerprint();
    if (liveFp === null || liveFp !== record.fp) return true;
  }
  // If plain collection cleared backed_up_on (for example a public-page restore), backup is needed.
  try {
    if (!diskGet(SEALED_KEY)) {
      const raw = diskGet('mrtictoctalk:collection:v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!parsed?.backed_up_on) return true;
      }
    }
  } catch { return true; }
  return false;
}

export function verifiedBackupDate() {
  const record = readRecord();
  if (!record || record.verified === NO_TOKEN) return '';
  return record.date;
}

// Records a verified complete backup: stores this export's starting token, date and collection fingerprint.
// Never overwrites a newer current token and never clears anything.
export function recordVerifiedBackup(token, date) {
  if (!TOKEN.test(token ?? '') || !DATE.test(date ?? '')) return false;
  const onDisk = diskRecord();
  if (onDisk === 'failed') return false;
  const record = onDisk || memoryRecord();
  if (!record || record.current !== token) return false;
  const fp = collectionFingerprint();
  if (fp === null) return false;
  return writeRecord({ current: token, verified: token, date, fp });
}

export function trackPhotoStore(store) {
  if (!store || store._tracksChangeSeq) return store;
  for (const method of ['set', 'remove']) {
    if (typeof store[method] !== 'function') continue;
    const original = store[method].bind(store);
    store[method] = async (...args) => {
      beginChange();
      try { return await original(...args); }
      finally { endChange(); }
    };
  }
  store._tracksChangeSeq = true;
  return store;
}

// Track writes at the Storage prototype, underneath the encrypted storage layer, so plain and encrypted
// modes and every tab are covered. Only real data writes count: not receipts, the import journal or the
// automatic value history snapshot.
const TRACKED_KEYS = new Set([
  'mrtictoctalk:collection:v1', 'mrtictoctalk:/collector-vault/:v2', 'mrtictoctalk:my-collection',
  'mrtictoctalk:app-before-replace:v1', 'mrtictoctalk:app-wishlist:v1', 'mrtictoctalk:app-prefs:v1',
  'mrtictoctalk:app-binders:v1', 'mrtictoctalk:vault-extras:v1', 'mrtictoctalk:app-dismissed-ownership:v1'
]);
const trackedKey = key => TRACKED_KEYS.has(key) || key.startsWith('mrtictoctalk:/collector-vault/:v1:');
function receiptOnly(key, prev, next) {
  if (key !== 'mrtictoctalk:collection:v1' || prev == null) return false;
  try {
    const a = JSON.parse(prev), b = JSON.parse(next);
    return JSON.stringify([a.watches, a.conflicts, a.held]) === JSON.stringify([b.watches, b.conflicts, b.held]);
  } catch { return false; }
}
function installChangeTracking() {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    const proto = Object.getPrototypeOf(storage);
    if (proto.__vaultChangeTracking) return;
    const setItem = proto.setItem, removeItem = proto.removeItem, clear = proto.clear, getItem = proto.getItem;
    proto.setItem = function (key, value) {
      const k = String(key);
      if (this !== globalThis.localStorage || !trackedKey(k)) return setItem.call(this, key, value);
      let track = true;
      try { track = !receiptOnly(k, getItem.call(this, k), String(value)); } catch { /* locked: count it */ }
      if (track) beginChange();
      try { return setItem.call(this, key, value); }
      finally { if (track) endChange(); }
    };
    proto.removeItem = function (key) {
      const k = String(key);
      if (this !== globalThis.localStorage || !trackedKey(k)) return removeItem.call(this, key);
      beginChange();
      try { return removeItem.call(this, key); }
      finally { endChange(); }
    };
    proto.clear = function () {
      const result = clear.call(this);
      if (this === globalThis.localStorage) noteChange();
      return result;
    };
    proto.__vaultChangeTracking = true;
  } catch { /* Storage unavailable. */ }
}
installChangeTracking();

export function vaultHasData() {
  try {
    const storage = globalThis.localStorage;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && key !== CHANGE_TOKEN_KEY && key.startsWith('mrtictoctalk:') && key !== 'mrtictoctalk:vault-analytics-optout') return true;
    }
  } catch { return true; }
  return false;
}
if (vaultHasData()) reserveBackupTracking();
