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
    return localStorage.getItem(SEALED_KEY) !== null || localStorage.getItem(STAGING_KEY) !== null;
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

let appHiddenForLoad = false;
const guardMark = '__vaultLoadGuard';

function getWriteGuard() {
  if (globalThis.__vaultWriteGuard) return globalThis.__vaultWriteGuard;
  const owners = new Set();
  let bypassCaptured = false;
  let outerPhase = false;
  const err = () => Error('Your Vault could not finish opening. Reload to try again.');
  const mark = '__vaultLoadGuard';
  function wrapGuarded(proto, method, block) {
    const current = proto[method];
    if (typeof current !== 'function' || current[mark]) return;
    const orig = current[mark] ? current : current;
    const wrapped = function (...args) {
      if (block(this) && !(bypassCaptured && wrapped.allowBypass)) throw err();
      return current.apply(this, args);
    };
    wrapped[mark] = true;
    wrapped.allowBypass = !outerPhase && method !== 'deleteDatabase';
    wrapped.__vaultLoadGuardOrig = current;
    proto[method] = wrapped;
  }
  function reapply() {
    try {
      const storage = globalThis.localStorage;
      if (storage) {
        const proto = Object.getPrototypeOf(storage);
        for (const method of ['setItem', 'removeItem', 'clear']) {
          wrapGuarded(proto, method, target => owners.size > 0 && target === globalThis.localStorage);
        }
      }
    } catch { /* Storage unavailable. */ }
    try {
      if (globalThis.IDBObjectStore?.prototype) {
        for (const method of ['put', 'add', 'delete', 'clear']) {
          wrapGuarded(globalThis.IDBObjectStore.prototype, method, () => owners.size > 0);
        }
      }
      if (globalThis.IDBFactory?.prototype?.deleteDatabase) {
        wrapGuarded(globalThis.IDBFactory.prototype, 'deleteDatabase', () => owners.size > 0);
      }
    } catch { /* IndexedDB unavailable. */ }
  }
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      const proto = Object.getPrototypeOf(storage);
      for (const method of ['setItem', 'removeItem', 'clear']) {
        const orig = proto[method];
        const wrapped = function (...args) {
          if (owners.size > 0 && this === globalThis.localStorage && !(bypassCaptured && wrapped.allowBypass)) throw err();
          return orig.apply(this, args);
        };
        wrapped[mark] = true;
        wrapped.allowBypass = true;
        wrapped.__vaultLoadGuardOrig = orig;
        proto[method] = wrapped;
      }
    }
  } catch { /* Storage unavailable. */ }
  try {
    if (globalThis.IDBObjectStore?.prototype) {
      for (const method of ['put', 'add', 'delete', 'clear']) {
        const orig = globalThis.IDBObjectStore.prototype[method];
        const wrapped = function (...args) {
          if (owners.size > 0 && !(bypassCaptured && wrapped.allowBypass)) throw err();
          return orig.apply(this, args);
        };
        wrapped[mark] = true;
        wrapped.allowBypass = true;
        wrapped.__vaultLoadGuardOrig = orig;
        globalThis.IDBObjectStore.prototype[method] = wrapped;
      }
    }
    if (globalThis.IDBFactory?.prototype?.deleteDatabase) {
      const orig = globalThis.IDBFactory.prototype.deleteDatabase;
      const wrapped = function (...args) {
        if (owners.size > 0) throw err();
        return orig.apply(this, args);
      };
      wrapped[mark] = true;
      wrapped.allowBypass = false;
      wrapped.__vaultLoadGuardOrig = orig;
      globalThis.IDBFactory.prototype.deleteDatabase = wrapped;
    }
  } catch { /* IndexedDB unavailable. */ }
  const guard = {
    owners,
    acquire(id) { owners.add(id); reapply(); },
    allowOlderStoreWrites() {
      bypassCaptured = true;
      outerPhase = true;
      const tighten = (proto, method) => {
        const fn = proto?.[method];
        if (typeof fn === 'function' && fn[mark] && method !== 'deleteDatabase') fn.allowBypass = false;
      };
      try {
        const proto = Object.getPrototypeOf(globalThis.localStorage);
        for (const method of ['setItem', 'removeItem', 'clear']) tighten(proto, method);
      } catch { /* Storage unavailable. */ }
      try {
        if (globalThis.IDBObjectStore?.prototype) {
          for (const method of ['put', 'add', 'delete', 'clear']) tighten(globalThis.IDBObjectStore.prototype, method);
        }
      } catch { /* IndexedDB unavailable. */ }
      reapply();
    },
    release(id) { owners.delete(id); },
    active() { return owners.size > 0; },
    reapply() { reapply(); }
  };
  globalThis.__vaultWriteGuard = guard;
  return guard;
}

function installLoadGuard() { getWriteGuard().acquire('gate'); }
function removeLoadGuard() { getWriteGuard().release('gate'); }

globalThis.__vaultLoadGuard = {
  hold() { installLoadGuard(); },
  release() { removeLoadGuard(); },
  reapply() { getWriteGuard().reapply?.(); }
};

function confirmedPlain(mod) {
  try {
    const mode = typeof mod.status === 'function' ? mod.status().mode : (mod.isLocked() ? 'locked' : null);
    if (mode === 'unlocked') return true;
    if (mode !== 'plain') return false;
    if (localStorage.getItem(SEALED_KEY) !== null || localStorage.getItem(STAGING_KEY) !== null) return false;
    return true;
  } catch {
    return false;
  }
}


// An older cached store (before December 29) captures the guard wrapper as its own storage methods,
// so its unlock recovery writes fail while the gate still holds the guard. Its lock protection is
// proven active when a read of a private key throws the store's own locked error. The captured
// wrappers are then allowed to pass the older store's own writes through, while a new outer guard
// stays on top so outside writes, including removing the sealed key, stay blocked while locked.
function olderStoreLockProtectionActive(mod) {
  if (mod.FAIL_CLOSED_GUARD_SUPPORT) return false;
  if (typeof mod.isLocked !== 'function' || !mod.isLocked()) return false;
  try {
    localStorage.getItem('mrtictoctalk:collection:v1');
    return false;
  } catch (error) {
    return String(error?.message ?? error).includes('Your Vault is locked');
  }
}

function watchLockState(mod) {
  const sync = () => {
    if (mod.isLocked()) installLoadGuard();
    else if (confirmedPlain(mod) || (typeof mod.status === 'function' && mod.status().mode === 'unlocked')) removeLoadGuard();
    else installLoadGuard();
  };
  mod.subscribe(sync);
  sync();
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

const RETRY_KEY = 'vaultBootRetry';
const RETRY_MARK = 'vaultBootRetry=1';
function clearBootRetry() {
  try { sessionStorage.removeItem(RETRY_KEY); } catch { /* Optional. */ }
  try {
    if (typeof globalThis.name === 'string' && globalThis.name.includes(RETRY_MARK)) {
      globalThis.name = globalThis.name.replace(RETRY_MARK, '').trim();
    }
  } catch { /* Optional. */ }
}

// A failed load must never delete the saved app files. Fresh copies are downloaded past the
// service worker (?v=VERSION bypasses it) and hash checked; only when every one is complete and
// matches is the saved copy replaced. Any failure, partial response or hang leaves it untouched.
const SHELL_REFRESH_TIMEOUT_MS = 6000;
async function refreshShellFromNetwork() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (!globalThis.caches?.open || !globalThis.crypto?.subtle) return;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  let timedOut = false;
  const timeout = new Promise(resolve => { timer = setTimeout(() => { timedOut = true; try { controller?.abort(); } catch {} resolve(null); }, SHELL_REFRESH_TIMEOUT_MS); });
  let fetched = null;
  try {
    // The timeout only covers downloading and checking. A timeout here changes nothing.
    const pending = refreshShellOnce(controller?.signal);
    pending.catch(() => {});
    fetched = await Promise.race([pending, timeout]);
  } catch { fetched = null; /* Keep the saved copy. */ }
  finally { if (timer !== null) { clearTimeout(timer); timer = null; } }
  if (timedOut || !fetched) return;
  // Every file is fetched and checked. Finish the cache writes before the caller reloads.
  try { await writeVerifiedShell(fetched); } catch { /* The earlier saved copies were put back. */ }
}
async function refreshShellOnce(signal) {
  const opts = { cache: 'reload', credentials: 'omit', signal };
  const swRes = await fetch('/app/sw.js', opts);
  if (!swRes.ok) return null;
  const swText = await swRes.text();
  const version = /const VERSION = (\d+);/.exec(swText)?.[1];
  const hashBlock = /const PRECACHE_HASHES = \{([\s\S]*?)\};/.exec(swText)?.[1];
  if (!version || !hashBlock) return null;
  const hashes = [...hashBlock.matchAll(/'([^']+)'\s*:\s*'([0-9a-f]{64})'/g)].map(m => [m[1], m[2]]);
  if (!hashes.length) return null;
  const shellName = 'mrtictoctalk-vault-app-shell-' + version;
  if (!(await caches.keys()).includes(shellName)) return null;
  const hex = async buf => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), b => b.toString(16).padStart(2, '0')).join('');
  const verified = await Promise.all(hashes.map(async ([file, expected]) => {
    const res = await fetch(file + '?v=' + version, opts);
    if (!res.ok) throw Error('refresh failed: ' + file);
    const buf = await res.arrayBuffer();
    if (await hex(buf) !== expected) throw Error('refresh hash mismatch: ' + file);
    return [file, buf, res.headers.get('content-type') || 'application/octet-stream'];
  }));
  const home = await fetch('/app/?v=' + version, opts);
  if (!home.ok) return null;
  const homeText = await home.text();
  if (!homeText.includes('data-vault-shell="' + version + '"')) return null;
  const obs = await fetch('/app/observations.json?v=' + version, opts);
  if (!obs.ok) return null;
  const obsText = await obs.text();
  JSON.parse(obsText);
  return { shellName, verified, homeText, obsText };
}
async function writeVerifiedShell({ shellName, verified, homeText, obsText }) {
  const cache = await caches.open(shellName);
  const entries = [
    ...verified.map(([file, buf, type]) => [file, buf, type]),
    ['/app/', ((u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength))(new TextEncoder().encode(homeText)), 'text/html; charset=utf-8'],
    ['/app/observations.json', ((u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength))(new TextEncoder().encode(obsText)), 'application/json; charset=utf-8']
  ];
  const previous = [];
  for (const [file] of entries) {
    const old = await cache.match(file);
    previous.push([file, old ? await old.arrayBuffer() : null, old?.headers.get('content-type') || 'application/octet-stream']);
  }
  try {
    for (const [file, buf, type] of entries) await cache.put(file, new Response(buf, { status: 200, headers: { 'content-type': type } }));
  } catch (error) {
    // A write failed partway: put every earlier copy back so no mixed set is left to load.
    try {
      for (const [file, buf, type] of previous) {
        if (buf === null) await cache.delete(file);
        else await cache.put(file, new Response(buf, { status: 200, headers: { 'content-type': type } }));
      }
    } catch {
      // If even the restore fails, drop this saved shell so the mixed set cannot be loaded.
      try { await caches.delete(shellName); } catch { /* Nothing more can be done here. */ }
    }
    throw error;
  }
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
      refreshShellFromNetwork().catch(() => {}).finally(go);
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
    clearLoadTimer();
    const failErr = () => Error('Your Vault could not finish opening. Reload to try again.');
    try {
      // If ensure runs before start options exist, do not treat the module as set up.
      if (!startOptions) {
        if (pendingLocked || hasSealedVault() || readSealedState() !== 'none') installLoadGuard();
        loading = null;
        if (readSealedState() !== 'none') throw failErr();
        return mod;
      }
      if (!started) {
        started = true;
        // Keep the write block while an older cached collection-store.js starts.
        // That older store captures the guard wrapper, which passes writes through only
        // after the gate owner is released on unlock.
        await mod.startVaultSecurity(startOptions);
      }
      const sealedState = readSealedState();
      if (sealedState !== 'none' && !mod.isLocked()) {
        const mode = typeof mod.status === 'function' ? mod.status().mode : null;
        if (mode !== 'unlocked') throw failErr();
      }
      realModule = mod;
      for (const fn of listeners) mod.subscribe(fn);
      listeners.clear();
      watchLockState(mod);
      if (olderStoreLockProtectionActive(mod)) getWriteGuard().allowOlderStoreWrites?.();
      clearBootRetry();
      hideSecurityBootError();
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
