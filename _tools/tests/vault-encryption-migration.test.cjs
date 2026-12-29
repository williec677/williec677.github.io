'use strict';
// Security and failure scenario tests for Vault at-rest encryption, encrypted backups,
// and the unified Full Vault bundle with its side-by-side migration verification report.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const root = path.join(__dirname, '../..');
const load = file => import(pathToFileURL(path.join(root, file)).href);

class MemoryStorage {
  constructor() { this.m = new Map(); this.failOn = null; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) {
    if (this.failOn && this.failOn(String(k))) throw new Error('QuotaExceededError');
    this.m.set(String(k), String(v));
  }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
  dump() { return JSON.stringify([...this.m.entries()]); }
}

const PASS = 'correct horse battery';
const COLLECTION = 'mrtictoctalk:collection:v1';

async function freshStore() {
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  const store = await load('app/collection-store.js');
  store._debug.reset(storage);
  store.install(storage);
  return {storage, store};
}

function seedPrivate(storage) {
  storage.m.set(COLLECTION, JSON.stringify({format: 'mrtictoctalk.collection', version: 1, revision: 'r1', watches: [], conflicts: [], held: []}));
  storage.m.set('mrtictoctalk:my-collection', 'LEGACY-FIND-SECRET');
  storage.m.set('mrtictoctalk:/collector-vault/:v2', 'LEGACY-VAULT-SECRET');
  storage.m.set('mrtictoctalk:/collector-vault/:v1:old', 'LEGACY-V1-SECRET');
  storage.m.set('mrtictoctalk:collection:v1:legacy-backup', '2026-12-01');
  storage.m.set('mrtictoctalk:app-before-replace:v1', 'RECOVERY-SECRET');
  storage.m.set('mrtictoctalk:app-wishlist:v1', 'WISHLIST-SECRET');
  storage.m.set('mrtictoctalk:vault-extras:v1', 'EXTRAS-SECRET');
  storage.m.set('mrtictoctalk:app-binders:v1', 'BINDERS-SECRET');
  storage.m.set('mrtictoctalk:vault-analytics-optout', '1');
}

test('AES-256-GCM with PBKDF2-SHA256 round trip, 250,000+ iterations, fresh salt and IV per export', async () => {
  const crypto = await load('app/crypto.mjs');
  assert.ok(crypto.ITERATIONS >= 250000);
  const text = JSON.stringify({format: 'mrtictoctalk-vault-bundle-v1', secret: 'SERIAL-XYZ'});
  const a = JSON.parse(await crypto.encryptBackup(text, PASS));
  const b = JSON.parse(await crypto.encryptBackup(text, PASS));
  assert.equal(a.format, 'mrtictoctalk-vault-encrypted-v1');
  assert.equal(a.cipher, 'AES-256-GCM');
  assert.equal(a.kdf, 'PBKDF2-SHA256');
  assert.equal(Buffer.from(a.salt, 'base64').length, 16);
  assert.equal(Buffer.from(a.iv, 'base64').length, 12);
  assert.notEqual(a.salt, b.salt, 'fresh salt per encryption');
  assert.notEqual(a.iv, b.iv, 'fresh IV per encryption');
  assert.ok(!JSON.stringify(a).includes('SERIAL-XYZ'));
  assert.equal(await crypto.decryptBackup(JSON.stringify(a), PASS), text);
  await assert.rejects(crypto.encryptBackup(text, 'short'), /at least 8/);
});

test('wrong passphrase and tampered ciphertext or auth tag are rejected cleanly', async () => {
  const crypto = await load('app/crypto.mjs');
  const raw = await crypto.encryptBackup('{"ok":true}', PASS);
  await assert.rejects(crypto.decryptBackup(raw, 'wrong passphrase'), /Wrong passphrase/);
  const box = JSON.parse(raw);
  const bytes = Buffer.from(box.data, 'base64');
  bytes[0] ^= 1;
  await assert.rejects(crypto.decryptBackup(JSON.stringify({...box, data: bytes.toString('base64')}), PASS), /Wrong passphrase/);
  const tag = Buffer.from(box.data, 'base64');
  tag[tag.length - 1] ^= 1;
  await assert.rejects(crypto.decryptBackup(JSON.stringify({...box, data: tag.toString('base64')}), PASS), /Wrong passphrase/);
  const iv = Buffer.from(box.iv, 'base64');
  iv[0] ^= 1;
  await assert.rejects(crypto.decryptBackup(JSON.stringify({...box, iv: iv.toString('base64')}), PASS), /Wrong passphrase/);
});

test('enabling encryption scrubs plaintext, legacy and recovery copies, preserves analytics opt-out, never stores the passphrase', async () => {
  const {storage, store} = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const keys = [...storage.m.keys()].sort();
  // The backup tracking record holds no private data and may or may not exist here: this fixture seeds
  // storage directly and resets the storage hooks, so it is allowed but not required.
  assert.deepEqual(keys.filter(key => key !== 'mrtictoctalk:bt:v1'), ['mrtictoctalk:vault-analytics-optout', store.SEALED_KEY].sort());
  const dump = storage.dump();
  for (const secret of ['LEGACY-FIND-SECRET', 'LEGACY-VAULT-SECRET', 'LEGACY-V1-SECRET', 'RECOVERY-SECRET', 'WISHLIST-SECRET', 'EXTRAS-SECRET', 'BINDERS-SECRET', PASS]) {
    assert.ok(!dump.includes(secret), secret + ' must not remain in plaintext');
  }
  assert.equal(storage.getItem('mrtictoctalk:vault-analytics-optout'), '1');
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET', 'decrypted transparently while unlocked');
  assert.equal(store.status().mode, 'unlocked');
});

test('every encrypted write uses a new IV and keeps data readable', async () => {
  const {storage, store} = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const ivs = new Set([JSON.parse(storage.m.get(store.SEALED_KEY)).iv]);
  for (let i = 0; i < 4; i++) {
    storage.setItem('mrtictoctalk:app-wishlist:v1', 'W' + i);
    await store.flush();
    ivs.add(JSON.parse(storage.m.get(store.SEALED_KEY)).iv);
  }
  assert.equal(ivs.size, 5);
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'W3');
});

test('failed or interrupted encrypted write leaves the previous committed data intact', async () => {
  const {storage, store} = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const committed = storage.m.get(store.SEALED_KEY);
  storage.failOn = key => key === store.SEALED_KEY;
  storage.setItem('mrtictoctalk:app-wishlist:v1', 'NEVER-COMMITTED');
  await assert.rejects(store.flush());
  storage.failOn = null;
  assert.equal(storage.m.get(store.SEALED_KEY), committed, 'committed envelope unchanged');
  // Simulate a crash after staging but before commit: staging is discarded on next start, committed copy wins.
  storage.m.set(store.STAGING_KEY, 'interrupted');
  store._debug.reset(storage);
  store.install(storage);
  assert.equal(store.status().mode, 'locked');
  assert.equal(storage.m.has(store.STAGING_KEY), false);
  await store.unlock(PASS);
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET');
});

test('enabling encryption that cannot write leaves plaintext data unchanged', async () => {
  const {storage, store} = await freshStore();
  seedPrivate(storage);
  const before = storage.dump();
  storage.failOn = key => key === store.STAGING_KEY;
  await assert.rejects(store._debug.enableEncryptionCore(PASS), /unchanged/);
  storage.failOn = null;
  assert.equal(storage.dump(), before);
  assert.equal(store.status().mode, 'plain');
});

test('lock drops the key and decrypted records from memory; wrong passphrase does not corrupt data', async () => {
  const {storage, store} = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.lock();
  assert.equal(store._debug.hasActiveKey(), false);
  assert.equal(store._debug.memorySize(), 0);
  assert.equal(store.isLocked(), true);
  assert.throws(() => storage.getItem(COLLECTION), /locked/);
  assert.throws(() => storage.setItem(COLLECTION, 'x'), /locked/);
  const committed = storage.m.get(store.SEALED_KEY);
  await assert.rejects(store.unlock('not the passphrase'), /Wrong passphrase/);
  assert.equal(store.status().mode, 'locked');
  assert.equal(storage.m.get(store.SEALED_KEY), committed);
  await store.unlock(PASS);
  assert.equal(storage.getItem('mrtictoctalk:/collector-vault/:v1:old'), 'LEGACY-V1-SECRET');
  assert.equal(store._debug.hasActiveKey(), true);
});

test('turning protection off is paused and leaves an already-protected Vault intact', async () => {
  const {storage, store} = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  const sealedBefore = storage.m.get(store.SEALED_KEY);
  await assert.rejects(store.disableEncryption('wrong passphrase!'), /Passphrase protection is paused/);
  await assert.rejects(store.disableEncryption(PASS), /Passphrase protection is paused/);
  assert.equal(store.status().mode, 'unlocked');
  assert.equal(storage.m.get(store.SEALED_KEY), sealedBefore);
  assert.equal(storage.getItem('mrtictoctalk:app-before-replace:v1'), 'RECOVERY-SECRET');
});

// ---------- unified bundle ----------
async function bundleFixture() {
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const db = shared.openCollection(storage);
  let state = await db.add({brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'}, db.load().revision);
  const id = state.watches[0].id;
  state = await db.update(shared.vaultEdit({valuation: 1400000, services: [{date: '2025-03-01', cost: 85000, description: 'Full service', nextDate: ''}]}, state.watches[0]), state.revision);
  storage.m.set('mrtictoctalk:app-wishlist:v1', JSON.stringify([{id: 'wish1', brand: 'Omega', model: 'Speedmaster', reference: '', target: 500000}]));
  storage.m.set('mrtictoctalk:vault-extras:v1', JSON.stringify({format: 'mrtictoctalk.vault-extras', version: 1, wear: {'2026-12-01': [id]}, serials: {[id]: 'SN12345'}}));
  storage.m.set('mrtictoctalk:app-binders:v1', JSON.stringify({binders: [{id: 'b1', name: 'Divers', created: '2026-12-01'}], assign: {[id]: 'b1'}}));
  storage.m.set('mrtictoctalk:app-prefs:v1', JSON.stringify({layout: 'list'}));
  const photos = {'x': {}};
  const latestPhotos = async () => ({
    exportAll: async () => photos.out ?? {},
    set: async (pid) => { photos.out = {...(photos.out ?? {}), [pid]: 'data'}; },
  });
  return {storage, db, backup, latestPhotos, id};
}

test('Full Vault bundle captures watches, serials, services, valuations, binders, Wishlist, Wrist Check, prefs in one file', async () => {
  const {db, backup, latestPhotos} = await bundleFixture();
  const bundle = await backup.buildBundle({db, latestPhotos});
  assert.equal(bundle.format, 'mrtictoctalk-vault-bundle-v1');
  assert.equal(bundle.counts.watch_records, 1);
  assert.equal(bundle.counts.wishlist, 1);
  assert.equal(bundle.counts.serial_numbers, 1);
  assert.equal(bundle.counts.wrist_check_days, 1);
  assert.equal(bundle.counts.binders, 1);
  assert.equal(bundle.counts.binder_assignments, 1);
  assert.equal(bundle.counts.service_records, 1);
  assert.equal(bundle.counts.valuations, 1);
  assert.equal(bundle.counts.preferences, 1);
  assert.equal(backup.readBundle(JSON.stringify(bundle)).format, backup.BUNDLE_FORMAT);
  assert.equal(backup.readBundle('{"format":"mrtictoctalk.collection"}'), null);
});

test('bundle import on a fresh device restores everything and the side-by-side report says PASS', async () => {
  const source = await bundleFixture();
  const bundle = JSON.parse(JSON.stringify(await source.backup.buildBundle({db: source.db, latestPhotos: source.latestPhotos})));
  const target = await bundleFixture.call();
  // wipe target to simulate the new vault.mrtictoctalk.com origin
  target.storage.m.clear();
  const restored = await target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos});
  const report = target.backup.compareCounts(bundle.counts, restored);
  assert.equal(report.status, 'PASS', JSON.stringify(report.rows.filter(r => r.status !== 'PASS')));
  assert.equal(target.storage.getItem('mrtictoctalk:app-prefs:v1'), JSON.stringify({layout: 'list'}));
});

test('verification report detects mismatches', async () => {
  const {backup} = await load('app/backup.js').then(m => ({backup: m}));
  const original = {watch_records: 3, wishlist: 2, owner_photos: 1};
  assert.equal(backup.compareCounts(original, {...original}).status, 'PASS');
  const report = backup.compareCounts(original, {...original, wishlist: 0});
  assert.equal(report.status, 'MISMATCH');
  assert.equal(report.rows.find(r => r.key === 'wishlist').status, 'MISMATCH');
  assert.equal(report.rows.find(r => r.key === 'watch_records').status, 'PASS');
});

test('encrypted bundle export and import round trip', async () => {
  const crypto = await load('app/crypto.mjs');
  const source = await bundleFixture();
  const bundle = await source.backup.buildBundle({db: source.db, latestPhotos: source.latestPhotos});
  const encrypted = await crypto.encryptBackup(JSON.stringify(bundle), PASS);
  assert.ok(crypto.isEncryptedBackup(encrypted));
  assert.ok(!encrypted.includes('SN12345'));
  const opened = source.backup.readBundle(await crypto.decryptBackup(encrypted, PASS));
  assert.deepEqual(opened.counts, bundle.counts);
});

test('new app code uses safe DOM APIs only', () => {
  for (const file of ['app/crypto.mjs', 'app/collection-store.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  }
  const backup = fs.readFileSync(path.join(root, 'app/backup.js'), 'utf8');
  assert.doesNotMatch(backup, /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('passphrase is never written to storage APIs by the encryption modules', () => {
  const source = fs.readFileSync(path.join(root, 'app/collection-store.js'), 'utf8') + fs.readFileSync(path.join(root, 'app/crypto.mjs'), 'utf8');
  assert.doesNotMatch(source, /sessionStorage\.setItem\([^)]*pass/i);
  assert.doesNotMatch(source, /setItem\([^)]*passphrase/i);
});

// ---------- data safety fixes for ChatGPT review blockers ----------
// Minimal in-memory IndexedDB for the Vault photo store. One shared class, like a real browser, and each
// opened database carries its own records so prototype patches stay consistent across tests.
class FakePhotoStore {
  constructor(db, tx) { this.name = 'photos'; this.transaction = tx; this.db = db; }
  getAll() {
    const request = {};
    this.transaction.ops.push(() => { request.result = [...this.db.records.values()]; });
    this.transaction.schedule();
    return request;
  }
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
        if (this.mode === 'readwrite') {
          this.db.state.writeCount++;
          if (this.db.state.failWrites > 0) { this.db.state.failWrites--; this.error = new Error('QuotaExceededError'); throw this.error; }
        }
        for (const op of this.ops) op();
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
function installFakeIndexedDB({ photos = [] } = {}) {
  const records = new Map(photos.map(p => [p.id, p]));
  const state = { failWrites: 0, writeCount: 0 };
  const db = { name: 'mrtictoctalk-vault-photos', records, state,
    transaction: (store, mode) => new FakePhotoTx(db, mode), close() {},
    createObjectStore() { return new FakePhotoStore(db, new FakePhotoTx(db, 'readwrite')); } };
  globalThis.IDBObjectStore = FakePhotoStore;
  globalThis.indexedDB = {
    open() {
      const request = { result: db };
      setTimeout(() => { request.onupgradeneeded?.(); request.onsuccess?.(); }, 0);
      return request;
    }
  };
  return { records, state };
}

const photo = id => ({ id, full: new Blob(['full-' + id]), thumb: new Blob(['thumb-' + id]), width: 4, height: 3, added: '2026-12-01' });

test('changePassphrase re-encrypts collection and photos together; success lets only the new passphrase open both', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  assert.ok([...idb.records.values()].every(r => r.sealed), 'photos encrypted on enable');
  await store._debug.changePassphraseCore(PASS, 'a brand new passphrase');
  await store.lock();
  await assert.rejects(store.unlock(PASS), /Wrong passphrase/);
  await store.unlock('a brand new passphrase');
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET');
  assert.equal(store._debug.photoCount(), 2);
});

test('changePassphrase failure during photo re-encryption keeps the original key for both collection and photos', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const envelopeBefore = storage.m.get(store.SEALED_KEY);
  const photosBefore = JSON.stringify([...idb.records.values()]);
  idb.state.failWrites = 1; // the atomic photo replacement fails (quota error)
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /unchanged/);
  assert.equal(storage.m.get(store.SEALED_KEY), envelopeBefore, 'collection envelope unchanged');
  assert.equal(JSON.stringify([...idb.records.values()]), photosBefore, 'photo blobs unchanged');
  assert.equal(store.status().mode, 'unlocked');
  storage.setItem('mrtictoctalk:app-wishlist:v1', 'AFTER-FAILED-CHANGE');
  await store.flush();
  await store.lock();
  await assert.rejects(store.unlock('a brand new passphrase'), /Wrong passphrase/);
  await store.unlock(PASS);
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'AFTER-FAILED-CHANGE');
  assert.equal(store._debug.photoCount(), 2, 'original key still decrypts every photo');
});

test('changePassphrase failure while committing the new collection envelope rolls photos back to the old key', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const envelopeBefore = storage.m.get(store.SEALED_KEY);
  const photosBefore = JSON.stringify([...idb.records.values()]);
  storage.failOn = key => key === store.SEALED_KEY;
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /unchanged/);
  storage.failOn = null;
  assert.equal(storage.m.get(store.SEALED_KEY), envelopeBefore);
  assert.equal(storage.m.has(store.STAGING_KEY), false);
  assert.equal(JSON.stringify([...idb.records.values()]), photosBefore, 'photos rolled back to old-key blobs');
  await store.lock();
  await store.unlock(PASS);
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET');
  assert.equal(store._debug.photoCount(), 1);
});

test('lock() when the encrypted save fails reports the error and keeps the session and unsaved data', async () => {
  installFakeIndexedDB({ photos: [] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const committed = storage.m.get(store.SEALED_KEY);
  storage.failOn = key => key === store.SEALED_KEY;
  storage.setItem('mrtictoctalk:app-wishlist:v1', 'UNSAVED-CHANGE');
  await assert.rejects(store.lock(), /NOT locked/);
  assert.equal(store.status().mode, 'unlocked');
  assert.equal(store.isLocked(), false);
  assert.equal(store._debug.hasActiveKey(), true);
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'UNSAVED-CHANGE', 'unsaved in-memory data kept');
  assert.equal(storage.m.get(store.SEALED_KEY), committed);
  assert.equal(store.hasUnsavedChanges(), true);
  storage.failOn = null;
  await store.lock();
  assert.equal(store.isLocked(), true);
  assert.equal(store._debug.hasActiveKey(), false);
  await store.unlock(PASS);
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'UNSAVED-CHANGE', 'change saved once storage works again');
});

test('pagehide and visibilitychange save without discarding data, beforeunload warns while a save is pending', () => {
  const source = fs.readFileSync(path.join(root, 'app/collection-store.js'), 'utf8');
  assert.doesNotMatch(source, /flush\(\)\.catch\(\(\) => \{\}\)/);
  assert.match(source, /document\.visibilityState === 'hidden'/);
  assert.match(source, /addEventListener\('beforeunload'/);
  const lock = source.slice(source.indexOf('export async function lock()'), source.indexOf('// Turns protection off'));
  assert.doesNotMatch(lock, /catch \{/);
});

test('importBundle when the encrypted save fails never produces a PASS migration report', async () => {
  const source = await bundleFixture();
  const bundle = JSON.parse(JSON.stringify(await source.backup.buildBundle({ db: source.db, latestPhotos: source.latestPhotos })));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  const store = await load('app/collection-store.js');
  store._debug.reset(storage);
  store.install(storage);
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const db = shared.openCollection(storage);
  const latestPhotos = async () => ({ exportAll: async () => ({}), set: async () => {} });
  storage.failOn = key => key === store.SEALED_KEY;
  await assert.rejects(backup.importBundle(bundle, { db, latestPhotos }), /did NOT pass/);
  const report = await backup.migrationReport(bundle.counts, () => backup.importBundle(bundle, { db, latestPhotos }));
  assert.equal(report.status, 'FAILED');
  assert.notEqual(report.status, 'PASS');
  assert.match(report.error, /do not erase/i);
  storage.failOn = null;
});

test('migration report still says PASS after a confirmed encrypted save and read back', async () => {
  const source = await bundleFixture();
  const bundle = JSON.parse(JSON.stringify(await source.backup.buildBundle({ db: source.db, latestPhotos: source.latestPhotos })));
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  const store = await load('app/collection-store.js');
  store._debug.reset(storage);
  store.install(storage);
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const db = shared.openCollection(storage);
  const latestPhotos = async () => ({ exportAll: async () => ({}), set: async () => {} });
  const report = await backup.migrationReport(bundle.counts, () => backup.importBundle(bundle, { db, latestPhotos }));
  assert.equal(report.status, 'PASS', JSON.stringify(report));
  await store.verifyPersisted();
});

test('PBKDF2-SHA256 uses at least 600,000 iterations and envelopes store version, iterations, salt and IV', async () => {
  const crypto = await load('app/crypto.mjs');
  assert.ok(crypto.ITERATIONS >= 600000);
  const box = JSON.parse(await crypto.encryptBackup('{"a":1}', PASS));
  for (const field of ['version', 'iterations', 'salt', 'iv']) assert.ok(box[field] !== undefined, field);
  assert.ok(box.iterations >= 600000);
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  const sealed = JSON.parse(storage.m.get(store.SEALED_KEY));
  assert.equal(sealed.version, 1);
  assert.ok(sealed.iterations >= 600000);
  assert.equal(Buffer.from(sealed.salt, 'base64').length, 16);
  assert.equal(Buffer.from(sealed.iv, 'base64').length, 12);
});

test('backup passphrases use a masked password dialog, never window.prompt, with no inline styles', () => {
  const backup = fs.readFileSync(path.join(root, 'app/backup.js'), 'utf8');
  assert.doesNotMatch(backup, /window\.prompt/);
  assert.match(backup, /input\.type = 'password'/);
  assert.match(backup, /vault-backup-passphrase-confirm/);
  for (const file of ['app/backup.js', 'app/collection-store.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /\.style\.|cssText|<style|setAttribute\('style'/);
  }
});

// ---------- crash-safe passphrase change: shadow photo rotation + startup recovery ----------
const shadowIds = idb => [...idb.records.keys()].filter(id => String(id).startsWith('__rot__:'));
const liveRecords = idb => [...idb.records.values()].filter(r => !String(r.id).startsWith('__rot__:'));

async function readPhotosThroughApp() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('mrtictoctalk-vault-photos', 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return await new Promise((resolve, reject) => {
    const tx = db.transaction('photos', 'readonly');
    const req = tx.objectStore('photos').getAll();
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
}

async function assertPhotosReadable(ids) {
  const photos = await readPhotosThroughApp();
  assert.deepEqual(photos.map(p => p.id).sort(), [...ids].sort(), 'every owner photo is listed, no shadow copies');
  for (const p of photos) {
    assert.equal(await p.full.text(), 'full-' + p.id, 'photo ' + p.id + ' decrypts');
    assert.equal(await p.thumb.text(), 'thumb-' + p.id);
  }
}

test('crash after staging shadow photos but before the localStorage commit keeps the old passphrase working and startup removes orphan shadows', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const envelopeBefore = storage.m.get(store.SEALED_KEY);
  const liveBefore = JSON.stringify(liveRecords(idb));
  store._debug.simulateCrash = 'phase1';
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /Simulated crash/);
  // The process is killed here: no catch or rollback runs, storage is exactly as the crash left it.
  assert.equal(storage.m.get(store.SEALED_KEY), envelopeBefore, 'old envelope still committed');
  assert.equal(JSON.stringify(liveRecords(idb)), liveBefore, 'live photos untouched under the old key');
  assert.equal(shadowIds(idb).length, 2, 'new-key photos staged under shadow keys');

  // Fresh restart.
  store._debug.reset(storage);
  store.install(storage);
  assert.equal(store.status().mode, 'locked');
  await assert.rejects(store.unlock('a brand new passphrase'), /Wrong passphrase/);
  await store.unlock(PASS);
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET');
  await assertPhotosReadable(['w1', 'w2']);
  assert.equal(shadowIds(idb).length, 0, 'startup recovery removed orphaned shadow keys');
  assert.equal(JSON.stringify(liveRecords(idb)), liveBefore, 'live old-key photos unchanged');
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, undefined);
  await store.verifyPersisted();
});

test('crash after the localStorage commit but before photo promotion makes the new passphrase active and startup promotes the shadow photos', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const liveBefore = JSON.stringify(liveRecords(idb));
  store._debug.simulateCrash = 'phase2';
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /Simulated crash/);
  const committed = JSON.parse(storage.m.get(store.SEALED_KEY));
  assert.equal(typeof committed.pendingPhotoRotation, 'string', 'committed envelope names the pending rotation');
  assert.equal(JSON.stringify(liveRecords(idb)), liveBefore, 'live photos not yet promoted');
  assert.equal(shadowIds(idb).length, 2);

  // Fresh restart.
  store._debug.reset(storage);
  store.install(storage);
  assert.equal(store.status().mode, 'locked');
  await assert.rejects(store.unlock(PASS), /Wrong passphrase/);
  await store.unlock('a brand new passphrase');
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET');
  await assertPhotosReadable(['w1', 'w2']);
  assert.equal(shadowIds(idb).length, 0, 'shadow keys cleaned up');
  assert.notEqual(JSON.stringify(liveRecords(idb)), liveBefore, 'live photos now hold the new-key copies');
  assert.ok(liveRecords(idb).every(r => r.sealed));
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, undefined, 'pendingPhotoRotation cleared');
  assert.equal(store._debug.pendingRotation(), null);
  await store.verifyPersisted();
  // Saving afterwards keeps the new key and every photo readable.
  storage.setItem('mrtictoctalk:app-wishlist:v1', 'AFTER-RECOVERY');
  await store.flush();
  await store.lock();
  await store.unlock('a brand new passphrase');
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'AFTER-RECOVERY');
  await assertPhotosReadable(['w1', 'w2']);
});

test('a photo read that happens while a committed rotation is not yet promoted falls back to the shadow copy', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  store._debug.simulateCrash = 'phase2';
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /Simulated crash/);
  store._debug.reset(storage);
  store.install(storage);
  idb.state.failWrites = 1; // promotion transaction fails on this start
  await store.unlock('a brand new passphrase');
  assert.equal(shadowIds(idb).length, 1, 'shadow copy kept for the next attempt');
  await assertPhotosReadable(['w1']);
  await store.verifyPersisted();
  await store.flush();
  assert.equal(shadowIds(idb).length, 0, 'later save finishes the promotion');
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, undefined);
  await store.lock();
  await store.unlock('a brand new passphrase');
  await assertPhotosReadable(['w1']);
});

test('crash right after the IndexedDB promotion commits but before pendingPhotoRotation is cleared: unlock verifies every live photo and then clears the marker', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const liveBefore = JSON.stringify(liveRecords(idb));
  store._debug.simulateCrash = 'phase3_after_promote';
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /Simulated crash/);
  const committed = JSON.parse(storage.m.get(store.SEALED_KEY));
  assert.equal(typeof committed.pendingPhotoRotation, 'string', 'marker still set after the promotion committed');
  assert.equal(committed.pendingPhotoRotationPhotos.length, 2, 'expected photo list recorded');
  assert.equal(shadowIds(idb).length, 0, 'shadow copies already promoted and deleted');
  assert.notEqual(JSON.stringify(liveRecords(idb)), liveBefore, 'live photos already hold the new-key copies');

  // Fresh restart with zero rollback.
  store._debug.reset(storage);
  store.install(storage);
  await assert.rejects(store.unlock(PASS), /Wrong passphrase/);
  await store.unlock('a brand new passphrase');
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET');
  await assertPhotosReadable(['w1', 'w2']);
  assert.equal(shadowIds(idb).length, 0);
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, undefined, 'cleared after verification');
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotationPhotos, undefined);
  assert.equal(store._debug.pendingRotation(), null);
  await store.verifyPersisted();
});

async function crashAfterPromotion(idb, storage, store) {
  store._debug.simulateCrash = 'phase3_after_promote';
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /Simulated crash/);
  store._debug.reset(storage);
  store.install(storage);
}

test('after a crash following promotion, a missing expected live photo keeps pendingPhotoRotation armed', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  await crashAfterPromotion(idb, storage, store);
  idb.records.delete('w2'); // an expected live photo is gone and no shadow copy remains
  await store.unlock('a brand new passphrase').catch(() => {});
  assert.equal(typeof JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, 'string', 'marker NOT cleared');
});

test('after a crash following promotion, an expected live photo that cannot be decrypted under the new key keeps pendingPhotoRotation armed', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const oldBlobs = new Map(liveRecords(idb).map(r => [r.id, structuredClone(r)]));
  await crashAfterPromotion(idb, storage, store);
  idb.records.set('w2', oldBlobs.get('w2')); // live copy reverted to the old key, no shadow copy remains
  await store.unlock('a brand new passphrase').catch(() => {});
  assert.equal(typeof JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, 'string', 'marker NOT cleared');
});

test('Path A: a normal save while pendingPhotoRotation is still pending succeeds and preserves the marker and expected photo list', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  store._debug.simulateCrash = 'phase2';
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /Simulated crash/);
  store._debug.reset(storage);
  store.install(storage);
  idb.state.failWrites = 1; // promotion cannot run on this start, shadow copies remain readable
  await store.unlock('a brand new passphrase');
  const before = JSON.parse(storage.m.get(store.SEALED_KEY));
  assert.equal(typeof before.pendingPhotoRotation, 'string');
  assert.equal(before.pendingPhotoRotationPhotos.length, 2);
  idb.state.failWrites = 1; // promotion still cannot run during the save
  storage.setItem('mrtictoctalk:app-wishlist:v1', 'SAVED-WHILE-PENDING');
  await store.flush(); // must not throw TypeError from commitMemory
  assert.equal(store.status().lastWriteError, null);
  const after = JSON.parse(storage.m.get(store.SEALED_KEY));
  assert.notEqual(storage.m.get(store.SEALED_KEY), JSON.stringify(before), 'a new envelope was committed');
  assert.equal(after.pendingPhotoRotation, before.pendingPhotoRotation, 'pendingPhotoRotation preserved');
  assert.deepEqual(after.pendingPhotoRotationPhotos, before.pendingPhotoRotationPhotos, 'pendingPhotoRotationPhotos preserved');
  assert.equal(shadowIds(idb).length, 2);
  await store.verifyPersisted();
  // Once promotion can run, the next save finishes it.
  await store.flush();
  assert.equal(shadowIds(idb).length, 0);
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, undefined);
  await store.lock();
  await store.unlock('a brand new passphrase');
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'SAVED-WHILE-PENDING');
  await assertPhotosReadable(['w1', 'w2']);
});

test('Path B: unlock rejects and stays locked when pendingPhotoRotation is set and an expected live photo is missing', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  await crashAfterPromotion(idb, storage, store);
  idb.records.delete('w2');
  await assert.rejects(store.unlock('a brand new passphrase'), /missing or cannot be decrypted/);
  assert.equal(store.status().mode, 'locked');
  assert.equal(store.isLocked(), true);
  assert.equal(store._debug.hasActiveKey(), false, 'no key kept after the failed unlock');
  assert.equal(store._debug.memorySize(), 0);
  assert.equal(typeof JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, 'string', 'marker stays armed');
});

test('Path B: unlock rejects and stays locked when pendingPhotoRotation is set and an expected live photo is still old-key', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const oldBlobs = new Map(liveRecords(idb).map(r => [r.id, structuredClone(r)]));
  await crashAfterPromotion(idb, storage, store);
  idb.records.set('w2', oldBlobs.get('w2'));
  await assert.rejects(store.unlock('a brand new passphrase'), /missing or cannot be decrypted/);
  assert.equal(store.status().mode, 'locked');
  assert.equal(store._debug.hasActiveKey(), false);
  assert.equal(typeof JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, 'string', 'marker stays armed');
});

test('Perplexity (a): photo recovery fails once transiently and then succeeds on retry, clearing pendingPhotoRotation', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  store._debug.simulateCrash = 'phase2';
  await assert.rejects(store._debug.changePassphraseCore(PASS, 'a brand new passphrase'), /Simulated crash/);
  store._debug.reset(storage);
  store.install(storage);
  idb.state.failWrites = 1; // transient IndexedDB failure during the first recovery attempt
  await store.unlock('a brand new passphrase');
  assert.equal(typeof JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, 'string', 'marker kept after the transient failure');
  await assertPhotosReadable(['w1', 'w2']);
  await store.lock();
  await store.unlock('a brand new passphrase'); // retry succeeds
  assert.equal(store.status().mode, 'unlocked');
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, undefined, 'pendingPhotoRotation cleared');
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotationPhotos, undefined);
  assert.equal(shadowIds(idb).length, 0);
  await assertPhotosReadable(['w1', 'w2']);
  await store.verifyPersisted();
});

test('Perplexity (b): permanently missing expected photo fails default unlock with PHOTO_RECOVERY_INCOMPLETE; explicit Unlock anyway opens the watches and clears the marker', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  await crashAfterPromotion(idb, storage, store);
  idb.records.delete('w2'); // evicted by the browser, permanently gone
  await assert.rejects(store.unlock('a brand new passphrase'), error => error.code === 'PHOTO_RECOVERY_INCOMPLETE');
  assert.equal(store.status().mode, 'locked');
  assert.equal(store._debug.hasActiveKey(), false);
  assert.equal(typeof JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, 'string', 'marker stays armed');
  await store.unlock('a brand new passphrase', { allowIncompletePhotoRecovery: true });
  assert.equal(store.status().mode, 'unlocked');
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET', 'watches and other records readable');
  assert.equal(JSON.parse(storage.getItem('mrtictoctalk:collection:v1')).format, 'mrtictoctalk.collection');
  await assertPhotosReadable(['w1']);
  const sealed = JSON.parse(storage.m.get(store.SEALED_KEY));
  assert.equal(sealed.pendingPhotoRotation, undefined);
  assert.equal(sealed.pendingPhotoRotationPhotos, undefined);
  assert.equal(shadowIds(idb).length, 0);
  await store.verifyPersisted();
  await store.lock();
  await store.unlock('a brand new passphrase'); // normal unlock works afterwards
  await assertPhotosReadable(['w1']);
});

test('Perplexity (b2): Unlock anyway keeps readable photos and drops an old-key photo that cannot be read', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  const oldBlobs = new Map(liveRecords(idb).map(r => [r.id, structuredClone(r)]));
  await crashAfterPromotion(idb, storage, store);
  idb.records.set('w2', oldBlobs.get('w2'));
  await assert.rejects(store.unlock('a brand new passphrase'), error => error.code === 'PHOTO_RECOVERY_INCOMPLETE');
  await store.unlock('a brand new passphrase', { allowIncompletePhotoRecovery: true });
  assert.equal(storage.getItem('mrtictoctalk:app-wishlist:v1'), 'WISHLIST-SECRET');
  await assertPhotosReadable(['w1']);
  assert.equal(JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, undefined);
});

test('Perplexity (c): wrong passphrase with pendingPhotoRotation set and a missing photo still throws the wrong-passphrase error', async () => {
  const idb = installFakeIndexedDB({ photos: [photo('w1'), photo('w2')] });
  const { storage, store } = await freshStore();
  seedPrivate(storage);
  await store._debug.enableEncryptionCore(PASS);
  await store.flush();
  await crashAfterPromotion(idb, storage, store);
  idb.records.delete('w2');
  for (const options of [undefined, { allowIncompletePhotoRecovery: true }]) {
    await assert.rejects(store.unlock('not the right passphrase', options), error => /Wrong passphrase/.test(error.message) && error.code !== 'PHOTO_RECOVERY_INCOMPLETE');
    assert.equal(store.status().mode, 'locked');
    assert.equal(typeof JSON.parse(storage.m.get(store.SEALED_KEY)).pendingPhotoRotation, 'string');
  }
});

test('lock screen shows Unlock anyway only after PHOTO_RECOVERY_INCOMPLETE, never for a wrong passphrase', () => {
  const source = fs.readFileSync(path.join(root, 'app/collection-store.js'), 'utf8');
  assert.match(source, /anyway\.hidden = error\?\.code !== 'PHOTO_RECOVERY_INCOMPLETE'/);
  assert.match(source, /unlock\(input\.value, \{ allowIncompletePhotoRecovery: true \}\)/);
  assert.match(source, /anyway\.hidden = true;/);
});
