'use strict';
// Claude HOLD on v55: staging must never replace an intact saved Vault, restore must not lose photo changes,
// and turning protection on must be refused while interrupted setup photos are still locked.
// The fake photo store fires each read request's success event while its transaction is still active,
// as real IndexedDB does, so the restore test exercises the single transaction update used in browsers.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '../..');
let seq = 0;
const load = file => import(pathToFileURL(path.join(root, file)).href + '?claude=' + (++seq));

class MemoryStorage {
  constructor() { this.m = new Map(); this.hooks = {}; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) {
    if (this.hooks.onSet) this.hooks.onSet(String(k), String(v));
    this.m.set(String(k), String(v));
  }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
}
class FakePhotoStore {
  constructor(db, tx) { this.name = 'photos'; this.transaction = tx; this.db = db; }
  getAll() { const request = {}; this.transaction.ops.push(() => { request.result = [...this.db.records.values()]; request.onsuccess?.(); }); this.transaction.schedule(); return request; }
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
const NEXT = 'another long passphrase';
const COL = 'mrtictoctalk:collection:v1';
const SEALED = 'mrtictoctalk:vault-sealed:v1';
const STAGING = 'mrtictoctalk:vault-sealed-staging:v1';
const DAMAGED = 'mrtictoctalk:vault-sealed-damaged:v1';
const photo = id => ({ id, full: new Blob(['full-' + id]), thumb: new Blob(['thumb-' + id]), width: 4, height: 3, added: '2026-12-01' });
const collection = model => JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, revision: 'r1', watches: [{ id: 'w1', brand: 'Omega', model }], conflicts: [], held: [], backed_up_on: '' });
const damagedCopies = storage => [...storage.m.entries()].filter(([k]) => k === DAMAGED || k.startsWith(DAMAGED + ':')).map(([, v]) => v);

let lastStore = null;
async function fresh(storage) {
  globalThis.localStorage = storage;
  if (lastStore) lastStore._debug.reset(storage);
  const store = await load('app/collection-store.js');
  lastStore = store;
  store._debug.reset(storage);
  store.install(storage);
  if (typeof store.settleStagingRecovery === 'function') await store.settleStagingRecovery();
  return store;
}
async function seedProtected(storage) {
  storage.m.set(COL, collection('Speedmaster'));
  storage.m.set('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
  const store = await fresh(storage);
  await store._debug.enableEncryptionCore(PASS);
  return store;
}
async function editModel(storage, model) {
  const cur = JSON.parse(storage.getItem(COL));
  cur.watches[0].model = model;
  cur.revision = 'r' + Math.random().toString(36).slice(2);
  storage.setItem(COL, JSON.stringify(cur));
  await new Promise(r => setTimeout(r, 300));
}
const modelNow = storage => JSON.parse(storage.getItem(COL)).watches[0].model;
function tamperCiphertext(envelope) {
  const box = JSON.parse(envelope);
  const data = Buffer.from(box.data, 'base64');
  data[0] ^= 0xff;
  box.data = data.toString('base64');
  return JSON.stringify(box);
}

test('Claude 2a: a wrong passphrase never promotes staging over an intact sealed key', async () => {
  installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  let store = await seedProtected(storage);
  const oldStaging = storage.m.get(SEALED);
  await store.lock();
  store = await fresh(storage);
  await store.unlock(PASS);
  await editModel(storage, 'Speedmaster Newer');
  await store.lock();
  const newerSealed = storage.m.get(SEALED);
  assert.notEqual(newerSealed, oldStaging);
  storage.m.set(STAGING, oldStaging);

  store = await fresh(storage);
  await assert.rejects(() => store.unlock('totally wrong passphrase'));
  assert.equal(storage.m.get(SEALED), newerSealed, 'wrong passphrase leaves the sealed key alone');

  // The old passphrase opens the older staging copy. It still must not replace the intact newer sealed key.
  store = await fresh(storage);
  await store.unlock(PASS);
  assert.equal(storage.m.get(SEALED), newerSealed, 'sealed key not replaced by older staging');
  assert.equal(modelNow(storage), 'Speedmaster Newer', 'newer edit kept');
});

test('Claude 2b: an old passphrase after a passphrase change cannot bring back the old Vault through staging', async () => {
  installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  let store = await seedProtected(storage);
  const oldEnvelope = storage.m.get(SEALED);
  await store._debug.changePassphraseCore(PASS, NEXT);
  assert.equal(storage.m.has(STAGING), false, 'passphrase change removes any staging copy');
  // Simulate a staging copy left behind from before the change, for example by an interrupted older save.
  storage.m.set(STAGING, oldEnvelope);
  await store.lock();
  const changedSealed = storage.m.get(SEALED);

  store = await fresh(storage);
  await assert.rejects(() => store.unlock(PASS), 'the old passphrase does not unlock');
  assert.equal(storage.m.get(SEALED), changedSealed, 'old passphrase does not promote the old staging copy');
  store = await fresh(storage);
  await store.unlock(NEXT);
  assert.equal(store.status().mode, 'unlocked');
  assert.equal(storage.m.get(SEALED), changedSealed);
});

test('Claude 2c: a sealed key whose contents fail to open is not replaced by an older staging copy', async () => {
  installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  let store = await seedProtected(storage);
  const oldStaging = storage.m.get(SEALED);
  await store.lock();
  store = await fresh(storage);
  await store.unlock(PASS);
  await editModel(storage, 'Speedmaster Newer');
  await store.lock();
  const tampered = tamperCiphertext(storage.m.get(SEALED));
  storage.m.set(SEALED, tampered);
  storage.m.set(STAGING, oldStaging);

  store = await fresh(storage);
  await assert.rejects(() => store.unlock(PASS));
  assert.equal(storage.m.get(SEALED), tampered, 'sealed key that fails its integrity check is kept, not replaced');
  assert.equal(storage.m.get(STAGING), oldStaging, 'older staging kept');
});

test('Claude 2d: a damaged sealed key is recovered from staging, and repeated recovery keeps every earlier damaged copy', async () => {
  installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  let store = await seedProtected(storage);
  await store.lock();
  const good = storage.m.get(SEALED);
  storage.m.set(SEALED, '{"corrupted":true');
  storage.m.set(STAGING, good);
  store = await fresh(storage);
  await store.unlock(PASS);
  assert.equal(storage.m.get(SEALED), good, 'staging promoted over the damaged sealed key');
  assert.deepEqual(damagedCopies(storage), ['{"corrupted":true'], 'first damaged copy kept');
  await store.lock();

  // Second damage and recovery, with an older damaged copy already saved.
  const good2 = storage.m.get(SEALED);
  storage.m.set(SEALED, '{"corrupted":"again"');
  storage.m.set(STAGING, good2);
  store = await fresh(storage);
  await store.unlock(PASS);
  assert.equal(storage.m.get(SEALED), good2);
  const copies = damagedCopies(storage);
  assert.ok(copies.includes('{"corrupted":true'), 'earlier damaged copy not destroyed');
  assert.ok(copies.includes('{"corrupted":"again"'), 'second damaged copy kept');
});

test('Claude 3: Restore photos keeps a photo added and does not revive a photo deleted while it runs', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')], ['w2', photo('w2')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  storage.m.set(COL, collection('Speedmaster'));
  let store = await fresh(storage);
  let saved = null;
  storage.hooks.onSet = (k) => {
    if (k === SEALED && !saved) {
      saved = { ls: new Map(storage.m), photos: new Map(db.records) };
      throw Object.assign(Error('kill'), { simulatedCrash: true });
    }
  };
  try { await store._debug.enableEncryptionCore(PASS); } catch { /* killed */ }
  assert.ok(saved, 'enable reached the sealed key write');
  storage.m.clear(); for (const [k, v] of saved.ls) storage.m.set(k, v);
  db.records.clear(); for (const [k, v] of saved.photos) db.records.set(k, v);
  storage.hooks = {};
  assert.equal(storage.m.has(SEALED), false);
  assert.equal(storage.m.has(STAGING), true);
  // While restore is decrypting, another writer adds a new photo and deletes w2.
  let changed = false;
  const records = db.records;
  db.records = new Proxy(records, {
    get(target, prop, receiver) {
      if (prop === Symbol.iterator && !changed) {
        changed = true;
        setTimeout(() => { records.set('w3', photo('w3')); records.delete('w2'); }, 0);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
  store = await fresh(storage);
  assert.equal(store.photosLockedByInterruptedSetup(), true);
  assert.equal(records.get('w1').sealed, true);
  await store.restoreInterruptedPhotos(PASS);
  db.records = records;
  assert.equal(changed, true);
  assert.ok(db.records.has('w3'), 'photo added during restore is kept');
  assert.equal(db.records.has('w2'), false, 'photo deleted during restore stays deleted');
  assert.equal(Boolean(db.records.get('w1').sealed), false, 'sealed photo restored');
});

test('Claude 4: turning protection on is refused while interrupted setup photos are locked', async () => {
  const db = installFakeIndexedDB(new Map([['w1', photo('w1')]]));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  storage.m.set(COL, collection('Speedmaster'));
  let store = await fresh(storage);
  let saved = null;
  storage.hooks.onSet = (k) => {
    if (k === SEALED && !saved) {
      saved = { ls: new Map(storage.m), photos: new Map(db.records) };
      throw Object.assign(Error('kill'), { simulatedCrash: true });
    }
  };
  try { await store._debug.enableEncryptionCore(PASS); } catch { /* killed */ }
  storage.m.clear(); for (const [k, v] of saved.ls) storage.m.set(k, v);
  db.records.clear(); for (const [k, v] of saved.photos) db.records.set(k, v);
  storage.hooks = {};
  store = await fresh(storage);
  assert.equal(store.photosLockedByInterruptedSetup(), true);
  const stagingBefore = storage.m.get(STAGING);
  const photosBefore = JSON.stringify([...db.records.values()].map(r => [r.id, Boolean(r.sealed)]));
  await assert.rejects(() => store._debug.enableEncryptionCore(NEXT), /photos are locked|Restore photos/i);
  assert.equal(storage.m.get(STAGING), stagingBefore, 'staging key kept');
  assert.equal(storage.m.has(SEALED), false);
  assert.equal(JSON.stringify([...db.records.values()].map(r => [r.id, Boolean(r.sealed)])), photosBefore, 'sealed photos kept');
});
