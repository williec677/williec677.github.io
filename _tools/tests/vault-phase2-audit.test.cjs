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
  const backup = read('app/backup.js');
  assert.match(backup, /values\.set\(key, localStorage\.getItem\(key\)\)/);
  assert.match(backup, /prefs: source\.read\(PREFS, \{\}\)/);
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
  assert.match(backupStatusText('2026-12-20', 3), /Last complete Vault backup: 2026-12-20/);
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

test('inline CSS and boot JS stay byte identical, CSP hashes match, SW is v53 and precaches the Phase 2 module', () => {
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
  assert.match(read('app/sw.js'), /const VERSION = 53;/);
  assert.match(read('app/sw.js'), /'\/app\/vault-organize\.mjs'/);
});

test('Phase 2 app files add no analytics or third-party requests and no personal name', () => {
  for (const file of ['app/vault-organize.mjs', 'app/app.js', 'app/wishlist-view.js', 'app/backup.js']) {
    const source = read(file);
    assert.doesNotMatch(source, /googletagmanager|google-analytics|gtag\(/);
    assert.doesNotMatch(source, /Camacho/i);
  }
});

// ---------- SW v46 hotfix: standard JSON import crash and merge verification ----------

const portfolioBackup = watches => JSON.stringify({
  format: 'mrtictoctalk.collection', version: 1, exported_on: '2026-12-20', watches, conflicts: [], held: [],
  binders: {binders: [{id: 'b1', name: 'Divers', created: '2026-12-01'}], assign: {}},
  value_history: [{date: '2026-12-01', total_cents: 100000, count: 1}]
});

// Mirrors importCollection() in app/backup.js: the same staged import work, including portfolio restore.
async function standardJsonImport(ctx, raw, action) {
  const {splitBackup} = await load('assets/js/vault-wear-log.js');
  const {restorePortfolio} = await load('app/portfolio.mjs');
  const {main, extras, portfolio} = splitBackup(raw);
  const incoming = ctx.shared.parseBackup(main);
  const current = ctx.db.load();
  const {result} = await ctx.backup.stagedImport(ctx.latestPhotos, async () => {
    const done = await ctx.db.restore(incoming, action, current.revision);
    if (portfolio) restorePortfolio(portfolio, done.watches);
    return done;
  });
  return result;
}

test('standard JSON import restores the portfolio from the restored state, not an unassigned outer variable', () => {
  const source = read('app/backup.js');
  assert.match(source, /if \(portfolio\) restorePortfolio\(portfolio, done\.watches, storage\);/);
  assert.doesNotMatch(source, /restorePortfolio\(portfolio, restored\.watches(?:, storage)?\);[\s\S]{0,80}return done;/);
});

for (const [label, seed, action] of [
  ['clean device', [], 'merge'],
  ['replace', ['Seiko'], 'replace'],
  ['merge identical watches', ['Rolex'], 'merge'],
  ['merge into different existing watches', ['Seiko'], 'merge'],
  ['conflicting merge', ['Rolex'], 'merge']
]) {
  test('standard JSON backup import succeeds: ' + label, async () => {
    const ctx = await fixture();
    const rolex = (await addWatch(ctx, {brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'}, label === 'conflicting merge' ? {notes: 'backup note'} : undefined));
    const omega = await addWatch(ctx, {brand: 'Omega', model: 'Speedmaster', reference: '310.30'});
    const file = portfolioBackup(ctx.db.load().watches.map(w => ({...w})));
    const target = await fixture();
    for (const brand of seed) {
      const saved = await addWatch(target, {brand, model: brand === 'Rolex' ? 'Sea-Dweller' : '5 Sports', reference: brand === 'Rolex' ? '126600' : 'SRPD55'});
      if (label === 'conflicting merge') {
        // Same ID as the backup record, different notes: saved details must win.
        const state = target.db.load();
        await target.db.restore({watches: [{...rolex, notes: 'saved note'}], conflicts: [], held: []}, 'replace', state.revision);
      }
      void saved;
    }
    const beforeIds = target.db.load().watches.map(w => w.id);
    await standardJsonImport(target, file, action);
    const after = target.db.load();
    assert.equal(after.error, undefined);
    const ids = new Set(after.watches.map(w => w.id));
    if (action === 'replace' || !seed.length) {
      assert.deepEqual([...ids].sort(), [rolex.id, omega.id].sort());
    } else {
      for (const id of [rolex.id, omega.id]) assert.ok(ids.has(id), 'incoming watch restored');
      if (seed[0] === 'Seiko') for (const id of beforeIds) assert.ok(ids.has(id), 'existing different watch kept');
    }
    if (label === 'conflicting merge') assert.equal(after.watches.find(w => w.id === rolex.id).notes, 'saved note');
    assert.equal(target.storage.getItem(target.backup.IMPORT_JOURNAL_KEY), null);
  });
}

async function bundleImportVerified(ctx, bundle) {
  const before = await ctx.backup.buildBundle({db: ctx.db, latestPhotos: ctx.latestPhotos});
  const mode = ctx.backup.vaultIsEmpty(before) ? 'empty' : 'merge';
  let verified;
  const staged = await ctx.backup.stagedImport(ctx.latestPhotos, () => ctx.backup.importBundle(bundle, {db: ctx.db, latestPhotos: ctx.latestPhotos}), async restoredCounts => {
    const after = await ctx.backup.buildBundle({db: ctx.db, latestPhotos: ctx.latestPhotos});
    const expected = mode === 'merge' ? ctx.backup.expectedMergedCounts(before, bundle) : (bundle.counts ?? ctx.backup.countBundle(bundle));
    const counts = ctx.backup.compareCounts(expected, restoredCounts);
    const records = ctx.backup.verifyRecords({bundle, before, after, mode});
    verified = {mode, counts: counts.status, records: records.status, bad: counts.rows.filter(r => r.status !== 'PASS').map(r => r.key)};
    return {status: counts.status === 'PASS' && records.status === 'PASS' ? 'PASS' : 'MISMATCH'};
  });
  return {verified, staged};
}

async function encryptedSource() {
  const src = await fixture();
  await addWatch(src, {brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'}, {purchase: 1200000});
  await addWatch(src, {brand: 'Omega', model: 'Speedmaster', reference: '310.30'});
  src.storage.setItem(WISHLIST, JSON.stringify([{id: 'wish1', brand: 'Tudor', model: 'Black Bay', reference: '', target: 350000}]));
  const bundle = JSON.parse(JSON.stringify(await src.backup.buildBundle({db: src.db, latestPhotos: src.latestPhotos})));
  const crypto = await load('app/crypto.mjs');
  const encrypted = await crypto.encryptBackup(JSON.stringify(bundle), 'backup passphrase');
  return {bundle, decrypted: JSON.parse(await crypto.decryptBackup(encrypted, 'backup passphrase')), watches: src.db.load().watches};
}

for (const [label, seed] of [
  ['clean device', 'none'],
  ['merge identical watches', 'identical'],
  ['merge into different existing watches', 'different'],
  ['non-empty wishlist in encrypted backup', 'wishlist']
]) {
  test('encrypted backup import verifies and keeps records: ' + label, async () => {
    const {bundle, decrypted, watches} = await encryptedSource();
    assert.equal(decrypted.wishlist.length, 1, 'encrypted backup carries the Wishlist');
    const ctx = await fixture();
    if (seed === 'identical') await ctx.backup.importBundle(bundle, {db: ctx.db, latestPhotos: ctx.latestPhotos});
    if (seed === 'different' || seed === 'wishlist') await addWatch(ctx, {brand: 'Seiko', model: '5 Sports', reference: 'SRPD55'});
    if (seed === 'wishlist') ctx.storage.setItem(WISHLIST, JSON.stringify([{id: 'wish-local', brand: 'Seiko', model: 'Alpinist', reference: '', target: null}]));
    const {verified} = await bundleImportVerified(ctx, decrypted);
    assert.equal(verified.records, 'PASS');
    assert.equal(verified.counts, 'PASS', 'counts ' + verified.bad.join(','));
    const ids = new Set(ctx.db.load().watches.map(w => w.id));
    for (const w of watches) assert.ok(ids.has(w.id));
    if (seed === 'different' || seed === 'wishlist') assert.equal(ids.size, 3);
    const wishes = JSON.parse(ctx.storage.getItem(WISHLIST) ?? '[]').map(w => w.id).sort();
    assert.deepEqual(wishes, seed === 'wishlist' ? ['wish-local', 'wish1'] : ['wish1']);
  });
}

test('encrypted backup replace into a clean Vault matches the backup exactly, and a real mismatch still fails verification', async () => {
  const {decrypted, watches} = await encryptedSource();
  const ctx = await fixture();
  const {verified} = await bundleImportVerified(ctx, decrypted);
  assert.equal(verified.mode, 'empty');
  assert.equal(verified.counts, 'PASS');
  assert.equal(ctx.db.load().watches.length, watches.length);
  // Losing an imported record is still caught.
  const after = await ctx.backup.buildBundle({db: ctx.db, latestPhotos: ctx.latestPhotos});
  after.collection.watches = after.collection.watches.slice(1);
  const records = ctx.backup.verifyRecords({bundle: decrypted, before: {collection: {watches: []}}, after, mode: 'empty'});
  assert.equal(records.status, 'MISMATCH');
  assert.match(read('app/backup.js'), /mode === 'merge' \? expectedMergedCounts\(before, bundle\) : original/);
});

test('standard JSON backups are verified against the expected merged state in merge mode and the backup in replace mode', async () => {
  const {expectedMergedCounts, countBundle} = await (async () => ({...(await load('app/backup.js'))}))();
  const before = {collection: {watches: [{id: 'local1', brand: 'Seiko', model: '5 Sports'}]}, wishlist: []};
  const bundle = {collection: {watches: [{id: 'in1', brand: 'Rolex', model: 'Sea-Dweller'}, {id: 'in2', brand: 'Omega', model: 'Speedmaster'}]}, wishlist: [{id: 'wish1'}]};
  assert.equal(expectedMergedCounts(before, bundle).watch_records, 3);
  assert.equal(expectedMergedCounts(before, bundle).wishlist, 1);
  assert.equal(countBundle(bundle).watch_records, 2);
  const same = {collection: {watches: [{id: 'in1'}, {id: 'in2'}]}, wishlist: []};
  assert.equal(expectedMergedCounts(same, bundle).watch_records, 2);
});

// ---------- ChatGPT P1: Wishlist move rollback failure must be reported ----------

test('Wishlist move reports success of rollback with Nothing was changed when only the Wishlist removal fails', async () => {
  const ctx = await fixture();
  const {moveWishlistToCollection} = await load('app/vault-organize.mjs');
  const wish = {id: 'wish1', brand: 'Omega', model: 'Speedmaster', reference: '', target: null};
  await assert.rejects(moveWishlistToCollection({wish, db: ctx.db, wishlist: {remove: async () => { throw Error('Wishlist write failed'); }}}), error => {
    assert.match(error.message, /Nothing was changed/);
    assert.notEqual(error.rollbackFailed, true);
    return true;
  });
  assert.equal(ctx.db.load().watches.length, 0);
});

for (const [label, breakRollback] of [
  ['rollback delete throws', db => ({...db, remove: async () => { throw Error('Collection write failed'); }})],
  ['rollback delete silently leaves the record', db => ({...db, remove: async () => db.load()})],
  ['collection cannot be read during rollback', db => {
    let reads = 0;
    return {...db, load: () => { reads++; return reads > 1 ? {error: 'Collection unreadable', watches: []} : db.load(); }, remove: async () => { throw Error('Collection write failed'); }};
  }]
]) {
  test('Wishlist move reports rollback failure explicitly when Wishlist removal and rollback both fail: ' + label, async () => {
    const ctx = await fixture();
    const {moveWishlistToCollection} = await load('app/vault-organize.mjs');
    const wish = {id: 'wish1', brand: 'Tudor', model: 'Black Bay 58', reference: 'M79030N', target: null};
    let caught;
    try {
      await moveWishlistToCollection({wish, db: breakRollback(ctx.db), wishlist: {remove: async () => { throw Error('Wishlist write failed'); }}});
    } catch (error) { caught = error; }
    assert.ok(caught, 'the move fails');
    assert.equal(caught.rollbackFailed, true, 'rollback failure is detected');
    assert.doesNotMatch(caught.message, /Nothing was changed/);
    assert.match(caught.message, /added to your Collection/);
    assert.match(caught.message, /could not be rolled back/);
    assert.equal(caught.wishlistError, 'Wishlist write failed');
    assert.ok(caught.rollbackError);
    assert.ok(caught.addedId, 'added record id preserved for recovery');
    assert.equal(caught.addedWatch.id, caught.addedId);
    assert.equal(caught.addedWatch.model, 'Black Bay 58');
    assert.ok(ctx.db.load().watches.some(w => w.id === caught.addedId), 'the added record is still recoverable in the collection');
  });
}

test('the Wishlist move caller refreshes the view when rollback failed', () => {
  assert.match(read('app/app.js'), /if \(error\?\.rollbackFailed\)/);
});

test('Permanent Erase clears archive state because it is stored in app preferences, which erase removes', async () => {
  const erase = await load('app/erase.js');
  assert.ok(erase.KNOWN_KEYS.includes('mrtictoctalk:app-prefs:v1'));
  assert.equal(erase.isVaultKey('mrtictoctalk:app-prefs:v1'), true);
  assert.match(read('app/app.js'), /current\.archived = next/);
});
