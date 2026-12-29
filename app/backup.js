import { emptyExtras } from '../assets/js/vault-wear-log.js';
import { appendEntry, mergeEdit, independentWrite, recipient, replayStore, validEntries } from './recovery-journal.mjs';
import * as vaultStore from '../assets/js/vault-store.js';
import { openCollection, vaultEdit, backupText, collectionNotice, MAX_FILE, parseBackup, today, vaultCSV } from '../watch-search/collection-store.js';
import { openWishlist, readWishlistBackup, wishlistBackup } from './wishlist.mjs';

import { backupPortfolio, restorePortfolio, PREFS, readLocal } from './portfolio.mjs';
import { decryptBackup, encryptBackup, isEncryptedBackup } from './crypto.mjs';
import { usesMemory, conditionalPhotoWrite, verifyExportPhotos, RECOVERY_KEY, flush as flushEncrypted, refreshEncrypted, status as vaultStatus, verifyPersisted } from './collection-store.js';
import { backupStatusText, mergePreferences, readArchive, splitArchive } from './vault-organize.mjs';

const byId = id => document.getElementById(id);
const maxBackupBytes = 96 * 1024 * 1024;

const COLLECTION = 'mrtictoctalk:collection:v1';
const locked = (key, work) => (vaultStore.default ?? globalThis.VaultStore).locked(key, async () => work());

// Historical exports could include a bare receipt in held. Never
// remove an owner record with an extra field, even one named rollback.
function ownerRecords(data) {
  if (!Array.isArray(data?.held)) return data;
  const held = data.held.filter(row => !(row && Object.keys(row).length === 1 &&
    typeof row.rollback === 'string' && row.rollback.length > 0));
  return held.length === data.held.length ? data : { ...data, held };
}

function ownerCopy(text) {
  const data = jsonOr(text, null);
  const cleaned = ownerRecords(data);
  return data === cleaned ? text : JSON.stringify(cleaned);
}

// Read the historical receipt once. No new writes use its marker format.
async function migrateClosedReceipt() {
  const raw = rawJournal();
  const old = jsonOr(raw, null);
  if (!old?.token || old.token !== old.closedToken || old.format || !Number.isInteger(old.sequence) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(old.date) || typeof old.previous !== 'string') return;
  await locked(COLLECTION, () => {
    if (rawJournal() !== raw) return;
    const live = localStorage.getItem(COLLECTION);
    if (live === null) {
      localStorage.removeItem(IMPORT_JOURNAL_KEY);
      return;
    }
    const data = jsonOr(live, null);
    if (!data?.watches || data.backed_up_on !== old.date) return;
    const operation = crypto.randomUUID(), entries = [];
    const before = JSON.stringify({...data,revision:crypto.randomUUID(),backed_up_on:old.previous});
    appendEntry(entries, operation, 'receipt', COLLECTION, before, live);
    localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify({
      format:'mrtictoctalk-vault-import-journal-v2', operation, entries
    }));
  });
}

async function cleanOrphanReceipts() {
  await locked(COLLECTION, () => {
    const text = localStorage.getItem(COLLECTION);
    const clean = ownerCopy(text);
    if (text !== clean && localStorage.getItem(COLLECTION) === text) localStorage.setItem(COLLECTION, clean);
  });
}

function cleanRecoveryCopy() {
  const text = localStorage.getItem(RECOVERY_KEY);
  const cleaned = ownerCopy(text);
  if (text !== cleaned && localStorage.getItem(RECOVERY_KEY) === text) localStorage.setItem(RECOVERY_KEY, cleaned);
}

const receipts = new WeakMap();
function journalStorage(operation, owner) {
  return {
    get length() { return localStorage.length; },
    key: i => localStorage.key(i),
    getItem: key => localStorage.getItem(key),
    setItem(key, text) {
      const receipt = owner && receipts.get(owner);
      if (receipt && !receipt.entry && key === COLLECTION) {
        if (rawJournal() !== null) throw Error('An import is in progress.');
        const entries = [];
        receipt.entry = appendEntry(entries, receipt.operation, 'receipt', key, localStorage.getItem(key), text);
        localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify({
          format: 'mrtictoctalk-vault-import-journal-v2', operation: receipt.operation, entries
        }));
        return localStorage.setItem(key, text);
      }
      const journal = readJournal();
      if (operation && journal?.operation !== operation) throw Error('The import was interrupted.');
      if (journal?.entries && (operation || journal.entries.some(entry => entry.store === key))) {
        appendEntry(journal.entries, operation || crypto.randomUUID(), operation ? 'import' : 'edit',
          key, localStorage.getItem(key), text);
        localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
      }
      localStorage.setItem(key, text);
    }
  };
}

export function openBackupCollection() {
  const result = {};
  const normal = openCollection(journalStorage(null, result));
  result.load = () => ownerRecords(normal.load());
  for (const method of Object.keys(normal)) {
    if (method === 'load') continue;
    result[method] = async (...args) => {
      const storage = globalThis.localStorage;
      if (method === 'markBackedUp' && receipts.has(result)) receipts.get(result).calls++;
      if (usesMemory(storage) || !recipient(storage)) return normal[method](...args);
      // Let the shared validator produce the precise serialized revision.
      // Recheck that revision under the lock after asynchronous encryption.
      let write;
      const staged = openCollection({
        ...journalStorage(),
        setItem(store, after) { write = { store, before: storage.getItem(store), after }; }
      });
      const saved = await staged[method](...args);
      if (!write) return saved;
      const {store, before, after} = write;
      await locked(store, () => independentWrite(storage, store, before, after, method === 'add' ? args[0] : null));
      return saved;
    };
  }
  return result;
}

async function replayImport(snapshot) {
  const stores = new Set(snapshot.entries.filter(entry => entry.kind === 'import').map(entry => entry.store));
  let kept = false;
  for (const store of stores) {
    if (!SNAPSHOT_KEYS.includes(store) && !store.startsWith(LEGACY_VAULT_PREFIX)) throw Error(CORRUPT_JOURNAL_MESSAGE);
    await locked(store, () => {
      const journal = readJournal();
      if (journal?.operation !== snapshot.operation) throw Error(CORRUPT_JOURNAL_MESSAGE);
      const current = localStorage.getItem(store);
      let restored = replayStore(journal.entries, store, current, (original, written, live, steps) => {
        kept = true;
        if (live === null || written === null) return live;
        let target = JSON.parse(original), previous = JSON.parse(written);
        // A missing store represents an empty portfolio or preferences document.
        if (target === null && store === PREFS) target = {};
        if (target === null && store === HISTORY_KEY) target = [];
        if (target === null && store === BINDERS_KEY) target = { binders: [], assign: {} };
        if (target === null && store === COLLECTION) {
          const legacy = openCollection({ ...journalStorage(), getItem: key => journal.keys[key] ?? null }).load();
          target = { ...previous, watches: legacy.watches, held: legacy.held, conflicts: legacy.conflicts, backed_up_on: legacy.backed_up_on };
        }
        if (store === COLLECTION && target?.watches && previous?.watches) {
          // A nullable historical held list must not invalidate every
          // watch when replay combines it with a later revision.
          if (target.held === null) target.held = [];
          const prior = new Map(target.watches.map(row => [row.id, row]));
          for (const row of previous.watches) {
            const match = prior.get(row.id);
            if (match && !match.vault && row.vault) match.vault = vaultEdit({}, match).vault;
          }
        }
        for (const text of [...steps, live]) {
          const next = JSON.parse(text);
          target = mergeEdit(target, previous, next);
          previous = next;
        }
        if (same(target, previous)) return live;
        if (store === COLLECTION && target) {
          const initial = new Map((JSON.parse(original)?.watches ?? []).map(row => [row.id, row]));
          for (const row of target.watches) {
            if (!row.vault || initial.get(row.id)?.vault || !initial.has(row.id)) continue;
            if (same(row.vault, vaultEdit({}, { id: row.id }).vault)) delete row.vault;
          }
          target.revision = crypto.randomUUID();
        }
        return target === null ? null : JSON.stringify(target);
      });
      if (store === COLLECTION || store === RECOVERY_KEY) restored = ownerCopy(restored);
      if (current === restored) return;
      appendEntry(journal.entries, snapshot.operation, 'restore', store, current, restored);
      localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
      try {
        if (restored === null) localStorage.removeItem(store);
        else localStorage.setItem(store, restored);
        if (localStorage.getItem(store) !== restored) throw Error('Could not verify the restored records.');
      } catch (error) {
        // A rejected call can still have landed. Record the actual locked
        // read so a later edit cannot disguise a restore that never ran.
        const observed = localStorage.getItem(store);
        const latest = readJournal();
        if (latest?.operation === journal.operation && observed === current) {
          appendEntry(latest.entries, journal.operation, 'edit', store, observed, observed);
          localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(latest));
        }
        throw error;
      }
    });
  }
  if (stores.has(COLLECTION) || stores.has(BINDERS_KEY)) {
    await locked(BINDERS_KEY, () => {
      const collection = openCollection().load();
      const before = localStorage.getItem(BINDERS_KEY);
      const data = jsonOr(before, null);
      if (collection.error || !Array.isArray(data?.binders) || !data.assign ||
          Array.isArray(data.assign) || typeof data.assign !== 'object') return;
      const watches = new Set(collection.watches.map(row => row.id));
      const binders = new Set(data.binders.map(row => row?.id));
      const assign = Object.fromEntries(Object.entries(data.assign).filter(([id, binder]) =>
        watches.has(id) && binders.has(binder)));
      if (same(assign, data.assign)) return;
      const journal = readJournal();
      if (journal?.operation !== snapshot.operation) throw Error(CORRUPT_JOURNAL_MESSAGE);
      const after = JSON.stringify({ ...data, assign });
      appendEntry(journal.entries, snapshot.operation, 'restore', BINDERS_KEY, before, after);
      localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
      localStorage.setItem(BINDERS_KEY, after);
      if (localStorage.getItem(BINDERS_KEY) !== after) throw Error('Could not verify binder assignments.');
    });
  }
  return kept;
}

function photoLimit(photos) {
  if (Object.keys(photos ?? {}).length > 500) throw Error('This backup exceeds the restore limit of 500 photos. Remove photos from some watches until 500 or fewer remain.');
}

function requireIdleImport() {
  if (importing() || (rawJournal() !== null && !pendingReceipt())) {
    throw Error('Wait for the import to finish before exporting your records.');
  }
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
    const raw = ownerCopy(localStorage.getItem(recoveryKey));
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
    requireIdleImport();
    const start = captureLocal(db);
    const current = start.current;
    const json = format === 'json';
    let content;
    if (json) {
      const { withPhotos } = await import('../assets/js/vault-photos.js');
      const { withExtras, openExtras } = await import('../assets/js/vault-wear-log.js');
      const records = backupText(current, '');
      if (new Blob([records]).size > MAX_FILE) throw Error('The collection is larger than the 16 MB restore limit.');
      const data = JSON.stringify({ ...JSON.parse(records), ...backupPortfolio(current.watches) });
      start.photos = await (await latestPhotos()).exportAll();
      photoLimit(start.photos);
      content = withPhotos(withExtras(data, openExtras(start).load()), start.photos);
      if (await matchingRevision(db, latestPhotos, start) === null) {
        throw Error('Your collection changed during export. Please try again.');
      }
    } else content = vaultCSV(current);
    requireIdleImport();
    download(content, 'MrTicTocTalk-Vault.' + format, json ? 'application/json' : 'text/csv;charset=utf-8');
    recordExport(format);
    return json ? 'Collection records exported. This file is not encrypted.' :
      'Backup generated: your export is ready to download. It is not encrypted.';
  }

  async function restoreRecords(incoming, action, current, storage) {
    const db = openCollection(storage);
    // Recovery from corrupt storage already retains the raw records in the shared store.
    if (action !== 'replace' || current.error || !(current.watches.length || current.conflicts.length)) {
      return db.restore(incoming, action, current.revision);
    }
    const copy = JSON.stringify({ ...JSON.parse(backupText(current)), ...backupPortfolio(current.watches) });
    parseBackup(copy);
    if (db.load().revision !== current.revision) throw Error('Collection changed. Review it and try again.');
    storage.setItem(recoveryKey, copy);
    recovery.hidden = false;
    return db.restore(incoming, action, current.revision);
  }

  async function importCollection(raw) {
    const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
    const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
    const apart = splitPhotos(raw);
    const { main, extras, portfolio } = splitBackup(apart.rest);
    const incoming = { ...ownerRecords(parseBackup(main)), backed_up_on: '' };
    if (rawJournal() !== null) await recoverInterruptedImport(latestPhotos);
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
    let photoStore;
    let skipped = apart.skipped;
    let restored;
    try {
      ({ result: restored } = await stagedImport(latestPhotos, async journal => {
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

        const storage = journalStorage(journal.operation);
        const live = db.load();
        if (live.revision !== current.revision) {
          const confirmed = new Map(current.watches.map(row => [row.id, row]));
          const existing = new Map(live.watches.map(row => [row.id, row]));
          incoming.watches = incoming.watches.filter(row => !confirmed.has(row.id) || existing.has(row.id));
          if (action === 'merge') {
            incoming.watches = incoming.watches.filter(row => !existing.has(row.id) || same(confirmed.get(row.id), existing.get(row.id)));
          }
          if (action === 'replace') {
            for (const [id, row] of existing) {
              if (same(confirmed.get(id), row)) continue;
              incoming.watches = incoming.watches.filter(other => other.id !== id);
              incoming.watches.push(row);
            }
          }
        }
        const result = await restoreRecords(incoming, action, live, storage);
        let done = await reconcileImportDate(openCollection(storage), current, result);
        for (const [id, photo] of prepared) await importPhoto(photoStore, id, photo, apart.photos[id]);
        if (extras) {
          const store = openExtras(storage);
          store.save(mergeExtras(store.load(), extras));
        }
        // Photo processing yields to sibling edits, including new binder assignments.
        if (portfolio && prepared.length) {
          const latest = db.load();
          if (latest.error) throw Error(latest.error);
          if (latest.revision !== done.revision) done = latest;
        }
        if (portfolio) restorePortfolio(portfolio, done.watches, storage);
        const actual = await photoRecords(await latestPhotos());
        for (const [id] of prepared) {
          if (actual?.[id] !== apart.photos[id]) throw Error('The imported photo could not be verified.');
        }
        if (done.backed_up_on && (prepared.length || supportingChanged(journal.keys))) return restoreDate(openCollection(storage), '');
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
          const storage = journalStorage(journal.operation);
          const before = openWishlist().load();
          const result = await openWishlist(storage, { journaled: true }).merge(wanted);
          if (!same(before, result)) await restoreDate(openCollection(storage), '');
          await photoRecords(await latestPhotos());
          return result;
        });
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
    current, generation: generations.get(localStorage), getItem: key => values.get(key),
    read: (key, fallback) => jsonOr(values.get(key), fallback) ?? fallback,
    fingerprint: JSON.stringify([watches, conflicts, held, [...values]])
  };
}

async function matchingRevision(db, latestPhotos, start) {
  try {
    await flushEncrypted();
    await refreshEncrypted();
    const photos = await (await latestPhotos()).exportAll();
    if (await refreshEncrypted()) return null;
    const live = captureLocal(db);
    if (start.generation !== live.generation) return null;
    await verifyExportPhotos(photos);
    const ids = Object.keys(photos);
    if (live.fingerprint !== start.fingerprint || ids.length !== Object.keys(start.photos).length ||
        ids.some(id => photos[id] !== start.photos[id])) return null;
    return live.current.revision === start.current.revision ? start.current.revision : live.current.revision;
  } catch { return null; }
}

// Only change the date. A competing collection write invalidates the revision, so
// each retry takes all three sets of records from a fresh load.
async function restoreDate(db, previous, expected) {
  for (let attempt = 0; ; attempt++) {
    const latest = db.load();
    if (latest.error) throw Error(latest.error);
    if (expected && latest.revision !== expected) return latest;
    if (latest.backed_up_on === previous) return latest;
    const { watches, conflicts, held } = latest;
    try {
      return await db.restore({ watches, conflicts, held, backed_up_on: previous }, 'replace', latest.revision);
    } catch (error) {
      if (attempt >= 2) throw error;
    }
  }
}

// Photo work can yield to another tab that adds a watch and assigns it.
function restoreCurrentPortfolio(portfolio, db, storage) {
  const current = db.load();
  if (current.error) throw Error(current.error);
  restorePortfolio(portfolio, current.watches, storage);
}

async function reconcileImportDate(db, before, after) {
  if (!after.backed_up_on) return after;
  const records = ({ watches, conflicts, held }) => JSON.stringify([watches, conflicts, held]);
  return records(before) === records(after) ? after : restoreDate(db, '');
}

function pendingReceipt() {
  const journal = readJournal();
  const entry = journal?.entries?.[0];
  return entry?.kind === 'receipt' && entry.store === COLLECTION ? entry : null;
}

async function finishReceipt(entry, undo) {
  if (!entry || pendingReceipt()?.operation !== entry.operation) return;
  await locked(COLLECTION, async () => {
    if (pendingReceipt()?.operation !== entry.operation) return;
    const live = localStorage.getItem(COLLECTION);
    const current = jsonOr(live, null);
    const candidate = jsonOr(entry.after, null);
    const previous = jsonOr(entry.before, null)?.backed_up_on ?? '';
    if (undo && live === entry.after) {
      // Record the locked input before attempting a rollback. If this
      // write is blocked and another revision appears later, we cannot
      // prove the later receipt belongs to the interrupted export.
      const journal = readJournal();
      if (journal.entries.at(-1).kind !== 'restore') {
        appendEntry(journal.entries, entry.operation, 'restore', COLLECTION, live, entry.before);
        localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
      }
      if (entry.before === null) localStorage.removeItem(COLLECTION);
      else localStorage.setItem(COLLECTION, entry.before);
      if (localStorage.getItem(COLLECTION) !== entry.before) throw Error('The backup date could not be restored.');
    } else if (undo && live !== entry.before && current?.backed_up_on &&
               current.backed_up_on === candidate?.backed_up_on && current.backed_up_on !== previous) {
      const journal = readJournal();
      const read = journal.entries[1];
      // A different revision already present at the first verification
      // read could be another receipt. Keep it pending for a fresh export.
      if (read?.before !== entry.after ||
          journal.entries.some(row => row.kind === 'restore' && row.before === entry.after)) return;
      const after = JSON.stringify({ ...current, revision:crypto.randomUUID(), backed_up_on:previous });
      appendEntry(journal.entries, entry.operation, 'restore', COLLECTION, live, after);
      localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
      if (localStorage.getItem(COLLECTION) !== live) throw Error('The collection changed during recovery.');
      localStorage.setItem(COLLECTION, after);
      if (localStorage.getItem(COLLECTION) !== after) throw Error('The backup date could not be restored.');
    }
    await flushEncrypted();
    if (pendingReceipt()?.operation === entry.operation) localStorage.removeItem(IMPORT_JOURNAL_KEY);
    await flushEncrypted();
  });
}

async function markCompleteBackup(db, reload, latestPhotos, start, unchanged = true) {
  if (importing()) return false;
  const revision = await matchingRevision(db, latestPhotos, start);
  if (!unchanged || revision === null || vaultStatus().locked) return false;
  const previousReceipt = pendingReceipt();
  if (previousReceipt && previousReceipt.after !== revision) {
    await finishReceipt(previousReceipt, false);
  }
  if (rawJournal() !== null) return false;
  const receipt = { operation: crypto.randomUUID(), calls: 0 };
  receipts.set(db, receipt);
  let saved, verificationStart, confirmed = false;
  try {
    saved = await db.markBackedUp(revision) ?? db.load();
    verificationStart = db.load().revision;
    const journal = readJournal();
    if (journal?.operation === receipt.operation && receipt.entry) {
      appendEntry(journal.entries, receipt.operation, 'edit', COLLECTION, verificationStart, verificationStart);
      localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
    }
    confirmed = await locked('mrtictoctalk-vault-photos', async () => {
      if (await matchingRevision(db, latestPhotos, start) !== verificationStart) return false;
      return await matchingRevision(db, latestPhotos, start) === verificationStart;
    });
  } catch { /* Read back the journal even if the write threw after landing. */ }
  finally { receipts.delete(db); }
  const owns = receipt.calls < 2;
  if (!confirmed && owns && (saved || receipt.entry)) {
    try {
      const before = jsonOr(receipt.entry?.before, null);
      const written = jsonOr(receipt.entry?.after, null);
      const current = db.load();
      // An ordinary edit during verification can carry the candidate
      // date into a fresh revision. Remove only that date, preserving
      // the contents of the writer's revision and any newer receipt.
      const carried = written && current.backed_up_on === written.backed_up_on &&
        (verificationStart === receipt.entry.after || !same(current.watches, written.watches));
      const previous = before?.backed_up_on ?? start.current.backed_up_on;
      const result = await restoreDate(db, previous, carried ? current.revision : receipt.entry?.after);
      if (carried && result?.backed_up_on === written.backed_up_on && previous !== written.backed_up_on &&
          same(current.watches, result.watches) && pendingReceipt()?.operation === receipt.operation) {
        await restoreDate(db, previous, result.revision);
      }
      await flushEncrypted();
    } catch {
      const reminder = byId('backup-reminder');
      if (reminder) reminder.hidden = false;
    }
  }
  try { await finishReceipt(receipt.entry, !confirmed && owns); }
  catch { confirmed = false; }
  if (!confirmed) {
    const reminder = byId('backup-reminder');
    if (reminder) reminder.hidden = false;
  }
  reload?.();
  return confirmed;
}

function supportingChanged(before) {
  return [WISHLIST_KEY, PREFS, HISTORY_KEY, BINDERS_KEY, EXTRAS_KEY, RECOVERY_KEY, DISMISSED_KEY].some(key => {
    const live = localStorage.getItem(key);
    if (live === before[key]) return false;
    const defaults = { [WISHLIST_KEY]: [], [PREFS]: {}, [EXTRAS_KEY]: emptyExtras(),
      [HISTORY_KEY]: [], [BINDERS_KEY]: { binders: [], assign: {} } };
    if (Object.hasOwn(defaults, key)) {
      const empty = defaults[key];
      return !same(jsonOr(live, empty) ?? empty, jsonOr(before[key], empty) ?? empty);
    }
    return true;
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

async function clearPhotoCopies(snapshot) {
  memoryImages.clear();
  memoryPhotoCopies = null;
  if (!globalThis.indexedDB) return;
  try {
    await photoJournalTx('readwrite', store => {
      for (const entry of snapshot?.entries ?? []) {
        if (entry.kind === 'photo' && entry.after) store.delete(entry.after);
      }
      store.delete('current');
    });
  } catch { /* Nothing to clean. */ }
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
  return { operation: crypto.randomUUID(), entries: [], format: 'mrtictoctalk-vault-import-journal-v2', started: new Date().toISOString(), keys, ...saved };
}

// Large images remain in the photo database. The local entry references
// an encrypted pair instead of copying owner images into localStorage.
let memoryImages = new Map();
async function importPhoto(store, id, record, after) {
  const snapshot = readJournal();
  if (!snapshot?.entries) { await store.set(id, record); return true; }
  const before = (await photoRecords(store))?.[id] ?? null;
  if (before === after) return false;
  const pair = { before, after };
  const ref = crypto.randomUUID();
  if (snapshot.photoStore === 'indexeddb') {
    const key = await crypto.subtle.importKey('raw', base64ToBytes(snapshot.photoKey), 'AES-GCM', false, ['encrypt']);
    const { sealText } = await import('./crypto.mjs');
    const sealed = await sealText(key, JSON.stringify(pair), ref);
    await photoJournalTx('readwrite', db => db.put(sealed, ref));
  } else memoryImages.set(ref, pair);
  const journal = readJournal();
  if (journal?.operation !== snapshot.operation) throw Error('The import was interrupted.');
  appendEntry(journal.entries, journal.operation, 'photo', id, ref, ref);
  localStorage.setItem(IMPORT_JOURNAL_KEY, JSON.stringify(journal));
  await flushEncrypted();
  await store.set(id, record);
  return true;
}

async function photoPair(snapshot, entry) {
  if (entry.after === null || snapshot.photos) return { before: entry.before, after: entry.after };
  if (snapshot.photoStore !== 'indexeddb') return memoryImages.get(entry.after);
  const sealed = await photoJournalTx('readonly', db => db.get(entry.after));
  const key = await crypto.subtle.importKey('raw', base64ToBytes(snapshot.photoKey), 'AES-GCM', false, ['decrypt']);
  const { openText } = await import('./crypto.mjs');
  return JSON.parse(await openText(key, sealed, entry.after));
}

async function restoreVaultSnapshot(snapshot, latestPhotos) {
  let kept = false;
  if (snapshot.entries) kept = await replayImport(snapshot);
  else {
    for (const [key, value] of Object.entries(snapshot.keys ?? {})) {
      if (key === IMPORT_JOURNAL_KEY) continue;
      if (value === null || value === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
    // Keys created by the interrupted import (for example a legacy key) are removed.
    for (const key of snapshotKeys()) {
      if (!(key in (snapshot.keys ?? {}))) localStorage.removeItem(key);
    }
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
    if (snapshot.entries) {
      const owned = {};
      for (const entry of snapshot.entries.filter(row => row.kind === 'photo').reverse()) {
        const pair = await photoPair(snapshot, entry);
        if (!pair) throw missingPhotoCopies();
        const id = entry.store;
        if (globalThis.indexedDB && vaultStatus().mode === 'unlocked') {
          // The envelope can be unchanged despite a committed image write
          // from a second tab. Check the persisted image under the lock.
          const full = pair.before !== null && jpegFromDataUrl(pair.before);
          if (pair.before !== null && !full) throw missingPhotoCopies();
          const replacement = full ? { full, ...await thumbFromBlob(full) } : null;
          if (!await conditionalPhotoWrite(id, pair.after ?? undefined, replacement)) kept = true;
          continue;
        }
        if ((now[id] ?? null) !== pair.after) { kept = true; continue; }
        if (pair.before === null) await store.remove(id);
        else owned[id] = pair.before;
      }
      photos = owned;
    } else for (const id of Object.keys(now)) {
      if (!(id in photos) && typeof store.remove === 'function') await store.remove(id);
    }
    for (const [id, data] of Object.entries(photos)) {
      if (now[id] === data) continue;
      const full = jpegFromDataUrl(data);
      if (full) await store.set(id, { full, ...await thumbFromBlob(full) });
    }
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
    if (journal.entries !== undefined && !validEntries(journal.entries)) return null;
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
  try {
    await refreshEncrypted();
    await migrateClosedReceipt();
    await finishReceipt(pendingReceipt(), true);
    if (rawJournal() === null) {
      await cleanOrphanReceipts();
      cleanRecoveryCopy();
    }
    if (localStorage.getItem(IMPORT_JOURNAL_KEY) !== null) return false;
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
  const journal = readJournal();
  const before = rawJournal();
  await cleanOrphanReceipts();
  cleanRecoveryCopy();
  localStorage.removeItem(IMPORT_JOURNAL_KEY);
  if (localStorage.getItem(IMPORT_JOURNAL_KEY) !== null) throw Error('The recovery record could not be discarded. Nothing was changed.');
  try { await flushEncrypted(); }
  catch (error) {
    // Keep the recovery record so the escape options stay available on the next reload.
    try { if (before !== null) localStorage.setItem(IMPORT_JOURNAL_KEY, before); } catch { /* Reported below. */ }
    throw Error('The recovery record could not be discarded because storage could not be saved. Nothing was changed. ' + (error?.message ?? ''));
  }
  try { await clearPhotoCopies(journal); } catch { /* Removed on the next clean startup. */ }
  return true;
}

async function clearJournal() {
  const journal = readJournal();
  const raw = rawJournal();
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
  try { await flushEncrypted(); }
  catch (error) {
    if (raw !== null && journal?.entries?.length !== 0 && !rawJournal()) localStorage.setItem(IMPORT_JOURNAL_KEY, raw);
    throw error;
  }
  try { await clearPhotoCopies(journal); } catch { /* Orphaned photo copies are removed on the next cleanup. */ }
}

// True when the journal says a photo recovery copy was saved outside localStorage.
const expectsPhotoCopies = journal => Array.isArray(journal?.photoIds) && ['indexeddb', 'memory'].includes(journal?.photoStore);

const missingPhotoCopies = () => Error('The photo recovery copy for the unfinished import is missing or unreadable. Your original records were put back, and the recovery copy is kept so the photos can be restored later.');

// Runs at startup and before every import. If an earlier import never finished (browser closed, tab killed,
// storage failure), the records and photos saved before that import are put back.
export function recoverInterruptedImport(latestPhotos) {
  return locked(IMPORT_JOURNAL_KEY, () => recoverUnderLock(latestPhotos));
}

async function recoverUnderLock(latestPhotos) {
  await finishReceipt(pendingReceipt(), true);
  if (pendingReceipt()) throw Error('The backup date could not be confirmed.');
  const journal = readJournal();
  if (!journal) {
    await cleanOrphanReceipts();
    // A damaged journal is reported, never silently ignored, and its photo recovery copy is kept.
    if (rawJournal() !== null) throw Error(CORRUPT_JOURNAL_MESSAGE);
    cleanRecoveryCopy();
    await clearPhotoCopies();
    return false;
  }
  const kept = await restoreVaultSnapshot(journal, latestPhotos);
  await clearJournal();
  const feedback = globalThis.document?.getElementById?.('backup-feedback');
  if (feedback && !kept && journal.entries?.some(entry => entry.kind === 'import')) {
    feedback.textContent = 'Your original records and photos were restored unchanged.';
  }
  return true;
}

const verificationFailed = check => check === false || (check && typeof check === 'object' && ['MISMATCH', 'FAILED'].includes(check.status));

// Stages an import: snapshot first, run the import, verify it, and only then clear the recovery journal.
// If the import or its verification fails or throws, every record and photo is rolled back to the snapshot.
const generations = new WeakMap();
const importTasks = new WeakSet();
export function importing() { return importTasks.has(localStorage); }

export async function stagedImport(latestPhotos, work, verify) {
  const storage = localStorage;
  return locked(IMPORT_JOURNAL_KEY, async () => {
    generations.set(storage, crypto.randomUUID());
    importTasks.add(storage);
    try { return await runImport(latestPhotos, work, verify); }
    finally { importTasks.delete(storage); }
  });
}

async function runImport(latestPhotos, work, verify) {
  await recoverUnderLock(latestPhotos);
  let snapshot;
  try { snapshot = await captureVaultSnapshot(latestPhotos); }
  catch { throw Error('Cannot save a recovery copy before importing. Your collection is unchanged. Free up browser space and try again.'); }
  await refreshEncrypted();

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
  const rollback = async () => {
    await refreshEncrypted();
    const saved = readJournal() ?? snapshot;
    const kept = await restoreVaultSnapshot(saved, latestPhotos);
    await clearJournal();
    return kept || snapshotKeys().some(key => localStorage.getItem(key) !== snapshot.keys[key]);
  };
  const fail = async (message, verification) => {
    let kept;
    try { kept = await rollback(); }
    catch { throw Error('The import failed and the original records could not be restored yet. They are kept in a recovery copy and will be restored the next time the app opens.'); }
    const failure = Error(kept ? 'The import failed. The affected records were put back. Newer changes saved in another tab were kept.' : message + ' Your original records and photos were restored unchanged.');
    failure.rolledBack = true;
    if (verification) failure.verification = verification;
    throw failure;
  };
  let result, check = null;
  try {
    result = await work(snapshot);
    await flushEncrypted();
    if (verify) check = await verify(result, snapshot);
  } catch (error) {
    await fail(error?.message ?? String(error));
  }
  if (verificationFailed(check)) {
    await fail('The imported records did not match the backup.', check);
  }
  // Verification committed the import. A retirement error must leave the
  // recovery copies available and must never start a second rollback.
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
    else if (String(data).startsWith('data:') && String(afterPhotos[id]).startsWith('data:') && afterPhotos[id] !== data) problems.photo_associations.push('photo for ' + id + ' does not match');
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
  snapshot.portfolio = backupPortfolio(snapshot.current.watches, snapshot.read);
  snapshot.photos = await (await latestPhotos()).exportAll();
  return snapshot;
}

export async function buildBundle({ db, latestPhotos, snapshot }) {
  const source = snapshot ?? await captureBundle(db, latestPhotos);
  const { current } = source;
  photoLimit(source.photos);
  const { withPhotos } = await import('../assets/js/vault-photos.js');
  const { withExtras, openExtras } = await import('../assets/js/vault-wear-log.js');
  const records = backupText(current, today());
  const data = JSON.stringify({ ...JSON.parse(records), ...source.portfolio });
  const collection = JSON.parse(withPhotos(withExtras(data, openExtras(source).load()), source.photos));
  const wishlist = source.read(WISHLIST_KEY, []);
  const bundle = {
    format: BUNDLE_FORMAT, version: 1, backup_format_version: FORMAT_VERSION, app_version: APP_VERSION,
    exported_on: new Date().toISOString(),
    collection,
    wishlist: Array.isArray(wishlist) ? wishlist : [],
    prefs: source.read(PREFS, {}),
    recovery_copy: ownerCopy(source.getItem(RECOVERY_KEY)),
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
  const collection = ownerRecords(bundle.collection);
  if (collection !== bundle.collection) {
    // Validate the declared source count against the file before migration.
    const declared = bundle.counts?.held_records;
    if (declared !== undefined && declared !== bundle.collection.held.length) throw Error('Held record totals did not match.');
    bundle = { ...bundle, collection, counts: { ...bundle.counts, held_records: collection.held.length } };
  }
  const mode = vaultIsEmpty(before) ? 'empty' : 'merge';
  let normalized, source;
  const { check } = await stagedImport(latestPhotos, () => importBundle(bundle, {
    db, latestPhotos, reloadWishlist, mode,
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
export async function importBundle(bundle, { db, latestPhotos, reloadWishlist, mode = 'merge', onValidated }) {
  const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
  const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
  const apart = splitPhotos(JSON.stringify(bundle.collection));
  const { main, extras, portfolio } = splitBackup(apart.rest);
  const incoming = { ...ownerRecords(parseBackup(main)), backed_up_on: '' };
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
  const supporting = Object.fromEntries(snapshotKeys().map(key => [key, localStorage.getItem(key)]));
  onValidated?.();
  const storage = journalStorage(readJournal()?.operation);
  const captured = jsonOr(readJournal()?.keys?.[COLLECTION], null);
  if (captured?.watches && !current.error) {
    const seen = new Set(captured.watches.map(row => row.id));
    const live = new Set(current.watches.map(row => row.id));
    incoming.watches = incoming.watches.filter(row => !seen.has(row.id) || live.has(row.id));
  }
  const result = await openCollection(storage).restore(incoming, current.error ? 'replace' : 'merge', current.revision);
  const restored = await reconcileImportDate(openCollection(storage), current, result);
  let changedPhotos = false;
  if (apart.photos) {
    const photoStore = await latestPhotos();
    // Keep every owner photo in the bundle, including photos whose watch record is held or missing.
    for (const [id, full] of bundlePhotos) {
      if (mode === 'merge' && photoStore.has?.(id)) continue;
      if (await importPhoto(photoStore, id, { full, ...await thumbFromBlob(full) }, apart.photos[id])) changedPhotos = true;
    }
  }
  if (extras) { const store = openExtras(storage); store.save(mergeExtras(store.load(), extras)); }
  if (portfolio) restoreCurrentPortfolio(portfolio, db, storage);
  if (Array.isArray(bundle.wishlist) && bundle.wishlist.length) {
    await openWishlist(storage, { journaled: true }).merge(bundle.wishlist);
    reloadWishlist?.();
  }
  if (mode === 'empty' || obj(bundle.prefs) === bundle.prefs) {
    const existingPrefs = readLocal(PREFS, {});
    const { prefs: nextPrefs } = mergePreferences(existingPrefs, bundle.prefs, { mode: current.error ? 'replace' : mode });
    storage.setItem(PREFS, JSON.stringify(nextPrefs));
  }
  if (typeof bundle.recovery_copy === 'string' && localStorage.getItem(RECOVERY_KEY) === null) {
    storage.setItem(RECOVERY_KEY, ownerCopy(bundle.recovery_copy));
  }
  if (typeof bundle.dismissed_ownership === 'string' && localStorage.getItem(DISMISSED_KEY) === null) {
    storage.setItem(DISMISSED_KEY, bundle.dismissed_ownership);
  }
  if (restored.backed_up_on && (changedPhotos || supportingChanged(supporting))) {
    await restoreDate(openCollection(storage), '');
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
  if (!host) return;
  const current = db?.load();
  const dates = readLocal(EXPORT_STATUS, {});
  for (const [kind, label] of Object.entries(partialLabels)) {
    const line = byId('export-status-' + kind);
    if (line) line.textContent = 'Last ' + label + ' export: ' + (dates[kind] || 'not recorded yet') + '.';
  }
  const status = backupStatusText(current?.backed_up_on, current?.watches?.length);
  host.textContent = pendingReceipt() ?
    (current?.backed_up_on ? '' : status + ' ') + 'The backup date could not be confirmed.' : status;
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
    const collection = ownerRecords(bundle.collection);
  if (collection !== bundle.collection) {
    // Validate the declared source count against the file before migration.
    const declared = bundle.counts?.held_records;
    if (declared !== undefined && declared !== bundle.collection.held.length) throw Error('Held record totals did not match.');
    bundle = { ...bundle, collection, counts: { ...bundle.counts, held_records: collection.held.length } };
  }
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
