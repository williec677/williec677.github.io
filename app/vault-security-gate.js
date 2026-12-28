// Lightweight synchronous gate for Collector's Vault at-rest encryption.
// Avoids downloading collection-store.js and crypto.mjs on unencrypted cold visits while
// failing closed (isLocked() === true synchronously) whenever a sealed vault exists in storage.
const SEALED_KEY = 'mrtictoctalk:vault-sealed:v1';
export const DISABLE_KEY = 'mrtictoctalk:vault-disabling:v1';
const STAGING_KEY = 'mrtictoctalk:vault-sealed-staging:v1';

// A temporary prefix identifies a published bare array until readback.
// Before a writer reserializes it, transfer the acknowledgement to the marker.
export function wishlistReceipt(nonce) {
  return '\n' + nonce.replaceAll('-', '').split('').map(digit =>
    parseInt(digit, 16).toString(2).padStart(4, '0')).join('').replaceAll('0', ' ').replaceAll('1', '\t') + '\n';
}

// A writer holding the store lock can witness the previous destination
// even when the publishing tab no longer exists. Transfer that evidence
// before serializing a new revision or replacing a neutral placeholder.
export function witnessDestination(storage, name, previous, wishlist) {
  const text = storage.getItem(DISABLE_KEY);
  if (!text) return;
  let marker, revision;
  try {
    marker = JSON.parse(text);
    if (typeof marker?.nonce !== 'string' || !marker.nonce) return;
    if (!wishlist && previous != null) revision = JSON.parse(previous)?.revision;
  } catch { return; } // Unreadable bytes are never evidence.
  const bit = wishlist ? 2 : 1;
  if ((marker.cleaning & bit) && !(marker.cleaned & bit) &&
      (wishlist ? previous === '[]\n' : revision === 'vault-cleanup')) {
    marker.cleaned |= bit;
  } else {
    const intent = marker.intent;
    if (intent?.name !== name || !intent.vacant || intent.verified) return;
    if (previous == null) intent.independent = 1;
    else if (wishlist ? previous.startsWith(wishlistReceipt(marker.nonce)) :
        revision === marker.nonce) intent.verified = 1;
    else return;
  }
  storage.setItem(DISABLE_KEY, JSON.stringify(marker));
}

// Shared Collection handles can outlive an encryption session. Keep this
// boundary underneath the session hooks, including on plain startup.
const collectionKey = 'mrtictoctalk:collection:v1';
const journalKey = 'mrtictoctalk:app-import-journal:v1';
const boundaries = new WeakMap();
const boundary = Symbol.for('mrtictoctalk.collectionBoundary');
let recovering = false;

// Only synchronous journal operations need access to the unfiltered token.
export function withRollbackReceipt(operation) {
  const prior = recovering;
  recovering = true;
  try { return operation(); }
  finally { recovering = prior; }
}

function pendingReceipt(storage, text) {
  if (recovering || (!text?.startsWith('\n') && !text?.includes('"rollback"'))) return;
  try {
    const journal = JSON.parse(storage.getItem(journalKey));
    if (typeof journal?.rollbackToken !== 'string') return;
    if (text.startsWith(wishlistReceipt(journal.rollbackToken))) return journal;
    if (JSON.parse(text).held?.some(row =>
        row?.rollback === journal.rollbackToken && Object.keys(row).length === 1)) return journal;
  } catch { /* Do not infer publication from a damaged journal. */ }
}

export function collectionRead(storage, text) {
  if (recovering || !text?.includes('"rollback"')) return text;
  try {
    const data = JSON.parse(text);
    const token = pendingReceipt(storage, text)?.rollbackToken;
    // Orphans can outlive their journal. Only hide single-key legacy
    // tokens, never an owner's record with an additional property.
    const held = data.held.filter(row => !(typeof row?.rollback === 'string' &&
      Object.keys(row).length === 1 && (row.rollback === token ||
        /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(row.rollback))));
    if (held.length !== data.held.length) return JSON.stringify({ ...data, held });
  } catch { /* Keep unreadable records available for recovery. */ }
  return text;
}

export function witnessRollback(storage, previous) {
  const journal = pendingReceipt(storage, previous);
  if (journal && !journal.rollbackReceipt && !journal.rollbackRejected) {
    journal.rollbackReceipt = 1;
    storage.setItem(journalKey, JSON.stringify(journal));
  }
}

export function collectionBoundary(storage) {
  const proto = Object.getPrototypeOf(storage);
  if (!proto || proto === Object.prototype || !proto.getItem || !proto.setItem) return;
  if (boundaries.has(proto)) return boundaries.get(proto);
  if (proto.setItem[boundary]) return;
  const { getItem, setItem } = proto;
  proto.getItem = function (key) {
    const text = getItem.call(this, key);
    return key === collectionKey ? collectionRead(this, text) : text;
  };
  proto.setItem = function (key, value) {
    if (key === collectionKey) {
      const previous = getItem.call(this, key);
      witnessDestination(this, key, previous, false);
      witnessRollback(this, previous);
    }
    return setItem.call(this, key, value);
  };
  Object.defineProperty(proto.setItem, boundary, { value: true });
  const original = { getItem, setItem };
  boundaries.set(proto, original);
  return original;
}

try { if (globalThis.localStorage) collectionBoundary(localStorage); }
catch { /* Storage may be disabled on this origin. */ }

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
let watching = false;
const restoreGuards = [];
const changed = 'Vault protection changed in another tab. Reload and unlock before saving.';

function recheckProtection() {
  if (realModule?.status().enabled) return;
  if (!hasSealedVault()) { pendingLocked = false; return; }
  pendingLocked = true;
  if (realModule) {
    if (localStorage.getItem(SEALED_KEY)) location.reload();
  } else ensureVaultSecurity().catch(() => {});
}

// Storage events are queued. Guard the actual synchronous write even when
// the event has not fired and the encryption module has never been fetched.
function guard(proto, methods, applies) {
  if (!proto) return;
  for (const method of methods) {
    const original = proto[method];
    proto[method] = function (...args) {
      if (applies(this, args[0]) && hasSealedVault()) {
        recheckProtection();
        const status = document.getElementById('status');
        if (status) status.textContent = changed;
        throw Error(changed);
      }
      return original.apply(this, args);
    };
    restoreGuards.push(() => { proto[method] = original; });
  }
}

function watchProtection() {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  window.addEventListener('storage', event => {
    if (!event.key || event.key === SEALED_KEY || event.key === STAGING_KEY) recheckProtection();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) recheckProtection();
  });
  if (realModule) return;
  guard(globalThis.Storage?.prototype, ['setItem', 'removeItem', 'clear'], (store, key) =>
    store === localStorage && (key == null || String(key).startsWith('mrtictoctalk:')));
  guard(globalThis.IDBObjectStore?.prototype, ['put', 'add', 'delete', 'clear'], store =>
    store.name === 'photos' && store.transaction.db.name === 'mrtictoctalk-vault-photos');
}

const listeners = new Set();

export function isLocked() {
  return pendingLocked || (realModule ? realModule.isLocked() ||
    (!realModule.status().enabled && hasSealedVault()) : hasSealedVault());
}

export function subscribe(fn) {
  if (realModule) return realModule.subscribe(fn);
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function ensureVaultSecurity() {
  if (realModule) return Promise.resolve(realModule);
  loading ??= import('./collection-store.js').then(mod => {
    for (const restore of restoreGuards.splice(0)) restore();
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
  watchProtection();
  if (pendingLocked) {
    ensureVaultSecurity().catch(() => {});
  }
}

// Shared resource locks. Collection and Wishlist use these same Web Lock
// names and IndexedDB gate databases in the shared store. Never wait for
// an import while holding a data lock.
export const supportLock = work => vaultLock('mrtictoctalk:app-support:v1', work);
export const savePhoto = work => photoLock(async () => {
  await work();
  await realModule?.flush();
});
export const photoLock = work => vaultLock('mrtictoctalk-vault-photos', work);

export function vaultLock(name, work) {
  if (globalThis.navigator?.locks) return navigator.locks.request(name, async () => work());
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name + ':lock', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('gate');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('gate', 'readwrite');
      const gate = tx.objectStore('gate');
      db.close();
      let done = false;
      tx.onabort = () => reject(tx.error ?? Error('Vault storage is unavailable.'));
      // Keep this readwrite transaction alive across asynchronous crypto operations.
      const hold = () => { if (!done) gate.get('write').onsuccess = hold; };
      gate.get('write').onsuccess = () => {
        hold();
        Promise.resolve().then(work).then(resolve, reject).finally(() => { done = true; });
      };
    };
  });
}
