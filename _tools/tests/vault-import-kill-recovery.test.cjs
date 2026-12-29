const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.resolve(__dirname, '..', '..');
const load = rel => import(pathToFileURL(path.join(ROOT, rel)).href);

const COL = 'mrtictoctalk:collection:v1';
const WISH = 'mrtictoctalk:app-wishlist:v1';
const JOURNAL = 'mrtictoctalk:app-import-journal:v1';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

const digestMark = value => `${value.length}:${crypto.createHash('sha256').update(value, 'utf8').digest('hex')}`;

function memStorage({ maxBytes = Infinity, failOnSet = null } = {}) {
  const m = new Map();
  const totalBytes = () => {
    let n = 0;
    for (const [k, v] of m.entries()) n += k.length + v.length;
    return n;
  };
  return {
    get length() { return m.size; },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => {
      const ks = String(k), vs = String(v);
      if (failOnSet && failOnSet(ks, vs, m)) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      const prev = m.has(ks) ? ks.length + m.get(ks).length : 0;
      if (totalBytes() - prev + ks.length + vs.length > maxBytes) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      m.set(ks, vs);
    },
    removeItem: k => { m.delete(String(k)); },
    clear: () => m.clear(),
    _bytes: totalBytes,
  };
}

async function setup(storageOpts = {}) {
  const ls = memStorage(storageOpts);
  globalThis.localStorage = ls;
  globalThis.window = { addEventListener() {}, removeEventListener() {}, confirm: () => true, localStorage: ls };
  const backup = await load('app/backup.js');
  const photos = {};
  const latestPhotos = async () => ({
    exportAll: async () => ({ ...photos }),
    set: async (id, data) => { photos[id] = data; },
    remove: async id => { delete photos[id]; },
  });
  return { backup, photos, latestPhotos };
}

const watch = (id, notes = '') => ({
  id, catalogue_id: null, brand: 'Rolex', model: 'Submariner', reference: '126610LN',
  era: 'unknown', source: 'manual', added_on: '2026-12-29', purchase_date: '',
  last_service: '', next_service: '', purchase: 100000, estimate: null,
  condition: '', box_papers: '', notes,
});

// Snapshot of an empty Vault whose keys exist but hold empty containers (not null).
function emptyListSnapshot(backup, extra = {}) {
  return {
    format: 'mrtictoctalk-vault-import-journal-v3',
    emptyStart: true,
    started: '2026-12-29T00:00:00.000Z',
    keys: {
      [COL]: JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [], conflicts: [], held: [], backed_up_on: '' }),
      [WISH]: '[]',
    },
    photoIds: [],
    photoStore: 'none',
    ...extra,
  };
}

test('kill after collection records were written: recovery puts back the empty list snapshot', async () => {
  const { backup, latestPhotos } = await setup();
  const journal = emptyListSnapshot(backup, { incomingWatchIds: ['w1'], incomingPhotoIds: [], incomingKeys: [COL, WISH], incomingWatches: [watch('w1')] });
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('w1')], conflicts: [], held: [], backed_up_on: '' }));
  const recovered = await backup.recoverInterruptedImport(latestPhotos);
  assert.equal(recovered, true);
  assert.deepEqual(JSON.parse(localStorage.getItem(COL)).watches, [], 'imported watch must be removed');
  assert.equal(localStorage.getItem(JOURNAL), null);
});

test('kill after Wishlist was written: recovery puts back the empty Wishlist list', async () => {
  const { backup, latestPhotos } = await setup();
  const importedWish = JSON.stringify([{ id: 'q1', brand: 'Omega', model: 'Speedmaster' }]);
  const journal = emptyListSnapshot(backup, {
    incomingWatchIds: [],
    incomingPhotoIds: [],
    incomingKeys: [WISH],
    intendedKeys: { [WISH]: [digestMark(importedWish)] },
  });
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(WISH, importedWish);
  const recovered = await backup.recoverInterruptedImport(latestPhotos);
  assert.equal(recovered, true);
  assert.deepEqual(JSON.parse(localStorage.getItem(WISH)), [], 'imported Wishlist must be removed');
});

test('kill after photos were written: recovery removes imported photos and imported records together', async () => {
  const { backup, photos, latestPhotos } = await setup();
  const journal = emptyListSnapshot(backup, { incomingWatchIds: ['w1'], incomingPhotoIds: ['w1'], incomingKeys: [COL, WISH], incomingWatches: [watch('w1')] });
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('w1')], conflicts: [], held: [], backed_up_on: '' }));
  photos.w1 = JPEG;
  const recovered = await backup.recoverInterruptedImport(latestPhotos);
  assert.equal(recovered, true);
  assert.deepEqual(JSON.parse(localStorage.getItem(COL)).watches, [], 'imported watch must be removed');
  assert.deepEqual(photos, {}, 'imported photo must be removed');
});

test('kill before the journal recorded incoming ids or intent: live watch is kept as later data and user is told', async () => {
  // Once intent is saved before every write, a journal with no recorded incoming ids or intended
  // writes means the interrupted import never wrote anything. A watch present in live storage
  // therefore must be later data added by the person, so recovery keeps it instead of deleting it
  // and surfaces a plain notice with no dash punctuation.
  const { backup, latestPhotos } = await setup();
  const journal = emptyListSnapshot(backup);
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('w1')], conflicts: [], held: [], backed_up_on: '' }));
  const recovered = await backup.recoverInterruptedImport(latestPhotos);
  assert.equal(recovered, false, 'recovery must not delete live watch when journal recorded no writes');
  assert.deepEqual(JSON.parse(localStorage.getItem(COL)).watches.map(w => w.id), ['w1'], 'live watch must be kept');
  assert.equal(localStorage.getItem(JOURNAL), null, 'journal must be cleared');
  const notice = backup.consumeRecoveryNotice();
  assert.equal(notice, backup.PARTIAL_IMPORT_KEPT_MESSAGE, 'person must be told plainly that newer data was kept');
  assert.doesNotMatch(notice, /[-\u2013\u2014]/, 'notice must contain no dash punctuation');
});

test('a newer edit made after the interrupted import is kept and reported plainly', async () => {
  const { backup, latestPhotos } = await setup();
  const journal = emptyListSnapshot(backup, { incomingWatchIds: ['w1'], incomingPhotoIds: [], incomingKeys: [COL], incomingWatches: [watch('w1')] });
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('w1', 'edited later'), watch('w2')], conflicts: [], held: [], backed_up_on: '' }));
  const recovered = await backup.recoverInterruptedImport(latestPhotos);
  assert.equal(recovered, false);
  assert.equal(JSON.parse(localStorage.getItem(COL)).watches.length, 2, 'newer data must be kept');
  const notice = backup.consumeRecoveryNotice();
  assert.equal(notice, backup.PARTIAL_IMPORT_KEPT_MESSAGE);
  assert.doesNotMatch(notice, /[-\u2013\u2014]/);
});

test('real kill between collection write and writtenKeys mark: unchanged partial import is undone via pre-write intent', async () => {
  const { backup, latestPhotos } = await setup();
  const { openCollection } = await load('watch-search/collection-store.js');
  const db = openCollection(localStorage);
  const w1 = watch('real-kill-1');
  const bundle = {
    format: 'mrtictoctalk-vault-bundle-v1',
    version: 1,
    backup_format_version: 2,
    collection: { format: 'mrtictoctalk.collection', version: 1, watches: [w1], conflicts: [], held: [], backed_up_on: '' },
    wishlist: [],
    prefs: { onboarded: true },
  };
  // Wrap db.restore so it writes collection:v1 and then simulates a hard kill before recordJournalWrites runs.
  const origRestore = db.restore.bind(db);
  const wrappedDb = {
    ...db,
    restore: async (...args) => {
      await origRestore(...args);
      throw new Error('SIMULATED_HARD_KILL');
    },
  };
  // Snapshot journal directly without stagedImport's catch rollback (a hard kill never runs catch blocks).
  await assert.rejects(async () => {
    const snap = {
      format: 'mrtictoctalk-vault-import-journal-v3',
      emptyStart: true,
      started: new Date().toISOString(),
      keys: { [COL]: null },
      intendedKeys: {},
      intendedPhotos: {},
      writtenKeys: {},
      writtenPhotos: {},
      photoIds: [],
      photoStore: 'none',
    };
    localStorage.setItem(JOURNAL, JSON.stringify(snap));
    await backup.importBundle(bundle, { db: wrappedDb, latestPhotos, mode: 'empty' });
  }, /SIMULATED_HARD_KILL/);

  // Prove the collection was written while writtenKeys is still empty, and intendedKeys holds the digest.
  assert.equal(JSON.parse(localStorage.getItem(COL)).watches.length, 1);
  const j = JSON.parse(localStorage.getItem(JOURNAL));
  assert.deepEqual(j.writtenKeys, {});
  assert.ok(Array.isArray(j.intendedKeys[COL]) && j.intendedKeys[COL].length >= 1);

  // Recovery must recognize the pre-write intent digest and undo the unchanged partial import.
  const recovered = await backup.recoverInterruptedImport(latestPhotos);
  assert.equal(recovered, true);
  assert.equal(localStorage.getItem(COL), null, 'unchanged partial import must be undone');
  assert.equal(localStorage.getItem(JOURNAL), null);
});

test('failed journal save before write stops the import safely with nothing changed', async () => {
  let journalSaves = 0;
  const { backup, latestPhotos } = await setup({
    failOnSet: key => {
      if (key === JOURNAL) {
        journalSaves += 1;
        // Let the initial snapshot succeed, then fail when recordJournalIntent tries to save pre-write intent.
        return journalSaves >= 2;
      }
      return false;
    },
  });
  const { openCollection } = await load('watch-search/collection-store.js');
  const db = openCollection(localStorage);
  const bundle = {
    format: 'mrtictoctalk-vault-bundle-v1',
    version: 1,
    backup_format_version: 2,
    collection: { format: 'mrtictoctalk.collection', version: 1, watches: [watch('no-write-1')], conflicts: [], held: [], backed_up_on: '' },
    wishlist: [],
    prefs: { onboarded: true },
  };
  await assert.rejects(
    () => backup.stagedImport(latestPhotos, staged => backup.importBundle(bundle, { db, latestPhotos, mode: 'empty', staged }), () => true),
    /Cannot update the recovery copy before importing\. Your collection is unchanged\./
  );
  assert.equal(localStorage.getItem(COL), null, 'collection must remain untouched when journal save fails');
  assert.equal(localStorage.getItem(JOURNAL), null, 'journal must be cleaned up after aborted import');
});

test('large import close to 5 MB localStorage limit succeeds because journal stores digests instead of full copies', async () => {
  // 5 MB quota; a ~3.2 MB collection would exceed 5 MB (~6.4 MB) if writtenKeys kept a second full copy,
  // but succeeds easily when intendedKeys and writtenKeys store only length + SHA-256 digests (~70 bytes).
  const { backup, latestPhotos } = await setup({ maxBytes: 5 * 1024 * 1024 });
  const { openCollection } = await load('watch-search/collection-store.js');
  const db = openCollection(localStorage);
  const bigNote = 'A'.repeat(3200);
  const watches = Array.from({ length: 900 }, (_, i) => watch(`big-${i}`, bigNote));
  const bundle = {
    format: 'mrtictoctalk-vault-bundle-v1',
    version: 1,
    backup_format_version: 2,
    collection: { format: 'mrtictoctalk.collection', version: 1, watches, conflicts: [], held: [], backed_up_on: '' },
    wishlist: [],
    prefs: { onboarded: true },
  };
  let maxJournalBytes = 0;
  const origSet = localStorage.setItem;
  localStorage.setItem = (k, v) => {
    if (k === JOURNAL) maxJournalBytes = Math.max(maxJournalBytes, String(v).length);
    return origSet(k, v);
  };
  await backup.stagedImport(
    latestPhotos,
    staged => backup.importBundle(bundle, { db, latestPhotos, mode: 'empty', staged }),
    () => true
  );
  const storedBytes = localStorage.getItem(COL).length;
  assert.ok(storedBytes > 3_000_000, `expected >3 MB collection, got ${storedBytes}`);
  assert.ok(maxJournalBytes < storedBytes * 0.25, `journal (${maxJournalBytes} B) must not hold a second full copy of collection (${storedBytes} B)`);
  assert.equal(JSON.parse(localStorage.getItem(COL)).watches.length, 900);
  assert.equal(localStorage.getItem(JOURNAL), null);
});

test('real v2 journal with changed collection keeps newer data and sets plain non-dash notice', async () => {
  const { backup, latestPhotos } = await setup();
  const snapCol = JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('v52-orig')], conflicts: [], held: [], backed_up_on: '' });
  const liveCol = JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('v52-orig'), watch('v54-later')], conflicts: [], held: [], backed_up_on: '' });
  localStorage.setItem(JOURNAL, JSON.stringify({
    format: 'mrtictoctalk-vault-import-journal-v2',
    started: '2026-12-29T00:00:00.000Z',
    keys: { [COL]: snapCol },
    photoIds: [],
    photoStore: 'none',
  }));
  localStorage.setItem(COL, liveCol);
  const recovered = await backup.recoverInterruptedImport(latestPhotos);
  assert.equal(recovered, false);
  assert.deepEqual(JSON.parse(localStorage.getItem(COL)).watches.map(w => w.id), ['v52-orig', 'v54-later']);
  assert.equal(localStorage.getItem(JOURNAL), null);
  const notice = backup.consumeRecoveryNotice();
  assert.equal(notice, backup.PARTIAL_IMPORT_KEPT_MESSAGE);
  assert.doesNotMatch(notice, /[-\u2013\u2014]/);
});
