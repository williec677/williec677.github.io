'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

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

globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const JPEG_DATA_URL = 'data:image/jpeg;base64,' + Buffer.from(JPEG_BYTES).toString('base64');

function installMockCanvasDocument() {
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toBlob: cb => cb(new Blob([JPEG_BYTES], { type: 'image/jpeg' }))
    })
  };
}
installMockCanvasDocument();

const PREFS = 'mrtictoctalk:app-prefs:v1';
const PASS = 'correct horse battery staple';

function installJournalIndexedDB() {
  const databases = new Map();
  globalThis.indexedDB = {
    open(name) {
      const request = {};
      setTimeout(() => {
        let db = databases.get(name);
        const fresh = !db;
        if (!db) { db = { stores: new Map() }; databases.set(name, db); }
        request.result = {
          objectStoreNames: { contains: n => db.stores.has(n) },
          createObjectStore(n) { db.stores.set(n, new Map()); },
          close() {},
          transaction(n) {
            const map = db.stores.get(n);
            const tx = {};
            tx.objectStore = () => ({
              put(value, key) { map.set(key, value); },
              get(key) { return { result: map.get(key) }; },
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
    },
    deleteDatabase(name) {
      const req = {};
      setTimeout(() => { databases.delete(name); req.onsuccess?.(); }, 0);
      return req;
    }
  };
  return databases;
}

async function fixture() {
  installMockCanvasDocument();
  installJournalIndexedDB();
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const organize = await load('app/vault-organize.mjs');
  const cryptoMod = await load('app/crypto.mjs');
  const db = shared.openCollection(storage);
  const photos = { out: {} };
  const latestPhotos = async () => ({
    exportAll: async () => ({ ...photos.out }),
    set: async (id, rec) => {
      if (rec?.full && typeof rec.full.arrayBuffer === 'function') {
        const bytes = new Uint8Array(await rec.full.arrayBuffer());
        photos.out[id] = 'data:image/jpeg;base64,' + Buffer.from(bytes).toString('base64');
      } else {
        photos.out[id] = JPEG_DATA_URL;
      }
    },
    remove: async id => { delete photos.out[id]; }
  });
  return { storage, db, backup, organize, cryptoMod, shared, latestPhotos, photos };
}

async function addWatch(ctx, item, vault) {
  let state = await ctx.db.add(item, ctx.db.load().revision);
  const watch = state.watches[state.watches.length - 1];
  if (vault) state = await ctx.db.update(ctx.shared.vaultEdit(vault, watch), state.revision);
  return ctx.db.load().watches.find(w => w.id === watch.id);
}

function setArchive(ctx, map) {
  const cur = JSON.parse(ctx.storage.getItem(PREFS) || '{}');
  cur.archived = map;
  ctx.storage.setItem(PREFS, JSON.stringify(cur));
}

function getArchive(ctx) {
  return ctx.organize.readArchive(JSON.parse(ctx.storage.getItem(PREFS) || '{}'));
}

const raw = read('_tools/tests/fixtures/pre-pr-217/vault.json');
const encrypted = read('_tools/tests/fixtures/pre-pr-217/vault.cvault');
const historical = () => JSON.parse(raw);
const id = historical().collection.watches[1].id;
const archived = { status: 'archived', at: '2026-12-01T10:00:00.000Z', ...historical().prefs.archived[id] };
const active = { status: 'active', at: '2026-12-02T10:00:00.000Z' };

async function runVerifiedImport(ctx, bundle) {
  const before = await ctx.backup.buildBundle(ctx);
  const verified = await ctx.backup.restoreVerifiedBundle(bundle, before, ctx);
  assert.equal(verified.status, 'PASS');
  assert.equal(verified.records.status, 'PASS');
  return { verified, after: await ctx.backup.buildBundle(ctx) };
}

function mockDOM() {
  const elements = [];
  function createElement(tag) {
    const el = { tag, children: [], append(...nodes) { this.children.push(...nodes); },
      setAttribute(key, value) { this[key] = value; }, addEventListener(key, fn) { this[key + 'Handler'] = fn; },
      replaceChildren() { this.children = []; }, replaceWith() {}, focus() {}, remove() {}, click() {},
      close() { this.closeHandler(); } };
    elements.push(el);
    return el;
  }
  const get = id => elements.find(el => el.id === id);
  globalThis.document = { createElement, body: createElement('body'), getElementById: get };
  return { elements, get, text: () => elements.map(el => el.textContent).join('\n') };
}

for (const [num, sealed, merge] of [['01', false, false], ['02', true, false], ['03', false, true], ['04', true, true]]) {
  test('TEST ' + num + ': pre-PR-217 ' + (sealed ? 'encrypted' : 'plain') + (merge ? ' populated merge' : ' empty restore'), async () => {
    const ctx = await fixture();
    const saved = merge && await addWatch(ctx, { brand: 'Casio', model: 'Digital', reference: 'F91' });
    const bundle = ctx.backup.readBundle(sealed ? await ctx.cryptoMod.decryptBackup(encrypted, PASS) : raw);
    assert.deepEqual(bundle, historical());
    assert.equal(Object.keys(bundle.counts).length, 17);
    const { verified, after } = await runVerifiedImport(ctx, bundle);
    assert.equal(verified.mode, merge ? 'merge' : 'empty');
    assert.deepEqual(verified.derivedKeys, ctx.backup.ACTIVE_COUNT_KEYS);
    assert.equal(after.counts.watch_records, merge ? 3 : 2);
    if (merge) assert.deepEqual(after.collection.watches.find(w => w.id === saved.id), saved);
    assert.deepEqual(getArchive(ctx), bundle.prefs.archived);
    assert.equal(after.counts.active_purchase_total_cents, 1100000);
    const dom = mockDOM();
    ctx.backup.renderReport(document.body, verified);
    assert.match(dom.text(), /Backup format version 1 \(older format\)/);
    assert.match(dom.text(), /Older backup format: 4 verification totals/);
  });
}

test('TEST 05: absent totals derive, literal zero mismatches roll back, correct totals pass', async () => {
  const ctx = await fixture();
  const b = historical();
  const normalized = ctx.backup.normalizeBackupCounts(b);
  assert.equal(normalized.legacy, true);
  assert.equal(normalized.counts.active_watches, 1);
  assert.equal(normalized.counts.active_purchase_total_cents, 1100000);
  assert.deepEqual(b, historical());
  assert.deepEqual(ctx.backup.normalizeBackupCounts({ ...b, counts: null }).counts, normalized.counts);
  for (const key of ['active_watches', 'active_purchase_total_cents']) {
    const damaged = { ...b, counts: { ...b.counts, [key]: 0 } };
    assert.equal(ctx.backup.compareCounts(ctx.backup.normalizeBackupCounts(damaged).counts, normalized.counts).status, 'MISMATCH');
    await assert.rejects(runVerifiedImport(ctx, damaged), /did not match.*restored unchanged/);
    assert.equal(ctx.db.load().watches.length, 0);
    assert.deepEqual(ctx.photos.out, {});
  }
  await runVerifiedImport(ctx, { ...b, counts: normalized.counts });
});

test('TEST 06: truncated envelope, bad photos, tampered and invalid counts leave populated Vault intact', async () => {
  const ctx = await fixture();
  const saved = await addWatch(ctx, { brand: 'Casio', model: 'Digital', reference: 'F91' });
  ctx.photos.out[saved.id] = JPEG_DATA_URL;
  await assert.rejects(ctx.cryptoMod.decryptBackup(encrypted.slice(0, -40), PASS));
  const damaged = historical();
  damaged.collection.vault_photos.photos[id] = 'broken';
  await assert.rejects(runVerifiedImport(ctx, damaged), /photo.*restored unchanged/i);
  for (const value of [0, '2', null, NaN, -1, Infinity]) {
    const b = historical();
    b.counts.watch_records = value;
    if (value !== 0) assert.deepEqual(ctx.backup.normalizeBackupCounts(b).invalidKeys, ['watch_records']);
    await assert.rejects(runVerifiedImport(ctx, b), /did not match.*restored unchanged/);
    assert.deepEqual(ctx.db.load().watches, [saved]);
    assert.deepEqual(ctx.photos.out, { [saved.id]: JPEG_DATA_URL });
    assert.deepEqual(getArchive(ctx), {});
    assert.deepEqual((await ctx.backup.buildBundle(ctx)).wishlist, []);
  }
});

function activate(ctx) {
  const history = ctx.organize.recordArchiveEvent({}, id, archived);
  ctx.storage.setItem(PREFS, JSON.stringify({ archived: ctx.organize.unarchiveWatch(getArchive(ctx), id),
    archive_status_history: ctx.organize.recordArchiveEvent(history, id, active) }));
}

test('TEST 07: unarchived watch stays active after older merge and report lists conflict', async () => {
  const ctx = await fixture();
  await runVerifiedImport(ctx, historical());
  activate(ctx);
  const { verified, after } = await runVerifiedImport(ctx, historical());
  assert.equal(after.counts.active_watches, 2);
  assert.equal(verified.archiveSummary.archiveConflicts.length, 1);
  assert.deepEqual(verified.archiveSummary.classificationChanges, [
    { id, before: 'active', incoming: 'archived', result: 'active', decidedBy: 'current' }
  ]);
  const dom = mockDOM();
  ctx.backup.renderReport(document.body, verified);
  assert.match(dom.text(), /Archive classification changes: 1 \(kept active: 1, archived: 0\)/);
  assert.ok(dom.text().includes(id + ': active'));
});

test('TEST 08: all archive reasons, absent decisions, same-day ties and newer active decisions', async () => {
  for (const reason of ['sold', 'traded', 'gifted', 'other']) {
    const ctx = await fixture();
    const old = historical();
    old.prefs.archived[id].reason = reason;
    const plain = historical();
    plain.prefs.archived = {};
    const { after } = await runVerifiedImport(ctx, plain);
    assert.match(ctx.backup.restoreQuestion(after, old, 'merge'), /1 watch\(es\) would change/);
    await runVerifiedImport(ctx, old);
    await runVerifiedImport(ctx, plain);
    assert.equal(getArchive(ctx)[id].reason, reason);
    const tie = { ...active, at: archived.at };
    const newer = { ...plain, prefs: { archived: {}, archive_status_history: { [id]: [tie] } } };
    newer.counts = ctx.backup.countBundle(newer);
    const { verified } = await runVerifiedImport(ctx, newer);
    assert.equal(verified.archiveSummary.archiveConflicts.length, 1);
    assert.equal(getArchive(ctx)[id].reason, reason);
    // Only two explicit timestamps can establish that activation came later.
    ctx.storage.setItem(PREFS, JSON.stringify({ archived: old.prefs.archived,
      archive_status_history: { [id]: [{ ...archived, reason }] } }));
    newer.prefs.archive_status_history[id].push(active);
    await runVerifiedImport(ctx, newer);
    assert.deepEqual(getArchive(ctx), {});
  }
});

test('TEST 09: encrypted history round trip preserves prices, services, photos and latest activation', async () => {
  const src = await fixture();
  await runVerifiedImport(src, historical());
  activate(src);
  const b = await src.backup.buildBundle(src);
  assert.deepEqual(b.prefs.archive_status_history[id], [archived, active]);
  const sealed = await src.cryptoMod.encryptBackup(JSON.stringify(b), PASS);
  assert.equal(JSON.parse(sealed).backup_format_version, undefined);
  const ctx = await fixture();
  const incoming = ctx.backup.readBundle(await ctx.cryptoMod.decryptBackup(sealed, PASS));
  await runVerifiedImport(ctx, incoming);
  const { after } = await runVerifiedImport(ctx, ctx.backup.readBundle(await ctx.cryptoMod.decryptBackup(encrypted, PASS)));
  assert.deepEqual(after.prefs, b.prefs);
  assert.deepEqual(after.collection.watches, historical().collection.watches);
  assert.deepEqual(after.collection.vault_photos, historical().collection.vault_photos);
  assert.deepEqual(after.counts, b.counts);
});

test('TEST 17: fresh origin restores all historical records', async () => {
  const ctx = await fixture();
  assert.equal(ctx.storage.length, 0);
  const b = historical();
  const { after } = await runVerifiedImport(ctx, b);
  assert.deepEqual(after.collection.watches, b.collection.watches);
  assert.deepEqual(after.collection.vault_photos, b.collection.vault_photos);
  assert.deepEqual(after.wishlist, b.wishlist);
  assert.deepEqual(after.prefs, b.prefs);
  assert.deepEqual(after.counts, ctx.backup.countBundle(b));
});

test('TEST 18: interrupted historical import rolls back on startup', async () => {
  const ctx = await fixture();
  const saved = await addWatch(ctx, { brand: 'Casio', model: 'Digital', reference: 'F91' });
  ctx.photos.out[saved.id] = JPEG_DATA_URL;
  setArchive(ctx, { [saved.id]: archived });
  const snapshot = await ctx.backup.captureVaultSnapshot(ctx.latestPhotos);
  ctx.storage.setItem(ctx.backup.IMPORT_JOURNAL_KEY, JSON.stringify(snapshot));
  await ctx.backup.importBundle(historical(), ctx);
  assert.equal(ctx.db.load().watches.length, 3);
  await ctx.backup.recoverInterruptedImport(ctx.latestPhotos);
  assert.deepEqual(ctx.db.load().watches, [saved]);
  assert.deepEqual(ctx.photos.out, { [saved.id]: JPEG_DATA_URL });
  assert.deepEqual(Object.keys(getArchive(ctx)), [saved.id]);
  assert.deepEqual((await ctx.backup.buildBundle(ctx)).wishlist, []);
  assert.equal(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
});

test('TEST 19: encrypted generation updates date, partial exports excluded, warning and version visible', async t => {
  const ctx = await fixture();
  await addWatch(ctx, { brand: 'Casio', model: 'Digital', reference: 'F91' });
  const dom = mockDOM();
  document.body.id = 'recommended-backup-anchor';
  ctx.backup.setupBundleTools(ctx);
  assert.match(dom.get('bundle-backup-status').textContent, /No complete backup recorded yet/);
  const b = await ctx.backup.buildBundle(ctx);
  assert.equal(b.backup_format_version, 2);
  assert.equal(b.app_version, 'vault-sw-' + read('app/sw.js').match(/const VERSION = (\d+)/)[1]);
  assert.ok(dom.text().includes('Backup format version 2 · App version ' + b.app_version));
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (...args) => timer(...args).unref());
  const task = dom.get('export-encrypted').clickHandler();
  const warning = dom.get('vault-passphrase-loss-warning');
  assert.equal(warning.role, 'note');
  assert.match(warning.textContent, /There is no way to recover or reset it/);
  dom.get('vault-backup-passphrase').value = dom.get('vault-backup-passphrase-confirm').value = PASS;
  dom.elements.find(el => el.tag === 'form').submitHandler({ preventDefault() {} });
  await task;
  assert.match(dom.text(), /^Backup generated: your encrypted Full Vault backup/m);
  assert.ok(ctx.db.load().backed_up_on);
  assert.equal(dom.get('bundle-backup-status').textContent, 'Last complete Vault backup: ' + ctx.db.load().backed_up_on + '.');
  for (const kind of ['wishlist', 'csv']) assert.equal(ctx.backup.resetsBackupReminder(kind), false);
  assert.match(read('app/backup.js'), /'Backup restored: ' \+ where/);
  assert.match(read('app/backup.js'), /Restore verification report/);
});

test('TEST 20: repeated legacy restore has no duplicates or flips', async () => {
  const ctx = await fixture();
  const first = await runVerifiedImport(ctx, historical());
  const second = await runVerifiedImport(ctx, historical());
  assert.deepEqual(second.after.counts, first.after.counts);
  assert.deepEqual(second.after.prefs, first.after.prefs);
  assert.deepEqual(second.after.collection.watches, first.after.collection.watches);
  assert.deepEqual(second.after.wishlist, first.after.wishlist);
});

test('Archive history validates, deduplicates, caps and orders decisions by UTC timestamp', async () => {
  const { organize } = await fixture();
  const events = Array.from({ length: 55 }, (_, i) => ({
    status: 'active', at: new Date(Date.UTC(2026, 11, 2, 10, i)).toISOString()
  }));
  const history = organize.readArchiveHistory({ archive_status_history: {
    'bad id': [active], unreadable: [null, {}, { ...active, at: '2026-02-31T01:02:03Z' }],
    [id]: [events[54], ...events, { ...active, status: 'unknown' }]
  } });
  assert.deepEqual(history, { [id]: events.slice(-50) });
  assert.deepEqual(organize.latestArchiveEvent(history, id), events[54]);
  const earlier = { archived: historical().prefs.archived, archive_status_history: { [id]: [archived] } };
  const later = { archived: {}, archive_status_history: { [id]: [archived, active] } };
  for (const [local, incoming] of [[earlier, later], [later, earlier]]) {
    const { prefs, archive } = organize.mergePreferences(local, incoming);
    assert.deepEqual(prefs, later);
    assert.equal(archive.archiveConflicts.length, 1);
  }
});

test('Current merge rejects a false active total even when the merged total would match it', async () => {
  const ctx = await fixture();
  await addWatch(ctx, { brand: 'Casio', model: 'Digital', reference: 'F91' });
  const b = historical();
  b.counts = { ...ctx.backup.countBundle(b), active_watches: 2 };
  b.backup_format_version = 2;
  await assert.rejects(runVerifiedImport(ctx, b), error => {
    assert.equal(error.rolledBack, true);
    assert.equal(error.verification.status, 'MISMATCH');
    assert.equal(error.verification.rows.find(r => r.key === 'active_watches').status, 'MISMATCH');
    return true;
  });
  assert.equal(ctx.db.load().watches.length, 1);
});

test('Bundle tools show restored mode and verification, then report a rolled-back mismatch', async () => {
  const ctx = await fixture();
  const dom = mockDOM();
  document.body.id = 'recommended-backup-anchor';
  const previous = globalThis.window;
  globalThis.window = { confirm: () => true };
  try {
    ctx.backup.setupBundleTools(ctx);
    const button = dom.elements.find(el => el.textContent === 'Import Full Vault Bundle');
    const file = dom.get('bundle-file');
    const b = historical();
    delete b.collection.vault_photos;
    b.counts.owner_photos = 0;
    file.files = [{ name: 'vault.json', text: async () => JSON.stringify(b) }];
    await button.clickHandler();
    assert.match(dom.text(), /Backup restored: Imported into an empty Vault\. PASS:/);
    await button.clickHandler();
    assert.match(dom.text(), /Backup restored: Merged into your existing Vault\. PASS:/);
    b.counts.active_watches = 0;
    await button.clickHandler();
    assert.match(dom.text(), /MISMATCH: some counts differ/);
    assert.match(dom.text(), /original records and photos were restored unchanged/);
    assert.equal(ctx.db.load().watches.length, 2);
  } finally {
    globalThis.window = previous;
  }
});

for (const sealed of [false, true]) for (const populated of [false, true]) {
  test('Empty pre-PR-217 ' + (sealed ? 'encrypted' : 'plain') + (populated ? ' populated merge' : ' empty restore'), async () => {
    const ctx = await fixture();
    if (populated) await runVerifiedImport(ctx, historical());
    const before = await ctx.backup.buildBundle(ctx);
    const json = read('_tools/tests/fixtures/pre-pr-217/empty.json');
    const bundle = ctx.backup.readBundle(sealed
      ? await ctx.cryptoMod.decryptBackup(read('_tools/tests/fixtures/pre-pr-217/empty.cvault'), PASS) : json);
    assert.deepEqual(bundle, JSON.parse(json));
    assert.deepEqual(Object.keys(bundle.counts), Object.keys(historical().counts));
    assert.ok(Object.values(bundle.counts).every(n => n === 0));
    const { verified, after } = await runVerifiedImport(ctx, bundle);
    assert.equal(verified.mode, populated ? 'merge' : 'empty');
    assert.deepEqual(verified.derivedKeys, ctx.backup.ACTIVE_COUNT_KEYS);
    assert.deepEqual(after.counts, before.counts);
    assert.deepEqual(after.collection.watches, before.collection.watches);
    assert.deepEqual(after.collection.vault_photos, before.collection.vault_photos);
    assert.deepEqual(after.wishlist, before.wishlist);
    assert.deepEqual(after.prefs, before.prefs);
  });
}

test('Verified repeated mixed-precision imports preserve local status, totals and conflict reporting in both directions', async () => {
  for (const date of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    for (const localActive of [true, false]) {
      const ctx = await fixture();
      const legacy = historical();
      legacy.prefs.archived[id].archived_on = date;
      const explicit = historical();
      explicit.prefs = { archived: {}, archive_status_history: { [id]: [archived, active] } };
      explicit.counts = ctx.backup.countBundle(explicit);
      explicit.backup_format_version = 2;
      const local = localActive ? explicit : legacy;
      const incoming = localActive ? legacy : explicit;
      const { after: before } = await runVerifiedImport(ctx, local);
      assert.doesNotMatch(ctx.backup.restoreQuestion(before, incoming, 'merge'), /would change/);
      let previous;
      for (let n = 0; n < 3; n++) {
        const { verified, after } = await runVerifiedImport(ctx, incoming);
        assert.deepEqual(after.prefs.archived, local.prefs.archived);
        assert.deepEqual(after.prefs.archive_status_history, explicit.prefs.archive_status_history);
        if (previous) assert.deepEqual(after.prefs, previous);
        previous = after.prefs;
        for (const key of ctx.backup.ACTIVE_COUNT_KEYS) assert.equal(after.counts[key], before.counts[key]);
        assert.deepEqual(after.collection.watches, before.collection.watches);
        assert.deepEqual(after.collection.vault_photos, before.collection.vault_photos);
        const summary = verified.archiveSummary;
        assert.equal(summary.archiveConflicts.length, 1);
        assert.equal(summary.classificationChanges.length, 1);
        assert.equal(summary.classificationChanges[0].result, localActive ? 'active' : 'archived');
        const dom = mockDOM();
        ctx.backup.renderReport(document.body, verified);
        assert.ok(dom.text().includes(id + ' (date only vs timestamp, kept local'));
        installMockCanvasDocument();
      }
      const saved = await ctx.backup.buildBundle(ctx);
      const fresh = await fixture();
      await runVerifiedImport(fresh, saved);
      const { after } = await runVerifiedImport(fresh, incoming);
      assert.deepEqual(after.prefs, previous);
    }
  }
});
