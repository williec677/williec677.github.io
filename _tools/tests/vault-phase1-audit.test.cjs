'use strict';
// Phase 1 (Security and reliability) regression tests for the Dec 26, 2026 independent audit:
// P0.02 and Findings 01-02 (backup privacy, FAQ, reminder), P0.03 and P0.04 (per-record verification,
// interrupted import recovery), P0.05 and Finding 06 (sharing privacy), privacy policy, CSP parity, SW v46.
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


// Minimal browser image APIs so photo imports can rebuild thumbnails in Node.
globalThis.createImageBitmap = async () => ({width: 4, height: 4, close() {}});
globalThis.document = {createElement: () => ({width: 0, height: 0, getContext: () => ({fillRect() {}, drawImage() {}}), toBlob: cb => cb(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], {type: 'image/jpeg'}))})};

const WISHLIST = 'mrtictoctalk:app-wishlist:v1';
const EXTRAS = 'mrtictoctalk:vault-extras:v1';
const BINDERS = 'mrtictoctalk:app-binders:v1';
const PREFS = 'mrtictoctalk:app-prefs:v1';
const HISTORY = 'mrtictoctalk:app-value-history:v1';

async function fixture(seed) {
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
  const ctx = {storage, db, backup, shared, latestPhotos, photos};
  if (seed) await seed(ctx);
  return ctx;
}

async function addWatch(ctx, item, vault) {
  let state = await ctx.db.add(item, ctx.db.load().revision);
  const watch = state.watches[state.watches.length - 1];
  if (vault) state = await ctx.db.update(ctx.shared.vaultEdit(vault, watch), state.revision);
  return watch.id;
}

async function sourceBundle() {
  const s = await fixture(async ctx => {
    const a = await addWatch(ctx, {brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'},
      {valuation: 1400000, purchase: 1200000, services: [{date: '2025-03-01', cost: 85000, description: 'Full service', nextDate: ''}]});
    const b = await addWatch(ctx, {brand: 'Omega', model: 'Speedmaster', reference: '310.30.42.50.01.001'}, {purchase: 700000});
    ctx.storage.m.set(WISHLIST, JSON.stringify([{id: 'wish1', brand: 'Tudor', model: 'Black Bay', reference: '', target: 350000}]));
    ctx.storage.m.set(EXTRAS, JSON.stringify({format: 'mrtictoctalk.vault-extras', version: 1, wear: {'2026-12-01': [a]}, serials: {[a]: 'SN-A', [b]: 'SN-B'}}));
    ctx.storage.m.set(BINDERS, JSON.stringify({binders: [{id: 'b1', name: 'Divers', created: '2026-12-01'}], assign: {[a]: 'b1'}}));
    ctx.storage.m.set(PREFS, JSON.stringify({layout: 'list'}));
    ctx.storage.m.set(HISTORY, JSON.stringify([{date: '2026-12-01', total_cents: 2100000, count: 2}]));
    ctx.photos.out[a] = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
    ctx.ids = [a, b];
  });
  const bundle = JSON.parse(JSON.stringify(await s.backup.buildBundle({db: s.db, latestPhotos: s.latestPhotos})));
  return {bundle, ids: s.ids};
}

const build = ctx => ctx.backup.buildBundle({db: ctx.db, latestPhotos: ctx.latestPhotos});
const failed = report => report.rows.filter(r => r.status !== 'PASS').map(r => r.key);

// ---------- P0.02, Findings 01 and 02 ----------
test('backup reminder resets only for complete backups, never for Wishlist or CSV exports', async () => {
  const {backup} = await fixture();
  assert.equal(backup.resetsBackupReminder('json'), false);
  assert.equal(backup.resetsBackupReminder('bundle'), true);
  assert.equal(backup.resetsBackupReminder('encrypted'), true);
  assert.equal(backup.resetsBackupReminder('csv'), false);
  assert.equal(backup.resetsBackupReminder('wishlist'), false);
  const source = read('app/backup.js');
  const csvBranch = source.slice(source.indexOf('async function exportCollection'), source.indexOf('async function restoreRecords'));
  assert.doesNotMatch(csvBranch, /markBackedUp|markCompleteBackup/);
  assert.match(csvBranch, /recordExport\(format\)/);
  const wishlistHandler = source.slice(source.indexOf("byId('export-wishlist')"), source.indexOf('const showClear'));
  assert.doesNotMatch(wishlistHandler, /markBackedUp|markCompleteBackup/);
  const bundleHandler = source.slice(source.indexOf("exportBundle.addEventListener"), source.indexOf("exportEncrypted.addEventListener"));
  assert.match(bundleHandler, /markCompleteBackup\(db, reload, latestPhotos, snapshot/);
  const encryptedHandler = source.slice(source.indexOf("exportEncrypted.addEventListener"), source.indexOf("importButton.addEventListener"));
  assert.match(encryptedHandler, /markCompleteBackup\(db, reload, latestPhotos, snapshot/);
  assert.match(encryptedHandler, /\.cvault'/);
});

test('every unencrypted export is labelled and has a privacy warning before download', () => {
  const html = read('app/index.html');
  const warning = /<p id="unencrypted-export-warning"[^>]*>([\s\S]*?)<\/p>/.exec(html);
  assert.ok(warning, 'warning present');
  for (const phrase of ['not encrypted', 'serial numbers', 'purchase information', 'photos', 'collection values', 'outside the app']) {
    assert.ok(warning[1].includes(phrase), phrase);
  }
  assert.ok(html.indexOf('id="unencrypted-export-warning"') < html.indexOf('id="export-json"'), 'warning appears before the export buttons');
  assert.match(html, /id="export-json"[^>]*aria-describedby="collection-records-export-warning unencrypted-export-warning">Export Collection Records Only/);
  for (const id of ['export-csv', 'export-wishlist']) {
    assert.match(html, new RegExp('id="' + id + '"[^>]*>[^<]*unencrypted'), id + ' labelled unencrypted');
  }
  assert.match(html, /id="recovery"[^>]*aria-describedby="unencrypted-export-warning"/);
  const backup = read('app/backup.js');
  assert.match(backup, /unencrypted-bundle-warning/);
  assert.match(backup, /Export Full Vault Bundle \(unencrypted\)/);
  assert.ok(backup.indexOf("bundleWarning.id = 'unencrypted-bundle-warning'") < backup.indexOf("exportBundle.setAttribute('aria-describedby'"));
  assert.match(backup, /standard Full Vault Bundle is not encrypted\. It may contain serial numbers, purchase information, photos and collection values/);
});

test('encrypted Full Vault backup is the primary recommendation and FAQ matches it', () => {
  const backup = read('app/backup.js');
  assert.match(backup, /Export Encrypted Full Vault Backup \(recommended\)', 'primary'/);
  assert.ok(backup.indexOf('actions.append(exportEncrypted, exportBundle)') > 0, 'encrypted button comes first');
  const html = read('app/index.html');
  assert.match(html, /Recommended: use Export Encrypted Full Vault Backup/);
  assert.doesNotMatch(html, /export both JSON backups/);
  assert.ok(html.includes('To move your entire collection to another device, export an encrypted Full Vault backup. Import that file on your new device and verify your restored collection before removing the original.'));
  assert.match(html, /Individual JSON and CSV exports stay available under More as advanced options/);
});

// ---------- P0.03 ----------
test('per-record verification passes an empty Vault import and names the mode', async () => {
  const {bundle} = await sourceBundle();
  const target = await fixture();
  const before = await build(target);
  assert.equal(target.backup.vaultIsEmpty(before), true);
  await target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos});
  const after = await build(target);
  const report = target.backup.verifyRecords({bundle, before, after, mode: 'empty'});
  assert.equal(report.mode, 'empty');
  assert.equal(report.status, 'PASS', JSON.stringify(failed(report)));
  for (const key of ['record_ids', 'record_content', 'photo_associations', 'serial_numbers', 'service_history', 'purchase_estimates', 'wishlist_targets', 'binders', 'value_history', 'preferences']) {
    assert.ok(report.rows.some(r => r.key === key), key);
  }
  assert.equal(Object.keys(after.collection.vault_photos.photos).length, 1);
});

test('per-record verification passes a merge and distinguishes merge mode', async () => {
  const {bundle} = await sourceBundle();
  const target = await fixture(async ctx => {
    await addWatch(ctx, {brand: 'Seiko', model: '5 Sports', reference: 'SRPD'});
    ctx.storage.m.set(PREFS, JSON.stringify({layout: 'grid'}));
  });
  const before = await build(target);
  assert.equal(target.backup.vaultIsEmpty(before), false);
  await target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos});
  const after = await build(target);
  const report = target.backup.verifyRecords({bundle, before, after, mode: 'merge'});
  assert.equal(report.mode, 'merge');
  assert.equal(report.status, 'PASS', JSON.stringify(report.rows.filter(r => r.status !== 'PASS')));
  assert.equal(after.collection.watches.length, 3);
  assert.equal(JSON.parse(target.storage.getItem(PREFS)).layout, 'grid', 'saved preference wins on merge');
});

test('per-record verification catches changed, missing or mislinked records even when totals match', async () => {
  const {bundle, ids} = await sourceBundle();
  const target = await fixture();
  const before = await build(target);
  await target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos});
  const after = JSON.parse(JSON.stringify(await build(target)));
  const clone = () => JSON.parse(JSON.stringify(after));
  const check = changed => target.backup.verifyRecords({bundle, before, after: changed, mode: 'empty'});
  const [a, b] = ids;

  let c = clone(); c.collection.watches.find(w => w.id === a).model = 'Submariner';
  assert.ok(failed(check(c)).includes('record_content'));

  c = clone(); c.collection.vault_extras.serials[a] = c.collection.vault_extras.serials[b]; c.collection.vault_extras.serials[b] = 'SN-A';
  assert.ok(failed(check(c)).includes('serial_numbers'), 'swapped serials keep the same count');

  c = clone(); c.collection.watches.find(w => w.id === a).vault.services = [];
  assert.ok(failed(check(c)).includes('service_history'));

  c = clone(); c.collection.watches.find(w => w.id === b).purchase = 1;
  assert.ok(failed(check(c)).includes('purchase_estimates'));

  c = clone(); c.collection.vault_photos.photos = {other: 'photo-data-a'};
  assert.ok(failed(check(c)).includes('photo_associations'), 'photo linked to the wrong record');

  c = clone(); c.wishlist[0].target = 1;
  assert.ok(failed(check(c)).includes('wishlist_targets'));

  c = clone(); c.collection.binders.binders[0].name = 'Divers renamed';
  assert.ok(failed(check(c)).includes('binders'));

  c = clone(); c.collection.binders.assign = {};
  assert.ok(failed(check(c)).includes('binders'));

  c = clone(); c.collection.value_history[0].total_cents = 5;
  assert.ok(failed(check(c)).includes('value_history'));

  c = clone(); c.prefs = {layout: 'grid'};
  assert.ok(failed(check(c)).includes('preferences'));

  c = clone(); c.collection.watches = c.collection.watches.filter(w => w.id !== b);
  assert.ok(failed(check(c)).includes('record_ids'));

  const counts = target.backup.compareCounts(bundle.counts, target.backup.countBundle(clone()));
  assert.equal(counts.status, 'PASS', 'aggregate counts alone would still pass');
});

test('migration report UI states the import mode and lists record by record checks', () => {
  const backup = read('app/backup.js');
  assert.match(backup, /Mode: import into an empty Vault/);
  assert.match(backup, /Mode: merge into a Vault that already had records/);
  assert.match(backup, /Record by record checks/);
  assert.match(backup, /verifyRecords\(\{ bundle, before, after, mode \}\)/);
});

// ---------- P0.04 ----------
test('an import that fails part way restores every original record and photo association', async () => {
  const {bundle} = await sourceBundle();
  const target = await fixture(async ctx => {
    const id = await addWatch(ctx, {brand: 'Seiko', model: '5 Sports', reference: 'SRPD'}, {purchase: 30000});
    ctx.storage.m.set(WISHLIST, JSON.stringify([{id: 'mine', brand: 'Casio', model: 'F-91W', reference: '', target: 2000}]));
    ctx.storage.m.set(EXTRAS, JSON.stringify({format: 'mrtictoctalk.vault-extras', version: 1, wear: {}, serials: {[id]: 'MINE'}}));
    ctx.photos.out[id] = 'my-photo';
    ctx.originalId = id;
  });
  const beforeStorage = new Map(target.storage.m);
  const beforePhotos = {...target.photos.out};
  await assert.rejects(target.backup.stagedImport(target.latestPhotos, async () => {
    await target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos});
    throw Error('simulated storage failure');
  }), /original records and photos were restored unchanged/);
  for (const [key, value] of beforeStorage) if (key !== target.backup.CHANGE_SEQ_KEY) assert.equal(target.storage.getItem(key), value, key);
  assert.equal(typeof target.storage.getItem(target.backup.CHANGE_SEQ_KEY), "string");
  assert.deepEqual(target.photos.out, beforePhotos);
  assert.equal(target.storage.getItem(target.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(target.db.load().watches.length, 1);
});

test('an import interrupted by browser closure is rolled back the next time the app opens', async () => {
  const {bundle} = await sourceBundle();
  // Empty-Vault import interrupted mid-way rolls back to empty.
  const emptyTarget = await fixture();
  const emptySnap = await emptyTarget.backup.captureVaultSnapshot(emptyTarget.latestPhotos);
  emptySnap.incomingWatchIds = bundle.collection.watches.map(w => w.id);
  emptyTarget.storage.setItem(emptyTarget.backup.IMPORT_JOURNAL_KEY, JSON.stringify(emptySnap));
  await emptyTarget.backup.importBundle(bundle, {db: emptyTarget.db, latestPhotos: emptyTarget.latestPhotos});
  assert.equal(emptyTarget.db.load().watches.length, 2);
  assert.equal(await emptyTarget.backup.recoverInterruptedImport(emptyTarget.latestPhotos), true);
  assert.equal(emptyTarget.db.load().watches.length, 0);
  assert.equal(await emptyTarget.backup.recoverInterruptedImport(emptyTarget.latestPhotos), false);

  // Old journal from an earlier version never overwrites a collection that gained newer watches.
  const target = await fixture(async ctx => {
    const id = await addWatch(ctx, {brand: 'Seiko', model: '5 Sports', reference: 'SRPD'});
    ctx.photos.out[id] = 'my-photo';
  });
  const snapshot = await target.backup.captureVaultSnapshot(target.latestPhotos);
  target.storage.setItem(target.backup.IMPORT_JOURNAL_KEY, JSON.stringify(snapshot));
  await addWatch(target, {brand: 'Omega', model: 'TabBSaved', reference: '310'});
  assert.equal(await target.backup.recoverInterruptedImport(target.latestPhotos), false);
  assert.equal(target.db.load().watches.length, 2);
  assert.equal(target.storage.getItem(target.backup.IMPORT_JOURNAL_KEY), null);
  assert.match(read('app/app.js'), /recoverInterruptedImportIfNeeded\(\)/);
  assert.match(read('app/collection-store.js'), /'mrtictoctalk:app-import-journal:v1'/);
});

test('a successful staged import clears its journal and keeps the imported records', async () => {
  const {bundle} = await sourceBundle();
  const target = await fixture();
  const staged = await target.backup.stagedImport(target.latestPhotos, () => target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos}));
  assert.equal(staged.rolledBack, false);
  assert.equal(target.storage.getItem(target.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(target.db.load().watches.length, 2);
});

test('a corrupted photo in a bundle stops the import before anything changes', async () => {
  const {bundle, ids} = await sourceBundle();
  bundle.collection.vault_photos = {version: 1, photos: {[ids[0]]: 'data:image/jpeg;base64,bm90LWEtcGhvdG8='}};
  const target = await fixture(async ctx => { await addWatch(ctx, {brand: 'Seiko', model: '5 Sports', reference: 'SRPD'}); });
  const before = new Map(target.storage.m);
  await assert.rejects(target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos}), /could not be read/);
  for (const [key, value] of before) assert.equal(target.storage.getItem(key), value, key);
});

// ---------- P0.05 and Finding 06 ----------
test('Share Summary leaves money amounts off by default and never includes serial numbers', () => {
  const html = read('app/index.html');
  assert.match(html, /<input type="checkbox" id="include-values" autocomplete="off"> Include collection value/);
  assert.doesNotMatch(html, /id="include-values"[^>]*checked/);
  const app = read('app/app.js');
  const summary = app.slice(app.indexOf('function renderSummary'), app.indexOf("includePaid.addEventListener('change'"));
  assert.match(summary, /const showValues = Boolean\(includeValues\?\.checked\)/);
  assert.match(summary, /\.\.\.\(showValues \? \['Verified value · ' \+ total\(verified\)\] : \[\]\)/);
  const emitted = summary.slice(summary.indexOf("byId('share-text').textContent"), summary.indexOf('.join('));
  assert.doesNotMatch(emitted, /serial/i);
});

test('sharing shows a full preview and separates text sharing from image sharing', () => {
  const html = read('app/index.html');
  const card = html.slice(html.indexOf('id="share-card"'), html.indexOf('id="collection-progress"'));
  assert.match(card, /Share collection text/);
  assert.match(card, /Create collection image/);
  assert.match(card, /Preview of the exact text that will be shared/);
  assert.ok(card.indexOf('id="share-text"') < card.indexOf('id="share-summary"'), 'preview is shown before the share button');
  assert.match(card, /id="share-fields"/);
  assert.ok(card.indexOf('id="share-text-section"') < card.indexOf('id="share-image-section"'));
  assert.match(card, /id="create-share-image"/);
  assert.doesNotMatch(card, /Includes values in USD/);
});

test('privacy policy matches sharing defaults and unencrypted export disclosures', () => {
  const privacy = read('privacy.md');
  assert.match(privacy, /encrypted Full Vault backup/);
  assert.match(privacy, /not encrypted: the JSON backup, the spreadsheet \(CSV\), the Wishlist export and the standard Full Vault Bundle/);
  assert.match(privacy, /privacy warning before they download/);
  assert.match(privacy, /cannot encrypt or delete them/);
  assert.match(privacy, /leave out money amounts unless you choose to include them/);
  assert.match(privacy, /neither ever includes serial numbers/);
  assert.match(privacy, /Share Summary shares text only, and share cards are images/);
  assert.doesNotMatch(privacy, /show a collection value only if you tick the box/);
});

// ---------- inline parity, CSP, SW ----------
test('inline CSS and boot JS stay byte identical and CSP hashes match, SW is v46', () => {
  const layout = read('_layouts/vault-app.html');
  assert.ok(layout.includes('<script type="module">' + read('app/boot-app.js') + '<\/script>'));
  assert.ok(layout.includes('<style>' + read('app/app.css') + '</style>'));
  const boot = /<script type="module">([\s\S]*?)<\/script>/.exec(layout)[1];
  const css = /<style>([\s\S]*?)<\/style>/.exec(layout)[1];
  const hash = text => crypto.createHash('sha256').update(text).digest('base64');
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(layout)[1];
  assert.ok(csp.includes("'sha256-" + hash(boot) + "'"));
  assert.ok(csp.includes("'sha256-" + hash(css) + "'"));
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.equal(hash(boot), 'YGvXgLFHrO939ECJRhldUPDvHvespAUXU7sog1NmDFg=');
  assert.equal(hash(css), 'tP1VGahCc+gmxVA+xmi4uGEtreLDlOOHpqeoXuvp1aI=');
  assert.match(read('app/sw.js'), /const VERSION = 54;/);
});

test('every service worker precache path exists', () => {
  const sw = read('app/sw.js');
  const block = /const STATIC = \[([\s\S]*?)\];/.exec(sw)[1];
  const paths = [...block.matchAll(/["'](\/[^"']+)["']/g)].map(m => m[1]);
  assert.ok(paths.length > 20);
  for (const p of paths) {
    const file = p.endsWith('/') ? p.slice(1) + 'index.html' : p.slice(1);
    if (file === 'app/index.html') continue; // built by Jekyll from app/index.html
    assert.ok(fs.existsSync(path.join(root, file)), p);
  }
  assert.ok(fs.existsSync(path.join(root, 'app/index.html')));
});

// ---------- Follow-up: Analytics live bugs on SW v45 ----------
test('brand progress never throws when facet filters are not loaded yet', () => {
  const app = read('app/app.js');
  const fn = app.slice(app.indexOf('function showBrandProgress'), app.indexOf('function showBrandProgress') + 260);
  assert.match(fn, /if \(filters\?\.brand\)/);
  assert.doesNotMatch(fn, /if \(filters\.brand\)/);
  // Run the real function body with filters undefined, as during an owner photo upload before facets load.
  const body = /function showBrandProgress\(\) \{([\s\S]*?)\n\}/.exec(app)[1];
  const root = {children: [], replaceChildren() { this.children = []; }, append(x) { this.children.push(x); }};
  const run = new Function('byId', 'filters', 'brandMeter', body);
  assert.doesNotThrow(() => run(() => root, undefined, name => 'meter:' + name));
  run(() => root, {brand: 'Rolex'}, name => 'meter:' + name);
  assert.deepEqual(root.children, ['meter:Rolex']);
});

test('truncated or corrupted encrypted backups report an encrypted file error', async () => {
  const backup = await load('app/backup.js');
  const crypt = await load('app/crypto.mjs');
  const encrypted = await crypt.encryptBackup(JSON.stringify({format: backup.BUNDLE_FORMAT, version: 1, collection: {watches: []}}), 'correct horse battery', 600000);
  const truncated = encrypted.slice(0, Math.floor(encrypted.length / 2));
  assert.equal(crypt.isEncryptedBackup(truncated), false);
  assert.throws(() => backup.readBundle(truncated), /encrypted backup file is damaged or incomplete/);
  assert.equal(backup.looksLikeEncryptedBackup(truncated, 'MrTicTocTalk-Full-Vault-Encrypted.cvault'), true);
  assert.equal(backup.looksLikeEncryptedBackup('{ "form', 'backup.cvault'), true);
  assert.throws(() => backup.readBundle('{"format":"mrtictoctalk-vault-encrypted-v1","version":1'), /encrypted backup file is damaged or incomplete/);
  assert.throws(() => backup.readBundle('not json at all'), /not a Full Vault bundle/);
  assert.equal(backup.readBundle(await crypt.decryptBackup(encrypted, 'correct horse battery')).format, backup.BUNDLE_FORMAT);
  assert.match(read('app/backup.js'), /looksLikeEncryptedBackup\(raw, chosen\.name\)/);
});

test('nicknames.json fetches use the same credentials as its preload', () => {
  const app = read('app/app.js');
  const calls = [...app.matchAll(/fetch\([^)]*nicknames\.json[^)]*\)/g)].map(m => m[0]);
  assert.ok(calls.length >= 3);
  for (const call of calls) assert.match(call, /credentials: 'same-origin'/);
  assert.match(read('_layouts/vault-app.html'), /<link rel="preload" href="\/watch-search\/lookup\/nicknames\.json" as="fetch" crossorigin/);
});

test('full Vault share cards keep collection value off by default', () => {
  const page = read('collector-vault/index.html');
  assert.match(page, /<input type="checkbox" id="share-values">/);
  assert.doesNotMatch(page, /id="share-values"[^>]*checked/);
});

// ---------- P1 blockers from the ChatGPT and Claude review of PR #202 ----------
const JPEG_HEAD = 'data:image/jpeg;base64,/9j/';

async function populatedTarget() {
  return fixture(async ctx => {
    const id = await addWatch(ctx, {brand: 'Seiko', model: '5 Sports', reference: 'SRPD'}, {purchase: 30000});
    ctx.storage.m.set(WISHLIST, JSON.stringify([{id: 'mine', brand: 'Casio', model: 'F-91W', reference: '', target: 2000}]));
    ctx.storage.m.set(EXTRAS, JSON.stringify({format: 'mrtictoctalk.vault-extras', version: 1, wear: {}, serials: {[id]: 'MINE'}}));
    ctx.photos.out[id] = JPEG_HEAD + 'bXktcGhvdG8=';
  });
}

function recordState(ctx) {
  const bookkeeping = new Set([ctx.backup.IMPORT_JOURNAL_KEY, ctx.backup.CHANGE_SEQ_KEY, 'mrtictoctalk:app-export-status:v1']);
  const entries = [...ctx.storage.m.entries()].filter(([key]) => !bookkeeping.has(key)).sort();
  return JSON.stringify({entries, photos: Object.entries(ctx.photos.out).sort()});
}

test('a verification mismatch rolls back every mutated record and photo to the pre-import state', async () => {
  const {bundle} = await sourceBundle();
  const target = await populatedTarget();
  const before = recordState(target);
  const seqBefore = target.backup.readChangeSeq();
  await assert.rejects(target.backup.stagedImport(
    target.latestPhotos,
    () => target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos}),
    async () => ({status: 'MISMATCH'})
  ), /did not match the backup.*restored unchanged/);
  assert.equal(recordState(target), before);
  assert.notEqual(target.backup.readChangeSeq(), seqBefore);
  assert.equal(target.storage.getItem(target.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(target.db.load().watches.length, 1);
});

test('a verification callback that throws rolls back every mutated record and photo', async () => {
  const {bundle} = await sourceBundle();
  const target = await populatedTarget();
  const before = recordState(target);
  const seqBefore = target.backup.readChangeSeq();
  await assert.rejects(target.backup.stagedImport(
    target.latestPhotos,
    () => target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos}),
    async () => { throw Error('verification crashed'); }
  ), /verification crashed.*restored unchanged/);
  assert.equal(recordState(target), before);
  assert.notEqual(target.backup.readChangeSeq(), seqBefore);
  assert.equal(target.storage.getItem(target.backup.IMPORT_JOURNAL_KEY), null);
});

test('a real per-record mismatch inside the staged Full Vault import rolls back the import', async () => {
  const {bundle} = await sourceBundle();
  const target = await fixture();
  const beforeBundle = await build(target);
  const staged = await target.backup.stagedImport(target.latestPhotos,
    () => target.backup.importBundle(bundle, {db: target.db, latestPhotos: target.latestPhotos}),
    async () => {
      const after = JSON.parse(JSON.stringify(await build(target)));
      after.collection.watches[0].model = 'Changed';
      return target.backup.verifyRecords({bundle, before: beforeBundle, after, mode: 'empty'});
    }).then(() => null, error => error);
  assert.ok(staged && staged.rolledBack);
  assert.equal(target.db.load().watches.length, 0);
});

// Minimal IndexedDB for the photo recovery copies, with separate databases per name.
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

class QuotaStorage extends MemoryStorage {
  get length() { return this.m.size; }
  setItem(k, v) {
    if (this.failOn && this.failOn(String(k), String(v))) throw new Error('QuotaExceededError');
    const next = new Map(this.m); next.set(String(k), String(v));
    let size = 0;
    for (const [key, value] of next) size += (key.length + value.length) * 2;
    if (size > 5 * 1024 * 1024) { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
    this.m.set(String(k), String(v));
  }
}

async function bigPhotoFixture() {
  const databases = installJournalIndexedDB();
  const ctx = await fixture();
  const storage = new QuotaStorage();
  for (const [k, v] of ctx.storage.m) storage.m.set(k, v);
  globalThis.localStorage = storage;
  ctx.storage = storage;
  ctx.db = ctx.shared.openCollection(storage);
  const ids = [];
  for (let i = 0; i < 40; i++) {
    const id = await addWatch(ctx, {brand: 'Brand' + i, model: 'Model ' + i, reference: 'R' + i});
    ids.push(id);
    ctx.photos.out[id] = JPEG_HEAD + 'A'.repeat(200 * 1024);
  }
  return {ctx, ids, databases};
}

const journalCopies = databases => databases.get('mrtictoctalk-vault-import-photos')?.stores.get('copies')?.size ?? 0;

test('40 photos of about 200 KB do not overflow the 5 MB localStorage quota, and imports commit or roll back cleanly', async () => {
  const {bundle} = await sourceBundle();
  const {ctx, databases} = await bigPhotoFixture();
  const before = recordState(ctx);
  const originalPhotos = {...ctx.photos.out};

  // 1. Saving the recovery journal succeeds and stays tiny.
  const snapshot = await ctx.backup.captureVaultSnapshot(ctx.latestPhotos);
  assert.equal(snapshot.photoStore, 'indexeddb');
  assert.equal(snapshot.photoIds.length, 40);
  assert.ok(!JSON.stringify(snapshot).includes('A'.repeat(1000)), 'photo data is not stored in the localStorage journal');
  assert.ok(JSON.stringify(snapshot).length < 200 * 1024, 'journal stays small');
  assert.equal(journalCopies(databases), 1);
  await ctx.backup.recoverInterruptedImport(ctx.latestPhotos);

  // 2. A successful import commits and cleans up the photo copies.
  const ok = await ctx.backup.stagedImport(ctx.latestPhotos, () => ctx.backup.importBundle(bundle, {db: ctx.db, latestPhotos: ctx.latestPhotos}));
  assert.equal(ok.rolledBack, false);
  assert.equal(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(journalCopies(databases), 0, 'backup photo copies cleaned up after commit');

  // 3a. Photo-save failure rolls back all 40 original photos and records.
  const {ctx: c2, databases: d2} = await bigPhotoFixture();
  const before2 = recordState(c2);
  const seqBefore2 = c2.backup.readChangeSeq();
  const photos2 = {...c2.photos.out};
  const realSet = (await c2.latestPhotos()).set;
  let writes = 0;
  const failingPhotos = async () => {
    const store = await c2.latestPhotos();
    return {...store, set: async (id, rec) => { if (++writes === 1) throw Error('photo save failed'); return realSet(id, rec); }};
  };
  await assert.rejects(c2.backup.stagedImport(failingPhotos, async () => {
    await c2.backup.importBundle(bundle, {db: c2.db, latestPhotos: c2.latestPhotos});
    await (await failingPhotos()).set('new-photo', {});
  }), /photo save failed/);
  assert.deepEqual(c2.photos.out, photos2);
  assert.equal(Object.keys(c2.photos.out).length, 40);
  assert.equal(recordState(c2), before2);
  assert.notEqual(c2.backup.readChangeSeq(), seqBefore2);
  assert.equal(c2.storage.getItem(c2.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(journalCopies(d2), 0);

  // 3b. Verification failure rolls back all 40 original photos and records.
  const {ctx: c3, databases: d3} = await bigPhotoFixture();
  const before3 = recordState(c3);
  const seqBefore3 = c3.backup.readChangeSeq();
  const photos3 = {...c3.photos.out};
  await assert.rejects(c3.backup.stagedImport(c3.latestPhotos,
    () => c3.backup.importBundle(bundle, {db: c3.db, latestPhotos: c3.latestPhotos}),
    async () => ({status: 'MISMATCH'})), /restored unchanged/);
  assert.deepEqual(c3.photos.out, photos3);
  assert.equal(recordState(c3), before3);
  assert.notEqual(c3.backup.readChangeSeq(), seqBefore3);
  assert.equal(journalCopies(d3), 0);

  // Wishlist imports also succeed with a large photo collection.
  const {ctx: c4} = await bigPhotoFixture();
  const wish = await c4.backup.stagedImport(c4.latestPhotos, async () => 'wishlist');
  assert.equal(wish.result, 'wishlist');
  delete globalThis.indexedDB;
});

test('crash recovery after reload restores photos from the IndexedDB copies', async () => {
  const {bundle} = await sourceBundle();
  const {ctx, databases} = await bigPhotoFixture();
  const before = recordState(ctx);
  const seqBefore = ctx.backup.readChangeSeq();
  const photos = {...ctx.photos.out};
  const snapshot = await ctx.backup.captureVaultSnapshot(ctx.latestPhotos);
  ctx.storage.setItem(ctx.backup.IMPORT_JOURNAL_KEY, JSON.stringify(snapshot));
  const firstId = Object.keys(photos)[0];
  delete ctx.photos.out[firstId];
  assert.equal(await ctx.backup.recoverInterruptedImport(ctx.latestPhotos), true);
  assert.deepEqual(ctx.photos.out, photos);
  assert.equal(recordState(ctx), before);
  assert.notEqual(ctx.backup.readChangeSeq(), seqBefore);
  assert.equal(journalCopies(databases), 0);
  delete globalThis.indexedDB;
});

// Records the order of journal removal and IndexedDB photo copy deletion.
function traceCleanup(ctx, databases, {failRemove = false} = {}) {
  const order = [];
  const storage = ctx.storage;
  const removeItem = storage.removeItem.bind(storage);
  storage.removeItem = k => {
    if (String(k) === ctx.backup.IMPORT_JOURNAL_KEY) {
      order.push('remove-journal');
      if (failRemove) throw new Error('storage unavailable');
    }
    removeItem(k);
  };
  // The copies store is created lazily, so trace Map deletion for that store wherever it appears.
  const proto = Map.prototype;
  if (!databases.traced) {
    databases.traced = true;
    const del = proto.delete;
    proto.delete = function (k) {
      const copies = databases.get('mrtictoctalk-vault-import-photos')?.stores.get('copies');
      if (copies === this && databases.order) databases.order.push('delete-photo-copies');
      return del.call(this, k);
    };
  }
  databases.order = order;
  return order;
}

test('clearJournal removes the localStorage journal before deleting the IndexedDB photo copies', async () => {
  const {ctx, databases} = await bigPhotoFixture();
  const order = traceCleanup(ctx, databases);
  const staged = await ctx.backup.stagedImport(ctx.latestPhotos, async () => 'done');
  assert.equal(staged.result, 'done');
  // stagedImport first clears orphaned photo copies left when no journal exists, then removes this
  // import's journal, and only afterwards deletes this import's photo copies.
  assert.deepEqual(order, ['delete-photo-copies', 'remove-journal', 'delete-photo-copies']);
  assert.equal(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(journalCopies(databases), 0);

  // If removing the journal throws, the photo recovery copy must stay.
  const order2 = traceCleanup(ctx, databases, {failRemove: true});
  await assert.rejects(ctx.backup.stagedImport(ctx.latestPhotos, async () => 'committed'), /storage unavailable|could not be cleared/);
  // The only photo copy deletion is the orphan cleanup before the new journal exists.
  assert.deepEqual(order2, ['delete-photo-copies', 'remove-journal']);
  assert.notEqual(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(journalCopies(databases), 1);
  delete globalThis.indexedDB;
});

test('clearJournal keeps the IndexedDB photo copies when the journal removal silently fails', async () => {
  const {ctx, databases} = await bigPhotoFixture();
  const order = traceCleanup(ctx, databases);
  const removeItem = ctx.storage.removeItem;
  ctx.storage.removeItem = k => { if (String(k) === ctx.backup.IMPORT_JOURNAL_KEY) { order.push('remove-journal'); return; } removeItem(k); };
  await assert.rejects(ctx.backup.stagedImport(ctx.latestPhotos, async () => 'committed'), /could not be cleared/);
  assert.deepEqual(order, ['delete-photo-copies', 'remove-journal']);
  assert.notEqual(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
  assert.equal(journalCopies(databases), 1);
  delete globalThis.indexedDB;
});

test('a cleanup failure in IndexedDB after the journal is removed does not fail a committed import', async () => {
  const {ctx, databases} = await bigPhotoFixture();
  const staged = await ctx.backup.stagedImport(ctx.latestPhotos, async () => {
    // From here on, deleting the photo recovery copies fails.
    const stores = databases.get('mrtictoctalk-vault-import-photos').stores.get('copies');
    stores.delete = () => { throw new Error('IndexedDB cleanup failed'); };
    return 'committed';
  });
  assert.equal(staged.result, 'committed');
  assert.equal(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
  delete globalThis.indexedDB;
});

test('recovery fails explicitly and keeps the journal when the expected IndexedDB photo copy is missing', async () => {
  const {bundle} = await sourceBundle();
  const {ctx, databases} = await bigPhotoFixture();
  const snapshot = await ctx.backup.captureVaultSnapshot(ctx.latestPhotos);
  assert.equal(snapshot.photoStore, 'indexeddb');
  ctx.storage.setItem(ctx.backup.IMPORT_JOURNAL_KEY, JSON.stringify(snapshot));
  databases.get('mrtictoctalk-vault-import-photos').stores.get('copies').clear();
  await assert.rejects(ctx.backup.recoverInterruptedImport(ctx.latestPhotos), /photo recovery copy.*missing or unreadable/);
  assert.notEqual(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);

  // An unreadable copy is also a recovery failure, and the journal stays.
  databases.get('mrtictoctalk-vault-import-photos').stores.get('copies').set('current', {iv: 'AAAA', data: 'AAAA'});
  await assert.rejects(ctx.backup.recoverInterruptedImport(ctx.latestPhotos), /photo recovery copy.*missing or unreadable/);
  assert.notEqual(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
  delete globalThis.indexedDB;
});

test('with passphrase protection, a failed encrypted flush while clearing the journal keeps the IndexedDB photo copies', async () => {
  const {ctx, databases} = await bigPhotoFixture();
  const journalIndexedDB = globalThis.indexedDB;
  const store = await load('app/collection-store.js');
  store._debug.reset(ctx.storage);
  store.install(ctx.storage);
  try {
    // Turn on passphrase protection without the photo database, then restore the journal IndexedDB mock.
    delete globalThis.indexedDB;
    await store._debug.enableEncryptionCore('correct horse battery staple');
    await store.flush();
    globalThis.indexedDB = journalIndexedDB;
    assert.equal(store.status().mode, 'unlocked');
    const order = traceCleanup(ctx, databases);
    let failedFlush = false;
    await assert.rejects(ctx.backup.stagedImport(ctx.latestPhotos, async () => {
      // The import itself commits, then persisting the journal removal to encrypted storage fails.
      ctx.storage.failOn = key => key === store.SEALED_KEY || key === store.STAGING_KEY;
      failedFlush = true;
      return 'committed';
    }));
    assert.equal(failedFlush, true);
    // The journal left memory, but its removal was not persisted, so the photo copies must stay.
    assert.equal(ctx.storage.getItem(ctx.backup.IMPORT_JOURNAL_KEY), null);
    assert.ok(order.includes('remove-journal'));
    assert.ok(!order.slice(order.indexOf('remove-journal')).includes('delete-photo-copies'), order.join(','));
    assert.equal(journalCopies(databases), 1);
    ctx.storage.failOn = null;
  } finally {
    ctx.storage.failOn = null;
    store._debug.reset(ctx.storage);
    delete globalThis.indexedDB;
  }
});
