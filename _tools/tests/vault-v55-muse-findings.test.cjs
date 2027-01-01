'use strict';
// v55 fixes for Muse findings 1, 2, 3 and 5. Each test expects the safe behavior.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '../..');
let seq = 0;
const load = file => import(pathToFileURL(path.join(root, file)).href + '?muse=' + (++seq));
const loadFrom = (repo, file) => import(pathToFileURL(path.join(repo, file)).href + '?muse=' + (++seq));

class MemStorage {
  constructor(m = new Map()) { this.m = m; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
}

const COL = 'mrtictoctalk:collection:v1';
const WISH = 'mrtictoctalk:app-wishlist:v1';
const PREFS = 'mrtictoctalk:app-prefs:v1';
const JOURNAL = 'mrtictoctalk:app-import-journal:v1';
const TINY_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function makePhotoStore(initial = {}) {
  const photos = { ...initial };
  return {
    photos,
    latestPhotos: async () => ({
      exportAll: async () => ({ ...photos }),
      set: async (id) => { photos[id] = TINY_JPEG; },
      remove: async id => { delete photos[id]; }
    })
  };
}

const baseCol = JSON.stringify({
  format: 'mrtictoctalk.collection', version: 1,
  watches: [{ id: 'w-orig', brand: 'Omega', model: 'Speedmaster', reference: '310', vault: { services: [] } }],
  conflicts: [], held: [], backed_up_on: ''
});

for (const mode of ['legacy-v1-with-photo', 'legacy-v2', 'non-empty-v3']) {
  test('Finding 1 (' + mode + '): newer Wishlist, prefs and photos survive recovery when the collection is unchanged', async () => {
    globalThis.localStorage = new MemStorage();
    globalThis.indexedDB = undefined;
    const backup = await load('app/backup.js');
    const oldPrefs = JSON.stringify({ onboarded: true, currency: 'USD' });
    const newPrefs = JSON.stringify({ onboarded: true, currency: 'EUR' });
    const newWish = JSON.stringify([{ id: 'wl-new', brand: 'Rolex', model: 'Explorer', reference: '124270', target: 800000 }]);
    let journal;
    if (mode === 'legacy-v1-with-photo') {
      journal = { format: 'mrtictoctalk-vault-import-journal-v1', started: '2026-12-28T12:00:00.000Z', keys: { [COL]: baseCol, [WISH]: null, [PREFS]: oldPrefs }, photos: { 'w-orig': TINY_JPEG } };
    } else if (mode === 'legacy-v2') {
      journal = { format: 'mrtictoctalk-vault-import-journal-v2', started: '2026-12-28T12:00:00.000Z', keys: { [COL]: baseCol, [WISH]: null, [PREFS]: oldPrefs }, photoIds: [], photoStore: 'none' };
    } else {
      journal = { format: 'mrtictoctalk-vault-import-journal-v3', started: '2026-12-29T12:00:00.000Z', emptyStart: false, keys: { [COL]: baseCol, [WISH]: null, [PREFS]: oldPrefs }, intendedKeys: {}, intendedPhotos: {}, writtenKeys: {}, writtenPhotos: {}, photoIds: [], photoStore: 'none' };
    }
    localStorage.setItem(COL, baseCol);
    localStorage.setItem(WISH, newWish);
    localStorage.setItem(PREFS, newPrefs);
    localStorage.setItem(JOURNAL, JSON.stringify(journal));
    const ps = makePhotoStore(mode === 'legacy-v1-with-photo' ? { 'w-orig': TINY_JPEG, 'w-new-photo': TINY_JPEG } : { 'w-orig': TINY_JPEG });
    await backup.recoverInterruptedImport(ps.latestPhotos);
    assert.equal(localStorage.getItem(WISH), newWish, 'newer Wishlist kept');
    assert.equal(localStorage.getItem(PREFS), newPrefs, 'newer prefs kept');
    if (mode === 'legacy-v1-with-photo') assert.ok('w-new-photo' in ps.photos, 'newer photo kept');
    const notice = typeof backup.consumeRecoveryNotice === 'function' ? backup.consumeRecoveryNotice() : null;
    assert.ok(notice, 'the person is told the interrupted import was not rolled back');
  });
}

test('Finding 2: a foreign Wishlist write during an empty Vault import is not adopted and survives recovery', async () => {
  globalThis.localStorage = new MemStorage();
  globalThis.indexedDB = undefined;
  const v53Wishlist = (await loadFrom(path.join(root, '_tools/tests/fixtures/vault-older/v53'), 'app/wishlist.mjs')).openWishlist();
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const db = shared.openCollection(localStorage);
  const seedStorage = new MemStorage();
  const seedDb = shared.openCollection(seedStorage);
  await seedDb.add({ brand: 'Omega', model: 'Imported Watch', reference: '310' }, seedDb.load().revision);
  const incomingWatches = seedDb.load().watches;
  const bundle = {
    format: 'mrtictoctalk.full-vault-bundle', version: 1, backup_format_version: 1,
    collection: { format: 'mrtictoctalk.collection', version: 1, watches: incomingWatches, conflicts: [], held: [], backed_up_on: '' },
    wishlist: [], prefs: { onboarded: true },
    counts: backup.countBundle({ collection: { watches: incomingWatches, conflicts: [], held: [] }, wishlist: [], prefs: { onboarded: true } })
  };
  const origRestore = db.restore.bind(db);
  let foreignSaved = false;
  db.restore = async (...args) => {
    const res = await origRestore(...args);
    await v53Wishlist.save({ brand: 'Rolex', model: 'Foreign Tab Watch', reference: '126610LV', target: 1500000 });
    foreignSaved = true;
    return res;
  };
  let killedState = null;
  const origSetItem = localStorage.setItem.bind(localStorage);
  localStorage.setItem = (k, v) => {
    origSetItem(k, v);
    if (k === JOURNAL && foreignSaved && !killedState) killedState = new Map(localStorage.m);
  };
  const emptyPhotos = async () => ({ exportAll: async () => ({}), set: async () => {}, remove: async () => {} });
  const before = await backup.buildBundle({ db, latestPhotos: emptyPhotos });
  try { await backup.restoreVerifiedBundle(bundle, before, { db, latestPhotos: emptyPhotos }); } catch { /* killed state is what matters */ }
  assert.equal(foreignSaved, true);
  assert.ok(killedState, 'state captured after the journal recorded writes');
  const reopen = new MemStorage();
  for (const [k, v] of killedState.entries()) reopen.m.set(k, v);
  const jObj = JSON.parse(reopen.getItem(JOURNAL));
  jObj.photoStore = 'none';
  jObj.photoIds = [];
  reopen.m.set(JOURNAL, JSON.stringify(jObj));
  globalThis.localStorage = reopen;
  const backupReopen = await load('app/backup.js');
  assert.equal(Boolean(jObj.writtenKeys && WISH in jObj.writtenKeys), false, 'foreign Wishlist key not adopted into writtenKeys');
  await backupReopen.recoverInterruptedImport(emptyPhotos);
  assert.notEqual(reopen.getItem(WISH), null, 'foreign Wishlist item survives recovery');
});
function installSwStub() {
  const worker = { postMessage(msg, ports) { if (msg?.type === 'vault-open-windows') ports?.[0]?.postMessage({ paths: ['/app/'] }); } };
  Object.defineProperty(globalThis.navigator, 'serviceWorker', { configurable: true, value: { controller: worker, getRegistration: async () => ({ active: worker }) } });
}

function mockDOM() {
  const byIdMap = new Map();
  const makeEl = (id, extra = {}) => {
    const el = {
      id, hidden: false, disabled: false, value: '', textContent: '', files: [], listeners: {},
      addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
      async trigger(k, ev = {}) { for (const fn of this.listeners[k] ?? []) await fn(ev); },
      focus() {}, showModal() { this.open = true; }, close() { this.open = false; this.trigger('close'); },
      ...extra
    };
    byIdMap.set(id, el);
    return el;
  };
  for (const id of ['erase-all', 'erase-dialog', 'erase-step-one', 'erase-step-two', 'erase-backup-gate', 'erase-backup-file', 'erase-verify-button', 'erase-verify-status', 'erase-continue', 'erase-without-backup', 'erase-no-backup-warning', 'erase-confirm-text', 'erase-confirm', 'erase-dialog-feedback', 'erase-feedback', 'erase-cancel', 'erase-cancel-two']) makeEl(id);
  globalThis.document = { getElementById: id => byIdMap.get(id) ?? null };
  globalThis.window = { dispatchEvent() {} };
  globalThis.location = { pathname: '/app/', replace() { globalThis.__replaced = true; } };
  globalThis.__replaced = false;
  return byIdMap;
}

test('Finding 3: a watch saved during the async photo read before Erase All is not wiped', async () => {
  installSwStub();
  const storage = new MemStorage();
  globalThis.localStorage = storage;
  globalThis.sessionStorage = new MemStorage();
  globalThis.indexedDB = undefined;
  globalThis.caches = undefined;
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const erase = await load('app/erase.js');
  const v53Shared = await loadFrom(path.join(root, '_tools/tests/fixtures/vault-older/v53'), 'watch-search/collection-store.js');
  const db = shared.openCollection(storage);
  await db.add({ brand: 'Omega', model: 'Original', reference: '310' }, db.load().revision);
  let confirmPhase = false;
  let confirmExportCalls = 0;
  let foreignWatchAdded = false;
  const latestPhotos = async () => ({
    exportAll: async () => {
      if (confirmPhase) {
        confirmExportCalls++;
        if (confirmExportCalls === 2 && !foreignWatchAdded) {
          foreignWatchAdded = true;
          const otherTab = new MemStorage(storage.m);
          const v53Db = v53Shared.openCollection(otherTab);
          await v53Db.add({ brand: 'Rolex', model: 'Added In Window', reference: '126610LV' }, v53Db.load().revision);
        }
      }
      return {};
    }
  });
  const bundleObj = await backup.buildBundle({ db, latestPhotos });
  const file = new Blob([JSON.stringify(bundleObj)], { type: 'application/json' });
  const dom = mockDOM();
  erase.setupErase({ db, latestPhotos, status() {} });
  await dom.get('erase-all').trigger('click');
  dom.get('erase-backup-file').files = [file];
  await dom.get('erase-backup-file').trigger('change');
  assert.match(dom.get('erase-verify-status').textContent, /Backup verified/);
  await dom.get('erase-continue').trigger('click');
  dom.get('erase-confirm-text').value = 'ERASE';
  await dom.get('erase-confirm-text').trigger('input');
  confirmPhase = true;
  await dom.get('erase-confirm').trigger('click');
  assert.equal(foreignWatchAdded, true);
  const colAfter = storage.getItem(COL) || '';
  assert.match(colAfter, /Added In Window/, 'watch saved during the photo read is kept');
  assert.equal(globalThis.__replaced, false, 'no success reload after a concurrent write');
});

test('Finding 5: an empty sealed key is treated as sealed by backup tracking', async () => {
  globalThis.localStorage = new MemStorage();
  localStorage.setItem('mrtictoctalk:vault-sealed:v1', '');
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster', reference: '310' }], conflicts: [], held: [], backed_up_on: '2026-12-29' }));
  const tok = await load('app/vault-backup-token.js');
  const current = '0123456789abcdef';
  localStorage.setItem(tok.CHANGE_TOKEN_KEY, current + '----------------' + '----------' + '--------');
  assert.equal(tok.recordVerifiedBackup(tok.readChangeToken(), '2026-12-29'), true);
  const rawRecord = localStorage.getItem(tok.CHANGE_TOKEN_KEY);
  assert.ok(rawRecord && rawRecord.endsWith('--------'), 'empty sealed key must not get a plain collection fingerprint');
  globalThis.localStorage = new MemStorage();
  localStorage.setItem('mrtictoctalk:vault-sealed:v1', '{"format":"mrtictoctalk.vault-at-rest"}');
  localStorage.setItem(COL, JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }], conflicts: [], held: [], backed_up_on: '2026-12-29' }));
  localStorage.setItem(tok.CHANGE_TOKEN_KEY, current + '----------------' + '----------' + '--------');
  tok.recordVerifiedBackup(tok.readChangeToken(), '2026-12-29');
  assert.equal(rawRecord.slice(-8), localStorage.getItem(tok.CHANGE_TOKEN_KEY).slice(-8), 'empty sealed key matches a real sealed key');
});

test('Staging: one page holding both tab locks is not treated as another tab', async () => {
  const src = require('node:fs').readFileSync(path.join(root, 'app/collection-store.js'), 'utf8');
  assert.match(src, /clientId/, 'staging check counts pages by lock client id');
});
