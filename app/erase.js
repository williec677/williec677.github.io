// vault-app-file-version:56
import { runExclusive } from './vault-exclusive.js';
import * as backupMod from './backup.js';
const buildBundle = (...args) => backupMod.buildBundle(...args);
const hasSessionBackup = (...args) => Boolean(backupMod.hasSessionBackup?.(...args));
const vaultIsEmpty = (...args) => backupMod.vaultIsEmpty(...args);
const verifyBackupFileForErase = (...args) => backupMod.verifyBackupFileForErase(...args);
const vaultStillMatchesBackup = (...args) => backupMod.vaultStillMatchesBackup(...args);
import { status as vaultStatus } from './collection-store.js';
import { isLocked } from './vault-security-gate.js';
import { readChangeToken, vaultHasData } from './vault-backup-token.js';
import { readArchive } from './vault-organize.mjs';
// Permanently Erase All Data for Collector's Vault (/app/).
// Wipes every record the app can reach in this browser: current, legacy, recovery and
// conflicting records in localStorage, sessionStorage, Vault IndexedDB databases (owner photos
// and fallback lock databases) and CacheStorage, then unregisters the app service worker.
// The analytics opt-out choice is kept so erasing never turns analytics back on elsewhere on the site.
// Downloaded backup files outside the app, and low-level browser/OS flash storage reclamation,
// are outside app control.

export const OPT_OUT_KEY = 'mrtictoctalk:vault-analytics-optout';
export const ERASE_PENDING_KEY = 'mrtictoctalk:app-erase-pending:v1';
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

export const isVaultKey = key => typeof key === 'string' && key !== OPT_OUT_KEY && key !== ERASE_PENDING_KEY &&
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
  // Removing other Vault keys can recreate the backup tracking record. Remove it last.
  try { storage.removeItem('mrtictoctalk:bt:v1'); } catch { /* Reported by the verification pass. */ }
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
  try { env.localStorage?.setItem(ERASE_PENDING_KEY, '1'); } catch { /* Storage may be read-only. */ }
  report.localStorage = wipeWebStorage(env.localStorage);
  // sessionStorage.clear() can throw after the encryption module loads, so remove session keys one by one.
  try {
    const session = env.sessionStorage;
    if (session) {
      const keys = [];
      for (let i = 0; i < session.length; i++) keys.push(session.key(i));
      for (const key of keys) session.removeItem(key);
    }
  } catch { /* Verified below when readable. */ }
  const leftAfterFirstPass = new Set(remaining(env));
  report.databases = await wipeIndexedDB(env.indexedDB, env);
  try { report.caches = await wipeCaches(env.caches); } catch { /* Cache storage may be unavailable. */ }
  try { report.workers = await unregisterWorkers(env.navigator?.serviceWorker); } catch { /* Optional. */ }
  // Check whether another tab (for example an older cached public page that does not take the
  // shared Vault lock) wrote Vault data while IndexedDB or caches were being cleared. Never
  // silently delete that new data; report it so the person sees that Erase All did not finish.
  // Clearing IndexedDB object stores can recreate this tab's own backup tracking token. Remove only
  // that token, never Vault data keys, so a concurrent write from an older cached public page is
  // detected and kept rather than silently deleted.
  try { env.localStorage?.removeItem('mrtictoctalk:bt:v1'); } catch { /* Reported below. */ }
  report.concurrentWrite = remaining(env).filter(item => !leftAfterFirstPass.has(item));
  if (env.indexedDB && report.databases.length) {
    for (const item of report.databases) {
      if (!item.ok) continue;
      const recheck = await countRecords(env.indexedDB, item.name);
      if (recheck.ok !== true || recheck.count !== 0) {
        item.ok = false;
        item.verified = recheck.ok === true;
        item.left = recheck.ok ? recheck.count : null;
        item.failure = 'unverified';
      }
    }
  }
  report.remaining = remaining(env);
  report.databasesBlocked = report.databases.filter(db => !db.ok).map(db => db.name);
  report.databaseFailures = report.databases.filter(db => !db.ok)
    .map(db => ({ name: db.name, failure: db.failure, recordsLeft: db.left }));
  try {
    if (env.caches?.keys) report.cachesLeft = await env.caches.keys();
  } catch { report.cachesLeft = []; }
  report.complete = report.remaining.length === 0 && report.databasesBlocked.length === 0 &&
    (report.cachesLeft ?? []).length === 0;
  if (report.complete) {
    try { env.localStorage?.removeItem(ERASE_PENDING_KEY); } catch { /* Best effort. */ }
  }
  report.ok = report.complete;
  return report;
}

// Boot-time resume after an Erase All that did not finish (for example the browser closed between
// clearing localStorage and deleting the photo database). It only removes orphaned photo databases,
// only while holding the exclusive Vault lock, and only when no Vault data is in localStorage.
// If any Vault data exists (a watch added later, a Wishlist, extras, binders, a sealed Vault, a
// recovery copy), nothing is deleted and the marker is cleared. If the lock is not available, nothing
// is deleted and the marker stays for the next open. Never throws.
const RESUME_DATA_KEYS = [
  'mrtictoctalk:vault-sealed:v1', 'mrtictoctalk:vault-sealed-staging:v1',
  'mrtictoctalk:collection:v1', 'mrtictoctalk:collection:v1:legacy-backup', 'mrtictoctalk:my-collection',
  'mrtictoctalk:/collector-vault/:v2', 'mrtictoctalk:app-before-replace:v1', 'mrtictoctalk:app-wishlist:v1',
  'mrtictoctalk:app-binders:v1', 'mrtictoctalk:app-value-history:v1', 'mrtictoctalk:vault-extras:v1',
  'mrtictoctalk:app-dismissed-ownership:v1', 'mrtictoctalk:app-import-journal:v1'
];
function resumeHasVaultData(storage) {
  // Fails safe: unreadable storage counts as data present.
  try {
    for (const key of RESUME_DATA_KEYS) if (storage.getItem(key) !== null) return true;
    for (let i = 0; i < storage.length; i++) {
      if (storage.key(i)?.startsWith('mrtictoctalk:/collector-vault/:v1:')) return true;
    }
    const prefsRaw = storage.getItem('mrtictoctalk:app-prefs:v1');
    if (prefsRaw !== null && Object.keys(readArchive(JSON.parse(prefsRaw))).length) return true;
    return false;
  } catch { return true; }
}

// The boot write block is already in place while an interrupted erase resumes. The resume cleanup is
// the Vault's own work, so it calls the browser methods underneath the guard. Outside callers still
// go through the guard and stay blocked.
function underneathGuard(fn) {
  let cur = fn;
  while (typeof cur === 'function') {
    if (cur.__vaultLoadGuard && cur.__vaultLoadGuardOrig) cur = cur.__vaultLoadGuardOrig;
    else if (cur.__vaultChangeTrackingOrig) cur = cur.__vaultChangeTrackingOrig;
    else break;
  }
  return cur;
}
function internalResumeEnv(env) {
  const storage = env.localStorage;
  const idb = env.indexedDB;
  let ownStorage = storage;
  let ownIdb = idb;
  try {
    if (storage) {
      const proto = Object.getPrototypeOf(storage);
      const remove = underneathGuard(proto.removeItem);
      ownStorage = typeof remove !== 'function' ? storage : new Proxy(storage, { get(target, prop) {
        if (prop === 'removeItem') return key => remove.call(target, key);
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    }
  } catch { ownStorage = storage; }
  try {
    if (idb) {
      const del = underneathGuard(Object.getPrototypeOf(idb).deleteDatabase);
      ownIdb = typeof del !== 'function' ? idb : new Proxy(idb, { get(target, prop) {
        if (prop === 'deleteDatabase') return (...args) => del.apply(target, args);
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    }
  } catch { ownIdb = idb; }
  return { ...env, localStorage: ownStorage, indexedDB: ownIdb, closeVaultConnections: env.closeVaultConnections?.bind?.(env) };
}

export async function resumeInterruptedErase(env = globalThis) {
  env = internalResumeEnv(env);
  const storage = env.localStorage;
  try {
    if (!storage || storage.getItem(ERASE_PENDING_KEY) !== '1') return { resumed: false };
    const { runExclusive } = await import('./vault-exclusive.js');
    return await runExclusive('recover', async () => {
      if (storage.getItem(ERASE_PENDING_KEY) !== '1') return { resumed: false };
      if (resumeHasVaultData(storage)) {
        storage.removeItem(ERASE_PENDING_KEY);
        return { resumed: true, cleaned: false, keptData: true };
      }
      const idb = env.indexedDB;
      if (idb) {
        const waitMs = Number.isFinite(env?.eraseDeleteWaitMs) && env.eraseDeleteWaitMs > 0 ? env.eraseDeleteWaitMs : DELETE_WAIT_MS;
        for (const name of [PHOTO_DB, PHOTO_JOURNAL_DB]) {
          // Check again right before each delete.
          if (resumeHasVaultData(storage)) {
            storage.removeItem(ERASE_PENDING_KEY);
            return { resumed: true, cleaned: false, keptData: true };
          }
          await closeOwnConnections(env);
          const deleted = await deleteDatabase(idb, name, waitMs);
          const left = await countRecords(idb, name);
          if (!deleted.ok || left.ok !== true || left.count !== 0) return { resumed: true, cleaned: false };
        }
      }
      if (resumeHasVaultData(storage)) return { resumed: true, cleaned: true, keptData: true };
      storage.removeItem(ERASE_PENDING_KEY);
      return { resumed: true, cleaned: true };
    });
  } catch {
    // Lock unavailable or cleanup failed: leave the marker for the next open. Boot continues.
    return { resumed: false, deferred: true };
  }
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
  if ((report?.concurrentWrite ?? []).length) parts.push('another tab saved Vault data while Erase All was running (that new data was kept)');
  else if ((report?.remaining ?? []).length) parts.push('some saved Vault records are still stored');
  if ((report?.cachesLeft ?? []).length) parts.push('some saved Vault offline files are still stored');
  const detail = parts.length ? ': ' + parts.join('; ') : '';
  return 'Erase did not finish' + detail + '. Nothing was marked as erased. Close every other Collector\'s Vault tab or window, then try again.';
}

export function setupErase({ db, latestPhotos, status } = {}) {
  const byId = id => document.getElementById(id);
  const open = byId('erase-all');
  const dialog = byId('erase-dialog');
  if (!open || !dialog) return;
  const stepOne = byId('erase-step-one');
  const stepTwo = byId('erase-step-two');
  const continueButton = byId('erase-continue');
  const backupGate = byId('erase-backup-gate');
  const backupFile = byId('erase-backup-file');
  const verifyButton = byId('erase-verify-button');
  const verifyStatus = byId('erase-verify-status');
  const withoutBackup = byId('erase-without-backup');
  const noBackupWarning = byId('erase-no-backup-warning');
  const input = byId('erase-confirm-text');
  const confirmButton = byId('erase-confirm');
  const feedback = byId('erase-dialog-feedback');
  const pageFeedback = byId('erase-feedback');
  let erasing = false;
  let vaultWasEmpty = true;
  let verifiedToken = null;
  let verifiedBundle = null;
  let skipBackup = false;

  const isEmptyNow = async () => {
    if (!db || !latestPhotos) return true;
    try {
      if (vaultStatus().locked) return false;
      return vaultIsEmpty(await buildBundle({ db, latestPhotos }));
    } catch { return false; }
  };

  const reset = () => {
    stepOne.hidden = false;
    stepTwo.hidden = true;
    if (backupGate) backupGate.hidden = true;
    if (backupFile) backupFile.value = '';
    const checkFileReset = byId('backup-check-file');
    if (checkFileReset) checkFileReset.value = '';
    const checkPreviewReset = byId('backup-check-preview');
    if (checkPreviewReset) checkPreviewReset.replaceChildren();
    if (verifyStatus) verifyStatus.textContent = '';
    if (noBackupWarning) noBackupWarning.hidden = true;
    continueButton.disabled = false;
    input.value = '';
    confirmButton.disabled = true;
    feedback.textContent = '';
    verifiedToken = null;
    verifiedBundle = null;
    skipBackup = false;
  };
  const close = () => { if (!erasing) dialog.close(); };

  open.addEventListener('click', async () => {
    if (isLocked()) { if (pageFeedback) pageFeedback.textContent = 'Your Vault is locked. Unlock or reload before erasing.'; return; }
    reset();
    vaultWasEmpty = await isEmptyNow();
    if (!vaultWasEmpty && backupGate) {
      backupGate.hidden = false;
      continueButton.disabled = true;
      if (verifyStatus) {
        verifyStatus.textContent = hasSessionBackup()
          ? 'Choose the Full Vault backup you saved in this session to verify it before erasing.'
          : 'Save a Full Vault backup in this session first, then choose that saved file below to verify it before erasing.';
      }
    }
    dialog.showModal();
    byId('erase-cancel').focus();
  });

  const runVerify = async () => {
    if (erasing || !backupFile) return;
    verifiedToken = null;
    verifiedBundle = null;
    continueButton.disabled = true;
    const chosen = backupFile.files[0];
    if (!chosen) {
      if (verifyStatus) verifyStatus.textContent = 'Choose the Full Vault backup file you saved.';
      return;
    }
    if (verifyButton) verifyButton.disabled = true;
    if (verifyStatus) verifyStatus.textContent = 'Checking your backup file…';
    try {
      const result = await verifyBackupFileForErase(chosen, { db, latestPhotos });
      if (verifyStatus) verifyStatus.textContent = result.message;
      if (result.ok) {
        verifiedToken = result.changeToken;
        verifiedBundle = result.bundle ?? null;
        continueButton.disabled = false;
      }
    } catch (error) {
      if (verifyStatus) verifyStatus.textContent = error?.message ?? 'This backup could not be verified.';
    } finally {
      if (verifyButton) verifyButton.disabled = false;
    }
  };
  if (backupFile) backupFile.addEventListener('change', runVerify);
  if (verifyButton && backupFile) verifyButton.addEventListener('click', runVerify);

  // Audit 5 test 12: check a backup file without changing anything, before any erase step.
  const checkFile = byId('backup-check-file');
  const checkButton = byId('backup-check-button');
  const checkPreview = byId('backup-check-preview');
  const runCheck = async () => {
    if (erasing || !checkPreview) return;
    checkPreview.replaceChildren();
    const chosen = checkFile?.files?.[0];
    if (!chosen) { checkPreview.textContent = 'Choose a backup file to check first.'; return; }
    if (checkButton) checkButton.disabled = true;
    checkPreview.textContent = 'Checking your backup file…';
    try {
      const result = await backupMod.previewBackupFile(chosen, { db, latestPhotos });
      checkPreview.replaceChildren();
      for (const line of result.lines ?? [result.message]) {
        const p = document.createElement('p');
        p.textContent = line;
        checkPreview.append(p);
      }
    } catch (error) {
      checkPreview.textContent = (error?.message ?? 'This backup could not be checked.') ;
    } finally {
      if (checkButton) checkButton.disabled = false;
    }
  };
  if (checkButton && checkFile) checkButton.addEventListener('click', runCheck);

  const snapshotPrivateStorage = () => {
    const snap = new Map();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) snap.set(key, localStorage.getItem(key));
      }
    } catch { return null; }
    return snap;
  };
  const privateStorageChanged = before => {
    if (!before) return true;
    try {
      const seen = new Set();
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        seen.add(key);
        if (!before.has(key) || before.get(key) !== localStorage.getItem(key)) return true;
      }
      for (const key of before.keys()) if (!seen.has(key)) return true;
    } catch { return true; }
    return false;
  };
  const OUT_OF_DATE = 'Your Vault changed after verification, or no longer matches the backup. Nothing was erased. Save a new Full Vault backup and verify it before erasing.';
  const backupOutOfDate = async () => {
    if (skipBackup) return false;
    // A Vault that was empty when the dialog opened needs no backup, unless data has appeared since.
    if (vaultWasEmpty && await isEmptyNow()) return false;
    return verifiedToken === null || verifiedToken !== readChangeToken() || !(await vaultStillMatchesBackup(verifiedBundle, { db, latestPhotos }));
  };
  const showOutOfDate = () => {
    verifiedToken = null;
    verifiedBundle = null;
    vaultWasEmpty = false;
    if (backupGate) backupGate.hidden = false;
    stepOne.hidden = false;
    stepTwo.hidden = true;
    continueButton.disabled = true;
    if (verifyStatus) verifyStatus.textContent = OUT_OF_DATE;
    feedback.textContent = OUT_OF_DATE;
  };

  continueButton.addEventListener('click', async () => {
    if (!vaultWasEmpty && (verifiedToken === null || verifiedToken !== readChangeToken() || !(await vaultStillMatchesBackup(verifiedBundle, { db, latestPhotos })))) {
      showOutOfDate();
      return;
    }
    skipBackup = false;
    if (noBackupWarning) noBackupWarning.hidden = true;
    stepOne.hidden = true;
    stepTwo.hidden = false;
    input.focus();
  });

  if (withoutBackup) {
    withoutBackup.addEventListener('click', () => {
      skipBackup = true;
      if (noBackupWarning) noBackupWarning.hidden = false;
      stepOne.hidden = true;
      stepTwo.hidden = false;
      input.focus();
    });
  }

  byId('erase-cancel').addEventListener('click', close);
  byId('erase-cancel-two').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { if (erasing) event.preventDefault(); });
  dialog.addEventListener('close', reset);
  input.addEventListener('input', () => { confirmButton.disabled = input.value.trim().toUpperCase() !== 'ERASE'; });

  confirmButton.addEventListener('click', async () => {
    if (isLocked()) { feedback.textContent = 'Your Vault is locked. Unlock or reload before erasing.'; return; }
    if (erasing || input.value.trim().toUpperCase() !== 'ERASE') return;
    // Block a second click before the first await, so a double click cannot start two erase runs.
    erasing = true;
    confirmButton.disabled = true;
    let outOfDate;
    try {
      outOfDate = await backupOutOfDate();
    } catch (error) {
      erasing = false;
      confirmButton.disabled = input.value.trim().toUpperCase() !== 'ERASE';
      feedback.textContent = 'Could not verify your backup, so nothing was erased: ' + (error?.message ?? 'unknown error') + '. Close other Vault tabs and try again.';
      return;
    }
    if (outOfDate) {
      erasing = false;
      confirmButton.disabled = input.value.trim().toUpperCase() !== 'ERASE';
      showOutOfDate();
      return;
    }
    feedback.textContent = 'Erasing all Vault data on this device…';
    let report;
    try {
      report = await runExclusive('erase', async () => {
        // Inside the exclusive Vault lock, which public collection pages wait for, so no page that takes
        // that lock can save between this comparison and the first deletion.
        const beforePhotoRead = snapshotPrivateStorage();
        if (await backupOutOfDate()) {
          const err = Error(OUT_OF_DATE);
          err.needsBackupGate = true;
          throw err;
        }
        // A write from an older tab can land while the photo export inside the backup check is awaited.
        if (privateStorageChanged(beforePhotoRead)) {
          const err = Error(OUT_OF_DATE);
          err.needsBackupGate = true;
          throw err;
        }
        return await permanentlyEraseAllData();
      });
    }
    catch (error) {
      erasing = false;
      if (error?.needsBackupGate && backupGate) {
        vaultWasEmpty = false;
        backupGate.hidden = false;
        stepOne.hidden = false;
        stepTwo.hidden = true;
        continueButton.disabled = true;
        if (verifyStatus) verifyStatus.textContent = error.message;
      }
      confirmButton.disabled = input.value.trim().toUpperCase() !== 'ERASE';
      feedback.textContent = error?.needsBackupGate ? OUT_OF_DATE : 'Some data could not be erased: ' + (error?.message ?? 'unknown error') + '. Close other Vault tabs and try again.';
      return;
    }
    if (!report.complete) {
      erasing = false;
      confirmButton.disabled = input.value.trim().toUpperCase() !== 'ERASE';
      feedback.textContent = eraseFailureMessage(report);
      return;
    }
    if (vaultHasData()) {
      erasing = false;
      confirmButton.disabled = input.value.trim().toUpperCase() !== 'ERASE';
      feedback.textContent = 'Erase All finished, but new Vault data was saved on this device right after. Nothing new was erased; check your collection and save a backup if you want to keep it.';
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
      const text = vaultHasData()
        ? 'Erase All finished, but new Vault data was saved on this device right after. Nothing new was erased; check your collection and save a backup if you want to keep it.'
        : 'All Collector\'s Vault data on this device was permanently erased. Downloaded backup files outside the app were not changed.';
      if (pageFeedback) pageFeedback.textContent = text;
      status?.(text);
    }
  } catch { /* Optional notice. */ }
}
