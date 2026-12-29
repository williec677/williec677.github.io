import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const colSrc = readFileSync(new URL('../watch-search/collection.js', import.meta.url), 'utf8');
const storeSrc = readFileSync(new URL('../watch-search/collection-store.js', import.meta.url), 'utf8');

const SEALED = 'mrtictoctalk:vault-sealed:v1';
const STAGING = 'mrtictoctalk:vault-sealed-staging:v1';
const KEY = 'mrtictoctalk:collection:v1';
const PROTECTED_MSG = 'Your Vault is protected. Open the app to add or change watches.';
const EXPORT_MSG = 'Your Vault is protected. Open the app to export a backup.';
const PAUSED_MSG = 'Import is paused for now. Keep your backup file.';
const BUSY_MSG = 'Another tab is finishing a change. Wait a moment and try again.';

class FakeEl {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.listeners = new Map();
    this.attributes = {};
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.name = '';
    this.type = '';
    this.href = '';
    this.options = [];
    this.isConnected = true;
    this._text = '';
    const classes = new Set();
    this.classList = {
      add: (...xs) => xs.forEach(x => classes.add(x)),
      remove: (...xs) => xs.forEach(x => classes.delete(x)),
      contains: x => classes.has(x)
    };
  }
  get textContent() { return this._text + this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get firstChild() { return this.children[0] ?? null; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  async fire(type, event = {}) {
    const out = [];
    for (const fn of this.listeners.get(type) || []) out.push(fn({ type, target: this, preventDefault() {}, ...event }));
    await Promise.all(out);
  }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this._text = ''; this.children = [...items]; }
  replaceWith(...items) { this._replaced = items; }
  remove() { this.isConnected = false; }
  focus() {}
  click() { this.clicked = true; }
  add(opt) { this.options.push(opt); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  matches() { return false; }
  *walk() {
    yield this;
    for (const child of this.children) {
      if (child && typeof child === 'object' && child.walk) yield* child.walk();
    }
    if (this._replaced) {
      for (const child of this._replaced) {
        if (child && typeof child === 'object' && child.walk) yield* child.walk();
      }
    }
  }
  querySelectorAll(sel) {
    const all = [...this.walk()];
    if (sel === 'button') return all.filter(e => e.tagName === 'BUTTON');
    if (sel === 'input[type=file]') return all.filter(e => e.tagName === 'INPUT' && e.type === 'file');
    if (sel === 'a') return all.filter(e => e.tagName === 'A');
    if (sel === 'form') return all.filter(e => e.tagName === 'FORM');
    if (sel === '.vault-status') return all.filter(e => e.className.includes('vault-status'));
    if (sel === '.watch-feedback') return all.filter(e => e.className.includes('watch-feedback'));
    return [];
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: k => { map.delete(String(k)); },
    snap: () => JSON.stringify([...map.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  };
}

let seq = 0;
async function loadEnv({ initial = {}, lockMode = 'grant', blockStorage = false, beforeColLock } = {}) {
  seq += 1;
  const storage = makeStorage(initial);
  const mine = new FakeEl('button');
  const vault = new FakeEl('div');
  const body = new FakeEl('body');
  const blobs = [];
  const doc = {
    body,
    createElement: tag => new FakeEl(tag),
    getElementById: id => id === 'mine' ? mine : id === 'vault' ? vault : null,
    querySelector: sel => sel === '.find #vault' ? vault : null,
    querySelectorAll: () => [],
    addEventListener() {},
    dispatchEvent() {}
  };
  let releaseExclusive;
  let sharedRequested = false;
  const locks = lockMode === 'none' ? undefined : {
    request(name, optsOrFn, maybeFn) {
      const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
      if (name === 'mrtictoctalk:vault-open') {
        sharedRequested = true;
        if (lockMode === 'hang') return new Promise(() => {});
        if (lockMode === 'delayed') {
          return new Promise(resolve => {
            releaseExclusive = () => resolve(fn());
          });
        }
        return Promise.resolve().then(() => fn());
      }
      if (beforeColLock) beforeColLock(storage);
      return Promise.resolve().then(() => fn());
    }
  };
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    navigator: globalThis.navigator,
    FormData: globalThis.FormData,
    Option: globalThis.Option,
    Event: globalThis.Event,
    URL: globalThis.URL,
    fetch: globalThis.fetch,
    indexedDB: globalThis.indexedDB
  };
  const lsProxy = blockStorage ? {
    get length() { throw new Error('SecurityError'); },
    key() { throw new Error('SecurityError'); },
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('SecurityError'); },
    removeItem() { throw new Error('SecurityError'); }
  } : storage;
  globalThis.document = doc;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = lsProxy;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: locks ? { locks } : {} });
  globalThis.FormData = class {
    constructor(form) {
      this.entries = [];
      for (const el of form.walk()) {
        if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') && el.name) {
          this.entries.push([el.name, el.value ?? '']);
        }
      }
    }
    get(k) { return this.entries.find(([name]) => name === k)?.[1] ?? null; }
    [Symbol.iterator]() { return this.entries[Symbol.iterator](); }
  };
  globalThis.Option = class extends FakeEl { constructor(t, v) { super('option'); this.textContent = t; this.value = v ?? t; } };
  globalThis.Event = class { constructor(t, init) { this.type = t; this.detail = init?.detail; } };
  globalThis.URL = class extends prev.URL {
    static createObjectURL(blob) { blobs.push(blob); return 'blob:test/' + blobs.length; }
    static revokeObjectURL() {}
  };
  globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });
  globalThis.indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        const db = {
          close() {},
          createObjectStore() {},
          transaction() {
            const tx = {
              objectStore() {
                return {
                  get() {
                    const g = {};
                    queueMicrotask(() => { g.onsuccess?.(); tx.oncomplete?.(); });
                    return g;
                  }
                };
              }
            };
            return tx;
          }
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    }
  };

  // Cache-busting query imports a fresh module instance per test so lock state is isolated.
  const actions = await import(new URL('../watch-search/collection-actions.js?t=' + seq, import.meta.url).href);
  const collection = await import(new URL('../watch-search/collection.js?t=' + seq, import.meta.url).href);
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (k === 'navigator') Object.defineProperty(globalThis, 'navigator', { configurable: true, value: v });
      else if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  };
  return { actions, collection, storage, vault, blobs, get sharedRequested() { return sharedRequested; }, releaseExclusive: () => releaseExclusive?.(), restore };
}


// Round 3 reproductions (Gemini and Muse review of 179d3e60).
const seedWatch = { source: 'manual', brand: 'Tudor', model: 'Pelagos', reference: '25600', era: 'modern' };
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function seeded(options) {
  const env = await loadEnv(options);
  const raw = (await import(new URL('../watch-search/collection-store.js', import.meta.url).href)).openCollection(env.storage);
  await raw.add(seedWatch, raw.load().revision);
  return env;
}

test('R3 watch-search download rechecks protection after the shared lock is granted', async () => {
  const env = await seeded({ lockMode: 'delayed' });
  try {
    env.collection.showCollection(env.vault, ['Tudor']);
    const dlBtn = env.vault.querySelectorAll('button').find(b => b.textContent === 'Download a backup');
    const clicked = dlBtn.fire('click');
    await settle();
    env.storage.setItem(SEALED, 'sealed while waiting');
    env.releaseExclusive();
    await clicked;
    await settle();
    assert.equal(env.blobs.length, 0, 'download created a file after protection was turned on');
    assert.ok(env.vault.textContent.includes(EXPORT_MSG), env.vault.textContent);
  } finally { env.restore(); }
});
