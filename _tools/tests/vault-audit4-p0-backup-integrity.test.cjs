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

const PREFS = 'mrtictoctalk:app-prefs:v1';
const PASS = 'correct horse battery staple';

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

const STATUS = 'mrtictoctalk:app-export-status:v1';
const WISH = 'mrtictoctalk:app-wishlist:v1';
const item = { brand: 'Casio', model: 'Digital', reference: 'F91' };
const wanted = { ...item, id: 'wanted', target: null };
const sold = { reason: 'sold', archived_on: '2026-01-01' };
const changed = 'Your backup was generated successfully. Your collection changed while the backup was being created. Generate another backup to include the latest changes.';

async function fixture(t) {
  const storage = globalThis.localStorage = new MemoryStorage();
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const organize = await load('app/vault-organize.mjs');
  const db = shared.openCollection(storage);
  const dom = mockDOM();
  for (const id of ['backup-file','backup-feedback','clear-backup-file','export-json','export-csv',
    'export-wishlist','import-backup','restore-mode','recovery','backup-import','recommended-backup-anchor']) {
    Object.assign(document.createElement('input'), { id, files: [] });
  }
  const ctx = { storage, shared, backup, organize, db, ...dom, photos: {}, files: [],
    reload() {}, refreshControls() {}, reads: 0,
    latestPhotos: async () => ({ exportAll: async () => {
      const out = { ...ctx.photos };
      if (++ctx.reads === 1) await ctx.mutate?.();
      return out;
    } }) };
  ctx.watch = await addWatch(ctx, item);
  ctx.id = ctx.watch.id;
  const timer = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (...args) => timer(...args).unref());
  t.mock.method(URL, 'createObjectURL', blob => {
    if (ctx.downloadError) throw Error('Download failed');
    ctx.files.push(blob);
    ctx.onDownload?.();
    return 'blob:test';
  });
  backup.setupBackup(ctx);
  backup.setupBundleTools(ctx);
  ctx.run = async (kind, cancel = false) => {
    const task = dom.get('export-' + kind).clickHandler();
    if (kind === 'encrypted' && dom.get('vault-backup-passphrase')) {
      if (cancel) dom.elements.find(el => el.textContent === 'Cancel').clickHandler();
      else {
        dom.get('vault-backup-passphrase').value = dom.get('vault-backup-passphrase-confirm').value = PASS;
        dom.elements.find(el => el.tag === 'form').submitHandler({ preventDefault() {} });
      }
    }
    await task;
    return dom.elements.find(el => el.className === 'bundle-feedback').textContent;
  };
  return ctx;
}

function due(c) {
  assert.equal(c.db.load().backed_up_on, '');
  assert.equal(c.shared.needsBackup(c.db.load()), true);
  assert.match(c.get('bundle-backup-status').textContent, /No complete backup recorded yet/);
}

for (const n of ['01','02','03','04','11']) test('TEST ' + n + ' collection records export and status isolation', async t => {
  const c = await fixture(t);
  if (n === '02') setArchive(c, { [c.id]: sold });
  if (n === '03') c.storage.setItem(WISH, JSON.stringify([wanted]));
  if (n === '04') c.storage.setItem(PREFS, JSON.stringify({archive_status_history: {
    [c.id]: [{status:'archived', at:'2026-01-01T00:00:00.000Z', ...sold}] }}));
  const before = c.db.load();
  await c.run('json');
  const raw = await c.files[0].text();
  const records = JSON.parse(raw);
  assert.equal(records.watches[0].id, c.id);
  for (const key of ['prefs','archived','archive_status_history','wishlist']) assert.ok(!(key in records));
  assert.deepEqual(c.db.load(), before);
  const dates = {json:c.shared.today()};
  assert.deepEqual(JSON.parse(c.storage.getItem(STATUS)), dates);
  if (n === '02' || n === '11') {
    const html = read('app/index.html');
    assert.match(html, /id="export-json"[^>]*aria-describedby="collection-records-export-warning unencrypted-export-warning">Export Collection Records Only<\/button>/);
    assert.ok(html.includes('<p id="collection-records-export-warning">This export contains individual collection records and selected supporting information. It does not preserve every Vault setting, archive classification or Wishlist entry. Use a Full Vault backup to transfer your entire collection.</p>'));
    const target = new MemoryStorage();
    const db = c.shared.openCollection(target);
    const {splitBackup} = await load('assets/js/vault-wear-log.js');
    const {splitPhotos} = await load('assets/js/vault-photos.js');
    const incoming = c.shared.parseBackup(splitBackup(splitPhotos(raw).rest).main);
    // Merge into an empty collection with an existing overdue receipt.
    if (n === '11') target.setItem('mrtictoctalk:collection:v1:legacy-backup', '2020-01-01');
    await db.restore(incoming, 'merge', db.load().revision);
    assert.equal(db.load().watches[0].id, c.id);
    assert.deepEqual(getArchive({...c, storage:target}), {});
    if (n === '11') {
      assert.equal(db.load().backed_up_on, '2020-01-01');
      assert.equal(c.shared.needsBackup(db.load()), true);
    }
  }
  if (n === '03' || n === '04') {
    const kind = n === '03' ? 'wishlist' : 'csv';
    await c.run(kind);
    dates[kind] = c.shared.today();
    assert.deepEqual(JSON.parse(c.storage.getItem(STATUS)), dates);
    if (kind === 'wishlist') assert.deepEqual(JSON.parse(await c.files[1].text()).watches, [wanted]);
  }
  for (const [key,label] of Object.entries({json:'collection records', wishlist:'Wishlist', csv:'spreadsheet'})) {
    assert.equal(c.get('export-status-' + key).textContent, 'Last ' + label + ' export: ' + (dates[key] || 'not recorded yet') + '.');
  }
  due(c);
});

test('Erase All removes the separate export dates', async t => {
  const c = await fixture(t);
  await c.run('csv');
  assert.ok(c.storage.getItem(STATUS));
  const {permanentlyEraseAllData} = await load('app/erase.js');
  await permanentlyEraseAllData({ localStorage:c.storage });
  assert.equal(c.storage.getItem(STATUS), null);
});

const edit = patch => c => c.db.update({...c.watch, ...patch}, c.db.load().revision);
const write = (key,value) => c => c.storage.setItem('mrtictoctalk:' + key, JSON.stringify(value));
const mutations = {
  '05 add': c => addWatch(c, {...item,model:'New'}),
  '06 edit': edit({model:'Updated'}),
  '07 archive': c => setArchive(c, {[c.id]:sold}),
  '08 unarchive': c => setArchive(c, {}),
  '09 delete': c => c.db.remove(c.id, c.db.load().revision),
  '10 photo': c => { c.photos[c.id] = 'data:image/jpeg;base64,AA=='; },
  '12 Wishlist': c => c.storage.setItem(WISH, JSON.stringify([{...wanted,target:500}])),
  '12 valuation': edit({estimate:500}),
  '12 purchase': edit({purchase:400}),
  '12 service': c => c.db.update(c.shared.vaultEdit({services:[{date:'2025-01-01',description:'Repair',cost:100}]}, c.watch), c.db.load().revision),
  '12 serial': c => write('vault-extras:v1',{serials:{[c.id]:'AB123'}})(c),
  '12 Wrist Check': c => write('vault-extras:v1',{wear:{'2025-01-01':c.id}})(c),
  '12 history': write('app-value-history:v1',[{date:'2025-01-01',count:1,total_cents:100}]),
  '12 binders': write('app-binders:v1',{travel:[]}),
  '12 archive history': c => c.storage.setItem(PREFS, JSON.stringify({archive_status_history:{[c.id]:[{status:'active',at:'2025-01-01T00:00:00.000Z'}]}})),
  '12 recovery': write('app-before-replace:v1',{}),
  '12 dismissed': write('app-dismissed-ownership:v1',[]),
  '12 legacy': write('/collector-vault/:v1:old',{}),
  '18 collection': edit({model:'Other tab'}),
  '18 photo': c => { delete c.photos[c.id]; },
  '18 Wishlist': c => c.storage.removeItem(WISH),
  '18 prefs': c => c.storage.setItem(PREFS, '{"currency":"EUR"}')
};

for (const kind of ['bundle','encrypted']) {
  for (const [name, mutate] of Object.entries(mutations)) test('TEST ' + name + ' during ' + kind, async t => {
    const c = await fixture(t);
    if (name.startsWith('08')) setArchive(c, {[c.id]:sold});
    if (name.startsWith('09')) await addWatch(c, {...item,model:'Keep'});
    if (name.includes('Wishlist')) c.storage.setItem(WISH, JSON.stringify([wanted]));
    if (name === '18 photo') c.photos[c.id] = 'data:image/jpeg;base64,/9j/2Q==';
    const other = {...c, db:c.shared.openCollection(c.storage)};
    c.mutate = () => mutate(name.startsWith('18') ? other : c);
    assert.equal(await c.run(kind), changed);
    assert.equal(c.files.length, 1);
    assert.equal(c.reads, kind === 'encrypted' ? 3 : 2);
    due(c);
    if (name === '07 archive' || name === '06 edit') {
      const raw = await c.files[0].text();
      const bundle = JSON.parse(kind === 'encrypted' ? await (await load('app/crypto.mjs')).decryptBackup(raw,PASS) : raw);
      assert.equal(bundle.collection.watches[0].model, item.model);
      assert.deepEqual(bundle.prefs, {});
    }
  });

  for (const scenario of ['unchanged','partial date','receipt only']) test(kind + ' marks complete for ' + scenario, async t => {
    const c = await fixture(t);
    if (scenario === 'partial date') c.mutate = () => c.run('csv');
    if (scenario === 'receipt only') c.mutate = () => c.db.markBackedUp(c.db.load().revision);
    const mark = t.mock.method(c.db, 'markBackedUp');
    assert.match(await c.run(kind), /^Backup generated:/);
    assert.equal(mark.mock.callCount(), scenario === 'receipt only' ? 2 : 1);
    assert.equal(c.db.load().backed_up_on, c.shared.today());
    assert.equal(c.shared.needsBackup(c.db.load()), false);
    assert.equal(c.get('bundle-backup-status').textContent, 'Last complete Vault backup: ' + c.shared.today() + '.');
  });

  test(kind + ' detects a change at download', async t => {
    const c = await fixture(t);
    c.onDownload = () => setArchive(c, {[c.id]:sold});
    assert.equal(await c.run(kind), changed);
    due(c);
  });

  test(kind + ' handles stale receipt write', async t => {
    const c = await fixture(t);
    c.db.markBackedUp = async () => { throw Error('Stale revision'); };
    assert.equal(await c.run(kind), changed);
    due(c);
  });

  for (const failure of ['build','download','locked']) test('TEST 19 ' + kind + ' ' + failure, async t => {
    const c = await fixture(t);
    const security = await load('app/collection-store.js');
    if (failure === 'build') c.mutate = () => { throw Error('Snapshot failed'); };
    if (failure === 'download') c.downloadError = true;
    if (failure === 'locked') {
      const locked = new MemoryStorage();
      locked.setItem(security.SEALED_KEY, JSON.stringify({format:security.AT_REST_FORMAT}));
      security.install(locked);
      t.after(() => security._debug.reset(locked));
    }
    assert.match(await c.run(kind), /Snapshot failed|Download failed|Unlock your Vault first/);
    assert.equal(c.files.length, 0);
    due(c);
  });
}

test('TEST 19 encryption failure', async t => {
  const c = await fixture(t);
  t.mock.method(crypto.subtle,'encrypt',async () => { throw Error('Encryption failed'); });
  assert.match(await c.run('encrypted'), /Encryption failed/);
  assert.equal(c.files.length, 0);
  due(c);
});

test('TEST 20 encrypted cancellation', async t => {
  const c = await fixture(t);
  assert.equal(await c.run('encrypted',true), 'Encrypted export cancelled.');
  assert.equal(c.reads, 0);
  assert.equal(c.files.length, 0);
  due(c);
});

test('encrypted predownload check retains a change seen only during encryption', async t => {
  const c = await fixture(t);
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'encrypt', async (...args) => {
    setArchive(c, {[c.id]:sold});
    return encrypt(...args);
  });
  c.onDownload = () => c.storage.removeItem(PREFS);
  assert.equal(await c.run('encrypted'), changed);
  assert.equal(c.files.length, 1);
  due(c);
});

test('failed partial downloads leave export dates unset', async t => {
  const c = await fixture(t);
  c.downloadError = true;
  for (const kind of ['json', 'wishlist', 'csv']) {
    await c.run(kind);
    assert.equal(c.get('backup-feedback').textContent, 'Download failed');
    assert.equal(c.storage.getItem(STATUS), null);
    due(c);
  }
});
