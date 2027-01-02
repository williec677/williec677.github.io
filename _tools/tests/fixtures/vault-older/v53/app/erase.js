// Permanently Erase All Data for Collector's Vault (/app/).
// Wipes every record the app can reach in this browser: current, legacy, recovery and
// conflicting records in localStorage, sessionStorage, Vault IndexedDB databases (owner photos
// and fallback lock databases) and CacheStorage, then unregisters the app service worker.
// The analytics opt-out choice is kept so erasing never turns analytics back on elsewhere on the site.
// Downloaded backup files outside the app, and low-level browser/OS flash storage reclamation,
// are outside app control.

import { isLocked } from './vault-security-gate.js';

export const OPT_OUT_KEY = 'mrtictoctalk:vault-analytics-optout';
export const KNOWN_KEYS = Object.freeze([
  'mrtictoctalk:collection:v1',
  'mrtictoctalk:collection:v1:legacy-backup',
  'mrtictoctalk:my-collection',
  'mrtictoctalk:/collector-vault/:v2',
  'mrtictoctalk:app-before-replace:v1',
  'mrtictoctalk:app-wishlist:v1',
  'mrtictoctalk:app-prefs:v1',
  'mrtictoctalk:app-value-history:v1',
  'mrtictoctalk:app-binders:v1',
  'mrtictoctalk:app-dismissed-ownership:v1',
  'mrtictoctalk:vault-extras:v1',
  'mrtictoctalk:recent-searches:v1'
]);
const VAULT_PREFIXES = ['mrtictoctalk:', 'mrtictoctalk.', 'mrtictoctalk-', 'mtt:'];
const PHOTO_DB = 'mrtictoctalk-vault-photos';
const KNOWN_LOCK_DBS = ['mrtictoctalk:collection:v1:lock', 'mrtictoctalk:/collector-vault/:v2:lock'];
// Photo recovery copies kept while an import is staged (Phase 1 journal).
const PHOTO_JOURNAL_DB = 'mrtictoctalk-vault-import-photos';
const ERASED_FLAG = 'vaultErased';

export const isVaultKey = key => typeof key === 'string' && key !== OPT_OUT_KEY &&
  VAULT_PREFIXES.some(prefix => key.startsWith(prefix));

function wipeWebStorage(storage) {
  const removed = [];
  if (!storage) return removed;
  const names = new Set(KNOWN_KEYS);
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (isVaultKey(key)) names.add(key);
  }
  for (const key of names) {
    if (key === OPT_OUT_KEY) continue;
    try { if (storage.getItem(key) !== null) removed.push(key); storage.removeItem(key); } catch { /* Reported by the verification pass. */ }
  }
  return removed;
}

// Connections this tab holds itself must be closed first, or this tab alone would block its own delete.
async function closeOwnConnections(env) {
  try { env.closeVaultConnections?.(); } catch { /* Deletion below still reports any block. */ }
  try {
    const photos = await import('../assets/js/vault-photos.js');
    photos.closePhotoDatabase?.();
  } catch { /* Photo module unavailable: no photo connection is held. */ }
}

export const DELETE_WAIT_MS = 3000;
const DELETE_ATTEMPTS = 2;

// Resolves only when the delete really finishes. A blocked request is given time (the blocking
// connection may close) and retried; if it is still blocked, or it errors, the result is a failure.
function deleteDatabaseOnce(idb, name, waitMs) {
  return new Promise(resolve => {
    let request;
    let settled = false;
    let blocked = false;
    let timer;
    const done = result => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    try { request = idb.deleteDatabase(name); } catch { done({ name, ok: false, error: true }); return; }
    timer = setTimeout(() => done({ name, ok: false, blocked, timedOut: true }), waitMs);
    request.onsuccess = () => done({ name, ok: true });
    request.onerror = () => done({ name, ok: false, error: true });
    // Blocked means another open connection still holds the database. Wait for onsuccess or the timeout.
    request.onblocked = () => { blocked = true; };
  });
}

async function deleteDatabase(idb, name, waitMs) {
  let result;
  for (let attempt = 0; attempt < DELETE_ATTEMPTS; attempt++) {
    result = await deleteDatabaseOnce(idb, name, waitMs);
    if (result.ok || result.error) break;
  }
  return result;
}

// Empty every object store first, so owner photos are gone even if deleting the database itself fails.
function clearDatabase(idb, name) {
  return new Promise(resolve => {
    let request;
    let existed = true;
    let settled = false;
    const done = ok => { if (!settled) { settled = true; resolve(ok); } };
    try { request = idb.open(name); } catch { done(false); return; }
    request.onupgradeneeded = () => { existed = false; };
    request.onerror = () => done(false);
    request.onblocked = () => done(false);
    request.onsuccess = () => {
      const db = request.result;
      if (settled) { db.close(); return; } // Opened late after a block: never keep a connection that blocks deletion.
      const finish = ok => {
        db.close();
        if (!existed) { try { idb.deleteDatabase(name); } catch { /* Nothing stored. */ } }
        done(ok);
      };
      const stores = [...db.objectStoreNames];
      if (!stores.length) { finish(true); return; }
      try {
        const tx = db.transaction(stores, 'readwrite');
        for (const store of stores) tx.objectStore(store).clear();
        tx.oncomplete = () => finish(true);
        tx.onerror = tx.onabort = () => finish(false);
      } catch { finish(false); }
    };
  });
}

// Counts records left in a database. Returns { ok: true, count } or, when the database cannot be
// opened or read, { ok: false, count: null, error }. An access error is never reported as 0 records.
export function countRecords(idb, name) {
  return new Promise(resolve => {
    let request;
    let existed = true;
    let settled = false;
    const done = result => { if (!settled) { settled = true; resolve(result); } };
    const fail = error => done({ ok: false, count: null, error });
    try { request = idb.open(name); } catch { fail('open'); return; }
    request.onupgradeneeded = () => { existed = false; };
    request.onerror = () => fail('open');
    request.onblocked = () => fail('blocked');
    request.onsuccess = () => {
      const db = request.result;
      if (settled) { db.close(); return; }
      if (!existed) { db.close(); try { idb.deleteDatabase(name); } catch {} done({ ok: true, count: 0 }); return; }
      const stores = [...db.objectStoreNames];
      if (!stores.length) { db.close(); done({ ok: true, count: 0 }); return; }
      try {
        const tx = db.transaction(stores, 'readonly');
        let total = 0;
        for (const store of stores) {
          const count = tx.objectStore(store).count();
          count.onsuccess = () => { total += count.result; };
          count.onerror = () => { try { db.close(); } catch {} fail('read'); };
        }
        tx.oncomplete = () => { db.close(); done({ ok: true, count: total }); };
        tx.onerror = tx.onabort = () => { db.close(); fail('read'); };
      } catch { db.close(); fail('read'); }
    };
  });
}

async function wipeIndexedDB(idb, env) {
  if (!idb) return [];
  const names = new Set([PHOTO_DB, PHOTO_JOURNAL_DB, ...KNOWN_LOCK_DBS]);
  if (typeof idb.databases === 'function') {
    try {
      for (const { name } of await idb.databases()) {
        if (typeof name === 'string' && (isVaultKey(name) || name === PHOTO_DB ||
            name.startsWith('mrtictoctalk') && name.endsWith(':lock'))) names.add(name);
      }
    } catch { /* Fall back to the known database names. */ }
  }
  const waitMs = Number.isFinite(env?.eraseDeleteWaitMs) && env.eraseDeleteWaitMs > 0 ? env.eraseDeleteWaitMs : DELETE_WAIT_MS;
  await closeOwnConnections(env);
  const results = [];
  for (const name of names) {
    const cleared = await clearDatabase(idb, name);
    await closeOwnConnections(env);
    const deleted = await deleteDatabase(idb, name, waitMs);
    const left = await countRecords(idb, name);
    // Erase is verified only when the database itself was deleted and a successful read confirms it is empty.
    const verifiedEmpty = left.ok === true && left.count === 0;
    const failure = !deleted.ok ? (deleted.blocked ? 'blocked' : 'error') : !verifiedEmpty ? 'unverified' : null;
    results.push({ name, ok: deleted.ok && verifiedEmpty, deleted: deleted.ok, cleared,
      left: left.ok ? left.count : null, verified: left.ok === true, failure });
  }
  return results;
}

async function wipeCaches(cacheStorage) {
  if (!cacheStorage?.keys) return [];
  const keys = await cacheStorage.keys();
  await Promise.all(keys.map(key => cacheStorage.delete(key)));
  return keys;
}

async function unregisterWorkers(container) {
  if (!container?.getRegistrations) return 0;
  const registrations = await container.getRegistrations();
  const ours = registrations.filter(registration => {
    const scope = registration.scope ?? '';
    return scope.includes('/app/') || [registration.active, registration.waiting, registration.installing]
      .some(worker => worker?.scriptURL?.includes('/app/sw.js'));
  });
  await Promise.all(ours.map(registration => registration.unregister()));
  return ours.length;
}

function remaining(env) {
  const left = [];
  for (const [label, storage] of [['localStorage', env.localStorage], ['sessionStorage', env.sessionStorage]]) {
    try {
      if (!storage) continue;
      for (const key of KNOWN_KEYS) if (storage.getItem(key) !== null) left.push(label + ':' + key);
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (isVaultKey(key) && !left.includes(label + ':' + key)) left.push(label + ':' + key);
      }
    } catch { /* Storage that cannot be read cannot hold readable records for the app. */ }
  }
  return left;
}

export async function permanentlyEraseAllData(env = globalThis) {
  const report = { localStorage: [], sessionStorage: [], databases: [], caches: [], workers: 0, remaining: [] };
  report.localStorage = wipeWebStorage(env.localStorage);
  try { env.sessionStorage?.clear(); } catch { /* Verified below when readable. */ }
  report.databases = await wipeIndexedDB(env.indexedDB, env);
  try { report.caches = await wipeCaches(env.caches); } catch { /* Cache storage may be unavailable. */ }
  try { report.workers = await unregisterWorkers(env.navigator?.serviceWorker); } catch { /* Optional. */ }
  // Second pass: another open tab may have written while the first pass ran.
  wipeWebStorage(env.localStorage);
  report.remaining = remaining(env);
  report.databasesBlocked = report.databases.filter(db => !db.ok).map(db => db.name);
  report.databaseFailures = report.databases.filter(db => !db.ok)
    .map(db => ({ name: db.name, failure: db.failure, recordsLeft: db.left }));
  try {
    if (env.caches?.keys) report.cachesLeft = await env.caches.keys();
  } catch { report.cachesLeft = []; }
  report.complete = report.remaining.length === 0 && report.databasesBlocked.length === 0 &&
    (report.cachesLeft ?? []).length === 0;
  report.ok = report.complete;
  return report;
}

export function eraseFailureMessage(report) {
  const failures = report?.databaseFailures ?? [];
  const parts = [];
  const named = kind => failures.filter(item => item.failure === kind).map(item => item.name);
  const blocked = named('blocked');
  const errored = named('error');
  const unverified = named('unverified');
  if (blocked.length) parts.push('the Vault database ' + blocked.join(', ') + ' could not be deleted because it is still open');
  if (errored.length) parts.push('the Vault database ' + errored.join(', ') + ' could not be deleted because the browser reported an error');
  if (unverified.length) parts.push('the Vault database ' + unverified.join(', ') + ' could not be checked to confirm it is empty');
  if ((report?.remaining ?? []).length) parts.push('some saved Vault records are still stored');
  if ((report?.cachesLeft ?? []).length) parts.push('some saved Vault offline files are still stored');
  const detail = parts.length ? ': ' + parts.join('; ') : '';
  return 'Erase did not finish' + detail + '. Nothing was marked as erased. Close every other Collector\'s Vault tab or window, then try again.';
}

export function setupErase({ status } = {}) {
  const byId = id => document.getElementById(id);
  const open = byId('erase-all');
  const dialog = byId('erase-dialog');
  if (!open || !dialog) return;
  const stepOne = byId('erase-step-one');
  const stepTwo = byId('erase-step-two');
  const input = byId('erase-confirm-text');
  const confirmButton = byId('erase-confirm');
  const feedback = byId('erase-dialog-feedback');
  const pageFeedback = byId('erase-feedback');
  let erasing = false;

  const reset = () => {
    stepOne.hidden = false;
    stepTwo.hidden = true;
    input.value = '';
    confirmButton.disabled = true;
    feedback.textContent = '';
  };
  const close = () => { if (!erasing) dialog.close(); };
  open.addEventListener('click', () => { if (isLocked()) { if (pageFeedback) pageFeedback.textContent = 'Your Vault is locked. Unlock or reload before erasing.'; return; } reset(); dialog.showModal(); byId('erase-cancel').focus(); });
  byId('erase-continue').addEventListener('click', () => {
    stepOne.hidden = true;
    stepTwo.hidden = false;
    input.focus();
  });
  byId('erase-cancel').addEventListener('click', close);
  byId('erase-cancel-two').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { if (erasing) event.preventDefault(); });
  dialog.addEventListener('close', reset);
  input.addEventListener('input', () => { confirmButton.disabled = input.value.trim().toUpperCase() !== 'ERASE'; });

  confirmButton.addEventListener('click', async () => {
    if (isLocked()) { feedback.textContent = 'Your Vault is locked. Unlock or reload before erasing.'; return; }
    if (erasing || input.value.trim().toUpperCase() !== 'ERASE') return;
    erasing = true;
    confirmButton.disabled = true;
    feedback.textContent = 'Erasing all Vault data on this device…';
    let report;
    try { report = await permanentlyEraseAllData(); }
    catch (error) {
      erasing = false;
      feedback.textContent = 'Some data could not be erased: ' + (error?.message ?? 'unknown error') + '. Close other Vault tabs and try again.';
      return;
    }
    if (!report.complete) {
      erasing = false;
      feedback.textContent = eraseFailureMessage(report);
      return;
    }
    try { sessionStorage.setItem(ERASED_FLAG, '1'); } catch { /* The reload still shows an empty Vault. */ }
    window.dispatchEvent(new Event('vault-erased'));
    location.replace(location.pathname);
  });

  // Show the result once, after the clean reload. The flag holds no personal data.
  try {
    if (sessionStorage.getItem(ERASED_FLAG) === '1') {
      sessionStorage.removeItem(ERASED_FLAG);
      const text = 'All Collector\'s Vault data on this device was permanently erased. Downloaded backup files outside the app were not changed.';
      if (pageFeedback) pageFeedback.textContent = text;
      status?.(text);
    }
  } catch { /* Optional notice. */ }
}
