const { installSwStub } = require('./helpers/sw-stub.cjs');
installSwStub();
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

function installServiceWorkerMock() {
  if (globalThis.navigator?.serviceWorker?.__vaultMock) return;
  const worker = {
    postMessage(message, ports) {
      if (message?.type !== 'vault-open-windows') return;
      const path = globalThis.location?.pathname || '/app/';
      ports?.[0]?.postMessage({ paths: globalThis.__vaultOpenPaths || [path] });
    }
  };
  const sw = { controller: worker, getRegistration: async () => ({ active: worker }), __vaultMock: true };
  Object.defineProperty(globalThis.navigator, 'serviceWorker', { configurable: true, value: sw });
}

async function fixture(t) {
  installServiceWorkerMock();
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
    assert.equal(c.reads, 2);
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
  await a._debug.enableEncryptionCore(PASS);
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
      assert.ok(c.shared.needsBackup(c.db.load()) || c.backup.backupNeeded());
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
  await assert.rejects(a._debug.changePassphraseCore(PASS, 'new passphrase'), /another tab.*reload/);
  assert.equal(c.storage.m.get(a.SEALED_KEY), committed);
  assert.equal(a.hasUnsavedChanges(), true);
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)), [wanted]);
  await b.verifyPersisted();
});

test('receipt invalidation preserves concurrent edits and keeps reminder without rollback retries', async t => {
  const c = await fixture(t);
  const mark = c.db.markBackedUp;
  c.db.markBackedUp = async revision => {
    await mark(revision);
    c.photos[c.id] = 'data:image/jpeg;base64,AA==';
    await edit({model:'Updated while verifying'})(c);
  };
  assert.equal(await c.run('bundle'), changed);
  assert.equal(c.db.load().watches[0].model, 'Updated while verifying');
  assert.equal(c.backup.backupNeeded(), true);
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
      if (scenario === 'empty') {
        await c.db.clear(c.db.load().revision);
        await importRecords(c, file, 'merge');
        assert.equal(c.db.load().watches.length, 1);
        due(c);
        return;
      }
      if (scenario === 'populated') file.watches[0].id = 'additional';
      globalThis.window = { confirm: () => true };
      c.get('restore-mode').value = scenario === 'replace' ? 'replace' : 'merge';
      c.get('backup-file').files = [new Blob([JSON.stringify(file)])];
      try {
        await c.get('backup-import').submitHandler({ preventDefault() {} });
        assert.match(c.get('backup-feedback').textContent, /Your Vault already has items/);
      } finally { delete globalThis.window; }
      assert.equal(c.db.load().watches.length, 1);
      assert.equal(c.db.load().backed_up_on, date);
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
    assert.equal(c.backup.backupNeeded(), true);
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
  assert.equal(await c.run('bundle'), changed);
  assert.equal(c.backup.backupNeeded(), true);
  assert.equal(reminder.hidden, false);
});

// Another tab tries to unlock. Delay only the completion of that decrypt
// so the first tab's Turn Off request queues, then use Lock Vault.
test('Split review a queued Turn Off must not empty the Vault when locked', async t => {
  const c = await fixture(t);
  const {a,b} = await encryptedTabs(t,c);
  const watches = c.db.load().watches;
  await b.lock();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  const slow = t.mock.method(crypto.subtle,'decrypt', async (...args)=>{
    slow.mock.restore();
    started.resolve();
    await release.promise;
    return decrypt(...args);
  });
  const sibling = assert.rejects(b.unlock('mistyped passphrase'), /passphrase/i);
  await started.promise;
  let done = false;
  const disabling = a.disableEncryption(PASS).catch(()=>{ /* Cancellation is safe. */ }).finally(()=>{ done = true; });
  const limit = Date.now() + 10_000;
  try {
    while (!done && !(await navigator.locks.query()).pending.some(lock=>lock.name===a.SEALED_KEY)) {
      assert.ok(Date.now() < limit, 'Timed out waiting for Turn Off to queue');
      await require('node:timers/promises').setTimeout(2);
    }
    if (!done) await a.lock();
  } finally { release.resolve(); }
  await Promise.all([sibling,disabling]);
  a._debug.reset(c.storage);
  a.install(c.storage);
  if (a.status().locked) await a.unlock(PASS);
  assert.deepEqual(c.db.load().watches,watches);
});

function useAsyncLockCallbacks(t) {
  // Return a rejected promise for a stale revision even on Node versions
  // where a synchronously throwing lock callback can strand the next request.
  const request = navigator.locks.request.bind(navigator.locks);
  t.mock.method(navigator.locks, 'request', (name, options, work) => typeof options === 'function' ? request(name, async lock => options(lock)) : request(name, options, async lock => work(lock)));
}

test('Split review a date reset that loses three revision races must preserve the other tab’s watch', async t => {
  const c = await fixture(t);
  await c.db.markBackedUp(c.db.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches.push({...c.watch, id:'imported', model:'Import'});
  const other = c.shared.openCollection(c.storage);
  useAsyncLockCallbacks(t);
  const restore = c.db.restore;
  let saved, edits = 0;
  c.db.restore = async (data,mode,expected) => {
    if (mode === 'merge') {
      const result = await restore(data,mode,expected);
      const state = await other.add({...item,model:'Other tab'},other.load().revision);
      saved = state.watches.at(-1);
      return result;
    }
    if (saved && edits < 3) {
      await other.update({...saved, notes:'Sibling edit ' + ++edits},other.load().revision);
    }
    return restore(data,mode,expected);
  };
  globalThis.window = {confirm:()=>true};
  c.get('restore-mode').value = 'merge';
  c.get('backup-file').files = [new Blob([JSON.stringify(source)])];
  try {
    await c.get('backup-import').submitHandler({preventDefault(){}});
    const limit = Date.now() + 10_000;
    while (c.get('backup-feedback').textContent === 'Working on your backup…') {
      assert.ok(Date.now() < limit, 'Timed out waiting for import');
      await require('node:timers/promises').setTimeout(1);
    }
  } finally { delete globalThis.window; }
  assert.match(c.get('backup-feedback').textContent, /Your Vault already has items/);
  assert.equal(other.load().watches.length, 1);
  assert.equal(other.load().watches[0].id, c.id);
});

for (const kind of ['bundle','encrypted']) for (const mode of ['replace','merge']) {
  test('Split review '+kind+' does not restore a date invalidated by a concurrent records '+mode,async t=>{
    const c = await fixture(t);
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate()-1);
    await c.db.restore({...c.db.load(),backed_up_on:c.shared.today(yesterday)},'replace',c.db.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches.push({...c.watch,id:'other',model:'Other'});
    c.elements.splice(c.elements.indexOf(c.get('bundle-tools')));
    let imported;
    const latestPhotos = async ()=>({
      exportAll: async ()=>{
        if (!imported && c.db.load().backed_up_on===c.shared.today()) {
          globalThis.window = { confirm: () => true };
          c.get('restore-mode').value = mode;
          c.get('backup-file').files = [new Blob([JSON.stringify(source)])];
          try { await c.get('backup-import').submitHandler({ preventDefault() {} }); }
          finally { delete globalThis.window; }
          assert.match(c.get('backup-feedback').textContent, /Your Vault already has items/);
          await c.db.add({ ...item, model: 'Other' }, c.db.load().revision);
          await c.db.restore({ ...c.db.load(), backed_up_on: '' }, 'replace', c.db.load().revision);
          imported = c.db.load();
        }
        return {};
      }
    });
    c.backup.setupBundleTools({...c,latestPhotos});
    assert.equal(await c.run(kind),changed);
    assert.equal(imported.watches.length,2);
    assert.equal(imported.backed_up_on,'');
    assert.deepEqual(c.db.load().watches,imported.watches);
    due(c);
  });
}

for (const kind of ['bundle','encrypted']) {
  test('Split review '+kind+' photo replacement during the final read must invalidate the receipt',async t=>{
    const c = await fixture(t);
    const {createPhotoStore,jpegFromDataUrl} = await load('assets/js/vault-photos.js');
    const records = new Map();
    const adapter = {
      getAll: async ()=>[...records.values()],
      put: async row=>records.set(row.id,row)
    };
    const sibling = c.backup.trackPhotoStore(createPhotoStore(adapter));
    const save = data=>{
      const full = jpegFromDataUrl(data);
      return sibling.set(c.id,{full,thumb:full,width:1,height:1});
    };
    const first = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
    const later = first.replace('AD8AVN//2Q==','AD8ASt//2Q==');
    await save(first);
    // Configure the same export buttons with a new photo cache on each call,
    // just like latestPhotos() in app.js. Ignore the thumbnail object URLs.
    c.files.length = 0;
    t.mock.method(URL,'createObjectURL',blob=>{
      if (blob.type==='application/json') c.files.push(blob);
      return 'blob:test';
    });
    c.elements.splice(c.elements.indexOf(c.get('bundle-tools')));
    let replaced = false;
    const latestPhotos = async ()=>{
      const reader = createPhotoStore(adapter);
      await reader.init();
      return reader;
    };
    c.backup.setupBundleTools({...c,latestPhotos});
    const read = Blob.prototype.arrayBuffer;
    t.mock.method(Blob.prototype,'arrayBuffer',async function(){
      const bytes = await read.call(this);
      if (!replaced && this.type==='image/jpeg' && c.db.load().backed_up_on) {
        replaced = true;
        await save(later);
      }
      return bytes;
    });
    const answer = await c.run(kind);
    assert.ok(replaced);
    assert.deepEqual(await (await latestPhotos()).exportAll(),{[c.id]:later});
    const raw = await c.files[0].text();
    const bundle = JSON.parse(kind==='encrypted' ? await (await load('app/crypto.mjs')).decryptBackup(raw,PASS) : raw);
    assert.equal(bundle.collection.vault_photos.photos[c.id],first);
    assert.deepEqual([answer,c.backup.backupNeeded() || c.shared.needsBackup(c.db.load())],[changed,true]);
  });
}

test('Split review A a failed undo must leave a durable reminder after reopening', async t => {
  const c = await fixture(t);
  const mark = c.db.markBackedUp;
  useAsyncLockCallbacks(t);
  const other = c.shared.openCollection(c.storage);
  const restore = c.db.restore;
  let edits = 0;
  c.db.restore = async (...args) => {
    if (edits < 3) await other.update({...c.watch, notes:'Other tab ' + ++edits},other.load().revision);
    return restore(...args);
  };
  c.db.markBackedUp = async revision => {
    await mark(revision);
    setArchive(c, {[c.id]:sold});
  };
  assert.equal(await c.run('bundle'), changed);
  const reopened = c.shared.openCollection(c.storage).load();
  assert.ok(c.shared.needsBackup(reopened) || c.backup.backupNeeded());
});

test('Split review B a receipt that lands before rejection must not hide a Wishlist change', async t => {
  const c = await fixture(t);
  const mark = c.db.markBackedUp;
  c.db.markBackedUp = async revision => {
    await mark(revision);
    c.storage.setItem(WISH, JSON.stringify([wanted]));
    throw Error('Receipt acknowledgement failed');
  };
  assert.equal(await c.run('bundle'), changed);
  const reopened = c.shared.openCollection(c.storage).load();
  assert.ok(c.shared.needsBackup(reopened) || c.backup.backupNeeded());
});

test('Gap C supporting data only imports flag a new complete backup without changing records', async t => {
  const c = await fixture(t);
  assert.equal(await c.run('bundle'), 'Backup generated: your unencrypted Full Vault bundle is ready to download. Keep it private.');
  assert.equal(c.backup.backupNeeded(), false);

  // Wishlist only import into a populated Vault is refused without changing storage.
  globalThis.window = { confirm: () => true };
  const { wishlistBackup } = await load('app/wishlist.mjs');
  c.get('backup-file').files = [new Blob([wishlistBackup([wanted])])];
  try {
    await c.get('backup-import').submitHandler({ preventDefault() {} });
  } finally { delete globalThis.window; }
  assert.match(c.get('backup-feedback').textContent, /Your Vault already has items/);
  assert.equal(c.storage.getItem(WISH), null);

  // Into an empty Vault, Wishlist import sets backupNeeded and partial exports never clear it.
  await c.db.clear(c.db.load().revision);
  globalThis.window = { confirm: () => true };
  c.get('backup-file').files = [new Blob([wishlistBackup([wanted])])];
  try {
    await c.get('backup-import').submitHandler({ preventDefault() {} });
  } finally { delete globalThis.window; }
  assert.match(c.get('backup-feedback').textContent, /Wishlist imported/);
  assert.equal(c.backup.backupNeeded(), true);
  await c.run('json');
  await c.run('csv');
  await c.run('wishlist');
  assert.equal(c.backup.backupNeeded(), true);
});

test('failed import date reset keeps imported and sibling watches and persists reminder across reload', async t => {
  const c = await fixture(t);
  await c.db.markBackedUp(c.db.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches.push({ ...c.watch, id: 'imported-reload', model: 'Imported' });
  await c.db.clear(c.db.load().revision);
  const other = c.shared.openCollection(c.storage);
  const restore = c.db.restore;
  let saved;
  c.db.restore = async (data, mode, expected) => {
    if (mode === 'merge') {
      const result = await restore(data, mode, expected);
      const state = await other.add({ ...item, model: 'Sibling watch' }, other.load().revision);
      saved = state.watches.at(-1);
      return result;
    }
    throw Error('Storage busy');
  };
  await importRecords(c, source, 'merge');
  const reopened = c.shared.openCollection(c.storage).load();
  assert.ok(reopened.watches.some(row => row.id === 'imported-reload'));
  assert.ok(reopened.watches.some(row => row.id === saved.id));
  assert.equal(reopened.backed_up_on, ''); // With #238 the merge clears backed_up_on when records change, so the date is already empty; the reminder stays on.
  assert.equal(c.backup.backupNeeded(), true);
  // app/app.js reminder honours backup_needed even when backed_up_on is today.
  assert.match(read('app/app.js'), /backupNeeded\(\)/);
});

test('verified Full Vault and encrypted backups clear backup_needed, while changed backups keep it', async t => {
  const c = await fixture(t);
  const reminder = Object.assign(document.createElement('p'), { id: 'backup-reminder', hidden: true });
  const mark = c.db.markBackedUp;
  c.db.markBackedUp = async revision => {
    await mark(revision);
    setArchive(c, { [c.id]: sold });
  };
  assert.equal(await c.run('bundle'), changed);
  assert.equal(reminder.hidden, false);
  assert.equal(c.backup.backupNeeded(), true);

  // Restore real methods. A changed export must not clear backup_needed.
  c.db.markBackedUp = mark;
  c.reads = 0;
  c.mutate = () => c.storage.setItem(WISH, JSON.stringify([wanted]));
  assert.equal(await c.run('bundle'), changed);
  assert.equal(c.backup.backupNeeded(), true);

  // A verified unencrypted Full Vault backup clears backup_needed.
  c.mutate = null;
  assert.equal(await c.run('bundle'), 'Backup generated: your unencrypted Full Vault bundle is ready to download. Keep it private.');
  assert.equal(c.backup.backupNeeded(), false);

  // Change the Wishlist so a backup is needed again, then verify an encrypted Full Vault backup clears it.
  c.storage.setItem(WISH, JSON.stringify([{ ...wanted, model: 'Changed again' }]));
  assert.equal(c.backup.backupNeeded(), true);
  assert.equal(await c.run('encrypted'), 'Backup generated: your encrypted Full Vault backup is ready. It cannot be opened without the passphrase, and a lost passphrase cannot be recovered.');
  assert.equal(c.backup.backupNeeded(), false);
});

test('Erase All clears backup_needed and unavailable status storage never loses data', async t => {
  const c = await fixture(t);
  await c.db.markBackedUp(c.db.load().revision);
  c.storage.setItem(WISH, JSON.stringify([wanted]));
  assert.equal(c.backup.backupNeeded(), true);
  const { permanentlyEraseAllData } = await load('app/erase.js');
  await permanentlyEraseAllData({ localStorage: c.storage });
  assert.equal(c.storage.getItem(STATUS), null);
  assert.equal(c.storage.getItem(c.backup.CHANGE_SEQ_KEY), null);

  // If EXPORT_STATUS writes fail, a Wishlist import still succeeds and preserves data.
  const c2 = await fixture(t);
  await c2.db.clear(c2.db.load().revision);
  c2.storage.failOn = key => key === STATUS;
  globalThis.window = { confirm: () => true };
  const { wishlistBackup } = await load('app/wishlist.mjs');
  c2.get('backup-file').files = [new Blob([wishlistBackup([wanted])])];
  try {
    await c2.get('backup-import').submitHandler({ preventDefault() {} });
  } finally { delete globalThis.window; }
  assert.match(c2.get('backup-feedback').textContent, /Wishlist imported/);
  assert.equal(JSON.parse(c2.storage.getItem(WISH)).length, 1);
});

for (const action of ['add','remove','Wishlist and photo save']) {
  test('E29 Full Vault photo comparison must preserve a sibling '+action+' before the first restore', async t => {
    const c = await fixture(t);
    useAsyncLockCallbacks(t);
    const other = c.shared.openCollection(c.storage);
    const extra = await addWatch(c,{...item, model:'Separate watch'});
    const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
    c.photos[c.id] = jpeg;
    const before = await c.backup.buildBundle(c);
    const bundle = structuredClone(before);
    // A normal restore can finish if a fix removes the pre-write wait.
    globalThis.createImageBitmap = async () => ({width:1,height:1});
    t.after(() => { delete globalThis.createImageBitmap; });
    const create = document.createElement;
    t.mock.method(document,'createElement', tag => tag === 'canvas' ? {
      getContext: () => ({fillRect(){},drawImage(){}}), toBlob: send => send(new Blob())
    } : create(tag));
    let wrote = false, sibling;
    const restore = c.db.restore;
    c.db.restore = (...args) => { wrote = true; return restore(...args); };
    const latestPhotos = async () => ({
      async exportAll() {
        if (!wrote && !sibling && c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY)) {
          if (action === 'Wishlist and photo save') {
            const {openWishlist} = await load('app/wishlist.mjs');
            await openWishlist().merge([wanted]);
            c.photos[extra.id] = jpeg;
            assert.deepEqual(openWishlist().load(),[wanted]);
          }
          const rev = other.load().revision;
          const accepted = action !== 'remove'
            ? await other.add({...item,model:'Sibling'},rev)
            : await other.remove(extra.id,rev);
          sibling = accepted.watches;
          assert.deepEqual(other.load().watches,sibling);
        }
        return {...c.photos};
      },
      async set() {},
      async remove(id) { delete c.photos[id]; }
    });
    await assert.rejects(c.backup.restoreVerifiedBundle(bundle, before, { ...c, latestPhotos }), /Your Vault already has items/);
    assert.equal(other.load().watches.length, 2);
  });
}

test('E29 import second photo read must not drop an acknowledged sibling note', async t => {
  const c=await fixture(t);
  useAsyncLockCallbacks(t);
  c.photos[c.id]='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
  const before=await c.backup.buildBundle(c);
  const bundle=structuredClone(before);
  const other=c.shared.openCollection(c.storage);
  globalThis.createImageBitmap=async()=>({width:1,height:1});
  t.after(()=>{delete globalThis.createImageBitmap});
  const createElement=document.createElement;
  t.mock.method(document,'createElement',tag=>tag!=='canvas'?createElement(tag):({
    getContext:()=>({fillRect(){},drawImage(){}}), toBlob:cb=>cb(new Blob(['thumb']))
  }));
  const note='Entered in second tab';
  let reads=0, stored;
  const latestPhotos=async()=>{
    // First call snapshots for the journal, the second is the first photo load within the import.
    if(++reads===2){
      const record=other.load();
      assert.equal(record.watches[0].notes,'');
      await other.update({...record.watches[0],notes:note},record.revision);
      stored=other.load().watches[0].notes;
    }
    return {exportAll:async()=>({...c.photos}),set:async (id,{full})=>{
      c.photos[id]='data:image/jpeg;base64,'+Buffer.from(await full.arrayBuffer()).toString('base64');
    }};
  };
  await assert.rejects(c.backup.restoreVerifiedBundle(bundle, before, { ...c, latestPhotos }), /Your Vault already has items/);
  assert.equal(other.load().watches.length, 1);
});

for (const kind of ['bundle','encrypted']) for (const mode of ['replace','merge']) {
  test('E29 race '+kind+' undo retry after imported records '+mode+' must preserve a cleared date',async t=>{
    const c = await fixture(t);
    useAsyncLockCallbacks(t);
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate()-1);
    const previous = c.shared.today(yesterday);
    await c.db.restore({...c.db.load(),backed_up_on:previous},'replace',c.db.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches.push({...c.watch,id:'additional',model:'Other'});
    const mark = c.db.markBackedUp;
    let imported;
    c.db.markBackedUp = async rev => {
      const result = await mark(rev);
      c.storage.setItem(WISH, JSON.stringify([wanted]));
      globalThis.window = { confirm: () => true };
      c.get('restore-mode').value = mode;
      c.get('backup-file').files = [new Blob([JSON.stringify(source)])];
      try { await c.get('backup-import').submitHandler({ preventDefault() {} }); }
      finally { delete globalThis.window; }
      assert.match(c.get('backup-feedback').textContent, /Your Vault already has items/);
      await c.db.add({ ...item, model: 'Other' }, c.db.load().revision);
      await c.db.restore({ ...c.db.load(), backed_up_on: '' }, 'replace', c.db.load().revision);
      imported = c.db.load();
      return result;
    };
    assert.equal(await c.run(kind),changed);
    assert.equal(imported.watches.length,2);
    assert.equal(imported.backed_up_on,'');
    assert.deepEqual(c.db.load().watches,imported.watches);
    assert.equal(c.db.load().backed_up_on,'');
  });
}

for (const kind of ['bundle','encrypted']) {
  test('E29 race '+kind+' photo replacement during the final read must invalidate the receipt',async t=>{
    const c = await fixture(t);
    assert.equal(c.db.load().backed_up_on, '');
    const {createPhotoStore,jpegFromDataUrl} = await load('assets/js/vault-photos.js');
    const records = new Map();
    const adapter = {
      getAll: async ()=>[...records.values()],
      put: async row=>records.set(row.id,row)
    };
    const sibling = c.backup.trackPhotoStore(createPhotoStore(adapter));
    const save = data=>{
      const full = jpegFromDataUrl(data);
      return sibling.set(c.id,{full,thumb:full,width:1,height:1});
    };
    const first = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
    const later = first.replace('AD8AVN//2Q==','AD8ASt//2Q==');
    await save(first);
    // Configure the same export buttons with a new photo cache on each call,
    // just like latestPhotos() in app.js. Ignore the thumbnail object URLs.
    c.files.length = 0;
    t.mock.method(URL,'createObjectURL',blob=>{
      if (blob.type==='application/json') c.files.push(blob);
      return 'blob:test';
    });
    c.elements.splice(c.elements.indexOf(c.get('bundle-tools')));
    let replaced = false, postReads = 0;
    const latestPhotos = async ()=>{
      const reader = createPhotoStore(adapter);
      await reader.init();
      return reader;
    };
    c.backup.setupBundleTools({...c,latestPhotos});
    const read = Blob.prototype.arrayBuffer;
    t.mock.method(Blob.prototype,'arrayBuffer',async function(){
      const bytes = await read.call(this);
      if (!replaced && this.type==='image/jpeg' && c.db.load().backed_up_on && ++postReads === 1) {
        replaced = true;
        await save(later);
      }
      return bytes;
    });
    const answer = await c.run(kind);
    assert.ok(replaced);
    assert.deepEqual(await (await latestPhotos()).exportAll(),{[c.id]:later});
    const raw = await c.files[0].text();
    const bundle = JSON.parse(kind==='encrypted' ? await (await load('app/crypto.mjs')).decryptBackup(raw,PASS) : raw);
    assert.equal(bundle.collection.vault_photos.photos[c.id],first);
    assert.deepEqual([answer,c.backup.backupNeeded() || c.shared.needsBackup(c.db.load())],[changed,true]);
  });
}

for (const kind of ['bundle','encrypted']) {
  test('E29 closing Vault during final verification must preserve reminder and allow another '+kind,async t=>{
    const c = await fixture(t);
    const {a,b,saveOther} = await encryptedTabs(t,c);
    c.elements.splice(c.elements.indexOf(c.get('bundle-tools')));
    let raced=false;
    const latestPhotos = async ()=>({
      exportAll: async ()=>{
        if (!raced && c.db.load().backed_up_on === c.shared.today()) {
          raced=true;
          await b.refreshEncrypted();
          await saveOther();
          await a.lock();
        }
        return {};
      }
    });
    c.backup.setupBundleTools({...c,latestPhotos});
    const result = await c.run(kind).catch(e=>e.message);
    assert.ok(raced);
    await a.unlock(PASS);
    const reopened=c.db.load();
    assert.equal(reopened.watches.length,2);
    const raw = await c.files[0].text();
    const bundle = JSON.parse(kind==='encrypted' ? await (await load('app/crypto.mjs')).decryptBackup(raw,PASS) : raw);
    assert.equal(bundle.collection.watches.length,1);
    assert.deepEqual({
       needed:c.shared.needsBackup(reopened)||c.backup.backupNeeded(),
       disabled:c.get('export-bundle').disabled,
    }, {needed:true,disabled:false},result);
  });
}

for(const kind of ['bundle','encrypted']) {
  test('E29 midnight '+kind+' must not retain the first receipt when post-check extends after midnight',async t=>{
    const c=await fixture(t);
    t.mock.timers.enable({apis:['Date'],now:new Date(2026,10,2,23,59,59).getTime()});
    const start=c.shared.today();
    assert.equal(c.db.load().backed_up_on,'');
    const mark=c.db.markBackedUp;
    c.db.markBackedUp=async rev=>{
      const result=await mark(rev);
      assert.equal(c.db.load().backed_up_on,start);
      t.mock.timers.tick(2000);
      assert.notEqual(c.shared.today(),start);
      c.storage.setItem(WISH,JSON.stringify([wanted]));
      return result;
    };
    assert.equal(await c.run(kind),changed);
    const data=c.shared.openCollection(c.storage).load();
    assert.ok(c.shared.needsBackup(data) || c.backup.backupNeeded?.(), JSON.stringify([start,c.shared.today(),data.backed_up_on]));
  });
}

for (const kind of ['bundle','encrypted']) {
  test('E29 '+kind+' must keep a durable reminder if only the legacy receipt fits', async t => {
    const c = await fixture(t);
    useAsyncLockCallbacks(t);
    c.storage.removeItem(COLLECTION);
    c.storage.setItem(c.shared.FIND_KEY, JSON.stringify({
      format:c.shared.FORMAT, version:1, watches:[c.watch]
    }));
    assert.equal(c.db.load().watches.length,1);
    assert.ok(c.db.load().revision.startsWith('legacy:'));
    const used = m => [...m].reduce((n,[k,v])=>n+k.length+v.length,0);
    const limit = used(c.storage.m) + c.shared.BACKUP_KEY.length + c.shared.today().length;
    c.storage.failOn = (key,value) => used(new Map(c.storage.m).set(key,value)) > limit;
    // Photos use IndexedDB, so removing one requires no extra localStorage space.
    c.photos[c.id] = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
    const mark = c.db.markBackedUp;
    c.db.markBackedUp = async revision => {
      const receipt = await mark(revision);
      delete c.photos[c.id];
      return receipt;
    };
    const answer = await c.run(kind);
    const reopened = c.shared.openCollection(c.storage).load();
    assert.equal(reopened.watches.length,1);
    assert.ok(c.shared.needsBackup(reopened) || c.backup.backupNeeded(),
      JSON.stringify({answer, date:reopened.backed_up_on, status:c.storage.getItem(STATUS)}));
  });
}

for (const kind of ['bundle','encrypted']) {
  test('E29 '+kind+' receipt rejection after writing must keep a durable reminder with a recent prior date',async t=>{
    const c=await fixture(t);
    const yesterday=new Date();
    yesterday.setDate(yesterday.getDate()-1);
    await c.db.restore({...c.db.load(),backed_up_on:c.shared.today(yesterday)},'replace',c.db.load().revision);
    const mark=c.db.markBackedUp;
    c.db.markBackedUp=async revision=>{
      await mark(revision);
      c.storage.setItem(WISH,JSON.stringify([wanted]));
      throw Error('Receipt acknowledgement failed');
    };
    assert.equal(await c.run(kind),changed);
    const fresh=c.shared.openCollection(c.storage).load();
    assert.ok(c.backup.backupNeeded()||c.shared.needsBackup(fresh),JSON.stringify([fresh.backed_up_on,c.backup.backupNeeded()]));
  });
}

test('E29 overlapping exports should keep the newer verified receipt',async t=>{
  const c=await fixture(t);
  useAsyncLockCallbacks(t);
  const mark=c.db.markBackedUp;
  let nested;
  c.db.markBackedUp=async revision=>{
    c.db.markBackedUp=mark;
    const firstDoc=globalThis.document;
    const second=mockDOM();
    for(const id of ['recommended-backup-anchor','backup-feedback'])Object.assign(document.createElement('div'),{id});
    try{
      c.backup.setupBundleTools({...c,db:c.shared.openCollection(c.storage)});
      await second.get('export-bundle').clickHandler();
      nested=second.elements.find(n=>n.className==='bundle-feedback').textContent;
    }finally{globalThis.document=firstDoc}
    return mark(revision);
  };
  const outer=await c.run('bundle');
  assert.match(nested,/^Backup generated:/);
  assert.equal(c.files.length,2);
  assert.equal(c.db.load().backed_up_on,c.shared.today(),JSON.stringify([outer,nested]));
});

for (const kind of ['bundle', 'encrypted']) {
  test('Muse P1 #2 ' + kind + ' change during export when backed_up_on is already today keeps durable reminder', async t => {
    const c = await fixture(t);
    assert.equal(await c.run('bundle'), 'Backup generated: your unencrypted Full Vault bundle is ready to download. Keep it private.');
    assert.equal(c.db.load().backed_up_on, c.shared.today());
    assert.equal(c.backup.backupNeeded(), false);
    c.reads = 0;
    c.mutate = () => c.storage.setItem(WISH, JSON.stringify([wanted]));
    assert.equal(await c.run(kind), changed);
    const reopened = c.shared.openCollection(c.storage).load();
    assert.equal(reopened.backed_up_on, c.shared.today());
    assert.equal(c.backup.backupNeeded(), true);
  });
}

test('Muse P1 #1 lock and edits during Turn Off Protection await are blocked and failure scrubs plaintext', async t => {
  const c = await fixture(t);
  const paused = Promise.withResolvers(), release = Promise.withResolvers();
  const origIdb = globalThis.indexedDB, origStore = globalThis.IDBObjectStore;
  class FakeStore {
    getAll() { return { result: [] }; }
    put() { return {}; }
    delete() { return {}; }
    clear() { return {}; }
  }
  globalThis.IDBObjectStore = FakeStore;
  let blockClear = false;
  globalThis.indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = {
          transaction(_name, mode) {
            const store = new FakeStore();
            const tx = { objectStore: () => store };
            if (blockClear && mode === 'readwrite') {
              paused.resolve();
              release.promise.then(fail => {
                if (fail) { tx.error = Error('IDB fail'); tx.onerror?.(); }
                else tx.oncomplete?.();
              });
            } else {
              queueMicrotask(() => tx.oncomplete?.());
            }
            return tx;
          },
          close() {}
        };
        req.onsuccess?.();
      });
      return req;
    }
  };
  t.after(() => { globalThis.indexedDB = origIdb; globalThis.IDBObjectStore = origStore; });

  const a = await load('app/collection-store.js');
  a.install(c.storage);
  t.after(() => a._debug.reset(c.storage));
  await a._debug.enableEncryptionCore(PASS);
  const watches = c.db.load().watches;
  const sealedBefore = a._debug.rawGet(a.SEALED_KEY);
  await assert.rejects(a.disableEncryption(PASS), /Passphrase protection is paused/);
  assert.equal(a.status().enabled, true);
  assert.equal(a._debug.rawGet(a.SEALED_KEY), sealedBefore);
  assert.equal(a._debug.rawGet(COLLECTION), null);
  assert.deepEqual(c.db.load().watches, watches);
});

test('monotonic change counter: rolled-back import in tab A cannot let tab B export clear reminder', async t => {
  const c = await fixture(t);
  const bundle = await c.backup.buildBundle(c);
  bundle.collection.watches.push({ ...c.watch, id: 'from-import', model: 'Imported' });
  const tabB = c.shared.openCollection(c.storage);
  const seqStart = c.backup.readChangeSeq();
  c.reads = 0;
  c.mutate = async () => {
    // Tab A runs an import that writes and then rolls back on verification mismatch,
    // while Tab B saves a watch. The change counter must only move upward.
    await assert.rejects(
      c.backup.stagedImport(
        c.latestPhotos,
        () => c.backup.importBundle(bundle, { db: c.db, latestPhotos: c.latestPhotos }),
        async () => {
          await tabB.add({ ...item, model: 'Saved in tab B' }, tabB.load().revision);
          c.backup.bumpChangeSeq();
          return { status: 'MISMATCH' };
        }
      ),
      /did not match the backup/
    );
    assert.notEqual(c.backup.readChangeSeq(), seqStart);
  };
  assert.equal(await c.run('bundle'), changed);
  assert.equal(c.backup.backupNeeded(), true);
});

// 1f360393 review. Use the existing export and restore handlers, including the
// real Collection and Wishlist stores. Only storage limits and timing are staged.
const reviewSeq = 'mrtictoctalk:app-change-seq:v1';
const reviewSize = map => [...map].reduce((n, [key, value]) => n + key.length + value.length, 0);

function reviewQuota(storage, limit) {
  const rejected = [];
  storage.failOn = (key, value) => {
    const size = reviewSize(new Map(storage.m).set(key, value));
    if (size <= limit) return false;
    rejected.push({ key, size });
    return true;
  };
  return rejected;
}

function reviewDue(c) {
  const state = c.shared.openCollection(c.storage).load();
  assert.ok(state.watches.length);
  return c.shared.needsBackup(state) || c.backup.backupNeeded();
}

async function reviewPlain(t) {
  const c = await fixture(t);
  const store = await load('app/collection-store.js');
  store.install(c.storage);
  t.after(() => store._debug.reset(c.storage));
  return c;
}

test('1f review: a failed Replace must not roll back a later confirmed add on restart', async t => {
  const c = await reviewPlain(t);
  const incoming = (await c.backup.buildBundle(c)).collection;
  incoming.watches = [{ ...c.watch, id: 'imported', model: 'Imported' }];
  incoming.value_history = Array.from({ length: 120 }, (_, i) => ({
    date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), total_cents: 10000, count: 1
  }));
  await c.db.update({ ...c.watch, notes: 'z'.repeat(1000) }, c.db.load().revision);
  await c.run('bundle');
  c.storage.setItem('unrelated', 'x'.repeat(191));
  c.storage.setItem(reviewSeq, '1');
  // The journal and original recovery copy use 5412 UTF-16 units. The
  // replacement is smaller but its 120 history points cannot fit.
  const rejected = reviewQuota(c.storage, 5432);
  globalThis.window = { confirm: () => true };
  try {
    c.get('restore-mode').value = 'replace';
    c.get('backup-file').files = [new Blob([JSON.stringify(incoming)])];
    await c.get('backup-import').submitHandler({ preventDefault() {} });
  } finally { delete globalThis.window; }
  assert.match(c.get('backup-feedback').textContent, /Your Vault already has items/);
  assert.equal(rejected.length, 0);
  const added = await addWatch(c, { brand: 'Omega', model: 'New', reference: '001' });
  assert.ok(c.db.load().watches.some(w => w.id === added.id));
  c.storage.removeItem('unrelated');
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.ok(c.db.load().watches.some(w => w.id === added.id), JSON.stringify(rejected));
  assert.ok(c.db.load().watches.some(w => w.id === c.id));
  assert.equal(c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY), null);
});

test('1f review: a Wishlist-only Full Vault merge must retain the reminder after journal cleanup', async t => {
  const c = await reviewPlain(t);
  await c.run('bundle');
  const before = await c.backup.buildBundle(c);
  const incoming = structuredClone(before);
  incoming.wishlist = [wanted];
  incoming.counts = c.backup.countBundle(incoming);
  await assert.rejects(c.backup.restoreVerifiedBundle(incoming, before, c), /Your Vault already has items/);
  assert.equal(c.storage.getItem(WISH), null);
  await c.db.clear(c.db.load().revision);
  const emptyBefore = await c.backup.buildBundle(c);
  const report = await c.backup.restoreVerifiedBundle(incoming, emptyBefore, c);
  assert.equal(report.status, 'PASS');
  assert.equal(c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY), null);
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)), [wanted]);
  assert.ok(reviewDue(c));
});

// Pause just the readwrite photo transaction while another app tab runs.
async function reviewTurnOff(t) {
  const c = await fixture(t);
  c.storage.setItem(WISH, JSON.stringify([wanted]));
  const paused = Promise.withResolvers(), release = Promise.withResolvers();
  const origIdb = globalThis.indexedDB, origStore = globalThis.IDBObjectStore;
  class FakeStore {
    getAll() { return { result: [] }; }
    put() { return {}; }
    delete() { return {}; }
    clear() { return {}; }
  }
  globalThis.IDBObjectStore = FakeStore;
  let blockClear = false;
  globalThis.indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = {
          transaction(_name, mode) {
            const store = new FakeStore();
            const tx = { objectStore: () => store };
            if (blockClear && mode === 'readwrite') {
              paused.resolve();
              release.promise.then(fail => {
                if (fail) { tx.error = Error('IDB fail'); tx.onerror?.(); }
                else tx.oncomplete?.();
              });
            } else queueMicrotask(() => tx.oncomplete?.());
            return tx;
          },
          close() {}
        };
        req.onsuccess?.();
      });
      return req;
    }
  };
  const a = await load('app/collection-store.js');
  class OtherStorage extends MemoryStorage { get length() { return this.m.size; } }
  const other = new OtherStorage();
  other.m = c.storage.m;
  const second = c.shared.openCollection(other);
  assert.equal(second.load().watches.length, 1);
  const b = await import(pathToFileURL(path.join(root, 'app/collection-store.js')).href + '?turnOffReview');
  a.install(c.storage);
  t.after(() => {
    b._debug.reset(other);
    a._debug.reset(c.storage);
    globalThis.indexedDB = origIdb;
    globalThis.IDBObjectStore = origStore;
  });
  await a._debug.enableEncryptionCore(PASS);
  blockClear = true;
  const disabling = a.disableEncryption(PASS);
  await paused.promise;
  assert.ok(a._debug.rawGet(COLLECTION));
  assert.ok(a._debug.rawGet(WISH));
  return { a, b, c, other, second, disabling, release };
}

test('1f review: a failed Turn Off must preserve a confirmed add from an already-open plain app tab', async t => {
  const c = await fixture(t);
  c.storage.setItem(WISH, JSON.stringify([wanted]));
  const a = await load('app/collection-store.js');
  a.install(c.storage);
  t.after(() => a._debug.reset(c.storage));
  await a._debug.enableEncryptionCore(PASS);
  const sealedBefore = a._debug.rawGet(a.SEALED_KEY);
  await assert.rejects(a.disableEncryption(PASS), /Passphrase protection is paused/);
  assert.equal(a.status().mode, 'unlocked');
  assert.equal(a._debug.rawGet(a.SEALED_KEY), sealedBefore);
  assert.equal(c.db.load().watches[0].id, c.id);
});

test('1f review: opening another app tab during Turn Off must retain the collection and Wishlist', async t => {
  const c = await fixture(t);
  c.storage.setItem(WISH, JSON.stringify([wanted]));
  const a = await load('app/collection-store.js');
  a.install(c.storage);
  t.after(() => a._debug.reset(c.storage));
  await a._debug.enableEncryptionCore(PASS);
  const sealedBefore = a._debug.rawGet(a.SEALED_KEY);
  await assert.rejects(a.disableEncryption(PASS), /Passphrase protection is paused/);
  assert.equal(a.status().mode, 'unlocked');
  assert.equal(a._debug.rawGet(a.SEALED_KEY), sealedBefore);
  assert.deepEqual([c.db.load().watches.map(w => w.id), JSON.parse(c.storage.getItem(WISH))?.map(w => w.id)],
    [[c.id], [wanted.id]]);
});

test('1f review: a quota error copying the second private key must not leave a plaintext watch', async t => {
  const c = await fixture(t);
  c.storage.setItem(WISH, JSON.stringify([wanted]));
  const a = await load('app/collection-store.js');
  a.install(c.storage);
  const guardBefore = new Set(globalThis.__vaultWriteGuard?.owners ?? []);
  t.after(() => {
    a._debug.reset(c.storage);
    // This test ends locked. Restore only the guard state that later, separate tests started with.
    const guard = globalThis.__vaultWriteGuard;
    if (guard) {
      for (const owner of [...guard.owners]) if (!guardBefore.has(owner)) guard.release(owner);
      for (const owner of guardBefore) if (!guard.owners.has(owner)) guard.acquire(owner);
    }
  });
  await a._debug.enableEncryptionCore(PASS);
  c.storage.failOn = key => key === WISH;
  await assert.rejects(a.disableEncryption(PASS), /Passphrase protection is paused/);
  await a.lock();
  assert.equal(a.status().mode, 'locked');
  assert.equal(a._debug.rawGet(COLLECTION), null);
});

async function reviewBundle(blob) {
  const text = await blob.text();
  if (JSON.parse(text).collection) return JSON.parse(text);
  return JSON.parse(await (await load('app/crypto.mjs')).decryptBackup(text, PASS));
}

for (const kind of ['bundle', 'encrypted']) {
  test('1f review: ' + kind + ' must keep the reminder for an edit after an overlapping export', async t => {
    const c = await fixture(t);
    const list = (await load('app/wishlist.mjs')).openWishlist();
    let nested, started = false, edited = false;
    const latestPhotos = async () => {
      if (!started && c.files.length === 1) {
        // A has downloaded its snapshot. B completes during A's first check.
        started = true;
        const firstDoc = globalThis.document;
        const second = mockDOM();
        Object.assign(document.createElement('div'), { id: 'recommended-backup-anchor' });
        try {
          c.backup.setupBundleTools({ ...c, db: c.shared.openCollection(c.storage) });
          await second.get('export-bundle').clickHandler();
          nested = second.elements.find(el => el.className === 'bundle-feedback').textContent;
        } finally { globalThis.document = firstDoc; }
      } else if (nested && !edited && marked) {
        edited = true;
        await list.save(wanted);
      }
      return c.latestPhotos();
    };
    let marked = false;
    const mark = c.db.markBackedUp;
    c.db.markBackedUp = async revision => {
      const result = await mark(revision);
      marked = true;
      return result;
    };
    c.elements.splice(c.elements.indexOf(c.get('bundle-tools')));
    c.backup.setupBundleTools({ ...c, latestPhotos });
    const outer = await c.run(kind);
    assert.match(nested, /^Backup generated:/);
    assert.equal(outer, changed);
    assert.equal(c.files.length, 2);
    assert.equal(list.load().length, 1);
    for (const file of c.files) assert.deepEqual((await reviewBundle(file)).wishlist, []);
    assert.ok(reviewDue(c), 'Neither file contains the new Wishlist entry.');
  });

  test('1f review: ' + kind + ' needs a reminder when a recent receipt exists and the flag cannot fit', async t => {
    const c = await reviewPlain(t);
    await c.db.markBackedUp(c.db.load().revision);
    const list = (await load('app/wishlist.mjs')).openWishlist();
    await list.save(wanted);
    const [existing] = list.load();
    const rejected = reviewQuota(c.storage, reviewSize(c.storage.m) + 1);
    c.mutate = () => list.save({ ...existing, model: 'Digital2' }, existing);
    assert.equal(await c.run(kind), changed);
    assert.equal(list.load()[0].model, 'Digital2');
    assert.equal((await reviewBundle(c.files[0])).wishlist[0].model, 'Digital');
    assert.ok(reviewDue(c), JSON.stringify(rejected));
  });

  test('1f review: ' + kind + ' must not show an unverified first receipt as a complete backup', async t => {
    const c = await reviewPlain(t);
    const list = (await load('app/wishlist.mjs')).openWishlist();
    const mark = c.db.markBackedUp;
    c.db.markBackedUp = async revision => {
      const result = await mark(revision);
      await list.save(wanted);
      return result;
    };
    assert.equal(await c.run(kind), changed);
    assert.ok(reviewDue(c));
    assert.doesNotMatch(c.get('bundle-backup-status').textContent, /Last complete Vault backup: \d{4}-/);
  });

  test('1f review: ' + kind + ' must catch a final photo replacement when the counter cannot grow', async t => {
    const c = await reviewPlain(t);
    const { createPhotoStore, jpegFromDataUrl } = await load('assets/js/vault-photos.js');
    const rows = new Map();
    const adapter = {
      getAll: async () => [...rows.values()],
      put: async row => rows.set(row.id, row)
    };
    const sibling = createPhotoStore(adapter);
    c.backup.trackPhotoStore?.(sibling);
    const save = data => {
      const full = jpegFromDataUrl(data);
      return sibling.set(c.id, { full, thumb: full, width: 1, height: 1 });
    };
    const first = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
    const later = first.replace('AD8AVN//2Q==', 'AD8ASt//2Q==');
    await save(first);
    c.storage.setItem(reviewSeq, '9');
    const limit = reviewSize(c.storage.m) + STATUS.length + JSON.stringify({ backup_needed: true }).length +
      c.shared.today().length;
    const rejected = reviewQuota(c.storage, limit);
    c.files.length = 0;
    t.mock.method(URL, 'createObjectURL', blob => {
      if (blob.type === 'application/json') c.files.push(blob);
      return 'blob:test';
    });
    const latestPhotos = async () => {
      const reader = createPhotoStore(adapter);
      await reader.init();
      return reader;
    };
    c.elements.splice(c.elements.indexOf(c.get('bundle-tools')));
    c.backup.setupBundleTools({ ...c, latestPhotos });
    let replaced = false;
    const read = Blob.prototype.arrayBuffer;
    t.mock.method(Blob.prototype, 'arrayBuffer', async function () {
      const bytes = await read.call(this);
      if (!replaced && this.type === 'image/jpeg' && c.db.load().backed_up_on) {
        replaced = true;
        await save(later);
      }
      return bytes;
    });
    const answer = await c.run(kind);
    assert.ok(replaced);
    assert.deepEqual(await (await latestPhotos()).exportAll(), { [c.id]: later });
    assert.equal((await reviewBundle(c.files[0])).collection.vault_photos.photos[c.id], first);
    assert.deepEqual([answer, reviewDue(c)], [changed, true], JSON.stringify(rejected));
  });
}


test('display refresh error after saving an import does not roll back the verified bundle', async t => {
  const c = await fixture(t);
  const WISH = 'mrtictoctalk:app-wishlist:v1';
  const wanted = { id: 'wish-display-err', brand: 'Omega', model: 'Speedmaster', reference: '310', added_on: '2026-12-29', target: null, notes: '' };
  c.storage.setItem(WISH, JSON.stringify([wanted]));
  const bundle = await c.backup.buildBundle(c);
  // Start from an empty Vault (as after Erase All).
  c.storage.clear();
  const emptyBefore = await c.backup.buildBundle(c);
  const report = await c.backup.restoreVerifiedBundle(bundle, emptyBefore, {
    db: c.db,
    latestPhotos: c.latestPhotos,
    reloadWishlist() { throw new TypeError('completion is not a function'); }
  });
  assert.equal(report.status, 'PASS');
  assert.equal(c.db.load().watches.length, 1);
  assert.equal(JSON.parse(c.storage.getItem(WISH)).length, 1);
  // app/app.js must guard lazily loaded catalogue tools before calling completion/meter/watchPhoto,
  // and latestPhotos() must not let a render() error roll back a saved import.
  const appSource = read('app/app.js');
  assert.match(appSource, /if \(catalogue && toolsReady\(\)\) \{\s*progress = completion\(/);
  assert.match(appSource, /if \(!watchPhoto\) return make\('figure'/);
  assert.match(appSource, /try \{ render\(\); \} catch/);
});

test('crash recovery under exclusive guard refuses while another Vault tab is open and keeps the journal and Tab B watch', async t => {
  const c = await fixture(t);
  const exclusive = await load('app/vault-exclusive.js');
  const before = await c.backup.buildBundle(c);
  // Seed an unfinished import journal holding only the original watch, then simulate Tab B saving a watch.
  const journal = {
    format: 'mrtictoctalk-vault-import-journal-v2',
    started_at: '2026-12-29T00:00:00.000Z',
    keys: { 'mrtictoctalk:collection:v1': c.storage.getItem('mrtictoctalk:collection:v1') },
    photoIds: [],
    photoStore: 'none'
  };
  c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY, JSON.stringify(journal));
  const added = await c.db.add({ ...item, model: 'TabBSaved' }, c.db.load().revision);
  const tabBId = added.watches.at(-1).id;

  // Simulate another Vault tab open in the service worker window list.
  const origSw = navigator.serviceWorker;
  const twoTabsWorker = {
    postMessage(message, ports) {
      if (message?.type === 'vault-open-windows') ports?.[0]?.postMessage({ paths: ['/app/', '/app/'] });
    }
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: twoTabsWorker, getRegistration: async () => ({ active: twoTabsWorker }) }
  });
  try {
    await assert.rejects(
      exclusive.runExclusive('recover', () => c.backup.recoverInterruptedImport(c.latestPhotos)),
      /Close your other Vault tabs/
    );
    // Neither Tab B's watch nor the recovery journal may be touched on refusal.
    assert.ok(c.db.load().watches.some(w => w.id === tabBId));
    assert.ok(c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY));
  } finally {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: origSw });
  }

  // Once alone, recovery runs without needing 2x free space and restores the snapshot cleanly.
  const origSet = c.storage.setItem.bind(c.storage);
  c.storage.setItem = (k, v) => {
    if (k === exclusive.SPACE_CHECK_KEY) throw Error('QuotaExceededError');
    return origSet(k, v);
  };
  const recovered = await exclusive.runExclusive('recover', () => c.backup.recoverInterruptedImport(c.latestPhotos));
  assert.equal(recovered, false);
  assert.equal(c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY), null);
  assert.ok(c.db.load().watches.some(w => w.id === tabBId), 'newer Tab B watch must be preserved');
  assert.match(read('app/app.js'), /runExclusive\('recover'/);
});
