'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');
let seq = 0;
const loadFresh = rel => import(pathToFileURL(path.join(ROOT, rel)).href + '?v55r=' + (++seq));

function createStorage(initial = {}, { maxBytes = Infinity } = {}) {
  const map = new Map(Object.entries(initial));
  const totalBytes = () => {
    let n = 0;
    for (const [k, v] of map) n += k.length + v.length;
    return n;
  };
  const proto = {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) {
      const ks = String(k), vs = String(v);
      const prev = map.has(ks) ? ks.length + map.get(ks).length : 0;
      if (totalBytes() - prev + ks.length + vs.length > maxBytes) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(ks, vs);
    },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); }
  };
  return Object.create(proto);
}

test('Item 3: interrupted import kept due to newer changes reports incomplete-import notice, and Discard confirm says pre-import records will not come back', async () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'app/app.js'), 'utf8');
  // Discard confirm must explicitly say records from before the import will not come back.
  const discardIdx = appSrc.indexOf("button('Discard broken recovery record'");
  assert.ok(discardIdx >= 0, 'Discard button must exist');
  const discardBlock = appSrc.slice(discardIdx, discardIdx + 700);
  assert.match(discardBlock, /before the .*import will not come back|from before.*will not come back/i,
    'Discard confirm must plainly state that records from before the import will not come back');

  // When recovery keeps imported watches because something was added meanwhile:
  const importedWatch = { id: 'imp-1', brand: 'Omega', model: 'Seamaster', updated_at: '2026-12-20T00:00:00Z' };
  const addedWatch = { id: 'new-1', brand: 'Seiko', model: 'SKX007', updated_at: '2026-12-29T00:00:00Z' };
  const storage = createStorage({
    'mrtictoctalk:collection:v1': JSON.stringify({
      format: 'mrtictoctalk.collection', version: 1, revision: 'r2',
      watches: [importedWatch, addedWatch], conflicts: [], held: [], backed_up_on: ''
    }),
    'mrtictoctalk:app-import-journal:v1': JSON.stringify({
      format: 'mrtictoctalk-vault-import-journal-v3',
      emptyStart: true,
      written: true,
      incomingWatchIds: ['imp-1'],
      incomingWatches: [importedWatch],
      keys: { 'mrtictoctalk:collection:v1': null },
      photoIds: [],
      photoStore: 'none'
    })
  });
  const origLS = globalThis.localStorage;
  globalThis.localStorage = storage;
  try {
    const backup = await loadFresh('app/backup.js');
    const restored = await backup.recoverInterruptedImport();
    assert.equal(restored, false);
    assert.equal(typeof backup.lastRecoveryOutcome, 'function', 'backup.js must export lastRecoveryOutcome()');
    assert.equal(backup.lastRecoveryOutcome(), 'kept-newer');
    // And app.js must surface a plain-language incomplete-import & restore-from-backup notice when outcome is kept-newer.
    const recIdx = appSrc.indexOf('async function recoverInterruptedImportIfNeeded()');
    const recBlock = appSrc.slice(recIdx, recIdx + 1600);
    assert.match(recBlock, /lastRecoveryOutcome/, 'recoverInterruptedImportIfNeeded must check lastRecoveryOutcome');
    assert.match(recBlock, /may be incomplete/i, 'notice must say the import may be incomplete');
    assert.match(recBlock, /backup file/i, 'notice must explain how to restore from the backup file');
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('Item 4: leftover unreferenced photo does not fool vaultIsEmpty, is not counted in countBundle, and is not exported in buildBundle', async () => {
  const backup = await loadFresh('app/backup.js');
  const orphanBundle = {
    format: 'mrtictoctalk.full_vault_bundle',
    version: 1,
    collection: {
      watches: [],
      conflicts: [],
      held: [],
      vault_photos: { photos: { 'orphan-watch-id': 'data:image/jpeg;base64,/9j/4AAQ' } }
    },
    wishlist: [],
    prefs: {}
  };
  assert.equal(backup.vaultIsEmpty(orphanBundle), true,
    'an orphan photo belonging to no watch must not make vaultIsEmpty return false');
  assert.equal(backup.countBundle(orphanBundle).owner_photos, 0,
    'countBundle must not count photos that belong to no watch');

  // A photo that DOES belong to a watch IS counted and makes vaultIsEmpty false.
  const ownedBundle = {
    ...orphanBundle,
    collection: {
      watches: [{ id: 'w-1', brand: 'Rolex', model: 'Submariner' }],
      conflicts: [],
      held: [],
      vault_photos: { photos: { 'w-1': 'data:image/jpeg;base64,/9j/4AAQ', 'orphan-watch-id': 'data:image/jpeg;base64,/9j/4AAQ' } }
    }
  };
  assert.equal(backup.vaultIsEmpty(ownedBundle), false);
  assert.equal(backup.countBundle(ownedBundle).owner_photos, 1,
    'countBundle must count only photos attached to a watch/archive/conflict/held item');

  // buildBundle must omit orphan photos from export without deleting them from photo store.
  const storage = createStorage({
    'mrtictoctalk:collection:v1': JSON.stringify({
      format: 'mrtictoctalk.collection', version: 1, revision: 'r1',
      watches: [], conflicts: [], held: [], backed_up_on: ''
    })
  });
  const origLS = globalThis.localStorage;
  globalThis.localStorage = storage;
  let removed = [];
  try {
    const { openCollection } = await loadFresh('watch-search/collection-store.js');
    const db = openCollection(storage);
    const fakePhotos = {
      async exportAll() { return { 'orphan-watch-id': 'data:image/jpeg;base64,/9j/4AAQ' }; },
      async remove(id) { removed.push(id); }
    };
    const built = await backup.buildBundle({ db, latestPhotos: async () => fakePhotos });
    assert.equal(built.counts.owner_photos, 0);
    assert.deepEqual(Object.keys(built.collection.vault_photos?.photos ?? {}), []);
    assert.deepEqual(removed, [], 'buildBundle must never delete an uncertain orphan photo');
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('Item 5: low storage check before Full Vault import into an empty Vault refuses cleanly without changing storage', async () => {
  const storage = createStorage({}, { maxBytes: 4000 });
  const origLS = globalThis.localStorage;
  globalThis.localStorage = storage;
  try {
    const backup = await loadFresh('app/backup.js');
    const { openCollection } = await loadFresh('watch-search/collection-store.js');
    const db = openCollection(storage);
    // Construct a bundle whose localStorage payload exceeds 4000 bytes.
    const bigWatches = Array.from({ length: 30 }, (_, i) => ({
      id: 'w-' + i,
      brand: 'Omega',
      model: 'Speedmaster Professional Moonwatch ' + i,
      notes: 'Detailed collector note padding '.repeat(5)
    }));
    const bundle = {
      format: 'mrtictoctalk.full_vault_bundle',
      version: 1,
      collection: {
        format: 'mrtictoctalk.collection',
        version: 1,
        watches: bigWatches,
        conflicts: [],
        held: []
      },
      wishlist: [],
      prefs: {}
    };
    let wroteAnything = false;
    await assert.rejects(
      () => backup.importBundle(bundle, {
        db,
        latestPhotos: async () => ({ async set() { wroteAnything = true; } }),
        mode: 'empty',
        onValidated: () => { wroteAnything = true; }
      }),
      /not enough browser storage space/i
    );
    assert.equal(wroteAnything, false, 'must fail before writing anything to the Vault');
    assert.equal(storage.getItem('mrtictoctalk:collection:v1'), null, 'empty Vault must remain untouched');
    assert.equal(storage.getItem('mrtictoctalk:vault-space-check:v1'), null, 'space check probe key must be cleaned up');
  } finally {
    globalThis.localStorage = origLS;
  }
});
