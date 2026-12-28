import { photoLock, supportLock, withRollbackReceipt, wishlistReceipt as rollbackPrefix } from './vault-security-gate.js';
import * as vaultModule from '../assets/js/vault-store.js';
import { openCollection, newId, backupText, collectionNotice, MAX_FILE, parseBackup, today, vaultCSV, vaultEdit } from '../watch-search/collection-store.js';
import { openWishlist, readWishlistBackup, wishlistBackup } from './wishlist.mjs';

import { backupPortfolio, restorePortfolio, PREFS, readLocal } from './portfolio.mjs';
import { decryptBackup, encryptBackup, isEncryptedBackup } from './crypto.mjs';
import { vaultLock, persistedPhotos, verifyPersistedRecords, conditionalPhotoWrite, RECOVERY_KEY, flush as flushEncrypted, refreshEncrypted, status as vaultStatus, verifyExportPhotos, verifyPersisted } from './collection-store.js';
import { backupStatusText, mergePreferences, readArchive, readArchiveHistory, splitArchive } from './vault-organize.mjs';

const byId = id => document.getElementById(id);
const maxBackupBytes = 96 * 1024 * 1024;

// Only the single-property receipt belongs to the rollback protocol.
// Damaged owner records, including those with a key, remain untouched.
function exportableRecords(state) {
  if (!Array.isArray(state?.held)) return state;
  const held = state.held.filter(row => !((typeof row?.rollback === 'string' || typeof row?.disableReceipt === 'string') && Object.keys(row).length === 1));
  return held.length === state.held.length ? state : { ...state, held };
}

function exportableRecovery(text) {
  const records = jsonOr(text, null);
  const clean = exportableRecords(records);
  return clean === records ? text : JSON.stringify(clean);
}

async function removeRollbackReceipts() {
  const changed = await (vaultModule.default ?? globalThis.VaultStore).locked(COLLECTION_KEY, () => {
    const current = jsonOr(withRollbackReceipt(() => localStorage.getItem(COLLECTION_KEY)), null);
    const clean = exportableRecords(current);
    if (current === clean) return false;
    const text = JSON.stringify(clean);
    localStorage.setItem(COLLECTION_KEY, text);
    if (localStorage.getItem(COLLECTION_KEY) !== text) throw Error('The restored collection could not be verified.');
    return true;
  });
  const recoveryChanged = await supportLock(() => {
    const raw = localStorage.getItem(RECOVERY_KEY);
    const clean = exportableRecovery(raw);
    if (clean === raw) return false;
    localStorage.setItem(RECOVERY_KEY, clean);
    return true;
  });
  if (changed || recoveryChanged) await flushEncrypted();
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
    download(exportableRecovery(raw), 'Vault-recovery.json', 'application/json');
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
    const json = format === 'json';
    const wait = 'Wait for the import to finish, then export your records again.';
    const start = json ? null : importStateNow();
    if (start && importing(start)) throw Error(wait);
    const snapshot = json ? await captureBundle(db, latestPhotos) : captureLocal(db);
    const { current } = snapshot;
    let content;
    if (json) {
      if (snapshot.importing) throw Error(wait);
      checkPhotoLimit(snapshot.photos);
      const { withPhotos } = await import('../assets/js/vault-photos.js');
      const { withExtras, openExtras } = await import('../assets/js/vault-wear-log.js');
      const records = backupText(exportableRecords(current), '');
      if (new Blob([records]).size > MAX_FILE) throw Error('The collection is larger than the 16 MB restore limit.');
      const data = JSON.stringify({ ...JSON.parse(records), ...snapshot.portfolio });
      content = withPhotos(withExtras(data, openExtras(snapshot).load()), snapshot.photos);
      const revision = await matchingRevision(db, latestPhotos, snapshot);
      const state = importStateNow();
      if (importing(state) || state.generation !== snapshot.import.generation) throw Error(wait);
      if (revision === null) {
        throw Error('Your collection changed while the backup was being created. Generate another backup to include the latest changes.');
      }
    } else {
      content = vaultCSV(current);
      const state = importStateNow();
      if (importing(state) || state.generation !== start.generation) throw Error(wait);
    }
    download(content, 'MrTicTocTalk-Vault.' + format, json ? 'application/json' : 'text/csv;charset=utf-8');
    await supportLock(() => recordExport(format));
    return json ? 'Collection records exported. This file is not encrypted.' :
      'Backup generated: your export is ready to download. It is not encrypted.';
  }

  async function restoreRecords(incoming, action, current, journal) {
    // Recovery from corrupt storage already retains the raw records in the shared store.
    if (action !== 'replace' || current.error || !(current.watches.length || current.conflicts.length)) {
      return importStore(db, journal).restore(incoming, action, current.revision);
    }
    const copy = JSON.stringify({ ...JSON.parse(backupText(exportableRecords(current))), ...backupPortfolio(current.watches) });
    parseBackup(copy);
    if (db.load().revision !== current.revision) throw Error('Collection changed. Review it and try again.');
    try { await supportLock(() => writeKey(journal, recoveryKey, copy)); }
    catch { throw Error('Cannot save a recovery copy. Your collection is unchanged.'); }
    recovery.hidden = false;
    return importStore(db, journal).restore(incoming, action, current.revision);
  }

  async function importCollection(raw) {
    const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
    const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
    const apart = splitPhotos(raw);
    const { main, extras, portfolio } = splitBackup(apart.rest);
    const incoming = { ...exportableRecords(parseBackup(main)), backed_up_on: '' };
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

    let skipped = apart.skipped, photoStore;
    let restored;
    try {
      ({ result: restored } = await stagedImport(latestPhotos, async journal => {
        // Prepare photos before writing any watch records. A retry merges over any
        // records already restored if a browser storage write fails later.
        photoStore = apart.photos ? await latestPhotos() : null;
        const allowed = new Set([...current.watches, ...incoming.watches].map(watch => watch.id));
        const prepared = [];
        for (const [id, data] of Object.entries(apart.photos ?? {})) {
          if (!allowed.has(id)) { skipped++; continue; }
          if (photoStore.has(id)) continue;
          const full = jpegFromDataUrl(data);
          try { prepared.push([id, { full, ...await thumbFromBlob(full) }]); }
          catch { skipped++; }
        }

        const before = current.error ? null : await importState(db, latestPhotos);
        const live = db.load();
        const done = await restoreRecords(preserveConcurrentRows(incoming, current, live, action), action, live, journal);
        for (const [id, photo] of prepared) {
          await writePhoto(journal, latestPhotos, id, photo, apart.photos[id]);
        }
        await writeSupportingData(journal, storage => {
          if (extras) {
            const store = openExtras(storage);
            store.save(mergeExtras(store.load(), extras));
          }
          if (portfolio) restorePortfolio(portfolio, done.watches, storage);
        });
        await reconcileImportDate(db, before, latestPhotos, journal);
        return done;
      }));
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
  byId('export-wishlist').addEventListener('click', () => operation(async () => {
    download(wishlistBackup(wishlist.load()), 'MrTicTocTalk-Wishlist.json', 'application/json');
    await supportLock(() => recordExport('wishlist'));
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
    return operation(async () => {
      const file = input.files[0];
      if (!file) throw Error('Choose a JSON backup first.');
      if (file.size > maxBackupBytes) throw Error('Choose a JSON backup of 96 MB or less.');
      const raw = await file.text();
      const wanted = readWishlistBackup(raw);
      let note;
      if (wanted) {
        if (!window.confirm('Merge ' + wanted.length + ' Wishlist entries? Saved matches will be kept.')) {
          return 'Restore cancelled.';
        }
        await stagedImport(latestPhotos, async journal => {
          const before = await importState(db, latestPhotos);
          await wishlist.merge(wanted, journalStorage(journal));
          await reconcileImportDate(db, before, latestPhotos, journal);
        });
        reload();
        reloadWishlist();
        note = 'Backup restored: Wishlist imported. For matching IDs, the saved Wishlist entry was kept.';
      } else note = await importCollection(raw);
      if (note) { mode.value = 'merge'; input.value = ''; clear.hidden = true; }
      return note ?? 'Restore cancelled.';
    });
  });

  return { editing: () => busy || input.files.length > 0, busy: () => busy };
}


// ---------- Full Vault bundle (one file for moving to vault.mrtictoctalk.com) ----------
const FORMAT_VERSION = 2;
const APP_VERSION = 'vault-sw-53';
export const BUNDLE_FORMAT = 'mrtictoctalk-vault-bundle-v1';
const WISHLIST_KEY = 'mrtictoctalk:app-wishlist:v1';
const DISMISSED_KEY = 'mrtictoctalk:app-dismissed-ownership:v1';

// ---------- Phase 1 audit (Dec 26, 2026): backup privacy, per-record verification, interrupted import recovery ----------

export const IMPORT_JOURNAL_KEY = 'mrtictoctalk:app-import-journal:v1';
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
function captureLocal(db, importing = false) {
  const current = db.load();
  if (current.error) throw Error(current.error);
  const { watches, conflicts, held } = current;
  const values = new Map();
  for (const key of snapshotKeys().sort()) {
    if (key === 'mrtictoctalk:collection:v1' || key === 'mrtictoctalk:collection:v1:legacy-backup') continue;
    values.set(key, localStorage.getItem(key));
    // Importing an empty portfolio can materialize empty defaults on disk.
    if (importing && values.get(key) === null && Object.hasOwn(emptyStores, key)) {
      values.set(key, JSON.stringify(emptyStores[key]));
    }
  }
  return {
    current, getItem: key => values.get(key),
    read: (key, fallback) => jsonOr(values.get(key), fallback) ?? fallback,
    fingerprint: JSON.stringify([watches, conflicts, held, [...values]])
  };
}

const emptyStores = {
  [HISTORY_KEY]: [], [WISHLIST_KEY]: [], [PREFS]: {}, [BINDERS_KEY]: { binders: [], assign: {} }
};

async function matchingRevision(db, latestPhotos, start) {
  try {
    await flushEncrypted();
    await refreshEncrypted();
    const photos = await (await latestPhotos()).exportAll();
    await verifyExportPhotos(photos);
    if (await refreshEncrypted()) return null;
    const live = captureLocal(db);
    const ids = Object.keys(photos);
    if (live.fingerprint !== start.fingerprint || ids.length !== Object.keys(start.photos).length ||
        ids.some(id => photos[id] !== start.photos[id])) return null;
    return live.current.revision === start.current.revision ? start.current.revision : live.current.revision;
  } catch { return null; }
}

const COLLECTION_KEY = 'mrtictoctalk:collection:v1';
const LEDGER = 'mrtictoctalk:app-receipts:v1';
const IMPORT_STATE = 'mrtictoctalk:app-import-state:v1';
const importStateNow = () => readLocal(IMPORT_STATE, { generation: 0 });
const ledger = () => readLocal(LEDGER, { sequence: 0 });
const receiptLock = work => vaultLock(LEDGER, work);
const receiptToken = state => jsonOr(state.revision, null)?.revision ?? 'legacy';
const attempts = new WeakMap();

// The shared collection store invokes setItem inside its own collection lock.
// Scope the observer to this one handle so a different tab cannot claim the attempt.
function observedStorage(write) {
  return {
    get length() { return localStorage.length; },
    key: index => localStorage.key(index),
    getItem: key => localStorage.getItem(key),
    setItem: write
  };
}

export function openBackupCollection() {
  const db = openCollection(observedStorage((key, value) => {
    const attempt = attempts.get(db);
    if (!attempt || attempt.written) return localStorage.setItem(key, value);
    // Inside the collection lock, bind the intent to the exact revision
    // generated by the shared store BEFORE making its date visible.
    attempt.verifying = true;
    attempt.token = key === COLLECTION_KEY ? JSON.parse(value).revision : 'legacy';
    writePending(attempt);
    localStorage.setItem(key, value);
    attempt.written = db.load();
    // Observe supporting data under the write lock. A change before this
    // point is already part of the provisional write, not a later mark.
    attempt.atWrite = captureLocal(db).fingerprint;
  }));
  return db;
}

const RECEIPT_CLEANUP = 'mrtictoctalk:app-receipt-cleanup:v1';
const pendingReceipt = () => readLocal(RECEIPT_CLEANUP, null);
const writePending = ({ id, sequence, generation, token, date, previous, content, verifying, interruptedHandoff }) =>
  localStorage.setItem(RECEIPT_CLEANUP, JSON.stringify({ id, sequence, generation, token, date, previous, content, verifying, interruptedHandoff }));
const sameReceipt = (current, owner) => current.revision === owner.revision &&
  current.backed_up_on === owner.backed_up_on;
const contentId = state => digest(JSON.stringify([state.watches, state.conflicts, state.held]));

// A regular save carries the provisional date onto a new revision. A later
// complete export changes the ledger, even if it ran on the same day.
async function ownsReceipt(current, intent) {
  if (!intent.token || current.backed_up_on !== intent.date) return false;
  if (pendingReceipt()?.id !== intent.id || ledger().sequence >= intent.sequence) return false;
  // A legacy mark writes only the side key. It cannot carry a modern
  // collection revision. A save migrating a legacy date can carry it forward.
  const token = receiptToken(current);
  if (token === 'legacy' && intent.token !== 'legacy') return false;
  // Older closedToken pins cannot distinguish an inherited date from a
  // later mark. They never cancel ownership of an uncommitted date.
  return true;
}

async function restoreDate(db, previous, owner) {
  for (let attempt = 0; ; attempt++) {
    const latest = db.load();
    if (latest.error) throw Error(latest.error);
    if (owner.id ? !await ownsReceipt(latest, owner) : !sameReceipt(latest, owner)) return null;
    if (latest.backed_up_on === previous) return latest;
    const { watches, conflicts, held } = latest;
    try {
      return await db.restore({ watches, conflicts, held, backed_up_on: previous }, 'replace', latest.revision);
    } catch (error) {
      if (attempt >= 2) throw error;
    }
  }
}

async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  return bytesToBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

function showUnconfirmed(current) {
  const reminder = byId('backup-reminder');
  if (reminder) reminder.hidden = false;
  const status = byId('bundle-backup-status') ?? byId('status');
  const next = current?.watches?.length && !current.backed_up_on
    ? backupStatusText('', current.watches.length)
    : 'Generate another Full Vault backup.';
  if (status) status.textContent = 'The backup status could not be confirmed. ' + next;
}

let marking = false;
async function retryReceiptCleanup() {
  if (marking || !localStorage.getItem(RECEIPT_CLEANUP)) return;
  return receiptLock(cleanPendingReceipt);
}

function retireReceipt(intent) {
  if (pendingReceipt()?.id === intent.id) localStorage.removeItem(RECEIPT_CLEANUP);
}

// A separate same-day mark and a save of identical data produce the same
// modern record. If the snapshot changed between the locked write and its
// acknowledgement, preserve an intervening revision and keep the reminder
// armed until a fresh export can actually confirm it.
const uncertainHandoff = (current, intent) =>
  intent.interruptedHandoff && intent.date === today() && receiptToken(current) !== intent.token;

async function cleanPendingReceipt() {
  const intent = pendingReceipt();
  if (!intent || vaultStatus().locked) return;
  try {
    await refreshEncrypted();
    const db = openCollection();
    const current = db.load();
    if (current.error) throw Error(current.error);
    if (await ownsReceipt(current, intent)) {
      if (uncertainHandoff(current, intent)) {
        showUnconfirmed(current);
        return intent;
      }
      if (!await restoreDate(db, intent.previous, intent)) throw Error('The backup status changed.');
      await flushEncrypted();
      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(new StorageEvent('storage', { key: COLLECTION_KEY }));
      }
    }
    await verifyPersistedRecords();
    const live = db.load();
    if (live.error || (intent.previous !== intent.date && await ownsReceipt(live, intent))) return showUnconfirmed(live);
    // A committed ledger, a superseding receipt, or a write that never
    // reached the date requires no correction.
    retireReceipt(intent);
  } catch { showUnconfirmed(); }
}

async function rollbackReceipt(db, intent) {
  for (const handle of [db, openCollection()]) {
    try {
      // If refresh refused a stale encrypted view, also undo the provisional
      // date in that view. The envelope compare and swap still rejects its flush.
      if (handle === db) await refreshEncrypted();
      const current = handle.load();
      if (current.error) throw Error(current.error);
      if (await ownsReceipt(current, intent)) {
        if (uncertainHandoff(current, intent)) {
          writePending(intent);
          return false;
        }
        // Persist the inherited revision before undo, so a blocked rollback
        // can recognize the same save on restart without claiming later receipts.
        if (receiptToken(current) !== intent.token) {
          intent.verifying = true;
          intent.token = receiptToken(current);
          writePending(intent);
        }
        if (!await restoreDate(handle, intent.previous, intent)) continue;
      }
      // The fallback handle shares the same memory. A corrected in-memory
      // date is not proof that the encrypted envelope was repaired.
      try { await verifyPersistedRecords(); }
      catch { return false; }
      const live = handle.load();
      if (live.error || (intent.previous !== intent.date && await ownsReceipt(live, intent))) continue;
      retireReceipt(intent);
      return true;
    } catch { /* Retry using a fresh handle. The durable intent stays armed. */ }
  }
  // Pin the latest revision without ending verification. Even an identical
  // save can carry the provisional date across a blocked rollback.
  if (!vaultStatus().enabled && pendingReceipt()?.id === intent.id) {
    try {
      const live = db.load();
      if (await ownsReceipt(live, intent)) {
        const token = receiptToken(live);
        writePending({ ...intent, token });
      }
    } catch { /* The existing durable marker remains armed. */ }
  }
  return false;
}

let activeImport;
function importing(state) {
  return Boolean(state.active && (state.active === activeImport || rawJournal() !== null || state.preparing));
}

async function markCompleteBackup(db, reload, latestPhotos, start, unchanged = true) {
  const eligible = () => {
    const live = importStateNow();
    return !start.importing && !importing(live) && start.import.generation === live.generation;
  };
  if (!eligible()) return false;
  return receiptLock(async () => {
    const unresolved = await cleanPendingReceipt();
    if (pendingReceipt() && !unresolved) return false;
    const revision = await matchingRevision(db, latestPhotos, start);
    const before = db.load();
    if (!unchanged || revision === null || vaultStatus().locked || before.revision !== revision ||
        (start.current.backed_up_on && !before.backed_up_on) || !eligible()) return false;
    // Reconfirm an ambiguous same-day receipt without writing another
    // provisional date. Only the normal verified ledger commit retires it.
    if (unresolved && (unresolved.date !== today() || !await ownsReceipt(before, unresolved))) return false;
    const attempt = unresolved ? { ...unresolved, generation: start.import.generation } :
      { id: newId(), sequence: ledger().sequence + 1, generation: start.import.generation,
        previous: before.backed_up_on, date: today(), verifying: true, content: await contentId(before) };
    let receipt, failed = false;
    marking = true;
    attempts.set(db, attempt);
    try {
      if (unresolved) {
        receipt = before;
        attempt.token = receiptToken(before);
      } else {
        writePending(attempt);
        if (eligible()) receipt = await db.markBackedUp(revision);
      }
    } catch (error) {
      if (error?.message?.startsWith('The collection changed in another tab.')) {
        retireReceipt(attempt);
        return false;
      }
      failed = true;
    } finally {
      attempts.delete(db);
      marking = false;
    }
    receipt ??= attempt.written;
    if (!receipt) {
      retireReceipt(attempt);
      if (!sameReceipt(db.load(), before)) showUnconfirmed();
      return false;
    }
    try {
      if (!attempt.token) {
        attempt.token = receiptToken(receipt);
        writePending(attempt);
      }
      const initial = captureLocal(db);
      attempt.interruptedHandoff = attempt.atWrite !== undefined && attempt.atWrite !== initial.fingerprint;
      attempt.verifying = initial.fingerprint === start.fingerprint;
      const committed = !failed && await photoLock(async () => {
        if (eligible() && await matchingRevision(db, latestPhotos, start) !== null &&
            eligible() && await matchingRevision(db, latestPhotos, start) !== null &&
            eligible() && sameReceipt(db.load(), receipt) && pendingReceipt()?.id === attempt.id) {
          // Only this final write makes the provisional date complete.
          const { id, sequence, generation, token, date } = attempt;
          localStorage.setItem(LEDGER, JSON.stringify({ id, sequence, generation, token, date, committed: true }));
          retireReceipt(attempt);
          reload?.();
          return true;
        }
      });
      if (committed) return true;
    } catch { /* A rejected ledger write leaves the write ahead intent in place. */ }
    const confirmed = !unresolved && await rollbackReceipt(db, attempt);
    reload?.();
    if (!confirmed) showUnconfirmed(db.load());
    else if (!db.load().backed_up_on && byId('backup-reminder')) byId('backup-reminder').hidden = false;
    return false;
  });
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

async function savePhotoCopies(photos, existingKey) {
  if (!photos) return { photoIds: null, photoKey: null, photoStore: 'none' };
  const photoIds = Object.keys(photos);
  if (!globalThis.indexedDB) {
    memoryPhotoCopies = { ...photos };
    return { photoIds, photoKey: null, photoStore: 'memory' };
  }
  const subtle = globalThis.crypto.subtle;
  const key = existingKey ? await subtle.importKey('raw', base64ToBytes(existingKey), 'AES-GCM', true, ['encrypt']) : await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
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
export async function captureVaultSnapshot(latestPhotos) {
  const keys = {};
  for (const key of snapshotKeys()) keys[key] = localStorage.getItem(key);
  let photos = null;
  if (latestPhotos) {
    const store = await latestPhotos();
    photos = await photoRecords(store);
  }
  const saved = await savePhotoCopies(photos);
  return { format: 'mrtictoctalk-vault-import-journal-v2', started: new Date().toISOString(), keys, base: { keys: {}, photos: {} }, writes: { keys: {}, photos: {} }, ...saved };
}

// Restore is a compare and swap on live.revision under the collection lock.
// A Replace confirmation authorizes removal only of rows the owner saw.
function preserveConcurrentRows(incoming, confirmed, live, action) {
  if (!confirmed || confirmed.revision === live.revision) return incoming;
  if (live.error || confirmed.error) throw Error('The collection changed in another tab. Review it before importing again.');
  const seen = new Map(confirmed.watches.map(row => [row.id, row]));
  const current = new Map(live.watches.map(row => [row.id, row]));
  const rows = new Map(incoming.watches.map(row => [row.id, row]));
  for (const id of seen.keys()) if (!current.has(id)) rows.delete(id);
  for (const [id, row] of current) {
    if (same(seen.get(id), row)) continue;
    if (action === 'replace') rows.set(id, row);
    else rows.delete(id);
  }
  return { ...incoming, watches: [...rows.values()] };
}

// The intended value lives in writes from the moment the intent is durable.
// Removing pending commits it without duplicating a potentially large value.
// Both states are recoverable by comparing the exact live value with writes.
function persistJournal(journal) {
  try { localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal)); }
  catch (error) { throw Object.assign(Error(error.message), { importJournal: journal }); }
}

function prepareWrite(journal, group, key, base, value) {
  if (!journal?.base) return;
  const prior = journal.writes[group];
  if (Object.hasOwn(prior, key)) {
    // Reverse each mutation independently. A later date write may include foreign rows.
    const history = journal.history ??= {};
    (history[key] ??= []).push({ written: prior[key], nextBase: base });
    if (prior[key] !== base) journal.kept = true;
  } else {
    if (key === COLLECTION_KEY && base === null) {
      const { watches, conflicts, held, backed_up_on } = openCollection().load();
      journal.legacy = { watches, conflicts, held, backed_up_on };
    }
    journal.base[group][key] = base;
    if (group === 'keys' && base !== journal.keys[key]) journal.kept = true;
  }
  prior[key] = value;
  journal.pending = { group, key };
  persistJournal(journal);
}

function commitWrite(journal) {
  if (!journal?.pending) return;
  delete journal.pending;
  persistJournal(journal);
}

function writeKey(journal, key, value) {
  prepareWrite(journal, 'keys', key, localStorage.getItem(key), value);
  localStorage.setItem(key, value);
  commitWrite(journal);
}

const journalStorage = journal => observedStorage((key, value) => writeKey(journal, key, value));
const importStore = (db, journal) => journal?.base ? openCollection(journalStorage(journal)) : db;

const photoBases = new WeakMap();

// Keep image bytes in the encrypted photo journal. Only a digest goes in localStorage.
async function rememberPhoto(journal, latestPhotos, id, value) {
  const live = (await photoRecords(await latestPhotos()))?.[id];
  if (!journal?.base) return live == null;
  const copies = photoBases.get(journal) ?? await loadPhotoCopies(journal);
  if (!copies) throw missingPhotoCopies();
  photoBases.set(journal, copies);
  if (live != null || copies[id] !== live) {
    if (copies[id] !== live) journal.kept = true;
    return false;
  }
  prepareWrite(journal, 'photos', id, null, await digest(value));
  await flushEncrypted();
  if ((await photoRecords(await latestPhotos()))?.[id] != null) {
    throw Error('Your photos changed in another tab. Try importing again.');
  }
  return true;
}

async function comparePhoto(latestPhotos, id, base, record) {
  // Production uses a single IndexedDB transaction. Non IndexedDB adapters
  // expose their live content through exportAll instead.
  const saved = await conditionalPhotoWrite(id, base, record);
  if (saved !== null) return saved;
  const store = await latestPhotos();
  if ((await photoRecords(store))?.[id] !== base) return false;
  if (record) await store.set(id, record);
  else await store.remove(id);
  return true;
}

function writePhoto(journal, latestPhotos, id, record, value) {
  return photoLock(async () => {
    if (!await rememberPhoto(journal, latestPhotos, id, value)) return;
    if (!await comparePhoto(latestPhotos, id, undefined, record)) {
      throw Error('Your photos changed in another tab. Try importing again.');
    }
    commitWrite(journal);
  });
}

function writeSupportingData(journal, work) {
  return supportLock(() => work(journalStorage(journal)));
}

async function importState(db, latestPhotos) {
  const local = captureLocal(db, true);
  return { ...local, sequence: ledger().sequence, photos: latestPhotos ? await photoRecords(await latestPhotos()) : null };
}

async function reconcileImportDate(db, before, latestPhotos, journal) {
  if (!before) return;
  const after = await importState(db, latestPhotos);
  if (before.fingerprint === after.fingerprint && same(before.photos, after.photos)) return;
  for (let retry = 0; retry < 3; retry++) {
    const current = db.load();
    if (!current.backed_up_on) return;
    const receipt = ledger();
    if (receipt.committed && receipt.sequence > (journal?.sequence ?? before.sequence) &&
        receipt.generation > importStateNow().generation) return;
    if (await restoreDate(importStore(db, journal), '', current)) return;
  }
  throw Error('Your collection changed in another tab. Review it before importing again.');
}

// If another tab appended a watch or Wishlist entry, the key now contains
// both writes. Undo only records still identical to the import's version.
// Three way undo. A later edit owns only the fields it changed, including
// additions and removals. Arrays of records use stable IDs or history dates.
function undoFields(before, written, live) {
  if (live === written || (live != null && written != null && same(live, written))) return before;
  if (Array.isArray(written) && Array.isArray(live)) {
    const rows = [...(before ?? []), ...written, ...live];
    if (rows.every(row => row?.id)) return undoRows(before ?? [], written, live);
    if (!rows.every(row => row?.date)) return undoRows(before ?? [], written, live, stable);
    // Count identical rows independently in each snapshot.
    const numbered = list => {
      const counts = new Map();
      return list.map(row => {
        const key = stable(row);
        const n = counts.get(key) ?? 0;
        counts.set(key, n + 1);
        return { id: n + ':' + key, row };
      });
    };
    const original = numbered(before ?? []);
    const imported = numbered(written), current = numbered(live);
    // Use the written occurrence as the bridge. A removed original and
    // an unrelated concurrent addition never match merely by date.
    const originals = new Map(original.map(entry => [entry.id, entry]));
    pairDatedRows(imported, original);
    // On a retry, reserve restored occurrences before a concurrent addition
    // with the imported cost can claim their identity. Exact writes win first.
    const liveIds = new Set(current.map(entry => entry.id));
    const reserved = new Set();
    const peers = current.filter(entry => {
      const prior = originals.get(entry.id);
      if (!prior || (prior.id !== entry.id && liveIds.has(prior.id))) return true;
      entry.id = prior.id;
      reserved.add(prior.id);
      return false;
    });
    const tied = pairDatedRows(imported.filter(entry => !reserved.has(entry.id)), peers, new Set(original.map(entry => entry.id)));
    // Identical originals can follow the live order, even if one exact
    // match was reserved before the remaining occurrences were paired.
    const groups = new Map();
    for (const entry of original) {
      if (!entry.row.description) continue;
      const key = stable(entry.row);
      if (!groups.has(key)) groups.set(key, new Set());
      groups.get(key).add(entry.id);
    }
    for (const group of groups.values()) {
      if (group.size > 1 && current.filter(entry => group.has(entry.id)).length === group.size) tied.push(group);
    }
    // Only identical writes lack distinct rename lineage.
    const repeated = new Set(original.filter(entry => entry.duplicate).map(entry => entry.id));
    const restored = undoRows(original, imported, current, entry => entry.id, (before, write, peer) => {
      const result = undoFields(before, write, peer);
      if (before.datedOccurrence && peer.row.description !== write.row.description) {
        return { ...result, row: { ...result.row, nextDate: peer.row.nextDate } };
      }
      if (!repeated.has(write.id) || peer.row.cost !== write.row.cost ||
          peer.row.nextDate !== write.row.nextDate) return result;
      return { ...result, row: { ...result.row, description: before.row.description } };
    });
    // Pairing is independent of input order. Keep the user's relative
    // order within a group of renamed continuations.
    let ids = original.map(entry => entry.id);
    for (const group of tied) {
      const order = current.filter(entry => group.has(entry.id)).map(entry => entry.id);
      ids = ids.map(id => group.has(id) ? order.shift() : id);
    }
    const remaining = new Map(restored.map(entry => [entry.id, entry.row]));
    const ordered = [];
    for (const id of ids) {
      if (remaining.has(id)) ordered.push(remaining.get(id));
      remaining.delete(id);
    }
    return [...ordered, ...remaining.values()];
  }
  if (written && live && typeof written === 'object' && typeof live === 'object' &&
      !Array.isArray(written) && !Array.isArray(live)) {
    const result = Object.assign(Object.create(null), live);
    for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(written)])) {
      const prior = before && Object.hasOwn(before, key) ? before[key] : undefined;
      const value = undoFields(prior, Object.hasOwn(written, key) ? written[key] : undefined, result[key]);
      if (value === undefined) delete result[key];
      else result[key] = value;
    }
    return result;
  }
  return live;
}

// Match equivalent maintenance terminology without treating an unrelated
// component or another operation at the same price as a rename.
function serviceLabel(description) {
  return String(description).trim().toLowerCase().replace(/[.!?…。！？]+(?=\s+completed\b|$)/gu, '').replace(/\s+/gu, ' ').trimEnd()
    .replace(/\b(?:inspection|inspected|inspect|checkup|checked|checking)\b/g, 'check');
}

function continuesLabel(before, after) {
  const original = serviceLabel(before), current = serviceLabel(after);
  if (current === original || current === original + ' completed' || current.startsWith(original + ' completed by ') || (current.startsWith(original + ' completed at ') &&
      /\b(?:center|centre|shop|workshop|dealer|boutique|factory|studio|facility)$/.test(current))) return true;
  const stem = text => text.replace(/(at)(?:ion|ed|ing|e)$/, '$1').replace(/(\w{4,})(?:ed|ing)$/, '$1');
  return stem(original) === stem(current);
}

// Exact matches (including their occurrence numbers) already share an ID.
// Prefer mutual unique matches before resolving a single renamed continuation.
function pairDatedRows(written, rows, live = null) {
  const sameService = (a, b) => a.date === b.date && a.description === b.description && a.cost === b.cost;
  const dates = new Map(), tied = [];
  for (const [side, list] of [written, rows].entries()) {
    const other = new Set((side ? written : rows).map(entry => entry.id));
    for (const entry of list) {
      if (other.has(entry.id)) continue;
      const date = entry.row.date;
      if (!dates.has(date)) dates.set(date, [new Set(), new Set()]);
      dates.get(date)[side].add(entry);
    }
  }
  for (const [writes, peers] of dates.values()) {
    // If costs stayed in place and only labels moved, cost identifies the
    // original service. Otherwise prefer the description on equal scores.
    const prior = [...peers];
    const fixedCosts = !live && writes.size > 1 && writes.size === peers.size &&
      new Set(prior.map(entry => entry.row.cost)).size === prior.length &&
      [...writes].every(({ row }, i) => row.cost != null && row.cost === prior[i].row.cost &&
        prior.some(entry => entry.row.description === row.description));
    const best = (entry, candidates) => {
      let winner, high = 0;
      const fields = Object.keys(entry.row).filter(key => key !== 'date' && entry.row[key] != null && entry.row[key] !== '');
      for (const candidate of candidates) {
        const matches = fields.filter(key => entry.row[key] === candidate.row[key]);
        // Rank by match count, identifying field, then non-cost evidence.
        const score = matches.length * 4 + (matches.includes(fixedCosts ? 'cost' : 'description') ? 2 : 0)
          - (matches.includes('cost') ? 1 : 0);
        if (score > high) { high = score; winner = candidate; }
        else if (score === high) winner = undefined;
      }
      return winner;
    };
    while (writes.size && peers.size) {
      const pairs = [];
      // Exact siblings have already been reserved. A surplus entry with
      // their label must not outrank a unique continuation at the write cost.
      if (live && peers.size > writes.size) {
        for (const write of writes) {
          if (!live.has(write.id) || !write.row.description || write.row.cost == null ||
              !written.some(other => other !== write && other.row.date === write.row.date &&
                other.row.description === write.row.description && other.row.cost !== write.row.cost)) continue;
          const matches = [...peers].filter(peer => peer.row.cost === write.row.cost);
          // A populated next date follows the service across reordering.
          // Undated rows have no persistent ID. Only use a cost tie
          // for related maintenance labels, never a bare part name.
          const related = peer => continuesLabel(write.row.description, peer.row.description);
          // A coordinated relabeling may describe several completed jobs.
          // Require a matching operation in that group, not just a matching
          // label on a surplus row that has an unrelated cost.
          const renamedGroup = writes.size > 1 && [...writes].every(entry =>
            !entry.row.nextDate && prior.some(peer => !peer.row.nextDate && peer.row.cost === entry.row.cost &&
              /ed$/i.test(peer.row.description))) &&
            prior.some(peer => related(peer) && [...writes].some(entry => entry.row.cost === peer.row.cost));
          if (matches.length === 1 && (write.row.nextDate
              ? write.row.nextDate === matches[0].row.nextDate
              : !matches[0].row.nextDate && (related(matches[0]) || renamedGroup)) &&
              ![...writes].some(other => other !== write && other.row.cost === write.row.cost)) {
            pairs.push([write, matches[0]]);
          }
        }
      }
      if (!pairs.length) for (const write of writes) {
        const peer = best(write, peers);
        if (peer && best(peer, writes) === write) pairs.push([write, peer]);
      }
      // Equal occurrences tie in both directions. Consume identical
      // originals once each when their description links them to a write.
      if (!pairs.length && !live) {
        const available = new Set(peers);
        for (const write of writes) {
          if (!write.row.description) continue;
          const candidates = [...peers].filter(peer => peer.row.description === write.row.description);
          if (candidates.length < 2) continue;
          const siblings = [...writes].filter(other => sameService(other.row, write.row));
          const distinctDates = siblings.length === candidates.length && siblings.every(item => item.row.nextDate) &&
            new Set(siblings.map(item => item.row.nextDate)).size === siblings.length;
          const identical = candidates.every(peer => sameService(peer.row, candidates[0].row));
          if (!identical && !distinctDates) continue;
          const peer = candidates.find(item => available.has(item) && item.row.nextDate === write.row.nextDate) ??
            candidates.find(item => available.has(item));
          if (!peer) continue;
          // Distinct written costs (or other fields) establish separate
          // lineages even when the originals were identical.
          if (!identical && distinctDates) peer.datedOccurrence = true;
          peer.duplicate = candidates.every(item => same(item.row, peer.row)) &&
            [...writes].some(other => other !== write && same(other.row, write.row));
          pairs.push([write, peer]);
          available.delete(peer);
        }
      }
      // Same description and cost but different next dates: consume
      // duplicate writes one at a time before trying renamed services.
      if (!pairs.length && live) {
        const available = new Set(peers);
        for (const write of writes) {
          if (!live.has(write.id) || !write.row.description ||
              ![...writes].some(other => other !== write && sameService(other.row, write.row))) continue;
          const peer = [...available].find(item => item.row.description === write.row.description &&
            item.row.cost === write.row.cost);
          if (peer) {
            pairs.push([write, peer]);
            available.delete(peer);
          }
        }
      }
      // Match renamed continuations only for writes linked to originals.
      // Rank both sides independently of cost and input order, consuming
      // each occurrence once. Leave surplus peers as concurrent additions.
      if (!pairs.length && live) {
        const rank = ({ row }) => stable({ ...row, cost: null });
        const compare = (a, b) => rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : 0;
        const available = new Set(peers);
        for (const write of [...writes].sort(compare)) {
          if (!live.has(write.id) || !write.row.description || write.row.cost == null ||
              [...peers].some(peer => peer.row.description === write.row.description &&
                (peers.size <= writes.size || [...writes].some(other => other.row.cost === peer.row.cost)))) continue;
          const candidates = [...available].filter(peer => peer.row.cost === write.row.cost &&
            ![...writes].some(other => other.row.description === peer.row.description));
          const evidence = peer => Object.keys(write.row).filter(key => key !== 'date' && key !== 'cost' &&
            write.row[key] != null && write.row[key] !== '' && write.row[key] === peer.row[key]).length;
          candidates.sort((a, b) => evidence(b) - evidence(a) || compare(a, b));
          if (candidates.length) {
            pairs.push([write, candidates[0]]);
            available.delete(candidates[0]);
          }
        }
        if (pairs.length > 1) tied.push(new Set(pairs.map(([write]) => write.id)));
      }
      // A date identifies a value-history point, but is insufficient to
      // link an unrelated replacement service to a removed original.
      if (!pairs.length && writes.size === 1 && peers.size === 1) {
        const [write] = writes, [peer] = peers;
        if (live || !Object.hasOwn(write.row, 'description')) pairs.push([write, peer]);
      }
      if (!pairs.length) break;
      for (const [write, peer] of pairs) {
        peer.id = write.id;
        writes.delete(write);
        peers.delete(peer);
      }
    }
  }
  return tied;
}

function undoWatch(before, written, live) {
  // vaultEdit materializes defaults even when the user only changes valuation.
  const empty = vaultEdit({}, { id: live.id }).vault;
  const normalize = row => ({ ...row, vault: { ...empty, ...row.vault, id: live.id } });
  const restored = undoFields(normalize(before), normalize(written), normalize(live));
  if (!before.vault && same(restored.vault, empty)) delete restored.vault;
  return restored;
}

function undoRows(before, written, live, identity = row => row.id, reconcile = undoFields) {
  const original = new Map(before.map(row => [identity(row), row]));
  const imported = new Map(written.map(row => [identity(row), row]));
  const current = new Map(live.map(row => [identity(row), row]));
  for (const [id, row] of imported) {
    if (!same(current.get(id), row)) {
      if (current.has(id) && original.has(id)) current.set(id, reconcile(original.get(id), row, current.get(id)));
      continue;
    }
    if (original.has(id)) current.set(id, original.get(id));
    else current.delete(id);
  }
  for (const [id, row] of original) {
    if (!imported.has(id) && !current.has(id)) current.set(id, row);
  }
  return [...current.values()];
}

function preserveArchiveDecisions(restored, written, live) {
  const prior = readArchiveHistory(written), current = readArchiveHistory(live);
  for (const id of new Set([...Object.keys(written.archived ?? {}), ...Object.keys(current)])) {
    const entry = live.archived?.[id];
    const event = current[id]?.at(-1);
    if (same(entry, written.archived?.[id]) && (!event || same(event, prior[id]?.at(-1)))) continue;
    // A later decision owns the entire classification, even on the same day.
    for (const field of ['archived', 'archive_legacy_kept']) {
      if (Object.hasOwn(live[field] ?? {}, id)) {
        restored[field] = { ...restored[field], [id]: live[field][id] };
      } else if (restored[field]) delete restored[field][id];
    }
  }
}

function preserveAssignedBinders(restored, live) {
  const binders = new Map(restored.binders.map(row => [row.id, row]));
  for (const [watch, id] of Object.entries(restored.assign)) {
    const binder = binders.get(id) ?? live.binders.find(row => row.id === id);
    if (!binder) { delete restored.assign[watch]; continue; }
    binders.set(id, binder);
  }
  restored.binders = [...binders.values()];
}

function undoSharedRecords(key, original, written, current) {
  if (!written || !current) return;
  const before = jsonOr(original, null), own = jsonOr(written, null), live = jsonOr(current, null);
  if ([PREFS, HISTORY_KEY, BINDERS_KEY, EXTRAS_KEY].includes(key)) {
    if (!own || !live || (original && !before)) throw Error('Keep the recovery copy until the saved data can be read.');
    const initial = before ?? emptyStores[key] ?? { format: own.format, version: own.version, wear: {}, serials: {} };
    const restored = undoFields(initial, own, live);
    if (key === PREFS) preserveArchiveDecisions(restored, own, live);
    if (key === BINDERS_KEY) preserveAssignedBinders(restored, live);
    if (!same(restored, live)) return JSON.stringify(restored);
  } else if (key === WISHLIST_KEY && Array.isArray(own) && Array.isArray(live)) {
    const rows = undoRows(before ?? [], own, live);
    if (!same(rows, live)) return JSON.stringify(rows);
  } else if (key === COLLECTION_KEY && own?.watches && live?.watches && (!original || before?.watches)) {
    const restored = { ...live };
    for (const field of ['watches', 'conflicts', 'held']) {
      if (field === 'held' && before && Object.hasOwn(before, field) && !Array.isArray(before.held)) {
        // Preserve unreadable data alongside any records merged since import.
        const damaged = before.held == null ? [] : [{ key, field, value: before.held }];
        restored.held = undoRows(damaged, own.held ?? [], live.held ?? [], stable);
        continue;
      }
      restored[field] = undoRows(before?.[field] ?? [], own[field], live[field], field === 'watches' ? undefined : stable,
        field === 'watches' ? undoWatch : undoFields);
    }
    if (before && live.backed_up_on === own.backed_up_on) restored.backed_up_on = before.backed_up_on;
    if (!same(restored, live)) {
      restored.revision = newId();
      const text = JSON.stringify(restored);
      if (openCollection({ getItem: () => text }).load().error) throw Error('The combined watch edits could not be verified.');
      return text;
    }
  } else if (key === COLLECTION_KEY || key === WISHLIST_KEY) {
    throw Error('The original and current records could not be compared.');
  }
}

function serviceSnapshot(text) {
  return jsonOr(text, null)?.watches?.map(row => [row.id, row.vault?.services ?? []]);
}

// The publication bit can lag the collection. Identify edits of the
// restored result without mistaking an append to the input for publication.
function restoredServices(snapshot, current) {
  const checkpoint = snapshot.rollbackServices;
  if (!checkpoint) return false;
  const rows = serviceSnapshot(current);
  if (snapshot.published == null) return same(rows, checkpoint.restored) || !same(rows, checkpoint.before);
  if (!rows || !checkpoint.inputRevision || jsonOr(current, null)?.revision === checkpoint.inputRevision) return false;
  // A legacy acknowledgement applies to the whole collection. A single
  // corrected price or service must not conceal another unrestored watch.
  const input = new Map(checkpoint.before), live = new Map(rows);
  const watches = new Map(jsonOr(current, null).watches.map(row => [row.id, row]));
  if (snapshot.rollbackRejected) return false;
  const targets = new Map(checkpoint.restored);
  for (const id of input.keys()) if (!targets.has(id) && live.has(id)) return false;
  if (snapshot.rollbackToken && snapshot.rollbackReceipt === 0) {
    // A standalone writer strips the prefix. Require the complete
    // restored membership and service checkpoint apart from the single
    // subsequent edit. A partial merge cannot certify missing rows.
    const missing = [...targets.keys()].filter(id => !live.has(id));
    if (missing.length > 1 || ![...input.keys()].every(id =>
        !targets.has(id) || same(live.get(id), targets.get(id)))) return false;
    const fields = checkpoint.fields ?? [];
    const matched = fields.filter(([id, field, before, restored]) =>
      watches.has(id) && !same(before, restored) && same(watches.get(id)[field] ?? null, restored));
    const returned = [...targets.keys()].filter(id => !input.has(id) && live.has(id));
    return missing.length ? matched.length > 0 && matched.length === fields.length :
      matched.length > 0 || (returned.length > 0 && fields.length <= 1);
  }
  for (const [id, restored] of checkpoint.restored) {
    if (!live.has(id)) return false;
    if (!input.has(id)) continue;
    const before = input.get(id), services = live.get(id);
    if (same(before, restored) || same(services, restored)) continue;
    if (same(services.slice(0, before.length), before)) return false;
    // Older journals have no receipt. A rename can leave the imported
    // date and cost intact even when the exact prefix no longer matches.
    const occurrences = (list, item) => list.filter(row =>
      row.date === item.date && row.cost === item.cost).length;
    if (restored.some(item => occurrences(services, item) < occurrences(restored, item) &&
        occurrences(before, item) < occurrences(restored, item))) return false;
    if (before.some(item => occurrences(services, item) > occurrences(restored, item) &&
        occurrences(before, item) > occurrences(restored, item))) return false;
  }
  for (const [id, field, before] of checkpoint.fields ?? []) {
    if (!watches.has(id) || same(watches.get(id)[field] ?? null, before)) return false;
  }
  return true;
}

async function restoreVaultSnapshot(snapshot, latestPhotos) {
  await refreshEncrypted();
  // Main v2 and inline v1 snapshots predate write tracking. Restore their
  // complete originals, including removed keys and replaced owner photos.
  const legacy = !snapshot.base || !snapshot.writes;
  if (legacy && !snapshot.keys) throw Error(CORRUPT_JOURNAL_MESSAGE);
  const writes = snapshot.writes ?? { keys: {}, photos: {} };
  let kept = Boolean(snapshot.kept);
  // Restore the collection first. Never remove its recovery copy if an
  // interrupted older writer left no way to identify the replacement.
  const uncertain = (!Object.hasOwn(writes.keys, COLLECTION_KEY) || (snapshot.base && !Object.hasOwn(snapshot.base.keys, COLLECTION_KEY))) &&
    localStorage.getItem(COLLECTION_KEY) !== snapshot.keys?.[COLLECTION_KEY];
  const keys = legacy ? snapshotKeys() : new Set([...Object.keys(snapshot.keys ?? {}), ...Object.keys(snapshot.base?.keys ?? {})]);
  for (const key of keys) {
    const original = legacy ? snapshot.keys[key] : snapshot.base.keys[key];
    if (key === IMPORT_JOURNAL_KEY) continue;
    const restore = () => {
      // Startup read the snapshot before joining the collection lock.
      // A queued writer may since have witnessed this exact publication.
      if (key === COLLECTION_KEY && snapshot.rollbackToken) {
        const latest = readJournal();
        if (latest?.started === snapshot.started && latest?.rollbackToken === snapshot.rollbackToken) {
          for (const flag of ['rollbackReceipt', 'published', 'rollbackComplete', 'rollbackRejected']) {
            if (latest[flag]) snapshot[flag] = latest[flag];
          }
        }
      }
      const current = localStorage.getItem(key);
      if (legacy) {
        if (current === (original ?? null)) return;
        if (original == null) localStorage.removeItem(key);
        else localStorage.setItem(key, original);
        return;
      }
      if (!Object.hasOwn(writes.keys, key) || (snapshot.base && !Object.hasOwn(snapshot.base.keys, key))) {
        if (current !== snapshot.keys[key]) kept = true;
        return;
      }
      if (current === original) return;
      if (key === COLLECTION_KEY && snapshot.rollbackToken && !snapshot.rollbackRejected) {
        const live = jsonOr(current, null);
        const index = Array.isArray(live?.held) ? live.held.findIndex(row => same(row, { rollback: snapshot.rollbackToken })) : -1;
        const prefix = rollbackPrefix(snapshot.rollbackToken);
        if (index >= 0 || current?.startsWith(prefix)) {
          // Older journals published a held entry. Acknowledge either
          // representation before removing the temporary evidence.
          snapshot.rollbackReceipt = 1;
          persistJournal(snapshot);
          if (index >= 0) live.held.splice(index, 1);
          const cleaned = index >= 0 ? JSON.stringify(live) : current.slice(prefix.length);
          localStorage.setItem(key, cleaned);
          if (localStorage.getItem(key) !== cleaned) throw Error('The restored collection could not be verified.');
          kept = true;
          return;
        }
      }
      // A restored service can exactly equal an import addition. Remember
      // the fresh collection revision before publishing it, then mark it
      // complete so subsequent user edits are never undone on restart.
      if (key === COLLECTION_KEY && snapshot.rollbackRevision &&
          (snapshot.rollbackComplete || snapshot.published === 1 || snapshot.rollbackReceipt === 1 ||
           jsonOr(current, null)?.revision === snapshot.rollbackRevision ||
           restoredServices(snapshot, current))) {
        kept = true;
        return;
      }
      if (key === RECOVERY_KEY && uncertain) { kept = true; return; }
      let value = current;
      const history = snapshot.history?.[key] ?? [];
      for (let index = history.length; index >= 0; index--) {
        const base = index ? history[index - 1].nextBase : original;
        const written = history[index]?.written ?? writes.keys[key];
        if (value === written) value = base;
        else if (value !== base) {
          kept = true;
          const logical = key === COLLECTION_KEY && base == null ? JSON.stringify(snapshot.legacy) : base;
          if (snapshot.base) value = undoSharedRecords(key, logical, written, value) ?? value;
        }
      }
      if (value === current) return;
      const checkpoint = key === COLLECTION_KEY && jsonOr(value, null)?.revision;
      if (checkpoint) {
        snapshot.rollbackRevision = checkpoint;
        snapshot.rollbackToken = newId();
        // Reserve the publication bit before touching the collection.
        // A changed service list alone does not prove the write succeeded.
        snapshot.published = 0;
        snapshot.rollbackReceipt = 0;
        snapshot.rollbackRejected = 0;
        // Completion can fail after publication. Never subtract the import
        // from already restored services or subsequent edits to those rows.
        const before = serviceSnapshot(current), restored = serviceSnapshot(value);
        if (before && restored) {
          const input = jsonOr(current, {}) ?? {}, fields = [];
          const after = new Map((jsonOr(value, null)?.watches ?? []).map(row => [row.id, row]));
          for (const row of input.watches ?? []) {
            const next = after.get(row.id);
            if (!next) continue;
            for (const field of new Set([...Object.keys(row), ...Object.keys(next)])) {
              if (field !== 'vault' && !same(row[field], next[field])) {
                fields.push([row.id, field, row[field] ?? null, next[field] ?? null]);
              }
            }
          }
          snapshot.rollbackServices = { before, restored, inputRevision: input.revision, fields };
        } else delete snapshot.rollbackServices;
        persistJournal(snapshot);
      }
      if (value == null) localStorage.removeItem(key);
      else if (!checkpoint) localStorage.setItem(key, value);
      else {
        // Capture the readback while the collection lock still excludes
        // other writers. A later revision cannot invalidate this receipt.
        // Keep the receipt outside the JSON data model. Even a separate
        // My Collection page without the Vault hooks cannot export it as
        // an owner record. Malformed originals still round trip exactly.
        const publication = Array.isArray(JSON.parse(value).held) ?
          rollbackPrefix(snapshot.rollbackToken) + value : value;
        try { localStorage.setItem(key, publication); }
        catch (error) {
          if (localStorage.getItem(key) === current) {
            snapshot.rollbackRejected = 1;
            persistJournal(snapshot);
          }
          throw error;
        }
        if (localStorage.getItem(key) !== publication) throw Error('The restored collection could not be verified.');
        snapshot.rollbackReceipt = 1;
        try { persistJournal(snapshot); }
        catch (error) {
          // A verified write can outlive its receipt. Use the independently
          // reserved publication bit before releasing the collection lock.
          snapshot.rollbackReceipt = 0;
          snapshot.published = 1;
          persistJournal(snapshot);
          if (publication !== value) localStorage.setItem(key, value);
          throw error;
        }
        if (publication !== value) localStorage.setItem(key, value);
        if (localStorage.getItem(key) !== value) throw Error('The restored collection could not be verified.');
      }
      if (checkpoint) {
        // Flipping a reserved digit needs no extra quota. Keep the existing
        // completion flag for older readers and interrupted journals.
        snapshot.published = 1;
        persistJournal(snapshot);
        snapshot.rollbackComplete = true;
        persistJournal(snapshot);
      }
    };
    if (key === COLLECTION_KEY || key === WISHLIST_KEY) {
      await (vaultModule.default ?? globalThis.VaultStore).locked(key, async () => withRollbackReceipt(restore));
    } else await supportLock(restore);
  }
  await supportLock(() => {
    const saved = localStorage.getItem(BINDERS_KEY);
    if (saved !== null) {
      // Optional pruning cannot establish orphans from unreadable data.
      const state = jsonOr(saved, null);
      if (!Array.isArray(state?.binders) || !state.binders.every(row => typeof row?.id === 'string') ||
          !state.assign || typeof state.assign !== 'object' || Array.isArray(state.assign)) return;
      const restored = openCollection().load();
      if (restored.error) return;
      const watches = new Set(restored.watches.map(row => row.id));
      const binders = new Set(state.binders.map(row => row.id));
      let corrected = false;
      // The restored endpoints are authoritative, even for a collection-only
      // import or a legacy journal without an original collection snapshot.
      for (const [watch, id] of Object.entries(state.assign)) {
        if (watches.has(watch) && binders.has(id)) continue;
        delete state.assign[watch];
        corrected = true;
      }
      if (corrected) {
        try { localStorage.setItem(BINDERS_KEY, JSON.stringify(state)); }
        catch { /* Optional pruning must not strand photo recovery. */ }
      }
    }
  });
  let photos = snapshot.photos ?? null;
  if (!photos && expectsPhotoCopies(snapshot)) {
    try { photos = await loadPhotoCopies(snapshot); }
    catch { throw missingPhotoCopies(); }
    if (!photos || typeof photos !== 'object') throw missingPhotoCopies();
  } else if (!photos) photos = await loadPhotoCopies(snapshot);
  if (!latestPhotos && ((legacy && photos) || Object.keys(writes.photos).length)) throw missingPhotoCopies();
  if (photos && latestPhotos) {
    const { jpegFromDataUrl, thumbFromBlob } = await import('../assets/js/vault-photos.js');
    const durable = await persistedPhotos();
    const now = durable ?? await photoRecords(await latestPhotos());
    if (!now) throw missingPhotoCopies();
    const ids = new Set([...Object.keys(now), ...Object.keys(photos),
      ...Object.keys(writes.photos), ...Object.keys(snapshot.base?.photos ?? {})]);
    for (const id of ids) {
      if (now[id] === photos[id]) continue;
      const hash = now[id] == null ? null : await digest(now[id]);
      if (!legacy && Object.hasOwn(snapshot.base.photos, id) && !Object.hasOwn(writes.photos, id)) {
        throw Error('An earlier import left an unconfirmed photo. Its recovery copy was kept. Review the photos before discarding it.');
      }
      if (!legacy && (!Object.hasOwn(snapshot.base.photos, id) || hash !== writes.photos[id])) { kept = true; continue; }
      const full = photos[id] && jpegFromDataUrl(photos[id]);
      const record = full && { full, ...await thumbFromBlob(full) };
      if (photos[id] && !record) throw missingPhotoCopies();
      if (!await photoLock(() => comparePhoto(latestPhotos, id, now[id], record))) {
        if (legacy || durable) throw missingPhotoCopies();
        kept = true;
      } else if (photos[id] == null) delete now[id];
      else now[id] = photos[id];
    }
    if (durable && !same(now, await persistedPhotos())) throw missingPhotoCopies();
    if (legacy && !durable && !same(photos, await photoRecords(await latestPhotos()))) throw missingPhotoCopies();
  }
  await flushEncrypted();
  return kept;
}

function rawJournal() {
  try { return localStorage.getItem(IMPORT_JOURNAL_KEY); } catch { return null; }
}

function readJournal() {
  try {
    const raw = localStorage.getItem(IMPORT_JOURNAL_KEY);
    if (!raw) return null;
    const journal = JSON.parse(raw);
    return ['mrtictoctalk-vault-import-journal-v1', 'mrtictoctalk-vault-import-journal-v2'].includes(journal?.format) ? journal : null;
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
  return vaultLock(IMPORT_STATE, cleanupUnderLock);
}

async function cleanupUnderLock() {
  try {
    await refreshEncrypted();
    if (!readJournal()) await removeRollbackReceipts();
    if (localStorage.getItem(IMPORT_JOURNAL_KEY) !== null) return false;
    finishImport();
    await retryReceiptCleanup();
  } catch { return false; }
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
  return vaultLock(IMPORT_STATE, async () => {
    await refreshEncrypted();
    await discardUnderLock();
    finishImport();
    return true;
  });
}

async function discardUnderLock() {
  const before = rawJournal();
  localStorage.removeItem(IMPORT_JOURNAL_KEY);
  if (localStorage.getItem(IMPORT_JOURNAL_KEY) !== null) throw Error('The recovery record could not be discarded. Nothing was changed.');
  try { await flushEncrypted(); }
  catch (error) {
    // Keep the recovery record so the escape options stay available on the next reload.
    try { if (before !== null) localStorage.setItem(IMPORT_JOURNAL_KEY, before); } catch { /* Reported below. */ }
    throw Error('The recovery record could not be discarded because storage could not be saved. Nothing was changed. ' + (error?.message ?? ''));
  }
  // Once discard is durable, any remaining tokens are harmless orphans.
  await removeRollbackReceipts();
  try { await clearPhotoCopies(); } catch { /* Removed on the next clean startup. */ }
  return true;
}

const hasImportWrites = journal => !journal?.writes ||
  Object.keys(journal.writes.keys).length > 0 || Object.keys(journal.writes.photos).length > 0;

async function clearJournal() {
  // Remove the localStorage journal first and confirm it is gone. Only then may the IndexedDB photo
  // recovery copy be deleted, so an interrupted cleanup never leaves an active journal that points to a
  // deleted photo snapshot. Once the journal is confirmed gone, photo cleanup is best effort: a cleanup
  // hiccup after a committed import must never turn that import into a failure or a rollback.
  const previous = localStorage.getItem(IMPORT_JOURNAL_KEY);
  localStorage.removeItem(IMPORT_JOURNAL_KEY);
  if (localStorage.getItem(IMPORT_JOURNAL_KEY) !== null) {
    throw Error('The import recovery journal could not be cleared.');
  }
  // With passphrase protection on, removeItem only clears the journal from memory. The removal is persisted
  // only when flushEncrypted() succeeds, so its failure must stop cleanup: otherwise encrypted storage could
  // still hold the journal while the IndexedDB photo recovery copy is already gone.
  try { await flushEncrypted(); }
  catch (error) {
    // A later lock must never flush an unjournaled replacement after a rejected commit.
    if (previous !== null && hasImportWrites(jsonOr(previous, null))) localStorage.setItem(IMPORT_JOURNAL_KEY, previous);
    throw error;
  }
  try { await clearPhotoCopies(); } catch { /* Orphaned photo copies are removed on the next cleanup. */ }
}

// True when the journal says a photo recovery copy was saved outside localStorage.
const expectsPhotoCopies = journal => Array.isArray(journal?.photoIds) && ['indexeddb', 'memory'].includes(journal?.photoStore);

const missingPhotoCopies = () => Error('The photo recovery copy for the unfinished import is missing or unreadable. Your original records were put back, and the recovery copy is kept so the photos can be restored later.');

// Runs at startup and before every import. If an earlier import never finished (browser closed, tab killed,
// storage failure), the records and photos saved before that import are put back.
function finishImport() {
  const state = importStateNow();
  if (state.active && rawJournal() === null) {
    localStorage.setItem(IMPORT_STATE, JSON.stringify({ generation: state.generation }));
  }
}

export async function recoverInterruptedImport(latestPhotos) {
  return vaultLock(IMPORT_STATE, async () => {
    const recovered = await recoverUnderLock(latestPhotos);
    finishImport();
    return recovered;
  });
}

async function recoverUnderLock(latestPhotos) {
  await retryReceiptCleanup();
  await refreshEncrypted();
  const journal = readJournal();
  if (!journal) {
    await removeRollbackReceipts();
    // A damaged journal is reported, never silently ignored, and its photo recovery copy is kept.
    if (localStorage.getItem(IMPORT_JOURNAL_KEY) !== null) throw Error(CORRUPT_JOURNAL_MESSAGE);
    await clearPhotoCopies();
    return false;
  }
  const kept = await restoreVaultSnapshot(journal, latestPhotos);
  await clearJournal();
  await removeRollbackReceipts();
  if (kept && typeof document !== 'undefined') {
    const status = byId('status');
    if (status) status.textContent = keptMessage;
    if (typeof window !== 'undefined' && window.dispatchEvent) {
      window.dispatchEvent(new StorageEvent('storage', { key: COLLECTION_KEY }));
      return false; // Keep the specific message instead of the generic startup notice.
    }
  }
  return true;
}

const keptMessage = 'The import failed. The records it changed were put back. Newer changes saved in another tab were kept.';
const verificationFailed = check => check === false || (check && typeof check === 'object' && ['MISMATCH', 'FAILED'].includes(check.status));

// Stages an import: snapshot first, run the import, verify it, and only then clear the recovery journal.
// If the import or its verification fails or throws, undo only writes still owned by this import.
export async function stagedImport(latestPhotos, work, verify) {
  return vaultLock(IMPORT_STATE, async () => {
    await recoverUnderLock(latestPhotos);
    const state = { active: newId(), preparing: true, generation: importStateNow().generation + 1 };
    localStorage.setItem(IMPORT_STATE, JSON.stringify(state));
    activeImport = state.active;
    try { return await runImport(latestPhotos, work, verify, ledger().sequence); }
    finally { activeImport = null; finishImport(); }
  });
}

async function runImport(latestPhotos, work, verify, sequence) {
  let snapshot;
  try {
    snapshot = await captureVaultSnapshot(latestPhotos);
    snapshot.sequence = sequence;
    await refreshEncrypted();
  }
  catch { throw Error('Cannot save a recovery copy before importing. Your collection is unchanged. Free up browser space and try again.'); }
  try {
    localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(snapshot));
    const { active, generation } = importStateNow();
    localStorage.setItem(IMPORT_STATE, JSON.stringify({ active, generation }));
    await flushEncrypted();
  } catch {
    try { await clearJournal(); } catch { /* Keep both recovery stores for startup. */ }
    throw Error('Cannot save a recovery copy before importing. Your collection is unchanged. Free up browser space and try again.');
  }
  const rollback = async pending => {
    const saved = readJournal();
    const kept = await restoreVaultSnapshot(pending ?? (saved?.started === snapshot.started ? saved : snapshot), latestPhotos);
    await clearJournal();
    return kept;
  };
  const fail = async (message, verification, pending) => {
    let kept;
    try { kept = await rollback(pending); }
    catch { throw Error('The import failed and the original records could not be restored yet. They are kept in a recovery copy and will be restored the next time the app opens.'); }
    const failure = Error(kept
      ? keptMessage
      : message + ' Your original records and photos were restored unchanged.');
    failure.rolledBack = true;
    if (verification) failure.verification = verification;
    throw failure;
  };
  let result, check = null;
  try {
    result = await work(snapshot);
    if (verify) check = await verify(result, snapshot);
  } catch (error) {
    const saved = readJournal();
    if (!verify && !hasImportWrites(saved)) {
      await clearJournal();
      throw error;
    }
    await fail(error?.message ?? String(error), null, error.importJournal);
  }
  if (verificationFailed(check)) {
    await fail('The imported records did not match the backup.', check);
  }
  const committed = readJournal() ?? snapshot;
  try {
    await flushEncrypted();
    await clearJournal();
  } catch (error) {
    if (!hasImportWrites(committed)) throw error;
    await fail(error.message, null, committed);
  }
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

export function vaultIsEmpty(bundle) {
  const c = obj(bundle?.collection);
  return !list(c.watches).length && !list(c.conflicts).length && !list(c.held).length &&
    !Object.keys(obj(c.vault_photos?.photos)).length && !list(bundle?.wishlist).length &&
    !Object.keys(obj(c.vault_extras?.serials)).length && !Object.keys(obj(c.vault_extras?.wear)).length &&
    !list(c.binders?.binders).length && !list(c.value_history).length;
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
  const expectedPhotos = empty ? { ...bundlePhotos } : { ...bundlePhotos, ...beforePhotos };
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

const jsonOr = (raw, fallback) => { try { return raw == null ? fallback : JSON.parse(raw); } catch { return fallback; } };

async function captureBundle(db, latestPhotos) {
  const snapshot = captureLocal(db);
  snapshot.import = importStateNow();
  snapshot.importing = importing(snapshot.import);
  snapshot.portfolio = backupPortfolio(snapshot.current.watches, snapshot.read);
  snapshot.photos = await (await latestPhotos()).exportAll();
  return snapshot;
}

function checkPhotoLimit(photos) {
  // Keep this in sync with splitPhotos in vault-photos.js.
  if (Object.keys(photos).length > 500) throw Error('This backup has more than 500 photos, which is over the restore limit of 500 photos. Remove photos from some watches until 500 or fewer remain, then export again.');
}

export async function buildBundle({ db, latestPhotos, snapshot }) {
  const source = snapshot ?? await captureBundle(db, latestPhotos);
  checkPhotoLimit(source.photos);
  if (snapshot) {
    try { await verifyExportPhotos(source.photos); }
    catch { throw Error('Your saved photos could not be confirmed. Reload the Vault and generate another backup.'); }
  }
  const { current } = source;
  const { withPhotos } = await import('../assets/js/vault-photos.js');
  const { withExtras, openExtras } = await import('../assets/js/vault-wear-log.js');
  const records = backupText(exportableRecords(current), today());
  const data = JSON.stringify({ ...JSON.parse(records), ...source.portfolio });
  const collection = JSON.parse(withPhotos(withExtras(data, openExtras(source).load()), source.photos));
  const wishlist = source.read(WISHLIST_KEY, []);
  const bundle = {
    format: BUNDLE_FORMAT, version: 1, backup_format_version: FORMAT_VERSION, app_version: APP_VERSION,
    exported_on: new Date().toISOString(),
    collection,
    wishlist: Array.isArray(wishlist) ? wishlist : [],
    prefs: source.read(PREFS, {}),
    recovery_copy: exportableRecovery(source.getItem(RECOVERY_KEY)),
    dismissed_ownership: source.getItem(DISMISSED_KEY)
  };
  bundle.counts = countBundle(bundle);
  return bundle;
}

// Counts used by the side-by-side migration verification report.
export function countBundle(bundle) {
  const c = exportableRecords(bundle.collection) ?? {};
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
    owner_photos: Object.keys(c.vault_photos?.photos ?? {}).length,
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
  const collection = exportableRecords(bundle.collection);
  if (collection !== bundle.collection) {
    // Older exports counted the receipt itself. Only adjust that exact count.
    const counts = bundle.counts?.held_records === bundle.collection.held.length ?
      { ...bundle.counts, held_records: collection.held.length } : bundle.counts;
    bundle = { ...bundle, collection, counts };
  }
  const mode = vaultIsEmpty(before) ? 'empty' : 'merge';
  let normalized, source;
  const { check } = await stagedImport(latestPhotos, journal => importBundle(bundle, {
    journal, db, latestPhotos, reloadWishlist, mode, confirmed: before.collection,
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
export async function importBundle(bundle, { db, latestPhotos, reloadWishlist, mode = 'merge', confirmed, onValidated, journal = readJournal() }) {
  const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
  const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
  const apart = splitPhotos(JSON.stringify(bundle.collection));
  const { main, extras, portfolio } = splitBackup(apart.rest);
  const incoming = { ...exportableRecords(parseBackup(main)), backed_up_on: '' };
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
  const current = db.load();
  onValidated?.();
  const before = current.error ? null : await importState(db, latestPhotos);
  const live = db.load();
  const action = current.error ? 'replace' : 'merge';
  const atCapture = jsonOr(journal?.keys?.[COLLECTION_KEY], null);
  const approved = confirmed ?? (atCapture?.watches ? atCapture : current);
  const prepared = preserveConcurrentRows(incoming, approved, live, action);
  const restored = await importStore(db, journal).restore(prepared, action, live.revision);
  if (apart.photos) {
    // Keep every owner photo in the bundle, including photos whose watch record is held or missing.
    for (const [id, full] of bundlePhotos) {
      const record = { full, ...await thumbFromBlob(full) };
      await writePhoto(journal, latestPhotos, id, record, apart.photos[id]);
    }
  }
  await writeSupportingData(journal, storage => {
    if (extras) { const store = openExtras(storage); store.save(mergeExtras(store.load(), extras)); }
    if (portfolio) restorePortfolio(portfolio, restored.watches, storage);
  });
  if (Array.isArray(bundle.wishlist) && bundle.wishlist.length) {
    await openWishlist().merge(bundle.wishlist, journalStorage(journal));
    reloadWishlist?.();
  }
  await writeSupportingData(journal, storage => {
    if (mode === 'empty' || obj(bundle.prefs) === bundle.prefs) {
      const existingPrefs = readLocal(PREFS, {});
      const { prefs: nextPrefs } = mergePreferences(existingPrefs, bundle.prefs, { mode: current.error ? 'replace' : mode });
      storage.setItem(PREFS, JSON.stringify(nextPrefs));
    }
    if (typeof bundle.recovery_copy === 'string' && localStorage.getItem(RECOVERY_KEY) === null) {
      storage.setItem(RECOVERY_KEY, exportableRecovery(bundle.recovery_copy));
    }
    if (typeof bundle.dismissed_ownership === 'string' && localStorage.getItem(DISMISSED_KEY) === null) {
      storage.setItem(DISMISSED_KEY, bundle.dismissed_ownership);
    }
  });
  await reconcileImportDate(db, before, latestPhotos, journal);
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
  if (!host) return;
  const current = db?.load();
  const dates = readLocal(EXPORT_STATUS, {});
  for (const [kind, label] of Object.entries(partialLabels)) {
    const line = byId('export-status-' + kind);
    if (line) line.textContent = 'Last ' + label + ' export: ' + (dates[kind] || 'not recorded yet') + '.';
  }
  host.textContent = backupStatusText(current?.backed_up_on, current?.watches?.length);
  if (localStorage.getItem(RECEIPT_CLEANUP)) showUnconfirmed(current);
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
    finally { refreshBackupStatus(db, status); [exportBundle, exportEncrypted, importButton].forEach(b => { b.disabled = false; }); }
  };

  exportBundle.addEventListener('click', () => guard(async () => {
    const snapshot = await captureBundle(db, latestPhotos);
    const bundle = await buildBundle({ snapshot });
    download(JSON.stringify(bundle, null, 2) + '\n', 'MrTicTocTalk-Full-Vault-Bundle.json', 'application/json');
    if (resetsBackupReminder('bundle') && !await markCompleteBackup(db, reload, latestPhotos, snapshot)) return changedMessage;
    return 'Backup generated: your unencrypted Full Vault bundle is ready to download. Keep it private.';
  }));

  exportEncrypted.addEventListener('click', () => guard(async () => {
    const passphrase = await askPassphrase('Choose a passphrase for this encrypted backup (at least 8 characters). If you lose it, the backup cannot be opened.', true);
    if (passphrase === null) return 'Encrypted export cancelled.';
    const snapshot = await captureBundle(db, latestPhotos);
    const bundle = await buildBundle({ snapshot });
    const encrypted = await encryptBackup(JSON.stringify(bundle), passphrase);
    const unchanged = await matchingRevision(db, latestPhotos, snapshot) !== null;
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
    const mode = vaultIsEmpty(before) ? 'empty' : 'merge';
    if (!window.confirm(restoreQuestion(before, bundle, mode))) return 'Import cancelled.';
    let result;
    try {
      result = await restoreVerifiedBundle(bundle, before, { db, latestPhotos, reloadWishlist });
    } catch (error) {
      reload?.();
      result = { formatVersion: bundle.backup_format_version ?? 1, status: 'FAILED', rows: [],
        ...error?.verification, error: error?.message ?? String(error) };
      renderReport(report, result);
      return result.error;
    }
    reload?.();
    renderReport(report, result);
    file.value = '';
    const where = mode === 'empty' ? 'Imported into an empty Vault.' : 'Merged into your existing Vault.';
    return result.status === 'PASS'
      ? 'Backup restored: ' + where + ' PASS: Every count and every individual record matches.'
      : where + ' Some records do not match. Keep your original data and review the report.';
  }));
}
