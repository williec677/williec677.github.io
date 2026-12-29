const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { installSwStub } = require('./helpers/sw-stub.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const load = rel => import(pathToFileURL(path.join(ROOT, rel)).href);
const LIMIT = 96 * 1024 * 1024;
const PASS = 'correct horse battery staple';

class MemoryStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
}

let downloads = [];
function mockDOM() {
  const elements = [];
  function createElement(tag) {
    const el = { tag, children: [], append(...nodes) { this.children.push(...nodes); },
      setAttribute(key, value) { this[key] = value; }, addEventListener(key, fn) { this[key + 'Handler'] = fn; },
      replaceChildren() { this.children = []; }, replaceWith() {}, focus() {}, remove() {},
      click() { if (this.download && downloads.length) downloads.at(-1).name = this.download; },
      close() { this.closeHandler?.(); } };
    elements.push(el);
    return el;
  }
  const get = id => elements.find(el => el.id === id);
  globalThis.document = { createElement, body: createElement('body'), getElementById: get };
  return { elements, get };
}

// A JPEG data URL of about the requested size (base64 text, so the backup file grows with it).
function bigPhoto(bytes) {
  const raw = Buffer.alloc(bytes, 7);
  raw[0] = 0xff; raw[1] = 0xd8; raw[2] = 0xff;
  return 'data:image/jpeg;base64,' + raw.toString('base64');
}

async function fixture(t) {
  installSwStub();
  const storage = globalThis.localStorage = new MemoryStorage();
  globalThis.window = globalThis.window ?? { addEventListener() {}, removeEventListener() {}, confirm: () => true };
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const gate = await load('app/vault-security-gate.js');
  const db = shared.openCollection(storage);
  const dom = mockDOM();
  for (const id of ['backup-file', 'backup-feedback', 'clear-backup-file', 'export-json', 'export-csv',
    'export-wishlist', 'import-backup', 'restore-mode', 'recovery', 'backup-import', 'recommended-backup-anchor']) {
    Object.assign(document.createElement('input'), { id, files: [] });
  }
  const photos = {};
  downloads = [];
  const origCreate = URL.createObjectURL;
  URL.createObjectURL = blob => { downloads.push({ blob, name: null }); return 'blob:test'; };
  t.after(() => { URL.createObjectURL = origCreate; });
  const timer = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (...args) => timer(...args).unref());
  const ctx = { storage, shared, backup, gate, db, ...dom, photos, downloads,
    latestPhotos: async () => ({
      exportAll: async () => ({ ...photos }),
      set: async (id, rec) => { photos[id] = 'data:image/jpeg;base64,' + Buffer.from(await rec.full.arrayBuffer()).toString('base64'); },
      remove: async id => { delete photos[id]; },
      has: id => id in photos,
    }),
    reload() {}, refreshControls() {} };
  backup.setupBackup(ctx);
  backup.setupBundleTools(ctx);
  ctx.run = async kind => {
    const task = dom.get('export-' + kind).clickHandler();
    if (kind === 'encrypted' && dom.get('vault-backup-passphrase')) {
      dom.get('vault-backup-passphrase').value = dom.get('vault-backup-passphrase-confirm').value = PASS;
      dom.elements.find(el => el.tag === 'form').submitHandler({ preventDefault() {} });
    }
    await task;
    return dom.elements.find(el => el.className === 'bundle-feedback')?.textContent ?? dom.get('backup-feedback')?.textContent;
  };
  const state = await db.add({ brand: 'Casio', model: 'Digital', reference: 'F91' }, db.load().revision);
  ctx.id = state.watches.at(-1).id;
  return ctx;
}

for (const kind of ['bundle', 'encrypted']) {
  test('a ' + kind + ' Full Vault export over the 96 MB import limit is not saved, says so plainly, keeps the reminder, and offers a labeled records only backup', async t => {
    const c = await fixture(t);
    // About 74 MB of photo bytes becomes about 99 MB of base64 text in the backup file.
    c.photos[c.id] = bigPhoto(74 * 1024 * 1024);
    const message = await c.run(kind);
    for (const d of c.downloads) {
      assert.ok(d.blob.size <= LIMIT, 'no downloaded file may be larger than the 96 MB import limit, got ' + d.blob.size);
    }
    assert.match(message, /larger than 96 MB/);
    assert.match(message, /cannot be imported/);
    assert.equal(c.gate.backupNeeded(), true, 'an export that cannot be imported must not clear the reminder');
    assert.equal(c.db.load().backed_up_on, '', 'an export that cannot be imported must not record a backup date');
    const records = c.downloads.find(d => /records-only/i.test(d.name ?? ''));
    assert.ok(records, 'a records only backup, named as records only, should be offered when it can be imported: ' + JSON.stringify(c.downloads.map(d => d.name)));
    const parsed = JSON.parse(await records.blob.text());
    assert.equal(parsed.watches.length, 1);
    assert.equal(parsed.vault_photos, undefined, 'records only backup carries no photos');
    assert.match(message, /records only/i);
    assert.match(message, /not a complete backup|does not include.*photos|without.*photos/i);
  });
}

test('Erase All does not accept a backup file over the 96 MB import limit as the verified backup', async t => {
  const c = await fixture(t);
  const bundle = await c.backup.buildBundle(c);
  const text = JSON.stringify(bundle);
  const big = { name: 'big.json', size: LIMIT + 1, text: async () => text };
  await assert.rejects(c.backup.verifyBackupFileForErase(big, { db: c.db, latestPhotos: c.latestPhotos }), /96 MB/);
});

test('a Full Vault export within the 96 MB import limit still downloads and clears the reminder', async t => {
  const c = await fixture(t);
  const message = await c.run('bundle');
  assert.match(message, /Backup generated/);
  assert.equal(c.downloads.length, 1);
  assert.equal(c.gate.backupNeeded(), false);
});

test('an encrypted backup whose encrypted file is over 96 MB is refused even when the plain bundle fits', async t => {
  const c = await fixture(t);
  // About 70 MB of photo bytes is about 93 MB of base64 in the plain bundle, but about 124 MB once encrypted.
  c.photos[c.id] = bigPhoto(70 * 1024 * 1024);
  const bundle = await c.backup.buildBundle(c);
  const plainSize = new Blob([JSON.stringify(bundle, null, 2) + '\n']).size;
  assert.ok(plainSize <= LIMIT, 'plain bundle fits: ' + plainSize);
  const message = await c.run('encrypted');
  for (const d of c.downloads) assert.ok(d.blob.size <= LIMIT, 'downloaded ' + d.name + ' is ' + d.blob.size);
  assert.match(message, /encrypted Full Vault backup is larger than 96 MB/);
  assert.match(message, /cannot be imported/);
  assert.equal(c.gate.backupNeeded(), true);
  assert.ok(c.downloads.some(d => /records-only/.test(d.name ?? '')));
});

test('a collection records export with photos over 96 MB is not saved and offers the records only file', async t => {
  const c = await fixture(t);
  c.photos[c.id] = bigPhoto(74 * 1024 * 1024);
  await c.get('export-json').clickHandler();
  const message = c.get('backup-feedback').textContent;
  for (const d of c.downloads) assert.ok(d.blob.size <= LIMIT, 'downloaded ' + d.name + ' is ' + d.blob.size);
  assert.match(message, /larger than 96 MB/);
  assert.match(message, /cannot be imported/);
  assert.ok(c.downloads.some(d => /records-only/.test(d.name ?? '')), JSON.stringify(c.downloads.map(d => d.name)));
  assert.equal(c.gate.backupNeeded(), true);
});
