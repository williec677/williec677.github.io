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
    // Exercise the app import path. A merge that adds records invalidates even
    // an overdue receipt inherited from an empty legacy collection.
    c.storage.removeItem(COLLECTION);
    c.storage.removeItem(PREFS);
    if (n === '11') c.storage.setItem(COLLECTION + ':legacy-backup', '2020-01-01');
    assert.equal(c.db.load().watches.length, 0);
    await importRecords(c, records, 'merge');
    assert.equal(c.db.load().watches[0].id, c.id);
    assert.deepEqual(getArchive(c), {});
    due(c);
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

const COLLECTION = 'mrtictoctalk:collection:v1';

// Separate storage prototypes model separate browsing contexts with one backing store.
async function encryptedTabs(t, c) {
  const a = await load('app/collection-store.js');
  const b = await import(pathToFileURL(path.join(root, 'app/collection-store.js')).href + '?second-tab');
  class OtherStorage extends MemoryStorage {
    get length() { return this.m.size; }
  }
  const other = new OtherStorage();
  other.m = c.storage.m;
  a.install(c.storage);
  t.after(() => { b._debug.reset(other); a._debug.reset(c.storage); });
  await a.enableEncryption(PASS);
  b.install(other);
  await b.unlock(PASS);
  const second = c.shared.openCollection(other);
  async function saveOther() {
    await second.add({...item, model:'Second tab'}, second.load().revision);
    await b.verifyPersisted();
  }
  return { a, b, second, saveOther };
}

for (const kind of ['bundle', 'encrypted']) {
  test(kind + ' cannot overwrite an encrypted watch verified in a second tab', async t => {
    const c = await fixture(t);
    const { a, saveOther } = await encryptedTabs(t, c);
    c.mutate = saveOther;
    assert.equal(await c.run(kind), changed);
    assert.equal(c.files.length, 1);
    assert.equal(c.db.load().watches[1].model, 'Second tab');
    await a.lock();
    await a.unlock(PASS);
    assert.equal(c.db.load().watches[1].model, 'Second tab');
    due(c);
  });

  for (const protectedVault of [false, true]) {
    test(kind + ' rolls back a receipt after Wishlist changes under the collection lock, encryption ' + protectedVault, async t => {
      const c = await fixture(t);
      const previous = protectedVault ? '2020-01-01' : '';
      if (previous) await c.db.restore({...c.db.load(), backed_up_on:previous}, 'replace', c.db.load().revision);
      const tabs = protectedVault ? await encryptedTabs(t, c) : null;
      const {openWishlist} = await load('app/wishlist.mjs');
      const waiting = Promise.withResolvers();
      const original = c.db.markBackedUp;
      c.db.markBackedUp = revision => {
        const result = original(revision);
        waiting.resolve();
        return result;
      };
      let task;
      await navigator.locks.request(COLLECTION, async () => {
        task = c.run(kind);
        await waiting.promise;
        await openWishlist().merge([wanted]);
      });
      assert.equal(await task, changed);
      if (tabs) { await tabs.a.lock(); await tabs.a.unlock(PASS); }
      assert.deepEqual(openWishlist().load(), [wanted]);
      assert.equal(c.db.load().backed_up_on, previous);
      assert.equal(c.shared.needsBackup(c.db.load()), true);
      assert.equal(c.files.length, 1);
    });
  }
}

test('a stale encrypted commit, retry and passphrase change preserve both tabs', async t => {
  const c = await fixture(t);
  const {a, b, saveOther} = await encryptedTabs(t, c);
  await saveOther();
  const committed = c.storage.m.get(a.SEALED_KEY);
  c.storage.setItem(WISH, JSON.stringify([wanted]));
  await assert.rejects(a.flush(), /another tab.*reload/);
  await assert.rejects(a.changePassphrase(PASS, 'new passphrase'), /another tab.*reload/);
  assert.equal(c.storage.m.get(a.SEALED_KEY), committed);
  assert.equal(a.hasUnsavedChanges(), true);
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)), [wanted]);
  await b.verifyPersisted();
});

test('receipt rollback retries on a new revision and preserves the newest records', async t => {
  const c = await fixture(t);
  const mark = c.db.markBackedUp;
  c.db.markBackedUp = async revision => {
    await mark(revision);
    c.photos[c.id] = 'data:image/jpeg;base64,AA==';
  };
  const restore = c.db.restore;
  let attempts = 0;
  c.db.restore = async (...args) => {
    if (++attempts === 1) {
      await edit({model:'Updated while rolling back'})(c);
      throw Error('Revision changed');
    }
    return restore(...args);
  };
  assert.equal(await c.run('bundle'), changed);
  assert.equal(attempts, 2);
  assert.equal(c.db.load().watches[0].model, 'Updated while rolling back');
  due(c);
});

async function importRecords(c, data, mode) {
  globalThis.window = { confirm: () => true };
  c.get('restore-mode').value = mode;
  c.get('backup-file').files = [new Blob([JSON.stringify(data)])];
  try {
    await c.get('backup-import').submitHandler({preventDefault() {}});
    assert.match(c.get('backup-feedback').textContent, /collection imported/);
  } finally { delete globalThis.window; }
}

for (const older of [false, true]) {
  for (const scenario of ['empty', 'populated', 'replace', 'unchanged']) {
    test((older ? 'legacy' : 'current') + ' records import into ' + scenario + ' collection', async t => {
      const c = await fixture(t);
      await c.db.markBackedUp(c.db.load().revision);
      const date = c.db.load().backed_up_on;
      await c.run('json');
      const file = JSON.parse(await c.files[0].text());
      assert.equal(file.backed_up_on, '');
      if (older) file.backed_up_on = c.shared.today();
      if (scenario === 'empty') await c.db.clear(c.db.load().revision);
      if (scenario === 'populated') file.watches[0].id = 'additional';
      await importRecords(c, file, scenario === 'replace' ? 'replace' : 'merge');
      assert.equal(c.db.load().watches.length, scenario === 'populated' ? 2 : 1);
      if (scenario === 'unchanged') assert.equal(c.db.load().backed_up_on, date);
      else due(c);
    });
  }
}

test('Full Vault import never takes its complete date from the file', async t => {
  const c = await fixture(t);
  const bundle = await c.backup.buildBundle(c);
  assert.equal(bundle.collection.backed_up_on, c.shared.today());
  await c.db.clear(c.db.load().revision);
  await c.backup.importBundle(bundle, c);
  assert.equal(c.db.load().watches[0].id, c.id);
  due(c);
});

for (const kind of ['bundle', 'encrypted']) {
  test(kind + ' confirms an unchanged receipt in encrypted storage after reopening', async t => {
    const c = await fixture(t);
    const {a} = await encryptedTabs(t, c);
    assert.match(await c.run(kind), /^Backup generated:/);
    await a.verifyPersisted();
    await a.lock();
    await a.unlock(PASS);
    assert.equal(c.db.load().backed_up_on, c.shared.today());
  });

  test(kind + ' refuses a stale encrypted receipt even after the final preflight', async t => {
    const c = await fixture(t);
    const {a, b, saveOther, second} = await encryptedTabs(t, c);
    const mark = c.db.markBackedUp;
    c.db.markBackedUp = async revision => {
      await saveOther();
      return mark(revision);
    };
    assert.equal(await c.run(kind), changed);
    assert.equal(c.files.length, 1);
    due(c);
    await b.lock();
    await b.unlock(PASS);
    assert.equal(second.load().watches[1].model, 'Second tab');
    assert.equal(second.load().backed_up_on, '');
    assert.match(a.status().lastWriteError, /another tab.*reload/);
  });
}

test('failed receipt rollback keeps the reminder visible after retries', async t => {
  const c = await fixture(t);
  const reminder = Object.assign(document.createElement('p'), {id:'backup-reminder', hidden:true});
  const mark = c.db.markBackedUp;
  c.db.markBackedUp = async revision => {
    await mark(revision);
    setArchive(c, {[c.id]:sold});
  };
  const restore = t.mock.method(c.db, 'restore', async () => { throw Error('Storage busy'); });
  assert.equal(await c.run('bundle'), changed);
  assert.equal(restore.mock.callCount(), 3);
  assert.equal(reminder.hidden, false);
});
