'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { installSwStub } = require('./helpers/sw-stub.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const load = rel => import(pathToFileURL(path.join(ROOT, rel)).href);
const LIMIT = 96 * 1024 * 1024;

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

const COL = 'mrtictoctalk:collection:v1';

async function withErase(run) {
  installSwStub();
  const names = ['localStorage', 'sessionStorage', 'document', 'location', 'indexedDB', 'window', 'caches'];
  const saved = new Map(names.map(n => [n, Object.getOwnPropertyDescriptor(globalThis, n)]));
  try {
    globalThis.window = { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} };
    globalThis.localStorage = new MemoryStorage();
    globalThis.sessionStorage = new MemoryStorage();
    const fake = makePhotoIDB([]);
    globalThis.indexedDB = fake.idb;
    const state = { replacedUrl: null, duringErase: null };
    Object.defineProperty(globalThis, 'caches', { configurable: true, writable: true, value: { keys: async () => [], delete: async () => true } });
    const databases = fake.idb.databases;
    fake.idb.databases = async () => {
      if (state.duringErase) { const fn = state.duringErase; state.duringErase = null; fn(); }
      return databases();
    };
    globalThis.location = { pathname: '/app/', replace(u) { state.replacedUrl = u; } };
    const { byId, doc } = makeDom();
    globalThis.document = doc;
    for (const id of [
      'erase-all', 'erase-dialog', 'erase-step-one', 'erase-step-two', 'erase-continue',
      'erase-backup-gate', 'erase-backup-file', 'erase-verify-button', 'erase-verify-status',
      'erase-without-backup', 'erase-no-backup-warning', 'erase-confirm-text', 'erase-confirm',
      'erase-dialog-feedback', 'erase-feedback', 'erase-cancel', 'erase-cancel-two'
    ]) Object.assign(doc.createElement('button'), { id });

    const shared = await load('watch-search/collection-store.js');
    const db = shared.openCollection(globalThis.localStorage);
    await db.add({ brand: 'Omega', model: 'Speedmaster', reference: '310.30' }, db.load().revision);
    const latestPhotos = async () => ({ exportAll: async () => ({}), has: () => false });
    const backup = await load('app/backup.js');
    const bundle = await backup.buildBundle({ db, latestPhotos });
    const erase = await load('app/erase.js');
    erase.setupErase({ db, latestPhotos, status() {} });
    await byId('erase-all').click();
    byId('erase-backup-file').files = [new File([JSON.stringify(bundle)], 'vault-backup.json', { type: 'application/json' })];
    await byId('erase-verify-button').click();
    assert.match(byId('erase-verify-status').textContent, /Backup verified/, byId('erase-verify-status').textContent);
    await byId('erase-continue').click();
    assert.equal(byId('erase-step-two').hidden, false);
    byId('erase-confirm-text').value = 'ERASE';
    byId('erase-confirm-text').dispatch('input');
    await run({ erase, state, byId, fake, db });
  } finally {
    for (const [n, d] of saved) {
      if (d) Object.defineProperty(globalThis, n, d);
      else delete globalThis[n];
    }
  }
}

test('Erase All: a change from another tab just before the final confirm erases nothing and asks for a new backup', () => withErase(async ({ state, byId }) => {
  // A public collection page writes the collection directly without changing the backup tracking token.
  const beforeToken = localStorage.getItem('mrtictoctalk:bt:v1');
  const collection = JSON.parse(localStorage.getItem(COL));
  collection.watches[0].model = 'Changed in another tab';
  const changed = JSON.stringify(collection);
  localStorage.m.set(COL, changed);
  assert.equal(localStorage.getItem('mrtictoctalk:bt:v1'), beforeToken);

  await byId('erase-confirm').click();

  assert.equal(state.replacedUrl, null);
  assert.equal(localStorage.getItem(COL), changed, 'nothing was erased');
  const message = byId('erase-dialog-feedback').textContent;
  assert.match(message, /no longer matches the backup/i);
  assert.match(message, /Nothing was erased/);
  assert.match(message, /Save a new Full Vault backup/);
  assert.equal(byId('erase-backup-gate').hidden, false, 'backup gate is shown again');
}));

test('Erase All: a change during the erase keeps the new data and reports that erase did not finish', () => withErase(async ({ state, byId }) => {
  const later = JSON.stringify({ version: 2, watches: [{ id: 'later', brand: 'Seiko', model: 'Saved during erase' }] });
  let wrote = false;
  state.duringErase = () => { localStorage.setItem(COL, later); wrote = true; };

  await byId('erase-confirm').click();

  assert.equal(wrote, true, 'the other tab wrote during the erase');
  assert.equal(localStorage.getItem(COL), later, 'data saved during the erase is kept');
  assert.equal(state.replacedUrl, null);
  const message = byId('erase-dialog-feedback').textContent;
  assert.match(message, /Erase did not finish/);
  assert.match(message, /another tab saved Vault data while Erase All was running/);
}));

test('Erase All: a verified unchanged Vault is erased normally', () => withErase(async ({ state, byId }) => {
  await byId('erase-confirm').click();
  assert.equal(state.replacedUrl, '/app/', byId('erase-dialog-feedback').textContent);
  assert.equal(localStorage.getItem(COL), null);
  assert.equal(localStorage.getItem('mrtictoctalk:app-erase-pending:v1'), null);
}));
