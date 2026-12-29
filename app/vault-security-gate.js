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
    realModule = mod;
    for (const fn of listeners) mod.subscribe(fn);
    listeners.clear();
    if (startOptions && !started) {
      started = true;
      mod.startVaultSecurity(startOptions);
    }
    pendingLocked = false;
    return mod;
  }).catch(err => { loading = null; throw err; });
  return loading;
}

export function startVaultSecurity(options) {
  startOptions = options;
  if (pendingLocked) {
    ensureVaultSecurity().catch(() => {});
  }
}

export const CHANGE_SEQ_KEY = 'mrtictoctalk:app-change-seq:v1';

export function readChangeSeq(storage = globalThis.localStorage) {
  try {
    const num = Number(storage?.getItem?.(CHANGE_SEQ_KEY));
    return Number.isSafeInteger(num) && num >= 0 ? num : 0;
  } catch { return 0; }
}

export function bumpChangeSeq(storage = globalThis.localStorage) {
  try {
    if (!storage?.setItem) return 0;
    const next = readChangeSeq(storage) + 1;
    storage.setItem(CHANGE_SEQ_KEY, String(next));
    return next;
  } catch { return 0; }
}

export function trackPhotoStore(store, storage = globalThis.localStorage) {
  if (!store || store._tracksChangeSeq) return store;
  for (const method of ['set', 'remove']) {
    if (typeof store[method] !== 'function') continue;
    const original = store[method].bind(store);
    store[method] = async (...args) => {
      const result = await original(...args);
      bumpChangeSeq(storage);
      return result;
    };
  }
  store._tracksChangeSeq = true;
  return store;
}
