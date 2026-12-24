// Permanently Erase All Data for Collector's Vault (/app/).
// Wipes every record the app can reach in this browser: current, legacy, recovery and
// conflicting records in localStorage, sessionStorage, Vault IndexedDB databases (owner photos
// and fallback lock databases) and CacheStorage, then unregisters the app service worker.
// The analytics opt-out choice is kept so erasing never turns analytics back on elsewhere on the site.
// Downloaded backup files outside the app, and low-level browser/OS flash storage reclamation,
// are outside app control.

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

function deleteDatabase(idb, name) {
  return new Promise(resolve => {
    let request;
    try { request = idb.deleteDatabase(name); } catch { resolve({ name, ok: false }); return; }
    const timer = setTimeout(() => resolve({ name, ok: false, blocked: true }), 8000);
    request.onsuccess = () => { clearTimeout(timer); resolve({ name, ok: true }); };
    request.onerror = () => { clearTimeout(timer); resolve({ name, ok: false }); };
    // Blocked means another open connection holds it; it is deleted once that connection closes.
    request.onblocked = () => { clearTimeout(timer); resolve({ name, ok: false, blocked: true }); };
  });
}

// Empty every object store first, so owner photos are gone even while another open
// connection (this page keeps its photo database open) blocks deleting the database itself.
function clearDatabase(idb, name) {
  return new Promise(resolve => {
    let request;
    let existed = true;
    try { request = idb.open(name); } catch { resolve(false); return; }
    request.onupgradeneeded = () => { existed = false; };
    request.onerror = () => resolve(false);
    request.onblocked = () => resolve(false);
    request.onsuccess = () => {
      const db = request.result;
      const stores = [...db.objectStoreNames];
      const finish = ok => {
        db.close();
        if (!existed) { try { idb.deleteDatabase(name); } catch { /* Nothing stored. */ } }
        resolve(ok);
      };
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

function countRecords(idb, name) {
  return new Promise(resolve => {
    let request;
    let existed = true;
    try { request = idb.open(name); } catch { resolve(0); return; }
    request.onupgradeneeded = () => { existed = false; };
    request.onerror = () => resolve(0);
    request.onsuccess = () => {
      const db = request.result;
      if (!existed) { db.close(); try { idb.deleteDatabase(name); } catch {} resolve(0); return; }
      const stores = [...db.objectStoreNames];
      if (!stores.length) { db.close(); resolve(0); return; }
      try {
        const tx = db.transaction(stores, 'readonly');
        let total = 0;
        for (const store of stores) {
          const count = tx.objectStore(store).count();
          count.onsuccess = () => { total += count.result; };
        }
        tx.oncomplete = () => { db.close(); resolve(total); };
        tx.onerror = tx.onabort = () => { db.close(); resolve(0); };
      } catch { db.close(); resolve(0); }
    };
  });
}

async function wipeIndexedDB(idb) {
  if (!idb) return [];
  const names = new Set([PHOTO_DB, ...KNOWN_LOCK_DBS]);
  if (typeof idb.databases === 'function') {
    try {
      for (const { name } of await idb.databases()) {
        if (typeof name === 'string' && (isVaultKey(name) || name === PHOTO_DB ||
            name.startsWith('mrtictoctalk') && name.endsWith(':lock'))) names.add(name);
      }
    } catch { /* Fall back to the known database names. */ }
  }
  const results = [];
  for (const name of names) {
    const cleared = await clearDatabase(idb, name);
    const deleted = await deleteDatabase(idb, name);
    const left = await countRecords(idb, name);
    // A blocked delete is acceptable only when every store was emptied.
    results.push({ name, ok: cleared && left === 0, deleted: deleted.ok, left });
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
  report.databases = await wipeIndexedDB(env.indexedDB);
  try { report.caches = await wipeCaches(env.caches); } catch { /* Cache storage may be unavailable. */ }
  try { report.workers = await unregisterWorkers(env.navigator?.serviceWorker); } catch { /* Optional. */ }
  // Second pass: another open tab may have written while the first pass ran.
  wipeWebStorage(env.localStorage);
  report.remaining = remaining(env);
  report.databasesBlocked = report.databases.filter(db => !db.ok).map(db => db.name);
  try {
    if (env.caches?.keys) report.cachesLeft = await env.caches.keys();
  } catch { report.cachesLeft = []; }
  report.complete = report.remaining.length === 0 && report.databasesBlocked.length === 0 &&
    (report.cachesLeft ?? []).length === 0;
  return report;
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
  open.addEventListener('click', () => { reset(); dialog.showModal(); byId('erase-cancel').focus(); });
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
      feedback.textContent = 'Some data could not be erased. Close other Collector\'s Vault tabs or windows, then try again.';
      return;
    }
    try { sessionStorage.setItem(ERASED_FLAG, '1'); } catch { /* The reload still shows an empty Vault. */ }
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
