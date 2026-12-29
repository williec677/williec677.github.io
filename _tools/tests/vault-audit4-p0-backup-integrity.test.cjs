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
  const db = backup.openBackupCollection();
  const dom = mockDOM();
  for (const id of ['backup-file','backup-feedback','clear-backup-file','export-json','export-csv',
    'export-wishlist','import-backup','restore-mode','recovery','backup-import','recommended-backup-anchor']) {
    Object.assign(document.createElement('input'), { id, files: [] });
  }
  const ctx = { storage, shared, backup, organize, db, ...dom, photos: {}, files: [],
    reload() {}, reloadWishlist() {}, refreshControls() {}, reads: 0,
    latestPhotos: async () => ({
      has: id => id in ctx.photos,
      set: async (id, record) => {
        ctx.photos[id] = 'data:image/jpeg;base64,' + Buffer.from(await record.full.arrayBuffer()).toString('base64');
      },
      remove: async id => { delete ctx.photos[id]; },
      exportAll: async () => {
      const out = { ...ctx.photos };
      if (++ctx.reads === 1) await ctx.mutate?.();
      await ctx.onRead?.();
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
  return { a, b, second, other, saveOther };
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

test('receipt rollback stops before writing over a new revision and preserves the newest records', async t => {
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
      const edited = await edit({model:'Updated while rolling back'})(c);
      await restore({...edited, backed_up_on:''}, 'replace', edited.revision);
      throw Error('Revision changed');
    }
    return restore(...args);
  };
  assert.equal(await c.run('bundle'), changed);
  assert.equal(attempts, 1);
  assert.equal(c.db.load().watches[0].model, 'Updated while rolling back');
  due(c);
});

async function importRecords(c, data, mode, message = /collection imported/) {
  globalThis.window = { confirm: () => true };
  c.get('restore-mode').value = mode;
  c.get('backup-file').files = [new Blob([JSON.stringify(data)])];
  try {
    await c.get('backup-import').submitHandler({preventDefault() {}});
    assert.match(c.get('backup-feedback').textContent, message);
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
  const reopened = c.shared.openCollection(c.storage).load();
  assert.equal(reopened.backed_up_on, '');
  assert.equal(c.shared.needsBackup(reopened), true);
});

// Round 2. Run the real handlers with an independent store and an interrupted journal.
const wishFile = () => ({format:'mrtictoctalk.app-wishlist', version:1, watches:[wanted]});
const kept = /newer changes saved in another tab were kept/i;
const {installFakeIndexedDB, photo} = require('./vault-photo-idb.cjs');

for (const protectedVault of [false, true]) {
  for (const startup of [false, true]) {
    for (const kind of ['records', 'bundle', 'wishlist']) {
      test('failed ' + kind + ' keeps a concurrent watch, encrypted=' + protectedVault + ', startup=' + startup, async t => {
        const c = await fixture(t);
        await c.db.markBackedUp(c.db.load().revision);
        const source = await c.backup.buildBundle(c);
        source.collection.watches.push({...source.collection.watches[0], id:'imported', model:'Imported'});
        const tabs = protectedVault ? await encryptedTabs(t, c) : null;
        const other = tabs?.second ?? c.shared.openCollection(c.storage);
        const key = c.backup.IMPORT_JOURNAL_KEY;
        let interrupted = false;
        c.onRead = async () => {
          const journal = JSON.parse(c.storage.getItem(key));
          if (!journal || !journal.entries.some(entry=>entry.kind==='import')) return;
          c.onRead = null;
          if (tabs) {
            await tabs.a.flush();
            await tabs.b.refreshEncrypted();
            await tabs.saveOther();
          } else await other.add({...item,model:'Second tab'}, other.load().revision);
          assert.equal(other.load().watches.at(-1).model, 'Second tab');
          if (startup) {
            // Interrupt the first rollback write, then retry against persisted data.
            for (const method of ['setItem','removeItem']) {
              const original = c.storage[method].bind(c.storage);
              c.storage[method] = (...args) => {
                if ([COLLECTION, WISH].includes(args[0])) throw Error('Interrupted');
                return original(...args);
              };
            }
          }
          interrupted = true;
          throw Error('Import interrupted');
        };
        const message = startup ? /recovery copy|could not be saved/ : kept;
        if (kind === 'bundle') {
          await assert.rejects(c.backup.restoreVerifiedBundle(source, await c.backup.buildBundle(c), c), message);
        } else {
          await importRecords(c, kind === 'wishlist' ? wishFile() : source.collection, 'merge', message);
        }
        assert.ok(interrupted);
        if (startup) {
          delete c.storage.setItem;
          delete c.storage.removeItem;
          assert.ok(c.storage.getItem(key));
          if (tabs) { await tabs.a.lock(); await tabs.a.unlock(PASS); }
          await c.backup.recoverInterruptedImport(c.latestPhotos);
        }
        if (tabs) { await tabs.a.lock(); await tabs.a.unlock(PASS); }
        const reopened = c.shared.openCollection(c.storage).load();
        assert.deepEqual(reopened.watches.map(w => w.model), ['Digital','Second tab']);
        assert.equal(c.storage.getItem(WISH), null);
        assert.equal(c.storage.getItem(key), null);
      });
    }
  }
}

for (const kind of ['bundle', 'encrypted']) {
  for (const decision of ['import', 'receipt']) {
    test(kind + ' rollback respects a later ' + decision, async t => {
      const c = await fixture(t);
      await c.db.restore({...c.db.load(), backed_up_on:'2020-01-01'}, 'replace', c.db.load().revision);
      const other = c.shared.openCollection(c.storage);
      const mark = c.db.markBackedUp;
      let latest;
      c.db.markBackedUp = async revision => {
        const receipt = await mark(revision);
        if (decision === 'import') {
          await importRecords(c, wishFile(), 'merge', /Wishlist imported/);
        } else {
          setArchive(c, {[c.id]:sold});
          await other.markBackedUp(other.load().revision);
        }
        latest = other.load();
        return receipt;
      };
      assert.equal(await c.run(kind), changed);
      assert.equal(c.db.load().revision, latest.revision);
      assert.equal(latest.backed_up_on, decision === 'import' ? '' : c.shared.today());
      assert.equal(c.shared.needsBackup(latest), decision === 'import');
    });
  }

  test(kind + ' rejected receipt after write restores the earlier date', async t => {
    const c = await fixture(t);
    await c.db.restore({...c.db.load(), backed_up_on:'2020-01-01'}, 'replace', c.db.load().revision);
    const mark = c.db.markBackedUp;
    c.db.markBackedUp = async revision => {
      await mark(revision);
      setArchive(c, {[c.id]:sold});
      throw Error('Failure after write');
    };
    assert.equal(await c.run(kind), changed);
    assert.equal(c.shared.openCollection(c.storage).load().backed_up_on, '2020-01-01');
  });
}

for (const change of ['watch', 'wishlist', 'photo', 'commit', 'continuous']) {
  test('enabling protection with concurrent ' + change, async t => {
    const c = await fixture(t);
    const vault = await load('app/collection-store.js');
    const idb = installFakeIndexedDB({photos:[photo('first')]});
    vault.install(c.storage);
    t.after(() => {
      vault._debug.reset(c.storage);
      delete globalThis.IDBObjectStore;
      delete globalThis.indexedDB;
    });
    const other = c.shared.openCollection(c.storage);
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    let edits = 0;
    if (change === 'commit') c.storage.failOn = key => {
      if (key === vault.SEALED_KEY && !c.storage.m.has(WISH)) {
        c.storage.m.set(WISH, JSON.stringify([wanted]));
        idb.records.set('second', photo('second'));
      }
      return false;
    };
    t.mock.method(crypto.subtle, 'encrypt', async (...args) => {
      if (!edits || change === 'continuous') {
        edits++;
        if (change === 'watch') await other.add({...item, model:'Second tab'}, other.load().revision);
        if (change === 'wishlist') c.storage.setItem(WISH, JSON.stringify([wanted]));
        if (change === 'photo') idb.records.set('second', photo('second'));
        if (change === 'continuous') c.storage.setItem(PREFS, JSON.stringify({edits}));
      }
      return encrypt(...args);
    });
    if (change === 'continuous') {
      await assert.rejects(vault.enableEncryption(PASS), /changed in another tab.*not turned on/);
      assert.equal(vault.status().mode, 'plain');
      assert.equal(c.storage.getItem(vault.SEALED_KEY), null);
      assert.equal(JSON.parse(c.storage.getItem(PREFS)).edits, edits);
      assert.equal(await idb.records.get('first').full.text(), 'full-first');
      return;
    }
    await vault.enableEncryption(PASS);
    await vault.verifyPersisted();
    await vault.lock();
    await vault.unlock(PASS);
    if (change === 'watch') assert.equal(c.db.load().watches.at(-1).model, 'Second tab');
    if (change === 'wishlist' || change === 'commit') assert.deepEqual(JSON.parse(c.storage.getItem(WISH)), [wanted]);
    if (change === 'photo' || change === 'commit') assert.equal(vault._debug.photoCount(), 2);
    assert.ok([...idb.records.values()].every(record => record.sealed));
  });
}

test('plaintext written after scrub survives installation and unlock', async t => {
  const c = await fixture(t);
  const vault = await load('app/collection-store.js');
  t.after(() => vault._debug.reset(c.storage));
  vault.install(c.storage);
  await vault.enableEncryption(PASS);
  c.storage.m.set(WISH, JSON.stringify([wanted]));
  vault._debug.reset(c.storage);
  vault.install(c.storage);
  assert.ok(c.storage.m.has(WISH));
  await vault.unlock(PASS);
  assert.deepEqual(JSON.parse(c.storage.m.get(WISH)), [wanted]);
  assert.match(c.get('vault-save-error').textContent, /kept.*recovery/);
});

function mockPhotos(t) {
  globalThis.createImageBitmap = async () => ({width:2,height:2,close() {}});
  t.after(() => { delete globalThis.createImageBitmap; });
  const create = document.createElement;
  t.mock.method(document,'createElement', tag => tag === 'canvas' ? {
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toBlob: cb => cb(new Blob(['thumb']))
  } : create(tag));
}

for (const kind of ['records','bundle','wishlist']) {
  const changes = kind === 'wishlist' ? ['wishlist','none'] : ['photo','extras','portfolio','none'];
  if (kind === 'bundle') changes.push('wishlist','archive','recovery','dismissed');
  for (const change of changes) test(kind + ' import with only ' + change + ' changed', async t => {
    const c = await fixture(t);
    mockPhotos(t);
    await c.db.markBackedUp(c.db.load().revision);
    const before = c.db.load();
    const bundle = await c.backup.buildBundle(c);
    if (change === 'photo') bundle.collection.vault_photos = {version:1,photos:{[c.id]:'data:image/jpeg;base64,/9j/2Q=='}};
    if (change === 'extras') bundle.collection.vault_extras = {version:1,wear:{},serials:{[c.id]:'SN1'}};
    if (change === 'portfolio') bundle.collection.value_history = [{date:'2020-01-01',count:1,total_cents:200}];
    if (change === 'wishlist') bundle.wishlist = [wanted];
    if (change === 'archive') bundle.prefs.archived = {[c.id]:sold};
    if (change === 'recovery') bundle.recovery_copy = '{}';
    if (change === 'dismissed') bundle.dismissed_ownership = '[]';
    if (kind === 'bundle') await c.backup.importBundle(bundle, c);
    else if (kind === 'records') await importRecords(c, bundle.collection, 'merge');
    else {
      if (change === 'none') c.storage.setItem(WISH, JSON.stringify([wanted]));
      await importRecords(c, wishFile(), 'merge', /Wishlist imported/);
    }
    assert.deepEqual(c.db.load().watches, before.watches);
    assert.equal(c.db.load().backed_up_on, change === 'none' ? before.backed_up_on : '');
    assert.equal(c.shared.needsBackup(c.db.load()), change !== 'none');
  });
}

for (const newer of [false, true]) {
  test('startup retries a blocked receipt cleanup' + (newer ? ' without touching a newer receipt' : ''), async t => {
    const c = await fixture(t);
    const mark = c.db.markBackedUp;
    // Model a rejected storage write without throwing synchronously inside Node's lock callback.
    const request = navigator.locks.request.bind(navigator.locks);
    t.mock.method(navigator.locks, 'request', (name, callback) => request(name, async () => callback()));
    c.db.markBackedUp = async revision => {
      const result = await mark(revision);
      setArchive(c, {[c.id]:sold});
      c.storage.failOn = key => key === COLLECTION;
      return result;
    };
    assert.equal(await c.run('bundle'), changed);
    assert.match(c.get('bundle-backup-status').textContent, /could not be confirmed/);
    c.storage.failOn = null;
    const reopened = c.shared.openCollection(c.storage);
    assert.equal(reopened.load().backed_up_on, c.shared.today());
    const later = newer && await reopened.markBackedUp(reopened.load().revision);
    await c.backup.cleanupOrphanPhotoCopies();
    if (newer) assert.equal(reopened.load().revision, later.revision);
    else assert.equal(c.shared.needsBackup(reopened.load()), true);
  });
}

test('failed bundle keeps a later photo and preferences at the same keys', async t => {
  const c = await fixture(t);
  mockPhotos(t);
  const bundle = await c.backup.buildBundle(c);
  bundle.collection.vault_photos = {version:1,photos:{[c.id]:'data:image/jpeg;base64,/9j/2Q=='}};
  bundle.prefs.archived = {[c.id]:sold};
  const later = 'data:image/jpeg;base64,/9j/AQ==';
  const prefs = JSON.stringify({currency:'EUR'});
  await assert.rejects(c.backup.stagedImport(c.latestPhotos, journal => c.backup.importBundle(bundle, {...c, journal}), () => {
    c.photos[c.id] = later;
    c.storage.setItem(PREFS, prefs);
    return false;
  }), kept);
  assert.equal(c.photos[c.id], later);
  assert.equal(c.storage.getItem(PREFS), prefs);
});

test('a receipt rejected before writing does not claim the winning export', async t => {
  const request = navigator.locks.request.bind(navigator.locks);
  t.mock.method(navigator.locks, 'request', (name, callback) => request(name, async () => callback()));
  const c = await fixture(t);
  const mark = c.db.markBackedUp;
  let winner;
  c.db.markBackedUp = async revision => {
    winner = await mark(revision);
    return mark(revision);
  };
  assert.equal(await c.run('bundle'), changed);
  assert.equal(c.db.load().revision, winner.revision);
});

// Round 3. The first photo read occurs before the journal exists.
for (const protectedVault of [false, true]) for (const startup of [false, true]) {
  for (const kind of ['merge', 'replace', 'bundle', 'wishlist']) for (const remove of [false, true]) {
    test(`photo copy ${kind} delete=${remove} protected=${protectedVault} startup=${startup}`, async t => {
      const c = await fixture(t);
      const foreign = {...wanted, id:'other'};
      if (remove) c.storage.setItem(WISH, JSON.stringify([foreign]));
      await c.db.markBackedUp(c.db.load().revision);
      const source = await c.backup.buildBundle(c);
      source.collection.watches = [{...source.collection.watches[0], id:'incoming'}];
      source.wishlist = [wanted];
      const before = await c.backup.buildBundle(c);
      const tabs = protectedVault ? await encryptedTabs(t, c) : null;
      const other = tabs?.second ?? c.shared.openCollection(c.storage);
      const storage = tabs?.other ?? c.storage;
      const key = c.backup.IMPORT_JOURNAL_KEY;
      let copied = false, failed = false;
      c.onRead = async () => {
        if (!copied) {
          copied = true;
          assert.equal(c.storage.getItem(key), null);
          if (remove) await other.remove(c.id, other.load().revision);
          else await other.add({...item, model:'Foreign'}, other.load().revision);
          storage.setItem(WISH, JSON.stringify(remove ? [] : [foreign]));
          await tabs?.b.verifyPersisted();
          assert.equal(other.load().watches.length, remove ? 0 : 2);
          return;
        }
        const journal = JSON.parse(c.storage.getItem(key));
        const target = ['bundle','wishlist'].includes(kind) ? WISH : COLLECTION;
        if (!journal?.entries.some(entry=>entry.store===target)) return;
        c.onRead = null;
        failed = true;
        if (startup) {
          await tabs?.a.flush();
          const set = c.storage.setItem.bind(c.storage);
          c.storage.setItem = (k, v) => {
            if (k === target) throw Error('Interrupted rollback');
            set(k, v);
          };
        }
        throw Error('Stop after writing');
      };
      const message = startup ? /recovery copy|could not be saved/ : kept;
      if (kind === 'bundle') await assert.rejects(c.backup.restoreVerifiedBundle(source, before, c), message);
      else await importRecords(c, kind === 'wishlist' ? wishFile() : source.collection, kind, message);
      assert.ok(copied && failed);
      if (startup) {
        delete c.storage.setItem;
        assert.ok(c.storage.getItem(key));
        if (tabs) { await tabs.a.lock(); await tabs.a.unlock(PASS); }
        await c.backup.recoverInterruptedImport(c.latestPhotos);
      }
      if (tabs) { await tabs.a.lock(); await tabs.a.unlock(PASS); }
      assert.deepEqual(c.db.load().watches.map(w => w.model), remove ? [] : ['Digital','Foreign']);
      assert.deepEqual(JSON.parse(c.storage.getItem(WISH)), remove ? [] : [foreign]);
      assert.equal(c.storage.getItem(key), null);
      assert.ok(!c.backup.importing());
    });
  }
}

for (const kind of ['bundle','encrypted']) {
  test(kind + ' preserves a complete export finished between capture and marking', async t => {
    const c = await fixture(t);
    const mark = c.db.markBackedUp;
    let calls = 0;
    c.db.markBackedUp = async revision => {
      const receipt = await mark(revision);
      if (++calls === 2) setArchive(c, {[c.id]:sold});
      return receipt;
    };
    c.mutate = async () => assert.match(await c.run('bundle'), /^Backup generated/);
    assert.equal(await c.run(kind), changed);
    assert.equal(calls, 2);
    assert.equal(c.db.load().backed_up_on, c.shared.today());
    assert.equal(c.shared.needsBackup(c.db.load()), false);
  });

  test(kind + ' cannot adopt a different handle’s same day receipt after rejection', async t => {
    const c = await fixture(t);
    const other = c.shared.openCollection(c.storage);
    let winner;
    c.db.markBackedUp = async revision => {
      winner = await other.markBackedUp(revision);
      throw Error('Rejected before write');
    };
    assert.equal(await c.run(kind), changed);
    assert.equal(c.db.load().revision, winner.revision);
    assert.equal(c.shared.needsBackup(c.db.load()), false);
  });

  for (const when of ['snapshot','preparation','after records']) {
    test(kind + ' refuses a receipt during import ' + when, async t => {
      const c = await fixture(t);
      mockPhotos(t);
      const source = await c.backup.buildBundle(c);
      source.collection.vault_photos = {version:1,photos:{[c.id]:'data:image/jpeg;base64,/9j/2Q=='}};
      source.wishlist = [wanted];
      const mark = t.mock.method(c.db, 'markBackedUp');
      let checked = false;
      const overlap = async () => {
        if (checked) return;
        checked = true;
        assert.ok(c.backup.importing());
        assert.equal(await c.run(kind), changed);
      };
      if (when === 'preparation') {
        const bitmap = globalThis.createImageBitmap;
        globalThis.createImageBitmap = async (...args) => { await overlap(); return bitmap(...args); };
        await importRecords(c, source.collection, 'merge');
      } else {
        c.onRead = async () => {
          const journal = JSON.parse(c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY));
          if (when === 'snapshot' ? !journal : journal?.entries.some(entry=>entry.store===COLLECTION)) await overlap();
        };
        await c.backup.stagedImport(c.latestPhotos, journal => c.backup.importBundle(source, {...c,journal}));
        assert.deepEqual(JSON.parse(c.storage.getItem(WISH)), [wanted]);
      }
      assert.ok(checked && c.photos[c.id]);
      assert.equal(mark.mock.callCount(), 0);
      due(c);
    });
  }
}

async function setupPhotos(t) {
  const c = await fixture(t);
  const vault = await load('app/collection-store.js');
  const idb = installFakeIndexedDB({photos:[photo('first'), photo('second')]});
  function reopen() {
    vault._debug.reset(c.storage);
    vault.install(c.storage);
  }
  vault.install(c.storage);
  t.after(() => {
    vault._debug.reset(c.storage);
    delete globalThis.IDBObjectStore;
    delete globalThis.indexedDB;
  });
  return {c, vault, idb, reopen};
}

for (const change of ['watch','wishlist','photo']) {
  test('final setup scrub adopts a late ' + change, async t => {
    const {c, vault, idb, reopen} = await setupPhotos(t);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const db = c.shared.openCollection(sibling);
    const saved = await db.add({...item, model:'Late'}, db.load().revision);
    const original = JSON.parse(saved.revision);
    original.watches.pop();
    sibling.setItem(COLLECTION, JSON.stringify(original));
    const remove = sibling.m.delete.bind(sibling.m);
    let landed = false;
    t.mock.method(sibling.m, 'delete', key => {
      const result = remove(key);
      if (!landed && key === COLLECTION) {
        landed = true;
        if (change === 'watch') sibling.setItem(COLLECTION, saved.revision);
        if (change === 'wishlist') sibling.setItem(WISH, JSON.stringify([wanted]));
        if (change === 'photo') idb.records.set('late', photo('late'));
      }
      return result;
    });
    await vault.enableEncryption(PASS);
    assert.ok(landed);
    for (const reload of [false,true]) {
      await vault.lock();
      if (reload) reopen();
      await vault.unlock(PASS);
      if (change === 'watch') assert.equal(c.db.load().watches.at(-1).model, 'Late');
      if (change === 'wishlist') assert.deepEqual(JSON.parse(c.storage.getItem(WISH)), [wanted]);
      if (change === 'photo') assert.equal(vault._debug.photoCount(), 3);
      assert.ok([...idb.records.values()].every(record => record.sealed));
      assert.ok(!sibling.m.has(COLLECTION) && !sibling.m.has(WISH));
      await vault.verifyPersisted();
    }
  });
}

for (const phase of ['setup_shadow','setup_commit','setup_promote','phase3_after_promote']) {
  test('setup interruption at ' + phase + ' preserves all photos', async t => {
    const {c, vault, idb, reopen} = await setupPhotos(t);
    vault._debug.simulateCrash = phase;
    await assert.rejects(vault.enableEncryption(PASS), /Simulated crash/);
    const committed = phase !== 'setup_shadow';
    assert.equal(c.storage.m.has(vault.SEALED_KEY), committed);
    if (!committed) {
      assert.equal(idb.records.size, 4);
      for (const id of ['first','second']) assert.equal(await idb.records.get(id).full.text(), 'full-' + id);
    }
    reopen();
    if (committed) await vault.unlock(PASS);
    else await vault.enableEncryption(PASS);
    assert.equal(idb.records.size, 2);
    assert.equal(vault._debug.photoCount(), 2);
    await vault.verifyPersisted();
    assert.equal(c.storage.m.has('mrtictoctalk:vault-setup:v1'), false);
    await vault.disableEncryption(PASS);
    for (const id of ['first','second']) assert.equal(await idb.records.get(id).full.text(), 'full-' + id);
  });
}

test('legacy interrupted setup retains unreadable copies until the staging key opens', async t => {
  const {c, vault, idb, reopen} = await setupPhotos(t);
  const records = c.storage.getItem(COLLECTION);
  await vault.enableEncryption(PASS);
  c.storage.m.set(vault.STAGING_KEY, c.storage.m.get(vault.SEALED_KEY));
  c.storage.m.delete(vault.SEALED_KEY);
  c.storage.m.set(COLLECTION, records);
  reopen();
  const encrypted = [...idb.records.values()];
  await assert.rejects(vault.enableEncryption('wrong passphrase'));
  assert.deepEqual([...idb.records.values()], encrypted);
  assert.ok(c.storage.m.has(vault.STAGING_KEY));
  await vault.enableEncryption(PASS);
  await vault.verifyPersisted();
  assert.equal(vault._debug.photoCount(), 2);
});

test('installing photo protection preserves session storage clear', async t => {
  const {c} = await setupPhotos(t);
  const session = new MemoryStorage();
  session.setItem('mtt:calculator:collector-vault', 'test');
  session.clear();
  assert.equal(session.length, 0);
  assert.equal(c.db.load().watches.length, 1);
});

test('startup skips unowned values after a crash between base and write', async t => {
  const c = await fixture(t);
  const snapshot = await c.backup.captureVaultSnapshot(c.latestPhotos);
  assert.equal(snapshot.keys[COLLECTION],c.storage.getItem(COLLECTION));
  c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY, JSON.stringify(snapshot));
  c.storage.setItem('mrtictoctalk:app-import-state:v1', JSON.stringify({generation:4,active:'lost'}));
  await addWatch(c, {...item,model:'After base'});
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.equal(c.db.load().watches.at(-1).model, 'After base');
  assert.equal(c.backup.importJournalState(),'none');
  assert.equal(c.backup.importing(),false);
});

test('rollback uses the photo and preference saved during the original photo copy', async t => {
  const c = await fixture(t);
  mockPhotos(t);
  const bundle = await c.backup.buildBundle(c);
  bundle.collection.vault_photos = {version:1,photos:{[c.id]:'data:image/jpeg;base64,/9j/2Q=='}};
  bundle.prefs.archived = {[c.id]:sold};
  const other = 'data:image/jpeg;base64,/9j/AA==';
  c.onRead = () => {
    c.onRead = null;
    c.photos[c.id] = other;
    c.storage.setItem(PREFS, JSON.stringify({currency:'EUR'}));
  };
  await assert.rejects(c.backup.stagedImport(c.latestPhotos, journal =>
    c.backup.importBundle(bundle, {...c,journal}), () => false), kept);
  assert.equal(c.photos[c.id], other);
  assert.deepEqual(JSON.parse(c.storage.getItem(PREFS)), {currency:'EUR'});
});

for (const kind of ['bundle','encrypted']) {
  test(kind + ' refuses an unchanged snapshot across an entire import generation', async t => {
    const c = await fixture(t);
    c.mutate = () => c.backup.stagedImport(c.latestPhotos, async () => {});
    const mark = t.mock.method(c.db, 'markBackedUp');
    assert.equal(await c.run(kind), changed);
    assert.equal(mark.mock.callCount(), 0);
    due(c);
  });
}

// Round 4. Interrupt at the storage boundary, including before a promise
// resolves, so these tests also exercise recovery with no caller bookkeeping.
const markerKey = 'mrtictoctalk:app-import-state:v1';
const pendingKey = 'mrtictoctalk:app-import-journal:v1';
const originalPhoto = 'data:image/jpeg;base64,/9j/AA==';
const incomingPhoto = 'data:image/jpeg;base64,/9j/2Q==';
const newerPhoto = 'data:image/jpeg;base64,/9j/AQ==';

for (const kind of ['replace','merge','bundle']) {
  test('R4.1 successful ' + kind + ' retains saves during preparation', async t => {
    const c = await fixture(t);
    const removed = await addWatch(c, {...item, model:'Removed'});
    const source = await c.backup.buildBundle(c);
    source.collection.watches[0].id = 'imported';
    const other = c.shared.openCollection(c.storage);
    c.onRead = async () => {
      c.onRead = null;
      await other.remove(removed.id, other.load().revision);
      await other.add({...item, model:'During copy'}, other.load().revision);
      assert.equal(other.load().watches.at(-1).model, 'During copy');
    };
    if (kind === 'bundle') await c.backup.stagedImport(c.latestPhotos, journal =>
      c.backup.importBundle(source, {...c, journal}));
    else await importRecords(c, source.collection, kind);
    assert.ok(other.load().watches.some(w => w.model === 'During copy'));
    assert.ok(other.load().watches.some(w => w.id === 'imported'));
    assert.ok(!other.load().watches.some(w => w.id === removed.id));
    assert.equal(other.load().watches.some(w => w.id === c.id), kind !== 'replace');
  });
}

async function photoImport(t) {
  const c = await fixture(t);
  mockPhotos(t);
  c.photos[c.id] = originalPhoto;
  const source = await c.backup.buildBundle(c);
  // Merge preserves existing photos. Interrupt a new write alongside the original.
  source.collection.vault_photos.photos.fresh = incomingPhoto;
  c.importPhoto = () => c.backup.stagedImport(c.latestPhotos, journal =>
    c.backup.importBundle(source, {...c, journal}), () => false);
  return c;
}

for (const startup of [false,true]) {
  test('R4.2 final photo read cannot overwrite a replacement, startup=' + startup, async t => {
    const c = await photoImport(t);
    const key = c.backup.IMPORT_JOURNAL_KEY;
    let changed = false;
    c.onRead = () => {
      const journal = JSON.parse(c.storage.getItem(key));
      if (changed || !journal?.entries.some(row=>row.kind==='photo' && row.store==='fresh')) return;
      changed = true;
      c.photos.fresh = newerPhoto;
      c.photos[c.id] = newerPhoto;
      if (startup) c.storage.failOn = k => k === COLLECTION;
    };
    await assert.rejects(c.importPhoto());
    assert.ok(changed);
    c.storage.failOn = null;
    if (startup) {
      assert.ok(c.storage.getItem(key));
      await c.backup.recoverInterruptedImport(c.latestPhotos);
    }
    assert.equal(c.photos[c.id], newerPhoto);
    assert.equal(c.photos.fresh, newerPhoto);
  });
}

test('R4.3 cold security gate refuses a save before the storage event', async t => {
  const c = await fixture(t);
  class ColdStorage extends MemoryStorage { get length() { return this.m.size; } }
  const storage = new ColdStorage();
  const previous = globalThis.Storage;
  globalThis.Storage = ColdStorage;
  globalThis.localStorage = storage;
  globalThis.window = {addEventListener() {}};
  document.addEventListener = () => {};
  t.after(() => {
    if (previous) globalThis.Storage = previous; else delete globalThis.Storage;
    globalThis.localStorage = c.storage;
    delete globalThis.window;
  });
  document.readyState = 'loading';
  const gate = await import(pathToFileURL(path.join(root,'app/vault-security-gate.js')).href + '?cold');
  gate.startVaultSecurity({});
  storage.m.set('mrtictoctalk:vault-sealed:v1','protected');
  assert.throws(() => storage.setItem(COLLECTION, '{}'), /unlock/);
  assert.equal(storage.getItem(COLLECTION), null);
  await gate.ensureVaultSecurity();
  const vault = await load('app/collection-store.js');
  vault._debug.reset(storage);
});

for (const after of [false,true]) test('R4.4 partial collection union after scrub, reload=' + after, async t => {
  const {c,vault,reopen} = await setupPhotos(t);
  const partial = JSON.parse(c.storage.getItem(COLLECTION));
  partial.watches[0].id = 'late';
  partial.watches[0].model = 'Late';
  const inject = () => c.storage.m.set(COLLECTION, JSON.stringify(partial));
  if (!after) {
    const remove = c.storage.m.delete.bind(c.storage.m);
    let once = true;
    t.mock.method(c.storage.m, 'delete', key => {
      const result = remove(key);
      if (once && key === COLLECTION) { once = false; inject(); }
      return result;
    });
  }
  await vault.enableEncryption(PASS);
  await vault.lock();
  if (after) inject();
  reopen();
  await vault.unlock(PASS);
  assert.deepEqual(c.db.load().watches.map(w => w.model), ['Digital','Late']);
  await vault.verifyPersisted();
});

for (const rotation of [false,true]) for (const deletion of [false,true]) {
  test(`R4.5 promotion checks live photo, rotation=${rotation} delete=${deletion}`, async t => {
    const {vault,idb,reopen} = await setupPhotos(t);
    if (rotation) await vault.enableEncryption(PASS);
    let writes = 0;
    // The competing transaction finishes immediately before final promotion
    // acquires its readwrite transaction. Each previous write also retires
    // its committed journal entry in a separate readwrite transaction.
    const promotion = rotation ? 3 : 5;
    Object.defineProperty(idb.state, 'writeCount', {
      get: () => writes,
      set(value) {
        writes = value;
        if (writes !== promotion) return;
        if (deletion) idb.records.delete('first');
        else idb.records.set('first', {...photo('replacement'),id:'first'});
      }
    });
    const next = PASS + ' new';
    if (rotation) await vault.changePassphrase(PASS, next);
    else await vault.enableEncryption(PASS);
    assert.ok(writes >= promotion);
    reopen();
    await vault.unlock(rotation ? next : PASS);
    await vault.verifyPersisted();
    await vault.disableEncryption(rotation ? next : PASS);
    assert.equal(idb.records.has('first'), !deletion);
    if (!deletion) assert.equal(await idb.records.get('first').full.text(),'full-replacement');
  });
}

test('R4.6 crash at Replace setItem leaves a recoverable collection intent', async t => {
  const request = navigator.locks.request.bind(navigator.locks);
  t.mock.method(navigator.locks, 'request', (name, callback) => request(name, async () => callback()));
  const c = await fixture(t);
  const source = await c.backup.buildBundle(c);
  source.collection.watches[0].id = 'replacement';
  const set = c.storage.setItem.bind(c.storage);
  let crash;
  c.storage.setItem = (key,value) => {
    if (crash) throw Error('Process stopped');
    set(key,value);
    if (key === COLLECTION) crash = new Map(c.storage.m);
  };
  await importRecords(c,source.collection,'replace', /recovery copy|could not be saved/);
  delete c.storage.setItem;
  c.storage.m = crash;
  const pending = JSON.parse(c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY));
  assert.equal(pending.entries.findLast(entry => entry.store === COLLECTION).after,c.storage.getItem(COLLECTION));
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.deepEqual(c.db.load().watches.map(w => w.id),[c.id]);
});

test('R4.7 photo bytes saved before commit are undone on startup', async t => {
  const c = await photoImport(t);
  const latest = c.latestPhotos;
  let crashed = false;
  c.latestPhotos = async () => {
    const store = await latest();
    const set = store.set;
    store.set = async (...args) => {
      await set(...args);
      if (!crashed) {
        crashed = true;
        c.storage.failOn = k => k === COLLECTION;
        throw Error('Interrupted after photo');
      }
    };
    return store;
  };
  await assert.rejects(c.importPhoto(), /recovery copy/);
  assert.equal(c.photos.fresh, incomingPhoto);
  c.storage.failOn = null;
  await c.backup.recoverInterruptedImport(latest);
  assert.equal(c.photos.fresh, undefined);
  assert.equal(c.photos[c.id], originalPhoto);
});

for (const kind of ['bundle','encrypted']) {
  test('R4.8 ' + kind + ' ledger quota failure leaves durable cleanup', async t => {
    const c = await fixture(t);
    const request = navigator.locks.request.bind(navigator.locks);
    t.mock.method(navigator.locks, 'request', (name, callback) => request(name, async () => callback()));
    const reminder = Object.assign(document.createElement('p'), {id:'backup-reminder',hidden:true});
    let full = false;
    const remove = c.storage.removeItem.bind(c.storage);
    const hook = t.mock.method(c.storage,'removeItem',key=>{
      if (key === pendingKey && c.db.load().backed_up_on) {
        full = true;
        throw Error('QuotaExceededError');
      }
      remove(key);
    });
    assert.equal(await c.run(kind),changed);
    assert.ok(full && c.storage.getItem(pendingKey));
    assert.equal(reminder.hidden,false);
    hook.mock.restore();
    await c.backup.cleanupOrphanPhotoCopies();
    assert.equal(c.shared.openCollection(c.storage).load().backed_up_on,'');
    assert.equal(c.storage.getItem(pendingKey),null);
  });
  test('R4.10 ' + kind + ' invalidates a carried provisional receipt', async t => {
    const c = await fixture(t);
    const reminder = Object.assign(document.createElement('p'), {id:'backup-reminder',hidden:true});
    const other = c.shared.openCollection(c.storage);
    c.onRead = async () => {
      if (other.load().backed_up_on) {
        c.onRead = null;
        await other.add({...item, model:'Late'},other.load().revision);
      }
    };
    assert.equal(await c.run(kind),changed);
    assert.equal(other.load().watches.at(-1).model,'Late');
    due(c);
    assert.equal(reminder.hidden,false);
  });
}

test('R4.9 simultaneous passphrase rotations have exactly one winner', async t => {
  const {vault,c} = await setupPhotos(t);
  await vault.enableEncryption(PASS);
  const results = await Promise.allSettled(['first','second'].map(s => vault.changePassphrase(PASS, PASS+s)));
  assert.deepEqual(results.map(r => r.status),['fulfilled','rejected']);
  await vault.lock();
  await vault.unlock(PASS+'first');
  assert.equal(c.db.load().watches.length,1);
  assert.equal(vault._debug.photoCount(),2);
});

for (const action of ['changePassphrase','disableEncryption']) {
  test('R4.9 lock cancels ' + action + ' during derivation', async t => {
    const {vault,c} = await setupPhotos(t);
    await vault.enableEncryption(PASS);
    const pending = assert.rejects(vault[action](PASS,PASS+' new'), /locked/i);
    await vault.lock();
    await pending;
    await vault.unlock(PASS);
    assert.equal(c.db.load().watches[0].id,c.id);
    assert.equal(vault._debug.photoCount(),2);
    await vault.verifyPersisted();
  });
}

test('R4.11 Wishlist import invalidates a date carried by a concurrent watch', async t => {
  const c = await fixture(t);
  await c.db.markBackedUp(c.db.load().revision);
  const other = c.shared.openCollection(c.storage);
  c.onRead = async () => {
    if (c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY)) {
      c.onRead = null;
      await other.add({...item,model:'During read'},other.load().revision);
    }
  };
  await importRecords(c,wishFile(),'merge',/Wishlist imported/);
  assert.equal(other.load().watches.at(-1).model,'During read');
  assert.equal(other.load().backed_up_on,'');
  assert.ok(c.shared.needsBackup(other.load()));
});

test('R4.12 discard releases the active generation immediately', async t => {
  const c = await fixture(t);
  c.storage.setItem(markerKey,JSON.stringify({generation:7,active:'abandoned'}));
  c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY,'{');
  await c.backup.discardImportJournal();
  assert.equal(c.backup.importJournalState(),'none');
  assert.equal(c.backup.importing(),false);
  assert.match(await c.run('bundle'),/^Backup generated/);
  assert.equal(c.shared.needsBackup(c.db.load()),false);
});

// Round 5. Use Node's non-reentrant Web Locks, including for sibling handles.
for (const action of ['changePassphrase','disableEncryption']) {
  test('R5 C1 stale photo cache blocks ' + action, async t => {
    const c = await fixture(t);
    const idb = installFakeIndexedDB();
    const a = await load('app/collection-store.js');
    const b = await import(pathToFileURL(path.join(root,'app/collection-store.js')).href + '?stalePhotos');
    class Sibling extends MemoryStorage { get length() { return this.m.size; } }
    const other = new Sibling();
    other.m = c.storage.m;
    // Two browser realms share records but install separate native store wrappers.
    const proto = IDBObjectStore.prototype;
    const native = Object.getOwnPropertyDescriptors(proto);
    a.install(c.storage);
    t.after(() => {
      b._debug.reset(other); a._debug.reset(c.storage);
      delete globalThis.indexedDB; delete globalThis.IDBObjectStore;
    });
    await a.enableEncryption(PASS);
    Object.defineProperties(proto, native);
    b.install(other);
    await b.unlock(PASS);
    c.storage.failOn = key => key === a.SEALED_KEY;
    await assert.rejects(a.conditionalPhotoWrite('first', undefined, photo('first')), /Quota/);
    c.storage.failOn = null;
    assert.equal(idb.records.get('first').sealed,true);
    await assert.rejects(b[action](PASS, PASS+'new'), /unchanged/);
    await b.lock();
    await b.unlock(PASS);
    assert.equal(b._debug.photoCount(),1);
    assert.ok(await b.verifyPersisted());
  });
}

test('R5 C2 interrupted disable cannot replace an encrypted edit', async t => {
  const {c,vault,idb} = await setupPhotos(t);
  await vault.enableEncryption(PASS);
  await interruptPhotoPublication(c,vault,idb);
  assert.ok(c.storage.m.has(COLLECTION));
  await c.db.update({...c.watch, model:'Edited'}, c.db.load().revision);
  await vault.flush();
  await vault.lock();
  await vault.unlock(PASS);
  assert.equal(c.db.load().watches[0].model,'Edited');
  assert.ok(!c.storage.m.has(COLLECTION));
  assert.ok(await vault.verifyPersisted());
});

test('R5 C3 a record commit cannot clear a failed photo replacement', async t => {
  const {c,vault,idb} = await setupPhotos(t);
  await vault.enableEncryption(PASS);
  const old = idb.records.get('first');
  const db = indexedDB.open().result;
  idb.state.failWrites = 10;
  db.transaction('photos','readwrite').objectStore().put({...photo('changed'),id:'first'});
  await assert.rejects(vault.flush());
  await c.db.update({...c.watch,model:'Edited'},c.db.load().revision);
  await navigator.locks.request(vault.SEALED_KEY, async () => {});
  await assert.rejects(vault.verifyPersisted());
  assert.ok(vault.status().lastWriteError);
  idb.state.failWrites = 0;
  await vault.flush();
  const saved = idb.records.get('first');
  idb.records.set('first',old);
  await assert.rejects(vault.verifyPersisted(), /match/);
  idb.records.set('first',saved);
  await vault.lock();
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
  assert.equal(await idb.records.get('first').full.text(),'full-changed');
});

test('R5 C4 a replacement before photo lock wins and verification checks bytes', async t => {
  const c = await fixture(t);
  mockPhotos(t);
  c.photos[c.id] = originalPhoto;
  const bundle = await c.backup.buildBundle(c);
  bundle.collection.vault_photos.photos[c.id] = incomingPhoto;
  c.onRead = () => { c.onRead = null; c.photos[c.id] = newerPhoto; };
  await c.backup.stagedImport(c.latestPhotos, journal => c.backup.importBundle(bundle,{...c,journal}));
  assert.equal(c.photos[c.id],newerPhoto);
  const before = await c.backup.buildBundle(c);
  const result = c.backup.verifyRecords({bundle,before,after:bundle,mode:'merge'});
  assert.equal(result.rows.find(row => row.key === 'photo_associations').status,'MISMATCH');
});

for (const stale of [false,true]) test('R5 C5 cleanup retains recovery photos, stale=' + stale, async t => {
  const c = await fixture(t);
  const key = c.backup.IMPORT_JOURNAL_KEY;
  if (stale) {
    const {other,b} = await encryptedTabs(t,c);
    other.setItem(key,'active');
    await b.flush();
  } else {
    c.storage.setItem(key,'active');
    const read = c.storage.getItem.bind(c.storage);
    c.storage.getItem = name => { if (name === key) throw Error('Unavailable'); return read(name); };
  }
  let copy = {data:'saved'};
  globalThis.indexedDB = {open(name) {
    const request = {result:{ close() {}, transaction() {
      const tx = {objectStore: () => ({get: () => ({result:copy}), delete() { copy = null; }})};
      queueMicrotask(() => tx.oncomplete());
      return tx;
    }}};
    queueMicrotask(() => name === c.backup.PHOTO_JOURNAL_DB ? request.onsuccess() : request.onerror());
    return request;
  }};
  t.after(() => { delete globalThis.indexedDB; });
  assert.equal(await c.backup.cleanupOrphanPhotoCopies(),false);
  assert.ok(copy);
});

for (const legacy of [false,true]) test('R5 ' + (legacy ? 'C7 legacy' : 'C6 dated') + ' rollback retains A and C only', async t => {
  const c = await fixture(t);
  if (legacy) {
    c.storage.removeItem(COLLECTION);
    c.storage.setItem(c.shared.FIND_KEY, JSON.stringify([c.watch]));
  } else await c.db.markBackedUp(c.db.load().revision);
  const other = c.shared.openCollection(c.storage);
  const bundle = await c.backup.buildBundle(c);
  bundle.collection.watches = [{...c.watch,id:'B',model:'B'}];
  let added = false;
  c.onRead = async () => {
    if (added || !other.load().watches.some(w => w.id === 'B')) return;
    added = true;
    await other.add({...item,model:'C'},other.load().revision);
  };
  await assert.rejects(c.backup.stagedImport(c.latestPhotos, journal =>
    c.backup.importBundle(bundle,{...c,journal}), () => false), /put back/);
  assert.ok(added);
  assert.deepEqual(c.db.load().watches.map(w => w.model),['Digital','C']);
});

for (const kind of ['bundle','encrypted']) test('R5 S1 ' + kind + ' final photos stay locked through commitment', async t => {
  const c = await fixture(t);
  c.photos[c.id] = originalPhoto;
  let held = false;
  c.onRead = async () => {
    if (!c.db.load().backed_up_on) return;
    c.onRead = null;
    held = (await navigator.locks.query()).held.some(lock => lock.name === 'mrtictoctalk-vault-photos');
    // Simulate a writer from an older tab completing just after the read.
    c.photos[c.id] = newerPhoto;
  };
  assert.equal(await c.run(kind),changed);
  assert.ok(held);
  assert.equal(c.storage.getItem('mrtictoctalk:app-receipts:v1'),null);
  due(c);
});

test('R5 S2 same value update inherits a rejected provisional date', async t => {
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  const reminder = Object.assign(document.createElement('p'),{id:'backup-reminder',hidden:true});
  c.onRead = async () => {
    if (!other.load().backed_up_on) return;
    c.onRead = null;
    setArchive(c,{[c.id]:sold});
    await other.update(c.watch,other.load().revision);
  };
  assert.equal(await c.run('bundle'),changed);
  due(c);
  assert.equal(reminder.hidden,false);
});

test('R5 S3 500 photos round trip and 501 stop both downloads', async t => {
  const c = await fixture(t);
  mockPhotos(t);
  for (let i = 0; i < 500; i++) c.photos['photo'+i] = incomingPhoto;
  assert.match(await c.run('bundle'),/^Backup generated/);
  const bundle = JSON.parse(await c.files[0].text());
  const saved = c.photos;
  c.photos = {};
  c.storage.clear();
  const before = await c.backup.buildBundle(c);
  await c.backup.restoreVerifiedBundle(bundle,before,c);
  assert.deepEqual(c.photos,saved);
  c.photos.extra = originalPhoto;
  for (const kind of ['bundle','encrypted']) {
    assert.match(await c.run(kind),/restore limit of 500 photos/);
    assert.equal(c.files.length,1);
    due(c);
  }
});

test('R5 S4 aborted setup releases the cold tab gate', async t => {
  const c = await fixture(t);
  const vault = await load('app/collection-store.js');
  let storage;
  globalThis.window = {addEventListener(name,callback) { if (name === 'storage') storage = callback; }};
  document.addEventListener = () => {};
  document.readyState = 'loading';
  t.after(() => { vault._debug.reset(c.storage); delete globalThis.window; });
  const gate = await import(pathToFileURL(path.join(root,'app/vault-security-gate.js')).href + '?aborted');
  gate.startVaultSecurity({});
  const key = vault.STAGING_KEY;
  c.storage.setItem(key,'pending');
  storage({key});
  assert.equal(gate.isLocked(),true);
  c.storage.removeItem(key);
  storage({key});
  const locked = gate.isLocked();
  await gate.ensureVaultSecurity();
  assert.equal(locked,false);
  await addWatch(c,{...item,model:'After abort'});
  assert.equal(c.db.load().watches.length,2);
});

test('R5 S5 journal quota failure reports an unchanged collection', async t => {
  const c = await fixture(t);
  const before = c.db.load();
  const bundle = await c.backup.buildBundle(c);
  c.storage.failOn = key => key === c.backup.IMPORT_JOURNAL_KEY;
  await importRecords(c,bundle.collection,'replace',/Cannot save a recovery copy before importing. Your collection is unchanged/);
  assert.deepEqual(c.db.load(),before);
});

test('R5 M1 JSON export refuses a mixed portfolio and photo snapshot', async t => {
  const c = await fixture(t);
  c.mutate = () => { c.storage.setItem(PREFS,JSON.stringify({currency:'EUR'})); c.photos[c.id] = newerPhoto; };
  await c.run('json');
  assert.match(c.get('backup-feedback').textContent,/collection changed/);
  assert.equal(c.files.length,0);
  assert.equal(c.storage.getItem(STATUS),null);
});

// Round 6. The shipped v2 format had photo copies but no ownership fields.
for (const version of [1,2]) test('R6-1 upgrade recovers v' + version + ' journal originals', async t => {
  const c = await fixture(t);
  mockPhotos(t);
  c.photos[c.id] = originalPhoto;
  const {keys,started,photoIds,photoKey,photoStore} = await c.backup.captureVaultSnapshot(c.latestPhotos);
  const journal = {format:'mrtictoctalk-vault-import-journal-v'+version,started,keys,
    ...version === 1 ? {photos:{...c.photos}} : {photoIds,photoKey,photoStore}};
  c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY,JSON.stringify(journal));
  c.photos[c.id] = incomingPhoto;
  c.photos.extra = newerPhoto;
  await c.db.clear(c.db.load().revision);
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.deepEqual(c.photos,{[c.id]:originalPhoto});
  assert.deepEqual(c.db.load().watches,[c.watch]);
  assert.equal(c.backup.importJournalState(),'none');
});

async function photoTabs(t) {
  const c = await fixture(t);
  const idb = installFakeIndexedDB();
  const a = await load('app/collection-store.js');
  const b = await import(pathToFileURL(path.join(root,'app/collection-store.js')).href+'?photoSibling');
  class Sibling extends MemoryStorage { get length() { return this.m.size; } }
  const other = new Sibling();
  other.m = c.storage.m;
  const proto = IDBObjectStore.prototype;
  const native = Object.getOwnPropertyDescriptors(proto);
  a.install(c.storage);
  t.after(() => {
    b._debug.reset(other); a._debug.reset(c.storage);
    delete globalThis.indexedDB; delete globalThis.IDBObjectStore;
  });
  await a.enableEncryption(PASS);
  Object.defineProperties(proto,native);
  b.install(other);
  await b.unlock(PASS);
  const save = async () => {
    await b.refreshEncrypted();
    other.failOn = k => k === b.SEALED_KEY;
    await assert.rejects(b.conditionalPhotoWrite('late',undefined,photo('late')), /Quota/);
    other.failOn = null;
    assert.ok(idb.records.get('late').sealed);
  };
  return {c,a,b,idb,save};
}

for (const kind of ['bundle','encrypted']) for (const late of [false,true]) {
  test('R6-2 stale encrypted photos refuse ' + kind + ' receipt, late=' + late, async t => {
    const {c,a,save} = await photoTabs(t);
    if (late) c.onRead = async () => {
      if (!c.db.load().backed_up_on) return;
      c.onRead = null;
      await save();
    };
    else await save();
    const feedback = await c.run(kind);
    assert.match(feedback,/another backup/);
    assert.equal(c.storage.getItem('mrtictoctalk:app-receipts:v1'),null);
    due(c);
    await a.lock();
    await a.unlock(PASS);
    assert.equal(a._debug.photoCount(),1);
  });
}

test('R6-3 Replace rollback restores notes alongside another valuation', async t => {
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  await other.update({...c.watch,notes:'Original',estimate:100},other.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  Object.assign(source.watches[0],{notes:'Imported',estimate:200});
  c.onRead = async () => {
    const state = other.load();
    if (state.watches[0].notes !== 'Imported') return;
    c.onRead = null;
    await other.update({...state.watches[0],estimate:300},state.revision);
    throw Error('Interrupted Replace');
  };
  await importRecords(c,source,'replace',kept);
  const [watch] = c.db.load().watches;
  assert.equal(watch.notes,'Original');
  assert.equal(watch.estimate,300);
});

const historyKey = 'mrtictoctalk:app-value-history:v1';
const bindersKey = 'mrtictoctalk:app-binders:v1';
const binder = {id:'mine',name:'Saved',created:'2025-01-01'};
test('R6-4 rollback removes imported archive and portfolio entries but keeps sibling edits', async t => {
  const c = await fixture(t);
  const bundle = await c.backup.buildBundle(c);
  bundle.prefs.archived = {[c.id]:sold};
  const point = {date:'2024-01-01',count:1,total_cents:100};
  const later = {...point,date:'2025-01-01'};
  bundle.collection.value_history = [point];
  bundle.collection.binders = {binders:[{...binder,id:'imported'}],assign:{[c.id]:'imported'}};
  await assert.rejects(c.backup.stagedImport(c.latestPhotos,journal =>
    c.backup.importBundle(bundle,{...c,journal}),async () => {
    assert.deepEqual(getArchive(c)[c.id],sold);
    const watch = await addWatch(c,{...item,model:'New'});
    for (const [key,change] of [
      [PREFS,p => p.layout = 'grid'],[historyKey,h => h.push(later)],
      [bindersKey,b => { b.binders.push(binder); b.assign[watch.id] = binder.id; }]
    ]) {
      const value = JSON.parse(c.storage.getItem(key));
      change(value);
      c.storage.setItem(key,JSON.stringify(value));
    }
    return false;
  }),kept);
  const watches = c.db.load().watches;
  assert.equal(watches.length,2);
  assert.equal(getArchive(c)[c.id],undefined);
  assert.equal(JSON.parse(c.storage.getItem(PREFS)).layout,'grid');
  assert.deepEqual(JSON.parse(c.storage.getItem(historyKey)),[later]);
  assert.deepEqual(JSON.parse(c.storage.getItem(bindersKey)),{binders:[binder],assign:{[watches[1].id]:binder.id}});
});

test('R6-5 retry disable removes only exact previous plaintext copies', async t => {
  const {c,vault,idb} = await setupPhotos(t);
  c.storage.setItem(historyKey,'[{"count":1}]');
  await vault.enableEncryption(PASS);
  idb.state.failWrites = 1;
  await assert.rejects(vault.disableEncryption(PASS));
  assert.ok(c.storage.m.has(historyKey));
  c.storage.removeItem(historyKey);
  await vault.flush();
  idb.state.failWrites = 1;
  await assert.rejects(vault.disableEncryption(PASS));
  await vault.lock();
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
  assert.equal(c.storage.getItem(historyKey),null);
});

test('R6-6 restart during verification undoes an inherited same value date', async t => {
  const c = await fixture(t);
  let crashed;
  c.onRead = async () => {
    if (!c.db.load().backed_up_on) return;
    c.onRead = null;
    const other = c.shared.openCollection(c.storage);
    await other.update(c.watch,other.load().revision);
    crashed = new Map(c.storage.m);
    throw Error('Interrupted');
  };
  await c.run('bundle');
  assert.ok(crashed);
  c.storage.m = crashed;
  await c.backup.cleanupOrphanPhotoCopies();
  assert.equal(c.db.load().backed_up_on,'');
  assert.ok(c.shared.needsBackup(c.db.load()));
});

test('R6-7 failed import state update never strands a journal without photos', async t => {
  const c = await fixture(t);
  c.photos[c.id] = originalPhoto;
  const key = c.backup.IMPORT_JOURNAL_KEY;
  c.storage.failOn = k => k === key;
  await assert.rejects(c.backup.stagedImport(c.latestPhotos,async () => assert.fail()),/recovery copy/);
  c.storage.failOn = null;
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.equal(c.backup.importJournalState(),'none');
  assert.equal(c.photos[c.id],originalPhoto);
});

for (const lock of [false,true]) test('R6-7 encrypted cleanup quota failure restores Replace, lock=' + lock, async t => {
  const c = await fixture(t);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [{...c.watch,id:'replacement'}];
  const {a} = await encryptedTabs(t,c);
  let failed = false;
  c.storage.failOn = key => {
    if (key === a.SEALED_KEY && !c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY) &&
        c.db.load().watches[0].id === 'replacement') return failed = true;
    return false;
  };
  await importRecords(c,source,'replace',/Quota|recovery copy/);
  assert.ok(failed);
  c.storage.failOn = null;
  if (lock) await a.lock();
  a._debug.reset(c.storage);
  a.install(c.storage);
  await a.unlock(PASS);
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.deepEqual(c.db.load().watches,[c.watch]);
  assert.equal(c.backup.importJournalState(),'none');
  assert.equal(c.get('backup-feedback').textContent.includes('restored unchanged'),true);
});

for (const format of ['bundle','records']) test('R6-8 ' + format + ' keeps a binder assigned during photo work', async t => {
  const c = await fixture(t);
  mockPhotos(t);
  const bundle = await c.backup.buildBundle(c);
  bundle.collection.watches.push({...c.watch,id:'incoming'});
  bundle.collection.vault_photos = {version:1,photos:{incoming:incomingPhoto}};
  const other = c.shared.openCollection(c.storage);
  let added;
  c.onRead = async () => {
    if (added || !other.load().watches.some(w => w.id === 'incoming')) return;
    const saved = await other.add({...item,model:'Concurrent'},other.load().revision);
    added = saved.watches.at(-1).id;
    c.storage.setItem(bindersKey,JSON.stringify({binders:[binder],assign:{[added]:binder.id}}));
  };
  if (format === 'records') await importRecords(c,bundle.collection,'merge');
  else await c.backup.stagedImport(c.latestPhotos,journal => c.backup.importBundle(bundle,{...c,journal}));
  assert.ok(added);
  assert.equal(JSON.parse(c.storage.getItem(bindersKey)).assign[added],binder.id);
});

for (const late of [false,true]) test('R6-9 JSON waits for import, late=' + late, async t => {
  const c = await fixture(t);
  const start = () => c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY,JSON.stringify({format:'mrtictoctalk-vault-import-journal-v2',operation:'other',entries:[]}));
  if (late) c.mutate = start; else start();
  await c.run('json');
  assert.match(c.get('backup-feedback').textContent,/Wait for the import/);
  assert.equal(c.files.length,0);
  assert.equal(c.storage.getItem(STATUS),null);
});

for (const kind of ['json','emergency']) test('R6-9 ' + kind + ' applies restore limit with guidance', async t => {
  const c = await fixture(t);
  for (let i=0;i<501;i++) c.photos['p'+i] = originalPhoto;
  const message = /Remove photos from some watches until 500 or fewer remain/;
  if (kind === 'json') {
    await c.run('json');
    assert.match(c.get('backup-feedback').textContent,message);
    assert.equal(c.files.length,0);
    assert.equal(c.storage.getItem(STATUS),null);
  } else await assert.rejects(c.backup.buildBundle(c),message);
});

test('R6-10 failed clear retry refuses to erase another tab’s photo', async t => {
  const {a,b,c,idb} = await photoTabs(t);
  idb.state.failWrites = 5;
  indexedDB.open().result.transaction('photos','readwrite').objectStore().clear();
  await assert.rejects(b.flush());
  idb.state.failWrites = 0;
  c.storage.failOn = key => key === a.SEALED_KEY;
  await assert.rejects(a.conditionalPhotoWrite('late',undefined,photo('late')),/Quota/);
  c.storage.failOn = null;
  const saved = idb.records.get('late');
  assert.ok(saved.sealed);
  await assert.rejects(b.flush(),/changed in another tab/);
  assert.deepEqual(idb.records.get('late'),saved);
});

// Round 7. Keep the sibling saves on real, non-reentrant Web Locks.
for (const reverse of [false,true]) test('R7-1 Replace preserves metadata and valuation, reverse=' + reverse, async t => {
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  const metadata = {warrantyDate:'2029-01-02',services:[
    {date:'2025-01-01',cost:4500,description:'Inspection',nextDate:''}
  ]};
  const enriched = c.shared.vaultEdit(metadata,c.watch);
  if (!reverse) await other.update(enriched,other.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [reverse ? enriched : c.watch];
  c.onRead = async () => {
    const state = other.load();
    if (Boolean(state.watches[0].vault) !== reverse) return;
    c.onRead = null;
    await other.update(c.shared.vaultEdit({valuation:34500,estimateDate:'2026-01-02'},state.watches[0]),state.revision);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',kept);
  const [watch] = other.load().watches;
  assert.equal(watch.id,c.id);
  assert.equal(watch.estimate,34500);
  assert.equal(watch.vault.estimateDate,'2026-01-02');
  assert.deepEqual(watch.vault?.services ?? [],reverse ? [] : metadata.services);
  assert.equal(watch.vault?.warrantyDate ?? '',reverse ? '' : metadata.warrantyDate);
  assert.equal(c.backup.importJournalState(),'none');
});

test('R7-2 upgrade from main retains ambiguous plaintext without reverting a sealed edit', async t => {
  const c = await fixture(t);
  const vault = await load('app/collection-store.js');
  // Generated by f54f7bec94db54f4b9391bf9a5ab0d3fcbe05f96 with PASS.
  // Throw at removeItem(SEALED_KEY) in disableEncryption, update model,
  // flush and lock. Main itself reopens this snapshot with "Sealed edit".
  c.storage.m = new Map(JSON.parse(read('_tools/tests/vault-disable-f54f7bec9.json')));
  const plain = c.storage.m.get(COLLECTION);
  assert.equal(JSON.parse(plain).watches[0].model,'Original');
  vault.install(c.storage);
  t.after(() => vault._debug.reset(c.storage));
  await vault.unlock(PASS);
  assert.equal(c.db.load().watches[0].model,'Sealed edit');
  assert.equal(c.storage.m.get(COLLECTION),plain);
  assert.match(c.get('vault-save-error').textContent,/kept.*recovery/);
});

const photoURL = name => 'data:image/jpeg;base64,' + Buffer.from('full-'+name).toString('base64');
for (const op of ['put','delete']) test('R7-3 encrypted retry preserves a newer photo after failed ' + op, async t => {
  const {a,b,c,idb} = await photoTabs(t);
  assert.ok(await a.conditionalPhotoWrite('first',undefined,photo('first')));
  await b.refreshEncrypted();
  idb.state.failWrites = 8;
  const store = indexedDB.open().result.transaction('photos','readwrite').objectStore();
  if (op === 'put') store.put({...photo('older'),id:'first'});
  else store.delete('first');
  await assert.rejects(b.flush());
  idb.state.failWrites = 0;
  c.storage.failOn = key => key === a.SEALED_KEY;
  await assert.rejects(a.conditionalPhotoWrite('first',photoURL('first'),photo('newer')),/Quota/);
  c.storage.failOn = null;
  const newer = idb.records.get('first');
  await assert.rejects(b.flush(),/changed in another tab/);
  assert.deepEqual(idb.records.get('first'),newer);
  await a.lock();
  await a.unlock(PASS);
  await a.verifyExportPhotos({first:photoURL('newer')});
});

test('R7-4 startup reads the persisted import photo despite an unchanged envelope', async t => {
  const {c,a,idb,save} = await photoTabs(t);
  // The v1 style inline copy below doesn't need a separate journal database.
  const open = indexedDB.open;
  indexedDB.open = name => {
    if (name !== c.backup.PHOTO_JOURNAL_DB) return open(name);
    const request = {};
    queueMicrotask(() => request.onerror());
    return request;
  };
  const journal = {format:'mrtictoctalk-vault-import-journal-v2',keys:{},photos:{},
    operation:crypto.randomUUID(),entries:[]};
  (await load('app/recovery-journal.mjs')).appendEntry(journal.entries,journal.operation,'photo','late',null,photoURL('late'));
  c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY,JSON.stringify(journal));
  await a.flush();
  await save();
  assert.equal(a._debug.photoCount(),0);
  assert.ok(idb.records.has('late'));
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.equal(idb.records.has('late'),false);
  assert.equal(c.backup.importJournalState(),'none');
  await a.lock();
  await a.unlock(PASS);
  assert.equal(a._debug.photoCount(),0);
});

test('R7-5 rejected encrypted receipt stays armed across rollback quota failure', async t => {
  const c = await fixture(t);
  const {a} = await encryptedTabs(t,c);
  const key = c.backup.IMPORT_JOURNAL_KEY;
  c.onRead = async () => {
    if (!c.db.load().backed_up_on) return;
    c.onRead = null;
    setArchive(c,{[c.id]:sold});
    await a.flush();
    c.storage.failOn = name => name === a.SEALED_KEY;
  };
  assert.equal(await c.run('bundle'),changed);
  assert.ok(c.storage.getItem(key));
  assert.match(c.get('bundle-backup-status').textContent,/could not be confirmed/);
  c.storage.failOn = null;
  a._debug.reset(c.storage);
  a.install(c.storage);
  await a.unlock(PASS);
  assert.ok(c.db.load().backed_up_on);
  await c.backup.cleanupOrphanPhotoCopies();
  await a.lock();
  await a.unlock(PASS);
  assert.ok(c.shared.needsBackup(c.db.load()));
  assert.equal(c.storage.getItem(key),null);
});

test('R7-6 same value sibling save queued ahead of receipt undo stays provisional', async t => {
  // Deliver stale revision throws as rejections inside Node's native lock.
  const request = navigator.locks.request.bind(navigator.locks);
  t.mock.method(navigator.locks,'request',(name,callback) => request(name,async () => callback()));
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  c.onRead = async () => {
    if (!other.load().backed_up_on) return;
    c.onRead = null;
    setArchive(c,{[c.id]:sold});
    await other.update(c.watch,other.load().revision);
  };
  const restore = c.db.restore;
  let raced = false;
  c.db.restore = async (...args) => {
    if (!raced) {
      raced = true;
      await other.update(c.watch,other.load().revision);
    }
    return restore(...args);
  };
  assert.equal(await c.run('bundle'),changed);
  assert.ok(raced);
  due(c);
});

test('R7-7 Merge keeps a note cleared after confirmation', async t => {
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  await other.update({...c.watch,notes:'Clear me'},other.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  c.onRead = async () => {
    c.onRead = null;
    await other.update({...c.watch,notes:''},other.load().revision);
  };
  await importRecords(c,source,'merge');
  assert.equal(other.load().watches[0].notes,'');
  assert.deepEqual(other.load().conflicts,[]);
});

for (const sameDay of [true,false]) test('R7-8 archive rollback keeps the later whole decision, same day=' + sameDay, async t => {
  const c = await fixture(t);
  const bundle = await c.backup.buildBundle(c);
  const imported = {status:'archived',at:'2026-01-01T10:00:00.000Z',...sold};
  const decision = {...sold,archived_on:sameDay ? sold.archived_on : '2026-01-02'};
  const later = {status:'archived',at:decision.archived_on+'T11:00:00.000Z',...decision};
  bundle.prefs.archived = {[c.id]:sold};
  bundle.prefs.archive_status_history = {[c.id]:[imported]};
  await assert.rejects(c.backup.stagedImport(c.latestPhotos,journal =>
    c.backup.importBundle(bundle,{...c,journal}),() => {
    const prefs = JSON.parse(c.storage.getItem(PREFS));
    assert.deepEqual(prefs.archived[c.id],sold);
    prefs.archived[c.id] = decision;
    prefs.archive_status_history[c.id].push(later);
    c.storage.setItem(PREFS,JSON.stringify(prefs));
    return false;
  }),kept);
  assert.deepEqual(getArchive(c)[c.id],decision);
  assert.deepEqual(JSON.parse(c.storage.getItem(PREFS)).archive_status_history[c.id].at(-1),later);
  assert.equal((await c.backup.buildBundle(c)).counts.active_watches,0);
});

test('R7-9 a surviving assignment preserves its imported binder', async t => {
  const c = await fixture(t);
  c.storage.setItem(bindersKey,JSON.stringify({binders:[binder],assign:{[c.id]:binder.id}}));
  const bundle = await c.backup.buildBundle(c);
  const incoming = {...binder,id:'incoming',name:'Imported'};
  bundle.collection.binders = {binders:[incoming],assign:{}};
  await assert.rejects(c.backup.stagedImport(c.latestPhotos,journal =>
    c.backup.importBundle(bundle,{...c,journal}),() => {
    const state = JSON.parse(c.storage.getItem(bindersKey));
    assert.ok(state.binders.some(b => b.id === incoming.id));
    state.assign[c.id] = incoming.id;
    c.storage.setItem(bindersKey,JSON.stringify(state));
    return false;
  }),kept);
  const saved = (await c.backup.buildBundle(c)).collection.binders;
  assert.equal(saved.assign[c.id],incoming.id);
  assert.deepEqual(saved.binders,[binder,incoming]);
});

test('R7-10 a retained Wishlist copy is reconciled once across unlocks', async t => {
  const c = await fixture(t);
  const vault = await load('app/collection-store.js');
  const original = {...wanted,id:'original'};
  c.storage.setItem(WISH,JSON.stringify([original]));
  vault.install(c.storage);
  t.after(() => vault._debug.reset(c.storage));
  await vault.enableEncryption(PASS);
  await vault.lock();
  c.storage.m.set(WISH,JSON.stringify([wanted]));
  await vault.unlock(PASS);
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)).map(w => w.id),['original','wanted']);
  c.storage.setItem(WISH,JSON.stringify([original]));
  await vault.flush();
  await vault.lock();
  vault._debug.reset(c.storage);
  vault.install(c.storage);
  await vault.unlock(PASS);
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[original]);
  assert.deepEqual(JSON.parse(c.storage.m.get(WISH)),[wanted]);
});

test('R7-11 a pending rotation refuses clear before its shadows can be stranded', async t => {
  const {vault,idb,reopen} = await setupPhotos(t);
  await vault.enableEncryption(PASS);
  vault._debug.simulateCrash = 'phase2';
  await assert.rejects(vault.changePassphrase(PASS,PASS+'new'),/Simulated crash/);
  assert.ok(vault._debug.pendingRotation());
  const tx = indexedDB.open().result.transaction('photos','readwrite');
  idb.state.failWrites = 2;
  assert.throws(() => tx.objectStore().clear(),/Finish photo recovery/);
  idb.state.failWrites = 0;
  reopen();
  await vault.unlock(PASS+'new');
  assert.equal(vault._debug.photoCount(),2);
  assert.equal(vault._debug.pendingRotation(),null);
  assert.ok(await vault.verifyPersisted());
});

for (const mid of [false,true]) test('R7-12 CSV refuses an overlapping import, generation changed=' + mid, async t => {
  const c = await fixture(t);
  const key = c.backup.IMPORT_JOURNAL_KEY;
  const snapshot = JSON.stringify(await c.backup.captureVaultSnapshot(c.latestPhotos));
  if (mid) {
    const read = c.storage.getItem.bind(c.storage);
    c.storage.getItem = k => {
      if (k === COLLECTION) c.storage.setItem(key,snapshot);
      return read(k);
    };
  } else c.storage.setItem(key,snapshot);
  await c.run('csv');
  assert.match(c.get('backup-feedback').textContent,/Wait for the import/);
  assert.equal(c.files.length,0);
  assert.equal(c.storage.getItem(STATUS),null);
});

function round8(name, run) {
  test(name, async t => {
    const request = navigator.locks.request.bind(navigator.locks);
    t.mock.method(navigator.locks,'request',(name,callback) => request(name,async () => callback()));
    await run(t);
  });
}

round8('R8-1 Replace restores same date services in either order alongside a later service', async t => {
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  const service = (description,cost,date='2025-01-01') => ({date,cost,description,nextDate:''});
  const inspection = service('Inspection',100);
  const repair = service('Repair',4500);
  const polish = service('Polish',200,'2026-02-02');
  const imported = service('Imported',300);
  for (const services of [[inspection,repair],[repair,inspection],[inspection,inspection],[inspection,imported]]) {
    await other.update(c.shared.vaultEdit({services},c.watch),other.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [c.shared.vaultEdit({services:[imported]},c.watch)];
    c.onRead = async () => {
      const state = other.load();
      if (state.watches[0].vault.services[0].description !== 'Imported') return;
      c.onRead = null;
      await other.update(c.shared.vaultEdit({services:[imported,polish]},state.watches[0]),state.revision);
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',kept);
    const restored = other.load().watches[0].vault.services;
    assert.deepEqual(restored.filter(row => row.date === inspection.date),services);
    assert.deepEqual(restored.filter(row => row.date !== inspection.date),[polish]);
    assert.equal(c.backup.importJournalState(),'none');
  }
});

round8('R8-2 deleting a sealed edit never resurrects the quarantined main copy', async t => {
  const c = await fixture(t);
  const vault = await load('app/collection-store.js');
  c.storage.m = new Map(JSON.parse(read('_tools/tests/vault-disable-f54f7bec9.json')));
  const plain = c.storage.m.get(COLLECTION);
  vault.install(c.storage);
  t.after(() => vault._debug.reset(c.storage));
  await vault.unlock(PASS);
  const state = c.db.load();
  assert.equal(state.watches[0].model,'Sealed edit');
  await c.db.remove(state.watches[0].id,state.revision);
  await vault.flush();
  for (const reload of [false,true]) {
    await vault.lock();
    if (reload) { vault._debug.reset(c.storage); vault.install(c.storage); }
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().watches,[]);
    assert.equal(c.storage.m.get(COLLECTION),plain);
  }
});

round8('R8-3 unmarked main disable photos recover for both exports and disable after reload', async t => {
  const {c,vault,idb,reopen} = await setupPhotos(t);
  c.photos = {first:photoURL('first'),second:photoURL('second')};
  await vault.enableEncryption(PASS);
  for (const id of Object.keys(c.photos)) idb.records.set(id,photo(id));
  for (let i=0; i<2; i++) {
    reopen();
    await vault.unlock(PASS);
    for (const id of Object.keys(c.photos)) assert.ok(idb.records.get(id).sealed);
    await vault.verifyExportPhotos(c.photos);
    for (const kind of ['bundle','encrypted']) assert.match(await c.run(kind),/^Backup generated/);
    // The mock DOM retains closed dialogs. Discard the first before reopening.
    c.elements.splice(c.elements.findIndex(el => el.tag === 'dialog'));
    await vault.lock();
  }
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
});

round8('R8-4 rollback removes only the assignment for a discarded imported watch', async t => {
  const c = await fixture(t);
  const original = {binders:[binder],assign:{[c.id]:binder.id}};
  c.storage.setItem(bindersKey,JSON.stringify(original));
  const bundle = await c.backup.buildBundle(c);
  bundle.collection.watches.push({...c.watch,id:'incoming',model:'New'});
  await assert.rejects(c.backup.stagedImport(c.latestPhotos,journal =>
    c.backup.importBundle(bundle,{...c,journal}),() => {
    assert.ok(c.db.load().watches.some(row => row.id === 'incoming'));
    const state = JSON.parse(c.storage.getItem(bindersKey));
    state.assign.incoming = binder.id;
    c.storage.setItem(bindersKey,JSON.stringify(state));
    return false;
  }),/put back|newer changes/i);
  assert.deepEqual(c.db.load().watches.map(row => row.id),[c.id]);
  assert.deepEqual(JSON.parse(c.storage.getItem(bindersKey)),original);
  assert.equal(c.backup.importJournalState(),'none');
  await c.backup.recoverInterruptedImport(c.latestPhotos);
});

round8('R8-5 identical save after blocked plain rollback still inherits a rejected date', async t => {
  const c = await fixture(t);
  for (const save of [true,false]) {
    const other = c.shared.openCollection(c.storage);
    c.onRead = async () => {
      if (!other.load().backed_up_on) return;
      c.onRead = null;
      if (save) await other.update(c.watch,other.load().revision);
      else setArchive(c,{[c.id]:sold});
      c.storage.failOn = key => key === COLLECTION;
    };
    assert.equal(await c.run('bundle'),changed);
    assert.ok(c.storage.getItem(pendingKey));
    c.storage.failOn = null;
    const state = other.load();
    assert.ok(state.backed_up_on);
    await other.update(state.watches[0],state.revision);
    await c.backup.cleanupOrphanPhotoCopies();
    assert.equal(other.load().backed_up_on,'');
    assert.ok(c.shared.needsBackup(other.load()));
    assert.equal(c.storage.getItem(pendingKey),null);
  }
});

// Round 9 uses the same native Web Locks wrapper as Round 8.
for (const scenario of ['Inspection first','Polish first','cost edit','duplicate date edit']) {
  round8('R9-1 Replace reconciles service occurrences: ' + scenario, async t => {
    const c = await fixture(t);
    const other = c.shared.openCollection(c.storage);
    const inspection = {date:'2025-01-01',description:'Inspection',cost:100,nextDate:''};
    const polish = {...inspection,description:'Polish',cost:200};
    const repair = {...inspection,date:'2025-02-01',description:'Repair',cost:4500};
    let before = [inspection], written = [repair], live = [repair,polish], expected = [inspection,polish];
    if (scenario === 'Polish first') {
      before = [polish]; live = [inspection,repair]; expected = [polish,inspection];
    } else if (scenario === 'cost edit') {
      before = [inspection,repair]; written = [inspection];
      live = [{...inspection,cost:300},{...polish,date:repair.date}];
      expected = [live[0],repair,live[1]];
    } else if (scenario === 'duplicate date edit') {
      before = [inspection,polish]; written = [{...inspection,cost:900},polish];
      live = [{...written[0],description:'Checked'},polish];
      expected = [{...inspection,description:'Checked'},polish];
    }
    await other.update(c.shared.vaultEdit({services:before},c.watch),other.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [c.shared.vaultEdit({services:written},c.watch)];
    c.onRead = async () => {
      const state = other.load();
      if (!require('node:util').isDeepStrictEqual(state.watches[0].vault.services,written)) return;
      c.onRead = null;
      await other.update(c.shared.vaultEdit({services:live},state.watches[0]),state.revision);
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',kept);
    assert.deepEqual(other.load().watches[0].vault.services,expected);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const scenario of ['deleted rows','Wishlist conflict','rewritten disable','rotation']) {
  round8('R9-2 retained plaintext never restores ' + scenario, async t => {
    const {c,vault,idb,reopen} = await setupPhotos(t);
    const keep = {...wanted,id:'keep'};
    const extra = await addWatch(c,{...item,model:'Keep'});
    c.storage.setItem(WISH,JSON.stringify([wanted,keep]));
    let plain = c.storage.getItem(COLLECTION);
    const wish = c.storage.getItem(WISH);
    await vault.enableEncryption(PASS);
    if (scenario === 'rewritten disable') {
      idb.state.failWrites = 1;
      await assert.rejects(vault.disableEncryption(PASS));
      assert.ok(JSON.parse(c.storage.m.get(recoveryKey30)).some(entry=>entry.kind==='disable' && entry.store===COLLECTION));
      plain = JSON.stringify({...JSON.parse(plain),revision:'rewritten'});
      c.storage.m.set(COLLECTION,plain);
      await vault.lock();
      await vault.unlock(PASS);
      assert.equal(c.storage.m.get(COLLECTION),plain);
      // A second disable must still recognize the earlier quarantine even
      // when a new sealed watch now makes the copy look partial.
      await addWatch(c,{...item,model:'Later'});
      await vault.flush();
      idb.state.failWrites = 1;
      await assert.rejects(vault.disableEncryption(PASS));
    }
    if (scenario === 'Wishlist conflict') plain = JSON.stringify({...JSON.parse(plain),revision:'older'});
    c.storage.m.set(COLLECTION,plain);
    c.storage.m.set(WISH,wish);
    if (scenario === 'Wishlist conflict') {
      c.storage.setItem(WISH,JSON.stringify([{...wanted,model:'Edited'},keep]));
      await vault.flush();
      await vault.lock();
      await vault.unlock(PASS);
      assert.equal(JSON.parse(c.storage.getItem(WISH))[0].model,'Edited');
      // A later sealed addition makes the old copy a partial snapshot.
      c.storage.setItem(WISH,JSON.stringify([keep,{...wanted,id:'new'}]));
    } else c.storage.setItem(WISH,JSON.stringify([keep]));
    await c.db.remove(c.id,c.db.load().revision);
    await vault.flush();
    await vault.lock();
    await vault.unlock(PASS);
    let pass = PASS;
    if (scenario === 'rotation') {
      pass += ' rotated';
      await vault.changePassphrase(PASS,pass);
      await addWatch(c,{...item,model:'New'});
      c.storage.setItem(WISH,JSON.stringify([keep,{...wanted,id:'new'}]));
      await vault.flush();
    }
    for (const reload of [false,true]) {
      if (reload) { await vault.lock(); reopen(); await vault.unlock(pass); }
      const ids = c.db.load().watches.map(w => w.id);
      assert.ok(ids.includes(extra.id) && !ids.includes(c.id));
      assert.ok(!JSON.parse(c.storage.getItem(WISH)).some(w => w.id === wanted.id));
      assert.equal(c.storage.m.get(COLLECTION),plain);
      if (scenario !== 'rewritten disable') assert.equal(c.storage.m.get(WISH),wish);
    }
  });
}

for (const scenario of ['deleted binder','collection only','existing orphan','null base']) {
  round8('R9-3 rollback prunes assignments: ' + scenario, async t => {
    const c = await fixture(t);
    const deleting = scenario === 'deleted binder';
    const assign = deleting ? {[c.id]:binder.id} : scenario === 'existing orphan' ? {missing:binder.id} : {};
    const save = state => c.storage.setItem(bindersKey,JSON.stringify(state));
    save({binders:[binder],assign});
    if (scenario === 'null base') c.storage.removeItem(COLLECTION);
    const original = c.db.load().watches;
    // Replay the precise tracked writes of an interrupted Replace, including
    // older journals with a null collection base and no legacy field.
    await assert.rejects(c.backup.stagedImport(c.latestPhotos,async journal => {
      assert.equal(journal.keys[COLLECTION],c.storage.getItem(COLLECTION));
      await c.db.restore({...c.db.load(),watches:[{...c.watch,id:'incoming'}]},'replace',c.db.load().revision);
      (await load('app/recovery-journal.mjs')).appendEntry(journal.entries,journal.operation,'import',COLLECTION,journal.keys[COLLECTION],c.storage.getItem(COLLECTION));
      if (scenario !== 'collection only') {
        const binders = c.storage.getItem(bindersKey);
        save({binders:[binder],assign:{}});
        (await load('app/recovery-journal.mjs')).appendEntry(journal.entries,journal.operation,'import',bindersKey,binders,c.storage.getItem(bindersKey));
      }
      c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY,JSON.stringify(journal));
    },() => {
      if (deleting) save({binders:[],assign:{}});
      if (scenario === 'collection only') save({binders:[binder],assign:{incoming:binder.id}});
      return false;
    }),error => error.rolledBack === true);
    assert.deepEqual(c.db.load().watches,original);
    assert.deepEqual(JSON.parse(c.storage.getItem(bindersKey)),{binders:deleting ? [] : [binder],assign:{}});
    assert.equal(c.backup.importJournalState(),'none');
    await c.backup.recoverInterruptedImport(c.latestPhotos);
  });
}

for (const quota of [false,true]) round8('R9-4 pre-verification archive and identical save, quota=' + quota, async t => {
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  const reminder = Object.assign(document.createElement('p'),{id:'backup-reminder',hidden:true});
  const mark = c.db.markBackedUp;
  const waiting = Promise.withResolvers();
  c.db.markBackedUp = revision => {
    const task = mark(revision);
    waiting.resolve();
    return task;
  };
  c.onRead = async () => {
    const state = other.load();
    if (!state.backed_up_on) return;
    c.onRead = null;
    await other.update(state.watches[0],state.revision);
    if (quota) c.storage.failOn = key => key === COLLECTION;
  };
  let task;
  await navigator.locks.request(COLLECTION, async () => {
    task = c.run('bundle');
    await waiting.promise;
    setArchive(c,{[c.id]:sold});
  });
  assert.equal(await task,changed);
  assert.equal(c.onRead,null);
  if (quota) {
    assert.ok(c.storage.getItem(pendingKey));
    await c.backup.cleanupOrphanPhotoCopies();
    assert.ok(c.storage.getItem(pendingKey));
    c.storage.failOn = null;
    await c.backup.cleanupOrphanPhotoCopies();
  }
  assert.equal(other.load().backed_up_on,'');
  assert.ok(c.shared.needsBackup(other.load()));
  assert.equal(reminder.hidden,false);
  assert.equal(c.storage.getItem(pendingKey),null);
  c.db.markBackedUp = mark;
  const verified = new Set();
  for (const sequence of [1,2]) {
    assert.match(await c.run('bundle'),/^Backup generated/);
    verified.add(c.db.load().revision);
    assert.equal(verified.size,sequence);
    assert.equal(c.db.load().backed_up_on,c.shared.today());
    assert.equal(c.backup.importJournalState(),'none');
  }
});

for (const rotation of [true,false]) round8('R9-5 seal late plaintext photos, pending rotation=' + rotation, async t => {
  const {c,vault,idb,reopen} = await setupPhotos(t);
  await vault.enableEncryption(PASS);
  let pass = PASS;
  if (rotation) {
    pass += ' rotated';
    vault._debug.simulateCrash = 'phase2';
    await assert.rejects(vault.changePassphrase(PASS,pass),/Simulated crash/);
    assert.ok(vault._debug.pendingRotation());
  }
  idb.records.set('first',photo('first'));
  c.photos = {first:photoURL('first'),second:photoURL('second')};
  c.photos.late = photoURL('late');
  if (rotation) {
    // This late live row has no matching rotation shadow.
    idb.records.set('late',photo('late'));
  } else {
    let writes = 0;
    Object.defineProperty(idb.state,'writeCount',{get:() => writes,set(value) {
      writes = value;
      if (value === 1) idb.records.set('late',photo('late'));
    }});
  }
  reopen();
  await vault.unlock(pass);
  for (const id of Object.keys(c.photos)) assert.ok(idb.records.get(id).sealed);
  await vault.verifyExportPhotos(c.photos);
  for (const kind of ['bundle','encrypted']) assert.match(await c.run(kind),/^Backup generated/);
});

// Round 10 shares the strict, non-reentrant Web Locks harness with R8 and R9.
for (const action of ['replace','delete','unchanged','continuous']) {
  round8('R10-1 interrupted disable photo recovery: ' + action, async t => {
    const {c,vault,idb,reopen} = await setupPhotos(t);
    await vault.enableEncryption(PASS);
    const remove = c.storage.m.delete.bind(c.storage.m);
    let disk, photos;
    const stop = t.mock.method(c.storage.m,'delete',key => {
      if (key === vault.SEALED_KEY) {
        disk = new Map(c.storage.m);
        photos = new Map(idb.records);
        throw Error('Interrupted disable');
      }
      return remove(key);
    });
    await assert.rejects(vault.disableEncryption(PASS),/Interrupted disable/);
    stop.mock.restore();
    // A killed tab cannot execute the catch block's compensating writes.
    assert.ok(disk?.has(vault.SEALED_KEY) && photos?.size);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    assert.ok(JSON.parse(c.storage.m.get(recoveryKey30)).some(entry=>entry.kind==='disable' && entry.store===COLLECTION));
    assert.ok(!idb.records.get('first').sealed);
    reopen();
    let writes = 0;
    Object.defineProperty(idb.state,'writeCount',{get:() => writes,set(n) {
      writes = n;
      if (action === 'continuous') idb.records.set('late'+n,photo('late'+n));
      if (n !== 1) return;
      if (action === 'replace') idb.records.set('first',{...photo('replacement'),id:'first'});
      if (action === 'delete') idb.records.delete('first');
    }});
    if (action === 'continuous') {
      await assert.rejects(vault.unlock(PASS),/Unlock to finish protection/);
      assert.ok(vault.status().locked);
      assert.equal(writes,3);
      assert.equal(idb.records.size,5);
      assert.equal(await idb.records.get('late3').full.text(),'full-late3');
      return;
    }
    await vault.unlock(PASS);
    c.photos = {second:photoURL('second')};
    if (action !== 'delete') c.photos.first = photoURL(action === 'replace' ? 'replacement' : 'first');
    assert.equal(idb.records.has('first'),action !== 'delete');
    for (const row of idb.records.values()) assert.ok(row.sealed);
    await vault.verifyExportPhotos(c.photos);
    for (const kind of ['bundle','encrypted']) assert.match(await c.run(kind),/^Backup generated/);
    await vault.disableEncryption(PASS);
    if (action === 'replace') assert.equal(await idb.records.get('first').full.text(),'full-replacement');
    if (action === 'delete') assert.ok(!idb.records.has('first'));
  });
}

for (const scenario of ['shared row','only row','rotation','older envelope']) {
  round8('R10-2 delete then replace before unlock: ' + scenario, async t => {
    const {c,vault,reopen} = await setupPhotos(t);
    const keep = scenario === 'shared row' || scenario === 'rotation';
    if (keep) await addWatch(c,{...item,model:'Keep'});
    const extra = keep ? [{...wanted,id:'keep'}] : [];
    c.storage.setItem(WISH,JSON.stringify([wanted,...extra]));
    const collection = c.storage.getItem(COLLECTION), wish = c.storage.getItem(WISH);
    await vault.enableEncryption(PASS);
    c.storage.m.set(COLLECTION,collection);
    c.storage.m.set(WISH,wish);
    await c.db.remove(c.id,c.db.load().revision);
    const replacement = await addWatch(c,{...item,model:'Replacement'});
    const next = [...extra,{...wanted,id:'replacement'}];
    c.storage.setItem(WISH,JSON.stringify(next));
    await vault.flush();
    await vault.lock();
    const crypto = await load('app/crypto.mjs');
    if (scenario === 'older envelope') {
      // Main stored only entries and revision, with no deletion history.
      const box = await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS);
      const {entries,revision} = JSON.parse(box.text);
      c.storage.m.set(vault.SEALED_KEY,await crypto.sealAtRest(box.key,box.salt,JSON.stringify({entries,revision}),box.iterations));
    }
    let pass = PASS;
    for (let n=0; n<3; n++) {
      if (n === 2) reopen();
      await vault.unlock(pass);
      const ids = c.db.load().watches.map(row => row.id);
      assert.ok(ids.includes(replacement.id) && !ids.includes(c.id));
      assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),next);
      assert.equal(c.storage.m.get(COLLECTION),collection);
      assert.equal(c.storage.m.get(WISH),wish);
      if (scenario === 'rotation' && n === 0) {
        pass += ' new';
        await vault.changePassphrase(PASS,pass);
        const payload = JSON.parse((await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),pass)).text);
        const entries = new Map(payload.entries);
        assert.ok(!JSON.parse(entries.get(COLLECTION)).watches.some(row=>row.id===c.id));
        assert.ok(!JSON.parse(entries.get(WISH)).some(row=>row.id===wanted.id));
        assert.ok(payload.observations.some(entry=>entry.store===COLLECTION && entry.before===collection));
        assert.ok(payload.observations.some(entry=>entry.store===WISH && entry.before===wish));
      }
      await vault.lock();
    }
  });
}

for (const key of [WISH,COLLECTION]) round8('R10-2 remembers the oldest of nine copies: ' + key, async t => {
  const {c,vault,reopen} = await setupPhotos(t);
  const base = {...wanted,id:'original'};
  c.storage.setItem(WISH,JSON.stringify([base]));
  const template = JSON.parse(c.storage.getItem(COLLECTION));
  await vault.enableEncryption(PASS);
  let oldest;
  for (let n=0; n<9; n++) {
    const id = 'late'+n;
    const text = JSON.stringify(key === WISH ? [{...wanted,id}] : {...template,watches:[{...c.watch,id}]});
    oldest ??= text;
    await vault.lock();
    c.storage.m.set(key,text);
    await vault.unlock(PASS);
    const rows = key === WISH ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches;
    assert.ok(rows.some(row => row.id === id));
  }
  if (key === WISH) c.storage.setItem(key,JSON.stringify([base]));
  else await c.db.restore(template,'replace',c.db.load().revision);
  await vault.flush();
  await vault.lock();
  reopen();
  c.storage.m.set(key,oldest);
  await vault.unlock(PASS);
  const rows = key === WISH ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches;
  assert.deepEqual(rows.map(row => row.id),[key === WISH ? base.id : c.id]);
  const crypto = await load('app/crypto.mjs');
  const payload = JSON.parse((await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS)).text);
  const history = payload.observations.filter(entry=>entry.store===key && entry.kind==='observe');
  assert.equal(new Set(history.map(entry=>entry.before)).size,9);
  assert.ok(history.some(entry=>entry.before===oldest));
});

for (const variant of ['first','second','addition']) round8('R10-3 same date service edits: ' + variant, async t => {
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  const service = (description,cost) => ({date:'2025-01-01',description,cost,nextDate:''});
  const before = [service('Inspection',100),service('Repair',200)];
  if (variant === 'addition') before.pop();
  const written = before.map(row => ({...row,cost:row.cost+800}));
  const index = variant === 'second' ? 1 : 0;
  const renamed = rows => rows.map((row,i) => i === index ? {...row,description:'Renamed'} : row);
  const extra = variant === 'addition' ? [service('Polish',400)] : [];
  await other.update(c.shared.vaultEdit({services:before},c.watch),other.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    const state = other.load();
    if (state.watches[0].vault.services[0].cost !== 900) return;
    c.onRead = null;
    await other.update(c.shared.vaultEdit({services:[...renamed(written),...extra]},state.watches[0]),state.revision);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',kept);
  const rows = other.load().watches[0].vault.services;
  assert.deepEqual(rows,[...renamed(before),...extra]);
  assert.equal(rows.reduce((sum,row) => sum+row.cost,0),extra.length ? 500 : 300);
  assert.equal(c.backup.importJournalState(),'none');
});

round8('R10-4 unreadable original allows photo recovery after a transient rollback failure', async t => {
  const c = await fixture(t);
  mockPhotos(t);
  const source = (await c.backup.buildBundle(c)).collection;
  const saved = JSON.stringify({binders:[binder],assign:{[c.id]:binder.id}});
  c.storage.setItem(bindersKey,saved);
  c.photos[c.id] = originalPhoto;
  const journal = await c.backup.captureVaultSnapshot(c.latestPhotos);
  journal.keys[COLLECTION] = 'broken';
  (await load('app/recovery-journal.mjs')).appendEntry(journal.entries,journal.operation,'import',COLLECTION,journal.keys[COLLECTION],c.storage.getItem(COLLECTION));
  journal.photos = {...c.photos};
  c.photos[c.id] = incomingPhoto;
  (await load('app/recovery-journal.mjs')).appendEntry(journal.entries,journal.operation,'photo',c.id,originalPhoto,incomingPhoto);
  c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY,JSON.stringify(journal));
  c.storage.failOn = key => key === COLLECTION;
  await assert.rejects(c.backup.recoverInterruptedImport(c.latestPhotos));
  c.storage.failOn = null;
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.equal(c.storage.getItem(COLLECTION),'broken');
  assert.equal(c.storage.getItem(bindersKey),saved);
  assert.equal(c.photos[c.id],originalPhoto);
  assert.equal(c.backup.importJournalState(),'none');
  await importRecords(c,source,'replace',/imported|recovered/i);
  assert.deepEqual(c.db.load().watches,[c.watch]);
});

for (const saved of ['{bad','null','{}','{"binders":[]}','{"binders":[],"assign":null}']) {
  round8('R10-4 optional pruning skips unreadable binders: ' + saved, async t => {
    const c = await fixture(t);
    c.storage.setItem(bindersKey,saved);
    const journal = await c.backup.captureVaultSnapshot(c.latestPhotos);
    await addWatch(c,{...item,model:'Imported'});
    (await load('app/recovery-journal.mjs')).appendEntry(journal.entries,journal.operation,'import',COLLECTION,journal.keys[COLLECTION],c.storage.getItem(COLLECTION));
    c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY,JSON.stringify(journal));
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.storage.getItem(bindersKey),saved);
    assert.deepEqual(c.db.load().watches,[c.watch]);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const blocked of [false,true]) round8('R10-5 identical save after failed undo, startup blocked=' + blocked, async t => {
  const c = await fixture(t);
  const other = c.shared.openCollection(c.storage);
  const reminder = Object.assign(document.createElement('p'),{id:'backup-reminder',hidden:true});
  const mark = c.db.markBackedUp;
  const waiting = Promise.withResolvers();
  c.db.markBackedUp = revision => {
    const result = mark(revision);
    waiting.resolve();
    return result;
  };
  c.onRead = async () => {
    if (!other.load().backed_up_on) return;
    c.onRead = null;
    c.storage.failOn = key => key === COLLECTION;
  };
  let task;
  await navigator.locks.request(COLLECTION, async () => {
    task = c.run('bundle');
    await waiting.promise;
    setArchive(c,{[c.id]:sold});
  });
  assert.equal(await task,changed);
  const state = other.load();
  assert.ok(state.backed_up_on && c.storage.getItem(pendingKey));
  c.storage.failOn = null;
  await other.update(state.watches[0],state.revision);
  if (blocked) {
    c.storage.failOn = key => key === COLLECTION;
    await c.backup.cleanupOrphanPhotoCopies();
    assert.ok(c.storage.getItem(pendingKey));
    assert.match(c.get('bundle-backup-status').textContent,/could not be confirmed/);
    c.storage.failOn = null;
  }
  await c.backup.cleanupOrphanPhotoCopies();
  assert.equal(other.load().backed_up_on,'');
  assert.ok(c.shared.needsBackup(other.load()));
  assert.equal(reminder.hidden,false);
  assert.equal(c.storage.getItem(pendingKey),null);
  c.db.markBackedUp = mark;
  const verified = new Set();
  for (const sequence of [1,2]) {
    assert.match(await c.run('bundle'),/^Backup generated/);
    verified.add(c.db.load().revision);
    assert.equal(verified.size,sequence);
    assert.equal(c.db.load().backed_up_on,c.shared.today());
    assert.equal(c.backup.importJournalState(),'none');
  }
});

round8('R10-5 an older closed token follows a carried date but respects a legacy side receipt', async t => {
  const c = await fixture(t);
  const state = await c.db.markBackedUp(c.db.load().revision);
  const token = JSON.parse(state.revision).revision;
  const marker = JSON.stringify({id:'old',token,closedToken:token,sequence:1,date:state.backed_up_on,previous:''});
  c.storage.setItem(pendingKey,marker);
  await c.db.update(c.watch,state.revision);
  await c.backup.cleanupOrphanPhotoCopies();
  assert.equal(c.db.load().backed_up_on,'');
  assert.equal(c.storage.getItem(pendingKey),null);
  c.storage.setItem(pendingKey,marker);
  c.storage.removeItem(COLLECTION);
  const legacy = c.db.load();
  assert.ok(legacy.revision.startsWith('legacy:'));
  await c.shared.openCollection(c.storage).markBackedUp(legacy.revision);
  await c.backup.cleanupOrphanPhotoCopies();
  assert.equal(c.storage.getItem(COLLECTION),null);
  assert.equal(c.storage.getItem(COLLECTION+':legacy-backup'),state.backed_up_on);
  assert.equal(c.storage.getItem(pendingKey),null);
});

round8('R10-5 an ambiguous same-day revision stays unconfirmed until a verified export', async t => {
  const c = await fixture(t);
  const mark = c.db.markBackedUp;
  const other = c.shared.openCollection(c.storage);
  c.db.markBackedUp = async revision => {
    const saved = await mark(revision);
    setArchive(c,{[c.id]:sold});
    await other.markBackedUp(other.load().revision);
    return saved;
  };
  assert.equal(await c.run('bundle'),changed);
  const later = other.load();
  await c.backup.cleanupOrphanPhotoCopies();
  assert.equal(other.load().revision,later.revision);
  assert.ok(c.storage.getItem(pendingKey));
  assert.match(c.get('bundle-backup-status').textContent,/could not be confirmed/);
  c.db.markBackedUp = mark;
  assert.match(await c.run('bundle'),/^Backup generated/);
  const verified = c.db.load();
  assert.notEqual(verified.revision,later.revision);
  assert.deepEqual(verified.watches,later.watches);
  assert.equal(verified.backed_up_on,c.shared.today());
  assert.equal(c.shared.needsBackup(verified),false);
  assert.doesNotMatch(c.get('bundle-backup-status').textContent,/could not be confirmed/);
  assert.equal(c.storage.getItem(pendingKey),null);
});

// Round 11 uses the native Web Locks wrapper and shared photo store above.
for (const scenario of ['unlocked','locked','late write','deleted','mixed','retry','old envelope','other key','invalid']) {
  round8('R11-1 disable reconciles retained plaintext: ' + scenario, async t => {
    const {c,vault,idb,reopen} = await setupPhotos(t);
    c.storage.setItem(WISH,JSON.stringify([wanted]));
    if (scenario === 'other key') c.storage.setItem(historyKey,'[]');
    const original = JSON.parse(c.storage.getItem(COLLECTION));
    await vault.enableEncryption(PASS);
    await c.db.update({...c.watch,model:'Edited'},c.db.load().revision);
    const late = {...c.watch,id:'late-watch',model:'Late'};
    const wish = {...wanted,id:'late-wish'};
    const deleted = ['deleted','mixed','old envelope'].includes(scenario);
    const wishes = [wanted];
    if (deleted) {
      const removed = await addWatch(c,{...item,model:'Deleted'});
      original.watches.push(removed);
      wishes.push({...wanted,id:'deleted-wish'});
      c.storage.setItem(WISH,JSON.stringify(wishes));
      await vault.flush();
      await c.db.remove(removed.id,c.db.load().revision);
      c.storage.setItem(WISH,JSON.stringify([wanted]));
    }
    if (scenario !== 'deleted') {
      original.watches.push(late);
      wishes.push(wish);
    }
    await vault.flush();
    const plain = scenario === 'invalid' ? '{invalid' : JSON.stringify(original);
    const write = () => {
      c.storage.m.set(COLLECTION,plain);
      c.storage.m.set(WISH,JSON.stringify(wishes));
      if (scenario === 'other key') c.storage.m.set(historyKey,'[{"count":1}]');
    };
    if (scenario === 'late write') write();
    else {
      await vault.lock();
      if (scenario === 'old envelope') {
        const crypto = await load('app/crypto.mjs');
        const box = await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS);
        const {revision,entries} = JSON.parse(box.text);
        c.storage.m.set(vault.SEALED_KEY,await crypto.sealAtRest(box.key,box.salt,JSON.stringify({revision,entries}),box.iterations));
      }
      write();
      reopen();
      if (scenario !== 'locked') await vault.unlock(PASS);
    }
    if (['old envelope','other key','invalid'].includes(scenario)) {
      const snapshot = new Map(c.storage.m);
      await assert.rejects(vault.disableEncryption(PASS),/recovery|unprotected/i);
      assert.deepEqual(c.storage.m,snapshot);
      assert.equal(vault.status().mode,'unlocked');
      assert.deepEqual(c.db.load().watches.map(row => row.model),['Edited']);
      return;
    }
    if (scenario === 'retry') {
      idb.state.failWrites = 1;
      await assert.rejects(vault.disableEncryption(PASS));
      assert.ok(JSON.parse(c.storage.m.get(recoveryKey30)).some(entry=>entry.kind==='disable' && entry.store===COLLECTION));
    }
    await vault.disableEncryption(PASS);
    assert.equal(vault.status().mode,'plain');
    assert.ok(!c.storage.m.has(vault.SEALED_KEY));
    const state = c.db.load();
    assert.ok(!state.error);
    assert.deepEqual(state.watches.map(row => row.model),scenario === 'deleted' ? ['Edited'] : ['Edited','Late']);
    assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),scenario === 'deleted' ? [wanted] : [wanted,wish]);
    await vault.enableEncryption(PASS);
    assert.ok(!c.storage.m.has(COLLECTION) && !c.storage.m.has(WISH));
  });
}

const sameDayService = (description,cost) => ({date:'2025-01-01',description,cost,nextDate:''});
for (const [finding,scenario] of [['2','removed'],['2','unchanged'],['3','addition'],['4','first'],['4','second'],['4','descriptions']]) {
  for (const interrupt of [false,true]) round8('R11-' + finding + ' Replace service ' + scenario + ', restart=' + interrupt, async t => {
    const c = await fixture(t);
    const other = c.shared.openCollection(c.storage);
    const inspection = sameDayService('Inspection',100), polish = sameDayService('Polish',200);
    const before = [inspection];
    let written = [polish], live = [], expected = [inspection];
    if (scenario === 'unchanged') live = written;
    if (scenario === 'addition') {
      written = [sameDayService('Repair',900)];
      live = [...written,sameDayService('Polish',900)];
      expected.push(live[1]);
    }
    if (finding === '4') {
      before.push(polish);
      written = [sameDayService('Inspection',200),sameDayService('Polish',100)];
      if (scenario === 'descriptions') {
        written.reverse();
        live = [{...written[0],cost:300},written[1]];
        expected = [{...inspection,cost:300},polish];
      } else {
        const rename = rows => rows.map((row,i) => i === Number(scenario === 'second') ? {...row,description:'Checked'} : row);
        live = rename(written);
        expected = rename(before);
      }
    }
    await checkServiceRecovery(t,c,other,before,written,live,expected,interrupt,scenario !== 'unchanged');
  });
}

async function checkServiceRecovery(t,c,other,before,written,live,expected,interrupt,edit=true) {
  await other.update(c.shared.vaultEdit({services:before},c.watch),other.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  let interruptions = interrupt ? 2 : 0;
  const remove = c.storage.removeItem.bind(c.storage);
  t.mock.method(c.storage,'removeItem',key => {
    if (interruptions && key === c.backup.IMPORT_JOURNAL_KEY && c.storage.getItem(key)) {
      interruptions--;
      throw Error('Interrupted journal removal');
    }
    remove(key);
  });
  c.onRead = async () => {
    const state = other.load();
    if (!require('node:util').isDeepStrictEqual(state.watches[0].vault.services,written)) return;
    c.onRead = null;
    if (edit) await other.update(c.shared.vaultEdit({services:live},state.watches[0]),state.revision);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',interrupt ? /recovery copy/i : /restored|kept|put back/i);
  assert.equal(c.onRead,null);
  const check = () => assert.deepEqual(other.load().watches[0].vault.services,expected);
  check();
  if (interrupt) {
    assert.equal(c.backup.importJournalState(),'active');
    await assert.rejects(c.backup.recoverInterruptedImport(c.latestPhotos),/Interrupted journal removal/);
    check();
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    check();
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    check();
  }
  assert.equal(c.backup.importJournalState(),'none');
}

for (const scenario of ['keys and values','values only','both identical','differing','retry']) {
  round8('R11-5 quota during unlock: ' + scenario, async t => {
    const c = await fixture(t);
    const vault = await load('app/collection-store.js');
    const crypto = await load('app/crypto.mjs');
    c.storage.m = new Map(JSON.parse(read('_tools/tests/vault-disable-f54f7bec9.json')));
    const box = await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS);
    const payload = JSON.parse(box.text);
    const wish = JSON.stringify([wanted]);
    payload.entries.push([WISH,wish]);
    const envelope = await crypto.sealAtRest(box.key,box.salt,JSON.stringify(payload),box.iterations);
    c.storage.m.set(vault.SEALED_KEY,envelope);
    const plain = c.storage.m.get(COLLECTION);
    if (scenario === 'both identical') c.storage.m.set(COLLECTION,new Map(payload.entries).get(COLLECTION));
    const differing = scenario === 'differing';
    const rawWish = differing ? JSON.stringify([{...wanted,model:'Other'}]) : wish;
    c.storage.m.set(WISH,rawWish);
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+v.length+(scenario === 'values only' ? 0 : k.length),0);
    const limit = usage() + (differing ? 0 : 120);
    let attempts = 0;
    c.storage.failOn = (key,text) => {
      if (key !== vault.SEALED_KEY) return false;
      attempts++;
      return (scenario === 'retry' && attempts === 1) || usage()-c.storage.m.get(key).length+text.length > limit;
    };
    vault.install(c.storage);
    t.after(() => vault._debug.reset(c.storage));
    if (differing) {
      await vault.unlock(PASS); // R12-5 defers bookkeeping when the retry also exceeds quota.
      assert.equal(vault.status().mode,'unlocked');
      assert.equal(c.storage.m.get(WISH),rawWish);
      assert.equal(c.storage.m.get(COLLECTION),plain);
      assert.equal(c.storage.m.get(vault.SEALED_KEY),envelope);
      assert.equal(attempts,2);
      return;
    }
    for (let n=0; n<2; n++) {
      await vault.unlock(PASS);
      assert.equal(c.db.load().watches[0].model,'Sealed edit');
      assert.equal(c.storage.m.has(WISH),false);
      if (scenario === 'both identical') {
        assert.ok(!c.storage.m.has(COLLECTION));
        assert.equal(c.storage.m.get(vault.SEALED_KEY),envelope);
      } else assert.equal(c.storage.m.get(COLLECTION),plain);
      if (!n) await vault.lock();
    }
    c.storage.failOn = null;
    c.storage.setItem(WISH,'[]');
    await vault.flush();
    await vault.lock();
    vault._debug.reset(c.storage);
    vault.install(c.storage);
    await vault.unlock(PASS);
    assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[]);
  });
}

// Round 12. Reuse the interrupted rollback checks for earlier service shapes.
const inspect12 = sameDayService('Inspection',100);
const polish12 = sameDayService('Polish',200);
const repair12 = sameDayService('Repair',4500);
const imported12 = sameDayService('Imported',300);
const later12 = {...polish12,date:'2026-02-02'};
const changed12 = {...inspect12,cost:900};
const checked12 = {...changed12,description:'Checked'};
const extra12 = {...changed12,description:'Polish'};
const restored12 = {...checked12,cost:100};
const repairLater12 = {...repair12,date:'2025-02-01'};
const serviceCases12 = [
  ['R12-3 collision',[inspect12],[changed12,{...polish12,cost:100}],[extra12,{...polish12,cost:100}],[{...polish12,cost:100}]],
  ['R12-3 remove addition',[inspect12],[inspect12,polish12],[inspect12,polish12],[inspect12]],
  ['R12-4 tie',[inspect12],[changed12],[checked12,extra12],[restored12,extra12]],
  ['R12-4 reverse',[inspect12],[changed12],[extra12,checked12],[restored12,extra12]],
  ['R12-4 three',[inspect12],[changed12],[checked12,extra12,sameDayService('Strap',900)],[restored12,extra12,sameDayService('Strap',900)]],
  ...[[inspect12,repair12],[repair12,inspect12],[inspect12,inspect12],[inspect12,imported12]].map((rows,i) =>
    ['R12-3 R8 order '+i,rows,[imported12],[imported12,later12],[...rows,later12]]),
  ['R12-3 R9 inspection',[inspect12],[repairLater12],[repairLater12,polish12],[inspect12,polish12]],
  ['R12-3 R9 polish',[polish12],[repairLater12],[inspect12,repairLater12],[polish12,inspect12]],
  ['R12-3 R9 cost',[inspect12,repairLater12],[inspect12],[{...inspect12,cost:300},{...polish12,date:repairLater12.date}],
    [{...inspect12,cost:300},repairLater12,{...polish12,date:repairLater12.date}]],
  ['R12-3 R9 duplicate',[inspect12,polish12],[changed12,polish12],[checked12,polish12],[restored12,polish12]]
];
for (const variant of ['first','second','addition']) {
  const rows = variant === 'addition' ? [inspect12] : [inspect12,sameDayService('Repair',200)];
  const written = rows.map(row => ({...row,cost:row.cost+800}));
  const rename = list => list.map((row,i) => i === Number(variant === 'second') ? {...row,description:'Renamed'} : row);
  const extra = variant === 'addition' ? [sameDayService('Polish',400)] : [];
  serviceCases12.push(['R12-3 R10 '+variant,rows,written,[...rename(written),...extra],[...rename(rows),...extra]]);
}
for (const [name,before,written,live,expected] of serviceCases12) {
  for (const restart of [true,false]) {
    if (!restart && / R(8|9|10) /.test(name)) continue;
    round8(name+' restart='+restart,async t => {
      const c = await fixture(t);
      await checkServiceRecovery(t,c,c.shared.openCollection(c.storage),before,written,live,expected,restart);
    });
  }
}

for (const variant of ['edit','direct','delete','wishlist','sealed','conflict']) {
  round8('R12-1 retained copy '+variant,async t => {
    const {c,vault,reopen} = await setupPhotos(t);
    const late = {...c.watch,id:'late-watch',model:'Late'};
    const plain = {...JSON.parse(c.storage.getItem(COLLECTION)),watches:[late]};
    const wish = {...wanted,id:'late-wish'};
    c.storage.setItem(WISH,JSON.stringify([wanted]));
    await vault.enableEncryption(PASS);
    await vault.lock();
    c.storage.m.set(COLLECTION,JSON.stringify(plain));
    if (variant === 'wishlist') c.storage.m.set(WISH,JSON.stringify([wish]));
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().watches.map(row => row.model),['Digital','Late']);
    assert.equal(c.storage.m.get(COLLECTION),JSON.stringify(plain));
    const sealed = ['sealed','conflict'].includes(variant);
    if (sealed) await c.db.update({...late,notes:'Protected'},c.db.load().revision);
    await vault.flush();
    await vault.lock();
    if (variant === 'delete') plain.watches = [];
    else if (variant === 'wishlist') c.storage.m.set(WISH,JSON.stringify([{...wish,model:'Wish edited'}]));
    else if (variant !== 'sealed') late.notes = 'New notes';
    c.storage.m.set(COLLECTION,JSON.stringify(plain));
    reopen();
    if (variant !== 'direct') {
      await vault.unlock(PASS);
      if (variant === 'edit') assert.equal(c.db.load().watches[1].notes,'New notes');
    }
    if (variant === 'conflict') {
      await assert.rejects(vault.disableEncryption(PASS),/recovery/);
      assert.equal(c.db.load().watches[1].notes,'Protected');
      assert.equal(c.storage.m.get(COLLECTION),JSON.stringify(plain));
      return;
    }
    await vault.disableEncryption(PASS);
    assert.equal(vault.status().mode,'plain');
    assert.ok(!c.storage.m.has(vault.SEALED_KEY));
    const rows = c.db.load().watches;
    assert.deepEqual(rows.map(row => row.model),variant === 'delete' ? ['Digital'] : ['Digital','Late']);
    if (variant === 'wishlist') assert.equal(JSON.parse(c.storage.getItem(WISH))[1].model,'Wish edited');
    else if (variant !== 'delete') assert.equal(rows[1].notes,sealed ? 'Protected' : 'New notes');
  });
}

const recoveryKey30 = 'mrtictoctalk:vault-recovery:v1';
function lastEntry30(text) { return JSON.parse(text ?? '[]').at(-1); }

// Keep the exact disk state at the photo abort. Compensation in the
// original process cannot run after a real crash.
async function interruptPhotoPublication(c, vault, idb) {
  let image;
  idb.state.failWrites = 1;
  const set = c.storage.m.set.bind(c.storage.m);
  c.storage.m.set = (name,value)=>{
    if (!image && name===recoveryKey30 && lastEntry30(value).kind==='restore') {
      image = new Map(c.storage.m);
    }
    return set(name,value);
  };
  try { await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/); }
  finally { delete c.storage.m.set; }
  assert.ok(image?.has(vault.SEALED_KEY));
  assert.ok(JSON.parse(image.get(recoveryKey30)).some(entry=>entry.kind==='disable'));
  c.storage.m.clear();
  for (const [name,value] of image) c.storage.m.set(name,value);
}
const restoredCollection = journal => journal?.entries?.findLast(entry => entry.kind==='restore' && entry.store===COLLECTION);
for (const variant of ['edit','delete','mixed','wishlist','untouched','legacy','direct retry']) {
  round8('R12-2 interrupted disable '+variant,async t => {
    const {c,vault,idb,reopen} = await setupPhotos(t);
    c.storage.setItem(WISH,JSON.stringify([wanted]));
    await vault.enableEncryption(PASS);
    let writes = idb.state.writeCount;
    let changed = false;
    if (variant === 'untouched') idb.state.failWrites = 1;
    else Object.defineProperty(idb.state,'writeCount',{get:() => writes,set(value) {
      writes = value;
      if (!changed && c.storage.m.has(recoveryKey30)) {
        changed = true;
        if (variant === 'direct retry') idb.state.failWrites = 1;
        const plain = JSON.parse(c.storage.m.get(COLLECTION));
        if (variant === 'delete') plain.watches = [];
        else if (variant !== 'wishlist') plain.watches[0].notes = 'Older tab edit';
        c.storage.m.set(COLLECTION,JSON.stringify(plain));
        c.storage.m.set(WISH,JSON.stringify(['delete','mixed'].includes(variant) ? [] : [{...wanted,model:'Wish edited'}]));
      }
    }});
    await assert.rejects(vault.disableEncryption(PASS));
    assert.ok(c.storage.m.has(recoveryKey30) && c.storage.m.has(vault.SEALED_KEY));
    if (variant === 'legacy') {
      c.storage.m.delete(recoveryKey30); // Legacy plaintext has no journal.
    }
    if (variant !== 'direct retry') {
      await vault.lock();
      reopen();
      await vault.unlock(PASS);
    }
    if (variant === 'legacy') {
      assert.equal(JSON.parse(c.storage.m.get(WISH))[0].model,'Wish edited');
      assert.equal(JSON.parse(c.storage.m.get(COLLECTION)).watches[0].notes,'Older tab edit');
      assert.equal(c.db.load().watches[0].notes,'');
      return;
    }
    await vault.disableEncryption(PASS);
    assert.equal(vault.status().mode,'plain');
    assert.ok(!c.storage.m.has(vault.SEALED_KEY));
    assert.deepEqual(c.db.load().watches.map(row => row.notes),variant === 'delete' ? [] :
      [['wishlist','untouched'].includes(variant) ? '' : 'Older tab edit']);
    assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),['delete','mixed'].includes(variant) ? [] :
      [variant === 'untouched' ? wanted : {...wanted,model:'Wish edited'}]);
  });
}

for (const variant of ['keys and values','values only','deletion','merged','partial']) {
  round8('R12-5 disable quota '+variant,async t => {
    const {c,vault,reopen} = await setupPhotos(t);
    c.storage.setItem(WISH,JSON.stringify([wanted]));
    await vault.enableEncryption(PASS);
    const late = {...wanted,id:'late-wish'};
    const retained = JSON.stringify(variant === 'merged' ? [late] : [wanted,late]);
    if (variant !== 'partial') c.storage.m.set(WISH,retained);
    const size = (key,value) => value.length+(variant === 'values only' ? 0 : key.length);
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+size(k,v),0);
    const limit = usage()+245;
    c.storage.failOn = (key,value) => usage()-(c.storage.m.has(key) ? size(key,c.storage.m.get(key)) : 0)+size(key,value)>limit;
    if (variant !== 'merged') {
      await assert.rejects(vault.disableEncryption(PASS),/Quota/);
      assert.ok(!c.storage.m.has(recoveryKey30));
      if (variant === 'partial') {
        assert.ok(!c.storage.m.has(WISH) && !c.storage.m.has(COLLECTION));
        return;
      }
    }
    for (let n=0;n<2;n++) {
      await vault.lock();
      reopen();
      if (variant === 'merged') {
        await assert.rejects(vault.unlock(PASS),/Quota/);
        assert.equal(c.storage.m.get(WISH),retained);
        assert.equal(vault.status().mode,'locked');
        c.storage.failOn = null;
        await vault.unlock(PASS);
        assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[wanted,late]);
        return;
      }
      await vault.unlock(PASS);
      assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[wanted]);
      assert.equal(c.storage.m.get(WISH),retained);
    }
    c.storage.failOn = null;
    await vault.lock();
    await vault.unlock(PASS);
    if (variant === 'deletion') {
      c.storage.setItem(WISH,'[]');
      await vault.flush();
      await vault.lock();
      reopen();
      await vault.unlock(PASS);
      assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[]);
    }
    await vault.disableEncryption(PASS);
    assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),variant === 'deletion' ? [late] : [wanted,late]);
  });
}

for (const variant of ['deleted','edited','addition','legacy','fallback','conflict','later edit']) {
  round8('R12-6 held history '+variant,async t => {
    const {c,vault,reopen} = await setupPhotos(t);
    const held = (id,index) => ({key:'old',index,record:{id,model:'Original'}});
    const a = held('held-a',0), b = held('held-b',1);
    if (variant === 'fallback') delete b.record.id;
    const original = JSON.parse(c.storage.getItem(COLLECTION));
    original.held = [a,b];
    if (variant === 'conflict') original.conflicts = [[c.watch,{...c.watch,model:'Other'}]];
    c.storage.setItem(COLLECTION,JSON.stringify(original));
    await vault.enableEncryption(PASS);
    const edited = {...b,record:{...b.record,model:'Protected'}};
    c.storage.setItem(COLLECTION,JSON.stringify({...original,revision:'next',held:[edited],conflicts:[]}));
    await vault.flush();
    await vault.lock();
    if (variant === 'legacy') {
      const crypto = await load('app/crypto.mjs');
      const box = await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS);
      const data = JSON.parse(box.text);
      delete data.observations;
      c.storage.m.set(vault.SEALED_KEY,await crypto.sealAtRest(box.key,box.salt,JSON.stringify(data),box.iterations));
    }
    if (variant === 'addition') original.held.push(held('late',2));
    c.storage.m.set(COLLECTION,JSON.stringify(original));
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().held,[edited]);
    if (variant === 'legacy') {
      await assert.rejects(vault.disableEncryption(PASS),/recovery/);
      assert.equal(c.storage.m.get(COLLECTION),JSON.stringify(original));
      return;
    }
    if (variant === 'later edit') {
      b.record.model = 'Later';
      c.storage.m.set(COLLECTION,JSON.stringify(original));
    }
    await vault.disableEncryption(PASS);
    const state = c.db.load();
    assert.deepEqual(state.conflicts,[]);
    assert.deepEqual(state.held,variant === 'addition' ? [edited,original.held[2]] : [variant === 'later edit' ? b : edited]);
  });
}

round8('R12-2 interrupted merged output retains a subsequent edit',async t => {
  const {c,vault,idb,reopen} = await setupPhotos(t);
  c.storage.setItem(WISH,JSON.stringify([wanted]));
  await vault.enableEncryption(PASS);
  const late = {...wanted,id:'late-wish'};
  c.storage.m.set(WISH,JSON.stringify([late]));
  await interruptPhotoPublication(c,vault,idb);
  assert.deepEqual(JSON.parse(c.storage.m.get(WISH)),[wanted,late]);
  assert.ok(!c.storage.m.get(recoveryKey30).includes('late-wish'));
  late.model = 'Edited after abort';
  c.storage.m.set(WISH,JSON.stringify([late]));
  await vault.lock();
  reopen();
  await vault.unlock(PASS);
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[late]);
  await vault.disableEncryption(PASS);
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[late]);
});

// Round 13. Keep an older writer outside the installed storage wrapper.
async function retained13(t) {
  const ctx = await setupPhotos(t);
  const {c,vault,reopen} = ctx;
  const plain = JSON.parse(c.storage.getItem(COLLECTION));
  const write = (rows=plain, key=COLLECTION) => c.storage.m.set(key,JSON.stringify(rows));
  async function reload() {
    await vault.flush();
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
  }
  return {...ctx,plain,write,reload};
}

for (const variant of ['unlock','direct','addition','conflict','later service','nested','wishlist','held']) {
  round8('R13-1 field merge '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const held = {key:'old',index:1,record:{id:'held',model:'Old',notes:''}};
    if (variant === 'held') {
      plain.held = [held];
      write();
    }
    c.storage.setItem(WISH,JSON.stringify([wanted]));
    await vault.enableEncryption(PASS);
    if (variant === 'wishlist' || variant === 'held') {
      const wish = variant === 'wishlist';
      if (wish) {
        c.storage.setItem(WISH,JSON.stringify([{...wanted,model:'Protected'}]));
        write([wanted],WISH);
      } else {
        c.storage.setItem(COLLECTION,JSON.stringify({...plain,held:[{...held,record:{...held.record,model:'Protected'}}]}));
        write();
      }
      await reload();
      if (wish) write([{...wanted,target:150}],WISH);
      else { held.record.notes = 'New'; write(); }
      await reload();
      await vault.disableEncryption(PASS);
      if (wish) assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[{...wanted,model:'Protected',target:150}]);
      else assert.deepEqual(c.db.load().held,[{...held,record:{...held.record,model:'Protected'}}]);
      return;
    }
    const service = () => c.db.update(c.shared.vaultEdit({services:[inspect12]},c.db.load().watches[0]),c.db.load().revision);
    if (variant !== 'later service') await service();
    else plain.revision = 'older';
    if (variant === 'addition') plain.watches.push({...c.watch,id:'late',model:'Late'});
    write();
    await reload();
    if (variant === 'later service') await service();
    if (variant === 'conflict') await c.db.update({...c.db.load().watches[0],notes:'Protected'},c.db.load().revision);
    if (variant === 'nested') plain.watches[0] = c.shared.vaultEdit({warrantyDate:'2027-01-01'},plain.watches[0]);
    else plain.watches[0].notes = 'New notes';
    write();
    if (variant !== 'direct') await reload();
    if (['conflict','later service'].includes(variant)) {
      await assert.rejects(vault.disableEncryption(PASS),/recovery/);
      assert.equal(c.storage.m.get(COLLECTION),JSON.stringify(plain));
      if (variant === 'conflict') assert.equal(c.db.load().watches[0].notes,'Protected');
    } else {
      await vault.disableEncryption(PASS);
      assert.ok(!c.storage.m.has(vault.SEALED_KEY));
      if (variant === 'nested') assert.equal(c.db.load().watches[0].vault.warrantyDate,'2027-01-01');
      else assert.equal(c.db.load().watches[0].notes,'New notes');
    }
    assert.deepEqual(c.db.load().watches[0].vault.services,[inspect12]);
    if (variant === 'addition') assert.deepEqual(c.db.load().watches.map(row=>row.model),['Digital','Late']);
  });
}

for (const variant of ['delete','whole','direct','wishlist','held','agreed']) {
  round8('R13-2 deletion after conflict '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const wish = variant === 'wishlist', held = variant === 'held';
    const key = wish ? WISH : COLLECTION;
    const late = {...c.watch,id:'late',model:'Late'};
    const row = {key:'old',index:0,record:{id:'held',model:'Held'}};
    if (held) { plain.held = [row]; write(); }
    c.storage.setItem(WISH,JSON.stringify([wanted]));
    await vault.enableEncryption(PASS);
    if (wish) write([{...wanted,id:'late'}],WISH);
    else {
      if (held) plain.revision = 'old';
      else plain.watches = [late];
      write();
    }
    await reload();
    if (variant !== 'agreed') {
      if (wish) {
        c.storage.setItem(WISH,JSON.stringify([wanted,{...wanted,id:'late',model:'Protected'}]));
        write([{...wanted,id:'late',model:'Other'}],WISH);
      } else if (held) {
        c.storage.setItem(COLLECTION,JSON.stringify({...plain,held:[{...row,record:{id:'held',model:'Protected'}}]}));
        row.record.model = 'Other';
        write();
      } else {
        await c.db.update(c.shared.vaultEdit({services:[inspect12]},late),c.db.load().revision);
        late.notes = 'Other';
        write();
      }
      await reload();
      await assert.rejects(vault.disableEncryption(PASS),/recovery/);
    }
    if (variant === 'whole') c.storage.m.delete(key);
    else if (wish) write([],WISH);
    else { plain[held ? 'held' : 'watches'] = []; write(); }
    if (variant !== 'direct') await reload();
    if (['whole','agreed'].includes(variant)) await vault.disableEncryption(PASS);
    else await assert.rejects(vault.disableEncryption(PASS),/recovery/);
    if (wish) assert.equal(JSON.parse(c.storage.getItem(WISH))[1].model,'Protected');
    else if (held) assert.equal(c.db.load().held[0].record.model,'Protected');
    else if (variant === 'agreed') assert.deepEqual(c.db.load().watches.map(row=>row.id),[c.id]);
    else assert.deepEqual(c.db.load().watches[1].vault.services,[inspect12]);
  });
}

for (const variant of ['wishlist','collection','direct','unchanged','alternate']) {
  round8('R13-3 fingerprint replay '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const late = {...wanted,id:'late-wish'};
    c.storage.setItem(WISH,JSON.stringify([wanted]));
    await vault.enableEncryption(PASS);
    const collection = variant === 'collection';
    plain.watches = [{...c.watch,id:'late',model:'Late'}];
    const save = more => collection ? write({...plain,watches:more ? [...plain.watches,{...c.watch,id:'more',model:'More'}] : plain.watches})
      : write(more ? [wanted,late] : [wanted],WISH);
    if (!collection) c.storage.setItem(WISH,JSON.stringify([wanted,late]));
    save(false);
    await reload();
    for (let n=0;n<(variant === 'alternate' ? 2 : 1);n++) {
      save(variant !== 'unchanged');
      await reload();
      save(false);
      if (variant !== 'direct') await reload();
    }
    await vault.disableEncryption(PASS);
    if (collection) assert.deepEqual(c.db.load().watches.map(row=>row.model),['Digital','Late']);
    else assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),variant === 'unchanged' ? [wanted,late] : [wanted]);
  });
}

for (const variant of ['addition','missing tag','unchanged','legacy','wishlist']) {
  round8('R13-4 interrupted output '+variant,async t => {
    const {c,vault,idb,reopen} = await setupPhotos(t);
    await addWatch(c,{...item,model:'Second'});
    c.storage.setItem(WISH,JSON.stringify([wanted]));
    await vault.enableEncryption(PASS);
    await interruptPhotoPublication(c,vault,idb);
    const raw = c.storage.m;
    assert.ok(!raw.get(recoveryKey30).includes('Second'));
    const copy = JSON.parse(raw.get(COLLECTION));
    copy.watches.shift();
    raw.set(COLLECTION,JSON.stringify(copy));
    if (variant === 'wishlist') raw.set(WISH,'[]');
    if (variant === 'legacy') {
      raw.delete(recoveryKey30); // Legacy plaintext has no journal.
    }
    if (!['unchanged','legacy'].includes(variant)) await addWatch(c,{...item,model:'Other'});
    await vault.flush();
    await vault.lock();
    if (variant === 'missing tag') {
      const crypto = await load('app/crypto.mjs');
      const box = await crypto.unlockAtRest(raw.get(vault.SEALED_KEY),PASS);
      const payload = JSON.parse(box.text);
      delete payload.observations;
      raw.set(vault.SEALED_KEY,await crypto.sealAtRest(box.key,box.salt,JSON.stringify(payload),box.iterations));
    }
    reopen();
    await vault.unlock(PASS);
    if (variant === 'legacy') assert.equal(raw.get(COLLECTION),JSON.stringify(copy));
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches.map(row=>row.model),variant === 'legacy' ? ['Digital','Second'] :
      variant === 'unchanged' ? ['Second'] : ['Second','Other']);
    if (variant === 'wishlist') assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[]);
  });
}

for (const variant of ['model','two','notes','unchanged','complete','restart','service']) {
  round8('R13-5 rollback checkpoint '+variant,async t => {
    const c = await fixture(t);
    const other = c.shared.openCollection(c.storage);
    const before = variant === 'two' ? [inspect12] : [];
    const written = [...before,inspect12];
    await other.update(c.shared.vaultEdit({services:before},c.watch),other.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [c.shared.vaultEdit({services:written},c.watch)];
    const remove = c.storage.removeItem.bind(c.storage);
    let interrupted = false;
    t.mock.method(c.storage,'removeItem',key => {
      if (!interrupted && key === c.backup.IMPORT_JOURNAL_KEY && c.storage.getItem(key)) {
        const restore = restoredCollection(JSON.parse(c.storage.getItem(key)));
        assert.equal(restore.after,c.storage.getItem(COLLECTION));
        interrupted = true;
        throw Error(variant==='complete' ? 'Interrupted' : 'QuotaExceededError');
      }
      remove(key);
    });
    c.onRead = async () => {
      const state = other.load();
      if (state.watches[0].vault.services.length !== written.length) return;
      c.onRead = null;
      await other.update(c.shared.vaultEdit({services:[...written,inspect12]},state.watches[0]),state.revision);
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    c.storage.failOn = null;
    assert.ok(interrupted);
    const state = other.load();
    assert.deepEqual(state.watches[0].vault.services,written);
    const services = ['service','complete'].includes(variant) ? [checked12] : written;
    const change = variant === 'notes' ? {notes:'Later'} : variant === 'unchanged' ? {} :
      services !== written ? {services} : {model:'Later'};
    if (variant !== 'unchanged') await other.update(c.shared.vaultEdit(change,state.watches[0]),state.revision);
    const expected = other.load().watches[0];
    if (variant === 'restart') {
      const storage = globalThis.localStorage = new MemoryStorage();
      storage.m = new Map(c.storage.m);
    }
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    const final = c.shared.openCollection(globalThis.localStorage).load().watches[0];
    assert.deepEqual(final.vault.services,services);
    assert.deepEqual(final,expected);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const variant of ['restart','reverse','ordinary','three','addition']) {
  round8('R13-6 multiple renamed services '+variant,async t => {
    const c = await fixture(t);
    const before = [inspect12,sameDayService('Polish',100)];
    const renamed = [checked12,sameDayService('Cleaned',900)];
    if (variant === 'three') {
      before.push(sameDayService('Repair',100));
      renamed.push(sameDayService('Fixed',900));
    }
    const expected = renamed.map(row=>({...row,cost:100}));
    if (variant === 'reverse') { renamed.reverse(); expected.reverse(); }
    if (variant === 'addition') {
      const extra = sameDayService('Strap',900);
      expected.push(extra);
      renamed.unshift(extra);
    }
    await checkServiceRecovery(t,c,c.shared.openCollection(c.storage),before,before.map(row=>({...row,cost:900})),
      renamed,expected,variant !== 'ordinary');
  });
}

for (const variant of ['delete','notes','unchanged']) {
  round8('R13-7 partial overwrite '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    await addWatch(c,{...item,model:'Second'});
    const laterKey = 'mrtictoctalk:vault-extras:v1';
    c.storage.setItem(laterKey,'{}');
    await vault.enableEncryption(PASS);
    plain.watches = [{...c.watch,id:'late',model:'Late'}];
    write();
    await reload();
    const prior = c.storage.m.get(COLLECTION);
    let interrupted;
    c.storage.failOn = key => {
      if (key !== laterKey) return false;
      interrupted = new Map(c.storage.m);
      return true;
    };
    await assert.rejects(vault.disableEncryption(PASS),/Quota/);
    c.storage.failOn = null;
    assert.equal(c.storage.m.get(COLLECTION),prior);
    // Replay a process exit at the failed write, before quota compensation.
    c.storage.m = interrupted;
    const output = JSON.parse(c.storage.m.get(COLLECTION));
    assert.deepEqual(output.watches.map(row=>row.model),['Digital','Second','Late']);
    assert.ok(JSON.parse(c.storage.m.get(recoveryKey30)).some(entry=>entry.store===COLLECTION && entry.kind==='disable'));
    if (variant === 'delete') output.watches.shift();
    if (variant === 'notes') output.watches[0].notes = 'Later';
    write(output);
    await reload();
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches,output.watches);
  });
}

for (const variant of ['before lock','space restored','after reload','unchanged']) {
  round8('R13-8 deferred observation '+variant,async t => {
    const {c,vault,plain,write,reload,reopen} = await retained13(t);
    await vault.enableEncryption(PASS);
    await c.db.update({...c.watch,model:'Sealed edit'},c.db.load().revision);
    await vault.flush();
    await vault.lock();
    write();
    const envelope = c.storage.m.get(vault.SEALED_KEY);
    c.storage.failOn = key => key === vault.SEALED_KEY;
    await vault.unlock(PASS);
    assert.equal(c.storage.m.get(vault.SEALED_KEY),envelope);
    assert.equal(vault.status().mode,'unlocked');
    c.storage.failOn = null;
    if (variant === 'space restored') await reload();
    if (variant === 'after reload') { await vault.lock(); reopen(); await vault.unlock(PASS); }
    if (variant !== 'unchanged') {
      plain.watches[0].notes = 'New notes';
      write();
    }
    if (variant !== 'space restored') await reload();
    await vault.disableEncryption(PASS);
    const row = c.db.load().watches[0];
    assert.equal(row.model,'Sealed edit');
    assert.equal(row.notes,variant === 'unchanged' ? '' : 'New notes');
  });
}

for (const variant of ['duplicate','third','fallback','deleted','legacy']) {
  round8('R13-9 held source slots '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const held = index => ({key:'source',index,record:{id:'dup',model:'Held '+index}});
    plain.held = variant === 'third' ? [held(0),held(1)] : [held(0)];
    if (variant === 'fallback') delete plain.held[0].record.id;
    write();
    await vault.enableEncryption(PASS);
    if (variant === 'deleted') c.storage.setItem(COLLECTION,JSON.stringify({...plain,held:[]}));
    else if (variant === 'fallback') plain.held[0].record.model = 'Stale';
    else plain.held.push(held(plain.held.length));
    if (variant === 'legacy') {
      await vault.lock();
      const crypto = await load('app/crypto.mjs');
      const box = await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS);
      const payload = JSON.parse(box.text);
      delete payload.observations;
      c.storage.m.set(vault.SEALED_KEY,await crypto.sealAtRest(box.key,box.salt,JSON.stringify(payload),box.iterations));
      write();
      await vault.unlock(PASS);
    } else { write(); await reload(); }
    const expected = variant === 'deleted' ? [] : variant === 'fallback' ?
      [{key:'source',index:0,record:{model:'Held 0'}}] : plain.held;
    assert.deepEqual(c.db.load().held,expected);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().held,expected);
  });
}

// Round 14. Exercise interrupted publication on both sides of each durable write.
for (const variant of ['rotate','unchanged','unreadable','legacy','marker quota']) {
  round8('R14-1 interrupted disable '+variant,async t => {
    const {c,vault,idb,reopen} = await setupPhotos(t);
    await vault.enableEncryption(PASS);
    await interruptPhotoPublication(c,vault,idb);
    const raw = c.storage.m;
    const marker = JSON.parse(raw.get(recoveryKey30));
    const output = marker.find(entry=>entry.kind==='disable' && entry.store===COLLECTION);
    const previousEnvelope = raw.get(vault.SEALED_KEY);
    assert.ok(output?.body?.data && previousEnvelope);
    assert.deepEqual(JSON.parse(raw.get(COLLECTION)).watches,[c.watch]);
    const next = PASS+' rotated';
    if (variant === 'rotate') {
      await vault.changePassphrase(PASS,next);
      assert.notEqual(raw.get(vault.SEALED_KEY),previousEnvelope);
      const crypto = await load('app/crypto.mjs');
      const rotated = await crypto.unlockAtRest(raw.get(vault.SEALED_KEY),next);
      const {decodeEntries} = await load('app/recovery-journal.mjs');
      const decoded = await decodeEntries(JSON.parse(rotated.text).inbox.secret,JSON.parse(raw.get(recoveryKey30)));
      assert.equal(decoded[output.sequence-1].after,raw.get(COLLECTION));
    } else if (variant === 'marker quota') {
      c.storage.failOn = key=>key === vault.STAGING_KEY;
      await assert.rejects(vault.changePassphrase(PASS,next),/unchanged/i);
      assert.equal(raw.get(vault.SEALED_KEY),previousEnvelope);
      assert.deepEqual(JSON.parse(raw.get(recoveryKey30)),marker);
      c.storage.failOn = null;
    } else if (variant === 'legacy' || variant === 'unreadable') {
      if (variant === 'legacy') delete output.body;
      else output.body.data = 'invalid';
      raw.set(recoveryKey30,JSON.stringify(marker));
    }
    await vault.lock();
    reopen();
    if (variant === 'rotate') await assert.rejects(vault.unlock(PASS));
    await vault.unlock(variant === 'rotate' ? next : PASS);
    assert.deepEqual(c.db.load().watches,[c.watch]);
    assert.ok(raw.has(vault.SEALED_KEY) && !raw.has(recoveryKey30));
    await vault.verifyPersisted();
  });
}

for (const variant of ['sparse','stored zero','nonzero','explicit zero']) {
  round8('R14-2 legacy expenses '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const expense = (row,amount) => {
      const edited = c.shared.vaultEdit({},row);
      edited.vault.legacyExpenses = amount;
      return edited;
    };
    const deliberate = ['nonzero','explicit zero'].includes(variant);
    if (variant !== 'sparse') plain.watches[0] = expense(c.watch,deliberate ? 4567 : 0);
    plain.revision = 'retained';
    await vault.enableEncryption(PASS);
    await c.db.update(expense(c.watch,4567),c.db.load().revision);
    write();
    await reload();
    const edited = c.shared.vaultEdit({notes:'New notes'},plain.watches[0]);
    if (deliberate) edited.vault.legacyExpenses = variant === 'nonzero' ? 4321 : 0;
    plain.watches[0] = edited;
    write();
    await reload();
    const check = () => {
      const row = c.db.load().watches[0];
      assert.equal(row.notes,'New notes');
      assert.equal(row.vault.legacyExpenses,deliberate ? edited.vault.legacyExpenses : 4567);
    };
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const variant of ['addition','direct','repeated','conflict']) {
  round8('R14-3 service occurrences '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const polish = {...polish12,date:'2025-06-01',cost:50};
    const service = rows => c.shared.vaultEdit({services:rows},c.watch);
    const conflict = variant === 'conflict';
    plain.watches = [service(conflict ? [inspect12] : [])];
    plain.revision = 'retained';
    await vault.enableEncryption(PASS);
    await c.db.update(service([inspect12]),c.db.load().revision);
    write();
    await reload();
    if (conflict) await c.db.update(service([changed12]),c.db.load().revision);
    const additions = variant === 'repeated' ? [polish,polish] : [polish];
    plain.watches = [service(conflict ? [{...inspect12,cost:300}] : additions)];
    write();
    if (variant !== 'direct') await reload();
    if (conflict) {
      await assert.rejects(vault.disableEncryption(PASS),/recovery/);
      assert.equal(c.storage.m.get(COLLECTION),JSON.stringify(plain));
      assert.deepEqual(c.db.load().watches[0].vault.services,[changed12]);
      return;
    }
    if (variant !== 'direct') assert.deepEqual(c.db.load().watches[0].vault.services,[inspect12,...additions]);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches[0].vault.services,[inspect12,...additions]);
  });
}

for (const variant of ['write gap','recorded','legacy']) {
  round8('R14-4 interrupted plaintext '+variant,async t => {
    const {c,vault,idb,reload} = await retained13(t);
    await addWatch(c,{...item,model:'Second'});
    await vault.enableEncryption(PASS);
    const raw = c.storage.m;
    if (variant === 'write gap') {
      let disk;
      const resume = stopPublication(t,c.storage,COLLECTION,'written',()=>{disk = new Map(raw);});
      await assert.rejects(vault.disableEncryption(PASS),/Crash/);
      resume();
      raw.clear();
      for (const [key,value] of disk) raw.set(key,value);
    } else await interruptPhotoPublication(c,vault,idb);
    assert.equal(lastEntry30(raw.get(recoveryKey30)).kind,'disable');
    assert.equal(JSON.parse(raw.get(COLLECTION)).watches.length,2);
    if (variant === 'legacy') raw.delete(recoveryKey30);
    const plain = JSON.parse(raw.get(COLLECTION));
    plain.watches.shift();
    raw.set(COLLECTION,JSON.stringify(plain));
    await reload();
    const expected = variant === 'legacy' ? ['Digital','Second'] : ['Second'];
    assert.deepEqual(c.db.load().watches.map(row=>row.model),expected);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches.map(row=>row.model),expected);
  });
}

for (const [finding,variant] of [[5,'append'],[5,'unchanged'],[6,'edit'],[6,'unchanged']]) {
  round8('R14-'+finding+' rollback publication '+variant,async t => {
    const c = await fixture(t);
    const db = c.shared.openCollection(c.storage);
    const original = c.shared.vaultEdit({services:[inspect12],notes:'Original'},c.watch);
    await db.update(original,db.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [c.shared.vaultEdit({services:[changed12],notes:'Imported'},original)];
    const key = c.backup.IMPORT_JOURNAL_KEY;
    let failed = false;
    c.onRead = async () => {
      const state = db.load();
      if (state.watches[0].notes !== 'Imported') return;
      c.onRead = null;
      await db.update({...state.watches[0],model:'Concurrent'},state.revision);
      if (finding===5) c.storage.failOn = name=>{
        if (name===COLLECTION && restoredCollection(JSON.parse(c.storage.getItem(key)))) return failed = true;
        return false;
      };
      else {
        const remove = c.storage.removeItem.bind(c.storage);
        t.mock.method(c.storage,'removeItem',name=>{
          if (!failed && name===key) {
            failed = true;
            throw Error('Interrupted cleanup');
          }
          remove(name);
        });
      }
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    assert.ok(failed);
    c.storage.failOn = null;
    const journal = JSON.parse(c.storage.getItem(key));
    assert.ok(restoredCollection(journal));
    assert.equal(c.backup.importJournalState(),'active');
    const state = db.load(), row = state.watches[0];
    assert.equal(row.notes,finding === 5 ? 'Imported' : 'Original');
    const services = variant === 'append' ? [changed12,later12] : [changed12];
    if (variant !== 'unchanged') await db.update(c.shared.vaultEdit({services},row),state.revision);
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    const final = db.load().watches[0];
    assert.equal(final.notes,'Original');
    assert.equal(final.model,'Concurrent');
    assert.deepEqual(final.vault.services,variant === 'append' ? [inspect12,later12] : [variant === 'edit' ? changed12 : inspect12]);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const variant of ['renamed','reverse','addition']) {
  round8('R14-7 identical service occurrences '+variant,async t => {
    const c = await fixture(t);
    const before = [inspect12,inspect12], written = [changed12,changed12];
    const live = [checked12,sameDayService('Cleaned',900)];
    const expected = [...before];
    if (variant === 'reverse') live.reverse();
    if (variant === 'addition') {
      const extra = sameDayService('Strap',900);
      live.unshift(extra);
      expected.push(extra);
    }
    await checkServiceRecovery(t,c,c.shared.openCollection(c.storage),before,written,live,expected,true);
  });
}

const deferred14 = recoveryKey30;
function checkpoint14(location) {
  const bytes = location.get(deferred14);
  if (bytes) return JSON.parse(bytes).find(row => row.kind === 'observe' && row.store === deferred14);
  return [...location.values()].find(row => row.kind === 'observe' && row.id?.[0] === deferred14);
}
async function deferredCopy14(t,store) {
  const ctx = await retained13(t);
  const {c,vault,idb,plain,write} = ctx;
  const previous = globalThis.sessionStorage;
  const session = globalThis.sessionStorage = new MemoryStorage();
  t.after(()=>{ if (previous) globalThis.sessionStorage = previous; else delete globalThis.sessionStorage; });
  await vault.enableEncryption(PASS);
  await c.db.update({...c.watch,model:'Sealed edit'},c.db.load().revision);
  await vault.flush();
  await vault.lock();
  write();
  const original = c.storage.m.get(vault.SEALED_KEY);
  if (store !== 'indexeddb') idb.state.failWrites = 10;
  c.storage.failOn = key => key === vault.SEALED_KEY || (store === 'session' && key === deferred14);
  await vault.unlock(PASS);
  assert.equal(c.storage.m.get(vault.SEALED_KEY),original);
  const location = store === 'session' ? session.m : store === 'local' ? c.storage.m : idb.records;
  assert.ok(checkpoint14(location));
  assert.ok(!JSON.stringify(checkpoint14(location)).includes('Sealed edit'));
  const restoreSpace = () => { idb.state.failWrites = 0; c.storage.failOn = null; };
  const edit = () => { plain.watches[0].notes = 'New notes'; write(); };
  const check = () => {
    const row = c.db.load().watches[0];
    assert.equal(row.model,'Sealed edit');
    assert.equal(row.notes,'New notes');
  };
  return {...ctx,session,restoreSpace,edit,check};
}

for (const crash of [false,true]) round8('Deferred checkpoint survives passphrase rotation crash='+crash, async t => {
  const {c,vault,idb,reopen,restoreSpace,edit,check} = await deferredCopy14(t,'indexeddb');
  restoreSpace();
  const next = PASS+' next';
  if (crash) {
    vault._debug.simulateCrash = 'phase2';
    await assert.rejects(vault.changePassphrase(PASS,next),/Simulated crash/);
  } else {
    await vault.changePassphrase(PASS,next);
    await vault.lock();
  }
  edit();
  reopen();
  await vault.unlock(next);
  check();
  assert.ok(!checkpoint14(idb.records));
  await vault.disableEncryption(next);
  check();
});

round8('R14-8 deferred copy survives an unrelated encrypted commit by another tab',async t => {
  const {c,vault,reopen,restoreSpace,edit,check} = await deferredCopy14(t,'indexeddb');
  restoreSpace();
  edit();
  await vault.lock();
  // The sibling opened the previous envelope without the deferred snapshot.
  const crypto = await load('app/crypto.mjs');
  const box = await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS);
  const payload = JSON.parse(box.text);
  payload.revision++;
  payload.entries.push([WISH,JSON.stringify([wanted])]);
  c.storage.m.set(vault.SEALED_KEY,await crypto.sealAtRest(box.key,box.salt,JSON.stringify(payload),box.iterations));
  reopen();
  await vault.unlock(PASS);
  check();
  await vault.disableEncryption(PASS);
  check();
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),[wanted]);
});

for (const variant of ['close','stay','no durable copy']) {
  round8('R14-9 session fallback '+variant,async t => {
    const {c,vault,reopen,session,restoreSpace,edit,check} = await deferredCopy14(t,'session');
    edit();
    if (variant !== 'no durable copy') restoreSpace();
    await vault.lock();
    if (variant !== 'stay') session.clear();
    restoreSpace();
    reopen();
    await vault.unlock(PASS);
    if (variant === 'no durable copy') {
      await assert.rejects(vault.disableEncryption(PASS),/recovery/);
      assert.equal(c.db.load().watches[0].model,'Sealed edit');
      assert.equal(JSON.parse(c.storage.m.get(COLLECTION)).watches[0].notes,'New notes');
      return;
    }
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const variant of ['current','bare token']) {
  round8('R14-10 held conflict survives a new duplicate slot '+variant,async t => {
    const {c,vault,plain,write,reload,reopen} = await retained13(t);
    const held = (index,model) => ({key:'source',index,record:{id:'dup',model}});
    plain.held = [held(0,'Original')];
    write();
    await vault.enableEncryption(PASS);
    plain.revision = 'older';
    write();
    await reload();
    c.storage.setItem(COLLECTION,JSON.stringify({...plain,revision:'protected',held:[held(0,'Protected')]}));
    plain.held[0].record.model = 'Other';
    write();
    await reload();
    await assert.rejects(vault.disableEncryption(PASS),/recovery/);
    await vault.lock();
    if (variant === 'bare token') {
      const crypto = await load('app/crypto.mjs');
      const box = await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS);
      const payload = JSON.parse(box.text);
      // Earlier observations identified the conflicting record by ID
      // alone. Remove slot identity from both sides of its baseline.
      const observation = payload.observations.findLast(row=>row.store===COLLECTION);
      for (const field of ['before','after']) {
        const copy = JSON.parse(observation[field]);
        assert.equal(copy.held[0].record.id,'dup');
        delete copy.held[0].index;
        observation[field] = JSON.stringify(copy);
      }
      c.storage.m.set(vault.SEALED_KEY,await crypto.sealAtRest(box.key,box.salt,JSON.stringify(payload),box.iterations));
    }
    plain.held[0].record.model = 'Other again';
    plain.held.push(held(1,'Added'));
    write();
    reopen();
    await vault.unlock(PASS);
    const expected = [held(0,'Protected'),held(1,'Added')];
    assert.deepEqual(c.db.load().held,expected);
    await assert.rejects(vault.disableEncryption(PASS),/recovery/);
    assert.deepEqual(c.db.load().held,expected);
    assert.equal(c.storage.m.get(COLLECTION),JSON.stringify(plain));
  });
}

for (const store of ['indexeddb','local','session']) {
  for (const failed of [false,true]) round8('R14-11 deferred cleanup '+store+' failure='+failed,async t => {
    const {c,vault,idb,session,restoreSpace} = await deferredCopy14(t,store);
    restoreSpace();
    if (failed) {
      idb.state.failWrites = 1;
      await assert.rejects(vault.disableEncryption(PASS));
      assert.ok(c.storage.m.has(vault.SEALED_KEY));
      const location = store === 'session' ? session.m : store === 'local' ? c.storage.m : idb.records;
      assert.ok(checkpoint14(location));
      return;
    }
    await vault.disableEncryption(PASS);
    assert.equal(vault.status().mode,'plain');
    assert.equal(c.db.load().watches[0].model,'Sealed edit');
    for (const data of [idb.records,c.storage.m,session.m]) assert.ok(!checkpoint14(data));
  });
}

round8('R14-11 plain startup cleans stale observations without touching collection',async t => {
  const {c,idb,reopen} = await setupPhotos(t);
  const previous = globalThis.sessionStorage;
  const session = globalThis.sessionStorage = new MemoryStorage();
  t.after(()=>{ if (previous) globalThis.sessionStorage = previous; else delete globalThis.sessionStorage; });
  const original = c.storage.m.get(COLLECTION);
  const {createInbox,encodeEntry} = await load('app/recovery-journal.mjs');
  const {recipient} = await createInbox();
  const operation = crypto.randomUUID();
  const entry = await encodeEntry(recipient,{operation,sequence:1,kind:'observe',store:deferred14,before:null,after:'{}'});
  const id = [deferred14,operation];
  c.storage.m.set(deferred14,JSON.stringify([entry]));
  session.setItem(deferred14,JSON.stringify([entry]));
  idb.records.set(id,{id,kind:'observe',operation,entry});
  reopen();
  await navigator.locks.request('mrtictoctalk:vault-sealed:v1',async ()=>{});
  assert.equal(c.storage.m.get(COLLECTION),original);
  for (const data of [idb.records,c.storage.m,session.m]) assert.ok(!checkpoint14(data));
});

// Freeze the durable image before compensation runs. A publication has
// three observable boundaries: intent, data, and data readback.
function stopPublication(t, storage, key, boundary, snapshot) {
  const disk = storage.m;
  const set = disk.set.bind(disk), get = disk.get.bind(disk);
  let landed = false, stopped = false;
  function stop() {
    stopped = true;
    snapshot();
    throw Error('Crash during disable');
  }
  const write = t.mock.method(disk,'set',(name,value)=>{
    const entry = name===recoveryKey30 && lastEntry30(value);
    if (!stopped && entry?.store===key && entry.kind==='disable') {
      if (boundary==='removed') stop();
      set(name,value);
      if (boundary==='vacant') stop();
      return disk;
    }
    set(name,value);
    if (!stopped && name===key && lastEntry30(get(recoveryKey30))?.kind==='disable') {
      landed = true;
      if (['destination','written'].includes(boundary)) stop();
    }
    return disk;
  });
  const read = t.mock.method(disk,'get',name=>{
    const value = get(name);
    if (!stopped && landed && name===key) stop();
    return value;
  });
  return () => { read.mock.restore(); write.mock.restore(); };
}

async function stopCleanup(t, c, vault, key, before, snapshot) {
  const disk = c.storage.m, remove = disk.delete.bind(disk);
  const hook = t.mock.method(disk,'delete',name=>{
    if (name!==key || lastEntry30(disk.get(recoveryKey30))?.kind!=='cleanup') return remove(name);
    if (!before) assert.ok(remove(name));
    snapshot();
    throw Error('Crash during cleanup');
  });
  try { await assert.rejects(vault.unlock(PASS),/Crash during cleanup/); }
  finally { hook.mock.restore(); }
}

async function clearShared(storage,key) {
  const journal = await load('app/recovery-journal.mjs');
  await journal.independentWrite(storage,key,storage.getItem(key),null);
}

function interruptRetirement(t,storage,key) {
  const remove = storage.removeItem.bind(storage);
  const hook = t.mock.method(storage,'removeItem',name=>{
    if (name===key) {
      hook.mock.restore();
      throw Error('Interrupted cleanup');
    }
    return remove(name);
  });
}

function crashWrite15(t,storage,stop) {
  const set = storage.m.set.bind(storage.m);
  return t.mock.method(storage.m,'set',(key,value) => {
    const result = set(key,value);
    if (stop(key,value)) throw Error('Crash during disable');
    return result;
  });
}

for (const variant of ['intent','unchanged','written','wishlist']) {
  round8('R15-1 disable publication '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const wish = variant === 'wishlist', key = wish ? WISH : COLLECTION;
    const partial = wish ? [wanted] : plain;
    if (wish) c.storage.setItem(WISH,JSON.stringify([wanted,{...wanted,id:'second',model:'Second'}]));
    else await addWatch(c,{...item,model:'Second'});
    await vault.enableEncryption(PASS);
    write(partial,key);
    await reload();
    const mock = crashWrite15(t,c.storage,(name,value) => variant === 'written' ? name === key :
      name === recoveryKey30 && lastEntry30(value).store === key && lastEntry30(value).kind === 'remove');
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    mock.mock.restore();
    const current = JSON.parse(c.storage.m.get(key));
    const rows = data => wish ? data : data.watches;
    if (variant !== 'unchanged') rows(current)[0].notes = 'Retained edit';
    write(current,key);
    const check = () => {
      const list = rows(JSON.parse(c.storage.getItem(key)));
      assert.equal(list.length,2);
      assert.equal(list[1].model,'Second');
      if (variant !== 'unchanged') assert.equal(list[0].notes,'Retained edit');
    };
    await reload();
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const variant of ['model','cost']) {
  round8('R15-2 rollback before publication bit '+variant,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    const model = variant === 'model';
    const original = c.shared.vaultEdit({services:model ? [] : [inspect12],notes:'Original'},c.watch);
    await db.update(original,db.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [c.shared.vaultEdit({services:[model ? inspect12 : changed12],notes:'Imported'},original)];
    const key = c.backup.IMPORT_JOURNAL_KEY;
    c.onRead = async () => {
      const state = db.load();
      if (state.watches[0].notes !== 'Imported') return;
      c.onRead = null;
      const edit = model ? {services:[inspect12,inspect12]} : {model:'Concurrent'};
      await db.update(c.shared.vaultEdit(edit,state.watches[0]),state.revision);
      interruptRetirement(t,c.storage,key);
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    c.storage.failOn = null;
    assert.equal(restoredCollection(JSON.parse(c.storage.getItem(key))).after,c.storage.getItem(COLLECTION));
    const state = db.load();
    assert.deepEqual(state.watches[0].vault.services,[inspect12]);
    const later = c.shared.vaultEdit(model ? {model:'Later'} : {services:[changed12]},state.watches[0]);
    await db.update(later,state.revision);
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.deepEqual(db.load().watches[0],later);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

round8('R15-3 null expense becomes a default on notes edit',async t => {
  const {c,vault,plain,write,reload} = await retained13(t);
  const row = c.shared.vaultEdit({},c.watch);
  row.vault.legacyExpenses = null;
  plain.watches = [row];
  await vault.enableEncryption(PASS);
  const protectedRow = c.shared.vaultEdit({},c.watch);
  protectedRow.vault.legacyExpenses = 4567;
  await c.db.update(protectedRow,c.db.load().revision);
  write();
  await reload();
  plain.watches = [c.shared.vaultEdit({notes:'Later'},row)];
  write();
  await reload();
  const check = () => {
    const current = c.db.load().watches[0];
    assert.equal(current.notes,'Later');
    assert.equal(current.vault.legacyExpenses,4567);
  };
  check();
  await vault.disableEncryption(PASS);
  check();
});

for (const [finding,variant] of [[4,'partial'],[4,'both'],[5,'removed'],[5,'absent']]) {
  round8('R15-'+finding+' retained service '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const service = services => c.shared.vaultEdit({services},c.watch);
    const polish = {...polish12,date:'2025-06-01'};
    const stored = [inspect12,changed12];
    if (variant !== 'absent') plain.watches = [service(variant === 'both' ? stored : [inspect12])];
    plain.revision = 'partial';
    await vault.enableEncryption(PASS);
    await c.db.update(service(stored),c.db.load().revision);
    if (finding === 5) {
      const state = JSON.parse(c.storage.getItem(COLLECTION));
      delete state.watches[0].vault;
      c.storage.setItem(COLLECTION,JSON.stringify({...state,revision:'removed'}));
    }
    write();
    await reload();
    const expected = finding === 4 ? [changed12,changed12] : [polish];
    plain.watches = [service(variant === 'partial' ? [changed12] : variant === 'removed' ? [inspect12,polish] : expected)];
    write();
    await reload();
    assert.deepEqual(c.db.load().watches[0].vault.services,expected);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches[0].vault.services,expected);
  });
}

for (const [finding,variant] of [[6,'forward'],[6,'reverse'],[7,'both'],[7,'one']]) {
  round8('R15-'+finding+' duplicate services '+variant,async t => {
    const c = await fixture(t);
    const written = [finding === 6 ? {...changed12,cost:800} : changed12,changed12];
    const live = finding === 6 ? [sameDayService('Checked',800),sameDayService('Cleaned',900)] :
      [{...changed12,nextDate:'2027-01-01'},{...changed12,nextDate:variant === 'one' ? '' : '2027-02-02'}];
    if (variant === 'reverse') live.reverse();
    await checkServiceRecovery(t,c,c.shared.openCollection(c.storage),[inspect12,inspect12],written,live,
      live.map(row=>({...row,cost:100})),true);
  });
}

function session15(t) {
  const previous = globalThis.sessionStorage;
  t.after(()=>{ if (previous) globalThis.sessionStorage = previous; else delete globalThis.sessionStorage; });
  return globalThis.sessionStorage = new MemoryStorage();
}

for (const finding of [8,10]) {
  round8('R15-'+finding+' newest retained observation wins',async t => {
    const {c,vault,idb,plain,write,reopen} = await retained13(t);
    const session = session15(t);
    await addWatch(c,{...item,model:'Second'});
    const both = {...JSON.parse(c.storage.getItem(COLLECTION)),revision:'retained'};
    await vault.enableEncryption(PASS);
    await vault.lock();
    write();
    if (finding === 10) c.storage.failOn = key => key === vault.SEALED_KEY;
    await vault.unlock(PASS);
    await vault.lock();
    write(both);
    if (finding === 10) idb.state.failWrites = 10;
    c.storage.failOn = key => key === vault.SEALED_KEY || key === deferred14;
    await vault.unlock(PASS);
    await vault.lock();
    assert.ok(checkpoint14(idb.records));
    if (finding === 10) assert.ok(session.m.has(deferred14));
    else {
      const crypto = await load('app/crypto.mjs');
      const box = await crypto.unlockAtRest(c.storage.m.get(vault.SEALED_KEY),PASS);
      const payload = JSON.parse(box.text);
      payload.revision++;
      payload.entries.push([WISH,JSON.stringify([wanted])]);
      c.storage.m.set(vault.SEALED_KEY,await crypto.sealAtRest(box.key,box.salt,JSON.stringify(payload),box.iterations));
    }
    idb.state.failWrites = 0;
    c.storage.failOn = null;
    write(plain);
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().watches,[c.watch]);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches,[c.watch]);
  });
}

round8('R15-9 session lost before first protected edit',async t => {
  const {c,vault,idb,plain,write,reopen} = await retained13(t);
  const session = session15(t);
  await vault.enableEncryption(PASS);
  await vault.lock();
  plain.revision = 'retained';
  write();
  idb.state.failWrites = 10;
  c.storage.failOn = key => key === vault.SEALED_KEY || key === deferred14;
  await vault.unlock(PASS);
  assert.ok(session.m.has(deferred14));
  plain.watches[0].notes = 'Later';
  write();
  await vault.lock();
  session.clear();
  idb.state.failWrites = 0;
  c.storage.failOn = null;
  reopen();
  await vault.unlock(PASS);
  await assert.rejects(vault.disableEncryption(PASS),/recovery/);
  assert.equal(JSON.parse(c.storage.m.get(COLLECTION)).watches[0].notes,'Later');
});

round8('R15-11 deferred copy survives initial disable marker',async t => {
  const {c,vault,restoreSpace,reopen,edit,check} = await deferredCopy14(t,'indexeddb');
  restoreSpace();
  const mock = crashWrite15(t,c.storage,key=>key === recoveryKey30);
  await assert.rejects(vault.disableEncryption(PASS),/Crash/);
  mock.mock.restore();
  const marker = JSON.parse(c.storage.m.get(recoveryKey30));
  assert.equal(marker.length,1);
  assert.equal(marker[0].kind,'remove');
  assert.equal(marker[0].store,COLLECTION);
  assert.deepEqual(JSON.parse(c.storage.m.get(COLLECTION)).watches,[c.watch]);
  assert.ok(!marker.some(entry=>entry.kind==='disable'));
  await vault.lock();
  reopen();
  edit();
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
  check();
});

round8('R15-10 stale observation from a previous protection key is ignored',async t => {
  const {c,vault,idb,restoreSpace,edit} = await deferredCopy14(t,'indexeddb');
  const stale = checkpoint14(idb.records);
  restoreSpace();
  await vault.disableEncryption(PASS);
  await vault.enableEncryption(PASS+' new');
  await vault.lock();
  idb.records.set(stale.id,stale);
  edit();
  await vault.unlock(PASS+' new');
  assert.equal(c.db.load().watches[0].notes,c.watch.notes);
  await vault.disableEncryption(PASS+' new');
  assert.equal(c.db.load().watches[0].notes,c.watch.notes);
});

for (const [finding,variant] of [[1,'revision'],[1,'same'],[4,'collection'],[4,'wishlist'],[5,'collection'],[5,'wishlist'],[5,'notes']]) {
  round8('R16-'+finding+' publication evidence '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const wish = variant === 'wishlist', key = wish ? WISH : COLLECTION;
    const first = wish ? wanted : c.watch;
    const second = {...first,id:'second',model:'Second'};
    const third = {...first,id:'third',model:'Third'};
    const rows = data => wish ? data : data.watches;
    const retained = wish ? [first] : plain;
    const protectedRows = [first,second];
    if (finding === 5) protectedRows.push(third);
    write(wish ? protectedRows : {...plain,watches:protectedRows,revision:'protected'},key);
    await vault.enableEncryption(PASS);
    if (finding !== 4) { write(retained,key); await reload(); }
    let disk;
    const mock = crashWrite15(t,c.storage,(name,text) => {
      const entry = lastEntry30(c.storage.m.get(recoveryKey30));
      if (disk || entry?.store!==key || (finding===1 ? name!==key : name!==recoveryKey30)) return false;
      disk = new Map(c.storage.m);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    mock.mock.restore();
    c.storage.m = disk;
    assert.equal(lastEntry30(disk.get(recoveryKey30)).store,key);
    const copy = finding === 1 ? JSON.parse(c.storage.m.get(key)) : retained;
    if (finding === 1) rows(copy).pop();
    else if (finding === 4) rows(copy).splice(0,1,{...first,id:'added',model:'Added'});
    else if (variant === 'notes') rows(copy)[0] = {...first,notes:'Later'};
    else rows(copy).push(second);
    if (!wish && variant !== 'same') copy.revision = 'later';
    write(copy,key);
    const check = () => {
      const current = rows(JSON.parse(c.storage.getItem(key)));
      assert.deepEqual(current.map(row=>row.model).sort(),finding === 1 ? ['Digital'] :
        ['Digital','Second',finding === 4 ? 'Added' : 'Third'].sort());
      if (variant === 'notes') assert.equal(current[0].notes,'Later');
    };
    await reload();
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const variant of ['missing','fields','fields only','services','append','reverse']) {
  round8('R16-'+(['append','reverse'].includes(variant) ? 6 : 2)+' rollback '+variant,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    const original = c.shared.vaultEdit({services:[inspect12],notes:'Original'},c.watch);
    await db.update(original,db.load().revision);
    const missing = variant === 'missing', fields = variant.startsWith('fields');
    const second = missing && await addWatch(c,{...item,model:'Second'},{services:[polish12]});
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [c.shared.vaultEdit({services:[variant === 'fields only' ? inspect12 : changed12],model:'Imported',
      notes:fields || ['append','reverse'].includes(variant) ? 'Imported' : 'Original'},original)];
    const key = c.backup.IMPORT_JOURNAL_KEY;
    c.onRead = async () => {
      const state = db.load();
      if (state.watches[0].model !== 'Imported') return;
      c.onRead = null;
      await db.update({...state.watches[0],...(fields ? {brand:'Concurrent'} : {model:'Concurrent'})},state.revision);
      if (missing) c.storage.failOn = name => name === COLLECTION && Boolean(restoredCollection(JSON.parse(c.storage.getItem(key))));
      else interruptRetirement(t,c.storage,key);
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    c.storage.failOn = null;
    const plan = restoredCollection(JSON.parse(c.storage.getItem(key)));
    assert.equal(c.storage.getItem(COLLECTION),missing ? plan.before : plan.after);
    const state = db.load(), row = state.watches[0];
    assert.deepEqual(row.vault.services,[missing ? changed12 : inspect12]);
    const extras = [changed12,polish12];
    if (variant === 'reverse') extras.reverse();
    const edit = missing ? {notes:'Later'} : fields ? {model:'Imported',notes:'Later'} :
      {services:variant === 'services' ? [checked12] : [inspect12,...extras],notes:variant === 'services' ? 'Original' : 'Imported'};
    await db.update(c.shared.vaultEdit(edit,row),state.revision);
    const expected = db.load().watches[0];
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.deepEqual(db.load().watches,missing ? [c.shared.vaultEdit({services:[inspect12]},expected),second] : [expected]);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const [finding,variant] of [[3,'forward'],[3,'reverse'],[7,'both'],[7,'partial'],[8,'vault'],[8,'services']]) {
  round8('R16-'+finding+' retained service '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const june = {...inspect12,date:'2025-06-01'};
    const service = services => c.shared.vaultEdit({services},c.watch);
    const stored = finding === 3 ? [polish12] : [inspect12,june];
    const before = finding === 3 ? [inspect12,polish12] : variant === 'both' ? stored : [inspect12];
    if (variant === 'reverse') before.reverse();
    plain.watches = [service(before)];
    plain.revision = 'retained';
    await vault.enableEncryption(PASS);
    await c.db.update(service(stored),c.db.load().revision);
    write();
    await reload();
    const expected = finding === 3 ? [{...polish12,cost:100}] : finding === 7 ? [june,june] : stored;
    if (variant === 'vault') delete plain.watches[0].vault;
    else if (variant === 'services') delete plain.watches[0].vault.services;
    else plain.watches = [service(variant === 'partial' ? [june] : expected)];
    write();
    await reload();
    assert.deepEqual(c.db.load().watches[0].vault.services,expected);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches[0].vault.services,expected);
  });
}

for (const finding of [9,10]) {
  round8('R16-'+finding+' duplicate service matching',async t => {
    const c = await fixture(t);
    const dates = year => ['01','02'].map(month=>({...inspect12,nextDate:year+'-'+month+'-01'}));
    const original = finding === 9 ? [inspect12,inspect12] : dates('2026');
    const written = [finding === 9 ? {...changed12,cost:800} : changed12,changed12];
    const live = finding === 9 ? [sameDayService('Checked',800),sameDayService('Cleaned',900),
      sameDayService('Inspection',300)] : dates('2027').map(row=>({...row,cost:900}));
    await checkServiceRecovery(t,c,c.shared.openCollection(c.storage),original,written,live,
      live.map(row=>row.cost === 300 ? row : {...row,cost:100}),true);
  });
}

for (const store of ['indexeddb','local']) {
  round8('R16-11 sibling rotation with deferred '+store,async t => {
    const {a,b,c,idb} = await photoTabs(t);
    const plain = JSON.parse(c.storage.getItem(COLLECTION));
    plain.revision = 'older';
    await a.lock();
    c.storage.m.set(COLLECTION,JSON.stringify(plain));
    if (store === 'local') idb.state.failWrites = 10;
    c.storage.failOn = name=>name === a.SEALED_KEY;
    await a.unlock(PASS);
    assert.ok(checkpoint14(store === 'local' ? c.storage.m : idb.records));
    c.storage.failOn = null;
    idb.state.failWrites = 0;
    await a.lock();
    plain.watches[0].notes = 'Later';
    c.storage.m.set(COLLECTION,JSON.stringify(plain));
    await b.changePassphrase(PASS,PASS+' new');
    await b.lock();
    await a.unlock(PASS+' new');
    assert.equal(c.db.load().watches[0].notes,'Later');
    await a.disableEncryption(PASS+' new');
    assert.equal(c.db.load().watches[0].notes,'Later');
  });
}

round8('R16-12 no space for guard and no session on restart',async t => {
  const {c,vault,idb,plain,write,reopen} = await retained13(t);
  const session = session15(t);
  await vault.enableEncryption(PASS);
  await vault.lock();
  plain.revision = 'retained';
  write();
  c.storage.failOn = () => true;
  idb.state.failWrites = 10;
  await vault.unlock(PASS);
  assert.ok(session.m.has(deferred14));
  plain.watches[0].notes = 'Later';
  write();
  await vault.lock();
  session.clear();
  idb.state.failWrites = 0;
  c.storage.failOn = null;
  reopen();
  await vault.unlock(PASS);
  await assert.rejects(vault.disableEncryption(PASS),/recovery/);
  assert.equal(JSON.parse(c.storage.m.get(COLLECTION)).watches[0].notes,'Later');
});

round8('R16-13 older durable observation cannot replace lost session',async t => {
  const {c,vault,idb,plain,write,reopen} = await retained13(t);
  const session = session15(t);
  await addWatch(c,{...item,model:'Second'});
  const both = {...JSON.parse(c.storage.getItem(COLLECTION)),revision:'both'};
  await vault.enableEncryption(PASS);
  await vault.lock();
  write();
  c.storage.failOn = key => key === vault.SEALED_KEY || key === deferred14;
  await vault.unlock(PASS);
  await vault.lock();
  assert.ok(checkpoint14(idb.records));
  idb.state.failWrites = 10;
  write(both);
  await vault.unlock(PASS);
  await vault.lock();
  assert.ok(session.m.has(deferred14));
  session.clear();
  c.storage.m.set(deferred14+':ready','1');
  idb.state.failWrites = 0;
  c.storage.failOn = null;
  write(plain);
  reopen();
  await vault.unlock(PASS);
  assert.deepEqual(c.db.load().watches,[c.watch]);
  await vault.disableEncryption(PASS);
  assert.deepEqual(c.db.load().watches,[c.watch]);
});

for (const variant of ['delete','notes','wishlist']) {
  round8('R17-1 ordinary writer after disable publication '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const wish = variant === 'wishlist', key = wish ? WISH : COLLECTION;
    if (wish) c.storage.setItem(WISH,JSON.stringify([wanted,{...wanted,id:'second',model:'Second'}]));
    else await addWatch(c,{...item,model:'Second'});
    await vault.enableEncryption(PASS);
    write(wish ? [wanted] : plain,key);
    await reload();
    let disk;
    const resume = stopPublication(t,c.storage,key,'written',()=>{disk = new Map(c.storage.m);});
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    resume();
    c.storage.m = disk;
    assert.equal(lastEntry30(disk.get(recoveryKey30)).store,key);
    assert.equal((wish ? JSON.parse(disk.get(key)) : JSON.parse(disk.get(key)).watches).length,2);
    if (wish) write([wanted],key);
    else {
      const db = c.shared.openCollection({getItem:name=>c.storage.m.get(name) ?? null,
        setItem:(name,value)=>c.storage.m.set(name,value)});
      const state = db.load(), second = state.watches[1];
      if (variant === 'delete') await db.remove(second.id,state.revision);
      else await db.update({...second,notes:'Later'},state.revision);
      assert.ok(!JSON.parse(c.storage.m.get(key)).vault_extras?.disableReceipt);
    }
    const check = () => {
      if (wish) assert.deepEqual(JSON.parse(c.storage.getItem(key)),[wanted]);
      else if (variant === 'delete') assert.deepEqual(c.db.load().watches,[c.watch]);
      else assert.equal(c.db.load().watches[1].notes,'Later');
    };
    await reload();
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const [finding,variant] of [[2,'two'],[2,'notes'],[2,'rename'],[2,'fields'],[3,'deleted'],[3,'missing'],
  [4,'model'],[4,'original model'],[4,'unchanged'],[5,'one'],[5,'both'],[5,'unpublished']]) {
  round8('R17-'+finding+' rollback '+variant,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    const originalServices = finding === 5 ? [] : finding === 4 ? [sameDayService('Polish',100)] : [inspect12];
    const original = c.shared.vaultEdit({services:originalServices,notes:'Original',purchase:4500},c.watch);
    await db.update(original,db.load().revision);
    const second = (finding === 3 || variant === 'two') &&
      await addWatch(c,{...item,model:'Second'},{services:[polish12]});
    const source = (await c.backup.buildBundle(c)).collection;
    const services = variant === 'notes' ? originalServices : variant === 'original model' ? [...originalServices,sameDayService('Polish',900)] : finding === 4 ? [sameDayService('Polish',900)] : [changed12];
    source.watches = [c.shared.vaultEdit({services,model:finding === 5 ? original.model : 'Imported',purchase:variant === 'notes' || variant === 'rename' ? null : 4500,
      notes:['fields','notes'].includes(variant) ? 'Imported' : 'Original'},original)];
    if (variant === 'two') source.watches.push(c.shared.vaultEdit({services:[{...polish12,cost:777}]},second));
    const landed = ['fields','deleted','one','both'].includes(variant);
    const key = c.backup.IMPORT_JOURNAL_KEY;
    c.onRead = async () => {
      const state = db.load();
      if (finding === 5 ? !state.watches[0].vault.services.length : state.watches[0].model !== 'Imported') return;
      c.onRead = null;
      await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
      if (landed) {
        const remove = c.storage.removeItem.bind(c.storage);
        const hook = t.mock.method(c.storage,'removeItem',name=>{
          if (name===key) {
            hook.mock.restore();
            throw Error('Interrupted cleanup');
          }
          return remove(name);
        });
      } else c.storage.failOn = name=>name===COLLECTION && Boolean(restoredCollection(JSON.parse(c.storage.getItem(key))));
      throw Error('Interrupted verification');
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    c.storage.failOn = null;
    const plan = restoredCollection(JSON.parse(c.storage.getItem(key)));
    assert.equal(c.storage.getItem(COLLECTION),landed ? plan.after : plan.before);
    const state = db.load(), row = state.watches[0];
    assert.deepEqual(row.vault.services,landed ? originalServices : services);
    if (variant === 'deleted') await db.remove(second.id,state.revision);
    const later = {
      two:{services:[{...changed12,cost:300}]},notes:{notes:'Later'},rename:{services:[checked12]},
      fields:{model:'Imported',notes:'Later'},model:{model:'Later'},'original model':{model:original.model},one:{services:[changed12]},
      both:{services:[changed12,polish12]}
    }[variant];
    if (later) await db.update(c.shared.vaultEdit(later,row),state.revision);
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    const watches = db.load().watches;
    assert.equal(watches[0].brand,'Concurrent');
    assert.equal(watches[0].purchase,4500);
    if (later?.notes) assert.equal(watches[0].notes,'Later');
    if (later?.model) assert.equal(watches[0].model,later.model);
    assert.deepEqual(watches[0].vault.services,variant === 'rename' ? [{...checked12,cost:100}] :
      later?.services ?? originalServices);
    assert.deepEqual(watches.slice(1),second && variant !== 'deleted' ? [second] : []);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const variant of ['delete','rename','cost','repeat','stale label']) {
  round8('R17-6 retained service '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const service = services => c.shared.vaultEdit({services},c.watch);
    const before = variant === 'repeat' ? [inspect12,inspect12] : [inspect12,polish12];
    const stored = ['delete','repeat'].includes(variant) ? before : [polish12];
    const expected = variant === 'rename' ? [sameDayService('Cleaned',200)] :
      variant === 'stale label' ? [sameDayService('Inspection',200)] :
      variant === 'cost' ? [sameDayService('Polish',100)] : [stored.at(-1)];
    plain.watches = [service(before)];
    plain.revision = 'retained';
    await vault.enableEncryption(PASS);
    await c.db.update(service(stored),c.db.load().revision);
    write();
    await reload();
    plain.watches = [service(expected)];
    write();
    await reload();
    assert.deepEqual(c.db.load().watches[0].vault.services,expected);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches[0].vault.services,expected);
  });
}

for (const field of ['notes','serial','reference']) {
  round8('R17-7 retained nested deletion '+field,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const row = c.shared.vaultEdit({services:[inspect12]},c.watch);
    row.vault[field] = 'Private';
    plain.watches = [row];
    await vault.enableEncryption(PASS);
    c.storage.setItem(COLLECTION,JSON.stringify({...plain,revision:'sealed'}));
    write();
    await reload();
    delete row.vault[field];
    write();
    await reload();
    const check = () => {
      const watch = JSON.parse(c.storage.getItem(COLLECTION)).watches[0];
      assert.ok(!Object.hasOwn(watch.vault,field));
      assert.deepEqual(watch.vault.services,[inspect12]);
    };
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const [finding,dates] of [[8,false],[9,true],[9,false]]) {
  round8('R17-'+finding+' service rename lineage dates='+dates,async t => {
    const c = await fixture(t);
    const before = [inspect12,inspect12].map((row,i)=>!dates ? row : {...row,nextDate:'2027-0'+(i+1)+'-01'});
    const written = before.map((row,i)=>({...row,cost:finding === 8 && !i ? 800 : 900,
      nextDate:finding === 9 ? '2027-0'+(i+1)+'-01' : ''}));
    const live = [{...written[0],description:'Checked'},written[1]];
    if (finding === 8) live.push(sameDayService('Inspection',300));
    else live[1] = {...live[1],description:'Cleaned'};
    await checkServiceRecovery(t,c,c.shared.openCollection(c.storage),before,written,live,
      live.map((row,i)=>row.cost === 300 ? row : {...row,cost:100,nextDate:before[i].nextDate}),true);
  });
}

for (const variant of ['closed','partial']) {
  round8('R17-10 unreserved session '+variant,async t => {
    const {c,vault,idb,plain,write,reopen} = await retained13(t);
    const session = session15(t);
    await vault.enableEncryption(PASS);
    if (variant === 'partial') {
      c.storage.failOn = name=>name === deferred14+':latest';
      await vault.lock();
      assert.ok(!c.storage.m.has(deferred14+':ready'));
    }
    reopen();
    plain.revision = 'older';
    write();
    c.storage.failOn = () => true;
    idb.state.failWrites = 10;
    await vault.unlock(PASS);
    assert.ok(session.m.has(deferred14));
    plain.watches[0].notes = 'Later';
    write();
    session.clear();
    reopen();
    idb.state.failWrites = 0;
    c.storage.failOn = null;
    await assert.rejects(vault.unlock(PASS),/recovery/);
    assert.equal(JSON.parse(c.storage.m.get(COLLECTION)).watches[0].notes,'Later');
    assert.ok(c.storage.m.has(vault.SEALED_KEY));
  });
}

for (const variant of ['stale lock','after cleanup']) {
  round8('R17-11 newest baseline survives '+variant,async t => {
    const {c,vault,idb,plain,write,reopen} = await retained13(t);
    const session = session15(t);
    await addWatch(c,{...item,model:'Second'});
    const both = {...JSON.parse(c.storage.getItem(COLLECTION)),revision:'both'};
    await vault.enableEncryption(PASS);
    await vault.lock();
    const quota = name=>name === vault.SEALED_KEY || name === deferred14;
    c.storage.failOn = quota;
    idb.state.failWrites = 10;
    write();
    await vault.unlock(PASS);
    const stale = session.m.get(deferred14);
    assert.ok(stale);
    await vault.lock();
    idb.state.failWrites = 0;
    if (variant === 'after cleanup') {
      c.storage.failOn = null;
      await vault.unlock(PASS);
      await vault.lock();
      assert.ok(!session.m.has(deferred14));
      c.storage.failOn = quota;
      idb.state.failWrites = 10;
    }
    write(both);
    await vault.unlock(PASS);
    if (variant === 'stale lock') {
      assert.ok(checkpoint14(idb.records));
      session.m.set(deferred14,stale);
    }
    await vault.lock();
    session.clear();
    c.storage.failOn = null;
    idb.state.failWrites = 0;
    write(plain);
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().watches,[c.watch]);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches,[c.watch]);
  });
}

for (const variant of ['delete','notes','wishlist','before','partial']) {
  round8('R18-1 interrupted before publication receipt '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const wish = variant === 'wishlist', key = wish ? WISH : COLLECTION;
    if (wish) c.storage.setItem(WISH,JSON.stringify([wanted,{...wanted,id:'second',model:'Second'}]));
    else await addWatch(c,{...item,model:'Second'});
    await vault.enableEncryption(PASS);
    write(wish ? [wanted] : plain,key);
    await reload();
    const before = ['before','partial'].includes(variant);
    const raw = c.storage.m, set = raw.set.bind(raw);
    let disk;
    const crash = crashWrite15(t,c.storage,(name,value)=>{
      if (disk) return false;
      const entry = lastEntry30(raw.get(recoveryKey30));
      if (entry?.store!==key || (before ? entry.kind!=='remove' : name!==key)) return false;
      disk = new Map(raw);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    crash.mock.restore();
    assert.equal(lastEntry30(disk.get(recoveryKey30)).kind,before?'remove':'disable');
    raw.clear();
    for (const [name,value] of disk) set(name,value);
    if (wish) {
      assert.equal(JSON.parse(raw.get(key)).length,2);
      write([wanted],key);
    } else {
      const db = c.shared.openCollection({getItem:name=>raw.get(name) ?? null,setItem:(name,text)=>set(name,text)});
      const state = db.load();
      assert.equal(state.watches.length,before ? 1 : 2);
      if (variant === 'delete') await db.remove(state.watches[1].id,state.revision);
      if (variant === 'notes' || variant === 'partial') {
        await db.update({...state.watches.at(-1),notes:'Later'},state.revision);
      }
    }
    const check = () => {
      if (wish) return assert.deepEqual(JSON.parse(c.storage.getItem(key)),[wanted]);
      const rows = c.db.load().watches;
      assert.deepEqual(rows.map(row=>row.model),variant === 'delete' ? ['Digital'] : ['Digital','Second']);
      if (variant === 'notes' || variant === 'partial') assert.equal(rows[before ? 0 : 1].notes,'Later');
    };
    await reload();
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const [finding,variant] of [[2,'field'],[2,'services'],[2,'missing'],[2,'landed'],[3,'model'],[3,'delete'],[3,'re-add'],
  [3,'rejected'],[4,'one'],[4,'both'],[4,'failed']]) {
  round8('R18-'+finding+' rollback evidence '+variant,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    const empty = finding === 4 || ['model','re-add'].includes(variant);
    const original = c.shared.vaultEdit({notes:'Original',services:empty ? [] : [inspect12]},c.watch);
    await db.update(original,db.load().revision);
    const second = (finding === 2 || variant === 'delete') &&
      await addWatch(c,{...item,model:'Second'},{services:[polish12]});
    const prior = c.storage.getItem(COLLECTION);
    const source = (await c.backup.buildBundle(c)).collection;
    const imported = variant === 'model' ? sameDayService('Polish',100) : changed12;
    source.watches = [c.shared.vaultEdit({services:[imported],notes:empty ? 'Original' : 'Imported'},original)];
    if (finding === 2 && variant !== 'missing') source.watches.push(c.shared.vaultEdit({services:[{...polish12,cost:777}]},second));
    const key = c.backup.IMPORT_JOURNAL_KEY;
    const failed = ['field','services','missing','failed','rejected'].includes(variant);
    const remove = c.storage.removeItem.bind(c.storage);
    let interruptCleanup = false;
    t.mock.method(c.storage,'removeItem',name=>{
      if (name === key && interruptCleanup) throw Error('Cleanup interrupted');
      return remove(name);
    });
    c.onRead = async () => {
      const state = db.load(), row = state.watches[0];
      if (row.vault.services[0]?.cost !== imported.cost) return;
      c.onRead = null;
      if (finding !== 4) {
        const edit = variant === 'model' ? {services:[imported,imported]} : {brand:'Concurrent'};
        await db.update(c.shared.vaultEdit(edit,row),state.revision);
      }
      if (!failed) interruptCleanup = true;
      else c.storage.failOn = name => name===COLLECTION;
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    c.storage.failOn = null;
    interruptCleanup = false;
    const journal = JSON.parse(c.storage.getItem(key));
    assert.ok(journal);
    const plan = restoredCollection(journal);
    assert.equal(c.storage.getItem(COLLECTION),failed ? plan.before : plan.after);
    if (finding===2 && failed) {
      // Simulate a crash before the failed write was read back.
      journal.entries = journal.entries.slice(0,plan.sequence);
      c.storage.setItem(key,JSON.stringify(journal));
    }
    if (finding === 4 && !failed) assert.equal(c.storage.getItem(COLLECTION),prior);
    const state = db.load(), row = state.watches[0];
    if (variant === 'delete') await db.remove(second.id,state.revision);
    const later = {
      field:{notes:'Original'},missing:{notes:'Original'},services:{services:[inspect12]},landed:{notes:'Imported',model:'Later'},
      model:{model:'Later'},'re-add':{services:[changed12]},one:{services:[changed12]},both:{services:[changed12,polish12]}
    }[variant];
    if (later) await db.update(c.shared.vaultEdit(later,row),state.revision);
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    const rows = db.load().watches;
    if (later?.model) assert.equal(rows[0].model,'Later');
    assert.equal(rows[0].notes,variant === 'landed' ? 'Imported' : 'Original');
    assert.deepEqual(rows[0].vault.services,later?.services ?? (variant === 'model' ? [imported] : original.vault.services));
    assert.deepEqual(rows.slice(1),finding === 2 ? [second] : []);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const [finding,variant] of [[5,'missing'],[5,'null'],[5,'changed'],[6,'zero'],[6,'null']]) {
  round8('R18-'+finding+' normalized retained copy '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const row = c.shared.vaultEdit({services:[inspect12]},c.watch);
    if (finding === 5) {
      if (variant === 'null') row.vault.services[0].nextDate = null;
      else delete row.vault.services[0].nextDate;
    } else row.vault.legacyExpenses = variant === 'zero' ? 0 : null;
    plain.watches = [row];
    plain.revision = 'older';
    await vault.enableEncryption(PASS);
    const protectedRow = c.shared.vaultEdit({services:variant === 'changed' ? [inspect12] : []},c.watch);
    protectedRow.vault.legacyExpenses = 4567;
    await c.db.update(protectedRow,c.db.load().revision);
    write();
    await reload();
    const edited = c.shared.vaultEdit({notes:'Later'},row);
    if (finding === 6) delete edited.vault.legacyExpenses;
    if (variant === 'changed') edited.vault.services[0].nextDate = '2028-01-01';
    plain.watches = [edited];
    write();
    await reload();
    const check = () => {
      const current = c.db.load().watches[0];
      assert.equal(current.notes,'Later');
      assert.equal(current.vault.legacyExpenses,4567);
      assert.deepEqual(current.vault.services,variant === 'changed' ? edited.vault.services : []);
    };
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const [finding,variant] of [[7,'strap'],[7,'rename'],[8,'distinct'],[8,'equal'],[8,'reverse']]) {
  round8('R18-'+finding+' service lineage '+variant,async t => {
    const c = await fixture(t);
    const before = [inspect12,{...inspect12,cost:finding === 7 || variant === 'equal' ? 100 : 200}];
    const written = before.map((row,index)=>({...row,cost:finding === 7 && !index ? 800 : 900,
      nextDate:finding === 7 ? '' : '2028-0'+(index+1)+'-01'}));
    const live = variant === 'strap' ? [sameDayService('Inspection',300),written[1],sameDayService('Strap',800)] :
      variant === 'rename' ? [sameDayService('Checked',800),written[1],sameDayService('Inspection',300)] :
      written.map((row,index)=>({...row,description:index ? 'Cleaned' : 'Checked'}));
    const expected = live.map((row,index)=>({...row,cost:variant === 'strap' ? [300,100,800][index] :
      before[index]?.cost ?? 300}));
    if (variant === 'equal') for (const [i,row] of before.entries()) row.nextDate = written[i].nextDate;
    if (variant === 'reverse') live.reverse();
    await checkServiceRecovery(t,c,c.shared.openCollection(c.storage),before,written,live,expected,true);
  });
}

for (const variant of ['reordered','identical','delete','direct']) {
  round8('R18-'+(['delete','direct'].includes(variant) ? 10 : 9)+' unreserved '+variant,async t => {
    const {c,vault,plain,write,reopen,idb} = await retained13(t);
    const session = session15(t);
    plain.watches = [c.shared.vaultEdit({services:[inspect12]},c.watch)];
    write();
    await vault.enableEncryption(PASS);
    if (variant === 'reordered') {
      const row = plain.watches[0];
      row.vault.services[0] = Object.fromEntries(Object.entries(row.vault.services[0]).reverse());
      row.vault = Object.fromEntries(Object.entries(row.vault).reverse());
    }
    if (variant === 'direct') {
      plain.watches = [];
      write();
      await assert.rejects(vault.disableEncryption(PASS),/recovery/);
      return;
    }
    reopen();
    if (variant === 'delete') {
      plain.revision = 'retained';
      c.storage.failOn = () => true;
      idb.state.failWrites = 10;
    }
    write();
    await vault.unlock(PASS);
    if (variant === 'delete') {
      assert.ok(session.m.has(deferred14));
      session.clear();
      plain.watches = [];
      write();
      c.storage.failOn = null;
      idb.state.failWrites = 0;
      reopen();
      await assert.rejects(vault.unlock(PASS),/recovery/);
      assert.deepEqual(JSON.parse(c.storage.m.get(COLLECTION)).watches,[]);
      return;
    }
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().watches[0].vault.services,[inspect12]);
  });
}

for (const variant of ['delete','notes']) {
  round8('R18-11 stale session after cleanup '+variant,async t => {
    const {c,vault,idb,plain,write,reopen} = await retained13(t);
    const session = session15(t);
    await addWatch(c,{...item,model:'Second'});
    const both = {...JSON.parse(c.storage.getItem(COLLECTION)),revision:'both'};
    await vault.enableEncryption(PASS);
    await vault.lock();
    const quota = name => name === vault.SEALED_KEY || name === deferred14;
    c.storage.failOn = quota;
    idb.state.failWrites = 10;
    write();
    await vault.unlock(PASS);
    const stale = session.m.get(deferred14);
    assert.ok(stale);
    await vault.lock();
    c.storage.failOn = null;
    idb.state.failWrites = 0;
    await vault.unlock(PASS);
    assert.ok(!session.m.has(deferred14));
    await vault.lock();
    idb.state.failWrites = 10;
    c.storage.failOn = key => quota(key) || (key === deferred14+':latest' && !c.storage.m.has(key));
    write(both);
    await vault.unlock(PASS);
    assert.ok(session.m.has(deferred14));
    session.m.set(deferred14,stale);
    c.storage.failOn = null;
    idb.state.failWrites = 0;
    await vault.lock();
    session.clear();
    if (variant === 'delete') write(plain);
    else {
      both.watches[1].notes = 'Later';
      write(both);
    }
    reopen();
    await vault.unlock(PASS);
    const check = () => {
      const rows = c.db.load().watches;
      if (variant === 'delete') assert.deepEqual(rows,[c.watch]);
      else assert.equal(rows[1].notes,'Later');
    };
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

round8('R18-1 empty destination after a hard stop restores the encrypted input',async t => {
  const {c,vault,plain,write,reload} = await retained13(t);
  await addWatch(c,{...item,model:'Second'});
  await vault.enableEncryption(PASS);
  write();
  await reload();
  const raw = c.storage.m;
  let stopped;
  const mock = crashWrite15(t,c.storage,(name,value)=>{
    if (name !== recoveryKey30 || lastEntry30(value)?.store!==COLLECTION || lastEntry30(value).kind!=='disable') return false;
    stopped = new Map(raw);
    return true;
  });
  await assert.rejects(vault.disableEncryption(PASS),/Crash/);
  mock.mock.restore();
  assert.ok(stopped && !stopped.has(COLLECTION));
  c.storage.m = stopped;
  await reload();
  assert.equal(c.storage.m.get(COLLECTION),JSON.stringify(plain));
  await vault.disableEncryption(PASS);
  assert.deepEqual(c.db.load().watches.map(row=>row.model),['Digital','Second']);
});

// Round 19. Snapshot the failed publication before compensation can run.
const inspection19 = sameDayService('Inspection',100);
for (const variant of ['empty','wishlist','addition','published','quota','marker']) {
  round8('R19-1 vacant destination '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const wish = variant === 'wishlist', key = wish ? WISH : COLLECTION;
    if (wish) write([wanted,{...wanted,id:'second'}],key);
    else await addWatch(c,{...item,model:'Second'});
    await vault.enableEncryption(PASS);
    write(wish ? [wanted] : plain,key);
    await reload();
    const raw = c.storage.m, set = raw.set.bind(raw);
    let stopped;
    const mock = t.mock.method(raw,'set',(name,value)=>{
      if (stopped && variant === 'marker' && name === recoveryKey30) throw Error('Marker failed');
      if (!stopped && name === key && variant !== 'published') {
        stopped = new Map(raw);
        throw Object.assign(Error('Publication full'),{name:'QuotaExceededError'});
      }
      const result = set(name,value);
      if (name === key && lastEntry30(raw.get(recoveryKey30))?.kind==='disable' && variant === 'published') {
        stopped = new Map(raw);
        throw Error('Receipt saved');
      }
      return result;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Publication full|Receipt saved/);
    mock.mock.restore();
    if (['quota','marker'].includes(variant)) assert.equal(raw.get(key),JSON.stringify(plain));
    else {
      const intent = lastEntry30(stopped.get(recoveryKey30));
      assert.equal(intent.kind,'disable');
      assert.equal(intent.store,key);
      assert.equal(stopped.has(key),variant==='published');
      c.storage.m = stopped;
      if (wish) {
        write([{...wanted,id:'other'}],key);
        write([],key);
      } else {
        const db = c.shared.openCollection({getItem:k=>stopped.get(k) ?? null,setItem:(k,v)=>stopped.set(k,v)});
        if (variant !== 'published') write({...plain,watches:[{...c.watch,id:'other',model:'Other'}]});
        if (variant !== 'addition') for (const row of db.load().watches) await db.remove(row.id,db.load().revision);
      }
    }
    await reload();
    const check = () => wish ? assert.deepEqual(JSON.parse(c.storage.getItem(key)).map(row=>row.id),['wanted','second']) :
      assert.deepEqual(c.db.load().watches.map(row=>row.model),variant === 'published' ? [] :
        variant === 'addition' ? ['Digital','Second','Other'] : ['Digital','Second']);
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const [finding,variant] of [[2,'correct'],[2,'unchanged'],[2,'empty'],[3,'pending'],[3,'landed'],
  [4,'re-add'],[4,'delete'],[4,'model'],[4,'rejected']]) {
  round8('R19-'+finding+' rollback '+variant,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    const services = variant === 'empty' ? [] : [inspection19];
    const original = c.shared.vaultEdit({services,notes:'Original'},c.watch);
    await db.update(original,db.load().revision);
    const second = (variant === 'delete' || finding === 2 && variant !== 'empty') &&
      await addWatch(c,{...item,model:'Second'},{services:[polish12]});
    const source = (await c.backup.buildBundle(c)).collection;
    const imported = finding === 3 ? [changed12] : variant === 'delete' ? services : [...services,polish12];
    source.watches = [c.shared.vaultEdit({services:imported,notes:finding === 2 && second ? 'Imported' : 'Original'},original)];
    const key = c.backup.IMPORT_JOURNAL_KEY;
    const landed = variant === 'landed' || finding === 4 && variant !== 'rejected';
    c.onRead = async () => {
      const state = db.load();
      if (state.watches.length !== 1 || !require('node:util').isDeepStrictEqual(state.watches[0].vault.services,imported)) return;
      c.onRead = null;
      await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
      if (landed) {
        const remove = c.storage.removeItem.bind(c.storage);
        const hook = t.mock.method(c.storage,'removeItem',name=>{
          if (name===key) {
            hook.mock.restore();
            throw Error('Interrupted cleanup');
          }
          return remove(name);
        });
      } else c.storage.failOn = name=>name===COLLECTION && Boolean(restoredCollection(JSON.parse(c.storage.getItem(key))));
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    c.storage.failOn = null;
    const journal = JSON.parse(c.storage.getItem(key));
    const plan = restoredCollection(journal);
    assert.equal(c.storage.getItem(COLLECTION),landed ? plan.after : plan.before);
    if (finding===2 || finding===3) {
      journal.entries = journal.entries.slice(0,plan.sequence);
      c.storage.setItem(key,JSON.stringify(journal));
    } else if (!landed) assert.equal(journal.entries.at(-1).after,plan.before);
    const state = db.load();
    if (variant === 'delete') await db.remove(second.id,state.revision);
    const later = finding === 3 ? {services:[{...state.watches[0].vault.services[0],description:'Checked'}]} :
      {correct:{notes:'Original'},'re-add':{services:imported},model:{model:'Later'}}[variant];
    if (later) await db.update(c.shared.vaultEdit(later,state.watches[0]),state.revision);
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    const rows = db.load().watches;
    assert.equal(rows[0].notes,'Original');
    if (variant === 'model') assert.equal(rows[0].model,'Later');
    assert.deepEqual(rows[0].vault.services,finding === 3 ? [{...inspection19,description:'Checked'}] :
      variant === 're-add' ? imported : services);
    assert.deepEqual(rows.slice(1),second && variant !== 'delete' ? [second] : []);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const variant of ['trim','rename','null']) {
  round8('R19-'+(variant === 'null' ? 6 : 5)+' retained '+variant,async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const row = c.shared.vaultEdit({services:[inspection19]},c.watch);
    row.vault.services[0].description += ' ';
    delete row.vault.services[0].nextDate;
    row.vault.legacyExpenses = 0;
    plain.watches = [row];
    plain.revision = 'retained';
    await vault.enableEncryption(PASS);
    const protectedRow = c.shared.vaultEdit({services:variant === 'rename' ? [inspection19] : []},c.watch);
    protectedRow.vault.legacyExpenses = 4567;
    await c.db.update(protectedRow,c.db.load().revision);
    write();
    await reload();
    const edited = c.shared.vaultEdit({notes:'Later'},row);
    if (variant === 'rename') edited.vault.services[0].description = 'Checked';
    if (variant === 'null') edited.vault.legacyExpenses = null;
    plain.watches = [edited];
    write();
    await reload();
    const check = () => {
      const current = c.db.load().watches[0];
      assert.equal(current.notes,'Later');
      assert.equal(current.vault.legacyExpenses,4567);
      assert.deepEqual(current.vault.services,variant === 'rename' ? edited.vault.services : []);
    };
    check();
    await vault.disableEncryption(PASS);
    check();
  });
}

for (const rename of [false,true]) {
  round8('R19-7 service order rename='+rename,async t => {
    const c = await fixture(t);
    const before = [inspection19,inspection19];
    const written = [{...inspection19,cost:800,nextDate:'2028-01-01'},changed12];
    const extra = {...written[0],description:rename ? 'Checked' : 'Strap',nextDate:rename ? '2028-01-01' : '2029-01-01'};
    const live = [extra,changed12,{...inspection19,cost:300}];
    const expected = rename ? [inspection19,{...inspection19,description:'Checked'},live[2]] :
      [inspection19,live[2],extra];
    if (rename) live.reverse();
    await checkServiceRecovery(t,c,c.shared.openCollection(c.storage),before,written,live,expected,true);
  });
}

for (const wish of [false,true]) {
  round8('R19-8 reordered deletion wishlist='+wish,async t => {
    const {c,vault,plain,write,reopen,reload} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const row = wish ? {...wanted} : c.shared.vaultEdit({services:[inspection19]},c.watch);
    plain.watches = [row];
    write(wish ? [row] : plain,key);
    await vault.enableEncryption(PASS);
    reopen();
    const reversed = value => Object.fromEntries(Object.entries(value).reverse());
    if (!wish) row.vault = reversed(row.vault);
    write(wish ? [reversed(row)] : plain,key);
    await vault.unlock(PASS);
    if (wish) write([],key);
    else {
      const raw = c.storage.m;
      const db = c.shared.openCollection({getItem:k=>raw.get(k) ?? null,setItem:(k,v)=>raw.set(k,v)});
      await db.remove(row.id,db.load().revision);
    }
    await reload();
    await vault.disableEncryption(PASS);
    assert.deepEqual(wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches,[]);
  });
}

for (const variant of ['replace','add','empty']) {
  round8('R19-9 session loss '+variant,async t => {
    const {c,vault,plain,write,reopen,idb} = await retained13(t);
    const session = session15(t);
    await vault.enableEncryption(PASS);
    reopen();
    plain.revision = 'retained';
    c.storage.failOn = () => true;
    idb.state.failWrites = 10;
    write();
    await vault.unlock(PASS);
    assert.ok(session.m.has(deferred14));
    session.clear();
    if (variant !== 'add') plain.watches = [];
    if (variant !== 'empty') plain.watches.push({...c.watch,id:'new',model:'Other'});
    write();
    c.storage.failOn = null;
    idb.state.failWrites = 0;
    reopen();
    if (variant === 'add') {
      await vault.unlock(PASS);
      assert.deepEqual(c.db.load().watches.map(row=>row.model),['Digital','Other']);
    } else {
      await assert.rejects(vault.unlock(PASS),/recovery/);
      assert.equal(c.storage.m.get(COLLECTION),JSON.stringify(plain));
      assert.ok(c.storage.m.has(vault.SEALED_KEY));
    }
  });
}

// Save the exact storage image at each write boundary. The other tab runs only
// against that image, so no cleanup in the interrupted tab can change the result.
for (const wish of [false,true]) for (const [boundary,action] of [
  ['removed','add'], ['vacant','add'], ['vacant','add and remove'], ['vacant','merge'],
  ['written','empty'], ['written','replace'], ['written','add'], ['acknowledged','empty']
]) {
  round8('R19 review 1 '+(wish?'Wishlist':'Collection')+' '+boundary+' then '+action,async t => {
    const {c,vault,plain,write,reload,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted,{...wanted,id:'second',model:'Second'}],key);
    else await addWatch(c,{...item,model:'Second'},{services:[polish12]});
    await vault.enableEncryption(PASS);
    write(wish ? [wanted] : plain,key);
    await reload();
    let stopped;
    const resume = stopPublication(t,c.storage,key,boundary,()=>{ stopped = new Map(c.storage.m); });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    resume();
    const landed = ['written','acknowledged'].includes(boundary);
    assert.equal(stopped.has(key),landed);
    assert.equal(lastEntry30(stopped.get(recoveryKey30)).kind,boundary==='removed' ? 'remove' : 'disable');
    if (landed) assert.equal((wish ? JSON.parse(stopped.get(key)) : JSON.parse(stopped.get(key)).watches).length,2);
    const other = new MemoryStorage();
    other.m = c.storage.m = stopped;
    const models = rows => rows.map(row=>row.model).sort();
    const originals = ['Digital','Second'];
    const cleared = action === 'empty' || action === 'replace';
    const add = action !== 'empty';
    const extra = add && action !== 'add and remove' ? ['Third'] : [];
    const current = globalThis.localStorage;
    try {
      globalThis.localStorage = other;
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(other);
      const rows = () => wish ? db.load() : db.load().watches;
      const remove = row => wish ? db.remove(row) : db.remove(row.id,db.load().revision);
      assert.deepEqual(models(rows()),landed ? originals : []);
      if (action === 'merge') {
        if (wish) await db.merge([wanted]);
        else await db.restore(plain,'merge',db.load().revision);
        assert.deepEqual(models(rows()),['Digital']);
      }
      if (cleared) for (const row of rows()) await remove(row);
      if (add) {
        if (wish) await db.save({...wanted,model:'Third'});
        else await db.add({...item,model:'Third'},db.load().revision);
        if (action === 'add and remove') await remove(rows().find(row=>row.model==='Third'));
      }
      assert.deepEqual(models(rows()),[...(landed && !cleared ? originals : action === 'merge' ? ['Digital'] : []),...extra]);
    } finally { globalThis.localStorage = current; }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    const saved = wish ? JSON.parse(other.getItem(key)) : c.db.load().watches;
    assert.deepEqual(models(saved),[...(cleared ? [] : originals),...extra]);
  });
}

for (const [boundary,edit] of [
  ['after write','re-add'], ['after write','prepend'], ['after write','new price'],
  ['after write','delete'], ['after write','notes'], ['before write','rename'], ['before write','warranty'],
  ['before write','model'], ['after receipt','re-add'], ['after receipt','delete']
]) {
  round8('R19 review rollback '+boundary+', '+edit,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    const check = {date:'2024-04-06',description:'Timing check',cost:950,nextDate:''};
    const crown = {date:'2025-08-14',description:'Crown',cost:4375,nextDate:''};
    const gasket = {date:'2025-11-08',description:'Gasket',cost:1600,nextDate:''};
    const pending = boundary === 'before write';
    const original = c.shared.vaultEdit({services:pending ? [check,crown] : [check],notes:'Original',warrantyDate:'2027-06-01'},c.watch);
    await db.update(original,db.load().revision);
    const second = edit === 'delete' && await addWatch(c,{...item,model:'Second'},{services:[gasket]});
    const source = (await c.backup.buildBundle(c)).collection;
    const change = edit === 'warranty' ? {warrantyDate:''} : pending ? {services:[check]} :
      edit === 'new price' ? {services:[{...check,cost:4375}]} : {services:second ? [check] : [check,crown],notes:'Imported'};
    const imported = c.shared.vaultEdit(change,original);
    source.watches = [imported];
    const key = c.backup.IMPORT_JOURNAL_KEY;
    c.onRead = async () => {
      const state = db.load();
      if (state.watches.length !== 1 || !require('node:util').isDeepStrictEqual(state.watches[0],imported)) return;
      c.onRead = null;
      await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
      throw Error('Verification interrupted');
    };
    // Capture exactly what was durable at the target write, before any catch or finally block runs.
    let disk;
    const remove = c.storage.m.delete.bind(c.storage.m);
    const stop = boundary==='after receipt' ? t.mock.method(c.storage.m,'delete',name=>{
      if (name===key && restoredCollection(JSON.parse(c.storage.getItem(key)))) {
        disk = new Map(c.storage.m);
        throw Error('Interrupted cleanup');
      }
      return remove(name);
    }) : crashWrite15(t,c.storage,(name,value)=>{
      const plan = restoredCollection(JSON.parse(c.storage.getItem(key)));
      if (!plan || (pending ? name!==key : name!==COLLECTION || plan.after!==value)) return false;
      disk = new Map(c.storage.m);
      return true;
    });
    await importRecords(c,source,'replace',/recovery copy/i);
    stop.mock.restore();
    assert.ok(disk);
    c.storage.m = disk;
    const journal = JSON.parse(c.storage.getItem(key)), state = db.load();
    const plan = restoredCollection(journal);
    assert.equal(plan.operation,journal.operation);
    assert.equal(c.backup.importJournalState(),'active');
    assert.equal(state.revision,pending ? plan.before : plan.after);
    assert.deepEqual(state.watches[0],{...(pending ? imported : original),brand:'Concurrent'});
    if (second) assert.deepEqual(state.watches[1],second);
    const later = {
      're-add':{services:[check,crown,gasket]}, prepend:{services:[gasket,check,crown]},
      'new price':{services:[{...check,cost:4375,description:'Pressure test'}]}, notes:{notes:'Imported'},
      rename:{services:[{...check,description:'Timegrapher'}]}, model:{model:'Later'}, warranty:{model:'Later'}
    }[edit];
    if (second) await db.remove(second.id,state.revision);
    else await db.update(c.shared.vaultEdit(later,state.watches[0]),state.revision);
    const expected = db.load().watches;
    if (pending) expected[0] = c.shared.vaultEdit(edit === 'rename' ? {services:[...later.services,crown]} : later,
      {...original,brand:'Concurrent'});
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(db.load().watches,expected);
  });
}

const firstInspectionReview19 = sameDayService('Inspection', 100);
round8('R19 review blank next dates and reversed rename with a same-description addition restores both original costs', async t => {
  const c = await fixture(t);
  const written = [{...changed12, cost:800}, changed12];
  const extra = sameDayService('Inspection', 300);
  const live = [extra, written[1], sameDayService('Checked', 800)];
  const expected = [firstInspectionReview19, sameDayService('Checked', 100), extra];
  await checkServiceRecovery(t, c, c.shared.openCollection(c.storage),
    [firstInspectionReview19, firstInspectionReview19], written, live, expected, false);
});

for (const variant of ['prepend', 'new follow-up date', 'renamed sibling']) {
  round8('R19 review concurrent Strap keeps its cost after rollback, ' + variant, async t => {
    const c = await fixture(t);
    const before = [sameDayService('Inspection',100), sameDayService('Inspection',100)];
    const written = [sameDayService('Inspection',900), sameDayService('Inspection',800)];
    const extra = sameDayService('Strap',800);
    const corrected = sameDayService('Inspection',300);
    if (variant === 'new follow-up date') corrected.nextDate = '2028-01-01';
    const first = variant === 'renamed sibling' ? sameDayService('Checked',900) : written[0];
    const live = variant === 'prepend' ? [extra, first, corrected] : [first, corrected, extra];
    const expected = [{...first, cost:100}, corrected, extra];
    await checkServiceRecovery(t, c, c.shared.openCollection(c.storage), before, written, live, expected, false);
  });
}

round8('R19 review changing a padded Inspection cost to match a protected-only occurrence keeps both', async t => {
  const {c, vault, plain, write, reload} = await retained13(t);
  const retained = c.shared.vaultEdit({services:[sameDayService('Inspection',100)]}, c.watch);
  retained.vault.services[0].description = 'Inspection ';
  const both = structuredClone(retained);
  both.vault.services.push({...retained.vault.services[0], cost:300});
  plain.watches = [both];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [retained];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.shared.toVault(c.db.load().watches[0]).services;
  assert.deepEqual(history().map(row => row.cost), [100,300]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  const state = other.load();
  const corrected = sameDayService('Inspection',300);
  await other.update(c.shared.vaultEdit({services:[corrected]}, state.watches[0]), state.revision);
  assert.deepEqual(other.load().watches[0].vault.services, [corrected]);
  await reload();
  await vault.disableEncryption(PASS);
  assert.deepEqual(history().map(row => row.cost), [300,300]);
});

// The old tab writes through the existing app store after setup has scrubbed
// the plaintext destination. No failed write or deferred observation occurred.
for (const wish of [false, true]) {
  round8('R19 review first reload after independent ' + (wish ? 'Wishlist' : 'collection') + ' addition', async t => {
    const {c, vault, reopen} = await retained13(t);
    if (wish) c.storage.setItem(WISH, JSON.stringify([wanted]));
    else await c.db.update(c.shared.vaultEdit({services:[sameDayService('Regulation', 125)]}, c.watch), c.db.load().revision);
    await vault.enableEncryption(PASS);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    if (wish) {
      const {openWishlist} = await load('app/wishlist.mjs');
      const current = globalThis.localStorage;
      globalThis.localStorage = sibling;
      try {
        const other = openWishlist();
        assert.deepEqual(other.load(), []);
        await other.save({...wanted, model:'New'});
      } finally { globalThis.localStorage = current; }
    } else {
      const other = c.shared.openCollection(sibling);
      const state = other.load();
      assert.deepEqual(state.watches, []);
      await other.add({...item, model:'New'}, state.revision);
    }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    const rows = wish ? JSON.parse(c.storage.getItem(WISH)) : c.db.load().watches;
    assert.deepEqual(rows.map(row => row.model).sort(), ['Digital', 'New']);
    if (!wish) assert.deepEqual(rows[0].vault.services, [sameDayService('Regulation', 125)]);
  });
}

// A full local store and unavailable photo writes leave only the tab's
// deferred comparison. Both stores recover before an explicit lock.
for (const action of ['edit', 'delete']) {
  round8('R19 review first lock after quota clears, ' + action, async t => {
    const {c, vault, idb, plain, write, reopen} = await retained13(t);
    const session = session15(t);
    plain.watches = [c.shared.vaultEdit({services:[sameDayService('Regulation', 125)]}, c.watch)];
    write();
    await vault.enableEncryption(PASS);
    reopen();
    plain.revision = 'retained';
    write();
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length, 0);
    const limit = usage();
    c.storage.failOn = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    idb.state.failWrites = 10;
    await vault.unlock(PASS);
    assert.ok(session.m.has(deferred14));
    assert.ok(!c.storage.m.has(deferred14 + ':ready') && !c.storage.m.has(deferred14 + ':latest'));
    idb.state.failWrites = 0;
    c.storage.failOn = null;
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const other = c.shared.openCollection(sibling);
    const before = other.load();
    if (action === 'edit') await other.update({...before.watches[0], notes:'Saved in older tab'}, before.revision);
    else await other.remove(c.id, before.revision);
    const expected = other.load().watches;
    await vault.lock();
    session.clear();
    reopen();
    try {
      await vault.unlock(PASS);
      await vault.disableEncryption(PASS);
    } catch (error) { assert.match(error.message, /recovery/); }
    assert.deepEqual(other.load().watches, expected);
  });
}

// An unchanged snapshot plus a new row fits in the live store. Rewriting
// the entire protected snapshot does not fit.
for (const wish of [false, true]) {
  round8('R19 review capacity with shared and new ' + (wish ? 'Wishlist' : 'collection') + ' rows', async t => {
    const {c, vault, plain, write, reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) c.storage.setItem(WISH, JSON.stringify([wanted]));
    await vault.enableEncryption(PASS);
    reopen();
    write(wish ? [wanted, {...wanted, id:'new', model:'New'}] :
      {...plain, watches:[c.watch, {...c.watch, id:'new', model:'New'}]}, key);
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length, 0);
    const limit = usage();
    c.storage.failOn = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    await vault.unlock(PASS);
    assert.equal(vault.status().mode, 'unlocked');
    c.storage.failOn = null;
    await vault.disableEncryption(PASS);
    const rows = wish ? JSON.parse(c.storage.getItem(WISH)) : c.db.load().watches;
    assert.deepEqual(rows.map(row => row.model).sort(), ['Digital','New']);
  });
}

// The setup tab stays unlocked while another protected tab records the only
// available comparison in its own session. Neither saved copy has a marker.
round8('R19 review setup tab remains open during a lost sibling session', async t => {
  const c = await fixture(t);
  const idb = installFakeIndexedDB();
  const setup = await load('app/collection-store.js');
  const sibling = await import(pathToFileURL(path.join(root, 'app/collection-store.js')).href+'?siblingRetained19');
  class Sibling extends MemoryStorage { get length() { return this.m.size; } }
  const other = new Sibling();
  other.m = c.storage.m;
  const proto = IDBObjectStore.prototype;
  const native = Object.getOwnPropertyDescriptors(proto);
  const session = session15(t);
  await c.db.update(c.shared.vaultEdit({services:[sameDayService('Regulation', 125)]}, c.watch), c.db.load().revision);
  const plain = JSON.parse(c.storage.getItem(COLLECTION));
  setup.install(c.storage);
  t.after(() => {
    sibling._debug.reset(other);
    setup._debug.reset(c.storage);
    delete globalThis.indexedDB;
    delete globalThis.IDBObjectStore;
  });
  await setup.enableEncryption(PASS);
  Object.defineProperties(proto, native);
  sibling.install(other);
  plain.revision = 'retained';
  c.storage.m.set(COLLECTION, JSON.stringify(plain));
  const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length, 0);
  const limit = usage();
  other.failOn = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
    k.length+v.length > limit;
  idb.state.failWrites = 10;
  await sibling.unlock(PASS);
  assert.ok(session.m.has(deferred14));
  const old = new MemoryStorage();
  old.m = c.storage.m;
  old.failOn = other.failOn;
  const db = c.shared.openCollection(old);
  await db.remove(c.id, db.load().revision);
  await db.add({...item, model:'Replacement'}, db.load().revision);
  assert.deepEqual(db.load().watches.map(row => row.model), ['Replacement']);
  session.clear();
  other.failOn = null;
  idb.state.failWrites = 0;
  try { await setup.disableEncryption(PASS); }
  catch (error) { assert.match(error.message, /recovery/); }
  assert.deepEqual(db.load().watches.map(row => row.model), ['Replacement']);
});

for (const outcome of ['unrecorded rejection','rejected','landed']) {
  round8('R20-4 import only watch '+outcome,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    await db.update({...c.watch,notes:'Original'},db.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    const extra = {...source.watches[0],id:'extra',model:'ImportedOnly'};
    source.watches[0].notes = 'Imported';
    source.watches.push(extra);
    const key = c.backup.IMPORT_JOURNAL_KEY;
    let stopped;
    const set = c.storage.m.set.bind(c.storage.m);
    const hook = t.mock.method(c.storage.m,'set',(name,text)=>{
      if (name !== COLLECTION || !restoredCollection(JSON.parse(c.storage.getItem(key)))) return set(name,text);
      if (outcome === 'landed') set(name,text);
      stopped = new Map(c.storage.m);
      throw Error('Interrupted collection write');
    });
    c.onRead = async () => {
      const state = db.load();
      if (state.watches.length !== 2) return;
      c.onRead = null;
      await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
      throw Error('Interrupted verification');
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    hook.mock.restore();
    assert.ok(stopped);
    if (outcome !== 'rejected') c.storage.m = stopped;
    const journal = JSON.parse(c.storage.getItem(key));
    assert.equal(journal.entries.at(-1).kind,outcome==='rejected' ? 'edit' : 'restore');
    assert.equal(c.storage.getItem(COLLECTION),outcome==='landed' ? restoredCollection(journal).after : restoredCollection(journal).before);
    const state = db.load();
    if (outcome === 'landed') {
      assert.equal(state.watches.length,1);
      await db.restore({...state,watches:[...state.watches,extra]},'replace',state.revision);
    } else {
      assert.equal(state.watches.length,2);
      await db.update({...state.watches[0],notes:'Original'},state.revision);
    }
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    const final = db.load();
    assert.equal(final.watches[0].notes,'Original');
    assert.equal(final.watches[0].brand,'Concurrent');
    assert.deepEqual(final.watches.map(row=>row.model),outcome === 'landed' ? ['Digital','ImportedOnly'] : ['Digital']);
    assert.deepEqual(final.held,[]);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

round8('R20-9 independent notes leave the protected collection available',async t => {
  const {c,vault,plain,reopen,write} = await retained13(t);
  await vault.enableEncryption(PASS);
  reopen();
  plain.watches[0].notes = 'Saved outside';
  write();
  const retained = c.storage.m.get(COLLECTION);
  await vault.unlock(PASS);
  assert.deepEqual(c.db.load().watches,[c.watch]);
  assert.equal(c.storage.m.get(COLLECTION),retained);
  await vault.lock();
  reopen();
  await vault.unlock(PASS);
  await assert.rejects(vault.disableEncryption(PASS),/recovery/);
  assert.equal(c.storage.m.get(COLLECTION),retained);
  assert.ok(c.storage.m.has(vault.SEALED_KEY));
});

// Stop with the data write already on disk, before the first following write
// to the marker. An exception in setItem alone would still run its finally block.
for (const wish of [false,true]) for (const action of ['remove','edit','empty','verified']) {
  round8('R20 review 1 '+(wish?'Wishlist':'Collection')+' after publication, '+action,async t => {
    const {c,vault,plain,write,reload,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const second = wish ? {...wanted,id:'second',model:'Second'} :
      await addWatch(c,{...item,model:'Second'},{services:[sameDayService('Pressure test',325)]});
    if (wish) write([wanted,second],key);
    await vault.enableEncryption(PASS);
    write(wish ? [wanted] : plain,key);
    await reload();
    let disk;
    const resume = stopPublication(t,c.storage,key,action === 'verified' ? 'verified' : 'written',()=>{
      disk = new Map(c.storage.m);
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    resume();
    assert.equal(lastEntry30(disk.get(recoveryKey30)).store,key);
    assert.equal((key===WISH ? JSON.parse(disk.get(key)) : JSON.parse(disk.get(key)).watches).length,2);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m = disk;
    const current = globalThis.localStorage;
    let expected;
    try {
      globalThis.localStorage = sibling;
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(sibling);
      const rows = () => wish ? db.load() : db.load().watches;
      const remove = row => wish ? db.remove(row) : db.remove(row.id,db.load().revision);
      assert.deepEqual(rows().map(row=>row.model),['Digital','Second']);
      if (action === 'edit') {
        if (wish) await db.save({...second,target:3500},second);
        else await db.update({...second,notes:'Edited after publication'},db.load().revision);
      } else {
        await remove(second);
        if (action === 'empty') await remove(rows()[0]);
      }
      expected = rows();
      assert.equal(expected.length,action === 'empty' ? 0 : action === 'edit' ? 2 : 1);
    } finally { globalThis.localStorage = current; }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(wish ? JSON.parse(sibling.getItem(key)) : c.db.load().watches,expected);
  });
}

// A rollback has published the watch data. The first receipt either has
// not been written or the following cleanup write runs out of storage.
for (const outcome of ['recover','quota retry','bundle','encrypted','quota bundle','discard','discard then records','records while pending']) {
  round8('R20 review 2 temporary row in held, '+outcome,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    const original = JSON.parse(c.storage.getItem(COLLECTION));
    const held = [{key:'old',index:2,record:{model:'Held by owner'}}];
    c.storage.setItem(COLLECTION,JSON.stringify({...original,held}));
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches[0].notes = 'Imported';
    const key = c.backup.IMPORT_JOURNAL_KEY;
    c.onRead = async () => {
      if (db.load().watches[0].notes !== 'Imported') return;
      c.onRead = null;
      throw Error('Interrupted verification');
    };
    const quota = outcome.startsWith('quota');
    let disk;
    const stop = crashWrite15(t,c.storage,(name,value) => {
      if (name !== COLLECTION || restoredCollection(JSON.parse(c.storage.getItem(key)))?.after !== value) return false;
      disk = new Map(c.storage.m);
      return !quota;
    });
    if (quota) c.storage.failOn = name => Boolean(disk && name === COLLECTION);
    await importRecords(c,source,'replace',/recovery copy|restored/i);
    stop.mock.restore();
    c.storage.failOn = null;
    assert.ok(disk);
    if (!quota) c.storage.m = disk;
    assert.equal(db.load().watches[0].notes,c.watch.notes);
    if (outcome.startsWith('discard')) await c.backup.discardImportJournal();
    if (outcome === 'recover' || outcome === 'quota retry') await c.backup.recoverInterruptedImport(c.latestPhotos);
    if (['bundle','encrypted','quota bundle','discard then records','records while pending'].includes(outcome)) {
      const kind = outcome.includes('records') ? 'json' : outcome === 'quota bundle' ? 'bundle' : outcome;
      await c.run(kind);
      if (!c.files.length) {
        assert.match(c.text(),/wait for the import|recover|unfinished/i);
        return;
      }
      const text = await c.files.at(-1).text();
      const exported = JSON.parse(kind === 'encrypted' ? await (await load('app/crypto.mjs')).decryptBackup(text,PASS) : text);
      assert.deepEqual((exported.collection ?? exported).held,held);
    } else {
      assert.equal(c.backup.importJournalState(),'none');
      assert.deepEqual(db.load().held,held);
    }
  });
}

for (const variant of ['object','string','array','none']) {
  round8('R20 review recover damaged held field '+variant,async t => {
    const c = await fixture(t);
    mockPhotos(t);
    const before = JSON.parse(c.storage.getItem(COLLECTION));
    before.held = {object:{record:{id:'needing-recovery'}},string:'damage',array:[],none:null}[variant];
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches[0].notes = 'Import';
    source.vault_photos = {version:1,photos:{[c.id]:incomingPhoto}};
    source.vault_extras = {version:1,wear:{},serials:{[c.id]:'SN1'}};
    const original=JSON.stringify(before);
    c.storage.setItem(COLLECTION,original);

    c.storage.failOn = name => name==='mrtictoctalk:vault-extras:v1';
    await importRecords(c,source,'replace',/recovery copy|restored/i);
    c.storage.failOn = null;
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.storage.getItem(COLLECTION),original);
    assert.equal(c.photos[c.id],undefined);
    assert.equal(c.backup.importJournalState(),'none');
  });
}

for (const [label, renamed] of [['Regulation', 'Regulated'], ['Inspection', 'Inspection completed']]) {
  round8('R20 review rollback restores the original cost for ' + renamed, async t => {
    const c = await fixture(t);
    const before = [sameDayService(label, 100), sameDayService(label, 100)];
    const written = [sameDayService(label, 800), sameDayService(label, 900)];
    const added = sameDayService(label, 300);
    const live = [sameDayService(renamed, 800), written[1], added];
    const expected = [sameDayService(renamed, 100), before[1], added];
    await checkServiceRecovery(t, c, c.shared.openCollection(c.storage), before, written, live, expected, false);
  });
}

round8('R20 review a padded rename and separate cost correction preserve all three service occurrences', async t => {
  const {c, vault, plain, write, reload} = await retained13(t);
  const first = {...sameDayService('Inspection',100), nextDate:'2027-01-01'};
  const second = {...sameDayService('Inspection',200), nextDate:'2027-02-01'};
  const renamed = {...first, description:'Regulation'};
  const corrected = {...second, cost:300};
  const retained = c.shared.vaultEdit({services:[first, second]}, c.watch);
  retained.vault.services[0].description = 'Inspection ';
  const both = structuredClone(retained);
  both.vault.services.push(renamed);
  plain.watches = [both];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [retained];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history().map(row => row.cost), [100, 200, 100]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  const initial = other.load();
  await other.update(c.shared.vaultEdit({services:[renamed, second]}, initial.watches[0]), initial.revision);
  const state = other.load();
  assert.deepEqual(state.watches[0].vault.services, [renamed, second]);
  await other.update(c.shared.vaultEdit({services:[renamed, corrected]}, state.watches[0]), state.revision);
  assert.deepEqual(other.load().watches[0].vault.services, [renamed, corrected]);
  await reload();
  await vault.disableEncryption(PASS);
  assert.deepEqual(history(), [renamed, corrected, renamed]);
});

// An independent edit was visible at the first protected unlock. The old
// writer then replaces the one row it had. Refusing removal is also safe.
for (const wish of [false,true]) for (const restart of [false,true]) {
  round8('R20 review 9 replace after independent '+(wish?'Wishlist':'collection')+' edit, restart='+restart,async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted],key);
    await vault.enableEncryption(PASS);
    reopen();
    plain.watches[0].notes = 'Saved outside';
    write(wish ? [{...wanted,target:9500}] : plain,key);
    const retained = c.storage.m.get(key);
    await vault.unlock(PASS);
    assert.equal(c.storage.m.get(key),retained);
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const active = globalThis.localStorage;
    try {
      globalThis.localStorage = old;
      if (wish) {
        const db = (await load('app/wishlist.mjs')).openWishlist();
        await db.remove(db.load()[0]);
        await db.save({...wanted,model:'New'});
      } else {
        const db = c.shared.openCollection(old);
        await db.remove(c.id,db.load().revision);
        await db.add({...item,model:'New'},db.load().revision);
      }
    } finally { globalThis.localStorage = active; }
    const models = () => {
      const data = JSON.parse(old.getItem(key));
      return (wish ? data : data.watches).map(row=>row.model);
    };
    assert.deepEqual(models(),['New']);
    try {
      if (restart) { await vault.lock(); reopen(); await vault.unlock(PASS); }
      await vault.disableEncryption(PASS);
    } catch (error) { assert.match(error.message,/recovery/); }
    assert.deepEqual(models(),['New']);
  });
}

// The shared snapshot is visible at the first unlock. Space runs out while
// adopting a new row. The old writer then removes only the shared watch.
for (const wish of [false, true]) for (const restart of [false, true]) {
  round8('R20 review deletion after a full store defers ' + (wish ? 'Wishlist' : 'collection') + ', restart=' + restart, async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const service = {date:'2024-11-02',description:'Timing adjustment',cost:1425,nextDate:''};
    const first = wish ? {...wanted,id:'retained-original',model:'Original'} :
      c.shared.vaultEdit({services:[service]},c.watch);
    if (wish) write([first],key);
    else { plain.watches = [first]; write(); }
    await vault.enableEncryption(PASS);
    reopen();
    const extra = {...(wish ? wanted : c.watch),id:'retained-extra',model:'Extra'};
    write(wish ? [first,extra] : {...plain,watches:[first,extra]},key);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    const limit = usage();
    c.storage.failOn = sibling.failOn = (k,v) => usage() -
      (sibling.m.has(k) ? k.length+sibling.m.get(k).length : 0) + k.length+v.length > limit;
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    const current = globalThis.localStorage;
    try {
      globalThis.localStorage = sibling;
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(sibling);
      const rows = () => wish ? db.load() : db.load().watches;
      assert.deepEqual(rows().map(row=>row.id),[first.id,extra.id]);
      if (wish) await db.remove(rows()[0]);
      else await db.remove(first.id,db.load().revision);
      assert.deepEqual(rows(),[extra]);
    } finally { globalThis.localStorage = current; }
    c.storage.failOn = sibling.failOn = null;
    try {
      if (restart) { reopen(); await vault.unlock(PASS); }
      await vault.disableEncryption(PASS);
    } catch (error) { assert.match(error.message,/recovery/); }
    const result = JSON.parse(sibling.getItem(key));
    assert.deepEqual((wish ? result : result.watches).map(row=>row.id),[extra.id]);
  });
}

// The old writer saves a field on the shared watch after an addition fails
// to fit in the envelope. A normal lock and unlock must preserve that edit.
for (const wish of [false, true]) {
  round8('R20 review older writer edits ' + (wish ? 'target' : 'service history') + ' after a deferred addition', async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted],key);
    await vault.enableEncryption(PASS);
    reopen();
    const extra = {...(wish ? wanted : c.watch),id:'retained-extra',model:'Extra'};
    write(wish ? [wanted,extra] : {...plain,watches:[c.watch,extra]},key);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    const limit = usage();
    c.storage.failOn = (k,v) => usage() -
      (sibling.m.has(k) ? k.length+sibling.m.get(k).length : 0) + k.length+v.length > limit;
    await vault.unlock(PASS);
    c.storage.failOn = null;
    const current = globalThis.localStorage;
    const service = {date:'2024-05-31',description:'Pressure test',cost:1750,nextDate:''};
    try {
      globalThis.localStorage = sibling;
      if (wish) {
        const db = (await load('app/wishlist.mjs')).openWishlist();
        await db.save({...wanted,target:48900},db.load()[0]);
        assert.equal(db.load()[0].target,48900);
      } else {
        const db = c.shared.openCollection(sibling);
        await db.update(c.shared.vaultEdit({services:[service]},db.load().watches[0]),db.load().revision);
        assert.deepEqual(db.load().watches[0].vault.services,[service]);
      }
    } finally { globalThis.localStorage = current; }
    await vault.lock();
    reopen();
    try {
      await vault.unlock(PASS);
      await vault.disableEncryption(PASS);
    } catch (error) { assert.match(error.message,/recovery/); }
    const result = JSON.parse(sibling.getItem(key));
    if (wish) assert.equal(result.find(row=>row.id===wanted.id).target,48900);
    else assert.deepEqual(result.watches.find(row=>row.id===c.id).vault?.services,[service]);
  });
}

// No record in the protected store has changed since setup. The other tab
// restores the same row, then saves an independent edit before the first lock.
for (const wish of [false,true]) {
  round8('R20 review explicit first lock before separate ' + (wish ? 'Wishlist target' : 'service') + ' is observed', async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const service = {date:'2025-09-28',description:'Movement clean',cost:8375,nextDate:''};
    if (wish) write([wanted],WISH);
    await vault.enableEncryption(PASS);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const current = globalThis.localStorage;
    try {
      globalThis.localStorage = sibling;
      if (wish) {
        const db = (await load('app/wishlist.mjs')).openWishlist();
        await db.merge([wanted]);
        await db.save({...wanted,target:16450},db.load()[0]);
        assert.equal(db.load()[0].target,16450);
      } else {
        const db = c.shared.openCollection(sibling);
        await db.restore(plain,'merge',db.load().revision);
        await db.update(c.shared.vaultEdit({services:[service]},db.load().watches[0]),db.load().revision);
        assert.deepEqual(db.load().watches[0].vault.services,[service]);
      }
    } finally { globalThis.localStorage = current; }
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); }
    const result = JSON.parse(sibling.getItem(key));
    if (wish) assert.equal(result[0].target,16450);
    else assert.deepEqual(result.watches[0].vault?.services,[service]);
  });
}

for (const scenario of ['missing','corrupt','discard corrupt']) {
  round8('R21-3 orphan receipt cleanup '+scenario,async t => {
    const c = await fixture(t);
    const key = c.backup.IMPORT_JOURNAL_KEY;
    const owner = {key:'legacy',rollback:'owner value',record:{model:'Original'}};
    const original = {...JSON.parse(c.storage.getItem(COLLECTION)),held:[owner]};
    const tagged = {...original,held:[owner,{rollback:'temporary'}]};
    c.storage.setItem(COLLECTION,JSON.stringify(tagged));
    if (scenario !== 'missing') c.storage.setItem(key,'{bad');
    assert.deepEqual((await c.backup.buildBundle(c)).collection.held,[owner]);
    assert.equal(c.storage.getItem(COLLECTION),JSON.stringify(tagged));
    if (scenario === 'missing') await c.backup.cleanupOrphanPhotoCopies();
    else if (scenario === 'discard corrupt') await c.backup.discardImportJournal();
    else await assert.rejects(c.backup.recoverInterruptedImport(c.latestPhotos),/damaged/);
    assert.equal(c.backup.importJournalState(),scenario === 'corrupt' ? 'corrupt' : 'none');
    assert.deepEqual(JSON.parse(c.storage.getItem(COLLECTION)),original);
  });
}

// Stop before the destination write. Freeze both stores so a catch block
// in the dying tab cannot create a rejection record after the snapshot.
for (const wish of [false,true]) for (const action of ['add','merge','add and remove','rejection recorded']) {
  round8('R21 review vacant before write '+(wish?'Wishlist':'collection')+', '+action,async t => {
    const {c,vault,plain,write,idb,reload,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const service = sameDayService('Pressure test',325);
    if (wish) write([wanted,{...wanted,id:'second',model:'Second'}],key);
    else await addWatch(c,{...item,model:'Second'},{services:[service]});
    await vault.enableEncryption(PASS);
    write(wish ? [wanted] : plain,key);
    await reload();
    let disk, photos;
    c.storage.failOn = name => {
      if (disk) return action === 'rejection recorded' && (name === recoveryKey30 || name === key);
      if (name !== key) return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    };
    await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/);
    c.storage.failOn = null;
    assert.ok(!disk.has(key));
    const intent = lastEntry30(disk.get(recoveryKey30));
    assert.equal(intent.store,key);
    assert.equal(intent.kind,'disable');
    assert.equal(disk.get(key),undefined);
    if (action === 'rejection recorded') {
      disk = new Map(c.storage.m);
      assert.ok(!disk.has(key));
    } else {
      idb.records.clear();
      for (const [id,value] of photos) idb.records.set(id,value);
    }
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m = disk;
    const current = globalThis.localStorage;
    try {
      globalThis.localStorage = sibling;
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(sibling);
      const rows = () => wish ? db.load() : db.load().watches;
      assert.deepEqual(rows(),[]);
      if (action === 'merge') {
        if (wish) await db.merge([wanted]);
        else await db.restore(plain,'merge',db.load().revision);
      } else {
        if (wish) await db.save({...wanted,model:'Third'});
        else await db.add({...item,model:'Third'},db.load().revision);
        if (action === 'add and remove') {
          if (wish) await db.remove(rows()[0]);
          else await db.remove(rows()[0].id,db.load().revision);
        }
      }
      assert.deepEqual(rows().map(row=>row.model),action==='merge'?['Digital']:action==='add and remove'?[]:['Third']);
    } finally { globalThis.localStorage = current; }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    const rows = wish ? JSON.parse(sibling.getItem(key)) : c.db.load().watches;
    const extra = action === 'merge' || action === 'add and remove' ? [] : ['Third'];
    assert.deepEqual(rows.map(row=>row.model).sort(),['Digital','Second',...extra]);
    if (!wish) assert.deepEqual(rows.find(row=>row.model==='Second').vault.services,[service]);
  });
}

for (const variant of ['object','string','array']) {
  round8('R21 review damaged held with edit before rollback retry, '+variant,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    mockPhotos(t);
    const before = JSON.parse(c.storage.getItem(COLLECTION));
    before.held = {object:{record:{id:'needing-recovery'}},string:'damage',array:[]}[variant];
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches[0].notes = 'Import';
    source.vault_photos = {version:1,photos:{[c.id]:incomingPhoto}};
    source.vault_extras = {version:1,wear:{},serials:{[c.id]:'SN1'}};
    c.storage.setItem(COLLECTION,JSON.stringify(before));

    let quota = false;
    c.storage.failOn = name => {
      if (name === 'mrtictoctalk:vault-extras:v1') quota = true;
      return quota && (name === 'mrtictoctalk:vault-extras:v1' || name === COLLECTION);
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    c.storage.failOn = null;
    assert.equal(c.backup.importJournalState(),'active');
    assert.equal(c.photos[c.id],incomingPhoto);
    const state = db.load();
    assert.equal(state.watches[0].notes,'Import');
    await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.equal(c.photos[c.id],undefined);
    const after = JSON.parse(c.storage.getItem(COLLECTION));
    assert.equal(after.watches[0].notes,before.watches[0].notes);
    assert.equal(after.watches[0].brand,'Concurrent');
    if (variant !== 'array') assert.ok(JSON.stringify(after.held).includes(variant === 'object' ? 'needing-recovery' : 'damage'));
  });
}

for (const action of ['delete restored watch', 're-add service', 're-edit notes']) {
  round8('R21 review interrupted discard after rollback, '+action,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    const check = {date:'2024-04-06',description:'Timing check',cost:950,nextDate:''};
    const crown = {date:'2025-08-14',description:'Crown',cost:4375,nextDate:''};
    const original = c.shared.vaultEdit({services:[check],notes:'Original'},c.watch);
    await db.update(original,db.load().revision);
    const second = action === 'delete restored watch' && await addWatch(c,{...item,model:'Second'},{services:[crown]});
    const source = (await c.backup.buildBundle(c)).collection;
    const imported = c.shared.vaultEdit({services:second ? [check] : [check,crown],notes:'Imported'},original);
    source.watches = [imported];
    const key = c.backup.IMPORT_JOURNAL_KEY;
    c.onRead = async () => {
      const state = db.load();
      if (state.watches.length !== 1 || state.watches[0].notes !== 'Imported') return;
      c.onRead = null;
      await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
      throw Error('Verification interrupted');
    };
    let disk;
    const stop = crashWrite15(t,c.storage,(name,value)=>{
      if (name !== COLLECTION || restoredCollection(JSON.parse(c.storage.getItem(key)))?.after !== value) return false;
      disk = new Map(c.storage.m);
      return true;
    });
    await importRecords(c,source,'replace',/recovery copy/i);
    stop.mock.restore();
    assert.ok(disk);
    c.storage.m = disk;
    // The hook stops immediately after the exact restore bytes land.
    // The discarded input must be gone, including the imported note.
    const restore = restoredCollection(JSON.parse(c.storage.getItem(key)));
    assert.notEqual(restore.before,c.storage.getItem(COLLECTION));
    assert.equal(restore.after,c.storage.getItem(COLLECTION));
    const state = db.load();
    assert.equal(state.watches[0].notes,'Original');
    assert.deepEqual(state.watches[0].vault.services,[check]);
    assert.equal(state.watches[0].brand,'Concurrent');
    if (second) await db.remove(second.id,state.revision);
    else await db.update(c.shared.vaultEdit(action === 're-edit notes' ? {notes:'Imported'} :
      {services:[check,crown]},state.watches[0]),state.revision);
    const expected = db.load().watches;
    const remove = c.storage.removeItem.bind(c.storage);
    const pause = t.mock.method(c.storage,'removeItem',name=>{
      if (name === key) throw Error('Stop before journal removal');
      return remove(name);
    });
    await assert.rejects(c.backup.discardImportJournal(),/Stop before journal removal/);
    pause.mock.restore();
    assert.equal(c.backup.importJournalState(),'active');
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(db.load().watches,expected);
  });
}

round8('R21 review retained next date and cost edits keep three services sharing a follow-up', async t => {
  const {c, vault, plain, write, reload} = await retained13(t);
  const first = {...sameDayService('Inspection',100), nextDate:'2027-01-01'};
  const second = {...sameDayService('Polish',200), nextDate:'2027-01-01'};
  const rescheduled = {...first, nextDate:'2027-02-01'};
  const corrected = {...second, cost:100};
  const retained = c.shared.vaultEdit({services:[first, second]}, c.watch);
  const both = structuredClone(retained);
  both.vault.services.push(rescheduled);
  plain.watches = [both];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [retained];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(), [first, second, rescheduled]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  const initial = other.load();
  await other.update(c.shared.vaultEdit({services:[rescheduled, second]}, initial.watches[0]), initial.revision);
  const state = other.load();
  assert.deepEqual(state.watches[0].vault.services, [rescheduled, second]);
  await other.update(c.shared.vaultEdit({services:[rescheduled, corrected]}, state.watches[0]), state.revision);
  assert.deepEqual(other.load().watches[0].vault.services, [rescheduled, corrected]);
  await reload();
  await vault.disableEncryption(PASS);
  assert.deepEqual(history(), [rescheduled, corrected, rescheduled]);
});

round8('R21 review a new Bezel insert keeps its cost after correcting a Bezel entry', async t => {
  const c = await fixture(t);
  const before = [sameDayService('Bezel',100), sameDayService('Bezel',100)];
  const written = [sameDayService('Bezel',900), sameDayService('Bezel',800)];
  const corrected = sameDayService('Bezel',300);
  const extra = sameDayService('Bezel insert',800);
  const db = c.shared.openCollection(c.storage);
  await db.update(c.shared.vaultEdit({services:before}, c.watch), db.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written}, c.watch)];
  c.onRead = async () => {
    const state = db.load();
    if (!require('node:util').isDeepStrictEqual(state.watches[0].vault.services, written)) return;
    c.onRead = null;
    await db.update(c.shared.vaultEdit({services:[written[0], corrected]}, state.watches[0]), state.revision);
    const edited = db.load();
    assert.deepEqual(edited.watches[0].vault.services, [written[0], corrected]);
    const services = [...edited.watches[0].vault.services, extra];
    await db.update(c.shared.vaultEdit({services}, edited.watches[0]), edited.revision);
    assert.deepEqual(db.load().watches[0].vault.services, [written[0], corrected, extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c, source, 'replace', /restored|kept|put back/i);
  assert.equal(c.onRead, null);
  assert.equal(c.backup.importJournalState(), 'none');
  assert.deepEqual(db.load().watches[0].vault.services, [before[0], corrected, extra]);
});

// The pending independent edit still belongs to the original row. Adding
// another watch should preserve that edit or require explicit recovery.
for (const wish of [false,true]) for (const restart of [false,true]) {
  round8('R21 review independent '+(wish?'target':'notes')+' then addition, restart='+restart,async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted],key);
    await vault.enableEncryption(PASS);
    reopen();
    plain.watches[0].notes = 'Saved outside';
    write(wish ? [{...wanted,target:9500}] : plain,key);
    const retained = c.storage.m.get(key);
    await vault.unlock(PASS);
    assert.equal(c.storage.m.get(key),retained);
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const active = globalThis.localStorage;
    try {
      globalThis.localStorage = old;
      if (wish) {
        const db = (await load('app/wishlist.mjs')).openWishlist();
        await db.save({...wanted,model:'New'});
      } else {
        const db = c.shared.openCollection(old);
        await db.add({...item,model:'New'},db.load().revision);
      }
    } finally { globalThis.localStorage = active; }
    const check = () => {
      const data = JSON.parse(old.getItem(key));
      const rows = wish ? data : data.watches;
      assert.deepEqual(rows.map(row=>row.model).sort(),['Digital','New']);
      const row = rows.find(row=>row.id===(wish?wanted.id:c.id));
      if (wish) assert.equal(row.target,9500);
      else assert.equal(row.notes,'Saved outside');
    };
    check();
    try {
      if (restart) { await vault.lock(); reopen(); await vault.unlock(PASS); }
      await vault.disableEncryption(PASS);
    } catch (error) { assert.match(error.message,/recovery/); }
    check();
  });
}

// The deferred addition has not changed. The owner reloads before quota
// clears and should still be able to open the same protected records.
for (const wish of [false,true]) {
  round8('R21 review repeat unlock at capacity after deferred '+(wish?'Wishlist':'collection')+' addition',async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted],key);
    await vault.enableEncryption(PASS);
    reopen();
    write(wish ? [wanted,{...wanted,id:'new',model:'New'}] :
      {...plain,watches:[c.watch,{...c.watch,id:'new',model:'New'}]},key);
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    const limit = usage();
    c.storage.failOn = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    reopen();
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    c.storage.failOn = null;
    await vault.disableEncryption(PASS);
    const rows = wish ? JSON.parse(c.storage.getItem(WISH)) : c.db.load().watches;
    assert.deepEqual(rows.map(row=>row.model).sort(),['Digital','New']);
  });
}

// The other tab updates an existing service on the original watch before
// the first lock. The corrected occurrence must survive intact.
for (const action of ['cost','rename']) {
  round8('R21 review explicit first lock after service '+action+' correction',async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const before = sameDayService('Inspection',1200);
    const after = action==='cost' ? {...before,cost:1375} : {...before,description:'Final inspection'};
    plain.watches = [c.shared.vaultEdit({services:[before]},c.watch)];
    write();
    await vault.enableEncryption(PASS);
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const db = c.shared.openCollection(old);
    await db.restore(plain,'merge',db.load().revision);
    const row = db.load().watches[0];
    assert.deepEqual(row.vault.services,[before]);
    await db.update(c.shared.vaultEdit({services:[after]},row),db.load().revision);
    assert.deepEqual(db.load().watches[0].vault.services,[after]);
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); }
    assert.deepEqual(db.load().watches[0].vault.services,[after]);
  });
}

// A sibling restores an older copy of the same watch from before protected
// metadata was present. Only the notes were edited before the first lock.
for (const field of ['expenses','warranty','held']) {
  round8('R21 review explicit first lock with protected-only '+field+' and older notes',async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const previous = structuredClone(plain);
    const row = c.shared.vaultEdit({warrantyDate:field==='warranty'?'2028-01-20':''},c.watch);
    if (field==='expenses') row.vault.legacyExpenses = 4567;
    if (field==='held') plain.held = [{key:'old',index:1,record:{id:'held',model:'Original'}}];
    plain.watches = [row];
    write();
    const protectedValue = db => {
      const state = db.load();
      return field==='held' ? state.held : field==='expenses' ?
        state.watches[0].vault?.legacyExpenses : state.watches[0].vault?.warrantyDate;
    };
    const expected = protectedValue(c.db);
    assert.deepEqual(expected,field==='held' ? plain.held : field==='expenses' ? 4567 : '2028-01-20');
    await vault.enableEncryption(PASS);
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const db = c.shared.openCollection(old);
    await db.restore(previous,'merge',db.load().revision);
    await db.update(c.shared.vaultEdit({notes:'Saved in another tab'},db.load().watches[0]),db.load().revision);
    assert.equal(db.load().watches[0].notes,'Saved in another tab');
    assert.deepEqual(protectedValue(c.db),expected);
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(protectedValue(c.db),expected);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(protectedValue(db),expected);
  });
}

// At capacity, only the watch is shared. A held record was never visible
// to the writer that added New and its absence is not a deletion.
for (const restart of [false,true]) {
  round8('R21 review deferred addition keeps protected-only held, restart='+restart,async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const held = [{key:'old',index:1,record:{id:'held',model:'Original'}}];
    write({...plain,held});
    assert.deepEqual(c.db.load().held,held);
    await vault.enableEncryption(PASS);
    reopen();
    write({...plain,watches:[c.watch,{...c.watch,id:'new',model:'New'}]});
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    const limit = usage();
    c.storage.failOn = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().held,held);
    c.storage.failOn = null;
    if (restart) { reopen(); await vault.unlock(PASS); }
    assert.deepEqual(c.db.load().held,held);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(c.db.load().watches.map(row=>row.model).sort(),['Digital','New']);
    assert.deepEqual(c.db.load().held,held);
  });
}

// Round 20 could export a pending receipt or include it in a recovery copy.
for (const scenario of ['records','Full Vault','orphan','discard','recover','recovery import']) {
  round8('R21 review legacy receipt '+scenario,async t => {
    const c = await fixture(t), key = c.backup.IMPORT_JOURNAL_KEY;
    const recovery = 'mrtictoctalk:app-before-replace:v1';
    const held = {key:'owner',index:2,record:{model:'Old'}};
    const token = crypto.randomUUID();
    const owner = {...JSON.parse(c.storage.getItem(COLLECTION)),held:[held]};
    c.storage.setItem(COLLECTION,JSON.stringify(owner));
    const source = await c.backup.buildBundle(c);
    const tagged = {...source.collection,held:[held,{rollback:token}]};
    if (scenario === 'records' || scenario === 'Full Vault') source.collection = tagged;
    else source.recovery_copy = JSON.stringify(tagged);
    source.counts = c.backup.countBundle(source);
    if (scenario === 'records' || scenario === 'Full Vault' || scenario === 'recovery import') {
      c.storage.clear();
      if (scenario === 'records') await importRecords(c,tagged,'replace');
      else {
        const blank = await c.backup.buildBundle(c);
        assert.equal((await c.backup.restoreVerifiedBundle(source,blank,c)).status,'PASS');
      }
    } else {
      c.storage.setItem(recovery,source.recovery_copy);
      if (scenario === 'discard') {
        c.storage.setItem(key,'{bad');
        await c.backup.discardImportJournal();
      } else if (scenario === 'recover') await c.backup.recoverInterruptedImport(c.latestPhotos);
      else await c.backup.cleanupOrphanPhotoCopies();
    }
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(c.db.load().watches,[c.watch]);
    if (scenario === 'Full Vault') return;
    for (const kind of ['json','bundle','encrypted']) {
      const count = c.files.length;
      await c.run(kind);
      assert.equal(c.files.length,count+1);
      let text = await c.files.at(-1).text();
      if (kind === 'encrypted') text = await (await load('app/crypto.mjs')).decryptBackup(text,PASS);
      assert.ok(!text.includes(token));
    }
    if (source.recovery_copy) {
      const count = c.files.length;
      await c.get('recovery').clickHandler();
      assert.equal(c.files.length,count+1);
      assert.deepEqual(JSON.parse(await c.files.at(-1).text()).held,[held]);
      assert.deepEqual(JSON.parse(c.storage.getItem(recovery)).held,[held]);
    }
    assert.deepEqual(c.db.load().held,[held]);
  });
}

for (const count of [2,3]) {
  round8('R22-4 legacy held count '+count+' preserves owner rollback property and verifies totals',async t => {
    const c = await fixture(t);
    const source = await c.backup.buildBundle(c);
    const owner = {key:'legacy',rollback:'owner value',record:{model:'Original'}};
    source.collection.held = [owner,{rollback:crypto.randomUUID()}];
    source.counts.held_records = count;
    c.storage.clear();
    const blank = await c.backup.buildBundle(c);
    const restore = () => c.backup.restoreVerifiedBundle(source,blank,c);
    if (count === 2) {
      assert.equal((await restore()).status,'PASS');
      assert.deepEqual(c.db.load().held,[owner]);
    } else {
      await assert.rejects(restore,/did not match/);
      assert.deepEqual(c.db.load().watches,[]);
    }
  });
}

// Freeze both stores at the same instant. Throwing alone lets the dying tab
// finish its finally/catch blocks, including the independent IndexedDB write.
for (const wish of [false,true]) for (const [source,action] of [
  ['partial','remove'],['partial','edit'],['partial','empty'],['partial','replace'],
  ['absent','remove'],['absent','edit'],['partial','verified'],['partial','caught']
]) {
  round8('R22 review published '+(wish?'Wishlist':'collection')+' with '+source+' input, '+action,async t => {
    const {c,vault,plain,write,idb,reload,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const second = wish ? {...wanted,id:'second',model:'Second'} :
      await addWatch(c,{...item,model:'Second'},{services:[sameDayService('Pressure test',325)]});
    if (wish) write([wanted,second],key);
    await vault.enableEncryption(PASS);
    if (source === 'partial') {
      write(wish ? [wanted] : plain,key);
      await reload();
    }
    let disk, photos;
    const resume = stopPublication(t,c.storage,key,action === 'verified' ? 'verified' : 'written',()=>{
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    resume();
    assert.equal(lastEntry30(disk.get(recoveryKey30)).store,key);
    assert.equal((key===WISH ? JSON.parse(disk.get(key)) : JSON.parse(disk.get(key)).watches).length,2);
    if (action !== 'caught') {
      idb.records.clear();
      for (const [id,row] of photos) idb.records.set(id,row);
    }
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m = disk;
    const current = globalThis.localStorage;
    let expected;
    try {
      globalThis.localStorage = sibling;
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(sibling);
      const rows = () => wish ? db.load() : db.load().watches;
      const remove = row => wish ? db.remove(row) : db.remove(row.id,db.load().revision);
      assert.deepEqual(rows().map(row=>row.model),['Digital','Second']);
      if (action === 'edit') {
        if (wish) await db.save({...second,target:3500},second);
        else await db.update({...second,notes:'Saved after publication'},db.load().revision);
      } else {
        await remove(second);
        if (action === 'empty' || action === 'replace') await remove(rows()[0]);
        if (action === 'replace') {
          if (wish) await db.save({...wanted,model:'Third'});
          else await db.add({...item,model:'Third'},db.load().revision);
        }
      }
      expected = rows();
      assert.equal(expected.length,action === 'empty' ? 0 : action === 'edit' ? 2 : 1);
    } finally { globalThis.localStorage = current; }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(wish ? JSON.parse(sibling.getItem(key)) : c.db.load().watches,expected);
  });
}

// A second writer merges a held record while the first rollback is blocked.
// Restoring a damaged original must never throw away the new recovery data.
for (const [variant,action] of [
  ['object','merge'],['string','merge'],['null','merge'],['array','merge'],
  ['null','addition'],['array','addition']
]) {
  round8('R22 review damaged held plus concurrent '+action+', '+variant,async t => {
    const c = await fixture(t), db = c.shared.openCollection(c.storage);
    mockPhotos(t);
    const before = JSON.parse(c.storage.getItem(COLLECTION));
    before.held = {object:{record:{id:'needing-recovery'}},string:'damage',null:null,array:[]}[variant];
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches[0].notes = 'Import';
    source.vault_photos = {version:1,photos:{[c.id]:incomingPhoto}};
    source.vault_extras = {version:1,wear:{},serials:{[c.id]:'SN1'}};
    c.storage.setItem(COLLECTION,JSON.stringify(before));
    let quota = false;
    c.storage.failOn = name => {
      if (name === 'mrtictoctalk:vault-extras:v1') quota = true;
      return quota && (name === 'mrtictoctalk:vault-extras:v1' || name === COLLECTION);
    };
    await importRecords(c,source,'replace',/recovery copy/i);
    c.storage.failOn = null;
    assert.equal(c.backup.importJournalState(),'active');
    const held = {key:'old',index:7,record:{id:'other-owner',model:'Later held watch'}};
    const state = db.load();
    assert.equal(state.watches[0].notes,'Import');
    if (action === 'addition') {
      await db.add({...item,model:'Later watch'},state.revision);
      assert.deepEqual(db.load().watches.map(row=>row.model),['Digital','Later watch']);
    } else {
      await db.restore({watches:[],conflicts:[],held:[held],backed_up_on:''},'merge',state.revision);
      assert.ok(db.load().held.some(row=>row.record?.id===held.record.id));
    }
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.equal(c.photos[c.id],undefined);
    const after = JSON.parse(c.storage.getItem(COLLECTION));
    assert.equal(after.watches[0].notes,before.watches[0].notes);
    if (variant === 'object' || variant === 'string') assert.ok(JSON.stringify(after.held).includes(variant === 'object' ? 'needing-recovery' : 'damage'));
    if (action === 'addition') {
      assert.deepEqual(db.load().watches.map(row=>row.model),['Digital','Later watch']);
    } else {
      assert.ok(JSON.stringify(after.held).includes('Later held watch'));
    }
  });
}

// An earlier release could capture stale receipts in the original data
// and recovery copy of an active import journal.
for (const where of ['collection','recovery copy']) {
  round8('R22 review legacy receipt restored by active journal, '+where,async t => {
    const c = await fixture(t);
    const recovery = 'mrtictoctalk:app-before-replace:v1';
    const owner = {key:'legacy',rollback:'owner value',record:{model:'Original'}};
    const held = [owner,{rollback:crypto.randomUUID()}];
    const original = JSON.parse(c.storage.getItem(COLLECTION));
    const backup = (await c.backup.buildBundle(c)).collection;
    c.storage.setItem(COLLECTION,JSON.stringify({...original,held:where==='collection' ? held : [owner]}));
    c.storage.setItem(recovery,JSON.stringify({...backup,held:where==='collection' ? [owner] : held}));
    const journal = await c.backup.captureVaultSnapshot(c.latestPhotos);
    const state = c.db.load();
    await c.db.update({...state.watches[0],notes:'Imported'},state.revision);
    c.storage.setItem(recovery,JSON.stringify(backup));
    for (const key of [COLLECTION,recovery]) {
      (await load('app/recovery-journal.mjs')).appendEntry(journal.entries,journal.operation,'import',key,journal.keys[key],c.storage.getItem(key));
    }
    c.storage.setItem(c.backup.IMPORT_JOURNAL_KEY,JSON.stringify(journal));
    assert.equal(c.backup.importJournalState(),'active');
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(c.db.load().watches,[c.watch]);
    assert.deepEqual(c.db.load().held,[owner]);
    assert.deepEqual(JSON.parse(c.storage.getItem(recovery)).held,[owner]);
  });
}

round8('R22 review rename followed by rescheduling another service keeps all three occurrences', async t => {
  const {c, vault, plain, write, reload} = await retained13(t);
  const first = {...sameDayService('Inspection',100), nextDate:'2027-01-01'};
  const second = {...sameDayService('Inspection',200), nextDate:'2027-02-01'};
  const renamed = {...first, description:'Regulation'};
  const rescheduled = {...second, nextDate:'2027-03-01'};
  const retained = c.shared.vaultEdit({services:[first,second]},c.watch);
  const both = structuredClone(retained);
  both.vault.services.push(renamed);
  plain.watches = [both];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [retained];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(),[first,second,renamed]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  const initial = other.load();
  await other.update(c.shared.vaultEdit({services:[renamed,second]},initial.watches[0]),initial.revision);
  const state = other.load();
  assert.deepEqual(state.watches[0].vault.services,[renamed,second]);
  await other.update(c.shared.vaultEdit({services:[renamed,rescheduled]},state.watches[0]),state.revision);
  assert.deepEqual(other.load().watches[0].vault.services,[renamed,rescheduled]);
  await reload();
  await vault.disableEncryption(PASS);
  const saved = history();
  assert.equal(saved.length,3);
  assert.deepEqual(saved.filter(row => row.description==='Regulation'),[renamed,renamed]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection'),[rescheduled]);
});

round8('R22 review a renamed Inspection and separate addition preserve each cost during rollback', async t => {
  const c = await fixture(t), db = c.shared.openCollection(c.storage);
  const before = [sameDayService('Inspection',100),sameDayService('Inspection',100)];
  const written = [sameDayService('Inspection',800),sameDayService('Inspection',900)];
  const renamed = sameDayService('Inspection completed by watchmaker',800);
  const extra = sameDayService('Inspection',300);
  await db.update(c.shared.vaultEdit({services:before},c.watch),db.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    const state = db.load();
    if (!require('node:util').isDeepStrictEqual(state.watches[0].vault.services,written)) return;
    c.onRead = null;
    await db.update(c.shared.vaultEdit({services:[renamed,written[1]]},state.watches[0]),state.revision);
    const edited = db.load();
    assert.deepEqual(edited.watches[0].vault.services,[renamed,written[1]]);
    const services = [...edited.watches[0].vault.services,extra];
    await db.update(c.shared.vaultEdit({services},edited.watches[0]),edited.revision);
    assert.deepEqual(db.load().watches[0].vault.services,[renamed,written[1],extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',/restored|kept|put back/i);
  assert.equal(c.onRead,null);
  assert.equal(c.backup.importJournalState(),'none');
  const saved = db.load().watches[0].vault.services;
  assert.deepEqual(saved.filter(row => row.description===renamed.description),[{...renamed,cost:100}]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection').sort((a,b) => a.cost-b.cost),[before[1],extra]);
  assert.equal(saved.length,3);
});

// A different tab restored an older version of the same watch and changed
// only its notes. Adding another watch cannot erase the protected metadata.
for (const field of ['service','expenses','warranty']) for (const restart of [false,true]) {
  round8('R22 review independent notes and addition keep protected '+field+', restart='+restart,async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const older = structuredClone(plain);
    const service = sameDayService('Inspection',1200);
    const row = c.shared.vaultEdit({services:field==='service' ? [service] : [],
      warrantyDate:field==='warranty' ? '2028-01-20' : ''},c.watch);
    if (field==='expenses') row.vault.legacyExpenses = 4567;
    plain.watches = [row];
    write();
    const value = db => {
      const record = db.load().watches.find(watch=>watch.id===c.id);
      return field==='service' ? record.vault?.services : field==='expenses' ?
        record.vault?.legacyExpenses : record.vault?.warrantyDate;
    };
    const expected = value(c.db);
    assert.deepEqual(expected,field==='service' ? [service] : field==='expenses' ? 4567 : '2028-01-20');
    await vault.enableEncryption(PASS);
    reopen();
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const db = c.shared.openCollection(old);
    await db.restore(older,'merge',db.load().revision);
    await db.update(c.shared.vaultEdit({notes:'Older tab edit'},db.load().watches[0]),db.load().revision);
    assert.equal(db.load().watches[0].notes,'Older tab edit');
    await vault.unlock(PASS);
    assert.deepEqual(value(c.db),expected);
    await db.add({...item,model:'Second'},db.load().revision);
    if (restart) {
      await vault.lock();
      reopen();
      await vault.unlock(PASS);
      assert.deepEqual(value(c.db),expected);
    }
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(db.load().watches.map(watch=>watch.model),['Digital','Second']);
    assert.deepEqual(value(db),expected);
  });
}

// Equal service counts can be unrelated jobs. The older tab never saw the
// protected service and only added one on a different day before first lock.
for (const siblingCount of [1,2]) {
  round8('R22 review explicit first lock after '+siblingCount+' unrelated job(s)',async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const older = structuredClone(plain);
    const inspection = {date:'2025-02-01',description:'Inspection',cost:1200,nextDate:''};
    const additional = [
      {date:'2025-06-03',description:'Pressure test',cost:1375,nextDate:''},
      {date:'2025-10-15',description:'New strap',cost:2000,nextDate:''}
    ].slice(0,siblingCount);
    plain.watches = [c.shared.vaultEdit({services:[inspection]},c.watch)];
    write();
    await vault.enableEncryption(PASS);
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const db = c.shared.openCollection(old);
    await db.restore(older,'merge',db.load().revision);
    assert.deepEqual(db.load().watches[0].vault?.services ?? [],[]);
    await db.update(c.shared.vaultEdit({services:additional},db.load().watches[0]),db.load().revision);
    const history = db => db.load().watches[0].vault.services;
    assert.deepEqual(history(db),additional);
    assert.deepEqual(history(c.db),[inspection]);
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(history(c.db).filter(row=>row.date===inspection.date),[inspection]);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(history(db).filter(row=>row.date===inspection.date),[inspection]);
  });
}

// The held record exists on both sides, with differing notes. A subsequent
// retained edit must survive deferral or require explicit recovery.
for (const restart of [false,true]) {
  round8('R22 review deferred addition with differing held record, restart='+restart,async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const held = {key:'old',index:1,record:{id:'held',model:'Original',notes:'Before deferral'}};
    const protectedHeld = structuredClone(held);
    protectedHeld.record.notes = 'Protected';
    write({...plain,held:[protectedHeld]});
    assert.deepEqual(c.db.load().held,[protectedHeld]);
    await vault.enableEncryption(PASS);
    reopen();
    plain.held = [held];
    plain.watches.push({...c.watch,id:'new',model:'New'});
    write();
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    const limit = usage();
    c.storage.failOn = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().held,[protectedHeld]);
    c.storage.failOn = null;
    held.record.notes = 'Updated after deferral';
    write();
    if (restart) { reopen(); await vault.unlock(PASS); }
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(c.db.load().watches.map(row=>row.model).sort(),['Digital','New']);
    assert.equal(c.db.load().held[0].record.notes,held.record.notes);
  });
}

// A retained writer changes only the new addition without increasing
// storage use. All previously protected rows are still identical.
for (const wish of [false,true]) {
  round8('R22 review repeat unlock after same-size deferred '+(wish?'Wishlist':'collection')+' addition edit',async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    if (wish) write([wanted],WISH);
    await vault.enableEncryption(PASS);
    reopen();
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const active = globalThis.localStorage;
    const make = async () => {
      globalThis.localStorage = sibling;
      try {
        const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(sibling);
        if (wish) { await db.merge([wanted]); await db.save({...wanted,model:'New'}); }
        else { await db.restore(plain,'merge',db.load().revision); await db.add({...item,model:'New'},db.load().revision); }
        return db;
      } finally { globalThis.localStorage = active; }
    };
    const db = await make();
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    const limit = usage();
    c.storage.failOn = sibling.failOn = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    try {
      globalThis.localStorage = sibling;
      const extra = (wish ? db.load() : db.load().watches).find(row=>row.model==='New');
      if (wish) await db.save({...extra,model:'GMT'},extra);
      else await db.update({...extra,model:'GMT'},db.load().revision);
    } finally { globalThis.localStorage = active; }
    assert.equal(usage(),limit);
    reopen();
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    c.storage.failOn = sibling.failOn = null;
    await vault.disableEncryption(PASS);
    const rows = wish ? JSON.parse(c.storage.getItem(WISH)) : c.db.load().watches;
    assert.deepEqual(rows.map(row=>row.model).sort(),['Digital','GMT']);
  });
}

for (const key of [COLLECTION,WISH]) for (const proof of ['verified','witnessed']) {
  round8('R23-1 Muse deletion of '+proof+' destination '+key,async t => {
    const {c,vault,plain,write,reload,reopen,idb} = await retained13(t);
    if (key === WISH) write([wanted,{...wanted,id:'second',model:'Second'}],key);
    else await addWatch(c,{...item,model:'Second'});
    await vault.enableEncryption(PASS);
    write(key === WISH ? [wanted] : plain,key);
    await reload();
    let disk, photos;
    const resume = stopPublication(t,c.storage,key,proof === 'verified' ? 'verified' : 'written',()=>{
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    resume();
    assert.equal(lastEntry30(disk.get(recoveryKey30)).store,key);
    assert.equal((key===WISH ? JSON.parse(disk.get(key)) : JSON.parse(disk.get(key)).watches).length,2);
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    c.storage.m = disk;
    const writer = new MemoryStorage();
    writer.m = disk;
    await (await load('app/recovery-journal.mjs')).independentWrite(writer,key,disk.get(key),null);
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(key === WISH ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches,[]);
  });
}

for (const field of ['held','conflicts']) for (const action of ['delete','edit']) {
  round8('R23-7 Muse deferred '+field+' '+action,async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const row = notes => field === 'held' ? {key:'legacy',index:1,record:{id:'h',notes}} :
      [c.watch,{...c.watch,model:'Other',notes}];
    write({...plain,[field]:[row('Protected')]});
    await vault.enableEncryption(PASS);
    reopen();
    plain.watches.push({...c.watch,id:'extra',model:'Extra'});
    plain[field] = [row('Retained')];
    write();
    c.storage.failOn = name => name === vault.SEALED_KEY;
    await vault.unlock(PASS);
    c.storage.failOn = null;
    plain[field] = action === 'edit' ? [row('Later')] : [];
    write();
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load()[field],plain[field]);
  });
}

// No other tab changes any record. Repeat recovery after the first unlock
// removed its own exact output but before it retired the disable marker.
for (const wish of [false,true]) for (const boundary of ['destination','verified','published']) {
  round8('R23 review interrupted cleanup of '+(wish?'Wishlist':'collection')+' after '+boundary,async t => {
    const {c,vault,idb,write,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted,{...wanted,id:'second',model:'Second'}],key);
    else await addWatch(c,{...item,model:'Second'},{services:[sameDayService('Timing check',950)]});
    const expected = wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches;
    await vault.enableEncryption(PASS);
    let disk, photos;
    const snapshot = () => {
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
    };
    const restart = () => {
      c.storage.m = disk;
      idb.records.clear();
      for (const [id,photo] of photos) idb.records.set(id,photo);
      reopen();
    };
    const resume = stopPublication(t,c.storage,key,boundary,snapshot);
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    resume();
    assert.ok(disk.has(key) && disk.has(recoveryKey30));
    restart();
    const remove = c.storage.m.delete.bind(c.storage.m);
    let interrupted = false;
    const pause = t.mock.method(c.storage.m,'delete',name => {
      const done = remove(name);
      if (name === key && done && c.storage.m.has(recoveryKey30)) {
        snapshot();
        interrupted = true;
        throw Error('Stopped during recovery cleanup');
      }
      return done;
    });
    try { await vault.unlock(PASS); }
    catch (error) { assert.match(error.message,/Stopped during recovery cleanup/); }
    pause.mock.restore();
    if (interrupted) {
      assert.ok(!disk.has(key) && disk.has(recoveryKey30));
      restart();
      await vault.unlock(PASS);
    }
    await vault.disableEncryption(PASS);
    assert.deepEqual(wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches,expected);
  });
}

// Round 22 openWishlist wrote JSON.stringify(rows), with no leading
// whitespace. Exercise that serialization as well as the current writer.
for (const writer of ['previous','current']) for (const action of ['edit','remove','empty','replace']) {
  round8('R23 review '+writer+' Wishlist writer after publication, '+action,async t => {
    const {c,vault,write,idb,reload,reopen} = await retained13(t);
    const second = {...wanted,id:'second',model:'Second'};
    write([wanted,second],WISH);
    await vault.enableEncryption(PASS);
    write([wanted],WISH);
    await reload();
    let disk, photos;
    const stop = crashWrite15(t,c.storage,(name,text) => {
      if (disk || name !== WISH) return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    idb.records.clear();
    for (const [id,photo] of photos) idb.records.set(id,photo);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m = disk;
    const current = globalThis.localStorage;
    let expected;
    try {
      globalThis.localStorage = sibling;
      const db = (await load('app/wishlist.mjs')).openWishlist();
      if (writer === 'previous') {
        const save = sibling.setItem.bind(sibling);
        sibling.setItem = (key,value) => save(key,key===WISH ? JSON.stringify(JSON.parse(value)) : value);
      }
      assert.deepEqual(db.load(),[wanted,second]);
      if (action === 'edit') await db.save({...second,target:3500},second);
      else {
        await db.remove(second);
        if (action !== 'remove') await db.remove(db.load()[0]);
        if (action === 'replace') await db.save({...wanted,model:'Third'});
      }
      expected = db.load();
      assert.deepEqual(expected.map(row=>row.model),{
        edit:['Digital','Second'],remove:['Digital'],empty:[],replace:['Third']
      }[action]);
      if (action === 'edit') assert.equal(expected[1].target,3500);
    } finally { globalThis.localStorage = current; }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),expected);
  });
}

// The marker has advanced to its written bit. A whole-key deletion after
// that acknowledgement has the same meaning as just after verification.
for (const key of [COLLECTION,WISH]) for (const boundary of ['published','written']) {
  round8('R23 review deletion of '+boundary+' destination '+key,async t => {
    const {c,vault,plain,write,reload,reopen,idb} = await retained13(t);
    if (key === WISH) write([wanted,{...wanted,id:'second',model:'Second'}],key);
    else await addWatch(c,{...item,model:'Second'});
    await vault.enableEncryption(PASS);
    write(key === WISH ? [wanted] : plain,key);
    await reload();
    let disk, photos;
    const resume = stopPublication(t,c.storage,key,boundary,()=>{
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    resume();
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m = disk;
    const data = JSON.parse(sibling.getItem(key));
    assert.equal((key===WISH ? data : data.watches).length,2);
    await clearShared(sibling,key);
    assert.equal(sibling.getItem(key),null);
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(key===WISH ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches,[]);
  });
}

// The older tab reads the partially published destination before recovery.
// Ensure an owner row with an extra property survives every export path.
for (const kind of ['json','bundle','encrypted','recovery','import','held']) {
  round8('R23 review pending disable receipt in '+kind,async t => {
    const {c,vault,plain,idb,write} = await retained13(t);
    const owner = {key:'owner',disableReceipt:'personal',record:{id:'saved',model:'Owner'}};
    plain.held = [owner];
    write();
    const replacement = (await c.backup.buildBundle(c)).collection;
    replacement.watches[0].notes = 'Replaced';
    await vault.enableEncryption(PASS);
    let disk, photos;
    const stop = crashWrite15(t,c.storage,name=>{
      if (disk || name !== COLLECTION) return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    vault._debug.reset(c.storage);
    // This sibling runs without the protected wrapper and uses the in-memory photo journal.
    delete globalThis.indexedDB;
    c.storage.m = disk;
    assert.equal(lastEntry30(disk.get(recoveryKey30)).kind,'disable');
    assert.equal(lastEntry30(disk.get(recoveryKey30)).store,COLLECTION);
    assert.deepEqual(JSON.parse(disk.get(COLLECTION)).held,[owner]);
    assert.deepEqual(c.db.load().watches,[c.watch]);
    if (kind === 'held') {
      assert.deepEqual(c.db.load().held,[owner]);
      return;
    }
    if (kind === 'recovery') {
      await importRecords(c,replacement,'replace');
      await c.get('recovery').clickHandler();
    } else await c.run(kind === 'import' ? 'json' : kind);
    assert.equal(c.files.length,1,c.text());
    const text = await c.files.at(-1).text();
    const out = JSON.parse(kind === 'encrypted' ? await (await load('app/crypto.mjs')).decryptBackup(text,PASS) : text);
    if (kind === 'import') {
      c.storage.clear();
      await importRecords(c,out,'replace');
      assert.deepEqual(c.db.load().held,[owner]);
      return;
    }
    assert.deepEqual((out.collection ?? out).held,[owner]);
  });
}

async function failReadback(t, c, vault, key) {
  const disk = c.storage.m;
  const get = disk.get.bind(disk);
  let operation;
  const hook = t.mock.method(disk,'get',name=>{
    const value = get(name);
    const entry = lastEntry30(get(recoveryKey30));
    if (!operation && name===key && value && entry?.store===key && entry.kind==='disable') {
      operation = entry.operation;
      throw Error('QuotaExceededError');
    }
    return value;
  });
  try { await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/); }
  finally { hook.mock.restore(); }
  assert.ok(operation);
  return operation;
}

// A failed acknowledgement must release the new, unchanged plaintext.
// If the tagged copy remains visible to a sibling, preserve its later edit.
for (const wish of [false,true]) for (const action of ['cleanup','remove','edit','retry']) {
  round8('R23 review acknowledgement quota with '+(wish?'Wishlist':'collection')+' '+action,async t => {
    const {c,vault,write,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted],WISH);
    await vault.enableEncryption(PASS);
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
    assert.equal(c.storage.m.has(key),false);
    await failReadback(t,c,vault,key);
    if (action === 'cleanup') {
      await vault.lock();
      assert.ok(c.storage.m.has(vault.SEALED_KEY));
      assert.equal(c.storage.m.has(key),false);
      return;
    }
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const current = globalThis.localStorage;
    let expected = wish ? [wanted] : [c.watch];
    try {
      globalThis.localStorage = sibling;
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(sibling);
      const rows = () => wish ? db.load() : db.load().watches;
      if (rows().length && action !== 'retry') {
        if (action === 'remove') {
          if (wish) await db.remove(rows()[0]);
          else await db.remove(c.id,db.load().revision);
        } else {
          if (wish) await db.save({...wanted,target:5700},rows()[0]);
          else await db.update({...c.watch,notes:'Sibling'},db.load().revision);
        }
        expected = rows();
      }
    } finally { globalThis.localStorage = current; }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(wish ? JSON.parse(sibling.getItem(key)) : c.db.load().watches,expected);
    assert.deepEqual(c.db.load().held,[]);
  });
}

// Use the actual protected session throughout, then run normal export
// handlers after a retry. No other writer participates.
for (const kind of ['json','bundle','encrypted']) {
  round8('R23 review clean '+kind+' export after failed acknowledgement and retry',async t=>{
    const {c,vault,reopen} = await retained13(t);
    await vault.enableEncryption(PASS);
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
    const operation = await failReadback(t,c,vault,COLLECTION);
    assert.ok(operation);
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    await c.run(kind);
    assert.equal(c.files.length,1,c.text());
    const text = await c.files[0].text();
    const raw = kind === 'encrypted' ? await (await load('app/crypto.mjs')).decryptBackup(text,PASS) : text;
    const out = JSON.parse(raw);
    assert.deepEqual((out.collection ?? out).watches,[c.watch]);
    assert.ok(!raw.includes(operation));
    assert.deepEqual((out.collection ?? out).held,[]);
  });
}

for (const change of ['watch','target']) {
  round8('R23 review refreshed deferral preserves protected Wishlist '+change,async t => {
    const {c,vault,write,reopen} = await retained13(t);
    write([wanted],WISH);
    await vault.enableEncryption(PASS);
    reopen();
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const current = globalThis.localStorage;
    const db = (await load('app/wishlist.mjs')).openWishlist();
    try {
      globalThis.localStorage = sibling;
      await db.merge([wanted]);
      await db.save({...wanted,model:'New'});
    } finally { globalThis.localStorage = current; }
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    let limit = usage();
    const full = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    c.storage.failOn = sibling.failOn = full;
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    c.storage.failOn = sibling.failOn = null;
    if (change === 'watch') await db.save({...wanted,model:'Protected only'});
    else await db.save({...wanted,target:127500},db.load()[0]);
    await vault.flush();
    const expected = db.load();
    limit = usage();
    c.storage.failOn = sibling.failOn = full;
    try {
      globalThis.localStorage = sibling;
      const extra = db.load().find(row=>row.model==='New');
      await db.save({...extra,model:'GMT'},extra);
      assert.deepEqual(db.load().map(row=>row.model).sort(),['Digital','GMT']);
      assert.equal(usage(),limit);
    } finally { globalThis.localStorage = current; }
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(db.load(),expected);
    c.storage.failOn = sibling.failOn = null;
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(db.load().filter(row=>row.model!=='GMT'),expected);
  });
}

round8('R23 review rescheduling both services and correcting one cost preserves all three occurrences', async t => {
  const {c, vault, plain, write, reload} = await retained13(t);
  const first = {...sameDayService('Inspection',100), nextDate:'2027-01-01'};
  const second = {...sameDayService('Polish',200), nextDate:'2027-02-01'};
  const rescheduled = {...first, nextDate:'2027-03-01'};
  const corrected = {...second, cost:100};
  const moved = {...corrected, nextDate:'2027-01-01'};
  const retained = c.shared.vaultEdit({services:[first,second]},c.watch);
  const both = structuredClone(retained);
  both.vault.services.push(rescheduled);
  plain.watches = [both];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [retained];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(),[first,second,rescheduled]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  const initial = other.load();
  await other.update(c.shared.vaultEdit({services:[rescheduled,second]},initial.watches[0]),initial.revision);
  const state = other.load();
  assert.deepEqual(state.watches[0].vault.services,[rescheduled,second]);
  await other.update(c.shared.vaultEdit({services:[rescheduled,corrected]},state.watches[0]),state.revision);
  const edited = other.load();
  assert.deepEqual(edited.watches[0].vault.services,[rescheduled,corrected]);
  await other.update(c.shared.vaultEdit({services:[rescheduled,moved]},edited.watches[0]),edited.revision);
  assert.deepEqual(other.load().watches[0].vault.services,[rescheduled,moved]);
  await reload();
  await vault.disableEncryption(PASS);
  const saved = history();
  assert.equal(saved.length,3);
  assert.deepEqual(saved.filter(row => row.description==='Inspection'),[rescheduled,rescheduled]);
  assert.deepEqual(saved.filter(row => row.description==='Polish'),[moved]);
});

round8('R23 review corrected Inspection and a separate clasp inspection preserve each cost during rollback', async t => {
  const c = await fixture(t), db = c.shared.openCollection(c.storage);
  const before = [sameDayService('Inspection',100),sameDayService('Inspection',100)];
  const written = [sameDayService('Inspection',800),sameDayService('Inspection',900)];
  const corrected = sameDayService('Inspection',300);
  const extra = sameDayService('Inspection completed on replacement clasp',800);
  await db.update(c.shared.vaultEdit({services:before},c.watch),db.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    const state = db.load();
    if (!require('node:util').isDeepStrictEqual(state.watches[0].vault.services,written)) return;
    c.onRead = null;
    await db.update(c.shared.vaultEdit({services:[corrected,written[1]]},state.watches[0]),state.revision);
    const edited = db.load();
    assert.deepEqual(edited.watches[0].vault.services,[corrected,written[1]]);
    const services = [...edited.watches[0].vault.services,extra];
    await db.update(c.shared.vaultEdit({services},edited.watches[0]),edited.revision);
    assert.deepEqual(db.load().watches[0].vault.services,[corrected,written[1],extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',/restored|kept|put back/i);
  assert.equal(c.onRead,null);
  assert.equal(c.backup.importJournalState(),'none');
  const saved = db.load().watches[0].vault.services;
  assert.deepEqual(saved.filter(row => row.description===extra.description),[extra]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection').sort((a,b) => a.cost-b.cost),[before[1],corrected]);
  assert.equal(saved.length,3);
});

// First observe the original sparse row. A notes edit later materializes
// defaults and should not clear the protected metadata.
for (const field of ['service','expenses','warranty']) for (const restart of [false,true]) {
  round8('R23 review independent sparse record before a notes edit keeps protected '+field+', restart='+restart,async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const older = structuredClone(plain);
    const service = sameDayService('Inspection',1200);
    const row = c.shared.vaultEdit({services:field==='service' ? [service] : [],
      warrantyDate:field==='warranty' ? '2028-01-20' : ''},c.watch);
    if (field==='expenses') row.vault.legacyExpenses = 4567;
    plain.watches = [row];
    write();
    const value = db => {
      const record = db.load().watches.find(watch=>watch.id===c.id);
      return field==='service' ? record.vault?.services : field==='expenses' ?
        record.vault?.legacyExpenses : record.vault?.warrantyDate;
    };
    const expected = value(c.db);
    assert.deepEqual(expected,field==='service' ? [service] : field==='expenses' ? 4567 : '2028-01-20');
    await vault.enableEncryption(PASS);
    reopen();
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const db = c.shared.openCollection(old);
    await db.restore(older,'merge',db.load().revision);
    assert.equal(db.load().watches[0].vault,undefined);
    await vault.unlock(PASS);
    assert.deepEqual(value(c.db),expected);
    await db.update(c.shared.vaultEdit({notes:'Older tab edit'},db.load().watches[0]),db.load().revision);
    assert.equal(db.load().watches[0].notes,'Older tab edit');
    await db.add({...item,model:'Second'},db.load().revision);
    if (restart) {
      await vault.lock();
      reopen();
      await vault.unlock(PASS);
      assert.deepEqual(value(c.db),expected);
    }
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(db.load().watches.map(watch=>watch.model),['Digital','Second']);
    assert.deepEqual(value(db),expected);
  });
}


// The old writer first loaded a complete copy, then explicitly removed
// the original job and separately added another before the first lock.
for (const keep of [false,true]) {
  round8('R23 review explicit deletion before first lock after full restore, sibling='+keep,async t => {
    const {c,vault,plain,write,reopen} = await retained13(t);
    const removed = {date:'2025-02-01',description:'Inspection',cost:1200,nextDate:''};
    const retained = keep ? [sameDayService('Pressure test',750)] : [];
    const added = {date:'2025-10-15',description:'New strap',cost:2000,nextDate:''};
    plain.watches = [c.shared.vaultEdit({services:[...retained,removed]},c.watch)];
    write();
    await vault.enableEncryption(PASS);
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const db = c.shared.openCollection(old);
    await db.restore(plain,'merge',db.load().revision);
    const history = () => db.load().watches[0].vault.services;
    const save = services => db.update(c.shared.vaultEdit({services},db.load().watches[0]),db.load().revision);
    assert.deepEqual(history(),[...retained,removed]);
    await save(retained);
    assert.deepEqual(history(),retained);
    await save([...retained,added]);
    assert.deepEqual(history(),[...retained,added]);
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
    const exported = await c.backup.buildBundle(c);
    assert.deepEqual(exported.collection.watches[0].vault.services,[...retained,added]);
    assert.deepEqual(c.db.load().watches[0].vault.services,[...retained,added]);
  });
}

// Each side merged its own valid conflict into the same base watch.
// No owner chose to discard either alternative during quota deferral.
for (const restart of [false,true]) {
  round8('R23 review deferred distinct conflicts with a common original, restart='+restart,async t => {
    const {c,vault,plain,reopen} = await retained13(t);
    const merge = async (db,model) => {
      const bak = {...plain,watches:[{...c.watch,model}]};
      await db.restore(bak,'merge',db.load().revision);
      assert.deepEqual(db.load().watches,[c.watch]);
      assert.deepEqual(db.load().conflicts,[[c.watch,bak.watches[0]]]);
    };
    await merge(c.db,'First alternative');
    await vault.enableEncryption(PASS);
    reopen();
    const old = new MemoryStorage();
    old.m = c.storage.m;
    const db = c.shared.openCollection(old);
    await db.restore(plain,'merge',db.load().revision);
    await merge(db,'Other alternative');
    await db.add({...item,model:'Later'},db.load().revision);
    c.storage.failOn = name => name === vault.SEALED_KEY;
    await vault.unlock(PASS);
    c.storage.failOn = null;
    const alternatives = db => db.load().conflicts.map(pair=>pair[1].model).sort();
    assert.deepEqual(alternatives(c.db),['First alternative']);
    assert.deepEqual(alternatives(db),['Other alternative']);
    try {
      if (restart) { reopen(); await vault.unlock(PASS); }
      await vault.disableEncryption(PASS);
    } catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(db.load().watches.map(row=>row.model),['Digital','Later']);
    assert.deepEqual(alternatives(db),['First alternative','Other alternative']);
  });
}

// A retained writer changes only the new addition without increasing
// storage use. All previously protected rows are still identical.
for (const field of ['held','conflicts']) {
  round8('R23 review repeat unlock after same-size edit to addition with retained-only '+field,async t => {
    const {c,vault,plain,reopen} = await retained13(t);
    const incoming = field === 'held' ? {key:'old',index:1,record:{id:'h',model:'Recovery'}} :
      [c.watch,{...c.watch,model:'Conflict alternative'}];
    await vault.enableEncryption(PASS);
    reopen();
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const db = c.shared.openCollection(sibling);
    await db.restore({...plain,[field]:[incoming]},'merge',db.load().revision);
    await db.add({...item,model:'New'},db.load().revision);
    assert.deepEqual(db.load()[field],[incoming]);
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    const limit = usage();
    c.storage.failOn = sibling.failOn = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    const extra = db.load().watches.find(row=>row.model==='New');
    await db.update({...extra,model:'GMT'},db.load().revision);
    assert.deepEqual(db.load()[field],[incoming]);
    assert.equal(usage(),limit);
    reopen();
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    c.storage.failOn = sibling.failOn = null;
    await vault.disableEncryption(PASS);
    const rows = c.db.load().watches;
    assert.deepEqual(c.db.load()[field],[incoming]);
    assert.deepEqual(rows.map(row=>row.model).sort(),['Digital','GMT']);
  });
}

// A protected change was saved between two periods of quota pressure.
// Only B changes on the older side. It never saw this change.
for (const change of ['watch','notes']) for (const restart of [false,true]) {
  round8('R23 review refreshed deferral preserves protected '+change+', restart='+restart,async t => {
    const {c,vault,plain,reopen} = await retained13(t);
    await vault.enableEncryption(PASS);
    reopen();
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const db = c.shared.openCollection(sibling);
    await db.restore(plain,'merge',db.load().revision);
    await db.add({...item,model:'New'},db.load().revision);
    const usage = () => [...c.storage.m].reduce((n,[k,v]) => n+k.length+v.length,0);
    let limit = usage();
    const full = (k,v) => usage() - (c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0) +
      k.length+v.length > limit;
    c.storage.failOn = sibling.failOn = full;
    await vault.unlock(PASS);
    assert.equal(vault.status().mode,'unlocked');
    c.storage.failOn = sibling.failOn = null;
    const note = 'Changed inside the protected Vault';
    const saved = change==='watch' ?
      await addWatch(c,{...item,model:'Protected only'},{services:[sameDayService('Inspection',1200)]}) :
      (await c.db.update({...c.watch,notes:note},c.db.load().revision)).watches[0];
    const expected = change==='watch' ? [c.watch,saved] : [saved];
    await vault.flush();
    assert.deepEqual(c.db.load().watches,expected);
    const extra = db.load().watches.find(row=>row.model==='New');
    limit = usage();
    c.storage.failOn = sibling.failOn = full;
    await db.update({...extra,model:'GMT'},db.load().revision);
    assert.deepEqual(db.load().watches.map(row=>row.model),['Digital','GMT']);
    assert.equal(db.load().watches[0].notes,'');
    assert.equal(usage(),limit);
    reopen();
    await vault.unlock(PASS);
    assert.deepEqual(c.db.load().watches,expected);
    c.storage.failOn = sibling.failOn = null;
    try {
      if (restart) { reopen(); await vault.unlock(PASS); }
      await vault.disableEncryption(PASS);
    } catch (error) { assert.match(error.message,/recovery/); return; }
    const rows = c.db.load().watches;
    assert.deepEqual(rows.map(row=>row.model).sort(),[...expected.map(row=>row.model),'GMT'].sort());
    assert.deepEqual(rows.find(row=>row.id===saved.id),saved);
  });
}

for (const phase of ['matching','stale','finished']) {
  round8('R24-13 Wishlist uses only its target during '+phase+' handoff',async t => {
    const c = await fixture(t);
    const journal = await load('app/recovery-journal.mjs');
    const {recipient,secret} = await journal.createInbox();
    const target = new MemoryStorage();
    const db = (await load('app/wishlist.mjs')).openWishlist(target);
    const prior = JSON.stringify([wanted]);
    const current = JSON.stringify([{...wanted,id:'target'}]);
    c.storage.setItem(WISH,prior);
    if (phase !== 'finished') {
      target.setItem('mrtictoctalk:vault-sealed:v1',JSON.stringify({recipient}));
      await journal.publish(target,recipient,crypto.randomUUID(),'disable',WISH,null,
        phase==='matching' ? current : prior);
    }
    target.setItem(WISH,current);
    await db.merge([{...wanted,id:'extra'}]);
    const stored = target.getItem(WISH);
    assert.equal(stored[0],'[');
    assert.deepEqual(JSON.parse(stored).map(row=>row.id),['target','extra']);
    assert.equal(c.storage.getItem(WISH),prior);
    const log = journal.inspectLog(target.getItem(recoveryKey30));
    const [publication,edit] = await journal.decodeEntries(secret,log);
    assert.equal(Boolean(publication && publication.after===edit.before),phase==='matching');
    if (phase==='finished') assert.deepEqual(log,[]);
    else {
      assert.equal(edit.before,current);
      assert.equal(edit.after,stored);
    }
  });
}

round8('R24-10 duplicate conflict anchors keep every distinct alternative through deferral',async t => {
  const {c,vault,plain,write,reopen} = await retained13(t);
  const pair = model => [c.watch,{...c.watch,model}];
  write({...plain,conflicts:[pair('One'),pair('Two')]});
  await vault.enableEncryption(PASS);
  reopen();
  write({...plain,watches:[c.watch,{...c.watch,id:'extra'}],conflicts:[pair('Two'),pair('Three')]});
  c.storage.failOn = name => name === vault.SEALED_KEY;
  await vault.unlock(PASS);
  c.storage.failOn = null;
  await vault.disableEncryption(PASS);
  assert.deepEqual(c.db.load().conflicts.map(pair=>pair[1].model).sort(),['One','Three','Two']);
});

// Freeze both stores at the boundary, then close the publishing realm.
// No storage listener or patched Storage.prototype survives a hard stop.
async function stoppedPublication24(t, wish, boundary, partial = true) {
  const ctx = await retained13(t);
  const {c,vault,plain,write,idb,reload,reopen} = ctx;
  const key = wish ? WISH : COLLECTION;
  const second = wish ? {...wanted,id:'second',model:'Second'} :
    await addWatch(c,{...item,model:'Second'},{services:[sameDayService('Pressure test',325)]});
  if (wish) write([wanted,second],key);
  const original = wish ? [wanted,second] : c.db.load().watches;
  await vault.enableEncryption(PASS);
  if (partial) {
    write(wish ? [wanted] : plain,key);
    await reload();
  }
  let disk, photos;
  function snapshot() {
    disk = new Map(c.storage.m);
    photos = new Map(idb.records);
  }
  function close() {
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
  }
  const resume = stopPublication(t,c.storage,key,boundary,snapshot);
  await assert.rejects(vault.disableEncryption(PASS),/Crash/);
  resume();
  close();
  assert.deepEqual(wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches,original);
  return {...ctx,key,original,second,snapshot,close};
}

for (const writer of ['collection','legacy Wishlist','current Wishlist']) {
  for (const action of ['edit','remove','empty','replace']) {
    round8('R24 review closed publisher, '+writer+' '+action,async t => {
      const wish = writer !== 'collection';
      const {c,vault,key,second,reopen} = await stoppedPublication24(t,wish,'destination');
      assert.equal(lastEntry30(c.storage.getItem(recoveryKey30)).kind,'disable');
      assert.equal(lastEntry30(c.storage.getItem(recoveryKey30)).store,key);
      if (writer === 'legacy Wishlist') {
        // Round 22 serialized just the array. It did not touch the marker.
        const rows = JSON.parse(c.storage.getItem(key));
        if (action === 'edit') rows[1].target = 3500;
        else {
          rows.pop();
          if (action !== 'remove') rows.pop();
          if (action === 'replace') rows.push({...wanted,id:'third',model:'Third'});
        }
        c.storage.setItem(key,JSON.stringify(rows));
      } else {
        const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
        const remove = row => wish ? db.remove(row) : db.remove(row.id,db.load().revision);
        if (action === 'edit') {
          if (wish) await db.save({...second,target:3500},second);
          else await db.update({...second,notes:'Edited while closed'},db.load().revision);
        } else {
          await remove(second);
          if (action !== 'remove') await remove(wish ? db.load()[0] : db.load().watches[0]);
          if (action === 'replace') {
            if (wish) await db.save({...wanted,model:'Third'});
            else await db.add({...item,model:'Third'},db.load().revision);
          }
        }
      }
      const rows = () => wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches;
      const expected = rows();
      assert.deepEqual(expected.map(row=>row.model),{
        edit:['Digital','Second'],remove:['Digital'],empty:[],replace:['Third']
      }[action]);
      reopen();
      await vault.unlock(PASS);
      await vault.disableEncryption(PASS);
      assert.deepEqual(rows(),expected);
    });
  }
}

// Saving the cleanup bit and deleting the destination are separate writes.
// Before the delete a user still sees the full output. After it, a writer
// starting with an empty list has no knowledge of those earlier rows.
for (const wish of [false,true]) for (const boundary of ['verified','written']) {
  for (const action of ['delete before','add after','add then remove after']) {
    round8('R24 review '+action+' cleanup of '+(wish?'Wishlist':'collection')+', '+boundary,async t=>{
      const {c,vault,key,original,snapshot,close,reopen} = await stoppedPublication24(t,wish,boundary,false);
      reopen();
      const before = action === 'delete before';
      const remove = c.storage.m.delete.bind(c.storage.m);
      let interrupted = false;
      const stop = t.mock.method(c.storage.m,'delete',name=>{
        if (!interrupted && name === key && c.storage.m.has(recoveryKey30)) {
          if (!before) assert.ok(remove(name));
          snapshot();
          interrupted = true;
          throw Error('Interrupted cleanup');
        }
        return remove(name);
      });
      try { await vault.unlock(PASS); }
      catch (error) { assert.match(error.message,/Interrupted cleanup/); }
      stop.mock.restore();
      if (!interrupted) {
        await vault.disableEncryption(PASS);
        assert.deepEqual(wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches,original);
        return;
      }
      close();
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
      const rows = () => wish ? db.load() : db.load().watches;
      let expected = [];
      if (before) {
        assert.deepEqual(rows(),original);
        const journal = await load('app/recovery-journal.mjs');
        await journal.independentWrite(c.storage,key,c.storage.getItem(key),null);
        assert.equal(c.storage.getItem(key),null);
      } else {
        assert.equal(c.storage.getItem(key),null);
        assert.deepEqual(rows(),[]);
        if (wish) await db.save({...wanted,model:'Third'});
        else await db.add({...item,model:'Third'},db.load().revision);
        assert.deepEqual(rows().map(row=>row.model),['Third']);
        if (action === 'add then remove after') {
          if (wish) await db.remove(rows()[0]);
          else await db.remove(rows()[0].id,db.load().revision);
          assert.deepEqual(rows(),[]);
        }
        expected = [...original,...rows()];
      }
      reopen();
      await vault.unlock(PASS);
      await vault.disableEncryption(PASS);
      assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),expected);
    });
  }
}

// Exercise both acknowledgements, the receipt removal and the written bit.
// An unsuccessful disable followed by lock must undo unchanged creations.
for (const key of [COLLECTION,WISH]) for (const stage of ['verified','strip','published','written']) {
  round8('R24 review quota at '+stage+' while publishing '+key,async t=>{
    const {c,vault,write,reopen} = await retained13(t);
    write([wanted],WISH);
    await vault.enableEncryption(PASS);
    await vault.lock();
    reopen();
    await vault.unlock(PASS);
    assert.equal(c.storage.m.has(key),false);
    // Fail the intent, destination, acknowledgement or readback respectively.
    const disk = c.storage.m;
    const set = disk.set.bind(disk), get = disk.get.bind(disk);
    let written = false, failed = false;
    function fail() { failed = true; throw Error('QuotaExceededError'); }
    const writeHook = t.mock.method(disk,'set',(name,value)=>{
      if (!failed && stage==='verified' && name===recoveryKey30 && lastEntry30(value).store===key) fail();
      if (!failed && name===key && stage==='strip') fail();
      set(name,value);
      if (!failed && name===key) {
        written = true;
        if (stage==='published') fail();
      }
      return disk;
    });
    const readHook = t.mock.method(disk,'get',name=>{
      if (!failed && stage==='written' && written && name===key) fail();
      return get(name);
    });
    await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/);
    readHook.mock.restore();
    writeHook.mock.restore();
    assert.ok(failed);
    await vault.lock();
    assert.ok(c.storage.m.has(vault.SEALED_KEY));
    assert.equal(c.storage.m.has(key),false);
  });
}

// Exercise the original total capacity first. The encrypted journal can
// now fill that space before the extras write. For the later interruption,
// freeze capacity when the extras intent lands, including every encrypted
// entry. This also prevents compensation from allocating any extra space.
async function checkTightCapacity(c,vault,key) {
  const before = c.storage.m.get(key);
  const sealed = c.storage.m.get(vault.SEALED_KEY);
  const usage = () => [...c.storage.m].reduce((n,[k,v])=>n+k.length+v.length,0);
  const limit = usage()+3100;
  c.storage.failOn = (name,value) => {
    const old = c.storage.m.has(name) ? name.length+c.storage.m.get(name).length : 0;
    return usage()-old+name.length+value.length>limit;
  };
  try { await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/); }
  finally { c.storage.failOn = null; }
  assert.equal(c.storage.m.get(vault.SEALED_KEY),sealed);
  assert.equal(c.storage.m.get(key),before);
  assert.ok(usage()<=limit);
}

// The destination exists but contains only the first row. Run out of
// space later, on a different key, using a measured localStorage limit.
for (const key of [WISH,COLLECTION]) {
  round8('R24 review later capacity failure with a partial input for '+key,async t=>{
    const {c,vault,write,reload,plain} = await retained13(t);
    const extra = 'Protected only';
    if (key === WISH) write([wanted,{...wanted,id:'private',model:extra}],WISH);
    else await addWatch(c,{...item,model:extra});
    const {openExtras,emptyExtras,addDays} = await load('assets/js/vault-wear-log.js');
    const extras = emptyExtras();
    for (let i=0;i<45;i++) extras.wear[addDays('2025-01-01',i)] = [c.id];
    openExtras(c.storage).save(extras);
    await vault.enableEncryption(PASS);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    if (key === WISH) {
      const current = globalThis.localStorage;
      try {
        globalThis.localStorage = sibling;
        await (await load('app/wishlist.mjs')).openWishlist().merge([wanted]);
      } finally { globalThis.localStorage = current; }
    } else {
      const db = c.shared.openCollection(sibling);
      await db.restore(plain,'merge',db.load().revision);
    }
    await reload();
    const before = c.storage.m.get(key);
    assert.ok(before && !before.includes(extra));
    await checkTightCapacity(c,vault,key);
    const usage = () => [...c.storage.m].reduce((n,[k,v])=>n+k.length+v.length,0);
    let limit, refused, snapshot;
    c.storage.failOn = (name,value) => {
      if (name==='mrtictoctalk:vault-extras:v1' && limit===undefined) {
        assert.ok(JSON.parse(c.storage.m.get(recoveryKey30)).some(entry=>entry.kind==='disable' && entry.store===key));
        limit = usage();
      }
      if (limit===undefined) return false;
      const old = c.storage.m.has(name) ? name.length+c.storage.m.get(name).length : 0;
      const full = usage()-old+name.length+value.length>limit;
      if (full) refused ??= name;
      if (refused && !snapshot && name===recoveryKey30 && lastEntry30(value)?.kind==='restore') {
        snapshot = new Map(c.storage.m);
      }
      return full;
    };
    await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/);
    assert.equal(refused,'mrtictoctalk:vault-extras:v1');
    c.storage.failOn = null;
    await vault.lock();
    assert.ok(c.storage.m.has(vault.SEALED_KEY));
    assert.ok(!c.storage.m.get(key)?.includes(extra));
  });
}

round8('R24 review renaming a service after correcting and rescheduling another preserves all three occurrences', async t => {
  const {c, vault, plain, write, reload} = await retained13(t);
  const first = {...sameDayService('Inspection',100), nextDate:'2027-01-01'};
  const second = {...sameDayService('Polish',100), nextDate:'2027-02-01'};
  const corrected = {...first, cost:300};
  const moved = {...corrected, nextDate:'2027-03-01'};
  const renamed = {...second, description:'Inspection'};
  plain.watches = [c.shared.vaultEdit({services:[first,second,moved]},c.watch)];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [c.shared.vaultEdit({services:[first,second]},c.watch)];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(),[first,second,moved]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  for (const services of [[corrected,second],[moved,second],[moved,renamed]]) {
    const state = other.load();
    await other.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
    assert.deepEqual(other.load().watches[0].vault.services,services);
  }
  await reload();
  await vault.disableEncryption(PASS);
  const saved = history();
  assert.equal(saved.length,3);
  assert.deepEqual(saved.filter(row=>row.cost===300),[moved,moved]);
  assert.deepEqual(saved.filter(row=>row.cost===100),[renamed]);
});

round8('R24 review a renamed Inspection and separate addition preserve each cost during rollback', async t => {
  const c = await fixture(t), db = c.shared.openCollection(c.storage);
  const before = [sameDayService('Inspection',100),sameDayService('Inspection',100)];
  const written = [sameDayService('Inspection',800),sameDayService('Inspection',900)];
  const renamed = sameDayService('Inspection completed at service center',800);
  const extra = sameDayService('Inspection',300);
  await db.update(c.shared.vaultEdit({services:before},c.watch),db.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    const state = db.load();
    if (!require('node:util').isDeepStrictEqual(state.watches[0].vault.services,written)) return;
    c.onRead = null;
    await db.update(c.shared.vaultEdit({services:[renamed,written[1]]},state.watches[0]),state.revision);
    const edited = db.load();
    assert.deepEqual(edited.watches[0].vault.services,[renamed,written[1]]);
    const services = [...edited.watches[0].vault.services,extra];
    await db.update(c.shared.vaultEdit({services},edited.watches[0]),edited.revision);
    assert.deepEqual(db.load().watches[0].vault.services,[renamed,written[1],extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',/restored|kept|put back/i);
  assert.equal(c.onRead,null);
  assert.equal(c.backup.importJournalState(),'none');
  const saved = db.load().watches[0].vault.services;
  assert.deepEqual(saved.filter(row => row.description===renamed.description),[{...renamed,cost:100}]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection').sort((a,b) => a.cost-b.cost),[before[1],extra]);
  assert.equal(saved.length,3);
});

for (const queued of [false,true]) for (const keep of [false,true]) {
  round8('R24 review explicit deletion before first lock with sibling events, queued='+queued+', sibling='+keep,async t => {
    // Browser tabs have separate Storage prototypes. Deliver the actual
    // changes to the setup tab either before or after its explicit lock.
    const previous = globalThis.addEventListener;
    let listener;
    globalThis.addEventListener = (type,fn) => {
      if (type === 'storage') listener = fn;
      else previous?.call(globalThis,type,fn);
    };
    t.after(()=>{
      if (previous) globalThis.addEventListener = previous;
      else delete globalThis.addEventListener;
    });
    const {c,vault,plain,write,reopen} = await retained13(t);
    const removed = {date:'2025-02-01',description:'Inspection',cost:1200,nextDate:''};
    const retained = keep ? [sameDayService('Pressure test',750)] : [];
    const added = {date:'2025-10-15',description:'New strap',cost:2000,nextDate:''};
    plain.watches = [c.shared.vaultEdit({services:[...retained,removed]},c.watch)];
    write();
    await vault.enableEncryption(PASS);
    const events = [];
    const old = {
      getItem: k => c.storage.m.get(k) ?? null,
      setItem: (k,v) => {
        events.push({storageArea:c.storage,key:k,oldValue:c.storage.m.get(k) ?? null,newValue:v});
        c.storage.m.set(k,v);
      },
      get length() { return c.storage.m.size; },
      key: i => [...c.storage.m.keys()][i] ?? null
    };
    const db = c.shared.openCollection(old);
    await db.restore(plain,'merge',db.load().revision);
    const history = () => db.load().watches[0].vault.services;
    const save = services => db.update(c.shared.vaultEdit({services},db.load().watches[0]),db.load().revision);
    assert.deepEqual(history(),[...retained,removed]);
    await save(retained);
    assert.deepEqual(history(),retained);
    await save([...retained,added]);
    assert.deepEqual(history(),[...retained,added]);
    const deliver = () => {
      for (const event of events) listener?.(event);
    };
    if (!queued) deliver();
    await vault.lock();
    if (queued) deliver();
    reopen();
    await vault.unlock(PASS);
    const exported = await c.backup.buildBundle(c);
    assert.deepEqual(exported.collection.watches[0].vault.services,[...retained,added]);
    assert.deepEqual(c.db.load().watches[0].vault.services,[...retained,added]);
  });
}

round8('R24 review notes-only edit to a partial history preserves unseen jobs',async t => {
  const {c,vault,plain,write,reopen} = await retained13(t);
  const first = sameDayService('Pressure test',750);
  const second = {...sameDayService('Inspection',1200),date:'2025-02-01'};
  const withJobs = services => ({...plain,watches:[c.shared.vaultEdit({services},c.watch)]});
  write(withJobs([first,second]));
  await vault.enableEncryption(PASS);
  reopen();
  const sibling = new MemoryStorage();
  sibling.m = c.storage.m;
  const db = c.shared.openCollection(sibling);
  await db.restore(withJobs([first]),'merge',db.load().revision);
  await vault.unlock(PASS);
  const jobs = db => db.load().watches[0].vault.services;
  assert.deepEqual(jobs(c.db),[first,second]);
  await db.update(c.shared.vaultEdit({notes:'Edited notes'},db.load().watches[0]),db.load().revision);
  assert.deepEqual(jobs(db),[first]);
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/); return; }
  assert.deepEqual(jobs(db),[first,second]);
});

round8('R24 review distinct imported note conflicts survive quota deferral',async t => {
  const {c,vault,plain,reopen} = await retained13(t);
  const base = {...c.watch,notes:'Original'};
  await c.db.update(base,c.db.load().revision);
  const merge = (db,notes) => db.restore({...plain,watches:[{...base,notes}]},'merge',db.load().revision);
  await merge(c.db,'First alternative');
  await vault.enableEncryption(PASS);
  reopen();
  const sibling = new MemoryStorage();
  sibling.m = c.storage.m;
  const db = c.shared.openCollection(sibling);
  await merge(db,'Original');
  await merge(db,'Other alternative');
  await db.add({...item,model:'Later'},db.load().revision);
  c.storage.failOn = name => name === vault.SEALED_KEY;
  await vault.unlock(PASS);
  c.storage.failOn = null;
  const alternatives = db => db.load().conflicts.map(pair=>pair[1].notes).sort();
  assert.deepEqual(alternatives(c.db),['First alternative']);
  assert.deepEqual(alternatives(db),['Other alternative']);
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/); return; }
  assert.deepEqual(alternatives(db),['First alternative','Other alternative']);
});

round8('R24 review second deferral preserves concurrent edits to original notes',async t => {
  const {c,vault,plain,reopen} = await retained13(t);
  await vault.enableEncryption(PASS);
  reopen();
  const sibling = new MemoryStorage();
  sibling.m = c.storage.m;
  const db = c.shared.openCollection(sibling);
  await db.restore(plain,'merge',db.load().revision);
  await db.add({...item,model:'New'},db.load().revision);
  const defer = async () => {
    c.storage.failOn = name => name === vault.SEALED_KEY;
    await vault.unlock(PASS);
    c.storage.failOn = null;
  };
  await defer();
  await c.db.update({...c.watch,notes:'Protected edit'},c.db.load().revision);
  await vault.flush();
  await db.update({...db.load().watches[1],model:'GMT'},db.load().revision);
  reopen();
  await defer();
  assert.equal(c.db.load().watches[0].notes,'Protected edit');
  assert.equal(db.load().watches[0].notes,'');
  await db.update({...db.load().watches[0],notes:'Other edit'},db.load().revision);
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/); return; }
  const state = db.load();
  const notes = [...state.watches,...state.conflicts.flat()].map(w=>w.notes);
  assert.ok(notes.includes('Protected edit'),JSON.stringify(notes));
  assert.ok(notes.includes('Other edit'));
});

// If the destination already contained a partial Wishlist, a failed
// acknowledgement must not strand the prefix or add a second item to it.
for (const stage of ['verified','strip']) {
  round8('R24 review partial Wishlist after '+stage+' fails',async t=>{
    const {c,vault,write,reload} = await retained13(t);
    write([wanted,{...wanted,id:'second',model:'Second'}],WISH);
    await vault.enableEncryption(PASS);
    write([wanted],WISH);
    await reload();
    const before = c.storage.m.get(WISH);
    assert.deepEqual(JSON.parse(before),[wanted]);
    if (stage==='verified') await failReadback(t,c,vault,WISH);
    else {
      let failed = false;
      c.storage.failOn = key => {
        if (!failed && key===WISH) return failed = true;
        return false;
      };
      await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/);
      c.storage.failOn = null;
      assert.ok(failed);
    }
    await vault.lock();
    assert.ok(c.storage.m.has(vault.SEALED_KEY));
    const after = c.storage.m.get(WISH);
    if (after != null) {
      assert.equal(after[0],'[');
      assert.deepEqual(JSON.parse(after),[wanted]);
    }
  });
}

for (const wish of [false,true]) for (const action of ['delete before','add during','clear after']) {
  round8('R25-1 atomic cleanup '+(wish?'Wishlist':'collection')+' '+action,async t=>{
    const {c,vault,key,original,snapshot,close,reopen} = await stoppedPublication24(t,wish,'written',false);
    reopen();
    await stopCleanup(t,c,vault,key,action==='delete before',snapshot);
    close();
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
    const rows = () => wish ? db.load() : db.load().watches;
    let expected = [];
    if (action === 'delete before') {
      assert.deepEqual(rows(),original);
      await clearShared(c.storage,key);
    } else {
      assert.deepEqual(rows(),[]);
      if (wish) await db.save({...wanted,model:'Third'});
      else await db.add({...item,model:'Third'},db.load().revision);
      if (action === 'clear after') {
        if (wish) await db.remove(rows()[0]);
        else await db.remove(rows()[0].id,db.load().revision);
      }
      expected = [...original,...rows()];
    }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),expected);
  });
}

round8('R25-11 identical conflict alternatives remain deduplicated after quota',async t=>{
  const {c,vault,plain,write,reopen} = await retained13(t);
  const pair = [c.watch,{...c.watch,notes:'Shared alternative'}];
  plain.conflicts = [pair];
  write();
  await vault.enableEncryption(PASS);
  reopen();
  plain.watches.push({...c.watch,id:'third',model:'Third'});
  write();
  c.storage.failOn = name => name === vault.SEALED_KEY;
  await vault.unlock(PASS);
  c.storage.failOn = null;
  await vault.disableEncryption(PASS);
  assert.deepEqual(c.db.load().conflicts,[pair]);
});

// Stop once the committing marker is durable, before the first destination
// write. The tab that planned the write no longer exists when the other
// tab starts, so it cannot observe the other tab's first storage event.
for (const wish of [false,true]) for (const partial of [false,true]) {
  for (const action of ['add','add then remove','merge','vacant control']) {
    round8('R25 review closed publisher before write, '+(wish?'Wishlist':'collection')+', partial='+partial+', '+action,async t=>{
      const {c,vault,plain,write,idb,reload,reopen} = await retained13(t);
      const key = wish ? WISH : COLLECTION;
      if (wish) write([wanted,{...wanted,id:'second',model:'Second'}],key);
      else await addWatch(c,{...item,model:'Second'},{services:[sameDayService('Pressure test',325)]});
      const original = wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches;
      await vault.enableEncryption(PASS);
      if (partial) {
        write(wish ? [wanted] : plain,key);
        await reload();
      }
      let disk,photos;
      const stop = crashWrite15(t,c.storage,(name,text)=>{
        if (disk || name!==recoveryKey30) return false;
      const entry = lastEntry30(text);
      if (entry?.store!==key || entry.kind!=='disable') return false;
        if (action==='vacant control') assert.equal(c.storage.m.has(key),false);
        disk = new Map(c.storage.m);
        photos = new Map(idb.records);
        return true;
      });
      await assert.rejects(vault.disableEncryption(PASS),/Crash/);
      stop.mock.restore();
      vault._debug.reset(c.storage);
      c.storage.m = disk;
      idb.records.clear();
      for (const [id,row] of photos) idb.records.set(id,row);
      assert.equal(c.storage.getItem(key),null);
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
      const rows = () => wish ? db.load() : db.load().watches;
      assert.deepEqual(rows(),[]);
      let expected = original;
      if (action === 'merge') {
        if (wish) await db.merge([wanted]);
        else await db.restore(plain,'merge',db.load().revision);
        assert.deepEqual(rows(),[original[0]]);
      } else {
        if (wish) await db.save({...wanted,model:'Third'});
        else await db.add({...item,model:'Third'},db.load().revision);
        assert.deepEqual(rows().map(row=>row.model),['Third']);
        if (action === 'add then remove' || action === 'vacant control') {
          if (wish) await db.remove(rows()[0]);
          else await db.remove(rows()[0].id,db.load().revision);
          assert.deepEqual(rows(),[]);
        }
        expected = [...original,...rows()];
      }
      reopen();
      await vault.unlock(PASS);
      await vault.disableEncryption(PASS);
      assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),expected);
    });
  }
}

// Interrupt recovery after the cleaning marker, while both original rows
// remain visible. An ordinary writer can still edit or delete those rows.
for (const wish of [false,true]) for (const action of ['edit','remove','clear','replace']) {
  round8('R25 review '+(wish?'Wishlist':'collection')+' '+action+' before neutral write',async t=>{
    const {c,vault,original,second,snapshot,close,reopen} = await stoppedPublication24(t,wish,'written',false);
    reopen();
    await stopCleanup(t,c,vault,wish ? WISH : COLLECTION,true,snapshot);
    close();
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
    const rows = () => wish ? db.load() : db.load().watches;
    const remove = row => wish ? db.remove(row) : db.remove(row.id,db.load().revision);
    assert.deepEqual(rows(),original);
    if (action==='edit') {
      if (wish) await db.save({...second,target:3500},second);
      else await db.update({...second,notes:'Edited before cleanup'},db.load().revision);
    } else {
      await remove(second);
      if (action!=='remove') await remove(rows()[0]);
      if (action==='replace') {
        if (wish) await db.save({...wanted,model:'Third'});
        else await db.add({...item,model:'Third'},db.load().revision);
      }
    }
    const expected = rows();
    assert.deepEqual(expected.map(row=>row.model),{
      edit:['Digital','Second'],remove:['Digital'],clear:[],replace:['Third']
    }[action]);
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(rows(),expected);
  });
}

// A restart after retirement but before housekeeping must not strand
// an empty destination that prevents any later disable from committing.
for (const wish of [false,true]) {
  round8('R25 review restart after retiring marker for '+(wish?'Wishlist':'collection'),async t=>{
    const {c,vault,key,original,snapshot,close,reopen} = await stoppedPublication24(t,wish,'written',false);
    reopen();
    const remove = c.storage.m.delete.bind(c.storage.m);
    let paused = false;
    const stop = t.mock.method(c.storage.m,'delete',name=>{
      const done = remove(name);
      if (!paused && name===recoveryKey30 && done) {
        paused = true;
        snapshot();
        throw Error('Stopped after marker retirement');
      }
      return done;
    });
    try { await vault.unlock(PASS); }
    catch (error) { assert.match(error.message,/Stopped after marker retirement/); }
    stop.mock.restore();
    if (paused) {
      close();
      assert.equal(c.storage.getItem(recoveryKey30),null);
      reopen();
      await vault.unlock(PASS);
    }
    const rows = () => wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches;
    assert.deepEqual(rows(),original);
    await vault.disableEncryption(PASS);
    assert.deepEqual(rows(),original);
  });
}

// The extras write fails after publication. Compensating for it must preserve the original rows.
for (const key of [COLLECTION,WISH]) for (const mode of ['retry','save then reopen','stop during rollback']) {
  round8('R25 review '+mode+' after quota, '+key,async t=>{
    const {c,vault,plain,write,reopen,reload} = await retained13(t);
    const wish = key === WISH;
    if (wish) write([wanted,{...wanted,id:'second',model:'Second'}],WISH);
    else await addWatch(c,{...item,model:'Second'});
    const {openExtras,emptyExtras,addDays} = await load('assets/js/vault-wear-log.js');
    const extras = emptyExtras();
    for (let i=0;i<45;i++) extras.wear[addDays('2025-01-01',i)] = [c.id];
    openExtras(c.storage).save(extras);
    await vault.enableEncryption(PASS);
    const stopped = mode === 'stop during rollback';
    if (!stopped) write(wish ? [wanted] : plain,key);
    await reload();
    const rows = () => wish ? JSON.parse(c.storage.getItem(WISH)) : c.db.load().watches;
    assert.deepEqual(rows().map(r=>r.model),['Digital','Second']);
    await checkTightCapacity(c,vault,key);
    const usage = () => [...c.storage.m].reduce((n,[k,v])=>n+k.length+v.length,0);
    let limit, refused, snapshot;
    c.storage.failOn = (name,value) => {
      if (name==='mrtictoctalk:vault-extras:v1' && limit===undefined) {
        assert.ok(JSON.parse(c.storage.m.get(recoveryKey30)).some(entry=>entry.kind==='disable' && entry.store===key));
        limit = usage();
      }
      if (limit===undefined) return false;
      const old = c.storage.m.has(name) ? name.length+c.storage.m.get(name).length : 0;
      const full = usage()-old+name.length+value.length>limit;
      if (full) refused ??= name;
      if (refused && !snapshot && name===recoveryKey30 && lastEntry30(value)?.kind==='restore') {
        snapshot = new Map(c.storage.m);
      }
      return full;
    };
    await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/);
    c.storage.failOn = null;
    assert.equal(refused,'mrtictoctalk:vault-extras:v1');
    if (stopped) {
      // Stop at the first compensating journal write.
      assert.ok(snapshot);
      c.storage.m = snapshot;
      reopen();
      await vault.unlock(PASS);
    } else if (mode === 'save then reopen') {
      const state = c.db.load();
      await c.db.update({...state.watches[0],notes:'Updated'},state.revision);
      await reload();
    }
    await vault.disableEncryption(PASS);
    assert.deepEqual(rows().map(r=>r.model),['Digital','Second']);
  });
}

round8('R25 review date correction and separate polish keep both inspections at the corrected date', async t => {
  const {c,vault,plain,write,reload} = await retained13(t);
  const first = sameDayService('Inspection',100), second = sameDayService('Inspection',200);
  const corrected = {...first,cost:300}, moved = {...second,date:'2025-01-02'};
  const extra = sameDayService('Polish',100);
  plain.watches = [c.shared.vaultEdit({services:[first,second,moved]},c.watch)];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [c.shared.vaultEdit({services:[first,second]},c.watch)];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(),[first,second,moved]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  for (const services of [[corrected,second],[corrected,moved],[corrected,moved,extra]]) {
    const state = other.load();
    await other.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
    assert.deepEqual(other.load().watches[0].vault.services,services);
  }
  await reload();
  await vault.disableEncryption(PASS);
  const saved = history();
  assert.deepEqual(saved.filter(row=>row.cost===200),[moved,moved]);
  assert.deepEqual(saved.filter(row=>row.cost!==200).sort((a,b)=>a.cost-b.cost),[extra,corrected]);
});

round8('R25 review corrected Inspection and a separate clasp inspection preserve each cost during rollback', async t => {
  const c = await fixture(t), db = c.shared.openCollection(c.storage);
  const before = [sameDayService('Inspection',100),sameDayService('Inspection',100)];
  const written = [sameDayService('Inspection',800),sameDayService('Inspection',900)];
  const corrected = sameDayService('Inspection',300);
  const extra = sameDayService('Inspection completed at replacement clasp hinge',800);
  await db.update(c.shared.vaultEdit({services:before},c.watch),db.load().revision);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    const state = db.load();
    if (!require('node:util').isDeepStrictEqual(state.watches[0].vault.services,written)) return;
    c.onRead = null;
    await db.update(c.shared.vaultEdit({services:[corrected,written[1]]},state.watches[0]),state.revision);
    const edited = db.load();
    assert.deepEqual(edited.watches[0].vault.services,[corrected,written[1]]);
    const services = [...edited.watches[0].vault.services,extra];
    await db.update(c.shared.vaultEdit({services},edited.watches[0]),edited.revision);
    assert.deepEqual(db.load().watches[0].vault.services,[corrected,written[1],extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',/restored|kept|put back/i);
  assert.equal(c.onRead,null);
  assert.equal(c.backup.importJournalState(),'none');
  const saved = db.load().watches[0].vault.services;
  assert.deepEqual(saved.filter(row => row.description===extra.description),[extra]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection').sort((a,b) => a.cost-b.cost),[before[1],corrected]);
  assert.equal(saved.length,3);
});

for (const side of ['sibling','protected']) {
  round8('R25 review preserve '+side+'-only service when reconciling an independent copy',async t=>{
    const {c,vault,plain,reopen} = await retained13(t);
    const first = sameDayService('Pressure test',750);
    const second = {...sameDayService('Inspection',1200),date:'2025-02-01'};
    const third = {...sameDayService('New strap',3000),date:'2025-03-01'};
    const save = (db,fields) => db.update(c.shared.vaultEdit(fields,db.load().watches[0]),db.load().revision);
    const jobs = db => db.load().watches[0].vault.services;
    await save(c.db,{services:[first]});
    const original = {...plain,watches:c.db.load().watches};
    if (side==='protected') await save(c.db,{services:[first,second]});
    await vault.enableEncryption(PASS);
    reopen();
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    const db = c.shared.openCollection(sibling);
    await db.restore(original,'merge',db.load().revision);
    if (side==='sibling') await save(db,{services:[first,second]});
    await vault.unlock(PASS);
    assert.deepEqual(jobs(c.db),side==='protected'?[first,second]:[first]);
    assert.deepEqual(jobs(db),side==='protected'?[first]:[first,second]);
    if (side==='sibling') await save(db,{notes:'Edited outside'});
    else await save(db,{services:[first,third]});
    assert.deepEqual(jobs(db),side==='sibling'?[first,second]:[first,third]);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(jobs(db).sort((a,b)=>a.date.localeCompare(b.date)),
      side==='sibling'?[first,second]:[first,second,third]);
  });
}

round8('R25 review adding an unrelated conflict preserves both deferred note alternatives',async t=>{
  const {c,vault,plain,reopen} = await retained13(t);
  const base = {...c.watch,notes:'Original'};
  await c.db.update(base,c.db.load().revision);
  const merge = (db,fields) => db.restore({...plain,watches:[{...base,...fields}]},'merge',db.load().revision);
  await merge(c.db,{notes:'First alternative'});
  await vault.enableEncryption(PASS);
  reopen();
  const sibling = new MemoryStorage();
  sibling.m = c.storage.m;
  const db = c.shared.openCollection(sibling);
  await merge(db,{});
  await merge(db,{notes:'Other alternative'});
  await db.add({...item,model:'Later'},db.load().revision);
  c.storage.failOn = name => name === vault.SEALED_KEY;
  await vault.unlock(PASS);
  c.storage.failOn = null;
  const alternatives = db => db.load().conflicts.map(pair=>pair[1].notes).sort();
  assert.deepEqual(alternatives(c.db),['First alternative']);
  assert.deepEqual(alternatives(db),['Other alternative']);
  await merge(db,{model:'Different model',notes:'Third alternative'});
  assert.deepEqual(alternatives(db),['Other alternative','Third alternative']);
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/); return; }
  assert.deepEqual(alternatives(db),['First alternative','Other alternative','Third alternative']);
});

for (const queued of [false,true]) for (const variant of ['last service','one of two','later notes']) {
  const keep = variant !== 'last service';
  round8('R25 review shorter service history before first lock with sibling events, queued='+queued+', '+variant,async t => {
    // Browser tabs have separate Storage prototypes. Deliver the actual
    // changes to the setup tab either before or after its explicit lock.
    const previous = globalThis.addEventListener;
    let listener;
    globalThis.addEventListener = (type,fn) => {
      if (type === 'storage') listener = fn;
      else previous?.call(globalThis,type,fn);
    };
    t.after(()=>{
      if (previous) globalThis.addEventListener = previous;
      else delete globalThis.addEventListener;
    });
    const {c,vault,plain,write,reopen} = await retained13(t);
    const removed = {date:'2025-02-01',description:'Inspection',cost:1200,nextDate:''};
    const retained = keep ? [sameDayService('Pressure test',750)] : [];
    plain.watches = [c.shared.vaultEdit({services:[...retained,removed]},c.watch)];
    write();
    await vault.enableEncryption(PASS);
    const events = [];
    const old = {
      getItem: k => c.storage.m.get(k) ?? null,
      setItem: (k,v) => {
        events.push({storageArea:c.storage,key:k,oldValue:c.storage.m.get(k) ?? null,newValue:v});
        c.storage.m.set(k,v);
      },
      get length() { return c.storage.m.size; },
      key: i => [...c.storage.m.keys()][i] ?? null
    };
    const db = c.shared.openCollection(old);
    await db.restore(plain,'merge',db.load().revision);
    const history = () => db.load().watches[0].vault.services;
    const save = services => db.update(c.shared.vaultEdit({services},db.load().watches[0]),db.load().revision);
    assert.deepEqual(history(),[...retained,removed]);
    await save(retained);
    assert.deepEqual(history(),retained);
    const deliver = () => {
      for (const event of events) listener?.(event);
    };
    if (!queued) deliver();
    await vault.lock();
    if (queued) deliver();
    reopen();
    await vault.unlock(PASS);
    if (variant === 'later notes') {
      await db.update(c.shared.vaultEdit({notes:'Edited outside'},db.load().watches[0]),db.load().revision);
      assert.deepEqual(history(),retained);
      try { await vault.disableEncryption(PASS); }
      catch (error) { assert.match(error.message,/recovery/); return; }
      assert.deepEqual(history(),retained);
      return;
    }
    const exported = await c.backup.buildBundle(c);
    assert.deepEqual(exported.collection.watches[0].vault.services,retained);
    assert.deepEqual(c.db.load().watches[0].vault.services,retained);
  });
}

// Exercise the actual neutral write on both sides of the storage operation.
// A stopped cleanup must not rely on its final acknowledgement.
for (const wish of [false,true]) for (const boundary of ['verified','written']) {
  for (const action of ['delete before','add after','add then remove after']) {
    round8('R26 neutral write '+boundary+' '+(wish?'Wishlist ':'collection ')+action,async t=>{
      const {c,vault,key,original,snapshot,close,reopen} = await stoppedPublication24(t,wish,boundary,false);
      reopen();
      const before = action === 'delete before';
      await stopCleanup(t,c,vault,key,before,snapshot);
      close();
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
      const rows = () => wish ? db.load() : db.load().watches;
      assert.deepEqual(rows(),before ? original : []);
      let expected = [];
      if (before) await clearShared(c.storage,key);
      else {
        if (wish) await db.save({...wanted,model:'Third'});
        else await db.add({...item,model:'Third'},db.load().revision);
        assert.deepEqual(rows().map(row=>row.model),['Third']);
        if (action === 'add then remove after') {
          if (wish) await db.remove(rows()[0]);
          else await db.remove(rows()[0].id,db.load().revision);
          assert.deepEqual(rows(),[]);
        }
        expected = [...original,...rows()];
      }
      reopen();
      await vault.unlock(PASS);
      await vault.disableEncryption(PASS);
      assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),expected);
    });
  }
}

// Use the shared My Collection handle. The publisher has closed, so no
// listener in its realm can witness the revision or the empty placeholder.
for (const action of ['edit','remove','clear']) {
  round8('R26 review closed publisher, shared collection '+action,async t=>{
    const {c,vault,original,second,reopen} = await stoppedPublication24(t,false,'destination');
    const db = c.shared.openCollection();
    assert.deepEqual(db.load().watches,original);
    if (action === 'edit') await db.update({...second,notes:'Saved before recovery'},db.load().revision);
    else if (action === 'remove') await db.remove(second.id,db.load().revision);
    else await db.clear(db.load().revision);
    const expected = db.load().watches;
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(db.load().watches,expected);
  });
}

round8('R26 review shared writer adds a watch after neutral write before cleanup acknowledgement', async t => {
  const {c,vault,original,snapshot,close,reopen} = await stoppedPublication24(t,false,'written',false);
  reopen();
  await stopCleanup(t,c,vault,COLLECTION,false,snapshot);
  close();
  const db = c.shared.openCollection();
  assert.deepEqual(db.load().watches,[]);
  await db.add({...item,model:'Third'},db.load().revision);
  const added = db.load().watches;
  assert.deepEqual(added.map(w=>w.model),['Third']);
  reopen();
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
  assert.deepEqual(db.load().watches.sort((a,b)=>a.model.localeCompare(b.model)),[...original,...added]);
});

round8('R26 review shared backup excludes a pending rollback receipt', async t => {
  const c = await fixture(t);
  const db = c.shared.openCollection();
  const key = c.backup.IMPORT_JOURNAL_KEY;
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches[0].notes = 'Imported';
  c.onRead = async () => {
    const state = db.load();
    if (state.watches[0]?.notes !== 'Imported') return;
    c.onRead = null;
    await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
    throw Error('Verification interrupted');
  };
  let disk;
  const stop = crashWrite15(t,c.storage,(name,value)=>{
    if (name !== COLLECTION || restoredCollection(JSON.parse(c.storage.getItem(key)))?.after !== value) return false;
    disk = new Map(c.storage.m);
    return true;
  });
  await importRecords(c,source,'replace',/recovery copy/i);
  stop.mock.restore();
  assert.ok(disk);
  c.storage.m = disk;
  const journal = JSON.parse(c.storage.getItem(key));
  assert.equal(restoredCollection(journal).after, c.storage.getItem(COLLECTION));
  assert.ok(restoredCollection(journal).operation);
  const exported = JSON.parse(c.shared.backupText(db.load(),c.shared.today()));
  assert.deepEqual(exported.held,[]);
});

// An undo intent can be durable while the original publication is still visible.
for (const wish of [false,true]) for (const action of ['remove','edit']) {
  round8('R26 review '+(wish?'Wishlist':'collection')+' '+action+' after undo marker, before compensation', async t => {
    const {c,vault,write,reopen} = await retained13(t);
    const second = wish ? {...wanted,id:'second',model:'Second'} : await addWatch(c,{...item,model:'Second'});
    if (wish) write([wanted,second],WISH);
    const {openExtras,emptyExtras} = await load('assets/js/vault-wear-log.js');
    const extras = emptyExtras();
    extras.wear['2025-01-01'] = [c.id];
    openExtras(c.storage).save(extras);
    await vault.enableEncryption(PASS);
    const key = wish ? WISH : COLLECTION;
    c.storage.failOn = name => name === 'mrtictoctalk:vault-extras:v1';
    const stop = crashWrite15(t,c.storage,(name,text) => name===recoveryKey30 && lastEntry30(text).kind==='restore' && lastEntry30(text).store===key);
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    c.storage.failOn = null;
    vault._debug.reset(c.storage);
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
    const rows = () => wish ? db.load() : db.load().watches;
    assert.deepEqual(rows().map(row=>row.model),['Digital','Second']);
    if (action==='remove') {
      if (wish) await db.remove(second);
      else await db.remove(second.id,db.load().revision);
    } else {
      if (wish) await db.save({...second,target:3500},second);
      else await db.update({...second,notes:'User edit'},db.load().revision);
    }
    const expected = rows();
    assert.equal(expected.length,action==='remove'?1:2);
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(rows(),expected);
  });
}

for (const wish of [false,true]) for (const action of ['remove','edit']) {
  round8('R26 review '+(wish?'Wishlist':'collection')+' '+action+' survives quota on retry and restart', async t => {
    const {c,vault,write,reopen,reload,idb} = await retained13(t);
    const second = wish ? {...wanted,id:'second',model:'Second'} : await addWatch(c,{...item,model:'Second'});
    if (wish) write([wanted,second],WISH);
    await vault.enableEncryption(PASS);
    await reload();
    // Both plaintext stores have been published when the photo transaction aborts.
    await interruptPhotoPublication(c,vault,idb);
    assert.equal((wish ? JSON.parse(c.storage.m.get(WISH)) : JSON.parse(c.storage.m.get(COLLECTION)).watches).length,2);
    const other = new MemoryStorage();
    other.m = c.storage.m;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(other);
    const rows = () => wish ? db.load() : db.load().watches;
    const previous = globalThis.localStorage;
    let expected;
    try {
      globalThis.localStorage = other;
      assert.deepEqual(rows().map(row=>row.model),['Digital','Second']);
      if (action==='remove') {
        if (wish) await db.remove(second);
        else await db.remove(second.id,db.load().revision);
      } else {
        if (wish) await db.save({...second,target:3500},second);
        else await db.update({...second,notes:'User edit'},db.load().revision);
      }
      expected = rows();
    } finally { globalThis.localStorage = previous; }
    assert.equal(expected.length,action==='remove'?1:2);
    // Publication evidence must survive if the updated envelope does not fit.
    c.storage.failOn = name => name === vault.SEALED_KEY;
    await assert.rejects(vault.disableEncryption(PASS),/QuotaExceededError/);
    c.storage.failOn = null;
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(rows(),expected);
  });
}

// Reclaim of an agreed copy must be distinguishable from an explicit clear.
round8('R26 review reclaim must not delete the surviving Wishlist row on a later restart', async t=>{
  const {c,vault,write,reopen,idb} = await retained13(t);
  const second = {...wanted,id:'second',model:'Second'};
  write([wanted,second],WISH);
  await vault.enableEncryption(PASS);
  await interruptPhotoPublication(c,vault,idb);
  assert.deepEqual(JSON.parse(c.storage.m.get(WISH)),[wanted,second]);
  const db = (await load('app/wishlist.mjs')).openWishlist();
  await db.remove(second);
  await vault.flush();
  assert.deepEqual(db.load(),[wanted]);
  vault._debug.reset(c.storage);
  assert.deepEqual(db.load(),[wanted,second]);
  await db.remove(second);
  assert.deepEqual(db.load(),[wanted]);
  reopen();
  const remove = c.storage.m.delete.bind(c.storage.m);
  let stopped=false;
  const hook = t.mock.method(c.storage.m,'delete',name=>{
    const done = remove(name);
    if (name===WISH && done && c.storage.m.has(recoveryKey30)) {
      stopped=true;
      throw Error('Stopped after reclaim');
    }
    return done;
  });
  try { await vault.unlock(PASS); }
  catch (error) { assert.match(error.message,/Stopped after reclaim/); }
  hook.mock.restore();
  if (stopped) {
    reopen();
    await vault.unlock(PASS);
  }
  await vault.disableEncryption(PASS);
  assert.deepEqual(db.load(),[wanted]);
});

// A merge into an empty store can bring back one known ID. Keep the edit
// to that ID or stop for recovery with both copies intact.
for (const wish of [false,true]) for (const partial of [false,true]) {
  round8('R26 review independently restored second row edited before unlock '+(wish?'Wishlist':'collection')+' partial='+partial,async t=>{
    const {c,vault,plain,write,idb,reload,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted,{...wanted,id:'second',model:'Second'}],key);
    else await addWatch(c,{...item,model:'Second'},{services:[sameDayService('Pressure test',325)]});
    const original = wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches;
    await vault.enableEncryption(PASS);
    if (partial) {
      write(wish ? [wanted] : plain,key);
      await reload();
    }
    let disk,photos;
    const stop = crashWrite15(t,c.storage,(name,text)=>{
      if (disk || name!==recoveryKey30) return false;
      const entry = lastEntry30(text);
      if (entry?.store!==key || entry.kind!=='disable') return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
    const rows = () => wish ? db.load() : db.load().watches;
    assert.deepEqual(rows(),[]);
    const second = original[1];
    if (wish) await db.merge([second]);
    else await db.restore({...plain,watches:[second]},'merge',db.load().revision);
    assert.deepEqual(rows(),[second]);
    if (wish) await db.save({...second,target:3500},second);
    else await db.update({...second,notes:'New details'},db.load().revision);
    const edited = rows()[0];
    assert.equal(edited.id,second.id);
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch(error) {
      assert.match(error.message,/recovery/);
      const raw = JSON.parse(c.storage.m.get(key));
      assert.deepEqual((wish ? raw : raw.watches).find(row=>row.id===second.id),edited);
      return;
    }
    assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),[original[0],edited]);
  });
}

for (const wish of [false,true]) {
  round8('R26 review independent restore after neutral write followed by edit to '+(wish?'Wishlist':'collection'),async t=>{
    const {c,vault,key,original,plain,snapshot,close,reopen} = await stoppedPublication24(t,wish,'written',false);
    reopen();
    await stopCleanup(t,c,vault,key,false,snapshot);
    close();
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
    const rows = () => wish ? db.load() : db.load().watches;
    assert.deepEqual(rows(),[]);
    const second = original[1];
    if (wish) await db.merge([second]);
    else await db.restore({...plain,watches:[second]},'merge',db.load().revision);
    assert.deepEqual(rows(),[second]);
    if (wish) await db.save({...second,target:3500},second);
    else await db.update({...second,notes:'New details'},db.load().revision);
    const edited = rows()[0];
    assert.equal(edited.id,second.id);
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch(error) {
      assert.match(error.message,/recovery/);
      const raw = JSON.parse(c.storage.m.get(key));
      assert.deepEqual((wish ? raw : raw.watches).find(row=>row.id===second.id),edited);
      return;
    }
    assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),[original[0],edited]);
  });
}

round8('R26 review a prior year inspection must not consume a corrected service occurrence', async t => {
  const {c,vault,plain,write,reload} = await retained13(t);
  const original = sameDayService('Inspection',200);
  const corrected = {...original,cost:400};
  const added = {...original,date:'2024-11-01'};
  plain.watches = [c.shared.vaultEdit({services:[original,corrected]},c.watch)];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [c.shared.vaultEdit({services:[original]},c.watch)];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(),[original,corrected]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  for (const services of [[corrected],[added,corrected]]) {
    const state = other.load();
    await other.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
    assert.deepEqual(other.load().watches[0].vault.services,services);
  }
  await reload();
  await vault.disableEncryption(PASS);
  assert.deepEqual(history().sort((a,b)=>a.cost-b.cost),[added,corrected,corrected]);
});

round8('R26 review a Wishlist edit cannot mask a queued service removal and watch addition', async t => {
  const previous = globalThis.addEventListener;
  let listener;
  globalThis.addEventListener = (type,fn) => {
    if (type === 'storage') listener = fn;
    else previous?.call(globalThis,type,fn);
  };
  t.after(() => {
    if (previous) globalThis.addEventListener = previous;
    else delete globalThis.addEventListener;
  });
  const {c,vault,plain,write,reopen} = await retained13(t);
  plain.watches = [c.shared.vaultEdit({services:[sameDayService('Inspection',1200)]},c.watch)];
  write();
  write([wanted],WISH);
  await vault.enableEncryption(PASS);
  const events = [];
  const sibling = {
    getItem: key => c.storage.m.get(key) ?? null,
    setItem(key,newValue) {
      events.push({storageArea:c.storage,key,oldValue:this.getItem(key),newValue});
      c.storage.m.set(key,newValue);
    },
    get length() { return c.storage.m.size; },
    key: i => [...c.storage.m.keys()][i] ?? null
  };
  const db = c.shared.openCollection(sibling);
  await db.restore(plain,'merge',db.load().revision);
  const initial = db.load();
  await db.update(c.shared.vaultEdit({services:[]},initial.watches[0]),initial.revision);
  await db.add({...item,model:'Second'},db.load().revision);
  sibling.setItem(WISH,JSON.stringify([{...wanted,target:500}]));
  const expected = db.load().watches;
  assert.deepEqual(expected.map(row => row.model),['Digital','Second']);
  assert.deepEqual(expected[0].vault.services,[]);
  await vault.lock();
  for (const event of events) listener(event);
  reopen();
  await vault.unlock(PASS);
  const exported = await c.backup.buildBundle(c);
  assert.deepEqual(exported.collection.watches,expected);
  assert.deepEqual(c.db.load().watches,expected);
});

round8('R26 review punctuation on a service location does not retain the failed import cost', async t => {
  const c = await fixture(t), db = c.shared.openCollection(c.storage);
  const before = [sameDayService('Inspection',100),sameDayService('Inspection',100)];
  const written = [sameDayService('Inspection',800),sameDayService('Inspection',900)];
  const renamed = sameDayService('Inspection completed at service center.',800);
  const extra = sameDayService('Inspection',300);
  const save = services => {
    const state = db.load();
    return db.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
  };
  await save(before);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    if (!require('node:util').isDeepStrictEqual(db.load().watches[0].vault.services,written)) return;
    c.onRead = null;
    await save([renamed,written[1]]);
    await save([renamed,written[1],extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',/restored|kept|put back/i);
  assert.equal(c.onRead,null);
  assert.equal(c.backup.importJournalState(),'none');
  const saved = db.load().watches[0].vault.services;
  assert.deepEqual(saved.filter(row => row.description===renamed.description),[{...renamed,cost:100}]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection').sort((a,b) => a.cost-b.cost),[before[1],extra]);
});

for (const scenario of ['marker','publication','cleanup']) {
  round8('R27-9 malformed '+scenario+' is never a witness',async t=>{
    const {inspectLog} = await load('app/recovery-journal.mjs');
    const storage = new MemoryStorage();
    const marker = scenario === 'marker' ? '{bad' : JSON.stringify({
      nonce:'nonce', cleaning:Number(scenario === 'cleanup'),
      intent:{name:COLLECTION,vacant:1,verified:0}
    });
    storage.setItem(recoveryKey30,marker);
    storage.m.set(COLLECTION,'{bad');
    assert.equal(inspectLog(storage.getItem(recoveryKey30)),null);
    assert.equal(storage.getItem(recoveryKey30),marker);
    assert.equal(storage.getItem(COLLECTION),'{bad');
    if (scenario === 'marker') {
      assert.equal(inspectLog(storage.getItem(recoveryKey30)),null);
      assert.equal(storage.getItem(WISH),null);
      assert.equal(storage.getItem(recoveryKey30),marker);
    }
  });
}

round8('R27-1 distinct storage handle witnesses a published Collection before replacement',async t=>{
  const {c,vault,reopen,second} = await stoppedPublication24(t,false,'destination');
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const db = c.shared.openCollection(storage);
  await db.remove(second.id,db.load().revision);
  assert.equal(lastEntry30(storage.getItem(recoveryKey30)).store,COLLECTION);
  assert.ok(!db.load().watches.some(row=>row.id===second.id));
  const expected = db.load().watches;
  reopen();
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
  assert.deepEqual(c.db.load().watches,expected);
});

round8('R27-10 legacy pending rollback stays native until a shared edit witnesses it',async t=>{
  const c = await fixture(t);
  const token = crypto.randomUUID(), key = c.backup.IMPORT_JOURNAL_KEY;
  const owner = {key:'legacy',rollback:token,record:{model:'Owner'}};
  const data = JSON.parse(c.storage.getItem(COLLECTION));
  data.held = [owner,{rollback:token}];
  c.storage.m.set(COLLECTION,JSON.stringify(data));
  c.storage.setItem(key,JSON.stringify({rollbackToken:token,rollbackReceipt:0}));
  const db = c.shared.openCollection();
  assert.deepEqual(JSON.parse(c.shared.backupText(db.load())).held,[owner]);
  assert.deepEqual(JSON.parse(c.storage.m.get(COLLECTION)).held,data.held);
  await db.update({...c.watch,notes:'Later'},db.load().revision);
  assert.equal(JSON.parse(c.storage.getItem(key)).rollbackReceipt,1);
  assert.deepEqual(db.load().held,[owner]);
});

// A separate My Collection page has its own Storage prototype
// and shares the same localStorage bytes.
function otherCollectionPage27(c) {
  class PageStorage {
    get length() { return c.storage.m.size; }
    key(index) { return [...c.storage.m.keys()][index] ?? null; }
    getItem(key) { return c.storage.m.get(key) ?? null; }
    setItem(key, value) { c.storage.m.set(key, String(value)); }
    removeItem(key) { c.storage.m.delete(key); }
  }
  return c.shared.openCollection(new PageStorage());
}

async function interruptedRollback27(t) {
  const c = await fixture(t);
  const db = c.shared.openCollection();
  const key = c.backup.IMPORT_JOURNAL_KEY;
  const second = await addWatch(c,{...item,model:'Second'});
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [{...c.watch,notes:'Imported'}];
  c.onRead = async () => {
    const state = db.load();
    if (state.watches.length !== 1 || state.watches[0]?.notes !== 'Imported') return;
    c.onRead = null;
    await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
    throw Error('Verification interrupted');
  };
  let disk;
  const stop = crashWrite15(t,c.storage,(name,value)=>{
    if (name !== COLLECTION || restoredCollection(JSON.parse(c.storage.getItem(key)))?.after !== value) return false;
    disk = new Map(c.storage.m);
    return true;
  });
  await importRecords(c,source,'replace',/recovery copy/i);
  stop.mock.restore();
  assert.ok(disk);
  c.storage.m = disk;
  const journal = JSON.parse(disk.get(key));
  assert.equal(restoredCollection(journal).after, c.storage.getItem(COLLECTION));
  assert.ok(restoredCollection(journal).operation);
  assert.equal(c.backup.importJournalState(),'active');
  return {c,second,journal};
}

for (const action of ['delete restored watch','save same notes as failed import']) {
  round8('R27 review interrupted rollback then other My Collection page '+action,async t=>{
    const {c,second} = await interruptedRollback27(t);
    const db = otherCollectionPage27(c);
    const before = db.load();
    assert.deepEqual(before.watches.map(row=>row.model),['Digital','Second']);
    assert.equal(before.watches[0].brand,'Concurrent');
    assert.equal(before.watches[0].notes,'');
    if (action==='delete restored watch') await db.remove(second.id,before.revision);
    else await db.update({...before.watches[0],notes:'Imported'},before.revision);
    const expected = db.load().watches;
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(db.load().watches,expected);
  });
}

// Both tabs run the Vault hooks. The writer already waits for the
// collection lock when startup reads the pending recovery journal.
for (const legacy of [false,true]) {
  round8('R27 review queued writer witnesses rollback after journal read, legacy='+legacy,async t=>{
    const {c,second,journal} = await interruptedRollback27(t);
    const key = c.backup.IMPORT_JOURNAL_KEY;
    if (legacy) {
      const raw = JSON.parse(c.storage.m.get(COLLECTION));
      raw.held = [{rollback:restoredCollection(journal).operation}];
      c.storage.m.set(COLLECTION,JSON.stringify(raw));
    }
    const db = c.shared.openCollection();
    const state = db.load();
    assert.deepEqual(state.watches.map(row=>row.model),['Digital','Second']);
    const queued = Promise.withResolvers();
    const request = navigator.locks.request.bind(navigator.locks);
    let removal,recovery,witnessed=false;
    await navigator.locks.request(COLLECTION,async ()=>{
      removal = db.remove(second.id,state.revision);
      const hook = t.mock.method(navigator.locks,'request',(name,fn)=>{
        const result = request(name,fn);
        if (name===COLLECTION) queued.resolve();
        return result;
      });
      recovery = c.backup.recoverInterruptedImport(c.latestPhotos);
      await queued.promise;
      hook.mock.restore();
      const set = c.storage.m.set.bind(c.storage.m);
      t.mock.method(c.storage.m,'set',(name,value)=>{
        if (name===COLLECTION && JSON.parse(value).watches.length===1) {
          witnessed ||= restoredCollection(JSON.parse(c.storage.m.get(key) ?? 'null'))?.operation===journal.operation;
        }
        return set(name,value);
      });
    });
    const expected = (await removal).watches;
    await recovery;
    assert.ok(witnessed);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(db.load().watches,expected);
  });
}

for (const action of ['add','add then remove']) {
  round8('R27 review another page '+action+' after neutral write before cleaned',async t=>{
    const {c,vault,original,snapshot,close,reopen} = await stoppedPublication24(t,false,'written',false);
    reopen();
    await stopCleanup(t,c,vault,COLLECTION,false,snapshot);
    close();
    const db = otherCollectionPage27(c);
    assert.deepEqual(db.load().watches,[]);
    await db.add({...item,model:'Third'},db.load().revision);
    const added = db.load();
    assert.deepEqual(added.watches.map(w=>w.model),['Third']);
    if (action==='add then remove') await db.remove(added.watches[0].id,added.revision);
    const expected = [...original,...db.load().watches];
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(c.db.load().watches.sort((a,b)=>a.model.localeCompare(b.model)),expected);
  });
}

for (const wish of [false,true]) for (const partial of [false,true]) {
  for (const action of (partial ? ['add'] : ['add','add then remove'])) {
    round8('R27 review '+(wish?'Wishlist':'collection')+' '+action+' after compensation before undone, partial='+partial, async t => {
      const {c,vault,plain,write,reopen,reload} = await retained13(t);
      const key = wish ? WISH : COLLECTION, bit = wish ? 2 : 1;
      const second = wish ? {...wanted,id:'second',model:'Second'} : await addWatch(c,{...item,model:'Second'});
      if (wish) write([wanted,second],WISH);
      const original = wish ? [wanted,second] : c.db.load().watches;
      const {openExtras,emptyExtras} = await load('assets/js/vault-wear-log.js');
      const extras = emptyExtras();
      extras.wear['2025-01-01'] = [c.id];
      openExtras(c.storage).save(extras);
      await vault.enableEncryption(PASS);
      if (partial) {
        write(wish ? [wanted] : plain,key);
        await reload();
      }
      const operation = partial ? 'set' : 'delete';
      const apply = c.storage.m[operation].bind(c.storage.m);
      const hook = t.mock.method(c.storage.m,operation,(name,value)=>{
        const done = apply(name,value);
        const entry = lastEntry30(c.storage.m.get(recoveryKey30));
        if (name===key && entry?.kind==='restore' && entry.store===key) throw Error('Stopped after compensation');
        return done;
      });
      c.storage.failOn = name => name === 'mrtictoctalk:vault-extras:v1';
      await assert.rejects(vault.disableEncryption(PASS),/Stopped after compensation/);
      hook.mock.restore();
      c.storage.failOn = null;
      vault._debug.reset(c.storage);
      const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
      const rows = () => wish ? db.load() : db.load().watches;
      assert.deepEqual(rows(),partial ? [original[0]] : []);
      if (wish) await db.save({...wanted,model:'Third'});
      else await db.add({...item,model:'Third'},db.load().revision);
      const third = rows().find(row=>row.model==='Third');
      assert.ok(third);
      if (action==='add then remove') {
        if (wish) await db.remove(third);
        else await db.remove(third.id,db.load().revision);
      }
      const expected = action==='add' ? [...original,third] : original;
      reopen();
      await vault.unlock(PASS);
      await vault.disableEncryption(PASS);
      assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),expected);
    });
  }
}

round8('R27 review current Wishlist removal matching prior input before undo runs', async t => {
  const {c,vault,write,reopen,reload} = await retained13(t);
  const first = {id:wanted.id,...wanted};
  const second = {...wanted,id:'second',model:'Second'};
  write([first,second],WISH);
  const {openExtras,emptyExtras} = await load('assets/js/vault-wear-log.js');
  const extras = emptyExtras();
  extras.wear['2025-01-01'] = [c.id];
  openExtras(c.storage).save(extras);
  await vault.enableEncryption(PASS);
  write([first],WISH);
  await reload();
  const before = c.storage.m.get(WISH);
  assert.deepEqual(JSON.parse(before),[first]);
  c.storage.failOn = name => name === 'mrtictoctalk:vault-extras:v1';
  const stop = crashWrite15(t,c.storage,(name,text) => name===recoveryKey30 && lastEntry30(text).kind==='restore' && lastEntry30(text).store===WISH);
  await assert.rejects(vault.disableEncryption(PASS),/Crash/);
  stop.mock.restore();
  c.storage.failOn = null;
  vault._debug.reset(c.storage);
  const db = (await load('app/wishlist.mjs')).openWishlist();
  assert.deepEqual(db.load(),[first,second]);
  await db.remove(second);
  assert.deepEqual(db.load(),[first]);
  assert.equal(c.storage.m.get(WISH),before);
  reopen();
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
  assert.deepEqual(db.load(),[first]);
});

for (const wish of [false,true]) {
  round8('R27 review independent older merge preserves a newer '+(wish?'target':'service')+' after a prewrite stop', async t => {
    const {c,vault,plain,idb,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
    const rows = () => wish ? db.load() : db.load().watches;
    if (wish) await db.merge([wanted]);
    else await db.update(c.shared.vaultEdit({services:[]},c.watch),db.load().revision);
    const earlier = rows()[0];
    if (wish) await db.save({...earlier,target:3500},earlier);
    else await db.update(c.shared.vaultEdit({services:[sameDayService('Pressure test',325)]},earlier),db.load().revision);
    const expected = rows();
    assert.notDeepEqual(expected,[earlier]);
    await vault.enableEncryption(PASS);
    let disk,photos;
    const stop = crashWrite15(t,c.storage,(name,text)=>{
      if (disk || name!==recoveryKey30) return false;
      const entry = lastEntry30(text);
      if (entry?.store!==key || entry.kind!=='disable') return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    assert.deepEqual(rows(),[]);
    if (wish) await db.merge([earlier]);
    else await db.restore({...plain,watches:[earlier]},'merge',db.load().revision);
    assert.deepEqual(rows(),[earlier]);
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(rows(),expected);
  });
}

round8('R27 review an older merge into an empty destination does not delete unseen service history',async t=>{
  const {c,vault,key,second,plain,snapshot,close,reopen} = await stoppedPublication24(t,false,'written',false);
  reopen();
  await stopCleanup(t,c,vault,key,false,snapshot);
  close();
  const db = c.db;
  assert.deepEqual(db.load().watches,[]);
  const older = c.shared.vaultEdit({services:[]},second);
  await db.restore({...plain,watches:[older]},'merge',db.load().revision);
  assert.deepEqual(db.load().watches,[older]);
  reopen();
  await vault.unlock(PASS);
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/); return; }
  const saved = db.load().watches.find(row=>row.id===second.id);
  assert.deepEqual(saved.vault.services,second.vault.services);
});

round8('R27 review a same day addition must not consume a service after an earlier date correction', async t => {
  const {c,vault,plain,write,reload} = await retained13(t);
  const original = sameDayService('Inspection',200);
  const corrected = {...original,date:'2024-11-01'};
  const added = {...original,cost:400};
  plain.watches = [c.shared.vaultEdit({services:[original,corrected]},c.watch)];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [c.shared.vaultEdit({services:[original]},c.watch)];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(),[original,corrected]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  for (const services of [[corrected],[corrected,added]]) {
    const state = other.load();
    await other.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
    assert.deepEqual(other.load().watches[0].vault.services,services);
  }
  await reload();
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/); return; }
  assert.deepEqual(history().sort((a,b)=>a.cost-b.cost),[corrected,corrected,added]);
});

round8('R27 review appending a service location to a punctuated label restores the original cost', async t => {
  const c = await fixture(t), db = c.shared.openCollection(c.storage);
  const before = [sameDayService('Inspection.',100),sameDayService('Inspection.',100)];
  const written = [sameDayService('Inspection.',800),sameDayService('Inspection.',900)];
  const renamed = sameDayService('Inspection. Completed at service center',800);
  const extra = sameDayService('Inspection.',300);
  const save = services => {
    const state = db.load();
    return db.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
  };
  await save(before);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    if (!require('node:util').isDeepStrictEqual(db.load().watches[0].vault.services,written)) return;
    c.onRead = null;
    await save([renamed,written[1]]);
    await save([renamed,written[1],extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',/restored|kept|put back/i);
  assert.equal(c.onRead,null);
  assert.equal(c.backup.importJournalState(),'none');
  const saved = db.load().watches[0].vault.services;
  assert.deepEqual(saved.filter(row => row.description===renamed.description),[{...renamed,cost:100}]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection.').sort((a,b) => a.cost-b.cost),[before[1],extra]);
});

round8('R27 review a sibling event during first lock must survive the Wishlist observation', async t => {
  const previous = globalThis.addEventListener;
  let listener;
  globalThis.addEventListener = (type,fn) => {
    if (type === 'storage') listener = fn;
    else previous?.call(globalThis,type,fn);
  };
  t.after(() => {
    if (previous) globalThis.addEventListener = previous;
    else delete globalThis.addEventListener;
  });
  const {c,vault,plain,write,reopen} = await retained13(t);
  plain.watches = [c.shared.vaultEdit({services:[sameDayService('Inspection',1200)]},c.watch)];
  write();
  write([wanted],WISH);
  await vault.enableEncryption(PASS);
  const events = [];
  const sibling = {
    getItem: key => c.storage.m.get(key) ?? null,
    setItem(key,newValue) {
      events.push({storageArea:c.storage,key,oldValue:this.getItem(key),newValue});
      c.storage.m.set(key,newValue);
    },
    get length() { return c.storage.m.size; },
    key: i => [...c.storage.m.keys()][i] ?? null
  };
  const db = c.shared.openCollection(sibling);
  await db.restore(plain,'merge',db.load().revision);
  const initial = db.load();
  await db.update(c.shared.vaultEdit({services:[]},initial.watches[0]),initial.revision);
  await db.add({...item,model:'Second'},db.load().revision);
  sibling.setItem(WISH,JSON.stringify([{...wanted,target:500}]));
  const expected = db.load().watches;
  assert.deepEqual(expected.map(row => row.model),['Digital','Second']);
  assert.deepEqual(expected[0].vault.services,[]);
  // Dispatch the queued events while first lock waits for IndexedDB.
  const open = indexedDB.open.bind(indexedDB);
  let delivered;
  const hook = t.mock.method(indexedDB,'open',(...args) => {
    if (!delivered) require('node:timers').setTimeout(() => {
      delivered = vault.status().mode;
      for (const event of events) listener(event);
    },0);
    return open(...args);
  });
  await vault.lock();
  hook.mock.restore();
  assert.equal(delivered,'locking');
  reopen();
  await vault.unlock(PASS);
  const exported = await c.backup.buildBundle(c);
  assert.deepEqual(exported.collection.watches,expected);
  assert.deepEqual(c.db.load().watches,expected);
});

// A failed first write in a vacant store proves nothing about the writer.
for (const wish of [false,true]) {
  round8('R28-10 quota on vacant '+(wish?'Wishlist':'Collection')+' leaves no independent receipt',async t=>{
    const {c,vault,write,reopen,idb} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    if (wish) write([wanted,{...wanted,id:'second',model:'Second'}],key);
    else await addWatch(c,{...item,model:'Second'});
    const original = wish ? JSON.parse(c.storage.getItem(key)) : c.db.load().watches;
    await vault.enableEncryption(PASS);
    let disk, photos;
    const stop = crashWrite15(t,c.storage,(name,text)=>{
      if (disk || name!==recoveryKey30) return false;
      const entry = lastEntry30(text);
      if (entry?.store!==key || entry.kind!=='disable') return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection();
    assert.equal(c.storage.getItem(key),null);
    let refused = false;
    c.storage.failOn = name => {
      if (name!==key) return false;
      refused = true;
      assert.equal(c.storage.getItem(key),null);
      return true;
    };
    await assert.rejects(wish ? db.save({...wanted,model:'Third'}) :
      db.add({...item,model:'Third'},db.load().revision));
    c.storage.failOn = null;
    assert.ok(refused);
    assert.equal(c.storage.getItem(key),null);
    assert.equal(c.storage.getItem(key),null);
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(wish ? db.load() : db.load().watches,original);
  });
}

round8('R28-9 Wishlist change during first lock survives a pending Collection observation',async t=>{
  const previous = globalThis.addEventListener;
  let listener;
  globalThis.addEventListener = (type,fn) => {
    if (type === 'storage') listener = fn;
    else previous?.call(globalThis,type,fn);
  };
  t.after(()=>{
    if (previous) globalThis.addEventListener = previous;
    else delete globalThis.addEventListener;
  });
  const {c,vault,plain,write,reopen} = await retained13(t);
  write([wanted],WISH);
  await vault.enableEncryption(PASS);
  plain.watches[0].notes = 'Sibling';
  write();
  const open = indexedDB.open.bind(indexedDB);
  const updated = [{...wanted,target:500}];
  let delivered;
  const hook = t.mock.method(indexedDB,'open',(...args)=>{
    if (!delivered) {
      delivered = vault.status().mode;
      write(updated,WISH);
      listener({storageArea:c.storage,key:WISH,oldValue:null,newValue:JSON.stringify(updated)});
    }
    return open(...args);
  });
  await vault.lock();
  hook.mock.restore();
  assert.equal(delivered,'locking');
  reopen();
  await vault.unlock(PASS);
  assert.equal(c.db.load().watches[0].notes,'Sibling');
  assert.deepEqual(JSON.parse(c.storage.getItem(WISH)),updated);
});

for (const action of ['clear imported notes','merge one missing watch']) {
  round8('R28 review sibling can '+action+' before rollback writes the collection', async t => {
    const c = await fixture(t);
    const db = c.backup.openBackupCollection();
    const key = c.backup.IMPORT_JOURNAL_KEY;
    const second = await addWatch(c,{...item,model:'Second'});
    const third = await addWatch(c,{...item,model:'Third'});
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [{...c.watch,notes:'Imported',model:'Replacement'}];
    c.onRead = async () => {
      const state = db.load();
      if (state.watches.length !== 1 || state.watches[0]?.notes !== 'Imported') return;
      c.onRead = null;
      await db.update(c.shared.vaultEdit({brand:'Concurrent'},state.watches[0]),state.revision);
      throw Error('Verification interrupted');
    };
    // The journal has the rollback plan, but the collection still has
    // the failed replacement. No restored rows have been published.
    let disk;
    const stop = crashWrite15(t,c.storage,(name,value)=>{
      if (disk || name !== key || !restoredCollection(JSON.parse(value))) return false;
      disk = new Map(c.storage.m);
      return true;
    });
    await importRecords(c,source,'replace',/recovery copy/i);
    stop.mock.restore();
    assert.ok(disk);
    c.storage.m = disk;
    const journal = JSON.parse(disk.get(key)), before = db.load();
    assert.notEqual(restoredCollection(journal).after, before.revision);
    assert.equal(before.revision,restoredCollection(journal).before);
    assert.deepEqual(before.watches,[c.shared.vaultEdit({brand:'Concurrent'},source.watches[0])]);
    if (action==='clear imported notes') {
      await db.update(c.shared.vaultEdit({notes:''},before.watches[0]),before.revision);
    } else {
      await db.restore({...source,watches:[second]},'merge',before.revision);
    }
    assert.notEqual(restoredCollection(JSON.parse(c.storage.getItem(key))).after,c.storage.getItem(COLLECTION));
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.equal(c.storage.getItem('mrtictoctalk:app-before-replace:v1'),null);
    assert.deepEqual(db.load().watches,[{...c.watch,brand:'Concurrent'},second,third]);
  });
}

round8('R28 review recovery preserves a subsequent edit when rollback restored the same watch IDs',async t=>{
  const c = await fixture(t);
  const db = c.backup.openBackupCollection();
  const key = c.backup.IMPORT_JOURNAL_KEY;
  const second = await addWatch(c,{...item,model:'Second'});
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [{...c.watch,notes:'Imported'},{...second,model:'Replacement'}];
  c.onRead = async () => {
    const state = db.load();
    if (state.watches[0]?.notes !== 'Imported') return;
    c.onRead = null;
    await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
    throw Error('Verification interrupted');
  };
  let disk;
  const stop = crashWrite15(t,c.storage,(name,value)=>{
    if (name !== COLLECTION || restoredCollection(JSON.parse(c.storage.getItem(key)))?.after !== value) return false;
    disk = new Map(c.storage.m);
    return true;
  });
  await importRecords(c,source,'replace',/recovery copy/i);
  stop.mock.restore();
  assert.ok(disk);
  c.storage.m = disk;
  const sibling = otherCollectionPage27(c);
  const before = sibling.load();
  assert.deepEqual(before.watches,[{...c.watch,brand:'Concurrent'},second]);
  await sibling.update({...before.watches[0],notes:'Imported'},before.revision);
  const expected = sibling.load().watches;
  await c.backup.recoverInterruptedImport(c.latestPhotos);
  assert.equal(c.backup.importJournalState(),'none');
  assert.deepEqual(db.load().watches,expected);
});

// An interrupted disable has left a vacant Wishlist. A current writer
// saves there, but the following independent acknowledgement never lands.
for (const action of ['add','partial merge']) for (const failure of ['crash','quota']) {
  round8('R28 review Wishlist '+action+' before independent acknowledgement, '+failure, async t=>{
    const {c,vault,write,reopen,idb} = await retained13(t);
    const original = [wanted,{...wanted,id:'second',model:'Second'}];
    write(original,WISH);
    await vault.enableEncryption(PASS);
    let disk,photos;
    const stop = crashWrite15(t,c.storage,(name,text)=>{
      if (disk || name!==recoveryKey30) return false;
      const entry = lastEntry30(text);
      if (entry?.store!==WISH || entry.kind!=='disable') return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    assert.ok(disk);
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    const db = (await load('app/wishlist.mjs')).openWishlist();
    assert.equal(c.storage.getItem(WISH),null);
    const hook = failure==='crash' ? crashWrite15(t,c.storage,name=>name===WISH) : null;
    if (failure==='quota') c.storage.failOn = name=>name===recoveryKey30 && c.storage.m.has(WISH);
    try {
      if (action==='add') await db.save({...wanted,model:'Third'});
      else await db.merge([wanted]);
    } catch (error) { assert.match(error.message,/could not be saved/i); }
    hook?.mock.restore();
    c.storage.failOn = null;
    const written = db.load();
    assert.deepEqual(written.map(row=>row.model),[action==='add'?'Third':wanted.model]);
    const expected = action==='add' ? [...original,...written] : original;
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    assert.deepEqual(db.load().sort((a,b)=>a.model.localeCompare(b.model)),expected);
  });
}

// Stop after restoring a destination and before acknowledging the restore.
async function afterCompensation28(t,wish,partial) {
  const ctx = await retained13(t);
  const {c,vault,plain,write,reload} = ctx;
  const key = wish ? WISH : COLLECTION, bit = wish ? 2 : 1;
  const second = wish ? {...wanted,id:'second',model:'Second'} : await addWatch(c,{...item,model:'Second'});
  if (wish) write([wanted,second],WISH);
  const original = wish ? [wanted,second] : c.db.load().watches;
  const {openExtras,emptyExtras} = await load('assets/js/vault-wear-log.js');
  const extras = emptyExtras();
  extras.wear['2025-01-01'] = [c.id];
  openExtras(c.storage).save(extras);
  await vault.enableEncryption(PASS);
  if (partial) {
    write(wish ? [wanted] : plain,key);
    await reload();
  }
  const operation = partial ? 'set' : 'delete';
  const apply = c.storage.m[operation].bind(c.storage.m);
  const stop = t.mock.method(c.storage.m,operation,(name,value)=>{
    const done = apply(name,value);
    const entry = lastEntry30(c.storage.m.get(recoveryKey30));
    if (name===key && entry?.kind==='restore' && entry.store===key) throw Error('Stopped after compensation');
    return done;
  });
  c.storage.failOn = name => name === 'mrtictoctalk:vault-extras:v1';
  await assert.rejects(vault.disableEncryption(PASS),/Stopped after compensation/);
  stop.mock.restore();
  c.storage.failOn = null;
  vault._debug.reset(c.storage);
  return {...ctx,original,second};
}

// The sibling can hold its store lock while unlock waits for IndexedDB.
// Start it after unlock first reads the marker, preserving the real writer hooks.
async function editDuringUnlock28(t,{c,vault,reopen},wish,edit) {
  const sibling = new MemoryStorage();
  sibling.m = c.storage.m;
  const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.shared.openCollection(sibling);
  const run = async () => {
    const previous = globalThis.localStorage;
    try {
      if (wish) globalThis.localStorage = sibling;
      await edit(db,() => wish ? db.load() : db.load().watches);
    } finally { globalThis.localStorage = previous; }
  };
  reopen();
  let pending;
  const get = c.storage.m.get.bind(c.storage.m);
  const hook = t.mock.method(c.storage.m,'get',name=>{
    const result = get(name);
    if (!pending && name===recoveryKey30) pending = Promise.resolve().then(run);
    return result;
  });
  await vault.unlock(PASS);
  hook.mock.restore();
  assert.ok(pending);
  await pending;
  await vault.disableEncryption(PASS);
  return wish ? db.load() : c.db.load().watches;
}

for (const wish of [false,true]) for (const partial of [false,true]) {
  const name = (wish?'Wishlist':'Collection')+' compensation, partial='+partial;
  round8('R28 review add while unlocking after '+name,async t=>{
    const ctx = await afterCompensation28(t,wish,partial);
    const saved = await editDuringUnlock28(t,ctx,wish,async (db,rows)=>{
      assert.deepEqual(rows(),partial ? [ctx.original[0]] : []);
      if (wish) await db.save({...wanted,model:'Third'});
      else await db.add({...item,model:'Third'},db.load().revision);
      assert.ok(rows().some(row=>row.model==='Third'));
    });
    assert.deepEqual(saved.map(r=>r.model).sort(),['Digital','Second','Third']);
  });

  round8('R28 review merge then edit before unlocking after '+name,async t=>{
    const {c,vault,plain,original,second,reopen} = await afterCompensation28(t,wish,partial);
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
    const rows = () => wish ? db.load() : db.load().watches;
    assert.deepEqual(rows(),partial ? [original[0]] : []);
    if (wish) await db.merge(original);
    else await db.restore({...plain,watches:original},'merge',db.load().revision);
    assert.deepEqual(rows(),original);
    if (wish) await db.save({...second,target:3500},second);
    else await db.update({...second,notes:'Sibling edit'},db.load().revision);
    const expected = rows();
    assert.equal(wish ? expected[1].target : expected[1].notes,wish ? 3500 : 'Sibling edit');
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch(error) { assert.match(error.message,/recovery/i); return; }
    assert.deepEqual(rows(),expected);
  });
}

for (const wish of [false,true]) {
  round8('R28 review '+(wish?'Wishlist':'Collection')+' deletion while unlock holds a stale cleaning marker',async t=>{
    const ctx = await stoppedPublication24(t,wish,'written',false);
    const {c,vault,original,second,snapshot,close,reopen} = ctx;
    reopen();
    const bit = wish ? 2 : 1;
    const stop = crashWrite15(t,c.storage,(name,text)=>{
      if (name!==recoveryKey30 || lastEntry30(text)?.store!==(wish?WISH:COLLECTION)) return false;
      snapshot();
      return true;
    });
    await assert.rejects(vault.unlock(PASS),/Crash/);
    stop.mock.restore();
    close();
    const saved = await editDuringUnlock28(t,ctx,wish,async (db,rows)=>{
      assert.deepEqual(rows(),original);
      if (wish) await db.remove(second);
      else await db.remove(second.id,db.load().revision);
      assert.deepEqual(rows(),[original[0]]);
    });
    assert.deepEqual(saved,[original[0]]);
  });
}

// Pause the first lock's durable observation behind another holder of
// the envelope lock. A save in the same tab still reports success.
for (const wish of [false,true]) for (const action of ['add','delete']) {
  round8('R28 review successful '+(wish?'Wishlist':'Collection')+' '+action+' during first lock persists',async t=>{
    const {c,vault,plain,write,reopen} = await retained13(t);
    write([wanted],WISH);
    await vault.enableEncryption(PASS);
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = ()=>wish ? db.load() : db.load().watches;
    if (wish) {
      plain.watches[0].notes = 'Sibling edit';
      write();
    } else write([{...wanted,target:500}],WISH);
    let locking,expected,reader;
    const queued = Promise.withResolvers(), request = navigator.locks.request.bind(navigator.locks);
    await navigator.locks.request(vault.SEALED_KEY,async ()=>{
      const hook = t.mock.method(navigator.locks,'request',(name,fn)=>{
        const result = request(name,fn);
        if (name===vault.SEALED_KEY) queued.resolve();
        return result;
      });
      locking = vault.lock();
      await Promise.race([queued.promise,locking]);
      hook.mock.restore();
      assert.equal(vault.status().mode,'locking');
      // Another tab is next in line to read the envelope, ahead of the save.
      reader = request(vault.SEALED_KEY,()=>require('node:timers/promises').setTimeout(15));
      expected = rows();
      try {
        if (action==='add') {
          if (wish) await db.save({...wanted,model:'Second'});
          else await db.add({...item,model:'Second'},db.load().revision);
        } else if (wish) await db.remove(rows()[0]);
        else await db.remove(c.watch.id,db.load().revision);
      } catch (error) {
        // Refusing a late write is safe if the original still survives.
        assert.match(error.message,/lock|sav|stor|try again|busy/i);
        return;
      }
      expected = rows();
      assert.equal(expected.length,action==='add'?2:0);
    });
    await Promise.all([locking,reader]);
    assert.equal(vault.status().mode,'locked');
    reopen();
    await vault.unlock(PASS);
    const bundle = await c.backup.buildBundle(c);
    const exported = wish ? bundle.wishlist : bundle.collection.watches;
    assert.deepEqual({stored:rows(),exported},{stored:expected,exported:expected});
  });
}

for (const wish of [false,true]) for (const delayed of (wish ? [true] : [false,true])) {
  const label = wish ? 'Wishlist' : 'Collection';
  round8('R28 review '+label+' addition during first lock reaches the backup, delayed='+delayed,async t=>{
    const previous = globalThis.addEventListener;
    let listener;
    globalThis.addEventListener = (type,fn) => {
      if (type==='storage') listener = fn;
      else previous?.call(globalThis,type,fn);
    };
    t.after(()=>{
      if (previous) globalThis.addEventListener = previous;
      else delete globalThis.addEventListener;
    });
    const {c,vault,plain,write,reopen} = await retained13(t);
    write([wanted],WISH);
    await vault.enableEncryption(PASS);
    // Prepare the exact localStorage bytes for a merge from a sibling.
    const sibling = new MemoryStorage();
    const key = wish ? WISH : COLLECTION;
    if (wish) {
      const db = (await load('app/wishlist.mjs')).openWishlist();
      await (await load('app/wishlist.mjs')).openWishlist(sibling).merge([wanted,{...wanted,id:'second',model:'Second'}]);
      plain.watches[0].notes = 'Updated';
      write();
    } else {
      const db = c.shared.openCollection(sibling);
      await db.restore({...plain,watches:[c.watch,{...c.watch,id:'second',model:'Second'}]},'merge',db.load().revision);
      write([{...wanted,target:500}],WISH);
    }
    const text = sibling.getItem(key);
    const expected = wish ? JSON.parse(text) : JSON.parse(text).watches;
    assert.deepEqual(expected.map(row=>row.model),['Digital','Second']);
    const open = indexedDB.open.bind(indexedDB);
    let event,mode;
    const hook = t.mock.method(indexedDB,'open',(...args)=>{
      if (!event) {
        mode = vault.status().mode;
        assert.equal(c.storage.m.has(key),false);
        c.storage.m.set(key,text);
        event = {storageArea:c.storage,key,oldValue:null,newValue:text};
        if (!delayed) listener(event);
      }
      return open(...args);
    });
    await vault.lock();
    hook.mock.restore();
    assert.equal(mode,'locking');
    if (delayed) listener(event);
    reopen();
    await vault.unlock(PASS);
    const bundle = await c.backup.buildBundle(c);
    const rows = wish ? bundle.wishlist : bundle.collection.watches;
    const live = wish ? JSON.parse(c.storage.getItem(WISH)) : c.db.load().watches;
    assert.deepEqual({stored:live,exported:rows},{stored:expected,exported:expected});
  });
}

for (const action of ['merge old notes','merge old price','clear notes','clear price','set zero price','remove service','correct cost','delete restored watch','delete restored Wishlist watch']) {
  round8('R28 review unpublished independent copy '+action,async t=>{
    const {c,vault,plain,idb,reopen} = await retained13(t);
    const wish = action.includes('price') || action.includes('Wishlist'), key = wish ? WISH : COLLECTION;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.db;
    const rows = () => wish ? db.load() : db.load().watches;
    const job = sameDayService('Pressure test',325);
    if (wish) await db.merge([{...wanted,target:2000}]);
    else await db.update(c.shared.vaultEdit({services:[job]}, {...c.watch,notes:'Earlier'}),db.load().revision);
    const earlier = rows()[0];
    if (wish) await db.save({...earlier,target:3500},earlier);
    else await db.update({...earlier,notes:'Protected'},db.load().revision);
    const original = rows()[0];
    assert.notDeepEqual(original,earlier);
    await vault.enableEncryption(PASS);
    let disk,photos;
    const stop = crashWrite15(t,c.storage,(name,text)=>{
      if (disk || name!==recoveryKey30) return false;
      const entry = lastEntry30(text);
      if (entry?.store!==key || entry.kind!=='disable') return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    assert.deepEqual(rows(),[]);
    const stale = action.startsWith('merge');
    const restored = stale ? earlier : original;
    if (wish) await db.merge([restored]);
    else await db.restore({...plain,watches:[restored]},'merge',db.load().revision);
    assert.deepEqual(rows(),[restored]);
    if (!stale) {
      if (action.startsWith('delete')) {
        if (wish) await db.remove(restored);
        else await db.remove(restored.id,db.load().revision);
        assert.deepEqual(rows(),[]);
      } else if (wish) await db.save({...restored,target:action==='clear price' ? null : 0},restored);
      else if (action==='clear notes') await db.update({...restored,notes:''},db.load().revision);
      else await db.update(c.shared.vaultEdit({services:action==='remove service' ? [] : [{...job,cost:400}]},restored),db.load().revision);
      assert.notDeepEqual(rows(),[original]);
    }
    const expected = stale ? [original] : rows();
    const pending = rows();
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch (error) {
      assert.match(error.message,/recovery/);
      const raw = JSON.parse(c.storage.m.get(key));
      assert.deepEqual(wish ? raw : raw.watches,pending);
      return;
    }
    assert.deepEqual(rows(),expected);
  });
}

round8('R28 review a same day addition with a planned next service must not consume a service after an earlier date correction', async t => {
  const {c,vault,plain,write,reload} = await retained13(t);
  const original = {...sameDayService('Inspection',200),nextDate:'2026-06-01'};
  const corrected = {...original,date:'2024-11-01'};
  const added = {...original,cost:400};
  plain.watches = [c.shared.vaultEdit({services:[original,corrected]},c.watch)];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [c.shared.vaultEdit({services:[original]},c.watch)];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(),[original,corrected]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  for (const services of [[corrected],[corrected,added]]) {
    const state = other.load();
    await other.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
    assert.deepEqual(other.load().watches[0].vault.services,services);
  }
  await reload();
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/); return; }
  assert.deepEqual(history().sort((a,b)=>a.cost-b.cost),[corrected,corrected,added]);
});

round8('R28 review two spaces when appending a service location to a punctuated label restores the original cost', async t => {
  const c = await fixture(t), db = c.shared.openCollection(c.storage);
  const before = [sameDayService('Inspection.',100),sameDayService('Inspection.',100)];
  const written = [sameDayService('Inspection.',800),sameDayService('Inspection.',900)];
  const renamed = sameDayService('Inspection.  Completed at service center',800);
  const extra = sameDayService('Inspection.',300);
  const save = services => {
    const state = db.load();
    return db.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
  };
  await save(before);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    if (!require('node:util').isDeepStrictEqual(db.load().watches[0].vault.services,written)) return;
    c.onRead = null;
    await save([renamed,written[1]]);
    await save([renamed,written[1],extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',/restored|kept|put back/i);
  assert.equal(c.onRead,null);
  assert.equal(c.backup.importJournalState(),'none');
  const saved = db.load().watches[0].vault.services;
  assert.deepEqual(saved.filter(row => row.description===renamed.description),[{...renamed,cost:100}]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection.').sort((a,b) => a.cost-b.cost),[before[1],extra]);
});


// Round 29 additions (Perplexity non blocking note, confirmed locally on 8056f1d0).
// The destination write succeeds, then the independent acknowledgement write
// to the disable marker fails. The caller reports a failed save although the
// data landed, and a retry of the same add creates a duplicate row.


async function ackFailsAfterWrite29(t, key) {
  const ctx = await retained13(t);
  const {c,vault,write,idb} = ctx;
  write([wanted,{...wanted,id:'second',model:'Second'}],WISH);
  await vault.enableEncryption(PASS);
  let disk,photos;
  const stop = crashWrite15(t,c.storage,(name,text)=>{
    if (disk || name!==recoveryKey30) return false;
    const intent = lastEntry30(text);
    if (intent?.store!==key || intent.kind!=='disable') return false;
    disk = new Map(c.storage.m);
    photos = new Map(idb.records);
    return true;
  });
  await assert.rejects(vault.disableEncryption(PASS),/Crash/);
  stop.mock.restore();
  assert.ok(disk);
  vault._debug.reset(c.storage);
  c.storage.m = disk;
  idb.records.clear();
  for (const [id,row] of photos) idb.records.set(id,row);
  return ctx;
}

round8('R29 review Wishlist add retry after a failed acknowledgement must not duplicate the saved watch', async t => {
  const {c,vault,reopen} = await ackFailsAfterWrite29(t,WISH);
  const db = (await load('app/wishlist.mjs')).openWishlist();
  assert.equal(c.storage.getItem(WISH),null);
  const failedAck = crashWrite15(t,c.storage,name=>name===WISH);
  try { await db.save({...wanted,model:'Third'}); } catch { /* A reported failure is acceptable only if a retry stays safe. */ }
  failedAck.mock.restore();
  assert.deepEqual(db.load().map(row=>row.model),['Third']);
  try { await db.save({...wanted,model:'Third'}); } catch { /* ignored */ }
  assert.equal(db.load().filter(row=>row.model==='Third').length,1);
  reopen();
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
  assert.deepEqual(db.load().map(row=>row.model).sort(),['Digital','Second','Third']);
});

round8('R29 review Collection add retry after a failed acknowledgement must not duplicate the saved watch', async t => {
  const {c,vault,reopen} = await ackFailsAfterWrite29(t,COLLECTION);
  const db = c.backup.openBackupCollection();
  assert.deepEqual(db.load().watches,[]);
  const failedAck = crashWrite15(t,c.storage,name=>name===COLLECTION);
  try { await db.add({...item,model:'Third'}, db.load().revision); } catch { /* A reported failure is acceptable only if a retry stays safe. */ }
  failedAck.mock.restore();
  assert.deepEqual(db.load().watches.map(row=>row.model),['Third']);
  try { await db.add({...item,model:'Third'}, db.load().revision); } catch { /* ignored */ }
  assert.equal(db.load().watches.filter(row=>row.model==='Third').length,1);
  reopen();
  await vault.unlock(PASS);
  try { await vault.disableEncryption(PASS); } catch (error) { assert.match(error.message,/recovery/i); }
  assert.equal(c.db.load().watches.filter(row=>row.model==='Third').length,1);
});

// The exact text "rollback" can occur in owner data without being a
// receipt. Clearing the imported note must not hide the missing watch.
for (const sameIds of [false,true]) for (const marker of ['owner text','owner held record']) {
  round8('R29 followup rollback after prepublication edit with '+marker+', sameIds='+sameIds,async t=>{
    const c = await fixture(t);
    const db = c.backup.openBackupCollection();
    const key = c.backup.IMPORT_JOURNAL_KEY;
    const second = await addWatch(c,{...item,model:'Second'});
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [{...c.watch,notes:marker==='owner text'?'rollback':'Imported'}];
    if (sameIds) source.watches.push({...second,model:'Replacement'});
    if (marker==='owner held record') source.held = [{key:'legacy',rollback:'Owner note',record:{model:'Owner'}}];
    c.onRead = async ()=>{
      const state = db.load();
      if (!state.watches[0]?.notes) return;
      c.onRead = null;
      await db.update(c.shared.vaultEdit({brand:'Concurrent'},state.watches[0]),state.revision);
      throw Error('Verification interrupted');
    };
    let disk;
    const stop = crashWrite15(t,c.storage,(name,value)=>{
      if (disk || name!==key || !restoredCollection(JSON.parse(value))) return false;
      disk = new Map(c.storage.m);
      return true;
    });
    await importRecords(c,source,'replace',/recovery copy/i);
    stop.mock.restore();
    assert.ok(disk);
    c.storage.m = disk;
    const journal = JSON.parse(disk.get(key)), before = db.load();
    assert.notEqual(restoredCollection(journal).after, before.revision);
    assert.equal(before.revision,restoredCollection(journal).before);
    assert.deepEqual(before.watches,[c.shared.vaultEdit({brand:'Concurrent'},source.watches[0]),...source.watches.slice(1)]);
    await db.update(c.shared.vaultEdit({notes:''},before.watches[0]),before.revision);
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.equal(c.storage.getItem('mrtictoctalk:app-before-replace:v1'),null);
    assert.deepEqual(db.load().watches,[{...c.watch,brand:'Concurrent'},second]);
  });
}

// As in R27 and R28, test the app recovery decision after a page reserializes the restored data.
for (const action of ['delete only','edit then delete','delete twice']) {
  round8('R29 followup postpublication rollback '+action,async t=>{
    const c = await fixture(t);
    const db = c.backup.openBackupCollection();
    const key = c.backup.IMPORT_JOURNAL_KEY;
    const second = await addWatch(c,{...item,model:'Second'});
    const third = await addWatch(c,{...item,model:'Third'});
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [action==='delete only'?c.watch:{...c.watch,notes:'Imported'}];
    c.onRead = async ()=>{
      const state = db.load();
      if (state.watches.length!==1) return;
      c.onRead = null;
      await db.update({...state.watches[0],brand:'Concurrent'},state.revision);
      throw Error('Verification interrupted');
    };
    let disk;
    const stop = crashWrite15(t,c.storage,(name,value)=>{
      if (name!==COLLECTION || restoredCollection(JSON.parse(c.storage.getItem(key)))?.after!==value) return false;
      disk = new Map(c.storage.m);
      return true;
    });
    await importRecords(c,source,'replace',/recovery copy/i);
    stop.mock.restore();
    assert.ok(disk);
    c.storage.m = disk;
    const sibling = otherCollectionPage27(c);
    const before = sibling.load();
    assert.deepEqual(before.watches,[{...c.watch,brand:'Concurrent'},second,third]);
    if (action==='edit then delete') await sibling.update({...before.watches[0],notes:'Later'},before.revision);
    await sibling.remove(second.id,sibling.load().revision);
    if (action==='delete twice') await sibling.remove(third.id,sibling.load().revision);
    const expected = sibling.load().watches;
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(db.load().watches,expected);
  });
}

round8('R29 followup Collection older merge after a failed independent acknowledgement',async t=>{
  const {c,vault,plain,reopen} = await ackFailsAfterWrite29(t,COLLECTION);
  const db = c.backup.openBackupCollection();
  assert.deepEqual(db.load().watches,[]);
  const older = {...c.watch,model:'Previous model'};
  const failedAck = crashWrite15(t,c.storage,name=>name===COLLECTION);
  try { await db.restore({...plain,watches:[older]},'merge',db.load().revision); }
  catch (error) { assert.match(error.message,/stor|sav/i); }
  failedAck.mock.restore();
  assert.deepEqual(db.load().watches,[older]);
  reopen();
  await vault.unlock(PASS);
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/i); return; }
  assert.deepEqual(db.load().watches,[c.watch]);
});

for (const wish of [false,true]) {
  round8('R29 followup '+(wish?'Wishlist':'Collection')+' interrupted first add with another insertion before retry',async t=>{
    const key = wish ? WISH : COLLECTION;
    const {c,vault,reopen} = await ackFailsAfterWrite29(t,key);
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = () => wish ? db.load() : db.load().watches;
    const add = model => wish ? db.save({...wanted,model}) : db.add({...item,model},db.load().revision);
    assert.deepEqual(rows(),[]);
    let disk;
    const stop = crashWrite15(t,c.storage,name=>{
      if (disk || name!==key) return false;
      disk = new Map(c.storage.m);
      return true;
    });
    try { await add('Third'); } catch { /* The first call was interrupted. */ }
    stop.mock.restore();
    assert.ok(disk);
    c.storage.m = disk;
    assert.deepEqual(rows().map(row=>row.model),['Third']);
    await add('Fourth');
    assert.deepEqual(rows().map(row=>row.model).sort(),['Fourth','Third']);
    try { await add('Third'); } catch { /* A duplicate retry can be refused. */ }
    reopen();
    await vault.unlock(PASS);
    await vault.disableEncryption(PASS);
    const models = rows().map(row=>row.model).sort();
    assert.deepEqual(models,wish?['Digital','Fourth','Second','Third']:['Digital','Fourth','Third']);
  });
}

// A current writer loads a tagged partial compensation, removes the only
// watch it saw, then adds an independent row before recovery resumes.
for (const wish of [false,true]) {
  round8('R29 followup '+(wish?'Wishlist':'Collection')+' remove then add after tagged compensation', async t=>{
    const {c,vault,original,reopen} = await afterCompensation28(t,wish,true);
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = () => wish ? db.load() : db.load().watches;
    assert.deepEqual(rows(),[original[0]]);
    if (wish) await db.remove(original[0]);
    else await db.remove(original[0].id,db.load().revision);
    assert.deepEqual(rows(),[]);
    if (wish) await db.save({...wanted,model:'Third'});
    else await db.add({...item,model:'Third'},db.load().revision);
    assert.deepEqual(rows().map(row=>row.model),['Third']);
    const expected = [original[1],rows()[0]];
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/i); return; }
    assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),expected);
  });
}

// A stale backup is still stale after another new, unrelated watch is saved.
for (const wish of [false,true]) for (const partial of [false,true]) {
  round8('R29 followup '+(wish?'Wishlist':'Collection')+' older merge then unrelated add after compensation, partial='+partial,async t=>{
    const {c,vault,plain,original,second,reopen} = await afterCompensation28(t,wish,partial);
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = () => wish ? db.load() : db.load().watches;
    const older = {...second,model:'Prior name'};
    if (wish) await db.merge([older]);
    else await db.restore({...plain,watches:[older]},'merge',db.load().revision);
    assert.deepEqual(rows(),partial ? [original[0],older] : [older]);
    if (wish) await db.save({...wanted,model:'Third'});
    else await db.add({...item,model:'Third'},db.load().revision);
    const added = rows().find(row=>row.model==='Third');
    assert.ok(added);
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/i); return; }
    assert.deepEqual(rows().sort((a,b)=>a.model.localeCompare(b.model)),[...original,added]);
  });
}

// Cleanup stopped with its neutral placeholder still present. Use the
// current app writers to merge a known row and then edit or remove it.
for (const wish of [false,true]) for (const action of ['delete','correct','older merge']) {
  round8('R29 followup '+(wish?'Wishlist':'Collection')+' neutral recovery after '+action,async t=>{
    const {c,vault,key,original,plain,snapshot,close,reopen} = await stoppedPublication24(t,wish,'written',false);
    reopen();
    // Cleanup now removes the published value directly. Stop after the
    // deletion but before the recovery entry has been retired.
    const remove = c.storage.m.delete.bind(c.storage.m);
    const stop = t.mock.method(c.storage.m,'delete',name=>{
      const result = remove(name);
      if (name===key) { snapshot(); throw Error('Crash during cleanup'); }
      return result;
    });
    await assert.rejects(vault.unlock(PASS),/Crash/);
    stop.mock.restore();
    close();
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = () => wish ? db.load() : db.load().watches;
    assert.deepEqual(rows(),[]);
    const second = original[1];
    const restored = action==='older merge' ? {...second,model:'Older'} : second;
    if (wish) await db.merge([restored]);
    else await db.restore({...plain,watches:[restored]},'merge',db.load().revision);
    assert.deepEqual(rows(),[restored]);
    if (action==='delete') {
      if (wish) await db.remove(second);
      else await db.remove(second.id,db.load().revision);
      assert.deepEqual(rows(),[]);
    } else if (action==='correct') {
      if (wish) await db.save({...second,target:0},second);
      else await db.update(c.shared.vaultEdit({services:[sameDayService('Pressure test',400)]},second),db.load().revision);
      assert.notDeepEqual(rows(),[second]);
    }
    const expected = action==='older merge' ? original : [original[0],...rows()];
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/i); return; }
    assert.deepEqual(rows(),expected);
  });
}

// A storage event proves a write landed. A merge from an earlier backup
// into an empty store did not see the newer protected field.
for (const wish of [false,true]) for (const action of ['older merge','partial addition','before lock addition']) {
  round8('R29 followup '+(wish?'Wishlist':'Collection')+' first lock '+action,async t=>{
    const previous = globalThis.addEventListener;
    let listener;
    globalThis.addEventListener = (type,fn) => {
      if (type==='storage') listener = fn;
      else previous?.call(globalThis,type,fn);
    };
    t.after(()=>{
      if (previous) globalThis.addEventListener = previous;
      else delete globalThis.addEventListener;
    });
    const {c,vault,plain,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = ()=>wish ? db.load() : db.load().watches;
    if (wish) await db.merge([{...wanted,target:2000}]);
    else await db.update({...c.watch,notes:'Earlier'},db.load().revision);
    const earlier = rows()[0];
    if (wish) await db.save({...earlier,target:3500},earlier);
    else await db.update({...earlier,notes:'Protected'},db.load().revision);
    if (action==='partial addition') {
      if (wish) await db.merge([{...wanted,id:'second',model:'Second'}]);
      else await db.add({...item,model:'Second'},db.load().revision);
    }
    const original = rows();
    await vault.enableEncryption(PASS);
    if (action!=='before lock addition') await vault.lock();
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    assert.equal(sibling.getItem(key),null);
    const third = {...original[0],id:'third',model:'Third'};
    const incoming = action==='older merge' ? [earlier] : [original[0],third];
    if (wish) await (await load('app/wishlist.mjs')).openWishlist(sibling).merge(incoming);
    else {
      const writer = c.shared.openCollection(sibling);
      await writer.restore({...plain,watches:incoming},'merge',writer.load().revision);
    }
    const text = sibling.getItem(key);
    assert.deepEqual(wish ? JSON.parse(text) : JSON.parse(text).watches,incoming);
    listener({storageArea:c.storage,key,oldValue:null,newValue:text});
    if (action==='before lock addition') await vault.lock();
    reopen();
    await vault.unlock(PASS);
    const expected = action==='older merge' ? original : [...original,third];
    const bundle = await c.backup.buildBundle(c);
    const exported = wish ? bundle.wishlist : bundle.collection.watches;
    const live = rows();
    assert.deepEqual({live,exported},{live:expected,exported:expected});
  });
}

// The sibling merges a real older backup and then edits a different field.
// Its predecessor differs from the protected row in one unedited field.
for (const action of ['new service','new notes','new Wishlist target']) {
  round8('R29 followup edit after independent older merge preserves '+action,async t=>{
    const {c,vault,plain,write,idb,reopen} = await retained13(t);
    const wish = action.includes('Wishlist'), key = wish ? WISH : COLLECTION;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = () => wish ? db.load() : db.load().watches;
    if (wish) write([wanted],WISH);
    const earlier = rows()[0];
    if (wish) await db.save({...earlier,model:'Updated'},earlier);
    else await db.update({...earlier,model:'Updated'},db.load().revision);
    const protectedRow = rows()[0];
    assert.equal(protectedRow.model,'Updated');
    await vault.enableEncryption(PASS);
    let disk,photos;
    const stop = crashWrite15(t,c.storage,(name,text)=>{
      if (disk || name!==recoveryKey30) return false;
      const entry = lastEntry30(text);
      if (entry?.store!==key || entry.kind!=='disable') return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    assert.ok(disk);
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    assert.deepEqual(rows(),[]);
    if (wish) await db.merge([earlier]);
    else await db.restore(plain,'merge',db.load().revision);
    assert.deepEqual(rows(),[earlier]);
    const change = action==='new service' ? {services:[sameDayService('Regulation',550)]} : {notes:'Sibling note'};
    if (wish) await db.save({...earlier,target:3500},earlier);
    else await db.update(c.shared.vaultEdit(change,earlier),db.load().revision);
    const edited = rows()[0];
    assert.notDeepEqual(edited,earlier);
    const expected = {...edited,model:protectedRow.model};
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch (error) {
      assert.match(error.message,/recovery/i);
      const saved = JSON.parse(c.storage.m.get(key));
      assert.deepEqual(wish ? saved : saved.watches,[edited]);
      return;
    }
    assert.deepEqual(rows(),[expected]);
  });
}

// An interrupted disable moved an earlier partial input out of the way.
// A merge into the vacancy has not seen those rows, even for shared IDs.
for (const wish of [false,true]) {
  round8('R29 followup '+(wish?'Wishlist':'Collection')+' older merge after a partial input was removed',async t=>{
    const {c,vault,plain,write,reload,reopen,idb} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = () => wish ? db.load() : db.load().watches;
    if (wish) await db.merge([{...wanted,target:1500}]);
    else await db.update({...c.watch,notes:'Earlier'},db.load().revision);
    const earlier = rows()[0];
    if (wish) {
      await db.save({...earlier,target:3500},earlier);
      await db.merge([{...wanted,id:'second',model:'Second'}]);
    } else {
      await db.update({...earlier,notes:'Protected'},db.load().revision);
      await db.add({...item,model:'Second'},db.load().revision);
    }
    const expected = rows();
    await vault.enableEncryption(PASS);
    write(wish ? [expected[0]] : {...plain,watches:[expected[0]]},key);
    await reload();
    assert.deepEqual(rows(),expected);
    let disk,photos;
    const stop = crashWrite15(t,c.storage,(name,text)=>{
      if (disk || name!==recoveryKey30) return false;
      const entry = lastEntry30(text);
      if (entry?.store!==key || entry.kind!=='disable') return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    assert.ok(disk);
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    assert.deepEqual(rows(),[]);
    if (wish) await db.merge([earlier]);
    else await db.restore({...plain,watches:[earlier]},'merge',db.load().revision);
    assert.deepEqual(rows(),[earlier]);
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch(error) { assert.match(error.message,/recovery/i); return; }
    assert.deepEqual(rows(),expected);
  });
}

round8('R29 followup a prior year service must not consume a corrected next service date', async t => {
  const {c,vault,plain,write,reload} = await retained13(t);
  const original = {...sameDayService('Inspection',200),nextDate:'2026-06-01'};
  const corrected = {...original,nextDate:'2026-03-01'};
  const added = {...original,date:'2024-11-01'};
  plain.watches = [c.shared.vaultEdit({services:[original,corrected]},c.watch)];
  write();
  await vault.enableEncryption(PASS);
  plain.watches = [c.shared.vaultEdit({services:[original]},c.watch)];
  plain.revision = 'retained';
  write();
  await reload();
  const history = () => c.db.load().watches[0].vault.services;
  assert.deepEqual(history(),[original,corrected]);
  const storage = new MemoryStorage();
  storage.m = c.storage.m;
  const other = c.shared.openCollection(storage);
  for (const services of [[corrected],[corrected,added]]) {
    const state = other.load();
    await other.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
    assert.deepEqual(other.load().watches[0].vault.services,services);
  }
  await reload();
  try { await vault.disableEncryption(PASS); }
  catch (error) { assert.match(error.message,/recovery/); return; }
  assert.deepEqual(history().sort((a,b)=>b.date.localeCompare(a.date)),[corrected,corrected,added]);
});

round8('R29 followup a completion label and a new next service date restore the original cost', async t => {
  const c = await fixture(t), db = c.backup.openBackupCollection();
  const before = [sameDayService('Inspection.',100),sameDayService('Inspection.',100)];
  const written = [sameDayService('Inspection.',800),sameDayService('Inspection.',900)];
  const renamed = {...sameDayService('Inspection.  Completed at service center',800),nextDate:'2026-06-01'};
  const extra = sameDayService('Inspection.',300);
  const save = services => {
    const state = db.load();
    return db.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
  };
  await save(before);
  const source = (await c.backup.buildBundle(c)).collection;
  source.watches = [c.shared.vaultEdit({services:written},c.watch)];
  c.onRead = async () => {
    if (!require('node:util').isDeepStrictEqual(db.load().watches[0].vault.services,written)) return;
    c.onRead = null;
    await save([renamed,written[1]]);
    await save([renamed,written[1],extra]);
    throw Error('Verification interrupted');
  };
  await importRecords(c,source,'replace',/restored|kept|put back/i);
  assert.equal(c.onRead,null);
  assert.equal(c.backup.importJournalState(),'none');
  const saved = db.load().watches[0].vault.services;
  assert.deepEqual(saved.filter(row => row.description===renamed.description),[{...renamed,cost:100}]);
  assert.deepEqual(saved.filter(row => row.description==='Inspection.').sort((a,b) => a.cost-b.cost),[before[1],extra]);
});

// The intended Replace is bigger than the live collection. Quota rejects
// it inside the collection lock, then the queued app writer saves a
// smaller version of the untouched original before rollback takes the lock.
for (const action of ['delete','clear notes','clear services']) {
  round8('R30 review a rejected Replace must preserve the next queued '+action,async t=>{
    const c = await fixture(t);
    const db = c.backup.openBackupCollection();
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches.push({...c.watch,id:'new',model:'Incoming',notes:'Details '.repeat(100)});
    await db.update(c.shared.vaultEdit({notes:'Outdated',services:[sameDayService('Inspection',100)]},c.watch),db.load().revision);
    const second = await addWatch(c,{...item,model:'Second'});
    const before = db.load();
    let saved, pending;
    c.storage.failOn = (name,text) => {
      if (name !== COLLECTION || saved || text.length <= before.revision.length) return false;
      pending = JSON.parse(c.storage.getItem(c.backup.IMPORT_JOURNAL_KEY));
      const edit = action === 'clear notes' ? {notes:''} : {services:[]};
      saved = action === 'delete' ? db.remove(second.id,before.revision) :
        db.update(c.shared.vaultEdit(edit,before.watches[0]),before.revision);
      return true;
    };
    await importRecords(c,source,'replace',/kept|restored/i);
    c.storage.failOn = null;
    assert.ok(saved);
    const expected = (await saved).watches;
    assert.equal(pending.entries.at(-1).store,COLLECTION);
    assert.equal(pending.entries.at(-1).before,before.revision);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(db.load().watches,expected);
  });
}

// Stop between the collection intent and its acknowledgement. Keep the
// photo recovery copy intact if the simulated dying tab attempts cleanup.
async function stopRecordsImport30(t,c,source,mode,published) {
  const journal = c.backup.IMPORT_JOURNAL_KEY;
  let disk;
  const stop = crashWrite15(t,c.storage,(name,text)=>{
    if (disk || (published ? name !== COLLECTION :
        name !== journal || JSON.parse(text).entries?.at(-1)?.store !== COLLECTION)) return false;
    disk = new Map(c.storage.m);
    return true;
  });
  const remove = c.storage.removeItem.bind(c.storage);
  const closed = t.mock.method(c.storage,'removeItem',name=>{
    if (disk && name === journal) throw Error('Tab closed');
    remove(name);
  });
  await importRecords(c,source,mode,/recovery copy/i);
  stop.mock.restore();
  closed.mock.restore();
  assert.ok(disk);
  c.storage.m = disk;
  const pending = JSON.parse(disk.get(journal));
  assert.equal(pending.entries.at(-1).store,COLLECTION);
  assert.equal(disk.get(COLLECTION),pending.entries.at(-1)[published ? "after" : "before"]);
}

// The sibling saves against the exact pre-import revision.
for (const action of ['deletion','service addition']) {
  round8('R30 review restart after an unpublished Replace keeps the sibling '+action,async t=>{
    const c = await fixture(t);
    const db = c.backup.openBackupCollection();
    const source = (await c.backup.buildBundle(c)).collection;
    const inspection = sameDayService('Inspection',100);
    source.watches = [c.shared.vaultEdit({services:[inspection]},c.watch)];
    const second = await addWatch(c,{...item,model:'Second'});
    const before = db.load();
    await stopRecordsImport30(t,c,source,'replace',false);
    assert.equal(db.load().revision,before.revision);
    if (action === 'deletion') await db.remove(second.id,before.revision);
    else await db.update(c.shared.vaultEdit({services:[inspection]},c.watch),before.revision);
    const expected = db.load().watches;
    await c.backup.recoverInterruptedImport(c.latestPhotos);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(db.load().watches,expected);
  });
}

// A still-open app tab retries the file. Confirmation sees the interrupted
// import. Recovery then removes the provisional rows before the retry.
for (const mode of ['merge','replace']) {
  round8('R30 review a successful '+mode+' retry must keep the watches in the interrupted file',async t=>{
    const c = await fixture(t);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [c.watch,{...c.watch,id:'new',model:'New'}];
    await stopRecordsImport30(t,c,source,mode,true);
    assert.deepEqual(c.db.load().watches,source.watches);
    await importRecords(c,source,mode);
    assert.equal(c.backup.importJournalState(),'none');
    assert.deepEqual(c.db.load().watches,source.watches);
  });
}

// A disable can stop after removing its partial input and before marking
// the destination vacant. Freeze the bytes at that exact removal.
for (const wish of [false,true]) for (const action of ['older merge','delete','clear','retry']) {
  round8('R30 review '+(wish?'Wishlist':'Collection')+' '+action+' between removal and vacant acknowledgement',async t=>{
    const {c,vault,plain,write,reload,reopen,idb} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = () => wish ? db.load() : db.load().watches;
    if (wish) await db.merge([{...wanted,target:1500}]);
    else await db.update({...c.watch,notes:'Earlier'},db.load().revision);
    const earlier = rows()[0];
    if (wish) {
      await db.save({...earlier,target:3500},earlier);
      await db.merge([{...wanted,id:'second',model:'Second'}]);
    } else {
      await db.update({...earlier,notes:'Protected'},db.load().revision);
      await db.add({...item,model:'Second'},db.load().revision);
    }
    const original = rows();
    await vault.enableEncryption(PASS);
    write(wish ? [original[0]] : {...plain,watches:[original[0]]},key);
    await reload();
    assert.deepEqual(rows(),original);
    let disk,photos;
    const remove = c.storage.m.delete.bind(c.storage.m);
    const stop = t.mock.method(c.storage.m,'delete',name=>{
      const result = remove(name);
      if (name!==key || disk || lastEntry30(c.storage.m.get(recoveryKey30))?.store!==name) return result;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      throw Error('Crash after removal');
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    assert.ok(disk);
    assert.equal(lastEntry30(disk.get(recoveryKey30)).kind,'remove');
    assert.equal(disk.has(key),false);
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    assert.deepEqual(rows(),[]);
    const watch = action==='older merge' ? earlier : original[0];
    if (action!=='retry') {
      if (wish) await db.merge([watch]);
      else await db.restore({...plain,watches:[watch]},'merge',db.load().revision);
      assert.deepEqual(rows(),[watch]);
    }
    let expected = original;
    if (action==='delete') {
      if (wish) await db.remove(watch);
      else await db.remove(watch.id,db.load().revision);
      assert.deepEqual(rows(),[]);
      expected = original.slice(1);
    } else if (action==='clear') {
      if (wish) await db.save({...watch,target:null},watch);
      else await db.update({...watch,notes:''},db.load().revision);
      expected = [rows()[0],original[1]];
    } else if (action==='retry') {
      const add = model=>wish ? db.save({...wanted,model}) : db.add({...item,model},db.load().revision);
      let committed;
      const crash = crashWrite15(t,c.storage,name=>{
        if (name!==key || committed) return false;
        committed = new Map(c.storage.m);
        return true;
      });
      await assert.rejects(add('Third'));
      crash.mock.restore();
      assert.ok(committed);
      c.storage.m = committed;
      const third = rows()[0];
      assert.equal(third.model,'Third');
      await add('Fourth');
      const fourth = rows().find(row=>row.model==='Fourth');
      try { await add('Third'); } catch { /* Refusal is safe. */ }
      expected = [...original,...(wish ? [fourth,third] : [third,fourth])];
    }
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch(error) { assert.match(error.message,/recovery/i); return; }
    assert.deepEqual(rows(),expected);
  });
}

// "added_on" belongs to the store. Running the same request after a
// midnight restart must still match an unacknowledged insertion.
round8('R30 review unacknowledged Collection retry across local midnight',async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date(2026,8,4,23,59,59).getTime()});
  const {c,vault,reopen} = await ackFailsAfterWrite29(t,COLLECTION);
  const db = c.backup.openBackupCollection();
  const added = {...item,model:'Third'};
  const add = value => db.add(value,db.load().revision);
  let disk;
  const stop = crashWrite15(t,c.storage,name=>{
    if (disk || name!==COLLECTION) return false;
    disk = new Map(c.storage.m);
    return true;
  });
  await assert.rejects(add(added));
  stop.mock.restore();
  assert.ok(disk);
  c.storage.m = disk;
  const first = db.load().watches[0];
  assert.equal(first.added_on,'2026-09-04');
  t.mock.timers.tick(2000);
  const other = (await add({...item,model:'Fourth'})).watches[1];
  assert.equal(other.added_on,'2026-09-05');
  try { await add(added); } catch { /* A refusal is safe. */ }
  reopen();
  await vault.unlock(PASS);
  await vault.disableEncryption(PASS);
  assert.deepEqual(db.load().watches,[c.watch,first,other]);
});

// Services and warranty dates can change independently even though both
// are stored in the same vault object. Keep both nonoverlapping edits.
for (const action of ['add','correct','remove','warranty']) {
  round8('R30 review independent merge then '+(action==='warranty' ? 'change warranty date' : action+' a service'), async t=>{
    const {c,vault,reopen,idb} = await retained13(t);
    const db = c.backup.openBackupCollection();
    const first = sameDayService('Inspection',200), second = sameDayService('Regulation',550);
    const old = c.shared.vaultEdit({warrantyDate:'2026-01-01',services:[first]},c.watch);
    await db.update(old,db.load().revision);
    const source = (await c.backup.buildBundle(c)).collection;
    const newer = c.shared.vaultEdit(action==='warranty' ? {services:[first,second]} : {warrantyDate:'2026-05-01'},old);
    await db.update(newer,db.load().revision);
    await vault.enableEncryption(PASS);
    let disk,photos;
    const stop = crashWrite15(t,c.storage,(key,value)=>{
      if (disk || key!==recoveryKey30) return false;
      const intent = lastEntry30(value);
      if (intent?.store!==COLLECTION || intent.kind!=='disable') return false;
      disk = new Map(c.storage.m);
      photos = new Map(idb.records);
      return true;
    });
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    assert.ok(disk);
    vault._debug.reset(c.storage);
    c.storage.m = disk;
    idb.records.clear();
    for (const [id,row] of photos) idb.records.set(id,row);
    await db.restore(source,'merge',db.load().revision);
    assert.deepEqual(db.load().watches,[old]);
    const change = action==='warranty' ? {warrantyDate:'2026-07-01'} :
      {services:action==='remove'?[]:action==='correct'?[{...first,cost:400}]:[first,second]};
    const updated = c.shared.vaultEdit(change,old);
    await db.update(updated,db.load().revision);
    assert.deepEqual(db.load().watches,[updated]);
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch(error) { assert.match(error.message,/recovery/i); return; }
    assert.deepEqual(db.load().watches,[c.shared.vaultEdit(change,newer)]);
  });
}

// Deliver both sides of each real app write to the first-lock listener.
// A second event can add an unrelated watch without seeing protected fields.
for (const wish of [false,true]) for (const action of [
  'older merge before lock','older merge then add','older merge then rename','older merge after clear',
  'remove restored watch','clear restored field',...(!wish ? ['correct restored service'] : [])
]) {
  round8('R30 review '+(wish?'Wishlist':'Collection')+' first lock '+action,async t=>{
    const previous = globalThis.addEventListener;
    let listener;
    globalThis.addEventListener = (type,fn) => {
      if (type==='storage') listener = fn;
      else previous?.call(globalThis,type,fn);
    };
    t.after(()=>{
      if (previous) globalThis.addEventListener = previous;
      else delete globalThis.addEventListener;
    });
    const {c,vault,plain,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = ()=>wish ? db.load() : db.load().watches;
    const merge = incoming => wish ? db.merge(incoming) :
      db.restore({...plain,watches:incoming},'merge',db.load().revision);
    const update = patch => wish ? db.save({...rows()[0],...patch},rows()[0]) :
      db.update({...rows()[0],...patch},db.load().revision);
    const clear = wish ? {target:0} : {notes:''};
    if (wish) await merge([{...wanted,target:2000}]);
    else await update({notes:'Earlier'});
    const earlier = rows()[0];
    const service = sameDayService('Inspection',300);
    if (action==='correct restored service') await update(c.shared.vaultEdit({services:[service]},earlier));
    else if (action==='older merge after clear') await update(clear);
    else await update(wish?{target:3500}:{notes:'Protected'});
    const original = rows();
    await vault.enableEncryption(PASS);
    const beforeLock = action==='older merge before lock';
    if (!beforeLock) await vault.lock();
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    assert.equal(sibling.getItem(key),null);
    const events = [];
    const record = async cb=>{
      const oldValue = sibling.getItem(key);
      await cb();
      const newValue = sibling.getItem(key);
      assert.notEqual(newValue,oldValue);
      events.push({storageArea:c.storage,key,oldValue,newValue});
    };
    let expected = original;
    try {
      globalThis.localStorage = sibling;
      const incoming = action.startsWith('older') ? [earlier] : original;
      await record(()=>merge(incoming));
      assert.deepEqual(rows(),incoming);
      if (action==='older merge then add') {
        const third = {...original[0],id:'third',model:'Third'};
        await record(()=>merge([third]));
        assert.deepEqual(rows(),[earlier,third]);
        expected = [...original,third];
      } else if (action==='older merge then rename') {
        await record(()=>update({model:'New model'}));
        expected = [{...original[0],model:'New model'}];
      } else if (action==='remove restored watch') {
        await record(()=>wish ? db.remove(original[0]) : db.remove(original[0].id,db.load().revision));
        assert.deepEqual(rows(),[]);
        expected = [];
      } else if (action==='clear restored field' || action==='correct restored service') {
        await record(()=>update(action==='clear restored field' ? clear :
          c.shared.vaultEdit({services:[{...service,cost:400}]},rows()[0])));
        expected = rows();
      }
    } finally { globalThis.localStorage = c.storage; }
    for (const event of events) listener(event);
    if (beforeLock) await vault.lock();
    reopen();
    await vault.unlock(PASS);
    const bundle = await c.backup.buildBundle(c);
    const exported = wish ? bundle.wishlist : bundle.collection.watches;
    assert.deepEqual({live:rows(),exported},{live:expected,exported:expected});
  });
}

for (const wish of [false,true]) for (const reason of ['an unrelated save','quota pressure']) {
  round8('R30 review '+(wish?'Wishlist':'Collection')+' first lock addition followed by '+reason,async t=>{
    const previous = globalThis.addEventListener;
    let listener;
    globalThis.addEventListener = (type,fn) => {
      if (type==='storage') listener = fn;
      else previous?.call(globalThis,type,fn);
    };
    t.after(()=>{
      if (previous) globalThis.addEventListener = previous;
      else delete globalThis.addEventListener;
    });
    const {c,vault,plain,reopen} = await retained13(t);
    const key = wish ? WISH : COLLECTION;
    const db = wish ? (await load('app/wishlist.mjs')).openWishlist() : c.backup.openBackupCollection();
    const rows = ()=>wish ? db.load() : db.load().watches;
    if (wish) await db.merge([wanted]);
    const original = rows();
    await vault.enableEncryption(PASS);
    const sibling = new MemoryStorage();
    sibling.m = c.storage.m;
    assert.equal(sibling.getItem(key),null);
    const third = {...original[0],id:'third',model:'Third'};
    const incoming = [original[0],third];
    try {
      globalThis.localStorage = sibling;
      if (wish) await db.merge(incoming);
      else await db.restore({...plain,watches:incoming},'merge',db.load().revision);
      assert.deepEqual(rows(),incoming);
    } finally { globalThis.localStorage = c.storage; }
    const text = sibling.getItem(key);
    // Leave room for the ordinary observation guard only. Space is
    // available again on unlock and both shared rows agree exactly.
    const usage = () => [...c.storage.m].reduce((n,[k,v])=>n+k.length+v.length,0);
    const capacity = usage()+100;
    const rejected = [];
    if (reason==='quota pressure') c.storage.failOn = (k,v)=>{
      const previousSize = c.storage.m.has(k) ? k.length+c.storage.m.get(k).length : 0;
      if (usage()-previousSize+k.length+v.length<=capacity) return false;
      rejected.push(k);
      return true;
    };
    listener({storageArea:c.storage,key,oldValue:null,newValue:text});
    if (reason==='an unrelated save') {
      if (wish) await c.db.add({...item,model:'Second'},c.db.load().revision);
      else await (await load('app/wishlist.mjs')).openWishlist().merge([wanted]);
    }
    await vault.lock();
    assert.equal(sibling.getItem(key),text);
    c.storage.failOn = null;
    if (reason==='quota pressure') assert.ok(rejected.includes(vault.STAGING_KEY));
    reopen();
    await vault.unlock(PASS);
    const bundle = await c.backup.buildBundle(c);
    const exported = wish ? bundle.wishlist : bundle.collection.watches;
    const live = rows();
    assert.deepEqual({live,exported},{live:incoming,exported:incoming});
  });
}

for (const field of ['date','cost']) {
  round8('R30 review '+field+' correction and a separate inspection with another next date keep all three occurrences', async t => {
    const {c,vault,plain,write,reload} = await retained13(t);
    const original = {...sameDayService('Inspection',200),nextDate:'2026-06-01'};
    const corrected = field==='date' ? {...original,date:'2024-11-01'} : {...original,cost:400};
    const added = {...original,nextDate:'2026-03-01'};
    plain.watches = [c.shared.vaultEdit({services:[original,corrected]},c.watch)];
    write();
    await vault.enableEncryption(PASS);
    plain.watches = [c.shared.vaultEdit({services:[original]},c.watch)];
    plain.revision = 'retained';
    write();
    await reload();
    const history = () => c.db.load().watches[0].vault.services;
    assert.deepEqual(history(),[original,corrected]);
    const storage = new MemoryStorage();
    storage.m = c.storage.m;
    globalThis.localStorage = storage;
    try {
      const other = c.backup.openBackupCollection();
      for (const services of [[corrected],[corrected,added]]) {
        const state = other.load();
        await other.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
        assert.deepEqual(other.load().watches[0].vault.services,services);
      }
    } finally { globalThis.localStorage = c.storage; }
    await reload();
    try { await vault.disableEncryption(PASS); }
    catch (error) { assert.match(error.message,/recovery/); return; }
    assert.deepEqual(history().sort((a,b)=>b.nextDate.localeCompare(a.nextDate)),[corrected,corrected,added]);
  });
}

for (const nextDate of ['2026-06-01','']) {
  round8('R30 review rollback restores original cost after renaming and '+(nextDate?'rescheduling':'clearing')+' an existing next date',async t=>{
    const c = await fixture(t), db = c.backup.openBackupCollection();
    const scheduled = {...sameDayService('Inspection',100),nextDate:'2026-03-01'};
    const before = [scheduled,sameDayService('Inspection',100)];
    const written = [{...scheduled,cost:800},sameDayService('Inspection',900)];
    const renamed = {...written[0],description:'Inspection completed at service center',nextDate};
    const extra = sameDayService('Inspection',300);
    const save = services => {
      const state = db.load();
      return db.update(c.shared.vaultEdit({services},state.watches[0]),state.revision);
    };
    await save(before);
    const source = (await c.backup.buildBundle(c)).collection;
    source.watches = [c.shared.vaultEdit({services:written},c.watch)];
    c.onRead = async () => {
      if (!require('node:util').isDeepStrictEqual(db.load().watches[0].vault.services,written)) return;
      c.onRead = null;
      await save([renamed,written[1]]);
      await save([renamed,written[1],extra]);
      assert.deepEqual(db.load().watches[0].vault.services,[renamed,written[1],extra]);
      throw Error('Verification interrupted');
    };
    await importRecords(c,source,'replace',/restored|kept|put back/i);
    assert.equal(c.onRead,null);
    assert.equal(c.backup.importJournalState(),'none');
    const saved = db.load().watches[0].vault.services;
    assert.deepEqual(saved.filter(row=>row.description===renamed.description),[{...renamed,cost:100}]);
    assert.deepEqual(saved.filter(row=>row.description==='Inspection').sort((a,b)=>a.cost-b.cost),[before[1],extra]);
  });
}

// Compensation puts back the partial input, with one service rather than
// the two in the protected watch. The sibling only ever saw the first.
for (const action of ['add','correct','remove']) {
  round8('R30 review '+action+' a service on a compensated partial history',async t=>{
    const {c,vault,plain,write,reload,reopen} = await retained13(t);
    const db = c.backup.openBackupCollection();
    const first = sameDayService('Inspection',100), second = sameDayService('Repair',200);
    const third = sameDayService('Regulation',300), corrected = {...first,cost:500};
    const partial = c.shared.vaultEdit({services:[first]},c.watch);
    await db.update(c.shared.vaultEdit({services:[first,second]},c.watch),db.load().revision);
    const {openExtras,emptyExtras} = await load('assets/js/vault-wear-log.js');
    const extras = emptyExtras();
    extras.wear['2025-01-01'] = [c.id];
    openExtras(c.storage).save(extras);
    await vault.enableEncryption(PASS);
    write({...plain,watches:[partial]});
    await reload();
    const history = ()=>db.load().watches[0].vault.services;
    assert.deepEqual(history(),[first,second]);
    const stop = crashWrite15(t,c.storage,name=>{
      const marker = lastEntry30(c.storage.m.get(recoveryKey30));
      return name===COLLECTION && marker?.kind==='restore' && marker.store===COLLECTION;
    });
    c.storage.failOn = name=>name==='mrtictoctalk:vault-extras:v1';
    await assert.rejects(vault.disableEncryption(PASS),/Crash/);
    stop.mock.restore();
    c.storage.failOn = null;
    vault._debug.reset(c.storage);
    assert.deepEqual(history(),[first]);
    const services = action==='add' ? [first,third] : action==='remove' ? [] : [corrected];
    await db.update(c.shared.vaultEdit({services},partial),db.load().revision);
    assert.deepEqual(history(),services);
    reopen();
    await vault.unlock(PASS);
    try { await vault.disableEncryption(PASS); }
    catch(error) { assert.match(error.message,/recovery/i); return; }
    const byCost = (a,b)=>a.cost-b.cost;
    assert.deepEqual(history().sort(byCost),[second,...services].sort(byCost));
  });
}
