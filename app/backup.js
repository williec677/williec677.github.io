// vault-app-file-version:56
import { backupText, collectionNotice, MAX_FILE, openCollection, parseBackup, today, vaultCSV } from '../watch-search/collection-store.js';
import { openWishlist, readWishlistBackup, wishlistBackup } from './wishlist.mjs';

import { backupPortfolio, restorePortfolio, normalizeHistory, normalizeBinders, PREFS, HISTORY, BINDERS, readLocal } from './portfolio.mjs';
import { decryptBackup, encryptBackup, isEncryptedBackup } from './crypto.mjs';
import * as encryptedStore from './collection-store.js';
import { RECOVERY_KEY, flush as flushEncrypted, status as vaultStatus, verifyPersisted } from './collection-store.js';
const refreshEncrypted = (...args) => encryptedStore.refreshEncrypted?.(...args);
import { runExclusive } from './vault-exclusive.js';
import { CHANGE_SEQ_KEY, bumpChangeSeq, readChangeSeq, readChangeToken, noteChange, backupNeeded, verifiedBackupDate, recordVerifiedBackup, adoptSavedDate, trackPhotoStore } from './vault-backup-token.js';
export { CHANGE_SEQ_KEY, bumpChangeSeq, readChangeSeq, backupNeeded, verifiedBackupDate, trackPhotoStore };
import { backupStatusText, mergePreferences, readArchive, splitArchive } from './vault-organize.mjs';

const byId = id => document.getElementById(id);
const maxBackupBytes = 96 * 1024 * 1024;
export const NOT_EMPTY_IMPORT_MESSAGE = "Your Vault already has items. To restore a backup, save a Full Vault backup of what's here, use Erase All, then import.";
let sessionBackupVerified = false;
export const hasSessionBackup = () => sessionBackupVerified;
export const _resetSessionBackup = () => { sessionBackupVerified = false; };


// A Full Vault or encrypted backup larger than the import limit could be saved but never imported again.
// Measure the final file exactly as it would be downloaded (encrypted form included). When it is too large,
// do not save it, do not count it as a backup, keep the reminder on, and offer a records only backup
// (no photos) when that file itself can be imported again.
const exportBytes = content => new Blob([content], { type: 'application/json' }).size;

async function recordsOnlyFallback(db, kindLabel) {
  const current = db.load();
  let offered = false;
  try {
    const { withExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
    const records = backupText(current, '');
    const data = JSON.stringify({ ...JSON.parse(records), ...backupPortfolio(current.watches) });
    const content = withExtras(data, openExtras().load());
    // Import checks the 16 MB records limit after photos, extras and portfolio are split out.
    if (exportBytes(content) <= maxBackupBytes && new Blob([splitBackup(content).main]).size <= MAX_FILE) {
      download(content, 'MrTicTocTalk-Vault-records-only.json', 'application/json');
      offered = true;
    }
  } catch { /* Offer nothing that could not be imported again. */ }
  const head = 'This ' + kindLabel + ' is larger than 96 MB, so it cannot be imported again. It was not saved and does not count as a backup. Your backup reminder stays on.';
  return offered
    ? head + ' A records only backup without photos was downloaded instead. It is not a complete backup and does not include your photos.'
    : head + ' A records only backup could not be made small enough to import either. Remove some photos or notes, then export again.';
}

function download(content, name, type) {
  const blob = new Blob([content], { type });
  if (type === 'application/json' && blob.size > maxBackupBytes) {
    throw Error('This backup is larger than the 96 MB restore limit. Reduce the size of your collection photos in the full Vault before exporting.');
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function setupBackup({ db, latestPhotos, reload, reloadWishlist, refreshControls }) {
  const wishlist = openWishlist();
  const input = byId('backup-file');
  const feedback = byId('backup-feedback');
  const clear = byId('clear-backup-file');
  const controls = ['export-json', 'export-csv', 'export-wishlist', 'import-backup', 'clear-backup-file'].map(byId);
  const mode = byId('restore-mode');
  const recovery = byId('recovery');
  const recoveryKey = 'mrtictoctalk:app-before-replace:v1';
  try { recovery.hidden = !localStorage.getItem(recoveryKey); }
  catch { /* The collection store reports unavailable storage. */ }
  recovery.addEventListener('click', () => operation(() => {
    const raw = localStorage.getItem(recoveryKey);
    parseBackup(raw);
    download(raw, 'Vault-recovery.json', 'application/json');
    return 'Backup generated: your recovery copy is ready.';
  }));
  controls.push(mode, recovery);
  let busy = false;

  async function operation(task) {
    if (busy) return;
    busy = true;
    input.disabled = true;
    controls.forEach(control => { control.disabled = true; });
    feedback.textContent = 'Working on your backup…';
    try { feedback.textContent = await task(); }
    catch (error) { feedback.textContent = error.message; }
    finally {
      busy = false;
      input.disabled = false;
      controls.forEach(control => { control.disabled = false; });
      refreshControls();
      refreshBackupStatus(db);
      if (document.activeElement === document.body && !feedback.closest('[hidden]')) feedback.focus();
    }
  }

  async function exportCollection(format) {
    const current = db.load();
    if (current.error) throw Error(current.error);
    const json = format === 'json';
    let content;
    if (json) {
      const { withPhotos } = await import('../assets/js/vault-photos.js');
      const { withExtras, openExtras } = await import('../assets/js/vault-wear-log.js');
      const records = backupText(current, '');
      if (new Blob([records]).size > MAX_FILE) throw Error('The collection is larger than the 16 MB restore limit.');
      const data = JSON.stringify({ ...JSON.parse(records), ...backupPortfolio(current.watches) });
      if (photosLockedFromInterruptedSetup()) throw Error('Your photos are locked from an interrupted passphrase setup. Restore them with that passphrase before saving a backup.');
      content = withPhotos(withExtras(data, openExtras().load()), await (await latestPhotos()).exportAll());
    } else content = vaultCSV(current);
    if (json && exportBytes(content) > maxBackupBytes) return await recordsOnlyFallback(db, 'collection records export with photos');
    download(content, 'MrTicTocTalk-Vault.' + format, json ? 'application/json' : 'text/csv;charset=utf-8');
    recordExport(format);
    return json ? 'Collection records exported. This file is not encrypted.' :
      'Backup generated: your export is ready to download. It is not encrypted.';
  }

  async function restoreRecords(incoming, action, current) {
    // Recovery from corrupt storage already retains the raw records in the shared store.
    if (action !== 'replace' || current.error || !(current.watches.length || current.conflicts.length)) {
      return db.restore(incoming, action, current.revision);
    }
    const copy = JSON.stringify({ ...JSON.parse(backupText(current)), ...backupPortfolio(current.watches) });
    parseBackup(copy);
    if (db.load().revision !== current.revision) throw Error('Collection changed. Review it and try again.');
    const previous = localStorage.getItem(recoveryKey);
    try { localStorage.setItem(recoveryKey, copy); }
    catch { throw Error('Cannot save a recovery copy. Your collection is unchanged.'); }
    recovery.hidden = false;
    try {
      return await db.restore(incoming, action, current.revision);
    } catch (error) {
      // A failed write must not discard a previous recovery point or a newer tab's copy.
      if (localStorage.getItem(recoveryKey) === copy && db.load().revision === current.revision) {
        if (previous === null) localStorage.removeItem(recoveryKey);
        else localStorage.setItem(recoveryKey, previous);
        recovery.hidden = previous === null;
      }
      throw error;
    }
  }

  async function importCollection(raw) {
    const liveBefore = await buildBundle({ db, latestPhotos });
    if (!vaultIsEmpty(liveBefore)) throw Error(NOT_EMPTY_IMPORT_MESSAGE);
    const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
    const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
    const apart = splitPhotos(raw);
    const { main, extras, portfolio } = splitBackup(apart.rest);
    const incoming = { ...parseBackup(main), backed_up_on: '' };
    const current = db.load();
    const recovering = Boolean(current.error);
    const action = recovering ? 'replace' : mode.value;
    const count = incoming.watches.length;
    const question = recovering
      ? 'Recover your unreadable collection with ' + count + ' watches? Original records will be retained.'
      : action === 'replace'
        ? 'Replace ' + current.watches.length + ' saved watches with ' + count +
          '? This overwrites the previous recovery copy with your current watch records. Existing photos are kept.'
        : 'Merge ' + count + ' watches into your collection? Saved details take priority. Conflicts stay in your backup.';
    if (!window.confirm(question)) return null;

    // Prepare photos before writing any watch records. A retry merges over any
    // records already restored if a browser storage write fails later.
    const photoStore = apart.photos ? await latestPhotos() : null;
    const allowed = new Set([...current.watches, ...incoming.watches].map(watch => watch.id));
    let skipped = apart.skipped;
    const prepared = [];
    for (const [id, data] of Object.entries(apart.photos ?? {})) {
      if (!allowed.has(id)) { skipped++; continue; }
      if (photoStore.has(id)) continue;
      const full = jpegFromDataUrl(data);
      try { prepared.push([id, { full, ...await thumbFromBlob(full) }]); }
      catch { skipped++; }
    }

    let restored;
    try {
      ({ result: restored } = await stagedImport(latestPhotos, async staged => {
        staged?.recordIncoming?.(
          incoming.watches.map(w => w.id),
          apart.photos ? Object.keys(apart.photos) : [],
          ['mrtictoctalk:collection:v1', 'mrtictoctalk:vault-extras:v1', 'mrtictoctalk:app-binders:v1'],
          incoming.watches
        );
        const predictedCol = await predictCollectionWrites(incoming, action);
        if (predictedCol.length) await recordJournalIntent({ keys: { [COL_KEY]: predictedCol } });
        const result = await restoreRecords(incoming, action, current);
        await recordJournalWrites(latestPhotos, staged?.snapshot);
        const done = await reconcileImportDate(db, current, result);
        await recordJournalWrites(latestPhotos, staged?.snapshot);
        for (const [id, photo] of prepared) {
          await recordJournalIntent({ photos: { [id]: photo } });
          await photoStore.set(id, photo);
          await recordJournalWrites(latestPhotos, staged?.snapshot);
        }
        if (extras) {
          const store = openExtras();
          const nextExtras = mergeExtras(store.load(), extras);
          await recordJournalIntent({ keys: { [EXTRAS_KEY]: JSON.stringify(nextExtras) } });
          store.save(nextExtras);
          await recordJournalWrites(latestPhotos, staged?.snapshot);
        }
        if (portfolio) {
          const pKeys = predictPortfolioWrites(portfolio, done.watches);
          if (Object.keys(pKeys).length) await recordJournalIntent({ keys: pKeys });
        }
        if (portfolio) restorePortfolio(portfolio, done.watches);
        if (portfolio) await recordJournalWrites(latestPhotos, staged?.snapshot);
        return done;
      }));
    } catch (error) {
      throw error;
    } finally {
      reload();
      if (photoStore) await latestPhotos().catch(() => {});
    }
    const note = collectionNotice({ ...restored, conflicts: [] });
    return ['Backup restored: collection imported.', skipped ? skipped + (skipped === 1 ? ' photo was skipped.' : ' photos were skipped.') : '', note]
      .filter(Boolean).join(' ');
  }

  byId('export-json').addEventListener('click', () => operation(() => exportCollection('json')));
  byId('export-csv').addEventListener('click', () => operation(() => exportCollection('csv')));
  byId('export-wishlist').addEventListener('click', () => operation(() => {
    download(wishlistBackup(wishlist.load()), 'MrTicTocTalk-Wishlist.json', 'application/json');
    recordExport('wishlist');
    return 'Backup generated: your Wishlist export is ready to download. It is not encrypted, and it does not reset the collection backup reminder.';
  }));

  const showClear = () => { clear.hidden = !input.files.length; };
  showClear();
  input.addEventListener('change', showClear);
  clear.addEventListener('click', () => {
    input.value = '';
    clear.hidden = true;
    input.focus();
  });
  byId('backup-import').addEventListener('submit', event => {
    event.preventDefault();
    return operation(async () => runExclusive('import', async () => {
      const file = input.files[0];
      if (!file) throw Error('Choose a JSON backup first.');
      if (file.size > maxBackupBytes) throw Error('Choose a JSON backup of 96 MB or less.');
      const raw = await file.text();
      const wanted = readWishlistBackup(raw);
      let note;
      if (wanted) {
        const liveBefore = await buildBundle({ db, latestPhotos });
        if (!vaultIsEmpty(liveBefore)) throw Error(NOT_EMPTY_IMPORT_MESSAGE);
        if (!window.confirm('Import ' + wanted.length + ' Wishlist entries into your empty Vault?')) {
          return 'Restore cancelled.';
        }
        await stagedImport(latestPhotos, async staged => {
          staged?.beforeWrite?.();
          staged?.recordIncoming?.([], [], ['mrtictoctalk:app-wishlist:v1']);
          await recordJournalIntent({ keys: { [WISHLIST_KEY]: predictWishlistWrite(wishlist.load(), wanted) } });
          staged?.markWritten?.();
          const merged = await wishlist.merge(wanted);
          await recordJournalWrites(latestPhotos, staged?.snapshot);
          return merged;
        });
        try { reloadWishlist?.(); } catch { /* Display refresh must not fail a saved import. */ }
        note = 'Backup restored: Wishlist imported into your empty Vault.';
      } else note = await importCollection(raw);
      if (note) { mode.value = 'merge'; input.value = ''; clear.hidden = true; }
      return note ?? 'Restore cancelled.';
    }));
  });

  return { editing: () => busy || input.files.length > 0, busy: () => busy };
}


// ---------- Full Vault bundle (one file for moving to vault.mrtictoctalk.com) ----------
const FORMAT_VERSION = 2;
const APP_VERSION = 'vault-sw-56';
export const BUNDLE_FORMAT = 'mrtictoctalk-vault-bundle-v1';
const WISHLIST_KEY = 'mrtictoctalk:app-wishlist:v1';
const DISMISSED_KEY = 'mrtictoctalk:app-dismissed-ownership:v1';

// ---------- Phase 1 audit (Dec 26, 2026): backup privacy, per-record verification, interrupted import recovery ----------

export const IMPORT_JOURNAL_KEY = 'mrtictoctalk:app-import-journal:v1';
const SPACE_CHECK_KEY = 'mrtictoctalk:vault-space-check:v1';
let recoveryOutcome = null;
export const lastRecoveryOutcome = () => recoveryOutcome;
const HISTORY_KEY = 'mrtictoctalk:app-value-history:v1';
const BINDERS_KEY = 'mrtictoctalk:app-binders:v1';
const EXTRAS_KEY = 'mrtictoctalk:vault-extras:v1';
const SNAPSHOT_KEYS = [
  'mrtictoctalk:collection:v1', 'mrtictoctalk:collection:v1:legacy-backup', 'mrtictoctalk:/collector-vault/:v2',
  'mrtictoctalk:my-collection', RECOVERY_KEY, WISHLIST_KEY, PREFS, HISTORY_KEY, BINDERS_KEY, EXTRAS_KEY, DISMISSED_KEY
];
const LEGACY_VAULT_PREFIX = 'mrtictoctalk:/collector-vault/:v1:';

// Only a complete backup resets the backup reminder. A Wishlist file or a spreadsheet never does.
export const COMPLETE_BACKUP_KINDS = Object.freeze(['bundle', 'encrypted']);
export const resetsBackupReminder = kind => COMPLETE_BACKUP_KINDS.includes(kind);

export const UNENCRYPTED_EXPORT_WARNING =
  'This file is NOT encrypted. Anyone who opens it can read what it contains, which may include serial numbers, ' +
  'purchase information, photos and collection values. Once downloaded, it sits outside this app, so the app cannot ' +
  'encrypt it or delete it for you. Keep it private. For a backup only you can open, use Export Encrypted Full Vault Backup.';

const EXPORT_STATUS = 'mrtictoctalk:app-export-status:v1';
const partialLabels = { json: 'collection records', wishlist: 'Wishlist', csv: 'spreadsheet' };

function recordExport(kind) {
  try {
    localStorage.setItem(EXPORT_STATUS, JSON.stringify({ ...readLocal(EXPORT_STATUS, {}), [kind]: today() }));
  } catch { throw Error('File generated. The export date could not be saved.'); }
}

const changedMessage = 'Your backup was generated successfully. Your collection changed while the backup was being created. Generate another backup to include the latest changes.';

// The collection revision is the entire serialized payload. Compare its data separately
// so a receipt written by another export can advance the revision without invalidating it.
function captureLocal(db) {
  const current = db.load();
  if (current.error) throw Error(current.error);
  const { watches, conflicts, held } = current;
  const values = new Map();
  for (const key of snapshotKeys().sort()) {
    if (key === 'mrtictoctalk:collection:v1' || key === 'mrtictoctalk:collection:v1:legacy-backup') continue;
    values.set(key, localStorage.getItem(key));
  }
  return {
    current, getItem: key => values.get(key),
    read: (key, fallback) => strictJson(key, values.get(key), fallback),
    fingerprint: JSON.stringify([watches, conflicts, held, [...values]])
  };
}

async function matchingRevision(db, latestPhotos, start) {
  try {
    if (vaultStatus().locked) return null;
    await flushEncrypted();
    await refreshEncrypted();
    const photos = await (await latestPhotos()).exportAll();
    if (readChangeToken() !== start.changeToken) return null;
    if (await refreshEncrypted()) return null;
    if (vaultStatus().locked || readChangeToken() !== start.changeToken) return null;
    const live = captureLocal(db);
    const ids = Object.keys(photos);
    if (live.fingerprint !== start.fingerprint || ids.length !== Object.keys(start.photos).length ||
        ids.some(id => photos[id] !== start.photos[id])) return null;
    return live.current.revision === start.current.revision ? start.current.revision : live.current.revision;
  } catch { return null; }
}

async function reconcileImportDate(db, before, after) {
  const records = ({ watches, conflicts, held }) => JSON.stringify([watches, conflicts, held]);
  if (!after.backed_up_on || records(before) === records(after)) return after;
  // Clear backed_up_on once, best effort. The import already changed the change token, so the reminder
  // shows even if this write fails. A failure never fails the import, so the journal never rolls back.
  try {
    const latest = db.load();
    if (latest.error || !latest.backed_up_on) return latest;
    const { watches, conflicts, held } = latest;
    return await db.restore({ watches, conflicts, held, backed_up_on: '' }, 'replace', latest.revision);
  } catch { return db.load(); }
}

// A verified export records its own starting token and date as the verified backup. It never clears
// anything, so an overlapping export, a later edit or a failed write can only leave the reminder on.
const isValidToken = token => typeof token === 'string' && /^[0-9a-f]{16}$/.test(token);

async function markCompleteBackup(db, reload, latestPhotos, start, unchanged = true) {
  let verified = false;
  try {
    const validToken = isValidToken(start?.changeToken);
    const revision = unchanged && validToken && !vaultStatus().locked ? await matchingRevision(db, latestPhotos, start) : null;
    if (revision !== null) {
      await db.markBackedUp(revision);
      if (await matchingRevision(db, latestPhotos, start) !== null && !vaultStatus().locked &&
          readChangeToken() === start.changeToken) {
        verified = recordVerifiedBackup(start.changeToken, start.date);
      }
    }
  } catch { /* Any error, lock or conflict leaves the verified record as it was. */ }
  if (verified) {
    sessionBackupVerified = true;
  } else {
    noteChange();
    const reminder = byId('backup-reminder');
    if (reminder) reminder.hidden = false;
  }
  try { reload?.(); } catch { /* Locked or unavailable. */ }
  return verified;
}

function snapshotKeys() {
  const keys = new Set(SNAPSHOT_KEYS);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(LEGACY_VAULT_PREFIX)) keys.add(key);
    }
  } catch { /* Storage unavailable; the import itself will report it. */ }
  return [...keys];
}

async function photoRecords(store) {
  if (!store) return null;
  if (typeof store.exportAll === 'function') return { ...(await store.exportAll()) };
  return null;
}

// Photo rollback copies live in their own IndexedDB database, never in localStorage, so large photo
// collections cannot overflow the small localStorage quota. Copies are AES-256-GCM encrypted with a random
// key kept inside the localStorage journal, which is itself encrypted at rest when passphrase protection is on.
export const PHOTO_JOURNAL_DB = 'mrtictoctalk-vault-import-photos';
const PHOTO_JOURNAL_STORE = 'copies';
// Same-session fallback when IndexedDB is unavailable (for example in tests).
let memoryPhotoCopies = null;

function openPhotoJournalDb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(Error('IndexedDB unavailable')); return; }
    const request = indexedDB.open(PHOTO_JOURNAL_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(PHOTO_JOURNAL_STORE)) request.result.createObjectStore(PHOTO_JOURNAL_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? Error('Photo recovery storage unavailable.'));
  });
}

async function photoJournalTx(mode, work) {
  const db = await openPhotoJournalDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(PHOTO_JOURNAL_STORE, mode);
      const result = work(tx.objectStore(PHOTO_JOURNAL_STORE));
      tx.oncomplete = () => resolve(result?.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo recovery storage unavailable.'));
    });
  } finally { db.close(); }
}

const bytesToBase64 = bytes => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const base64ToBytes = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));

async function savePhotoCopies(photos) {
  if (!photos) return { photoIds: null, photoKey: null, photoStore: 'none' };
  const photoIds = Object.keys(photos);
  if (!globalThis.indexedDB) {
    memoryPhotoCopies = { ...photos };
    return { photoIds, photoKey: null, photoStore: 'memory' };
  }
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(photos));
  const data = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  const rawKey = new Uint8Array(await subtle.exportKey('raw', key));
  await photoJournalTx('readwrite', store => store.put({ iv: bytesToBase64(iv), data: bytesToBase64(data) }, 'current'));
  return { photoIds, photoKey: bytesToBase64(rawKey), photoStore: 'indexeddb' };
}

async function loadPhotoCopies(journal) {
  if (!journal.photoIds) return null;
  if (journal.photoStore === 'memory') return memoryPhotoCopies ? { ...memoryPhotoCopies } : null;
  if (journal.photoStore !== 'indexeddb' || !globalThis.indexedDB) return null;
  const record = await photoJournalTx('readonly', store => store.get('current'));
  if (!record) return null;
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey('raw', base64ToBytes(journal.photoKey), { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(record.iv) }, key, base64ToBytes(record.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function clearPhotoCopies() {
  memoryPhotoCopies = null;
  if (!globalThis.indexedDB) return;
  try { await photoJournalTx('readwrite', store => store.delete('current')); } catch { /* Nothing to clean. */ }
}

// Captures every record before an import writes anything. The localStorage journal holds only record keys,
// photo IDs and the photo copy key; the photo copies themselves go to IndexedDB.
function snapshotIsEmpty(keys, photos) {
  if (photos && Object.keys(photos).length) return false;
  const colRaw = keys?.['mrtictoctalk:collection:v1'];
  if (colRaw) {
    try {
      const c = JSON.parse(colRaw);
      if ((Array.isArray(c?.watches) && c.watches.length) || (Array.isArray(c?.conflicts) && c.conflicts.length) || (Array.isArray(c?.held) && c.held.length)) return false;
    } catch { return false; }
  }
  for (const key of [WISHLIST_KEY, HISTORY_KEY, BINDERS_KEY, EXTRAS_KEY]) {
    const raw = keys?.[key];
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length) return false;
      if (parsed && typeof parsed === 'object') {
        if (key === EXTRAS_KEY && (Object.keys(parsed.serials ?? {}).length || Object.keys(parsed.wear ?? {}).length)) return false;
        if (key === BINDERS_KEY && Array.isArray(parsed.binders) && parsed.binders.length) return false;
      }
    } catch { return false; }
  }
  const prefsRaw = keys?.[PREFS];
  if (prefsRaw) {
    try {
      if (Object.keys(readArchive(JSON.parse(prefsRaw))).length) return false;
    } catch { return false; }
  }
  return true;
}

export async function captureVaultSnapshot(latestPhotos) {
  const keys = {};
  for (const key of snapshotKeys()) keys[key] = localStorage.getItem(key);
  let photos = null;
  if (latestPhotos) {
    const store = await latestPhotos();
    photos = await photoRecords(store);
  }
  const emptyStart = snapshotIsEmpty(keys, photos);
  const saved = await savePhotoCopies(photos);
  // writtenKeys starts empty so recovery can tell this import's own writes from later changes.
  const journal = { format: 'mrtictoctalk-vault-import-journal-v3', started: new Date().toISOString(), emptyStart, keys, intendedKeys: {}, intendedPhotos: {}, writtenKeys: {}, writtenPhotos: {}, ...saved };
  Object.defineProperty(journal, '_photos', { value: photos });
  return journal;
}

async function restoreVaultSnapshot(snapshot, latestPhotos) {
  for (const [key, value] of Object.entries(snapshot.keys ?? {})) {
    if (key === IMPORT_JOURNAL_KEY) continue;
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }
  // Keys created by the interrupted import (for example a legacy key) are removed.
  for (const key of snapshotKeys()) {
    if (!(key in (snapshot.keys ?? {}))) localStorage.removeItem(key);
  }
  // Older v1 journals kept photo data inline.
  let photos = snapshot.photos ?? null;
  if (!photos && expectsPhotoCopies(snapshot)) {
    // A journal that expects a photo recovery copy must never report success without it.
    try { photos = await loadPhotoCopies(snapshot); }
    catch { throw missingPhotoCopies(); }
    if (!photos || typeof photos !== 'object') throw missingPhotoCopies();
  } else if (!photos && !snapshot.photos) {
    photos = await loadPhotoCopies(snapshot);
  }
  if (photos && latestPhotos) {
    const { jpegFromDataUrl, thumbFromBlob } = await import('../assets/js/vault-photos.js');
    const store = await latestPhotos();
    const now = (await photoRecords(store)) ?? {};
    for (const id of Object.keys(now)) {
      if (!(id in photos) && typeof store.remove === 'function') await store.remove(id);
    }
    for (const [id, data] of Object.entries(photos)) {
      if (now[id] === data) continue;
      const full = jpegFromDataUrl(data);
      if (full) await store.set(id, { full, ...await thumbFromBlob(full) });
    }
  }
  noteChange();
  try { await flushEncrypted(); } catch { /* Reported by the caller if records cannot be read back. */ }
}

function rawJournal() {
  try { return localStorage.getItem(IMPORT_JOURNAL_KEY); } catch { return null; }
}

function readJournal() {
  try {
    const raw = localStorage.getItem(IMPORT_JOURNAL_KEY);
    if (!raw) return null;
    const journal = JSON.parse(raw);
    return ['mrtictoctalk-vault-import-journal-v1', 'mrtictoctalk-vault-import-journal-v2', 'mrtictoctalk-vault-import-journal-v3'].includes(journal?.format) ? journal : null;
  } catch { return null; }
}

// 'none' when no journal exists, 'active' when it can be read, 'corrupt' when a journal exists but cannot be read.
export function importJournalState() {
  const raw = rawJournal();
  if (raw === null) return 'none';
  return readJournal() ? 'active' : 'corrupt';
}

export const CORRUPT_JOURNAL_MESSAGE =
  'The recovery record for an unfinished import is damaged and cannot be read. Your current Vault records were left as they are. ' +
  'Export your current Vault data to keep a copy, or discard the damaged recovery record after confirming.';

// Removes leftover photo recovery copies when no import journal exists (for example after an interrupted cleanup).
export async function cleanupOrphanPhotoCopies() {
  if (rawJournal() !== null) return false;
  if (!globalThis.indexedDB) { memoryPhotoCopies = null; return false; }
  try {
    const record = await photoJournalTx('readonly', store => store.get('current'));
    if (!record) return false;
    await photoJournalTx('readwrite', store => store.delete('current'));
    return true;
  } catch { return false; }
}

// Safe way out when startup recovery cannot finish: drops the unfinished journal and its photo recovery copy
// without changing any current Vault record. Only called after the owner explicitly confirms.
export async function discardImportJournal() {
  const before = rawJournal();
  localStorage.removeItem(IMPORT_JOURNAL_KEY);
  if (localStorage.getItem(IMPORT_JOURNAL_KEY) !== null) throw Error('The recovery record could not be discarded. Nothing was changed.');
  try { await flushEncrypted(); }
  catch (error) {
    // Keep the recovery record so the escape options stay available on the next reload.
    try { if (before !== null) localStorage.setItem(IMPORT_JOURNAL_KEY, before); } catch { /* Reported below. */ }
    throw Error('The recovery record could not be discarded because storage could not be saved. Nothing was changed. ' + (error?.message ?? ''));
  }
  try { await clearPhotoCopies(); } catch { /* Removed on the next clean startup. */ }
  return true;
}

async function clearJournal() {
  // Remove the localStorage journal first and confirm it is gone. Only then may the IndexedDB photo
  // recovery copy be deleted, so an interrupted cleanup never leaves an active journal that points to a
  // deleted photo snapshot. Once the journal is confirmed gone, photo cleanup is best effort: a cleanup
  // hiccup after a committed import must never turn that import into a failure or a rollback.
  localStorage.removeItem(IMPORT_JOURNAL_KEY);
  if (localStorage.getItem(IMPORT_JOURNAL_KEY) !== null) {
    throw Error('The import recovery journal could not be cleared.');
  }
  // With passphrase protection on, removeItem only clears the journal from memory. The removal is persisted
  // only when flushEncrypted() succeeds, so its failure must stop cleanup: otherwise encrypted storage could
  // still hold the journal while the IndexedDB photo recovery copy is already gone.
  await flushEncrypted();
  try { await clearPhotoCopies(); } catch { /* Orphaned photo copies are removed on the next cleanup. */ }
}

// True when the journal says a photo recovery copy was saved outside localStorage.
const expectsPhotoCopies = journal => Array.isArray(journal?.photoIds) && ['indexeddb', 'memory'].includes(journal?.photoStore);

const missingPhotoCopies = () => Error('The photo recovery copy for the unfinished import is missing or unreadable. Your original records were put back, and the recovery copy is kept so the photos can be restored later.');

// Runs at startup and before every import. If an earlier import never finished (browser closed, tab killed,
// storage failure), the records and photos saved before that import are put back.
function watchIdsInRaw(raw) {
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed?.watches) ? parsed.watches.map(w => w?.id).filter(Boolean) : []);
  } catch { return new Set(); }
}

async function undoOwnEmptyWrites(snapshot, writtenKeys, writtenPhotos, latestPhotos) {
  let keptNewer = false;
  for (const [key, wroteVal] of Object.entries(writtenKeys ?? {})) {
    if (key === IMPORT_JOURNAL_KEY) continue;
    const liveVal = localStorage.getItem(key);
    if (liveVal === wroteVal) {
      const prev = snapshot.keys?.[key];
      if (prev === null || prev === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, prev);
    } else if (liveVal !== (snapshot.keys?.[key] ?? null)) {
      keptNewer = true;
    }
  }
  if (writtenPhotos && latestPhotos) {
    const store = await latestPhotos();
    const now = (await photoRecords(store)) ?? {};
    for (const [id, wroteData] of Object.entries(writtenPhotos)) {
      if (id in now) {
        if (now[id] === wroteData && typeof store.remove === 'function') await store.remove(id);
        else if (now[id] !== wroteData) keptNewer = true;
      }
    }
  }
  noteChange();
  try { await flushEncrypted(); } catch { /* Reported by re-read below. */ }
  return keptNewer;
}

async function confirmVaultEmptyAfterUndo(latestPhotos) {
  const keys = {};
  for (const key of snapshotKeys()) keys[key] = localStorage.getItem(key);
  let photos = null;
  if (latestPhotos) {
    try { photos = await photoRecords(await latestPhotos()); } catch { return false; }
  }
  return snapshotIsEmpty(keys, photos);
}


export const PARTIAL_IMPORT_KEPT_MESSAGE =
  'An earlier import was interrupted. Your newer changes were kept, so part of that interrupted import may still be in your Vault. Nothing was removed.';
let recoveryNotice = null;
export function consumeRecoveryNotice() {
  const note = recoveryNotice;
  recoveryNotice = null;
  return note;
}

function canonicalForMark(value, key) {
  const str = String(value);
  if (key === COL_KEY) {
    // db.restore assigns a random revision UUID on every write; strip only revision so pre-write
    // intent matches the written collection byte-for-byte on every watch and metadata field.
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === 'object' && 'revision' in parsed) {
        const { revision, ...rest } = parsed;
        return JSON.stringify(rest);
      }
    } catch { /* Hash raw string if unreadable. */ }
  }
  return str;
}

async function valueMark(value, key = null) {
  if (value === null || value === undefined) return 'null';
  const bytes = new TextEncoder().encode(canonicalForMark(value, key));
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return bytes.length + ':' + [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return bytes.length + ':nodigest';
}

async function photoBytes(data) {
  if (data == null) return null;
  if (typeof data === 'string') {
    const b64 = /^data:[^;,]+;base64,([A-Za-z0-9+/=]+)$/.exec(data);
    if (b64) {
      const bin = atob(b64[1]);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new TextEncoder().encode(data);
  }
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof Blob !== 'undefined' && data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (typeof data === 'object') {
    for (const key of ['full', 'blob', 'data']) if (data[key] != null) return await photoBytes(data[key]);
    return new TextEncoder().encode(JSON.stringify(data));
  }
  return new TextEncoder().encode(String(data));
}
async function photoMark(data) {
  const bytes = await photoBytes(data);
  if (!bytes) return 'none';
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return bytes.length + ':' + [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return bytes.length + ':nodigest';
}
async function samePhoto(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  return (await photoMark(a)) === (await photoMark(b));
}

async function predictCollectionWrites(incoming, action) {
  const out = [];
  const mem = new Map();
  const cur = localStorage.getItem(COL_KEY);
  if (cur !== null) mem.set(COL_KEY, cur);
  const store = {
    get length() { return mem.size; },
    key: i => [...mem.keys()][i] ?? null,
    getItem: k => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); if (k === COL_KEY) out.push(String(v)); },
    removeItem: k => { mem.delete(k); }
  };
  try {
    const memDb = openCollection(store);
    const before = memDb.load();
    const res = await memDb.restore(incoming, action, before.revision);
    if (res?.backed_up_on) {
      const latest = memDb.load();
      if (!latest.error && latest.backed_up_on) {
        const { watches, conflicts, held } = latest;
        await memDb.restore({ watches, conflicts, held, backed_up_on: '' }, 'replace', latest.revision);
      }
    }
  } catch { /* Fallback: actual write will be recorded after if it succeeds. */ }
  return out;
}

function predictPortfolioWrites(portfolio, watches) {
  const keys = {};
  if (portfolio?.value_history !== undefined) {
    const points = normalizeHistory([...normalizeHistory(portfolio.value_history), ...normalizeHistory(readLocal(HISTORY, []))]);
    keys[HISTORY] = JSON.stringify(points);
  }
  if (portfolio?.binders !== undefined) {
    const watchIds = new Set(watches.map(watch => watch.id));
    const saved = normalizeBinders(readLocal(BINDERS, {}), watchIds);
    const incoming = normalizeBinders(portfolio.binders, watchIds);
    const merged = normalizeBinders({
      binders: [...saved.binders, ...incoming.binders], assign: { ...incoming.assign, ...saved.assign }
    }, watchIds);
    keys[BINDERS] = JSON.stringify(merged);
  }
  return keys;
}

function predictWishlistWrite(existing, incoming) {
  const seen = new Set((existing ?? []).map(w => w.id));
  return JSON.stringify([...(existing ?? []), ...(incoming ?? []).filter(w => !seen.has(w.id))]);
}

// Records the digest of what is about to be written BEFORE the write happens.
// If the journal cannot be saved, throws before any write occurs so nothing changes.
async function recordJournalIntent({ keys = {}, photos = {} } = {}) {
  const raw = localStorage.getItem(IMPORT_JOURNAL_KEY);
  if (raw === null) return;
  let journal;
  try { journal = JSON.parse(raw); }
  catch {
    throw Error('Cannot update the recovery copy before importing. Your collection is unchanged. Free up browser space and try again.');
  }
  if (!journal.intendedKeys || typeof journal.intendedKeys !== 'object' || Array.isArray(journal.intendedKeys)) journal.intendedKeys = {};
  if (!journal.intendedPhotos || typeof journal.intendedPhotos !== 'object' || Array.isArray(journal.intendedPhotos)) journal.intendedPhotos = {};
  for (const [key, valOrList] of Object.entries(keys)) {
    const vals = Array.isArray(valOrList) ? valOrList : [valOrList];
    const list = Array.isArray(journal.intendedKeys[key]) ? journal.intendedKeys[key] : [];
    for (const v of vals) {
      const mark = await valueMark(v, key);
      if (!list.includes(mark)) list.push(mark);
    }
    journal.intendedKeys[key] = list;
  }
  for (const [id, data] of Object.entries(photos)) {
    const mark = await photoMark(data);
    const list = Array.isArray(journal.intendedPhotos[id]) ? journal.intendedPhotos[id] : [];
    if (!list.includes(mark)) list.push(mark);
    journal.intendedPhotos[id] = list;
  }
  try {
    localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
    await flushEncrypted();
  } catch {
    throw Error('Cannot update the recovery copy before importing. Your collection is unchanged. Free up browser space and try again.');
  }
}

async function recordJournalWrites(latestPhotos, snapshot) {
  try {
    const raw = localStorage.getItem(IMPORT_JOURNAL_KEY);
    if (raw === null) return;
    const journal = JSON.parse(raw);
    if (!journal.writtenKeys || typeof journal.writtenKeys !== 'object' || Array.isArray(journal.writtenKeys)) return;
    const written = {};
    const intended = journal.intendedKeys && typeof journal.intendedKeys === 'object' && !Array.isArray(journal.intendedKeys)
      ? journal.intendedKeys : null;
    // Record only keys this importer meant to write. Diffing all of localStorage would adopt a foreign write
    // from an older tab that does not take the Vault lock.
    const keysToRecord = intended ? Object.keys(intended) : snapshotKeys();
    for (const key of keysToRecord) {
      if (key === IMPORT_JOURNAL_KEY) continue;
      const now = localStorage.getItem(key);
      if (intended || now !== (journal.keys?.[key] ?? null)) written[key] = await valueMark(now, key);
    }
    journal.writtenKeys = written;
    if (latestPhotos) {
      try {
        const nowPhotos = (await photoRecords(await latestPhotos())) ?? {};
        const prevPhotos = snapshot?._photos ?? null;
        const snapIds = new Set(journal.photoIds ?? []);
        const writtenPhotos = {};
        const intendedPhotos = journal.intendedPhotos && typeof journal.intendedPhotos === 'object' && !Array.isArray(journal.intendedPhotos)
          ? journal.intendedPhotos : null;
        for (const [id, data] of Object.entries(nowPhotos)) {
          if (intendedPhotos && !(id in intendedPhotos)) continue;
          const unchanged = prevPhotos ? await samePhoto(prevPhotos[id], data) : snapIds.has(id);
          if (intendedPhotos || !unchanged) writtenPhotos[id] = await photoMark(data);
        }
        journal.writtenPhotos = writtenPhotos;
      } catch { /* Photo marks are best effort; intendedPhotos already covers each photo before write. */ }
    }
    localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
  } catch { /* Best effort post-write mark; intendedKeys/intendedPhotos already saved before write. */ }
}

const isDigestMark = v => typeof v === 'string' && /^\d+:(?:[0-9a-f]{64}|nodigest)$/.test(v);

async function emptyStartHasNewerData(journal, liveCol, latestPhotos) {
  const intended = journal.intendedKeys && typeof journal.intendedKeys === 'object' && !Array.isArray(journal.intendedKeys)
    ? journal.intendedKeys : null;
  const written = journal.writtenKeys && typeof journal.writtenKeys === 'object' && !Array.isArray(journal.writtenKeys)
    ? journal.writtenKeys : null;
  if (intended || written) {
    const blank = v => {
      if (v === null) return true;
      try {
        const x = JSON.parse(v);
        if (Array.isArray(x)) return x.length === 0;
        if (x && typeof x === 'object') {
          if (Array.isArray(x.watches)) return !x.watches.length && !(x.conflicts?.length) && !(x.held?.length);
          return !Object.keys(x).length;
        }
        return false;
      } catch { return false; }
    };
    const allKeys = new Set([...snapshotKeys(), ...Object.keys(intended ?? {}), ...Object.keys(written ?? {})]);
    for (const key of allKeys) {
      // app-value-history is an auto-generated daily total cache written on startup by reloadCollection();
      // it is not user-entered data and must not block recovery of an interrupted import.
      if (key === IMPORT_JOURNAL_KEY || key === HISTORY_KEY) continue;
      const liveVal = localStorage.getItem(key);
      const snapVal = journal.keys?.[key] ?? null;
      if (liveVal === snapVal || (blank(liveVal) && blank(snapVal))) continue;
      const liveMark = await valueMark(liveVal, key);
      const intendedList = Array.isArray(intended?.[key]) ? intended[key] : [];
      if (intendedList.includes(liveMark)) continue;
      if (written && key in written) {
        const w = written[key];
        if (isDigestMark(w) ? w === liveMark : w === liveVal) continue;
      }
      return true;
    }
    const intendedPhotos = journal.intendedPhotos && typeof journal.intendedPhotos === 'object' ? journal.intendedPhotos : {};
    const writtenPhotos = journal.writtenPhotos && typeof journal.writtenPhotos === 'object' ? journal.writtenPhotos : {};
    if (latestPhotos) {
      try {
        const nowPhotos = (await photoRecords(await latestPhotos())) ?? {};
        const snapIds = new Set(journal.photoIds ?? []);
        for (const [id, data] of Object.entries(nowPhotos)) {
          if (snapIds.has(id)) continue;
          const mark = await photoMark(data);
          const allowed = Array.isArray(intendedPhotos[id]) ? intendedPhotos[id] : [];
          if (allowed.includes(mark)) continue;
          if (id in writtenPhotos && writtenPhotos[id] === mark) continue;
          return true;
        }
      } catch { return true; }
    }
    return false;
  }
  if (Array.isArray(journal.incomingKeys)) {
    for (const extraKey of ['mrtictoctalk:app-wishlist:v1', 'mrtictoctalk:vault-extras:v1', 'mrtictoctalk:app-binders:v1']) {
      const liveVal = localStorage.getItem(extraKey);
      const snapVal = journal.keys?.[extraKey] ?? null;
      if (liveVal !== null && liveVal !== snapVal) {
        try {
          const parsed = JSON.parse(liveVal);
          const nonEmpty = Array.isArray(parsed) ? parsed.length > 0 : (parsed && typeof parsed === 'object' ? Object.keys(parsed).length > 0 : Boolean(parsed));
          if (nonEmpty) return true;
        } catch { return true; }
      }
    }
  }
  if (liveCol === null || liveCol === (journal.keys?.[COL_KEY] ?? null)) return false;
  let live;
  try { live = JSON.parse(liveCol); } catch { return true; }
  const liveWatches = Array.isArray(live?.watches) ? live.watches : [];
  if (!liveWatches.length) return false;
  const incomingIds = Array.isArray(journal.incomingWatchIds) ? new Set(journal.incomingWatchIds) : null;
  const incomingRecords = Array.isArray(journal.incomingWatches)
    ? new Map(journal.incomingWatches.map(w => [w?.id, w])) : null;
  // Without a record of what the import meant to write, a non-empty collection cannot be told apart
  // from a later edit, so keep it.
  if (!incomingIds) return true;
  for (const w of liveWatches) {
    if (!incomingIds.has(w?.id)) return true;
    if (incomingRecords && incomingRecords.has(w?.id)) {
      const want = incomingRecords.get(w.id);
      const strip = x => JSON.stringify({ ...x, backed_up_on: undefined });
      if (strip(want) !== strip(w)) return true;
    }
  }
  return false;
}
const COL_KEY = 'mrtictoctalk:collection:v1';


async function interruptedImportHasNewerOtherData(journal, latestPhotos) {
  const intended = journal.intendedKeys && typeof journal.intendedKeys === 'object' && !Array.isArray(journal.intendedKeys)
    ? journal.intendedKeys : null;
  const written = journal.writtenKeys && typeof journal.writtenKeys === 'object' && !Array.isArray(journal.writtenKeys)
    ? journal.writtenKeys : null;
  const keys = new Set([...snapshotKeys(), ...Object.keys(journal.keys ?? {}), ...Object.keys(intended ?? {}), ...Object.keys(written ?? {})]);
  for (const key of keys) {
    if (key === IMPORT_JOURNAL_KEY || key === COL_KEY || key === HISTORY_KEY) continue;
    let liveVal;
    try { liveVal = localStorage.getItem(key); } catch { return true; }
    const snapVal = journal.keys?.[key] ?? null;
    if (liveVal === snapVal) continue;
    const liveMark = await valueMark(liveVal, key);
    const intendedList = Array.isArray(intended?.[key]) ? intended[key] : [];
    if (intendedList.includes(liveMark)) continue;
    if (written && key in written) {
      const w = written[key];
      if (isDigestMark(w) ? w === liveMark : w === liveVal) continue;
    }
    return true;
  }
  if (!latestPhotos) return false;
  try {
    const nowPhotos = (await photoRecords(await latestPhotos())) ?? {};
    const snapPhotos = journal.photos && typeof journal.photos === 'object' ? journal.photos : null;
    const snapIds = new Set(snapPhotos ? Object.keys(snapPhotos) : (journal.photoIds ?? []));
    const intendedPhotos = journal.intendedPhotos && typeof journal.intendedPhotos === 'object' ? journal.intendedPhotos : {};
    const writtenPhotos = journal.writtenPhotos && typeof journal.writtenPhotos === 'object' ? journal.writtenPhotos : {};
    for (const [id, data] of Object.entries(nowPhotos)) {
      if (snapPhotos && snapPhotos[id] === data) continue;
      if (!snapPhotos && snapIds.has(id)) continue;
      const mark = await photoMark(data);
      const allowed = Array.isArray(intendedPhotos[id]) ? intendedPhotos[id] : [];
      if (allowed.includes(mark)) continue;
      if (id in writtenPhotos && writtenPhotos[id] === mark) continue;
      return true;
    }
  } catch { return true; }
  return false;
}

export async function recoverInterruptedImport(latestPhotos) {
  recoveryNotice = null;
  recoveryOutcome = null;
  const journal = readJournal();
  if (!journal) {
    // A damaged journal is reported, never silently ignored, and its photo recovery copy is kept.
    if (rawJournal() !== null) throw Error(CORRUPT_JOURNAL_MESSAGE);
    await clearPhotoCopies();
    return false;
  }
  const liveCol = localStorage.getItem('mrtictoctalk:collection:v1');
  const snapCol = journal.keys?.['mrtictoctalk:collection:v1'] ?? null;
  if (journal.format === 'mrtictoctalk-vault-import-journal-v3' && journal.emptyStart) {
    const newer = await emptyStartHasNewerData(journal, liveCol, latestPhotos);
    if (newer) {
      recoveryNotice = PARTIAL_IMPORT_KEPT_MESSAGE;
      await clearJournal();
      recoveryOutcome = 'kept-newer';
      return false;
    }
    await restoreVaultSnapshot(journal, latestPhotos);
    if (latestPhotos && !(journal.photoIds ?? []).length && journal.photoStore === 'none') {
      const store = await latestPhotos();
      const now = (await photoRecords(store)) ?? {};
      for (const id of Object.keys(now)) if (typeof store.remove === 'function') await store.remove(id);
    }
    noteChange();
    try { await flushEncrypted(); } catch { /* Reported on next read. */ }
    await clearJournal();
    recoveryOutcome = 'restored';
    return true;
  }
  // Old journals from an earlier version (v1/v2, such as live v52 or v53) must never overwrite a
  // collection that has changed since (including any added watch, removed watch, or in-place edit).
  // Tell the person plainly that part of the interrupted import may remain.
  if (liveCol !== snapCol) {
    recoveryNotice = PARTIAL_IMPORT_KEPT_MESSAGE;
    recoveryOutcome = 'kept-newer';
    await clearJournal();
    return false;
  }
  // v1/v2 journals and v3 journals from a non-empty Vault used to check only the collection.
  // Newer Wishlist, prefs or photo changes must not be rolled back silently.
  if (await interruptedImportHasNewerOtherData(journal, latestPhotos)) {
    recoveryNotice = PARTIAL_IMPORT_KEPT_MESSAGE;
    recoveryOutcome = 'kept-newer';
    await clearJournal();
    return false;
  }
  await restoreVaultSnapshot(journal, latestPhotos);
  await clearJournal();
  return true;
}

const verificationFailed = check => check === false || (check && typeof check === 'object' && ['MISMATCH', 'FAILED'].includes(check.status));

// Stages an import: snapshot first, run the import, verify it, and only then clear the recovery journal.
// If the import or its verification fails or throws, every record and photo is rolled back to the snapshot.
export async function stagedImport(latestPhotos, work, verify) {
  await recoverInterruptedImport(latestPhotos);
  let snapshot;
  try { snapshot = await captureVaultSnapshot(latestPhotos); }
  catch { throw Error('Cannot save a recovery copy before importing. Your collection is unchanged. Free up browser space and try again.'); }
  try { localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(snapshot)); }
  catch {
    await clearPhotoCopies();
    throw Error('Cannot save a recovery copy before importing. Your collection is unchanged. Free up browser space and try again.');
  }
  // With passphrase protection on, the journal only reaches encrypted storage when this save succeeds.
  // If it fails, stop before the import writes anything, so an interruption can never lose the recovery point.
  try { await flushEncrypted(); }
  catch {
    try { localStorage.removeItem(IMPORT_JOURNAL_KEY); } catch { /* Nothing was imported yet. */ }
    try { await flushEncrypted(); } catch { /* The journal removal is retried with the next save. */ }
    try { await clearPhotoCopies(); } catch { /* Removed on the next clean startup. */ }
    throw Error('Cannot save a recovery copy before importing. Your collection is unchanged. Free up browser space and try again.');
  }
  const captureOwnWrites = async () => {
    const writtenKeys = {};
    for (const key of snapshotKeys()) {
      if (key === IMPORT_JOURNAL_KEY) continue;
      const now = localStorage.getItem(key);
      if (now !== (snapshot.keys?.[key] ?? null)) writtenKeys[key] = now;
    }
    let writtenPhotos = null;
    let photoReadFailed = false;
    if (latestPhotos) {
      try {
        const nowPhotos = (await photoRecords(await latestPhotos())) ?? {};
        const prevPhotos = snapshot._photos ?? {};
        writtenPhotos = {};
        for (const [id, data] of Object.entries(nowPhotos)) {
          if (prevPhotos[id] !== data) writtenPhotos[id] = data;
        }
      } catch { photoReadFailed = true; }
    }
    return { writtenKeys, writtenPhotos, photoReadFailed };
  };
  const rollback = async () => {
    if (snapshot.emptyStart) {
      const { writtenKeys, writtenPhotos, photoReadFailed } = await captureOwnWrites();
      await undoOwnEmptyWrites(snapshot, writtenKeys, writtenPhotos, latestPhotos);
      if (photoReadFailed) throw Error('Photos could not be verified during rollback.');
      const emptyAfter = await confirmVaultEmptyAfterUndo(latestPhotos);
      await clearJournal();
      return emptyAfter;
    }
    await restoreVaultSnapshot(snapshot, latestPhotos);
    await clearJournal();
    return false;
  };
  const fail = async (message, verification) => {
    let stillEmpty = false;
    try { stillEmpty = await rollback(); }
    catch { throw Error('The import failed and the Vault could not be cleaned up yet. Reload the app to finish recovery.'); }
    const tail = snapshot.emptyStart
      ? (stillEmpty ? ' Your Vault is still empty.' : ' Newer data on this device was kept.')
      : ' Your original records and photos were restored unchanged.';
    const failure = Error(message + tail);
    failure.rolledBack = true;
    if (verification) failure.verification = verification;
    throw failure;
  };
  let result, check = null;
  let wrote = true;
  const staged = {
    snapshot, photos: snapshot._photos ?? null,
    beforeWrite: () => { wrote = false; },
    markWritten: () => { wrote = true; },
    recordIncoming: (watchIds, photoIds, incomingKeys) => {
      try {
        if (watchIds) snapshot.incomingWatchIds = watchIds;
        if (photoIds) snapshot.incomingPhotoIds = photoIds;
        if (incomingKeys) snapshot.incomingKeys = incomingKeys;
        // Never store full watch copies (incomingWatches) in the journal; intendedKeys/writtenKeys
        // store compact length + SHA-256 digests so large imports stay well within localStorage quota.
        localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(snapshot));
      } catch { /* Best effort metadata. */ }
    },
    // Records exactly what the import has written so far, so recovery can tell the import's own writes
    // apart from changes made after an interruption.
    recordWritten: () => recordJournalWrites(latestPhotos, snapshot)
  };
  try {
    result = await work(staged);
    if (verify) check = await verify(result, snapshot);
  } catch (error) {
    if (!wrote) {
      await clearJournal();
      const stillEmpty = snapshot.emptyStart ? await confirmVaultEmptyAfterUndo(latestPhotos) : false;
      const tail = snapshot.emptyStart
        ? (stillEmpty ? ' Your Vault is still empty.' : '')
        : ' Your original records and photos were restored unchanged.';
      const failure = Error((error?.message ?? String(error)) + tail);
      failure.rolledBack = true;
      throw failure;
    }
    await fail(error?.message ?? String(error));
  }
  if (verificationFailed(check)) {
    await fail('The imported records did not match the backup.', check);
  }
  await clearJournal();
  return { result, check, rolledBack: false };
}

const stable = value => {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => JSON.stringify(k) + ':' + stable(value[k])).join(',') + '}';
  }
  return JSON.stringify(value ?? null);
};
const same = (a, b) => stable(a) === stable(b);
const list = value => (Array.isArray(value) ? value : []);
const obj = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function referencedWatchIds(collection, prefs) {
  const c = obj(collection);
  const ids = new Set();
  for (const w of list(c.watches)) if (w?.id) ids.add(String(w.id));
  // Conflicts are stored as [left, right] pairs of watch records with the same id.
  for (const w of list(c.conflicts)) {
    if (Array.isArray(w)) { for (const side of w) if (side?.id) ids.add(String(side.id)); }
    else if (w?.id) ids.add(String(w.id));
  }
  for (const w of list(c.held)) if (w?.id) ids.add(String(w.id));
  for (const id of Object.keys(readArchive(prefs))) if (id) ids.add(String(id));
  return ids;
}

function attachedPhotos(collection, prefs) {
  const photos = obj(obj(collection).vault_photos?.photos);
  const refs = referencedWatchIds(collection, prefs);
  const kept = {};
  for (const [id, value] of Object.entries(photos)) {
    if (refs.has(String(id))) kept[id] = value;
  }
  return kept;
}

export function vaultIsEmpty(bundle) {
  const c = obj(bundle?.collection);
  return !list(c.watches).length && !list(c.conflicts).length && !list(c.held).length &&
    !Object.keys(attachedPhotos(c, bundle?.prefs)).length && !list(bundle?.wishlist).length &&
    !Object.keys(obj(c.vault_extras?.serials)).length && !Object.keys(obj(c.vault_extras?.wear)).length &&
    !list(c.binders?.binders).length && !list(c.value_history).length &&
    !Object.keys(readArchive(bundle?.prefs)).length;
}

const RECORD_CHECKS = {
  record_ids: 'Watch record IDs',
  record_content: 'Watch record content',
  photo_associations: 'Photo associations',
  serial_numbers: 'Serial number associations',
  service_history: 'Service history entries',
  purchase_estimates: 'Purchase amounts and estimates',
  wishlist_targets: 'Wishlist entries and targets',
  binders: 'Binder names and assignments',
  value_history: 'Historical valuations',
  preferences: 'Preferences',
  archived_records: 'Archived watch records (reasons and dates)',
  active_totals: 'Active collection totals (excluding archived)',
  conflicts: 'Ownership conflicts'
};

// Compares the bundle with what is stored now, record by record, not just by totals.
// mode 'empty': the Vault was empty, so every restored record must equal the bundle.
// mode 'merge': the Vault already had records. Saved details win, so each restored record must equal the
// saved record where one existed (with missing details filled from the bundle) and the bundle record otherwise.
export function verifyRecords({ bundle, before, after, mode }) {
  const empty = mode === 'empty';
  const bc = obj(bundle.collection), fc = obj(before?.collection), ac = obj(after.collection);
  const byIdMap = watches => new Map(list(watches).map(w => [w.id, w]));
  const bundleWatches = byIdMap(bc.watches), beforeWatches = byIdMap(fc.watches), afterWatches = byIdMap(ac.watches);
  const problems = Object.fromEntries(Object.keys(RECORD_CHECKS).map(key => [key, []]));
  const expectedIds = new Set([...bundleWatches.keys(), ...(empty ? [] : beforeWatches.keys())]);
  for (const id of expectedIds) if (!afterWatches.has(id)) problems.record_ids.push(id + ' is missing');
  for (const id of afterWatches.keys()) if (!expectedIds.has(id)) problems.record_ids.push(id + ' was not expected');

  const missing = value => value == null || value === '' || (Array.isArray(value) && !value.length);
  for (const id of expectedIds) {
    const restored = afterWatches.get(id);
    if (!restored) continue;
    const incoming = bundleWatches.get(id), saved = empty ? undefined : beforeWatches.get(id);
    if (saved && incoming) {
      // Saved details take priority; details missing on the saved record may be filled from the bundle.
      for (const [field, value] of Object.entries(saved)) {
        if (field === 'vault' || !missing(value)) {
          if (field !== 'vault' && !same(restored[field], value)) problems.record_content.push(id + ' ' + field + ' changed');
        } else if (!missing(incoming[field]) && !same(restored[field], incoming[field])) {
          problems.record_content.push(id + ' ' + field + ' was not filled from the bundle');
        }
      }
      const savedServices = list(saved.vault?.services), inServices = list(incoming.vault?.services);
      const wantServices = savedServices.length ? savedServices : inServices;
      if (!same(list(restored.vault?.services), wantServices)) problems.service_history.push(id);
      if (saved.purchase != null && restored.purchase !== saved.purchase) problems.purchase_estimates.push(id + ' purchase');
      if (saved.estimate != null && restored.estimate !== saved.estimate) problems.purchase_estimates.push(id + ' estimate');
    } else {
      const source = saved ?? incoming;
      if (!same(restored, source)) problems.record_content.push(id);
      if (!same(list(restored.vault?.services), list(source.vault?.services))) problems.service_history.push(id);
      if (restored.purchase !== source.purchase || restored.estimate !== source.estimate) problems.purchase_estimates.push(id);
    }
  }

  // Photos: count and linkage. In merge mode a photo already on this device is kept.
  const bundlePhotos = obj(bc.vault_photos?.photos), beforePhotos = obj(fc.vault_photos?.photos), afterPhotos = obj(ac.vault_photos?.photos);
  const expectedPhotos = empty ? { ...bundlePhotos } : { ...beforePhotos, ...bundlePhotos };
  if (Object.keys(expectedPhotos).length !== Object.keys(afterPhotos).length) {
    problems.photo_associations.push('expected ' + Object.keys(expectedPhotos).length + ' photos, found ' + Object.keys(afterPhotos).length);
  }
  for (const [id, data] of Object.entries(expectedPhotos)) {
    if (!(id in afterPhotos)) problems.photo_associations.push('photo for ' + id + ' is missing');
    else if (afterPhotos[id] !== data) problems.photo_associations.push('photo for ' + id + ' does not match');
  }

  const serialsOf = c => obj(c.vault_extras?.serials);
  const expectedSerials = empty ? serialsOf(bc) : { ...serialsOf(bc), ...serialsOf(fc) };
  const afterSerials = serialsOf(ac);
  for (const [id, serial] of Object.entries(expectedSerials)) if (afterSerials[id] !== serial) problems.serial_numbers.push(id);
  for (const id of Object.keys(afterSerials)) if (!(id in expectedSerials)) problems.serial_numbers.push(id + ' unexpected');

  const wishMap = entries => new Map(list(entries).map(w => [w.id, w]));
  const bw = wishMap(bundle.wishlist), fw = wishMap(before?.wishlist), aw = wishMap(after.wishlist);
  const wishIds = new Set([...bw.keys(), ...(empty ? [] : fw.keys())]);
  for (const id of wishIds) {
    const want = !empty && fw.has(id) ? fw.get(id) : bw.get(id);
    const got = aw.get(id);
    if (!got) problems.wishlist_targets.push(id + ' is missing');
    else if ((got.target ?? null) !== (want.target ?? null) || got.model !== want.model || got.brand !== want.brand) problems.wishlist_targets.push(id);
  }
  for (const id of aw.keys()) if (!wishIds.has(id)) problems.wishlist_targets.push(id + ' unexpected');

  const bindersOf = c => ({ binders: list(c.binders?.binders), assign: obj(c.binders?.assign) });
  const bb = bindersOf(bc), fb = bindersOf(fc), ab = bindersOf(ac);
  const wantBinders = new Map((empty ? bb.binders : [...fb.binders, ...bb.binders]).map(b => [b.id, b]));
  const gotBinders = new Map(ab.binders.map(b => [b.id, b]));
  for (const [id, binder] of wantBinders) {
    if (!gotBinders.has(id)) problems.binders.push('binder ' + (binder.name ?? id) + ' is missing');
    else if (gotBinders.get(id).name !== binder.name) problems.binders.push('binder ' + id + ' name changed');
  }
  const wantAssign = empty ? bb.assign : { ...bb.assign, ...fb.assign };
  const known = new Set([...afterWatches.keys()]);
  for (const [id, binder] of Object.entries(wantAssign)) {
    if (!known.has(id) || !gotBinders.has(binder)) continue;
    if (ab.assign[id] !== binder) problems.binders.push('assignment for ' + id);
  }

  const historyOf = c => new Map(list(c.value_history).map(p => [p.date, p]));
  const bh = historyOf(bc), fh = historyOf(fc), ah = historyOf(ac);
  const wantHistory = empty ? bh : new Map([...bh, ...fh]);
  for (const [date, point] of wantHistory) {
    const got = ah.get(date);
    if (!got || !same({ ...got, date: undefined }, { ...point, date: undefined })) problems.value_history.push(date);
  }

  const ap = obj(after.prefs);
  const { prefs: wantPrefs, archive: archiveSummary } = archivePlan(before, bundle, mode);
  for (const [key, value] of Object.entries(wantPrefs)) {
    if (key === 'archived') continue;
    if (!same(ap[key], value)) problems.preferences.push(key);
  }

  // Verify every archived watch record (reason and archived_on date) individually by watch ID.
  const wantArchive = archiveSummary.merged;
  const gotArchive = readArchive(ap);
  for (const [id, want] of Object.entries(wantArchive)) {
    const got = gotArchive[id];
    if (!got) problems.archived_records.push(id + ' is missing');
    else {
      if (got.reason !== want.reason) problems.archived_records.push(id + ' reason mismatch (' + got.reason + ' vs ' + want.reason + ')');
      if (got.archived_on !== want.archived_on) problems.archived_records.push(id + ' date mismatch (' + got.archived_on + ' vs ' + want.archived_on + ')');
    }
  }
  for (const id of Object.keys(gotArchive)) {
    if (!(id in wantArchive)) problems.archived_records.push(id + ' unexpected');
  }

  // Verify active collection totals exclude archived watches after migration.
  const { active: afterActive, archived: afterArchived } = splitArchive([...afterWatches.values()], gotArchive);
  const expectedMergedWatches = [];
  for (const id of expectedIds) {
    const incoming = bundleWatches.get(id), saved = empty ? undefined : beforeWatches.get(id);
    if (saved && incoming) {
      const combined = { ...saved };
      for (const field of ['purchase', 'estimate']) if (missing(saved[field]) && !missing(incoming[field])) combined[field] = incoming[field];
      expectedMergedWatches.push(combined);
    } else expectedMergedWatches.push(saved ?? incoming);
  }
  const { active: wantActive, archived: wantArchived } = splitArchive(expectedMergedWatches, wantArchive);
  const sumField = (items, field) => items.reduce((sum, w) => sum + (w[field] ?? 0), 0);
  if (afterActive.length !== wantActive.length) problems.active_totals.push('active count ' + afterActive.length + ' != ' + wantActive.length);
  if (afterArchived.length !== wantArchived.length) problems.active_totals.push('archived count ' + afterArchived.length + ' != ' + wantArchived.length);
  if (sumField(afterActive, 'estimate') !== sumField(wantActive, 'estimate')) problems.active_totals.push('active estimate total mismatch');
  if (sumField(afterActive, 'purchase') !== sumField(wantActive, 'purchase')) problems.active_totals.push('active purchase total mismatch');
  if (after.counts) {
    if (after.counts.active_watches !== afterActive.length) problems.active_totals.push('counts.active_watches mismatch');
    if (after.counts.archived_watches !== afterArchived.length) problems.active_totals.push('counts.archived_watches mismatch');
    if (after.counts.active_valuation_total_cents !== sumField(afterActive, 'estimate')) problems.active_totals.push('counts.active_valuation_total_cents mismatch');
    if (after.counts.active_purchase_total_cents !== sumField(afterActive, 'purchase')) problems.active_totals.push('counts.active_purchase_total_cents mismatch');
  }

  const conflictKey = pair => list(pair).map(w => w?.id).join('|') + ':' + stable(pair);
  const wantConflicts = new Set([...(empty ? [] : list(fc.conflicts)), ...list(bc.conflicts)].map(conflictKey));
  const gotConflicts = new Set(list(ac.conflicts).map(conflictKey));
  for (const key of wantConflicts) if (!gotConflicts.has(key)) problems.conflicts.push(key.split(':')[0]);

  const rows = Object.entries(RECORD_CHECKS).map(([key, label]) => ({
    key, label, issues: problems[key].length, status: problems[key].length ? 'MISMATCH' : 'PASS',
    detail: problems[key].slice(0, 5).join(', ')
  }));
  return {
    mode: empty ? 'empty' : 'merge',
    rows,
    archiveSummary: {
      archivedImported: archiveSummary.archivedImported,
      archivedPreserved: archiveSummary.archivedPreserved,
      archivedTotal: archiveSummary.archivedTotal,
      classificationChanges: archiveSummary.classificationChanges,
      archiveConflicts: archiveSummary.archiveConflicts
    },
    status: rows.every(row => row.status === 'PASS') ? 'PASS' : 'MISMATCH'
  };
}

function strictJson(key, raw, fallback) {
  if (raw == null) return fallback;
  try { return JSON.parse(raw); }
  catch { throw Error('Stored Vault data (' + key + ') is damaged and cannot be read. Repair or keep a copy before exporting.'); }
}

async function captureBundle(db, latestPhotos) {
  const date = today();
  const changeToken = readChangeToken();
  const snapshot = captureLocal(db);
  snapshot.date = date;
  snapshot.changeToken = changeToken;
  snapshot.portfolio = backupPortfolio(snapshot.current.watches, snapshot.read);
  snapshot.photos = await (await latestPhotos()).exportAll();
  return snapshot;
}


function photosLockedFromInterruptedSetup() {
  try {
    if (typeof localStorage === 'undefined') return false;
    if (localStorage.getItem('mrtictoctalk:vault-sealed:v1') !== null) return false;
    const staging = localStorage.getItem('mrtictoctalk:vault-sealed-staging:v1');
    if (staging === null) return false;
    try { return JSON.parse(staging)?.format === 'mrtictoctalk-vault-at-rest-v1'; } catch { return false; }
  } catch { return true; }
}

export async function buildBundle({ db, latestPhotos, snapshot }) {
  if (photosLockedFromInterruptedSetup()) {
    throw Error('Your photos are locked from an interrupted passphrase setup. Restore them with that passphrase before saving a backup.');
  }
  const source = snapshot ?? await captureBundle(db, latestPhotos);
  const { current } = source;
  const { withPhotos } = await import('../assets/js/vault-photos.js');
  const { withExtras, openExtras } = await import('../assets/js/vault-wear-log.js');
  const records = backupText(current, source.date);
  const data = JSON.stringify({ ...JSON.parse(records), ...source.portfolio });
  const refs = referencedWatchIds(current, source.read(PREFS, {}));
  const exportPhotos = {};
  for (const [id, value] of Object.entries(obj(source.photos))) {
    if (refs.has(String(id))) exportPhotos[id] = value;
  }
  const collection = JSON.parse(withPhotos(withExtras(data, openExtras(source).load()), exportPhotos));
  const wishlist = source.read(WISHLIST_KEY, []);
  if (!Array.isArray(wishlist)) throw Error('Stored Wishlist data is damaged and cannot be read.');
  const bundle = {
    format: BUNDLE_FORMAT, version: 1, backup_format_version: FORMAT_VERSION, app_version: APP_VERSION,
    exported_on: new Date().toISOString(),
    collection,
    wishlist,
    prefs: source.read(PREFS, {}),
    recovery_copy: source.getItem(RECOVERY_KEY),
    dismissed_ownership: source.getItem(DISMISSED_KEY)
  };
  bundle.counts = countBundle(bundle);
  return bundle;
}

// Counts used by the side-by-side migration verification report.
export function countBundle(bundle) {
  const c = bundle.collection ?? {};
  const watches = Array.isArray(c.watches) ? c.watches : [];
  const extras = c.vault_extras ?? {};
  const wear = extras.wear ?? {};
  const binders = c.binders ?? {};
  const archive = readArchive(bundle.prefs);
  const { active: activeWatches, archived: archivedWatches } = splitArchive(watches, archive);
  const valued = watches.filter(w => w.purchase != null || w.estimate != null);
  const activeValued = activeWatches.filter(w => w.purchase != null || w.estimate != null);
  return {
    watch_records: watches.length,
    active_watches: activeWatches.length,
    archived_watches: archivedWatches.length,
    owner_photos: Object.keys(attachedPhotos(c, bundle.prefs)).length,
    wishlist: Array.isArray(bundle.wishlist) ? bundle.wishlist.length : 0,
    wrist_check_days: Object.keys(wear).length,
    wrist_check_entries: Object.values(wear).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0),
    serial_numbers: Object.keys(extras.serials ?? {}).length,
    binders: Array.isArray(binders.binders) ? binders.binders.length : 0,
    binder_assignments: Object.keys(binders.assign ?? {}).length,
    valuations: valued.length,
    valuation_total_cents: valued.reduce((sum, w) => sum + (w.estimate ?? 0), 0),
    purchase_total_cents: valued.reduce((sum, w) => sum + (w.purchase ?? 0), 0),
    active_valuation_total_cents: activeValued.reduce((sum, w) => sum + (w.estimate ?? 0), 0),
    active_purchase_total_cents: activeValued.reduce((sum, w) => sum + (w.purchase ?? 0), 0),
    service_records: watches.reduce((sum, w) => sum + (Array.isArray(w.vault?.services) ? w.vault.services.length : 0), 0),
    value_history_points: Array.isArray(c.value_history) ? c.value_history.length : 0,
    conflicts: Array.isArray(c.conflicts) ? c.conflicts.length : 0,
    held_records: Array.isArray(c.held) ? c.held.length : 0,
    preferences: Object.keys(bundle.prefs ?? {}).length,
    recovery_copy: bundle.recovery_copy ? 1 : 0
  };
}

// Expected counts after merging a bundle into the Vault that was here before the import.
// Saved records win when IDs match; incoming records and entries are added when they are new.
export function expectedMergedCounts(before, bundle) {
  const fc = obj(before?.collection), bc = obj(bundle?.collection);
  const saved = list(fc.watches), incoming = list(bc.watches);
  const savedById = new Map(saved.map(w => [w.id, w]));
  const incomingById = new Map(incoming.map(w => [w.id, w]));
  const missing = value => value == null || value === '' || (Array.isArray(value) && !value.length);
  const merged = [];
  for (const id of new Set([...savedById.keys(), ...incomingById.keys()])) {
    const prior = savedById.get(id), next = incomingById.get(id);
    if (!prior) { merged.push(next); continue; }
    if (!next) { merged.push(prior); continue; }
    const combined = { ...prior };
    for (const field of ['purchase', 'estimate']) if (missing(prior[field]) && !missing(next[field])) combined[field] = next[field];
    const priorServices = list(prior.vault?.services), nextServices = list(next.vault?.services);
    combined.vault = { ...(prior.vault ?? next.vault ?? {}), services: priorServices.length ? priorServices : nextServices };
    merged.push(combined);
  }
  const unionKeys = (a, b) => new Set([...Object.keys(obj(a)), ...Object.keys(obj(b))]).size;
  const wearDays = new Set([...Object.keys(obj(fc.vault_extras?.wear)), ...Object.keys(obj(bc.vault_extras?.wear))]);
  const wearEntries = [...wearDays].reduce((sum, day) => {
    const a = list(fc.vault_extras?.wear?.[day]), b = list(bc.vault_extras?.wear?.[day]);
    return sum + Math.max(a.length, b.length);
  }, 0);
  const binderIds = new Set([...list(fc.binders?.binders), ...list(bc.binders?.binders)].map(b => b.id));
  const historyDates = new Set([...list(fc.value_history), ...list(bc.value_history)].map(p => p.date));
  const conflictKeys = new Set([...list(fc.conflicts), ...list(bc.conflicts)].map(pair => stable(pair)));
  const heldKeys = new Set([...list(fc.held), ...list(bc.held)].map(item => stable(item)));
  const mergedPrefs = archivePlan(before, bundle, 'merge');
  const { active: activeMerged, archived: archivedMerged } = splitArchive(merged, mergedPrefs.archive.merged);
  const valued = merged.filter(w => w.purchase != null || w.estimate != null);
  const activeValued = activeMerged.filter(w => w.purchase != null || w.estimate != null);
  return {
    watch_records: merged.length,
    active_watches: activeMerged.length,
    archived_watches: archivedMerged.length,
    owner_photos: unionKeys(fc.vault_photos?.photos, bc.vault_photos?.photos),
    wishlist: new Set([...list(before?.wishlist), ...list(bundle?.wishlist)].map(w => w.id)).size,
    wrist_check_days: wearDays.size,
    wrist_check_entries: wearEntries,
    serial_numbers: unionKeys(fc.vault_extras?.serials, bc.vault_extras?.serials),
    binders: binderIds.size,
    binder_assignments: new Set([...Object.keys(obj(bc.binders?.assign)), ...Object.keys(obj(fc.binders?.assign))]).size,
    valuations: valued.length,
    valuation_total_cents: valued.reduce((sum, w) => sum + (w.estimate ?? 0), 0),
    purchase_total_cents: valued.reduce((sum, w) => sum + (w.purchase ?? 0), 0),
    active_valuation_total_cents: activeValued.reduce((sum, w) => sum + (w.estimate ?? 0), 0),
    active_purchase_total_cents: activeValued.reduce((sum, w) => sum + (w.purchase ?? 0), 0),
    service_records: merged.reduce((sum, w) => sum + list(w.vault?.services).length, 0),
    value_history_points: historyDates.size,
    conflicts: conflictKeys.size,
    held_records: heldKeys.size,
    preferences: Object.keys(mergedPrefs.prefs).length,
    recovery_copy: (typeof before?.recovery_copy === 'string' || typeof bundle?.recovery_copy === 'string') ? 1 : 0
  };
}

export const COUNT_LABELS = {
  watch_records: 'Watch records', active_watches: 'Active watches', archived_watches: 'Archived watches',
  owner_photos: 'Owner photos', wishlist: 'Wishlist entries',
  wrist_check_days: 'Wrist Check days', wrist_check_entries: 'Wrist Check entries', serial_numbers: 'Serial numbers',
  binders: 'Binders', binder_assignments: 'Binder assignments', valuations: 'Watches with a valuation or purchase price',
  valuation_total_cents: 'Valuation total (cents)', purchase_total_cents: 'Purchase total (cents)',
  active_valuation_total_cents: 'Active valuation total (cents)', active_purchase_total_cents: 'Active purchase total (cents)',
  service_records: 'Service records', value_history_points: 'Value history points', conflicts: 'Conflicting records',
  held_records: 'Held unreadable records', preferences: 'Preferences', recovery_copy: 'Recovery copy'
};

export const ACTIVE_COUNT_KEYS = Object.freeze([
  'active_watches', 'archived_watches', 'active_valuation_total_cents', 'active_purchase_total_cents'
]);

export function normalizeBackupCounts(bundle, computed = countBundle(bundle)) {
  const stored = bundle.counts;
  const counts = {}, derivedKeys = [], invalidKeys = [];
  if (stored != null && obj(stored) !== stored) invalidKeys.push('counts');
  for (const key of Object.keys(computed)) {
    if (stored == null || !Object.hasOwn(stored, key) || stored[key] === undefined) {
      counts[key] = computed[key];
      derivedKeys.push(key);
    } else {
      counts[key] = stored[key];
      if (!Number.isFinite(counts[key]) || counts[key] < 0) invalidKeys.push(key);
    }
  }
  return { counts, derivedKeys, invalidKeys, legacy: derivedKeys.length > 0 };
}

function archivePlan(before, bundle, mode) {
  const existing = new Set(list(before?.collection?.watches).map(w => w.id));
  const sharedIds = new Set(list(bundle.collection?.watches).map(w => w?.id).filter(id => existing.has(id)));
  return mergePreferences(before?.prefs, bundle.prefs, { mode, sharedIds });
}

export function restoreQuestion(before, bundle, mode) {
  if (mode === 'empty') return 'Import this Full Vault bundle into your empty Vault?';
  const changes = archivePlan(before, bundle, mode).archive.classificationChanges;
  const n = changes.filter(change => change.before !== change.result).length;
  return 'Merge this Full Vault bundle into your existing Vault? Saved details are kept when records match.' +
    (n ? ' ' + n + ' watch(es) would change between active and archived. Your newer archive decisions on this device are kept.' : '');
}

// Check the source independently of merged totals, while the rollback journal is still live.
export async function restoreVerifiedBundle(bundle, before, { db, latestPhotos, reloadWishlist }) {
  // The caller's copy of the Vault was read before the confirm dialog and before the exclusive lock.
  // Read the Vault again here, inside the lock, so a watch added meanwhile is never merged over.
  const liveNow = await buildBundle({ db, latestPhotos });
  if (!vaultIsEmpty(before) || !vaultIsEmpty(liveNow)) throw Error(NOT_EMPTY_IMPORT_MESSAGE);
  const mode = 'empty';
  let normalized, source;
  const { check } = await stagedImport(latestPhotos, staged => importBundle(bundle, {
    db, latestPhotos, reloadWishlist, mode, staged,
    onValidated() {
      const computed = countBundle(bundle);
      normalized = normalizeBackupCounts(bundle, computed);
      source = compareCounts(normalized.counts, computed);
    }
  }), async restoredCounts => {
    const after = await buildBundle({ db, latestPhotos });
    const { counts: original, derivedKeys, invalidKeys } = normalized;
    const expectedCounts = mode === 'merge' ? expectedMergedCounts(before, bundle) : original;
    const counts = compareCounts(expectedCounts, restoredCounts);
    const records = verifyRecords({ bundle, before, after, mode });
    const sourceValid = !invalidKeys.length && source.status === 'PASS';
    const pass = sourceValid && counts.status === 'PASS' && records.status === 'PASS';
    return {
      rows: sourceValid ? counts.rows : source.rows, sourceValid, mode, records, derivedKeys, invalidKeys,
      archiveSummary: records.archiveSummary,
      formatVersion: bundle.backup_format_version ?? 1, status: pass ? 'PASS' : 'MISMATCH'
    };
  });
  return check;
}

export function compareCounts(original, restored) {
  const rows = Object.keys(COUNT_LABELS).map(key => {
    const a = original?.[key], b = restored?.[key];
    const equal = a === b && (a === undefined || (Number.isFinite(a) && a >= 0));
    return { key, label: COUNT_LABELS[key], original: a, restored: b, status: equal ? 'PASS' : 'MISMATCH' };
  });
  return { rows, status: rows.every(row => row.status === 'PASS') ? 'PASS' : 'MISMATCH' };
}

export const ENCRYPTED_DAMAGED_MESSAGE =
  'This encrypted backup file is damaged or incomplete (it may have been cut off during download or copying). Nothing was changed. Try the original encrypted backup file again.';

// A truncated .cvault file is no longer valid JSON, so it cannot be recognised by its format field.
// Encrypted backups always start with the envelope, so look for its format marker in the text.
export function looksLikeEncryptedBackup(raw, name = '') {
  if (typeof raw !== 'string') return false;
  if (isEncryptedBackup(raw)) return true;
  const head = raw.slice(0, 4096);
  if (/"format"\s*:\s*"mrtictoctalk-vault-encrypted-v1"/.test(head)) return true;
  return /\.cvault$/i.test(String(name)) && /^\s*\{/.test(head);
}

export function readBundle(raw) {
  let data;
  try { data = JSON.parse(raw); }
  catch {
    if (looksLikeEncryptedBackup(raw)) throw Error(ENCRYPTED_DAMAGED_MESSAGE);
    throw Error('This file is not a Full Vault bundle.');
  }
  if (data && typeof data === 'object' && data.format === 'mrtictoctalk-vault-encrypted-v1') throw Error(ENCRYPTED_DAMAGED_MESSAGE);
  if (!data || data.format !== BUNDLE_FORMAT) return null;
  if (data.version !== 1 || !data.collection || typeof data.collection !== 'object') throw Error('This Full Vault bundle could not be read. Nothing was changed.');
  return data;
}

export async function countStored({ db, latestPhotos }) {
  return (await buildBundle({ db, latestPhotos })).counts;
}

// Restores a bundle by merging into this device. Saved details win on conflicts, matching the normal import.
export async function importBundle(bundle, { db, latestPhotos, reloadWishlist, mode = 'merge', onValidated, staged }) {
  staged?.beforeWrite?.();
  const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
  const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
  const apart = splitPhotos(JSON.stringify(bundle.collection));
  const { main, extras, portfolio } = splitBackup(apart.rest);
  const incoming = { ...parseBackup(main), backed_up_on: '' };
  staged?.recordIncoming?.(
    incoming.watches.map(w => w.id),
    apart.photos ? Object.keys(apart.photos) : [],
    snapshotKeys().filter(k => k !== IMPORT_JOURNAL_KEY),
    incoming.watches
  );
  // Validate every photo in the bundle before anything is written.
  const bundlePhotos = [];
  if (apart.photos) {
    for (const [id, data] of Object.entries(apart.photos)) {
      const full = jpegFromDataUrl(data);
      if (!full) throw Error('A photo in this Full Vault bundle could not be read. Nothing was changed.');
      bundlePhotos.push([id, full]);
    }
  }
  if (apart.skipped) throw Error('This Full Vault bundle contains photos that could not be read. Nothing was changed.');
  if (mode === 'empty') {
    const incomingTextSize = apart.rest.length
      + JSON.stringify(bundle.wishlist ?? []).length
      + JSON.stringify(bundle.prefs ?? {}).length
      + (typeof bundle.recovery_copy === 'string' ? bundle.recovery_copy.length : 0);
    const probeLength = Math.max(1024, vaultStatus().enabled ? Math.ceil(incomingTextSize * 1.5) : incomingTextSize);
    try {
      localStorage.setItem(SPACE_CHECK_KEY, 'x'.repeat(probeLength));
      localStorage.removeItem(SPACE_CHECK_KEY);
    } catch {
      try { localStorage.removeItem(SPACE_CHECK_KEY); } catch { /* Ignore. */ }
      throw Error('Not enough browser storage space is free to import this Full Vault backup. Nothing was changed. Free up space and try again.');
    }
    if (bundlePhotos.length && typeof navigator !== 'undefined' && typeof navigator.storage?.estimate === 'function') {
      try {
        const est = await navigator.storage.estimate();
        const photoBytes = bundlePhotos.reduce((sum, [, blob]) => sum + (blob?.size ?? 0), 0);
        if (est && typeof est.quota === 'number' && typeof est.usage === 'number' && est.quota > 0 && (est.quota - est.usage) < photoBytes) {
          throw Error('Not enough browser storage space is free to import the photos in this Full Vault backup. Nothing was changed. Free up space and try again.');
        }
      } catch (err) {
        if (/not enough browser storage space/i.test(String(err?.message || ''))) throw err;
      }
    }
  }
  const current = db.load();
  const beforePhotos = staged?.photos ?? null;
  onValidated?.();
  const restoreAction = current.error ? 'replace' : 'merge';
  const predictedCol = await predictCollectionWrites(incoming, restoreAction);
  if (predictedCol.length) await recordJournalIntent({ keys: { [COL_KEY]: predictedCol } });
  staged?.markWritten?.();
  const result = await db.restore(incoming, restoreAction, current.revision);
  await recordJournalWrites(latestPhotos, staged?.snapshot);
  const restored = await reconcileImportDate(db, current, result);
  await recordJournalWrites(latestPhotos, staged?.snapshot);
  if (apart.photos) {
    const photoStore = await latestPhotos();
    // Keep every owner photo in the bundle, including photos whose watch record is held or missing.
    for (const [id, full] of bundlePhotos) {
      const preparedPhoto = { full, ...await thumbFromBlob(full) };
      await recordJournalIntent({ photos: { [id]: preparedPhoto } });
      await photoStore.set(id, preparedPhoto);
      await recordJournalWrites(latestPhotos, staged?.snapshot);
    }
  }
  if (extras) {
    const store = openExtras();
    const nextExtras = mergeExtras(store.load(), extras);
    await recordJournalIntent({ keys: { [EXTRAS_KEY]: JSON.stringify(nextExtras) } });
    store.save(nextExtras);
    await recordJournalWrites(latestPhotos, staged?.snapshot);
  }
  if (portfolio) {
    const pKeys = predictPortfolioWrites(portfolio, restored.watches);
    if (Object.keys(pKeys).length) await recordJournalIntent({ keys: pKeys });
    restorePortfolio(portfolio, restored.watches);
    noteChange();
    await recordJournalWrites(latestPhotos, staged?.snapshot);
  }
  if (Array.isArray(bundle.wishlist) && bundle.wishlist.length) {
    const wl = openWishlist();
    await recordJournalIntent({ keys: { [WISHLIST_KEY]: predictWishlistWrite(wl.load(), bundle.wishlist) } });
    await wl.merge(bundle.wishlist);
    await recordJournalWrites(latestPhotos, staged?.snapshot);
    try { reloadWishlist?.(); } catch { /* Display refresh must not roll back a saved import. */ }
  }
  if (mode === 'empty' || obj(bundle.prefs) === bundle.prefs) {
    const existingPrefs = readLocal(PREFS, {});
    const { prefs: nextPrefs } = mergePreferences(existingPrefs, bundle.prefs, { mode: current.error ? 'replace' : mode });
    const nextPrefsJson = JSON.stringify(nextPrefs);
    await recordJournalIntent({ keys: { [PREFS]: nextPrefsJson } });
    localStorage.setItem(PREFS, nextPrefsJson);
    await recordJournalWrites(latestPhotos, staged?.snapshot);
  }
  if (typeof bundle.recovery_copy === 'string' && localStorage.getItem(RECOVERY_KEY) === null) {
    await recordJournalIntent({ keys: { [RECOVERY_KEY]: bundle.recovery_copy } });
    localStorage.setItem(RECOVERY_KEY, bundle.recovery_copy);
    await recordJournalWrites(latestPhotos, staged?.snapshot);
  }
  if (typeof bundle.dismissed_ownership === 'string' && localStorage.getItem(DISMISSED_KEY) === null) {
    await recordJournalIntent({ keys: { [DISMISSED_KEY]: bundle.dismissed_ownership } });
    localStorage.setItem(DISMISSED_KEY, bundle.dismissed_ownership);
    await recordJournalWrites(latestPhotos, staged?.snapshot);
  }
  // Confirm the import is really saved before any migration report can say PASS.
  try {
    await flushEncrypted();
    if (vaultStatus().enabled) await verifyPersisted();
    else {
      // Without passphrase protection, read the stored records back from this device.
      for (const key of [WISHLIST_KEY, PREFS]) {
        const value = localStorage.getItem(key);
        if (value !== null && key === WISHLIST_KEY) JSON.parse(value);
      }
      const check = db.load();
      if (check.error) throw Error(check.error);
    }
  } catch (error) {
    const failure = Error('The imported data could not be saved and read back on this device: ' + (error?.message ?? error) +
      ' The migration did NOT pass. Keep your original data and do not erase it.');
    failure.migrationFailed = true;
    throw failure;
  }
  return countStored({ db, latestPhotos });
}

// Builds the side-by-side report. A failed save always produces FAILED, never PASS.
export async function migrationReport(original, restore) {
  let restored;
  try { restored = await restore(); }
  catch (error) {
    return { status: 'FAILED', rows: [], error: error?.message ?? String(error) };
  }
  return compareCounts(original, restored);
}

const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};

export function renderReport(host, report, heading = 'Restore verification report') {
  host.replaceChildren();
  host.hidden = false;
  const modeNote = report.mode === 'empty'
    ? 'Mode: import into an empty Vault. Every restored record should match the bundle exactly.'
    : report.mode === 'merge'
      ? 'Mode: merge into a Vault that already had records. Saved details win when records match, so restored records are checked against your saved records first.'
      : '';
  const verdict = make('p', report.status === 'PASS'
    ? 'PASS: every count and every individual record matches. Only erase the old copy after you have checked this report and your collection yourself.'
    : report.status === 'FAILED'
      ? 'FAILED: ' + (report.error ?? 'the imported data could not be saved.') + ' Do not erase the original data.'
      : 'MISMATCH: some counts differ. Do not erase the original data. Import the bundle again or check the file.',
  'migration-verdict ' + String(report.status).toLowerCase());
  verdict.setAttribute('role', 'status');
  const table = make('table', undefined, 'migration-report');
  const head = make('tr');
  const expected = report.mode === 'merge' && report.sourceValid ? 'Expected after merge' : 'Original bundle';
  const actual = report.sourceValid === false ? 'Backup contents' : 'Restored here';
  for (const label of ['Item', expected, actual, 'Status']) {
    const th = make('th', label); th.scope = 'col'; head.append(th);
  }
  const thead = make('thead'); thead.append(head); table.append(thead);
  const body = make('tbody');
  for (const row of report.rows ?? []) {
    const tr = make('tr');
    const th = make('th', row.label); th.scope = 'row';
    tr.append(th, make('td', String(row.original)), make('td', String(row.restored)), make('td', row.status));
    body.append(tr);
  }
  table.append(body);
  host.append(make('h3', heading));
  if (report.formatVersion) host.append(make('p', 'Backup format version ' + report.formatVersion +
    (report.formatVersion === 1 ? ' (older format)' : '')));
  if (report.derivedKeys?.length) host.append(make('p', 'Older backup format: ' + report.derivedKeys.length +
    ' verification totals were calculated from the backup contents because this backup was made before those totals existed.'));
  if (modeNote) host.append(make('p', modeNote, 'migration-mode'));
  host.append(verdict, table);
  if (report.status === 'MISMATCH' && report.error) host.append(make('p', report.error));
  if (report.records) {
    const detail = make('table', undefined, 'migration-report migration-records');
    const dhead = make('tr');
    for (const label of ['Record check', 'Issues', 'Status']) {
      const th = make('th', label); th.scope = 'col'; dhead.append(th);
    }
    const dthead = make('thead'); dthead.append(dhead); detail.append(dthead);
    const dbody = make('tbody');
    for (const row of report.records.rows) {
      const tr = make('tr');
      const th = make('th', row.label); th.scope = 'row';
      tr.append(th, make('td', row.issues ? row.issues + (row.detail ? ' (' + row.detail + ')' : '') : '0'), make('td', row.status));
      dbody.append(tr);
    }
    detail.append(dbody);
    host.append(make('h3', 'Record by record checks'), detail);
    const arch = report.records.archiveSummary ?? report.archiveSummary;
    if (arch) {
      const conflicts = arch.archiveConflicts ?? [];
      const summaryText = 'Archived watches: ' + arch.archivedTotal + ' total (' +
        arch.archivedImported + ' imported, ' + arch.archivedPreserved + ' preserved, ' +
        conflicts.length + (conflicts.length === 1 ? ' conflict' : ' conflicts') + ').' +
        ' When both decisions have timestamps, the newer decision wins.' +
        (conflicts.length ? ' Conflicts resolved: ' + conflicts.map(c => c.id + ' (' + (c.mixedPrecision ? 'date only vs timestamp, kept local' : c.resolution) + ': ' +
          (c.resolved?.reason ?? 'active') + (c.resolved?.archived_on ? ' on ' + c.resolved.archived_on : '') + ')').join('; ') + '.' : '');
      host.append(make('p', summaryText, 'migration-archive-summary'));
      const changes = arch.classificationChanges ?? [];
      const active = changes.filter(c => c.result === 'active').length;
      host.append(make('p', 'Archive classification changes: ' + changes.length + ' (kept active: ' + active +
        ', archived: ' + (changes.length - active) + ')'));
      for (const change of changes) host.append(make('p', change.id + ': ' + change.result));
    }
  }
}

// Masked passphrase dialog built with DOM APIs only. Never uses the plain text prompt dialog, and no inline scripts or styles.
export function askPassphrase(message, confirmIt = false) {
  return new Promise(resolve => {
    const dialog = make('dialog', undefined, 'vault-passphrase-dialog');
    dialog.setAttribute('aria-labelledby', 'vault-passphrase-title');
    const form = make('form');
    form.noValidate = true;
    const title = make('h3', 'Passphrase'); title.id = 'vault-passphrase-title';
    const field = (id, text, autocomplete) => {
      const label = make('label', text); label.htmlFor = id;
      const input = make('input'); input.type = 'password'; input.id = id; input.autocomplete = autocomplete;
      input.required = true;
      return [label, input];
    };
    const [label, input] = field('vault-backup-passphrase', message, confirmIt ? 'new-password' : 'current-password');
    const confirmField = confirmIt ? field('vault-backup-passphrase-confirm', 'Type the same passphrase again', 'new-password') : null;
    const error = make('p', '', 'vault-passphrase-error'); error.setAttribute('role', 'alert');
    const buttons = make('div', undefined, 'actions');
    const ok = make('button', confirmIt ? 'Encrypt and download' : 'Open backup', 'primary'); ok.type = 'submit';
    const cancel = make('button', 'Cancel', 'secondary'); cancel.type = 'button';
    buttons.append(ok, cancel);
    form.append(title);
    if (confirmIt) {
      const warning = make('p', 'Warning: if you lose this passphrase, this encrypted backup cannot be opened. There is no way to recover or reset it. Store the passphrase somewhere safe and separate from the backup file.');
      warning.id = 'vault-passphrase-loss-warning';
      warning.setAttribute('role', 'note');
      form.append(warning);
    }
    form.append(label, input, ...(confirmField ?? []), error, buttons);
    dialog.append(form);
    let result = null;
    const finish = value => { result = value; input.value = ''; if (confirmField) confirmField[1].value = ''; dialog.close(); };
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!input.value) { error.textContent = 'Enter a passphrase.'; input.focus(); return; }
      if (confirmField && confirmField[1].value !== input.value) { error.textContent = 'The passphrases did not match. Nothing was changed.'; confirmField[1].select(); return; }
      finish(input.value);
    });
    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', () => { result = null; });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    input.focus();
  });
}

function refreshBackupStatus(db, host = byId('bundle-backup-status')) {
  if (!host || vaultStatus().locked) return;
  let current;
  try { current = db?.load(); } catch { return; }
  const dates = readLocal(EXPORT_STATUS, {});
  for (const [kind, label] of Object.entries(partialLabels)) {
    const line = byId('export-status-' + kind);
    if (line) line.textContent = 'Last ' + label + ' export: ' + (dates[kind] || 'not recorded yet') + '.';
  }
  adoptSavedDate(current?.backed_up_on);
  host.textContent = backupStatusText(verifiedBackupDate(), current?.watches?.length);
  const reminder = byId('backup-reminder');
  if (reminder && current?.watches?.length && backupNeeded()) reminder.hidden = false;
}

export function setupBundleTools({ db, latestPhotos, reload, reloadWishlist }) {
  const topSlot = byId('recommended-backup-anchor');
  const unencryptedWarning = byId('unencrypted-export-warning');
  const anchor = byId('backup-feedback');
  if ((!topSlot && !unencryptedWarning && !anchor) || byId('bundle-tools')) return;
  const section = make('div', undefined, 'bundle-tools');
  section.id = 'bundle-tools';
  section.append(make('h3', 'Recommended: Encrypted Full Vault Backup'),
    make('p', 'Recommended: export an encrypted Full Vault backup. It holds your watches, serial numbers, service records, valuations, value history, owner photos, Wrist Check, binders, Wishlist, preferences and recovery copy in one file that only opens with your passphrase.'));
  const feedback = make('p', '', 'bundle-feedback'); feedback.setAttribute('role', 'status');
  const bundleWarning = make('p', 'Privacy warning: the standard Full Vault Bundle is not encrypted. It may contain serial numbers, purchase information, photos and collection values. Downloaded files sit outside the app, so the app cannot encrypt or delete them. Keep it private, or choose the encrypted Full Vault backup.', 'privacy-warning');
  bundleWarning.id = 'unencrypted-bundle-warning';
  bundleWarning.setAttribute('role', 'note');
  const report = make('div'); report.id = 'migration-report'; report.hidden = true;
  const exportEncrypted = make('button', 'Export Encrypted Full Vault Backup (recommended)', 'primary');
  exportEncrypted.type = 'button'; exportEncrypted.id = 'export-encrypted';
  const exportBundle = make('button', 'Export Full Vault Bundle (unencrypted)', 'secondary');
  exportBundle.type = 'button'; exportBundle.id = 'export-bundle';
  const file = make('input'); file.type = 'file'; file.accept = '.json,.cvault,application/json'; file.id = 'bundle-file';
  const fileLabel = make('label', 'Import Full Vault Bundle or encrypted backup'); fileLabel.htmlFor = 'bundle-file';
  const importButton = make('button', 'Import Full Vault Bundle', 'secondary'); importButton.type = 'button';
  const actions = make('div', undefined, 'actions'); actions.append(exportEncrypted, exportBundle);
  const status = make('p');
  status.id = 'bundle-backup-status';
  section.append(status);
  for (const kind of Object.keys(partialLabels)) {
    const line = make('p');
    line.id = 'export-status-' + kind;
    section.append(line);
  }
  section.append(make('p', 'Backup format version ' + FORMAT_VERSION + ' · App version ' + APP_VERSION));
  section.append(actions, bundleWarning, fileLabel, file, importButton, feedback, report);
  exportBundle.setAttribute('aria-describedby', 'unencrypted-bundle-warning');
  if (topSlot) topSlot.replaceWith(section);
  else if (unencryptedWarning) unencryptedWarning.before(section);
  else anchor.after(section);

  refreshBackupStatus(db, status);
  const guard = async task => {
    if (vaultStatus().locked) { feedback.textContent = 'Unlock your Vault first.'; return; }
    [exportBundle, exportEncrypted, importButton].forEach(b => { b.disabled = true; });
    try { feedback.textContent = await task() ?? ''; }
    catch (error) { feedback.textContent = error.message; }
    finally { [exportBundle, exportEncrypted, importButton].forEach(b => { b.disabled = false; }); refreshBackupStatus(db, status); }
  };

  exportBundle.addEventListener('click', () => guard(async () => {
    const snapshot = await captureBundle(db, latestPhotos);
    const bundle = await buildBundle({ snapshot });
    const bundleText = JSON.stringify(bundle, null, 2) + '\n';
    if (exportBytes(bundleText) > maxBackupBytes) {
      noteChange();
      const reminder = byId('backup-reminder');
      if (reminder) reminder.hidden = false;
      return await recordsOnlyFallback(db, 'Full Vault bundle');
    }
    download(bundleText, 'MrTicTocTalk-Full-Vault-Bundle.json', 'application/json');
    if (!vaultStatus().readOnly && resetsBackupReminder('bundle') && !await markCompleteBackup(db, reload, latestPhotos, snapshot)) return changedMessage;
    return 'Backup generated: your unencrypted Full Vault bundle is ready to download. Keep it private.';
  }));

  exportEncrypted.addEventListener('click', () => guard(async () => {
    const passphrase = await askPassphrase('Choose a passphrase for this encrypted backup (at least 8 characters). If you lose it, the backup cannot be opened.', true);
    if (passphrase === null) return 'Encrypted export cancelled.';
    const snapshot = await captureBundle(db, latestPhotos);
    const bundle = await buildBundle({ snapshot });
    const encrypted = await encryptBackup(JSON.stringify(bundle), passphrase);
    const unchanged = await matchingRevision(db, latestPhotos, snapshot) !== null;
    if (exportBytes(encrypted) > maxBackupBytes) {
      noteChange();
      const reminder = byId('backup-reminder');
      if (reminder) reminder.hidden = false;
      const allowUnencrypted = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm('Your encrypted Full Vault backup is over 96 MB and cannot be saved in one encrypted file.\n\nDownload an UNENCRYPTED records-only backup (no photos) instead? Choose Cancel to save nothing.')
        : false;
      if (!allowUnencrypted) return 'Encrypted Full Vault backup is over 96 MB and was not saved. No unencrypted file was downloaded.';
      return await recordsOnlyFallback(db, 'encrypted Full Vault backup');
    }
    download(encrypted, 'MrTicTocTalk-Full-Vault-Encrypted.cvault', 'application/json');
    if (resetsBackupReminder('encrypted') && !await markCompleteBackup(db, reload, latestPhotos, snapshot, unchanged)) return changedMessage;
    return 'Backup generated: your encrypted Full Vault backup is ready. It cannot be opened without the passphrase, and a lost passphrase cannot be recovered.';
  }));

  importButton.addEventListener('click', () => guard(async () => {
    const chosen = file.files[0];
    if (!chosen) throw Error('Choose a Full Vault bundle or encrypted backup first.');
    if (chosen.size > maxBackupBytes) throw Error('Choose a file of 96 MB or less.');
    let raw = await chosen.text();
    if (!isEncryptedBackup(raw) && looksLikeEncryptedBackup(raw, chosen.name)) throw Error(ENCRYPTED_DAMAGED_MESSAGE);
    if (isEncryptedBackup(raw)) {
      const passphrase = await askPassphrase('Enter the passphrase for this encrypted backup');
      if (passphrase === null) return 'Import cancelled.';
      raw = await decryptBackup(raw, passphrase);
    }
    const bundle = readBundle(raw);
    if (!bundle) throw Error('Choose a Full Vault bundle. Use Import backup above for older backup files.');
    const before = await buildBundle({ db, latestPhotos });
    if (!vaultIsEmpty(before)) throw Error(NOT_EMPTY_IMPORT_MESSAGE);
    const mode = 'empty';
    if (!window.confirm(restoreQuestion(before, bundle, mode))) return 'Import cancelled.';
    let result;
    try {
      result = await runExclusive('import', () => restoreVerifiedBundle(bundle, before, { db, latestPhotos, reloadWishlist }));
    } catch (error) {
      try { reload?.(); } catch { /* Display refresh must not hide the failure report. */ }
      result = { formatVersion: bundle.backup_format_version ?? 1, status: 'FAILED', rows: [],
        ...error?.verification, error: error?.message ?? String(error) };
      renderReport(report, result);
      return result.error;
    }
    try { reload?.(); } catch { /* Display refresh must not fail a verified import. */ }
    renderReport(report, result);
    file.value = '';
    const where = mode === 'empty' ? 'Imported into an empty Vault.' : 'Merged into your existing Vault.';
    return result.status === 'PASS'
      ? 'Backup restored: ' + where + ' PASS: Every count and every individual record matches.'
      : where + ' Some records do not match. Keep your original data and review the report.';
  }));
}


// Read-only verification of a chosen backup file before Erase All.
// Opens and decrypts if needed, runs the real import checks (size, JSON, records, photo decode),
// and compares every record, Wishlist entry, archive item, and owner photo byte-for-byte against the live Vault.
export async function verifyBackupFileForErase(file, { db, latestPhotos, askPassphrase: ask = askPassphrase }) {
  if (!file) throw Error('Choose the Full Vault backup file you saved.');
  if (file.size > maxBackupBytes) throw Error('This backup is larger than the 96 MB import limit and cannot be imported here yet.');
  let raw = await file.text();
  if (!isEncryptedBackup(raw) && looksLikeEncryptedBackup(raw, file.name)) {
    throw Error(ENCRYPTED_DAMAGED_MESSAGE);
  }
  if (isEncryptedBackup(raw)) {
    const passphrase = await ask('Enter the passphrase for this encrypted backup to verify it before erasing.');
    if (passphrase === null) return { ok: false, cancelled: true, message: 'Verification cancelled.' };
    raw = await decryptBackup(raw, passphrase);
  }
  const bundle = readBundle(raw);
  if (!bundle) throw Error('This file is not a valid Full Vault backup and cannot be imported here.');

  // Run the real import validation checks without writing anything.
  const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
  const { splitBackup } = await import('../assets/js/vault-wear-log.js');
  const apart = splitPhotos(JSON.stringify(bundle.collection));
  if (apart.skipped) throw Error('This backup contains photos that cannot be imported here yet.');
  const { main } = splitBackup(apart.rest);
  parseBackup(main);
  if (apart.photos) {
    for (const data of Object.values(apart.photos)) {
      const full = jpegFromDataUrl(data);
      if (!full) throw Error('A photo in this backup could not be read and cannot be imported here.');
      if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
        await thumbFromBlob(full);
      }
    }
  }
  const computed = countBundle(bundle);
  const normalized = normalizeBackupCounts(bundle, computed);
  const source = compareCounts(normalized.counts, computed);
  if (normalized.invalidKeys.length || source.status !== 'PASS') {
    throw Error('This backup failed the import count check and cannot be imported here.');
  }

  // Capture the change token BEFORE reading live data so any edit made during verification is caught.
  const tokenBefore = readChangeToken();
  // Compare every record, Wishlist entry, archive item, and owner photo byte-for-byte against the current Vault.
  const live = await buildBundle({ db, latestPhotos });
  const counts = compareCounts(computed, live.counts);
  const records = verifyRecords({ bundle, before: null, after: live, mode: 'empty' });
  if (counts.status !== 'PASS' || records.status !== 'PASS') {
    return {
      ok: false,
      changed: true,
      message: 'Your Vault does not match this backup file. Save a new Full Vault backup and choose it again before erasing.'
    };
  }
  if (readChangeToken() !== tokenBefore) {
    return {
      ok: false,
      changed: true,
      message: 'Your Vault changed while checking this backup. Save a new Full Vault backup and choose it again before erasing.'
    };
  }
  return {
    ok: true,
    changeToken: tokenBefore,
    bundle,
    counts: live.counts,
    message: 'Backup verified. Every watch, Wishlist item, archive record, and owner photo matches your current Vault.'
  };
}

// Checks again, without writing anything, that the Vault still matches a backup that was verified before
// Erase All. The change token alone misses changes made by a public collection page, which does not update it.
export async function vaultStillMatchesBackup(bundle, { db, latestPhotos }) {
  if (!bundle) return false;
  try {
    const live = await buildBundle({ db, latestPhotos });
    const computed = countBundle(bundle);
    const counts = compareCounts(computed, live.counts);
    const records = verifyRecords({ bundle, before: null, after: live, mode: 'empty' });
    return counts.status === 'PASS' && records.status === 'PASS';
  } catch { return false; }
}

// ---------- Audit 5 test 12: non-destructive check of a backup file before any Erase All ----------
// Reads the chosen file and the live Vault and reports what a restore would bring in.
// It never writes to localStorage, sessionStorage, IndexedDB or caches.

function previewServices(watches) {
  return list(watches).reduce((sum, w) => sum + (Array.isArray(w?.vault?.services) ? w.vault.services.length : 0), 0);
}

async function readBackupForPreview(file, ask) {
  if (!file) throw Error('Choose a backup file to check first.');
  if (file.size > maxBackupBytes) throw Error('This file is larger than the 96 MB restore limit. Nothing was changed.');
  let raw = await file.text();
  let encrypted = false;
  if (!isEncryptedBackup(raw) && looksLikeEncryptedBackup(raw, file.name)) throw Error(ENCRYPTED_DAMAGED_MESSAGE);
  if (isEncryptedBackup(raw)) {
    const passphrase = await ask('Enter the passphrase for this encrypted backup to check it');
    if (passphrase === null) return { cancelled: true };
    raw = await decryptBackup(raw, passphrase);
    encrypted = true;
  }
  let bundle;
  try { bundle = readBundle(raw); }
  catch (error) {
    if (error?.message === ENCRYPTED_DAMAGED_MESSAGE) throw error;
    throw Error('This file is not a backup Collector\'s Vault can read. Nothing was changed.');
  }
  if (bundle) return { kind: encrypted ? 'Encrypted Full Vault backup' : 'Full Vault bundle', bundle };
  const wanted = readWishlistBackup(raw);
  if (wanted) {
    return { kind: 'Wishlist backup', bundle: { collection: { watches: [] }, wishlist: wanted, prefs: {} }, wishlistOnly: true };
  }
  const { splitPhotos } = await import('../assets/js/vault-photos.js');
  const { splitBackup } = await import('../assets/js/vault-wear-log.js');
  let apart;
  try { apart = splitPhotos(raw); }
  catch { throw Error('This backup could not be read. Nothing was changed.'); }
  const { main, extras, portfolio } = splitBackup(apart.rest);
  let parsed;
  try { parsed = parseBackup(main); }
  catch { throw Error('This file is not a backup Collector\'s Vault can read. Nothing was changed.'); }
  const collection = { ...parsed };
  if (extras) collection.vault_extras = extras;
  if (portfolio?.binders) collection.binders = portfolio.binders;
  if (portfolio?.value_history) collection.value_history = portfolio.value_history;
  if (apart.photos) collection.vault_photos = { photos: apart.photos };
  return { kind: 'Collection records backup', bundle: { collection, wishlist: [], prefs: {} }, recordsOnly: true, skippedPhotos: apart.skipped };
}

export async function previewBackupFile(file, { db, latestPhotos, askPassphrase: ask = askPassphrase }) {
  const read = await readBackupForPreview(file, ask);
  if (read.cancelled) return { cancelled: true, message: 'Check cancelled. Nothing was changed.' };
  const incoming = read.bundle;
  const ic = obj(incoming.collection);
  const incomingWatches = list(ic.watches);
  const incomingIds = new Set(incomingWatches.map(w => w?.id).filter(Boolean));
  const incomingWishlist = list(incoming.wishlist);
  const archive = readArchive(incoming.prefs);
  const incomingArchived = read.recordsOnly ? null : incomingWatches.filter(w => w && Object.hasOwn(archive, w.id)).length;
  const incomingPhotos = Object.keys(attachedPhotos(ic, incoming.prefs)).length;

  let live = null;
  let liveError = '';
  try { live = await buildBundle({ db, latestPhotos }); }
  catch (error) { liveError = error?.message ?? 'Your Vault could not be read.'; }
  const lc = obj(live?.collection);
  const existingWatches = list(lc.watches);
  const existingIds = new Set(existingWatches.map(w => w?.id).filter(Boolean));
  const conflicts = [...incomingIds].filter(id => existingIds.has(id)).length;
  const existingWishlist = list(live?.wishlist);
  const existingIdsWishlist = new Set(existingWishlist.map(w => w?.id));
  const newWishlist = incomingWishlist.filter(w => !existingIdsWishlist.has(w?.id)).length;
  const empty = live ? vaultIsEmpty(live) : false;

  const lines = [];
  lines.push('Backup check: ' + read.kind + '. Nothing was changed.');
  lines.push('Incoming watches: ' + incomingWatches.length + '.');
  lines.push(live ? 'Watches saved in your Vault now: ' + existingWatches.length + '.' : 'Your Vault could not be read: ' + liveError);
  lines.push('Incoming watches that match a saved watch: ' + conflicts + '.');
  lines.push('Conflicts stored in the backup: ' + list(ic.conflicts).length + '.');
  lines.push(incomingArchived === null
    ? 'Incoming archived watches: not included in a collection records backup.'
    : 'Incoming archived watches: ' + incomingArchived + '.');
  lines.push('Incoming photos: ' + incomingPhotos + '.' + (read.skippedPhotos ? ' Photos that cannot be read: ' + read.skippedPhotos + '.' : ''));
  lines.push('Incoming Wishlist entries: ' + incomingWishlist.length + '.' + (read.recordsOnly ? ' A collection records backup does not include the Wishlist.' : ''));
  lines.push('Incoming service records: ' + previewServices(incomingWatches) + '.');
  if (live) {
    lines.push('Saved photos now: ' + Object.keys(attachedPhotos(lc, live.prefs)).length + '. Saved Wishlist entries now: ' + existingWishlist.length + '. Saved service records now: ' + previewServices(existingWatches) + '.');
    if (empty) {
      const total = read.wishlistOnly ? 0 : incomingWatches.length;
      lines.push('Your Vault is empty, so this backup can be restored. Watches after restore: ' + total + '. Wishlist entries after restore: ' + incomingWishlist.length + '.');
    } else {
      lines.push('Your Vault already has items, so this version will not import into it. Your saved data stays as it is.');
      lines.push('If you erase your Vault first, the watches after restoring this backup would be ' + (read.wishlistOnly ? 0 : incomingWatches.length) + ' and the Wishlist entries would be ' + incomingWishlist.length + '.');
    }
  }
  return {
    cancelled: false,
    kind: read.kind,
    incoming: {
      watches: incomingWatches.length,
      archived: incomingArchived,
      photos: incomingPhotos,
      wishlist: incomingWishlist.length,
      serviceRecords: previewServices(incomingWatches),
      conflicts: list(ic.conflicts).length
    },
    existing: live ? {
      watches: existingWatches.length,
      photos: Object.keys(attachedPhotos(lc, live.prefs)).length,
      wishlist: existingWishlist.length,
      serviceRecords: previewServices(existingWatches),
      empty
    } : null,
    conflicts,
    newWishlist,
    totalAfterRestore: read.wishlistOnly ? 0 : incomingWatches.length,
    lines,
    message: lines.join(' ')
  };
}
