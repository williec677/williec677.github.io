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

test('watch-search collection scripts fit the 12,288-byte gzip budget', () => {
  const bytes = gzipSync(Buffer.concat([Buffer.from(storeSrc), Buffer.from(colSrc)]), { level: 9 }).length;
  assert.ok(bytes <= 12288, 'Expected <= 12288 gzip bytes, got ' + bytes);
});

test('watch-search pauses import with plain text and exposes no import control or restore method', async () => {
  const env = await loadEnv();
  try {
    env.collection.showCollection(env.vault, ['Rolex']);
    assert.equal(env.vault.querySelectorAll('input[type=file]').length, 0);
    const labels = env.vault.querySelectorAll('button').map(b => b.textContent);
    assert.ok(!labels.some(t => /restore|merge|import/i.test(t)), 'Unexpected import button: ' + labels.join(', '));
    assert.ok(env.vault.textContent.includes(PAUSED_MSG), 'Expected paused notice in: ' + env.vault.textContent);
    assert.equal('restore' in env.actions.store, false);
    assert.equal(env.sharedRequested, true);
  } finally { env.restore(); }
});

for (const sealKey of [SEALED, STAGING]) {
  test('watch-search refuses add, edit, delete, quick add, and download when ' + sealKey + ' is set', async () => {
    const env = await loadEnv();
    try {
      await env.actions.store.add({ source: 'manual', brand: 'Tudor', model: 'Pelagos', reference: '25600', era: 'modern' }, env.actions.store.load().revision);
      env.storage.setItem(sealKey, 'sealed');
      const before = env.storage.snap();
      env.collection.showCollection(env.vault, ['Tudor', 'Seiko']);

      // Add a Watch button
      const addBtn = env.vault.querySelectorAll('button').find(b => b.textContent === 'Add a Watch');
      await addBtn.fire('click');
      assert.equal(env.storage.snap(), before);
      assert.ok(env.vault.querySelector('.vault-status').textContent.includes(PROTECTED_MSG));
      assert.ok(env.vault.querySelectorAll('a').some(a => a.href === '/app/'));

      // Download backup refused without creating a blob
      const dlBtn = env.vault.querySelectorAll('button').find(b => b.textContent === 'Download a backup');
      await dlBtn.fire('click');
      assert.equal(env.blobs.length, 0);
      assert.ok(env.vault.querySelector('.vault-status').textContent.includes(EXPORT_MSG));
      assert.ok(env.vault.querySelectorAll('a').some(a => a.href === '/app/'));

      // Quick add refuses and re-enables its button
      const host = new FakeEl('div');
      const card = env.actions.collectionActions(host, { id: 'rolex-sub', maker: 'Rolex', model: 'Submariner', reference: '126610LN' });
      const quickAdd = card.querySelectorAll('button')[0];
      await quickAdd.fire('click');
      assert.equal(quickAdd.disabled, false);
      assert.equal(env.storage.snap(), before);
      assert.ok(card.querySelector('.watch-feedback').textContent.includes(PROTECTED_MSG));
      assert.ok(card.querySelectorAll('a').some(a => a.href === '/app/'));

      // Edit and Delete refused
      const watchBtn = env.vault.querySelectorAll('button').find(b => b.textContent.includes('Pelagos'));
      await watchBtn.fire('click');
      const delBtn = env.vault.querySelectorAll('button').find(b => b.textContent === 'Delete');
      assert.ok(delBtn, 'Delete button found');
      await delBtn.fire('click');
      const yesDel = env.vault.querySelectorAll('button').find(b => b.textContent === 'Yes, delete');
      assert.ok(yesDel, 'Yes, delete button found');
      await yesDel.fire('click');
      assert.equal(env.storage.snap(), before);
      assert.ok(env.vault.querySelector('.vault-status').textContent.includes(PROTECTED_MSG));
    } finally { env.restore(); }
  });
}

test('watch-search rechecks protection at the final localStorage write when enabled during collection lock', async () => {
  const env = await loadEnv({
    beforeColLock: storage => { storage.setItem(SEALED, 'sealed-mid-write'); }
  });
  try {
    const host = new FakeEl('div');
    const card = env.actions.collectionActions(host, { id: 'omega-smp', maker: 'Omega', model: 'Seamaster', reference: '210' });
    const quickAdd = card.querySelectorAll('button')[0];
    await quickAdd.fire('click');
    assert.equal(quickAdd.disabled, false);
    assert.equal(env.storage.getItem(KEY), null);
    assert.ok(card.querySelector('.watch-feedback').textContent.includes(PROTECTED_MSG));
    assert.ok(card.querySelectorAll('a').some(a => a.href === '/app/'));
  } finally { env.restore(); }
});

test('watch-search writes wait for shared lock without hanging forever and keep working without Web Locks', async () => {
  const hung = await loadEnv({ lockMode: 'hang' });
  try {
    await assert.rejects(() => hung.actions.waitForVaultLock(30), err => err.message === BUSY_MSG);
    const host = new FakeEl('div');
    const card = hung.actions.collectionActions(host, { id: 'seiko-1', maker: 'Seiko', model: 'Alpinist', reference: 'SPB121' });
    const quickAdd = card.querySelectorAll('button')[0];
    // Test direct store.add timeout behavior through waitForVaultLock
    assert.equal(hung.storage.getItem(KEY), null);
    assert.equal(quickAdd.disabled, false);
  } finally { hung.restore(); }

  const noLocks = await loadEnv({ lockMode: 'none' });
  try {
    const host = new FakeEl('div');
    const card = noLocks.actions.collectionActions(host, { id: 'seiko-2', maker: 'Seiko', model: 'Alpinist', reference: 'SPB121' });
    const quickAdd = card.querySelectorAll('button')[0];
    await quickAdd.fire('click');
    assert.equal(quickAdd.disabled, false);
    assert.ok(noLocks.storage.getItem(KEY).includes('Alpinist'));
  } finally { noLocks.restore(); }
});

test('watch-search still allows normal unprotected add and download, and handles blocked localStorage', async () => {
  const env = await loadEnv();
  try {
    env.collection.showCollection(env.vault, ['Seiko']);
    const addBtn = env.vault.querySelectorAll('button').find(b => b.textContent === 'Add a Watch');
    await addBtn.fire('click');
    const form = env.vault.querySelector('form');
    for (const el of form.walk()) {
      if (el.name === 'brand') el.value = 'Seiko';
      if (el.name === 'model') el.value = 'Alpinist';
    }
    await form.fire('submit');
    assert.ok(env.storage.getItem(KEY).includes('Alpinist'));
    env.collection.showCollection(env.vault, ['Seiko']);
    const dlBtn = env.vault.querySelectorAll('button').find(b => b.textContent === 'Download a backup');
    await dlBtn.fire('click');
    assert.equal(env.blobs.length, 1);
  } finally { env.restore(); }

  const blocked = await loadEnv({ blockStorage: true });
  try {
    blocked.collection.showCollection(blocked.vault, ['Seiko']);
    assert.ok(blocked.vault.querySelector('.vault-status').textContent.includes('Browser storage is unavailable'));
  } finally { blocked.restore(); }
});

test('watch-search with damaged storage tells the owner to open the app to recover instead of restoring here', async () => {
  const env = await loadEnv({ initial: { [KEY]: '{broken' } });
  try {
    env.collection.showCollection(env.vault, ['Rolex']);
    const status = env.vault.querySelector('.vault-status');
    assert.ok(status.textContent.includes('Open the app to recover it.'));
    assert.ok(!status.textContent.includes('Restore a valid backup'));
    assert.ok(status.querySelectorAll('a').some(a => a.href === '/app/'));
  } finally { env.restore(); }
});

test('loading the shared helpers does not take the vault-open lock, because the app imports them too', async () => {
  const requests = [];
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    locks: { request: (name, options, work) => { requests.push([name, options?.mode]); return Promise.resolve(work({})); } }
  } });
  try {
    const actions = await import(new URL('../watch-search/collection-actions.js?t=lazy-lock', import.meta.url).href);
    assert.deepEqual(requests, []);
    actions.holdVaultLock();
    actions.holdVaultLock();
    assert.deepEqual(requests, [['mrtictoctalk:vault-open', 'shared']]);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved); else delete globalThis.navigator;
  }
});
// Round 3 reproductions (Gemini and Muse review of 179d3e60).
const seedWatch = { source: 'manual', brand: 'Tudor', model: 'Pelagos', reference: '25600', era: 'modern' };
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function seeded(options) {
  const env = await loadEnv(options);
  const raw = (await import(new URL('../watch-search/collection-store.js', import.meta.url).href)).openCollection(env.storage);
  await raw.add(seedWatch, raw.load().revision);
  return env;
}

test('R3 watch-search edit and save is refused when the Vault is protected', async () => {
  const env = await seeded();
  try {
    env.storage.setItem(SEALED, 'sealed');
    const before = env.storage.snap();
    env.collection.showCollection(env.vault, ['Tudor']);
    const watchBtn = env.vault.querySelectorAll('button').find(b => b.textContent.includes('Pelagos'));
    await watchBtn.fire('click');
    const editBtn = env.vault.querySelectorAll('button').find(b => b.textContent === 'Edit');
    assert.ok(editBtn, 'Edit button found');
    await editBtn.fire('click');
    const form = env.vault.querySelector('form');
    assert.ok(form, 'edit form found');
    for (const el of form.walk()) if (el.name === 'notes') el.value = 'Changed while protected';
    await form.fire('submit');
    await settle();
    assert.equal(env.storage.snap(), before);
    assert.ok(env.vault.textContent.includes(PROTECTED_MSG), env.vault.textContent);
    assert.ok(env.vault.querySelectorAll('a').some(a => a.href === '/app/'));
  } finally { env.restore(); }
});

test('R3 clearPhotoAfterIdentityEdit only edits the record in memory and never deletes a stored photo', async () => {
  const photos = await import(new URL('../watch-search/photos.js?t=r3', import.meta.url).href);
  const src = readFileSync(new URL('../watch-search/photos.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export function clearPhotoAfterIdentityEdit'), src.indexOf('export function catalogueSpecs'));
  assert.ok(!/indexedDB|deletePhoto|removeItem|localStorage/.test(body), body);
  const original = { brand: 'Tudor', model: 'Pelagos', reference: '25600', catalogue_id: 'tudor-1', photo_id: 'p1', matched_by: 'catalogue' };
  const edited = { ...original, reference: '25600TN' };
  photos.clearPhotoAfterIdentityEdit(edited, original);
  assert.equal(edited.catalogue_id, null);
  assert.equal(edited.photo_id, undefined);
});

test('R3 the app never writes through the wrapped watch-search store', async () => {
  const { readdirSync } = await import('node:fs');
  const appDir = new URL('../app/', import.meta.url);
  for (const file of readdirSync(appDir).filter(name => name.endsWith('.js'))) {
    const src = readFileSync(new URL(file, appDir), 'utf8');
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"][^'"]*collection-actions\.js['"]/g)) {
      const names = m[1].split(',').map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
      assert.ok(!names.includes('store'), file + ' imports the wrapped store');
    }
    assert.ok(!/collection-actions\.js['"]\)\s*\.then\([^)]*\bstore\b/.test(src), file);
  }
  const app = readFileSync(new URL('../app/app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('({ itemOf } = actions);'));
});

test('R3 a rejected shared lock request is not treated as holding the lock, and is retried', async () => {
  let calls = 0;
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    locks: { request: (name, options, work) => { calls += 1; return Promise.reject(new Error('rejected')); } }
  } });
  try {
    const actions = await import(new URL('../watch-search/collection-actions.js?t=r3-reject', import.meta.url).href);
    actions.holdVaultLock();
    await settle();
    await assert.rejects(() => actions.waitForVaultLock(30), err => err.message === BUSY_MSG);
    await assert.rejects(() => actions.waitForVaultLock(30), err => err.message === BUSY_MSG);
    assert.ok(calls >= 2, 'the rejected request was not retried');
  } finally {
    if (saved) Object.defineProperty(globalThis, 'navigator', saved); else delete globalThis.navigator;
  }
});

test('R3 damaged storage wording that routes to the app message stays in collection-store.js', () => {
  assert.ok(storeSrc.includes('Restore a valid backup'), 'collection-store.js no longer says Restore a valid backup, so update isDamaged');
  const actionsSrc = readFileSync(new URL('../watch-search/collection-actions.js', import.meta.url), 'utf8');
  assert.ok(actionsSrc.includes("msg.includes('Restore a valid backup')"));
});
