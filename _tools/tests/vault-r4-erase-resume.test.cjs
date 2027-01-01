'use strict';
// Muse #14 follow-up: an automatic erase resume at /app/ boot must never delete data added after an
// incomplete Erase All (by the person, by a public page, by another tab) or a sealed Vault.
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const CHILD = process.env.VAULT_RESUME_CHILD === '1';
function runIsolated(name) {
  const res = spawnSync(process.execPath, ['--test', '--test-name-pattern=' + name, __filename], { env: { ...process.env, VAULT_RESUME_CHILD: '1', NODE_TEST_CONTEXT: undefined }, encoding: 'utf8' });
  assert.equal(res.status, 0, 'isolated run failed:\n' + res.stdout + res.stderr);
}
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', '..');
const FLAG = 'mrtictoctalk:app-erase-pending:v1';
const COL = 'mrtictoctalk:collection:v1';
const SEALED = 'mrtictoctalk:vault-sealed:v1';
let nonce = 0;
const load = rel => import(pathToFileURL(path.join(ROOT, rel)).href + '?n=' + (++nonce));

class MemoryStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
}

function makePhotoIDB(initial = []) {
  const dbs = new Map([['mrtictoctalk-vault-photos', new Map(initial.map(r => [r.id, r]))]]);
  const makeReq = fn => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
    setTimeout(() => {
      try { req.result = fn(req); req.onsuccess?.({ target: req }); }
      catch (err) { req.error = err; req.onerror?.({ target: req }); }
    }, 1);
    return req;
  };
  class FakeIDBObjectStore {
    constructor(map, tx) { this._map = map; this.transaction = tx; }
    getAll() { return makeReq(() => [...this._map.values()]); }
    put(rec) { return makeReq(() => { this._map.set(rec.id, rec); return rec.id; }); }
    delete(id) { return makeReq(() => { this._map.delete(id); }); }
    clear() { return makeReq(() => { this._map.clear(); }); }
    count() { return makeReq(() => this._map.size); }
  }
  const makeDB = name => {
    const dbObj = {
      name,
      objectStoreNames: { contains: n => n === 'photos' && dbs.has(name), [Symbol.iterator]: function* () { if (dbs.has(name)) yield 'photos'; } },
      createObjectStore: () => { if (!dbs.has(name)) dbs.set(name, new Map()); },
      transaction() {
        const tx = { db: dbObj, oncomplete: null, onerror: null, onabort: null, error: null };
        tx.objectStore = () => new FakeIDBObjectStore(dbs.get(name) ?? new Map(), tx);
        setTimeout(() => tx.oncomplete?.(), 2);
        return tx;
      },
      close() {},
    };
    return dbObj;
  };
  const idb = {
    open(name) {
      return makeReq(req => {
        if (!dbs.has(name)) { dbs.set(name, new Map()); req.result = makeDB(name); req.onupgradeneeded?.({ target: req }); }
        return makeDB(name);
      });
    },
    deleteDatabase(name) { return makeReq(() => { dbs.delete(name); }); },
    async databases() { return [...dbs.keys()].map(name => ({ name })); },
  };
  const photoIds = () => [...(dbs.get('mrtictoctalk-vault-photos')?.keys() ?? [])].sort();
  return { idb, dbs, photoIds };
}

function makeDom() {
  const elements = [];
  function createElement(tag) {
    const el = {
      tag, children: [], hidden: false, disabled: false, value: '', textContent: '', dataset: {}, style: {}, className: '',
      parentElement: { hidden: false }, classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
      append(...n) { this.children.push(...n); }, prepend(...n) { this.children.unshift(...n); },
      setAttribute(k, v) { this[k] = v; }, getAttribute() { return null; }, removeAttribute() {},
      addEventListener(k, fn) { (this._h ??= {})[k] = fn; }, removeEventListener() {},
      replaceChildren(...n) { this.children = n; }, replaceWith() {}, focus() {}, remove() {}, after() {}, before() {}, appendChild(n) { this.children.push(n); return n; },
      querySelector: () => createElement('div'), querySelectorAll: () => [], closest: () => null, contains: () => false,
    };
    elements.push(el);
    return el;
  }
  const body = createElement('body');
  const doc = {
    readyState: 'complete', createElement, body, documentElement: createElement('html'),
    getElementById: id => elements.find(e => e.id === id) ?? Object.assign(createElement('div'), { id }),
    querySelector: () => createElement('div'), querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {},
  };
  return doc;
}

// Boots /app/ exactly as the page does: imports app/boot-app.js with browser globals installed.
async function bootApp(t, { locksBusy = false } = {}) {
  const saved = {};
  for (const k of ['localStorage', 'sessionStorage', 'document', 'window', 'indexedDB', 'navigator', 'location', 'fetch', 'caches']) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  const lockCalls = [];
  const win = {
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; }, scrollTo() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const nav = {
    onLine: true, userAgent: 'node',
    serviceWorker: (() => { const worker = { postMessage(message, ports) { if (message?.type === 'vault-open-windows') ports?.[0]?.postMessage({ paths: ['/app/'] }); } }; return { controller: worker, getRegistration: async () => ({ active: worker }) }; })(),
    locks: {
      request(name, opts, cb) {
        lockCalls.push({ name, mode: opts?.mode ?? 'exclusive' });
        if (locksBusy && opts?.mode === 'exclusive') return Promise.resolve(cb(null));
        const lock = { name, mode: opts?.mode ?? 'exclusive' };
        return Promise.resolve(cb(lock));
      },
      async query() { return { held: [], pending: [] }; },
    },
  };
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: makeDom(), configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'location', { value: { pathname: '/app/', href: 'http://localhost/app/', replace() {}, reload() {} }, configurable: true, writable: true });
  globalThis.history = { replaceState() {}, pushState() {}, state: null };
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
  globalThis.Option ??= class { constructor(text = '', value = '') { this.text = text; this.value = value; } };
  globalThis.requestAnimationFrame ??= () => 0;
  globalThis.cancelAnimationFrame ??= () => {};
  globalThis.MutationObserver ??= class { observe() {} disconnect() {} takeRecords() { return []; } };
  t.after(() => {
    for (const [k, d] of Object.entries(saved)) {
      if (k === 'document') continue;
      if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
    }
  });
  await load('app/boot-app.js');
  // Let boot-time async work (module imports, IndexedDB requests, lock requests) settle.
  for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 10));
  globalThis.__lockCalls = lockCalls;
  return { lockCalls };
}

function install(t, photos = []) {
  const savedLS = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const savedSS = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const savedIDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const ls = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: new MemoryStorage(), configurable: true, writable: true });
  const fake = makePhotoIDB(photos);
  Object.defineProperty(globalThis, 'indexedDB', { value: fake.idb, configurable: true, writable: true });
  t.after(() => {
    for (const [k, d] of [['localStorage', savedLS], ['sessionStorage', savedSS], ['indexedDB', savedIDB]]) {
      if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
    }
  });
  return { ls, ...fake };
}

const photo = id => ({ id, full: new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }), thumb: null, width: 1, height: 1 });
const watchJson = (...ids) => JSON.stringify({ version: 2, watches: ids.map(id => ({ id, brand: 'Rolex', model: 'Submariner ' + id })) });

test('#14a: incomplete erase, then a new watch and photo are added, then /app/ reopens: nothing new is deleted', async t => {
  if (!CHILD) return runIsolated('#14a:');
  const env = install(t, [photo('old-1'), photo('old-2')]);
  env.ls.setItem(COL, watchJson('old-1', 'old-2'));
  const erase = await load('app/erase.js');
  // Incomplete erase: the photo database cannot be deleted (blocked by another open connection).
  const blockedIdb = { ...env.idb, deleteDatabase() { const req = { onsuccess: null, onerror: null, onblocked: null }; setTimeout(() => req.onblocked?.({}), 1); return req; } };
  const rep = await erase.permanentlyEraseAllData({ localStorage: env.ls, sessionStorage: globalThis.sessionStorage, indexedDB: blockedIdb, eraseDeleteWaitMs: 20 });
  assert.equal(rep.complete, false, 'precondition: erase is incomplete ' + JSON.stringify(rep.databaseFailures));
  assert.equal(env.ls.getItem(COL), null, 'precondition: records were cleared');
  // The person adds a new watch with a photo before reopening.
  env.ls.setItem(COL, watchJson('new-1'));
  env.dbs.get('mrtictoctalk-vault-photos').set('new-1', photo('new-1'));
  await bootApp(t);
  assert.equal(env.ls.getItem(COL), watchJson('new-1'), 'watch added after the incomplete erase must survive the next /app/ open');
  assert.ok(env.photoIds().includes('new-1'), 'photo of the newly added watch must survive, photos now: ' + JSON.stringify(env.photoIds()));
});

test('#14b: flag set, a watch added from a public page before /app/ reopens: the watch is kept', async t => {
  if (!CHILD) return runIsolated('#14b:');
  const env = install(t, [photo('orphan-1')]);
  env.ls.setItem(FLAG, '1');
  env.ls.setItem('mrtictoctalk:/collector-vault/:v2', JSON.stringify({ version: 2, watches: [{ id: 'pub-1', brand: 'Omega', model: 'Speedmaster' }] }));
  await bootApp(t);
  assert.notEqual(env.ls.getItem('mrtictoctalk:/collector-vault/:v2'), null, 'watch added on /collector-vault/ must survive /app/ boot');
});

test('#14c: flag set while another tab holds the Vault open: boot deletes nothing and leaves the flag for the next open', async t => {
  if (!CHILD) return runIsolated('#14c:');
  const env = install(t, [photo('orphan-1')]);
  env.ls.setItem(FLAG, '1');
  const { lockCalls } = await bootApp(t, { locksBusy: true });
  assert.deepEqual(env.photoIds(), ['orphan-1'], 'no photo cleanup while another tab holds the Vault');
  assert.equal(env.ls.getItem(FLAG), '1', 'flag stays so the next open can finish the cleanup');
  assert.ok(lockCalls.some(c => c.mode === 'exclusive'), 'cleanup must try the exclusive Vault lock, calls: ' + JSON.stringify(lockCalls));
});

test('#14d: flag set with a sealed Vault present: the sealed Vault is kept', async t => {
  if (!CHILD) return runIsolated('#14d:');
  const env = install(t, [{ id: 'sealed-1', sealed: true, iv: 'x', data: 'y' }]);
  env.ls.setItem(FLAG, '1');
  const sealedValue = JSON.stringify({ v: 1, salt: 'abc', iv: 'def', data: 'ghi' });
  env.ls.setItem(SEALED, sealedValue);
  await bootApp(t);
  assert.equal(env.ls.getItem(SEALED), sealedValue, 'sealed Vault must survive /app/ boot');
  assert.deepEqual(env.photoIds(), ['sealed-1'], 'sealed photos must survive /app/ boot');
});

test('#14e: flag set, Vault empty, no other tab: orphan photos are cleaned and the flag is cleared', async t => {
  if (!CHILD) return runIsolated('#14e:');
  const env = install(t, [photo('orphan-1'), photo('orphan-2')]);
  env.ls.setItem(FLAG, '1');
  await bootApp(t);
  assert.deepEqual(env.photoIds(), [], 'orphaned photos from the interrupted erase are removed');
  assert.equal(env.ls.getItem(FLAG), null, 'flag cleared after cleanup');
});

test('#14f: with no flag set, boot runs synchronously as before (no deferred microtask)', async t => {
  const env = install(t, []);
  env.ls.setItem(COL, watchJson('w-1'));
  const src = require('node:fs').readFileSync(path.join(ROOT, 'app/boot-app.js'), 'utf8');
  assert.doesNotMatch(src, /pendingEraseDone\.then\(\(\) => \{\s*\nif \(hasExistingVaultState/, 'boot code must not always be wrapped in pendingEraseDone.then');
});

for (const [label, key, value] of [
  ['Wishlist', 'mrtictoctalk:app-wishlist:v1', JSON.stringify([{ id: 'wish-1', brand: 'Patek', model: 'Calatrava' }])],
  ['extras', 'mrtictoctalk:vault-extras:v1', JSON.stringify({ format: 'mrtictoctalk.vault-extras', version: 1, wear: {}, serials: { x: 'SN-1' } })],
  ['binders', 'mrtictoctalk:app-binders:v1', JSON.stringify([{ id: 'b1', name: 'Divers' }])],
]) {
  test('#14g: flag set with only ' + label + ' present: ' + label + ' is kept and nothing is deleted', async t => {
    if (!CHILD) return runIsolated('#14g: flag set with only ' + label);
    const env = install(t, [photo('orphan-1')]);
    env.ls.setItem(FLAG, '1');
    env.ls.setItem(key, value);
    await bootApp(t);
    assert.equal(env.ls.getItem(key), value, label + ' must survive /app/ boot');
  });
}
