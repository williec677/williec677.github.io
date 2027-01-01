'use strict';
// Staging copy safety: startup must not delete a valid staging envelope that may be the only way to read photos or the Vault.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '../..');
let seq = 0;
const load = file => import(pathToFileURL(path.join(root, file)).href + '?staging=' + (++seq));

class MemoryStorage {
  constructor() { this.m = new Map(); this.hooks = {}; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) {
    if (this.hooks.onSet) this.hooks.onSet(String(k), String(v));
    this.m.set(String(k), String(v));
  }
  removeItem(k) {
    if (this.hooks.onRemove) this.hooks.onRemove(String(k));
    this.m.delete(String(k));
  }
  clear() { this.m.clear(); }
}

class FakePhotoStore {
  constructor(db, tx) { this.name = 'photos'; this.transaction = tx; this.db = db; }
  getAll() { const request = {}; this.transaction.ops.push(() => { request.result = [...this.db.records.values()]; }); this.transaction.schedule(); return request; }
  put(record) { const db = this.db; this.transaction.ops.push(() => { db.records.set(record.id, record); }); this.transaction.schedule(); return {}; }
  delete(id) { const db = this.db; this.transaction.ops.push(() => { db.records.delete(id); }); this.transaction.schedule(); return {}; }
  clear() { const db = this.db; this.transaction.ops.push(() => { db.records.clear(); }); this.transaction.schedule(); return {}; }
}
class FakePhotoTx {
  constructor(db, mode) { this.db = db; this.mode = mode; this.ops = []; this.scheduled = false; }
  objectStore() { return new FakePhotoStore(this.db, this); }
  schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      const records = this.db.records;
      const snapshot = new Map(records);
      try {
        for (const op of this.ops) op();
        if (this.mode === 'readwrite' && this.db.onWrite) this.db.onWrite(records);
        this.oncomplete?.();
      } catch (error) {
        records.clear(); for (const [k, v] of snapshot) records.set(k, v);
        this.error = error;
        this.onerror?.();
        this.onabort?.();
      }
    }, 0);
  }
}
function installFakeIndexedDB(records = new Map()) {
  const db = { name: 'mrtictoctalk-vault-photos', records, onWrite: null,
    transaction: (store, mode) => new FakePhotoTx(db, mode), close() {},
    createObjectStore() { return new FakePhotoStore(db, new FakePhotoTx(db, 'readwrite')); } };
  globalThis.IDBObjectStore = FakePhotoStore;
  globalThis.indexedDB = { open() { const request = { result: db }; setTimeout(() => { request.onupgradeneeded?.(); request.onsuccess?.(); }, 0); return request; } };
  return db;
}

const PASS = 'correct horse battery';
const COL = 'mrtictoctalk:collection:v1';
const SEALED = 'mrtictoctalk:vault-sealed:v1';
const STAGING = 'mrtictoctalk:vault-sealed-staging:v1';
const DAMAGED = 'mrtictoctalk:vault-sealed-damaged:v1';
const photo = id => ({ id, full: new Blob(['full-' + id]), thumb: new Blob(['thumb-' + id]), width: 4, height: 3, added: '2026-12-01' });
const collection = model => JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, revision: 'r1', watches: [{ id: 'w1', brand: 'Omega', model }], conflicts: [], held: [], backed_up_on: '' });

function snap(storage, db) {
  return { ls: new Map(storage.m), photos: new Map([...db.records].map(([k, v]) => [k, v])) };
}
function restore(storage, db, s) {
  storage.m.clear(); for (const [k, v] of s.ls) storage.m.set(k, v);
  db.records.clear(); for (const [k, v] of s.photos) db.records.set(k, v);
  storage.hooks = {};
  db.onWrite = null;
}

let lastStore = null;
async function fresh(storage, db) {
  globalThis.localStorage = storage;
  if (lastStore) lastStore._debug.reset(storage);
  const store = await load('app/collection-store.js');
  lastStore = store;
  store._debug.reset(storage);
  store.install(storage);
  if (typeof store.settleStagingRecovery === 'function') await store.settleStagingRecovery();
  return store;
}

async function seedPlain(storage) {
  storage.m.set(COL, collection('Speedmaster'));
  storage.m.set('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
}

// Kill enable right before the sealed key is written, after photos were replaced. Roll back nothing: restore the snapshot.
async function interruptEnable(storage, db, store) {
  let saved = null;
  storage.hooks.onSet = (k) => {
    if (k === SEALED && !saved) {
      saved = snap(storage, db);
      throw Object.assign(Error('kill'), { simulatedCrash: true });
    }
  };
  try { await store._debug.enableEncryptionCore(PASS); } catch { /* killed or rolled back */ }
  assert.ok(saved, 'enable reached the sealed key write');
  restore(storage, db, saved);
}

test('Case B: interrupted enable keeps staging and sealed photos, and the passphrase restores the photos without replacing later watch edits', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  await seedPlain(storage);
  let store = await fresh(storage, db);
  await interruptEnable(storage, db, store);
  assert.equal(storage.m.has(SEALED), false);
  assert.equal(storage.m.has(STAGING), true);
  assert.equal([...db.records.values()][0].sealed, true);

  // A watch edit made after staging, while the photos are still sealed.
  storage.m.set(COL, collection('Speedmaster Professional'));

  store = await fresh(storage, db);
  assert.equal(storage.m.has(STAGING), true, 'startup must keep the staging copy that can unlock the photos');
  assert.equal(store.status().mode, 'plain', 'watches stay readable');
  assert.match(storage.m.get(COL), /Speedmaster Professional/);
  assert.equal(typeof store.photosLockedByInterruptedSetup, 'function');
  assert.equal(store.photosLockedByInterruptedSetup(), true);

  const backup = await load('app/backup.js');
  await assert.rejects(() => backup.buildBundle({ db: { load: () => JSON.parse(storage.m.get(COL)) }, latestPhotos: async () => ({ exportAll: async () => ({}) }) }), /photos are locked/i);

  await assert.rejects(() => store.restoreInterruptedPhotos('wrong passphrase'), /Wrong passphrase/);
  assert.equal(storage.m.has(STAGING), true, 'wrong passphrase changes nothing');
  assert.equal([...db.records.values()][0].sealed, true);

  await store.restoreInterruptedPhotos(PASS);
  assert.equal(storage.m.has(STAGING), false, 'staging removed last');
  const restored = [...db.records.values()][0];
  assert.equal(Boolean(restored.sealed), false);
  assert.ok(restored.full, 'photo readable again');
  assert.match(storage.m.get(COL), /Speedmaster Professional/, 'later plaintext edit kept');
});

test('Case B: startup with no sealed photos and no sealed key may drop a leftover staging copy', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  await seedPlain(storage);
  const store = await fresh(storage, db);
  storage.m.set(STAGING, JSON.stringify({ format: 'mrtictoctalk-vault-at-rest-v1' }));
  store._debug.reset(storage);
  store.install(storage);
  if (typeof store.settleStagingRecovery === 'function') await store.settleStagingRecovery();
  assert.equal(storage.m.has(STAGING), false);
  assert.equal(store.status().mode, 'plain');
});

test('Case A: damaged sealed key with a valid staging copy stays locked, keeps staging, and promotes only after the passphrase opens staging', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  await seedPlain(storage);
  let store = await fresh(storage, db);
  await store._debug.enableEncryptionCore(PASS);
  const good = storage.m.get(SEALED);
  await store.lock();
  storage.m.set(SEALED, '{"corrupted":true');
  storage.m.set(STAGING, good);

  store = await fresh(storage, db);
  assert.equal(store.status().mode, 'locked');
  assert.equal(storage.m.get(STAGING), good, 'valid staging kept');
  assert.equal(storage.m.get(SEALED), '{"corrupted":true');

  await assert.rejects(() => store.unlock('wrong passphrase'), /Wrong passphrase/);
  assert.equal(storage.m.get(STAGING), good);
  assert.equal(storage.m.get(SEALED), '{"corrupted":true');

  await store.unlock(PASS);
  assert.equal(store.status().mode, 'unlocked');
  assert.equal(storage.m.get(DAMAGED), '{"corrupted":true', 'damaged text kept separately');
  assert.equal(storage.m.get(SEALED), good, 'staging promoted to sealed key');
  assert.equal(storage.m.get(STAGING), good, 'staging kept until a later startup proves the sealed key opens');
  assert.match(storage.getItem(COL), /Speedmaster/);

  // A later startup opens the promoted sealed key directly, then removes the staging copy.
  store = await fresh(storage, db);
  assert.equal(store.status().mode, 'locked');
  assert.equal(storage.m.get(STAGING), good);
  await store.unlock(PASS);
  assert.equal(store.status().mode, 'unlocked');
  assert.equal(storage.m.has(STAGING), false, 'staging removed only after sealed key opened on a later startup');
});

test('locked startup keeps a valid staging copy until the sealed key opens with the passphrase', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  await seedPlain(storage);
  let store = await fresh(storage, db);
  await store._debug.enableEncryptionCore(PASS);
  const good = storage.m.get(SEALED);
  await store.lock();
  storage.m.set(STAGING, good);
  store = await fresh(storage, db);
  assert.equal(store.status().mode, 'locked');
  assert.equal(storage.m.get(STAGING), good, 'staging kept while locked');
  await store.unlock(PASS);
  assert.equal(storage.m.has(STAGING), false, 'staging removed after the sealed key opened');
});

test('sealed key that looks valid but will not open is kept, because that failure cannot be told apart from a wrong passphrase', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  await seedPlain(storage);
  let store = await fresh(storage, db);
  await store._debug.enableEncryptionCore(PASS);
  const good = storage.m.get(SEALED);
  await store.lock();
  const broken = JSON.parse(good);
  broken.data = broken.data.slice(0, -4) + 'AAAA';
  const brokenText = JSON.stringify(broken);
  storage.m.set(SEALED, brokenText);
  storage.m.set(STAGING, good);
  store = await fresh(storage, db);
  assert.equal(storage.m.get(STAGING), good);
  // Claude HOLD: staging is promoted only when the sealed key is damaged or unreadable as an envelope.
  await assert.rejects(() => store.unlock(PASS), /Wrong passphrase, or the encrypted data was changed/);
  assert.equal(store.status().mode, 'locked');
  assert.equal(storage.m.get(SEALED), brokenText, 'sealed key kept');
  assert.equal(storage.m.get(STAGING), good, 'staging kept');
  assert.equal(storage.m.has(DAMAGED), false);
});

test('kill during photo restore can be repeated, and staging is removed only after photos are restored', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  await seedPlain(storage);
  let store = await fresh(storage, db);
  await interruptEnable(storage, db, store);
  store = await fresh(storage, db);
  assert.equal(storage.m.has(STAGING), true);

  let saved = null;
  storage.hooks.onRemove = (k) => {
    if (k === STAGING && !saved) {
      saved = snap(storage, db);
      throw Error('kill before staging removal');
    }
  };
  try { await store.restoreInterruptedPhotos(PASS); } catch { /* killed */ }
  assert.ok(saved, 'restore reached staging removal');
  restore(storage, db, saved);
  assert.equal([...db.records.values()][0].sealed ? false : Boolean([...db.records.values()][0].full), true);
  store = await fresh(storage, db);
  const photoNow = [...db.records.values()][0];
  assert.equal(Boolean(photoNow.sealed), false, 'photos restored before staging removal');
  assert.ok(photoNow.full);
  if (storage.m.has(STAGING)) await store.restoreInterruptedPhotos(PASS);
  assert.equal(storage.m.has(STAGING), false);
  assert.ok([...db.records.values()][0].full);
});

test('arrival from v52: interrupted enable left staging and sealed photos, first start keeps staging', async () => {
  const fixture = path.join(root, '_tools/tests/fixtures/vault-older/v52-collection-store.js');
  assert.ok(fs.existsSync(fixture));
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  await seedPlain(storage);
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v52-staging-'));
  const src = fs.readFileSync(fixture, 'utf8').replace("from './crypto.mjs'", "from '" + pathToFileURL(path.join(root, 'app/crypto.mjs')).href + "'");
  const tmp = path.join(dir, 'v52-collection-store.js');
  fs.writeFileSync(tmp, src);
  const v52 = await import(pathToFileURL(tmp).href);
  fs.rmSync(dir, { recursive: true, force: true });
  v52.install(storage);
  const enable = v52._debug?.enableEncryptionCore ?? v52.enableEncryption;
  let saved = null;
  storage.hooks.onSet = (k) => {
    if (k === SEALED && !saved) { saved = snap(storage, db); throw Error('kill'); }
  };
  try { await enable.call(v52, PASS); } catch { /* killed */ }
  assert.ok(saved, 'v52 enable reached sealed write');
  restore(storage, db, saved);
  assert.equal(storage.m.has(STAGING), true);
  assert.equal([...db.records.values()][0].sealed, true);

  const store = await fresh(storage, db);
  assert.equal(storage.m.has(STAGING), true, 'v55 first start must keep v52 staging');
  assert.equal(store.status().mode, 'plain');
  await store.restoreInterruptedPhotos(PASS);
  assert.ok([...db.records.values()][0].full);
});

test('another tab still changing leaves a valid staging copy alone', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  await seedPlain(storage);
  storage.m.set(STAGING, JSON.stringify({ format: 'mrtictoctalk-vault-at-rest-v1' }));
  const prev = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks');
  Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: {
    async query() { return { held: [{ name: 'mrtictoctalk:vault-sealed:v1', mode: 'exclusive' }, { name: 'mrtictoctalk:vault-open', mode: 'shared' }, { name: 'mrtictoctalk:vault-open', mode: 'shared' }], pending: [] }; },
    async request(name, opts, cb) { const fn = typeof opts === 'function' ? opts : cb; return fn({ name }); }
  } });
  try {
    const store = await fresh(storage, db);
    assert.equal(storage.m.has(STAGING), true, 'other tab change must not lose staging');
    assert.equal(store.status().mode, 'plain');
  } finally {
    if (prev) Object.defineProperty(globalThis.navigator, 'locks', prev);
    else delete globalThis.navigator.locks;
  }
});
