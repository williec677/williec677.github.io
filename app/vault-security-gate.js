// Lightweight synchronous gate for Collector's Vault at-rest encryption.
// Avoids downloading collection-store.js and crypto.mjs on unencrypted cold visits while
// failing closed (isLocked() === true synchronously) whenever a sealed vault exists in storage.
const SEALED_KEY = 'mrtictoctalk:vault-sealed:v1';
const STAGING_KEY = 'mrtictoctalk:vault-sealed-staging:v1';

function hasSealedVault() {
  try {
    return Boolean(localStorage.getItem(SEALED_KEY) || localStorage.getItem(STAGING_KEY));
  } catch {
    return false;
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
