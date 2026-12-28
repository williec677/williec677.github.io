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

// A compensated partial input must stay distinguishable from a user
// edit back to the same bytes until the marker acknowledges its restore.
export const compensationPrefix = nonce => '\t' + wishlistReceipt(nonce);

// An independent Wishlist start must be distinguishable from a legacy
// serializer even if the tab stops inside setItem, before acknowledgement.
export const independentPrefix = nonce => ' ' + wishlistReceipt(nonce);

// Synchronous equality index for the shared storage boundary. Never
// persist the plaintext predecessor in the disable marker. This is only
// for matching rows against the authenticated output, not authentication.
export function rowIndex(nonce, row) {
  const text = nonce + JSON.stringify(row, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value) ?
      Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  let a = 0, b = 0;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b ^ text.charCodeAt(i), 2246822519);
  }
  return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
}

// A writer holding the store lock can witness the previous destination
// even when the publishing tab no longer exists. Transfer that evidence
// before serializing a new revision or replacing a neutral placeholder.
export function witnessDestination(storage, name, previous, wishlist, next) {
  const text = storage.getItem(DISABLE_KEY);
  if (!text) return;
  let marker, revision;
  try {
    marker = JSON.parse(text);
    if (typeof marker?.nonce !== 'string' || !marker.nonce) return;
    if (!wishlist && previous != null) revision = JSON.parse(previous)?.revision;
  } catch { return; } // Unreadable bytes are never evidence.
  const bit = wishlist ? 2 : 1;
  const rows = text => wishlist ? JSON.parse(text) : JSON.parse(text).watches;
  const intent = marker.intent;
  const pending = intent?.name === name && intent.vacant && !intent.verified;
  if (previous != null && ((marker.undone & bit) || (pending && !((marker.undo | marker.cleaning) & bit) &&
      !(wishlist ? previous.startsWith(wishlistReceipt(marker.nonce)) : revision === marker.nonce)))) {
    const prior = rows(previous);
    if (!Array.isArray(prior)) return;
    // An unacknowledged first add may be retried with a fresh ID.
    // Refuse only that identical insertion into the pending handoff.
    if (pending && intent.independent === 0 && prior.length === 1 && next) {
      const after = rows(next);
      const added = after.find(row => row.id !== prior[0].id);
      if (after.length === 2 && added && after.some(row => row.id === prior[0].id) &&
          rowIndex(marker.nonce, { ...added, id: prior[0].id }) === rowIndex(marker.nonce, prior[0])) {
        throw Error('This watch is already saved. Check your saved watches before trying again.');
      }
    }
    if (pending && wishlist && previous.startsWith(independentPrefix(marker.nonce))) intent.independent = 1;
    const seen = new Set(marker.seen?.[bit]);
    for (const row of prior) seen.add(rowIndex(marker.nonce, row));
    (marker.seen ??= {})[bit] = [...seen];
  } else if ((marker.undo & bit) && !(marker.undone & bit) &&
      (previous == null || previous.startsWith(compensationPrefix(marker.nonce)))) {
    marker.undone |= bit;
  } else if ((marker.cleaning & bit) && !(marker.cleaned & bit)) {
    // A writer which still sees the originals cancels the pending
    // cleanup. Only a neutral predecessor proves an independent start.
    if (wishlist ? previous === '[]\n' : revision === 'vault-cleanup') marker.cleaned |= bit;
    else marker.cleaning &= ~bit;
  } else {
    if (!pending) return;
    if (previous == null) {
      // Vacancy alone is not a write. Commit this reserved bit only once
      // setItem has returned and only for the same pending handoff.
      const acknowledge = () => {
        try {
          if (storage.getItem(DISABLE_KEY) !== text) return;
          intent.independent = 1;
          storage.setItem(DISABLE_KEY, JSON.stringify(marker));
        } catch { /* The destination succeeded. Recovery accepts an unacknowledged start. */ }
      };
      if (wishlist) acknowledge.prefix = independentPrefix(marker.nonce);
      return acknowledge;
    }
    if (wishlist ? previous.startsWith(wishlistReceipt(marker.nonce)) :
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
  if (!recovering && previous && !previous.startsWith('\n') && !previous.includes('"rollback"')) {
    // Record a writer replacing the exact prepublication revision. Even
    // a subsequent restore of matching fields cannot prove publication.
    let pending;
    try { pending = JSON.parse(storage.getItem(journalKey)); }
    catch { return; } // An unreadable journal cannot attest to a revision.
    if (pending?.rollbackToken && !pending.rollbackReceipt && !pending.published &&
        pending.rollbackServices?.inputRevision && JSON.parse(previous).revision === pending.rollbackServices.inputRevision) {
      pending.rollbackRejected = 1;
      storage.setItem(journalKey, JSON.stringify(pending));
    }
  }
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
    let acknowledge;
    if (key === collectionKey) {
      const previous = getItem.call(this, key);
      acknowledge = witnessDestination(this, key, previous, false, value);
      witnessRollback(this, previous);
    }
    const result = setItem.call(this, key, value);
    acknowledge?.();
    return result;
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
