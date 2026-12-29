import './vault-backup-token.js';
export * from './vault-backup-token.js';

// Lightweight synchronous gate for Collector's Vault at-rest encryption.
// Avoids downloading collection-store.js and crypto.mjs on unencrypted cold visits while
// failing closed (isLocked() === true synchronously) whenever a sealed vault exists in storage.
const SEALED_KEY = 'mrtictoctalk:vault-sealed:v1';
const STAGING_KEY = 'mrtictoctalk:vault-sealed-staging:v1';
const BOOT_LOAD_TIMEOUT_MS = 10000;

function readSealedState() {
  try {
    return localStorage.getItem(SEALED_KEY) === null ? 'none' : 'present';
  } catch {
    return 'unreadable';
  }
}

function hasSealedVault() {
  try {
    return Boolean(localStorage.getItem(SEALED_KEY) || localStorage.getItem(STAGING_KEY));
  } catch {
    return true;
  }
}

let realModule = null;
let loading = null;
let loadTimer = null;
let pendingLocked = hasSealedVault();
let startOptions = null;
let started = false;
let startFailed = false;
const listeners = new Set();

export function isLocked() {
  return realModule ? realModule.isLocked() : pendingLocked;
}

export function subscribe(fn) {
  if (realModule) return realModule.subscribe(fn);
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let guardActive = false;
let appHiddenForLoad = false;
const guardMark = '__vaultLoadGuard';

function wrapGuarded(proto, method, block) {
  const current = proto[method];
  if (typeof current !== 'function' || current[guardMark]) return;
  const wrapped = function (...args) {
    if (block(this)) throw Error('Your Vault could not finish opening. Reload to try again.');
    return current.apply(this, args);
  };
  wrapped[guardMark] = true;
  wrapped.__vaultLoadGuardOrig = current;
  proto[method] = wrapped;
}

function reapplyLoadGuard() {
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      const proto = Object.getPrototypeOf(storage);
      for (const method of ['setItem', 'removeItem', 'clear']) {
        wrapGuarded(proto, method, target => guardActive && target === globalThis.localStorage);
      }
    }
  } catch { /* Storage unavailable. */ }
  try {
    if (globalThis.IDBObjectStore?.prototype) {
      for (const method of ['put', 'add', 'delete', 'clear']) {
        wrapGuarded(globalThis.IDBObjectStore.prototype, method, () => guardActive);
      }
    }
    if (globalThis.IDBFactory?.prototype?.deleteDatabase) {
      wrapGuarded(globalThis.IDBFactory.prototype, 'deleteDatabase', () => guardActive);
    }
  } catch { /* IndexedDB unavailable. */ }
}

function installLoadGuard() {
  guardActive = true;
  reapplyLoadGuard();
}

function removeLoadGuard() {
  guardActive = false;
}

globalThis.__vaultLoadGuard = {
  hold() { installLoadGuard(); },
  release() { removeLoadGuard(); },
  reapply() { if (guardActive) reapplyLoadGuard(); }
};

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

function hideSecurityBootError() {
  if (typeof document === 'undefined') return;
  for (const el of document.querySelectorAll('[data-vault-boot-error]')) el.remove();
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

function clearLoadTimer() {
  if (loadTimer !== null) { clearTimeout(loadTimer); loadTimer = null; }
}

const RETRY_KEY = 'vaultSecRetry';
const RETRY_MARK = 'vaultSecRetry=1';
function clearBootRetry() {
  try { sessionStorage.removeItem(RETRY_KEY); } catch { /* Optional. */ }
  try {
    if (typeof globalThis.name === 'string' && globalThis.name.includes(RETRY_MARK)) {
      globalThis.name = globalThis.name.replace(RETRY_MARK, '').trim();
    }
  } catch { /* Optional. */ }
}
function tryAutoReloadOnce() {
  let seen = false;
  try { if (sessionStorage.getItem(RETRY_KEY) === '1') seen = true; } catch { /* Fallback to window.name. */ }
  try { if (typeof globalThis.name === 'string' && globalThis.name.includes(RETRY_MARK)) seen = true; } catch { /* Ignore. */ }
  if (seen) return false;
  let stored = false;
  try { sessionStorage.setItem(RETRY_KEY, '1'); if (sessionStorage.getItem(RETRY_KEY) === '1') stored = true; } catch { /* Fallback. */ }
  try {
    const prev = typeof globalThis.name === 'string' ? globalThis.name : '';
    globalThis.name = prev ? prev + ' ' + RETRY_MARK : RETRY_MARK;
    if (typeof globalThis.name === 'string' && globalThis.name.includes(RETRY_MARK)) stored = true;
  } catch { /* Ignore. */ }
  if (!stored) return false;
  const go = () => { try { location.reload(); } catch { /* Ignore. */ } };
  try {
    if (globalThis.caches?.keys) {
      globalThis.caches.keys()
        .then(names => Promise.all(names.filter(n => n.startsWith('mrtictoctalk-vault-app-shell-')).map(n => globalThis.caches.delete(n))))
        .catch(() => {})
        .finally(go);
      return true;
    }
  } catch { /* Proceed to reload. */ }
  go();
  return true;
}

export function ensureVaultSecurity() {
  if (startFailed) return Promise.reject(Error('Your Vault could not finish opening. Reload to try again.'));
  if (realModule) return Promise.resolve(realModule);
  loading ??= import('./collection-store.js').then(async mod => {
    const failErr = () => Error('Your Vault could not finish opening. Reload to try again.');
    try {
      const guardAware = Boolean(mod.FAIL_CLOSED_GUARD_SUPPORT);
      if (!started) {
        if (!startOptions) {
          if (readSealedState() !== 'none') throw failErr();
        } else {
          started = true;
          // Older cached collection-store.js builds do not know about the load guard wrapper and
          // never call release() on unlock, so drop the wrapper right before starting an older store.
          if (!guardAware) removeLoadGuard();
          await mod.startVaultSecurity(startOptions);
        }
      }
      const sealedState = readSealedState();
      if (sealedState !== 'none' && !mod.isLocked()) throw failErr();
      // Lift the write block only when the sealed key was read and is absent, or when an older store
      // without the fail-closed marker has finished starting cleanly.
      if (sealedState === 'none' && !mod.isLocked()) removeLoadGuard();
      realModule = mod;
      for (const fn of listeners) mod.subscribe(fn);
      listeners.clear();
      restoreAppAfterLoad();
      pendingLocked = false;
      return mod;
    } catch (err) {
      startFailed = true;
      started = false;
      realModule = null;
      pendingLocked = true;
      installLoadGuard();
      hideAppWhileLoading();
      showSecurityBootError();
      throw err;
    }
  }).catch(err => { loading = null; throw err; });
  return loading;
}

export function startVaultSecurity(options) {
  startOptions = options;
  if (pendingLocked) {
    installLoadGuard();
    hideAppWhileLoading();
    clearLoadTimer();
    loadTimer = setTimeout(() => {
      loadTimer = null;
      if (!realModule && pendingLocked) showSecurityBootError();
    }, BOOT_LOAD_TIMEOUT_MS);
    ensureVaultSecurity().catch(() => { if (!tryAutoReloadOnce()) showSecurityBootError(); });
  }
}

if (pendingLocked) installLoadGuard();
