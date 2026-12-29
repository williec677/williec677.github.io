const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.resolve(__dirname, '..', '..');
const load = rel => import(pathToFileURL(path.join(ROOT, rel)).href);

const COL = 'mrtictoctalk:collection:v1';
const WISH = 'mrtictoctalk:app-wishlist:v1';
const JOURNAL = 'mrtictoctalk:app-import-journal:v1';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function memStorage() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => { m.set(String(k), String(v)); },
    removeItem: k => { m.delete(String(k)); },
    clear: () => m.clear(),
  };
}

async function setup() {
  globalThis.localStorage = memStorage();
  globalThis.window = globalThis.window ?? { addEventListener() {}, removeEventListener() {}, confirm: () => true };
  const backup = await load('app/backup.js');
  const photos = {};
  const latestPhotos = async () => ({
    exportAll: async () => ({ ...photos }),
    set: async () => {},
    remove: async id => { delete photos[id]; },
  });
  return { backup, photos, latestPhotos };
}

const watch = (id, notes = '') => ({ id, brand: 'Rolex', model: 'Submariner', reference: '126610LN', notes });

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
  await backup.recoverInterruptedImport(latestPhotos);
  assert.deepEqual(JSON.parse(localStorage.getItem(COL)).watches, [], 'imported watch must be removed');
  assert.equal(localStorage.getItem(JOURNAL), null);
});

test('kill after Wishlist was written: recovery puts back the empty Wishlist list', async () => {
  const { backup, latestPhotos } = await setup();
  const journal = emptyListSnapshot(backup, { incomingWatchIds: [], incomingPhotoIds: [], incomingKeys: [WISH] });
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(WISH, JSON.stringify([{ id: 'q1', brand: 'Omega', model: 'Speedmaster' }]));
  await backup.recoverInterruptedImport(latestPhotos);
  assert.deepEqual(JSON.parse(localStorage.getItem(WISH)), [], 'imported Wishlist must be removed');
});

test('kill after photos were written: recovery removes imported photos and imported records together', async () => {
  const { backup, photos, latestPhotos } = await setup();
  const journal = emptyListSnapshot(backup, { incomingWatchIds: ['w1'], incomingPhotoIds: ['w1'], incomingKeys: [COL, WISH], incomingWatches: [watch('w1')] });
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('w1')], conflicts: [], held: [], backed_up_on: '' }));
  photos.w1 = JPEG;
  await backup.recoverInterruptedImport(latestPhotos);
  assert.deepEqual(JSON.parse(localStorage.getItem(COL)).watches, [], 'imported watch must be removed');
  assert.deepEqual(photos, {}, 'imported photo must be removed');
});

test('kill before the journal recorded incoming ids: partial import is still undone', async () => {
  const { backup, latestPhotos } = await setup();
  const journal = emptyListSnapshot(backup);
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('w1')], conflicts: [], held: [], backed_up_on: '' }));
  await backup.recoverInterruptedImport(latestPhotos);
  assert.deepEqual(JSON.parse(localStorage.getItem(COL)).watches, [], 'imported watch must be removed');
});

test('a newer edit made after the interrupted import is kept', async () => {
  const { backup, latestPhotos } = await setup();
  const journal = emptyListSnapshot(backup, { incomingWatchIds: ['w1'], incomingPhotoIds: [], incomingKeys: [COL], incomingWatches: [watch('w1')] });
  localStorage.setItem(JOURNAL, JSON.stringify(journal));
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [watch('w1', 'edited later'), watch('w2')], conflicts: [], held: [], backed_up_on: '' }));
  await backup.recoverInterruptedImport(latestPhotos);
  assert.equal(JSON.parse(localStorage.getItem(COL)).watches.length, 2, 'newer data must be kept');
});
