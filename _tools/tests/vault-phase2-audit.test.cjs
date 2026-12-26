'use strict';
// Phase 2 (Vault UX, usability, accessibility and backup/Wishlist/archive flows) regression tests for the
// Dec 26, 2026 independent audit and Section 18 report: change passphrase UI, Wishlist to Collection move,
// Archive/Unarchive with active vs archived counts, startup recovery escape hatch, orphan photo copy cleanup,
// Permanent Erase IndexedDB cleanup, staged import journal persistence, status indicators, onboarding, SW v47.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {pathToFileURL} = require('node:url');
const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const load = file => import(pathToFileURL(path.join(root, file)).href);

class MemoryStorage {
  constructor() { this.m = new Map(); this.failOn = null; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) {
    if (this.failOn && this.failOn(String(k), String(v))) throw new Error('QuotaExceededError');
    this.m.set(String(k), String(v));
  }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
}

globalThis.createImageBitmap = async () => ({width: 4, height: 4, close() {}});
globalThis.document = {createElement: () => ({width: 0, height: 0, getContext: () => ({fillRect() {}, drawImage() {}}), toBlob: cb => cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], {type: 'image/jpeg'}))})};

const WISHLIST = 'mrtictoctalk:app-wishlist:v1';
const PREFS = 'mrtictoctalk:app-prefs:v1';
const PASS = 'correct horse battery';

function installJournalIndexedDB() {
  const databases = new Map();
  globalThis.indexedDB = {
    open(name) {
      const request = {};
      setTimeout(() => {
        let db = databases.get(name);
        const fresh = !db;
        if (!db) { db = {stores: new Map()}; databases.set(name, db); }
        request.result = {
          objectStoreNames: {contains: n => db.stores.has(n)},
          createObjectStore(n) { db.stores.set(n, new Map()); },
          close() {},
          transaction(n) {
            const map = db.stores.get(n);
            const tx = {};
            tx.objectStore = () => ({
              put(value, key) { map.set(key, value); },
              get(key) { return {result: map.get(key)}; },
              delete(key) { map.delete(key); }
            });
            setTimeout(() => tx.oncomplete?.(), 1);
            return tx;
          }
        };
        if (fresh) request.onupgradeneeded?.();
        request.onsuccess?.();
      }, 0);
      return request;
    }
  };
  return databases;
}
const journalCopies = databases => databases.get('mrtictoctalk-vault-import-photos')?.stores.get('copies')?.size ?? 0;

async function fixture() {
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const db = shared.openCollection(storage);
  const photos = {out: {}};
  const latestPhotos = async () => ({
    exportAll: async () => ({...photos.out}),
    set: async (id, rec) => {
      if (rec?.full && typeof rec.full.arrayBuffer === 'function') {
        const bytes = new Uint8Array(await rec.full.arrayBuffer());
        photos.out[id] = 'data:image/jpeg;base64,' + Buffer.from(bytes).toString('base64');
      } else photos.out[id] = 'photo-' + id;
    },
    remove: async id => { delete photos.out[id]; }
  });
  return {storage, db, backup, shared, latestPhotos, photos};
}

async function addWatch(ctx, item, vault) {
  let state = await ctx.db.add(item, ctx.db.load().revision);
  const watch = state.watches[state.watches.length - 1];
  if (vault) state = await ctx.db.update(ctx.shared.vaultEdit(vault, watch), state.revision);
  return ctx.db.load().watches.find(w => w.id === watch.id);
}

// ---------- Change passphrase ----------

async function encryptedStore() {
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  const store = await load('app/collection-store.js');
  store._debug.reset(storage);
  store.install(storage);
  storage.setItem('mrtictoctalk:collection:v1', JSON.stringify({format: 'mrtictoctalk.collection', version: 1, revision: 'r1', watches: [], conflicts: [], held: []}));
  storage.setItem(WISHLIST, JSON.stringify([{id: 'wish1', brand: 'Tudor', model: 'Black Bay', reference: '', target: null}]));
  await store.enableEncryption(PASS);
  await store.flush();
  return {storage, store};
}

test('change passphrase UI is offered in Vault security settings with current, new and confirm fields', () => {
  const source = read('app/collection-store.js');
  assert.match(source, /Change passphrase/);
  for (const id of ['vault-current-passphrase', 'vault-new-passphrase', 'vault-new-passphrase-confirm']) {
    assert.ok(source.includes("'" + id + "'"), id);
  }
  assert.match(source, /await changePassphrase\(curPass\.value, newPass\.value\)/);
  assert.match(source, /changeBox\.hidden = s\.mode !== 'unlocked'/);
});

test('change passphrase validation rejects missing, short, mismatched and unchanged passphrases', async () => {
  const {validatePassphraseChange} = await load('app/vault-organize.mjs');
  assert.match(validatePassphraseChange({current: '', next: 'new passphrase', confirm: 'new passphrase'}), /current passphrase/);
  assert.match(validatePassphraseChange({current: PASS, next: 'short', confirm: 'short'}), /at least 8/);
  assert.match(validatePassphraseChange({current: PASS, next: 'new passphrase', confirm: 'other passphrase'}), /did not match/);
  assert.match(validatePassphraseChange({current: PASS, next: PASS, confirm: PASS}), /different/);
  assert.equal(validatePassphraseChange({current: PASS, next: 'new passphrase', confirm: 'new passphrase'}), '');
});

test('change passphrase succeeds and only the new passphrase opens the Vault with all data intact', async () => {
  const {storage, store} = await encryptedStore();
  await store.changePassphrase(PASS, 'a brand new passphrase');
  await store.verifyPersisted();
  await store.lock();
  await assert.rejects(store.unlock(PASS), /Wrong passphrase/);
  await store.unlock('a brand new passphrase');
  assert.equal(JSON.parse(storage.getItem(WISHLIST))[0].id, 'wish1');
  assert.ok(!storage.getItem(store.SEALED_KEY).includes('wish1'), 'stored Vault stays encrypted');
});

test('wrong current passphrase leaves the passphrase and all data unchanged', async () => {
  const {storage, store} = await encryptedStore();
  const before = storage.getItem(store.SEALED_KEY);
  await assert.rejects(store.changePassphrase('not the passphrase', 'a brand new passphrase'), /Wrong passphrase/);
  assert.equal(storage.getItem(store.SEALED_KEY), before);
  await store.lock();
  await store.unlock(PASS);
  assert.equal(JSON.parse(storage.getItem(WISHLIST))[0].id, 'wish1');
});

test('change passphrase rolls back when the new encrypted Vault cannot be saved', async () => {
  const {storage, store} = await encryptedStore();
  const before = storage.getItem(store.SEALED_KEY);
  storage.failOn = key => key === store.SEALED_KEY;
  await assert.rejects(store.changePassphrase(PASS, 'a brand new passphrase'), /unchanged/);
  storage.failOn = null;
  assert.equal(storage.getItem(store.SEALED_KEY), before);
  await store.lock();
  await assert.rejects(store.unlock('a brand new passphrase'), /Wrong passphrase/);
  await store.unlock(PASS);
  assert.equal(JSON.parse(storage.getItem(WISHLIST))[0].id, 'wish1');
});

// ---------- Wishlist to Collection ----------

test('Move to Collection is offered on Wishlist cards and in the Wishlist editor', () => {
  assert.match(read('app/wishlist-view.js'), /Move to Collection/);
  assert.match(read('app/wishlist-view.js'), /moveToCollection/);
  assert.match(read('app/index.html'), /id="move-wanted"[^>]*>Move to Collection/);
  assert.match(read('app/app.js'), /openValue\(saved, true\)/);
});

test('moving a Wishlist watch adds it to the collection with its details and removes it from the Wishlist', async () => {
  const ctx = await fixture();
  const {moveWishlistToCollection} = await load('app/vault-organize.mjs');
  const {openWishlist} = await load('app/wishlist.mjs');
  const wish = {id: 'wish1', brand: 'Tudor', model: 'Black Bay 58', reference: 'M79030N', target: 300000, catalogue_id: 'tudor-79030n'};
  ctx.storage.setItem(WISHLIST, JSON.stringify([wish, {id: 'wish2', brand: 'Omega', model: 'Speedmaster', reference: '', target: null}]));
  const result = await moveWishlistToCollection({wish, db: ctx.db, wishlist: openWishlist()});
  assert.equal(result.cancelled, false);
  const watches = ctx.db.load().watches;
  assert.equal(watches.length, 1);
  assert.equal(watches[0].brand, 'Tudor');
  assert.equal(watches[0].model, 'Black Bay 58');
  assert.equal(watches[0].reference, 'M79030N');
  assert.equal(watches[0].catalogue_id, 'tudor-79030n');
  assert.deepEqual(JSON.parse(ctx.storage.getItem(WISHLIST)).map(w => w.id), ['wish2']);
});

test('a failed Wishlist removal during a move rolls the new collection record back', async () => {
  const ctx = await fixture();
  const {moveWishlistToCollection} = await load('app/vault-organize.mjs');
  await addWatch(ctx, {brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'});
  const wish = {id: 'wish1', brand: 'Omega', model: 'Speedmaster', reference: '', target: null};
  const wishlist = {remove: async () => { throw Error('Wishlist write failed'); }};
  await assert.rejects(moveWishlistToCollection({wish, db: ctx.db, wishlist}), /Nothing was changed/);
  assert.equal(ctx.db.load().watches.length, 1);
});

test('moving a duplicate asks first and cancelling changes nothing', async () => {
  const ctx = await fixture();
  const {moveWishlistToCollection} = await load('app/vault-organize.mjs');
  const {openWishlist} = await load('app/wishlist.mjs');
  await addWatch(ctx, {brand: 'Omega', model: 'Speedmaster', reference: '310.30'});
  const wish = {id: 'wish1', brand: 'Omega', model: 'Speedmaster', reference: '310.30', target: null};
  ctx.storage.setItem(WISHLIST, JSON.stringify([wish]));
  const result = await moveWishlistToCollection({wish, db: ctx.db, wishlist: openWishlist(), confirmDuplicate: () => false});
  assert.equal(result.cancelled, true);
  assert.equal(ctx.db.load().watches.length, 1);
  assert.equal(JSON.parse(ctx.storage.getItem(WISHLIST)).length, 1);
});

// ---------- Archive / Unarchive ----------

test('archive and unarchive keep records and separate archived watches from active counts and values', async () => {
  const org = await load('app/vault-organize.mjs');
  const watches = [{id: 'a', purchase: 100000}, {id: 'b', estimate: 200000}, {id: 'c'}];
  let archive = org.archiveWatch({}, 'b', {reason: 'sold', archived_on: '2026-12-26'});
  let split = org.splitArchive(watches, archive);
  assert.deepEqual(split.active.map(w => w.id), ['a', 'c']);
  assert.deepEqual(split.archived.map(w => w.id), ['b']);
  assert.equal(archive.b.reason, 'sold');
  archive = org.unarchiveWatch(archive, 'b');
  split = org.splitArchive(watches, archive);
  assert.equal(split.active.length, 3);
  assert.equal(split.archived.length, 0);
  assert.deepEqual(org.readArchive({archived: {'bad id!': {}, ok: {reason: 'weird'}}}), {ok: {reason: 'other', archived_on: ''}});
  assert.deepEqual(Object.keys(org.pruneArchive({a: {}, gone: {}}, watches)), ['a']);
});

test('archive state is stored in preferences so watch records and backups keep their shape', () => {
  const app = read('app/app.js');
  assert.match(app, /current\.archived = next/);
  assert.match(app, /function activeWatches\(\)/);
  assert.match(read('app/index.html'), /id="show-archived"/);
  assert.match(app, /'Unarchive'/);
  assert.match(app, /'Archive'/);
  assert.match(read('app/backup.js'), /prefs: readLocal\(PREFS, \{\}\)/);
});

test('value breakdown separates purchase cost, estimates, verified prices and service expenses with counts', async () => {
  const {valueCategories} = await load('app/vault-organize.mjs');
  const prices = {forWatch: watch => watch.id === 'b' ? {value: {cents: 500000}} : null};
  const data = valueCategories([
    {id: 'a', purchase: 100000, estimate: 150000, vault: {services: [{cost: 20000}]}},
    {id: 'b', purchase: 300000},
    {id: 'c'}
  ], prices);
  assert.deepEqual(data.purchase, {cents: 400000n, count: 2});
  assert.deepEqual(data.estimate, {cents: 150000n, count: 1});
  assert.deepEqual(data.retail, {cents: 500000n, count: 1});
  assert.deepEqual(data.service, {cents: 20000n, count: 1});
  assert.deepEqual(data.gain, {cents: 250000n, count: 2});
});

// ---------- Startup recovery polish ----------

test('a damaged startup recovery journal is reported and keeps its photo recovery copy', async () => {
  const databases = installJournalIndexedDB();
  const ctx = await fixture();
  const id = (await addWatch(ctx, {brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'})).id;
  ctx.photos.out[id] = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
  await ctx.backup.captureVaultSnapshot(ctx.latestPhotos);
  assert.equal(journalCopies(databases), 1);
  ctx.storage.setItem(ctx.backup.IMPORT_JOURNAL_KEY, '{not json');
  assert.equal(ctx.backup.importJournalState(), 'corrupt');
  await assert.rejects(ctx.backup.recoverInterruptedImport(ctx.latestPhotos), /damaged/);
  assert.equal(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), '{not json');
  assert.equal(journalCopies(databases), 1, 'photo recovery copy kept for the damaged journal');
  assert.equal(ctx.db.load().watches.length, 1);
  delete globalThis.indexedDB;
});

test('startup recovery failure shows an escape hatch with export and confirmed discard', () => {
  const app = read('app/app.js');
  assert.match(app, /function showRecoveryProblem/);
  assert.match(app, /Export current Vault data \(unencrypted\)/);
  assert.match(app, /Discard broken recovery record/);
  assert.match(app, /window\.confirm\('Discard the broken recovery record\?/);
  assert.match(app, /showRecoveryProblem\('An earlier import did not finish/);
});

test('discarding the broken journal removes it and its photo copies without changing current records', async () => {
  const databases = installJournalIndexedDB();
  const ctx = await fixture();
  const id = (await addWatch(ctx, {brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'})).id;
  ctx.photos.out[id] = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
  await ctx.backup.captureVaultSnapshot(ctx.latestPhotos);
  ctx.storage.setItem(ctx.backup.IMPORT_JOURNAL_KEY, '{not json');
  await ctx.backup.discardImportJournal();
  assert.equal(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(journalCopies(databases), 0);
  assert.equal(ctx.db.load().watches.length, 1);
  assert.equal(ctx.backup.importJournalState(), 'none');
  delete globalThis.indexedDB;
});

test('orphaned photo recovery copies are removed on a clean startup when no journal exists', async () => {
  const databases = installJournalIndexedDB();
  const ctx = await fixture();
  const id = (await addWatch(ctx, {brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'})).id;
  ctx.photos.out[id] = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
  await ctx.backup.captureVaultSnapshot(ctx.latestPhotos);
  assert.equal(journalCopies(databases), 1);
  assert.equal(await ctx.backup.cleanupOrphanPhotoCopies(), true);
  assert.equal(journalCopies(databases), 0);
  // With an active journal the copy is kept.
  const snapshot = await ctx.backup.captureVaultSnapshot(ctx.latestPhotos);
  ctx.storage.setItem(ctx.backup.IMPORT_JOURNAL_KEY, JSON.stringify(snapshot));
  assert.equal(await ctx.backup.cleanupOrphanPhotoCopies(), false);
  assert.equal(journalCopies(databases), 1);
  assert.match(read('app/app.js'), /cleanupOrphanPhotoCopies/);
  delete globalThis.indexedDB;
});

test('Permanent Erase deletes the import photo recovery database even when databases() is unavailable', () => {
  const erase = read('app/erase.js');
  assert.match(erase, /const PHOTO_JOURNAL_DB = 'mrtictoctalk-vault-import-photos';/);
  assert.match(erase, /new Set\(\[PHOTO_DB, PHOTO_JOURNAL_DB, \.\.\.KNOWN_LOCK_DBS\]\)/);
});

test('a failed encrypted save right after writing the import journal stops the import before anything changes', async () => {
  const ctx = await fixture();
  await addWatch(ctx, {brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'});
  const before = ctx.storage.getItem('mrtictoctalk:collection:v1');
  const store = await load('app/collection-store.js');
  store._debug.reset(ctx.storage);
  store.install(ctx.storage);
  await store.enableEncryption(PASS);
  await store.flush();
  // Make the encrypted commit fail once the journal has been written.
  const sealedKey = store.SEALED_KEY;
  // Fail every encrypted commit from here on, including the one that persists the new journal.
  ctx.storage.failOn = key => key === sealedKey || key === store.STAGING_KEY;
  let ran = false;
  await assert.rejects(ctx.backup.stagedImport(ctx.latestPhotos, async () => { ran = true; }), /Cannot save a recovery copy before importing/);
  ctx.storage.failOn = null;
  assert.equal(ran, false, 'import work never started');
  assert.equal(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(ctx.db.load().watches.length, 1);
  void before;
  assert.doesNotMatch(read('app/backup.js'), /Journal is retried with the next commit/);
});

// ---------- Status, onboarding, accessibility, isolation ----------

test('Vault status shows encryption, backup date and storage use, and onboarding explains local storage and encryption', async () => {
  const {backupStatusText, storageText} = await load('app/vault-organize.mjs');
  assert.match(backupStatusText('2026-12-20', 3), /Last complete backup: 2026-12-20/);
  assert.match(backupStatusText('', 3), /No complete backup recorded yet/);
  assert.match(storageText({usage: 2.5 * 1024 * 1024, quota: 100 * 1024 * 1024}), /2\.5 MB of about 100 MB/);
  assert.match(storageText(null), /not available/);
  const app = read('app/app.js');
  assert.match(app, /Encryption: off/);
  assert.match(app, /turn on passphrase protection under More, Settings/);
  assert.match(app, /saved only in this browser on this device/);
});

test('new Phase 2 controls are native buttons or labelled fields and status text uses live regions', () => {
  const app = read('app/app.js');
  assert.match(app, /dialog\.setAttribute\('aria-labelledby', 'archive-title'\)/);
  assert.match(app, /label\.htmlFor = 'archive-reason'/);
  assert.match(app, /box\.setAttribute\('role', 'alert'\)/);
  assert.match(read('app/index.html'), /id="show-archived" type="button" aria-pressed="false"/);
  assert.match(read('app/wishlist-view.js'), /move\.setAttribute\('aria-label', 'Move '/);
});

test('Phase 1 sharing and export privacy defaults are unchanged', () => {
  const html = read('app/index.html');
  assert.match(html, /<input type="checkbox" id="include-values" autocomplete="off"> Include collection value/);
  assert.doesNotMatch(html, /id="include-values"[^>]*checked/);
  assert.match(html, /Export Encrypted Full Vault Backup|encrypted Full Vault backup/);
});

test('inline CSS and boot JS stay byte identical, CSP hashes match, SW is v47 and precaches the Phase 2 module', () => {
  const layout = read('_layouts/vault-app.html');
  assert.ok(layout.includes('<script type="module">' + read('app/boot-app.js') + '<\/script>'));
  assert.ok(layout.includes('<style>' + read('app/app.css') + '</style>'));
  const boot = /<script type="module">([\s\S]*?)<\/script>/.exec(layout)[1];
  const css = /<style>([\s\S]*?)<\/style>/.exec(layout)[1];
  const hash = text => crypto.createHash('sha256').update(text).digest('base64');
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(layout)[1];
  assert.ok(csp.includes("'sha256-" + hash(boot) + "'"));
  assert.ok(csp.includes("'sha256-" + hash(css) + "'"));
  assert.equal(hash(boot), 'aYQAnIyQU1m7ODzzMXQ7P0oFUFSqiDYcVPQnIWaVsmk=');
  assert.equal(hash(css), 'tP1VGahCc+gmxVA+xmi4uGEtreLDlOOHpqeoXuvp1aI=');
  assert.match(read('app/sw.js'), /const VERSION = 47;/);
  assert.match(read('app/sw.js'), /'\/app\/vault-organize\.mjs'/);
});

test('Phase 2 app files add no analytics or third-party requests and no personal name', () => {
  for (const file of ['app/vault-organize.mjs', 'app/app.js', 'app/wishlist-view.js', 'app/backup.js']) {
    const source = read(file);
    assert.doesNotMatch(source, /googletagmanager|google-analytics|gtag\(/);
    assert.doesNotMatch(source, /Camacho/i);
  }
});
