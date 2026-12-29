'use strict';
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

function makeDom() {
  const elements = [];
  function createElement(tag) {
    const el = {
      tag, children: [], hidden: false, disabled: false, value: '', textContent: '', files: [], open: false,
      append(...nodes) { this.children.push(...nodes); }, prepend(...nodes) { this.children.unshift(...nodes); },
      setAttribute(k, v) { this[k] = v; },
      addEventListener(k, fn) { (this._h ??= {})[k] = fn; },
      dispatch(k, ev = {}) { return this._h?.[k]?.(ev); },
      replaceChildren(...nodes) { this.children = nodes; },
      replaceWith() {}, focus() {}, remove() {},
      showModal() { this.open = true; },
      close() { this.open = false; this._h?.close?.(); },
      click() {
        if (this.download && globalThis.__testDownloads?.length) globalThis.__testDownloads.at(-1).name = this.download;
        return this._h?.click?.({ preventDefault() {} });
      },
    };
    elements.push(el);
    return el;
  }
  const byId = id => elements.findLast(e => e.id === id) ?? null;
  const doc = { createElement, body: createElement('body'), documentElement: { inert: false }, getElementById: byId };
  return { elements, byId, doc };
}

function makePhotoIDB(initial = [], opts = {}) {
  const dbs = new Map([['mrtictoctalk-vault-photos', new Map(initial.map(r => [r.id, r]))]]);
  const makeReq = fn => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
    queueMicrotask(() => {
      try { req.result = fn(req); req.onsuccess?.({ target: req }); }
      catch (err) { req.error = err; req.onerror?.({ target: req }); }
    });
    return req;
  };
  class FakeIDBObjectStore {
    constructor(name, map, tx) { this.name = name; this._map = map; this.transaction = tx; }
    getAll() { return makeReq(() => [...this._map.values()]); }
    put(rec) {
      if (opts.failPut?.(rec)) {
        this.transaction._failed = new Error('Simulated IDB put failure');
        return makeReq(() => { throw this.transaction._failed; });
      }
      return makeReq(() => { this._map.set(rec.id, rec); return rec.id; });
    }
    delete(id) { return makeReq(() => { this._map.delete(id); }); }
    clear() { return makeReq(() => { this._map.clear(); }); }
    count() { return makeReq(() => this._map.size); }
  }
  const makeDB = name => { const dbObj = {
    name,
    objectStoreNames: {
      contains: n => n === 'photos' && dbs.has(name),
      [Symbol.iterator]: function* () { if (dbs.has(name)) yield 'photos'; },
    },
    createObjectStore: () => { if (!dbs.has(name)) dbs.set(name, new Map()); },
    transaction() {
      const tx = { db: dbObj, oncomplete: null, onerror: null, onabort: null, error: null };
      const st = new FakeIDBObjectStore('photos', dbs.get(name) ?? new Map(), tx);
      tx.objectStore = () => st;
      setTimeout(() => { if (tx._failed) { tx.error = tx._failed; tx.onerror?.({ target: tx }); } else tx.oncomplete?.(); }, 2);
      return tx;
    },
    close() {},
  }; return dbObj; };
  const idb = {
    open(name) {
      if (opts.failOpen?.(name)) return makeReq(() => { throw new Error('Simulated IDB open failure'); });
      return makeReq(req => {
        if (!dbs.has(name)) {
          dbs.set(name, new Map());
          req.result = makeDB(name);
          req.onupgradeneeded?.({ target: req });
        }
        return makeDB(name);
      });
    },
    deleteDatabase(name) {
      if (opts.failDelete?.(name)) return makeReq(() => { throw new Error('Simulated IDB delete failure'); });
      return makeReq(() => { dbs.delete(name); });
    },
    async databases() { return [...dbs.keys()].map(name => ({ name })); },
  };
  return { idb, dbs, FakeIDBObjectStore };
}

function bigPhoto(bytes) {
  const raw = Buffer.alloc(bytes, 7);
  raw[0] = 0xff; raw[1] = 0xd8; raw[2] = 0xff;
  return 'data:image/jpeg;base64,' + raw.toString('base64');
}

test('Muse #1: Erase All on empty-but-previously-used Vault completes instead of deadlocking on vaultHasData', async t => {
  const _st = setTimeout; t.mock.method(globalThis, 'setTimeout', (...a) => { const x = _st(...a); x?.unref?.(); return x; });
  installSwStub();
  const origLS = globalThis.localStorage, origSS = globalThis.sessionStorage, origDoc = globalThis.document, origLoc = globalThis.location, origIDB = globalThis.indexedDB, origWin = globalThis.window;
  try {
    globalThis.window = { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} };
    globalThis.localStorage = new MemoryStorage();
    globalThis.sessionStorage = new MemoryStorage();
    const { idb } = makePhotoIDB([]);
    globalThis.indexedDB = idb;
    // Empty Vault, but previously used (has prefs + empty collection).
    globalThis.localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
    const shared = await load('watch-search/collection-store.js');
    const db = shared.openCollection(globalThis.localStorage);
    const { byId, doc } = makeDom();
    globalThis.document = doc;
    let replacedUrl = null;
    globalThis.location = { pathname: '/app/', replace(u) { replacedUrl = u; } };
    for (const id of [
      'erase-all', 'erase-dialog', 'erase-step-one', 'erase-step-two', 'erase-continue',
      'erase-backup-gate', 'erase-backup-file', 'erase-verify-button', 'erase-verify-status',
      'erase-without-backup', 'erase-no-backup-warning', 'erase-confirm-text', 'erase-confirm',
      'erase-dialog-feedback', 'erase-feedback', 'erase-cancel', 'erase-cancel-two'
    ]) {
      Object.assign(doc.createElement('button'), { id });
    }
    const erase = await load('app/erase.js');
    erase.setupErase({ db, latestPhotos: async () => ({ exportAll: async () => ({}) }) });
    await byId('erase-all').click();
    assert.equal(byId('erase-backup-gate').hidden, true, 'backup gate is hidden for empty Vault');
    assert.equal(byId('erase-continue').disabled, false, 'continue is enabled for empty Vault');
    await byId('erase-continue').click();
    byId('erase-confirm-text').value = 'ERASE';
    byId('erase-confirm-text').dispatch('input');
    await byId('erase-confirm').click();
    assert.equal(byId('erase-dialog-feedback').textContent.includes('Your Vault changed after verification'), false,
      'Empty-but-used Vault must not deadlock with "Your Vault changed after verification": ' + byId('erase-dialog-feedback').textContent);
    assert.equal(replacedUrl, '/app/', 'Erase All should complete and reload /app/');
  } finally {
    globalThis.localStorage = origLS; globalThis.sessionStorage = origSS;
    globalThis.document = origDoc; globalThis.location = origLoc; globalThis.indexedDB = origIDB; globalThis.window = origWin;
  }
});

test('Muse #1b: Erase All refuses and re-shows backup gate if a watch is added before confirm', async () => {
  installSwStub();
  const origLS = globalThis.localStorage, origSS = globalThis.sessionStorage, origDoc = globalThis.document, origLoc = globalThis.location, origIDB = globalThis.indexedDB;
  try {
    globalThis.localStorage = new MemoryStorage();
    globalThis.sessionStorage = new MemoryStorage();
    const { idb } = makePhotoIDB([]);
    globalThis.indexedDB = idb;
    const shared = await load('watch-search/collection-store.js');
    const db = shared.openCollection(globalThis.localStorage);
    const { byId, doc } = makeDom();
    globalThis.document = doc;
    let replacedUrl = null;
    globalThis.location = { pathname: '/app/', replace(u) { replacedUrl = u; } };
    for (const id of [
      'erase-all', 'erase-dialog', 'erase-step-one', 'erase-step-two', 'erase-continue',
      'erase-backup-gate', 'erase-backup-file', 'erase-verify-button', 'erase-verify-status',
      'erase-without-backup', 'erase-no-backup-warning', 'erase-confirm-text', 'erase-confirm',
      'erase-dialog-feedback', 'erase-feedback', 'erase-cancel', 'erase-cancel-two'
    ]) {
      Object.assign(doc.createElement('button'), { id });
    }
    const erase = await load('app/erase.js');
    erase.setupErase({ db, latestPhotos: async () => ({ exportAll: async () => ({}) }) });
    await byId('erase-all').click();
    await byId('erase-continue').click();
    // A watch is added after dialog opened!
    await db.add({ brand: 'Omega', model: 'Speedmaster', reference: '310.30' }, db.load().revision);
    byId('erase-confirm-text').value = 'ERASE';
    byId('erase-confirm-text').dispatch('input');
    await byId('erase-confirm').click();
    assert.equal(replacedUrl, null, 'Erase must not run when a watch appeared after opening dialog');
    assert.equal(db.load().watches.length, 1, 'Added watch must remain intact');
    assert.equal(byId('erase-backup-gate').hidden, false, 'Backup gate must be re-shown when Vault is no longer empty');
  } finally {
    globalThis.localStorage = origLS; globalThis.sessionStorage = origSS;
    globalThis.document = origDoc; globalThis.location = origLoc; globalThis.indexedDB = origIDB;
  }
});

test('Muse #7: oversized encrypted export never downloads unencrypted records-only file without user confirmation', async t => {
  const _st = setTimeout; t.mock.method(globalThis, 'setTimeout', (...a) => { const x = _st(...a); x?.unref?.(); return x; });
  installSwStub();
  const origLS = globalThis.localStorage, origDoc = globalThis.document, origWin = globalThis.window, origCreate = URL.createObjectURL;
  try {
    const storage = globalThis.localStorage = new MemoryStorage();
    let confirmCalls = 0;
    let allowFallback = false;
    globalThis.window = {
      addEventListener() {}, removeEventListener() {},
      confirm() { confirmCalls += 1; return allowFallback; },
    };
    const { elements, byId, doc } = makeDom();
    globalThis.document = doc;
    for (const id of ['backup-file', 'backup-feedback', 'clear-backup-file', 'export-json', 'export-csv',
      'export-wishlist', 'import-backup', 'restore-mode', 'recovery', 'backup-import', 'recommended-backup-anchor']) {
      Object.assign(doc.createElement('input'), { id, files: [] });
    }
    const downloads = globalThis.__testDownloads = [];
    URL.createObjectURL = blob => { downloads.push({ blob, name: null }); return 'blob:test'; };
    const shared = await load('watch-search/collection-store.js');
    const backup = await load('app/backup.js');
    const db = shared.openCollection(storage);
    const state = await db.add({ brand: 'Casio', model: 'Digital', reference: 'F91' }, db.load().revision);
    const id = state.watches.at(-1).id;
    const photos = { [id]: bigPhoto(Math.floor(LIMIT * 0.72)) };
    const ctx = {
      db, reload() {}, refreshControls() {},
      latestPhotos: async () => ({ exportAll: async () => ({ ...photos }), has: k => k in photos }),
    };
    backup.setupBackup(ctx);
    backup.setupBundleTools(ctx);
    const runEncrypted = async () => {
      const task = byId('export-encrypted').click();
      byId('vault-backup-passphrase').value = byId('vault-backup-passphrase-confirm').value = PASS;
      elements.findLast(e => e.tag === 'form').dispatch('submit', { preventDefault() {} });
      await task;
      return elements.find(e => e.className === 'bundle-feedback')?.textContent ?? '';
    };
    // User declines unencrypted fallback: ZERO files downloaded!
    allowFallback = false;
    const msgDeclined = await runEncrypted();
    assert.ok(confirmCalls >= 1, 'Encrypted oversize export must ask user before downloading an unencrypted file');
    assert.equal(downloads.length, 0, 'Declining confirmation must download NO unencrypted file');
    assert.match(msgDeclined, /not saved|96 MB/i);
    // User accepts unencrypted fallback: records-only file downloaded.
    allowFallback = true;
    await runEncrypted();
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].name, 'MrTicTocTalk-Vault-records-only.json');
  } finally {
    URL.createObjectURL = origCreate;
    globalThis.localStorage = origLS; globalThis.document = origDoc; globalThis.window = origWin;
    delete globalThis.__testDownloads;
  }
});

test('Muse #8: empty-start crash recovery preserves newer Wishlist, extras, and binders', async () => {
  const origLS = globalThis.localStorage;
  try {
    globalThis.localStorage = new MemoryStorage();
    const backup = await load('app/backup.js');
    const journal = {
      format: 'mrtictoctalk-vault-import-journal-v3',
      emptyStart: true,
      started_at: '2026-12-29T00:00:00.000Z',
      keys: {
        'mrtictoctalk:collection:v1': null,
        'mrtictoctalk:app-wishlist:v1': null,
        'mrtictoctalk:vault-extras:v1': null,
        'mrtictoctalk:app-binders:v1': null,
      },
      incomingWatchIds: ['imp-1'],
      incomingKeys: ['mrtictoctalk:collection:v1'],
      photoIds: [],
      photoStore: 'none',
    };
    globalThis.localStorage.setItem(backup.IMPORT_JOURNAL_KEY, JSON.stringify(journal));
    // User added a Wishlist item after a deferred recovery!
    const newerWish = JSON.stringify([{ id: 'new-wish', brand: 'Patek', model: 'Calatrava' }]);
    globalThis.localStorage.setItem('mrtictoctalk:app-wishlist:v1', newerWish);
    await backup.recoverInterruptedImport();
    assert.equal(globalThis.localStorage.getItem('mrtictoctalk:app-wishlist:v1'), newerWish,
      'Crash recovery must not wipe newer Wishlist items added outside the interrupted import');
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('Muse #9: empty-start rollback keeps journal when photo read fails so orphan photos are not stranded', async () => {
  const origLS = globalThis.localStorage;
  try {
    globalThis.localStorage = new MemoryStorage();
    const backup = await load('app/backup.js');
    let call = 0;
    const failingPhotos = async () => {
      call += 1;
      // 1st call: snapshot before import (succeeds, empty). Later calls during rollback fail.
      if (call === 1) return { exportAll: async () => ({}), remove: async () => {} };
      throw new Error('IDB temporarily unavailable during rollback');
    };
    await assert.rejects(
      backup.stagedImport(failingPhotos, async staged => {
        staged.markWritten();
        globalThis.localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({ watches: [{ id: 'w1' }] }));
        throw new Error('Mid-import failure');
      }),
      /could not be cleaned up|Reload/i
    );
    assert.notEqual(globalThis.localStorage.getItem(backup.IMPORT_JOURNAL_KEY), null,
      'Journal must stay in localStorage when rollback could not verify/clean photos');
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('Muse #11: deleting or replacing a photo clears stale unsealedPhotos and prevents resurrection', async () => {
  const origLS = globalThis.localStorage, origIDB = globalThis.indexedDB, origStore = globalThis.IDBObjectStore;
  try {
    globalThis.localStorage = new MemoryStorage();
    let failSealedPut = true;
    const plainBlob = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: 'image/jpeg' });
    const plainRec = { id: 'watch-1', full: plainBlob, thumb: plainBlob, width: 10, height: 10, added: '2026-12-29' };
    const { idb, dbs, FakeIDBObjectStore } = makePhotoIDB([], {
      failPut: rec => failSealedPut && rec?.sealed === true && rec?.id === 'watch-1',
    });
    globalThis.indexedDB = idb;
    globalThis.IDBObjectStore = FakeIDBObjectStore;
    const store = await load('app/collection-store.js');
    store._debug.reset();
    store.install();
    globalThis.localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({ watches: [{ id: 'watch-1', brand: 'Tudor', model: 'BB58' }] }));
    await store._debug.enableEncryptionCore(PASS);
    await store.lock();
    // Inject plain photo record on disk while locked
    dbs.get('mrtictoctalk-vault-photos').set('watch-1', plainRec);
    // Unlock: reseal fails -> watch-1 enters unsealedPhotos
    await store.unlock(PASS);
    assert.match(store.status().lastWriteError ?? '', /could not be sealed/i);
    // Now IDB works again, and user DELETES watch-1's photo via the app's wrapped IDB store
    failSealedPut = false;
    const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const tx = db.transaction('photos', 'readwrite');
    tx.objectStore('photos').delete('watch-1');
    await store.flush();
    assert.equal(dbs.get('mrtictoctalk-vault-photos').has('watch-1'), false, 'Deleted photo must be gone after delete');
    // Trigger another commit (e.g. watch edit): deleted photo must NOT be resurrected!
    globalThis.localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({ watches: [{ id: 'watch-1', brand: 'Tudor', model: 'BB58 Edited' }] }));
    await store.flush();
    assert.equal(dbs.get('mrtictoctalk-vault-photos').has('watch-1'), false, 'Stale unsealedPhotos must NOT resurrect a deleted photo on next commit');
    store._debug.reset();
  } finally {
    globalThis.localStorage = origLS; globalThis.indexedDB = origIDB; globalThis.IDBObjectStore = origStore;
  }
});

test('Muse #12: no-op localStorage.removeItem on absent tracked key must not bump change token', async () => {
  const origLS = globalThis.localStorage;
  try {
    globalThis.localStorage = new MemoryStorage();
    const gate = await load('app/vault-security-gate.js');
    // Re-install tracking on this fresh MemoryStorage prototype if needed
    const before = gate.readChangeToken();
    globalThis.localStorage.removeItem('mrtictoctalk:app-before-replace:v1');
    globalThis.localStorage.removeItem('mrtictoctalk:app-wishlist:v1');
    assert.equal(gate.readChangeToken(), before, 'Removing absent tracked keys must not bump CHANGE_TOKEN_KEY');
    globalThis.localStorage.setItem('mrtictoctalk:app-wishlist:v1', '[{"id":"w1"}]');
    const afterSet = gate.readChangeToken();
    assert.notEqual(afterSet, before);
    globalThis.localStorage.removeItem('mrtictoctalk:app-wishlist:v1');
    assert.notEqual(gate.readChangeToken(), afterSet, 'Removing an existing tracked key must bump CHANGE_TOKEN_KEY');
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('Muse #14: Erase All keeps erase-pending marker if IndexedDB wipe fails, and clears it when complete', async () => {
  const origLS = globalThis.localStorage, origSS = globalThis.sessionStorage, origIDB = globalThis.indexedDB;
  try {
    globalThis.localStorage = new MemoryStorage();
    globalThis.sessionStorage = new MemoryStorage();
    const plainBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });
    const { idb } = makePhotoIDB(
      [{ id: 'p1', full: plainBlob, thumb: plainBlob }],
      { failOpen: () => true, failDelete: () => true }
    );
    globalThis.indexedDB = idb;
    globalThis.localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({ watches: [{ id: 'p1' }] }));
    const erase = await load('app/erase.js');
    const rep = await erase.permanentlyEraseAllData({
      localStorage: globalThis.localStorage,
      sessionStorage: globalThis.sessionStorage,
      indexedDB: idb,
      eraseDeleteWaitMs: 20,
    });
    assert.equal(rep.complete, false);
    assert.equal(globalThis.localStorage.getItem('mrtictoctalk:app-erase-pending:v1'), '1',
      'Incomplete erase must leave mrtictoctalk:app-erase-pending:v1 so reopen finishes wiping orphaned photos');
    // Now IDB works: second erase completes and clears erase-pending marker
    const { idb: okIdb } = makePhotoIDB([{ id: 'p1', full: plainBlob, thumb: plainBlob }]);
    const rep2 = await erase.permanentlyEraseAllData({
      localStorage: globalThis.localStorage,
      sessionStorage: globalThis.sessionStorage,
      indexedDB: okIdb,
      eraseDeleteWaitMs: 20,
    });
    assert.equal(rep2.complete, true);
    assert.equal(globalThis.localStorage.getItem('mrtictoctalk:app-erase-pending:v1'), null);
  } finally {
    globalThis.localStorage = origLS; globalThis.sessionStorage = origSS; globalThis.indexedDB = origIDB;
  }
});

test('Muse #6: records import records real vault-extras:v1 and app-binders:v1 keys in the import journal', async t => {
  installSwStub();
  const origLS = globalThis.localStorage, origDoc = globalThis.document, origWin = globalThis.window;
  try {
    const storage = globalThis.localStorage = new MemoryStorage();
    globalThis.window = { addEventListener() {}, removeEventListener() {}, confirm: () => true };
    const { byId, doc } = makeDom();
    globalThis.document = doc;
    for (const id of ['backup-file', 'backup-feedback', 'clear-backup-file', 'export-json', 'export-csv',
      'export-wishlist', 'import-backup', 'restore-mode', 'recovery', 'backup-import', 'recommended-backup-anchor']) {
      Object.assign(doc.createElement('input'), { id, files: [] });
    }
    const shared = await load('watch-search/collection-store.js');
    const backup = await load('app/backup.js');
    const db = shared.openCollection(storage);
    let capturedJournal = null;
    const _st = setTimeout; t.mock.method(globalThis, 'setTimeout', (...a) => { const x = _st(...a); x?.unref?.(); return x; });
    const proto = Object.getPrototypeOf(storage);
    const origSet = proto.setItem;
    proto.setItem = function (k, v) {
      if (k === backup.IMPORT_JOURNAL_KEY) {
        try { const parsed = JSON.parse(v); if (parsed.incomingKeys?.length) capturedJournal = parsed; } catch {}
      }
      return origSet.call(this, k, v);
    };
    t.after(() => { proto.setItem = origSet; });
    const ctx = {
      db, reload() {}, refreshControls() {},
      latestPhotos: async () => ({ exportAll: async () => ({}), has: () => false, set: async () => {}, remove: async () => {} }),
    };
    backup.setupBackup(ctx);
    const payload = JSON.stringify([{ id: 'w-ext-1', brand: 'Seiko', model: 'SKX007', reference: 'SKX007' }]);
    byId('backup-file').files = [{ name: 'records.json', size: payload.length, text: async () => payload }];
    byId('restore-mode').value = 'merge';
    await byId('backup-import').dispatch('submit', { preventDefault() {} });
    assert.ok(capturedJournal, 'Import journal must record incomingKeys; feedback=' + byId('backup-feedback')?.textContent);
    assert.ok(capturedJournal.incomingKeys.includes('mrtictoctalk:vault-extras:v1'),
      'incomingKeys must include real EXTRAS_KEY mrtictoctalk:vault-extras:v1, got: ' + JSON.stringify(capturedJournal.incomingKeys));
    assert.ok(!capturedJournal.incomingKeys.includes('mrtictoctalk:app-extras:v1'),
      'incomingKeys must not include non-existent mrtictoctalk:app-extras:v1');
  } finally {
    globalThis.localStorage = origLS; globalThis.document = origDoc; globalThis.window = origWin;
  }
});
