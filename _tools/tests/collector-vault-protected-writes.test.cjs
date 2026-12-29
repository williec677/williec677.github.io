'use strict';
// Runs the /collector-vault/ controller with real collection, photo and Wrist Check stores.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const load = file => import(pathToFileURL(path.join(root, file)).href);
const KEY = 'mrtictoctalk:collection:v1';
const SEALED = 'mrtictoctalk:vault-sealed:v1';
const EXTRAS = 'mrtictoctalk:vault-extras:v1';
const MESSAGE = 'Your Vault is protected. Open the app to add or change watches.';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==';
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const cleanup = [];
afterEach(() => { while (cleanup.length) cleanup.pop()(); });

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase(); this.children = []; this.listeners = new Map();
    this.dataset = {}; this.style = {}; this.attributes = {}; this.value = ''; this.files = [];
    this.hidden = false; this.disabled = false; this._text = ''; this.readOnly = false;
    const classes = new Set();
    this.classList = { add: x => classes.add(x), remove: x => classes.delete(x), contains: x => classes.has(x), toggle() {} };
    this.elements = new Proxy({}, { get: (obj, key) => obj[key] ??= new Element('input') });
  }
  get textContent() { return this._text + this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  async fire(type, event = {}) {
    const results = [];
    for (const fn of this.listeners.get(type) || []) results.push(fn({ type, target: this, preventDefault() {}, ...event }));
    await Promise.all(results);
  }
  append(...items) { this.children.push(...items); }
  prepend(...items) { this.children.unshift(...items); }
  replaceChildren(...items) { this._text = ''; this.children = [...items]; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  querySelectorAll() { return []; }
  querySelector(selector) {
    const tag = selector.toUpperCase();
    const walk = node => {
      for (const c of node.children || []) {
        if (typeof c === 'string') continue;
        if (c.tagName === tag) return c;
        const found = walk(c); if (found) return found;
      }
      return null;
    };
    return walk(this);
  }
  get options() { return this.children; }
  get length() { return this.children.length; }
  [Symbol.iterator]() { return this.children[Symbol.iterator](); }
  add(item) { this.append(item); }
  focus() {} click() { this.clicked = (this.clicked || 0) + 1; } reset() {} remove() {}
}

async function harness({ protectedAtStart = false, empty = false, lockMode = 'grant' } = {}) {
  const saved = new Map();
  const setGlobal = (name, value) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    cleanup.push(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    });
  };
  const data = new Map();
  const storage = {
    get length() { return data.size; },
    key: i => [...data.keys()][i] ?? null,
    getItem: k => data.has(String(k)) ? data.get(String(k)) : null,
    setItem: (k, v) => { data.set(String(k), String(v)); },
    removeItem: k => { data.delete(String(k)); }
  };
  const state = { beforeLock: null, beforePhotoOpen: null, beforePrepare: null, confirmAction: null, photoWrites: 0 };
  const navigator = {
    ...(lockMode === 'none' ? {} : {
      locks: { request: async (name, a, b) => {
        const fn = typeof a === 'function' ? a : b;
        if (name === 'mrtictoctalk:vault-open') {
          if (lockMode === 'hang') return new Promise(() => {});
          if (lockMode === 'reject') return Promise.reject(new Error('lock request rejected'));
          if (lockMode === 'delayed') return new Promise(resolve => { state.releaseShared = () => resolve(fn()); });
          return Promise.resolve().then(() => fn());
        }
        await Promise.resolve();
        if (state.beforeLock) { const hook = state.beforeLock; state.beforeLock = null; hook(); }
        return fn();
      } }
    }),
    storage: { persist: async () => true }
  };
  const indexedDB = {
    open() {
      const req = {};
      setTimeout(() => {
        if (state.beforePhotoOpen) { const hook = state.beforePhotoOpen; state.beforePhotoOpen = null; hook(); }
        const db = {
          createObjectStore() {},
          close() {},
          transaction(name, mode) {
            const tx = { result: undefined };
            tx.objectStore = () => {
              const op = fn => { if (mode === 'readwrite') state.photoWrites++; return { result: fn() }; };
              return {
                getAll: () => ({ result: [...saved.values()] }),
                put: record => op(() => { saved.set(record.id, record); return record.id; }),
                delete: id => op(() => { saved.delete(id); }),
                clear: () => op(() => { saved.clear(); }),
                get: () => { const r = {}; setTimeout(() => r.onsuccess?.(), 0); return r; }
              };
            };
            setTimeout(() => tx.oncomplete?.(), 0);
            return tx;
          }
        };
        req.result = db; state.photoDb = db; req.onsuccess?.();
      }, 0);
      return req;
    }
  };
  const elements = new Map();
  const byId = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  byId('vault-catalog').textContent = '{}';
  const document = new Element('document');
  document.getElementById = byId;
  document.querySelector = selector => byId(selector);
  document.createElement = tag => new Element(tag);
  document.createElementNS = (ns, tag) => new Element(tag);
  document.body = new Element('body');
  document.activeElement = null;
  const window = new Element('window');
  const Option = function (text, value) { const o = new Element('option'); o.textContent = text; o.value = value; return o; };
  const confirm = () => { if (state.confirmAction) state.confirmAction(); return true; };

  setGlobal('localStorage', storage); setGlobal('sessionStorage', storage);
  setGlobal('navigator', navigator); setGlobal('indexedDB', indexedDB);
  setGlobal('document', document); setGlobal('window', window);

  const [collection, photoModule, extrasModule, wear, actionsPhotos] = await Promise.all([
    load('watch-search/collection-store.js'), load('assets/js/vault-photos.js'), load('assets/js/vault-extras.js'),
    load('assets/js/vault-wear-log.js'), load('watch-search/photos.js')
  ]);
  const jpeg = () => new Blob([Uint8Array.from(atob(JPEG.split(',')[1]), c => c.charCodeAt(0))], { type: 'image/jpeg' });
  let id = 'original';
  if (!empty) {
    const db = collection.openCollection();
    const created = await db.add({ source: 'manual', brand: 'Tudor', model: 'Pelagos', reference: '25600', era: 'modern' }, db.load().revision);
    id = created.watches[0].id;
    saved.set(id, { id, full: jpeg(), thumb: jpeg(), width: 1, height: 1 });
    storage.setItem(EXTRAS, JSON.stringify({ format: wear.EXTRAS_FORMAT, version: 1, wear: {}, serials: {} }));
  }
  const protect = () => storage.setItem(SEALED, 'synthetic sealed vault');
  if (protectedAtStart) protect();

  let saveEasy, extras;
  const dependencies = {
    ...collection, ...photoModule, ...extrasModule, ...wear, ...actionsPhotos,
    loadIndex: async () => ({ brands: [] }),
    easyAdd: (rootNode, panel, save) => { saveEasy = save; return { input: new Element('input'), value: '' }; },
    vaultExtras: options => (extras = extrasModule.vaultExtras(options)),
    preparePhoto: async () => {
      await Promise.resolve();
      if (state.beforePrepare) state.beforePrepare();
      return { full: jpeg(), thumb: jpeg(), width: 1, height: 1 };
    },
    thumbFromBlob: async () => {
      if (state.beforeThumb) state.beforeThumb();
      return { thumb: jpeg(), width: 1, height: 1 };
    }
  };
  const timers = new Set();
  const context = {
    ...dependencies, document, window, navigator, localStorage: storage, sessionStorage: storage, indexedDB,
    Option, confirm, Blob, URL, console, Date, Map, Set, Promise, JSON, Error, Object, Array,
    VaultRegister: { render() {}, filter() {} }, CollectorCharts: { vault() {} },
    Event, setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (ms > 1000) timers.add(t); return t; },
    clearTimeout
  };
  cleanup.push(() => { for (const t of timers) clearTimeout(t); });
  let source = fs.readFileSync(path.join(root, 'assets/js/collector-vault.js'), 'utf8');
  source = source.replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];?\s*$/gm, '');
  vm.runInNewContext(source, context, { filename: 'collector-vault.js' });
  await tick(); await tick();

  const action = name => {
    const button = new Element('button'); button.dataset.action = name;
    const card = { dataset: { id } };
    button.closest = selector => selector === '[data-action]' ? button : card;
    return byId('#vault').fire('click', { target: button });
  };
  const snap = () => JSON.stringify({
    local: [...data.entries()].sort(),
    photos: [...saved.entries()].map(([k, v]) => [k, v.full?.size, v.width, v.height, v.added || null]),
    photoWrites: state.photoWrites
  });
  const backup = (withMedia = true) => {
    const value = { format: 'mrtictoctalk.collection', version: 1, backed_up_on: '', conflicts: [], held: [],
      watches: [{ id: 'imported', source: 'manual', brand: 'Omega', model: 'Seamaster', reference: '210', era: 'modern', added_on: '2026-12-01' }] };
    if (withMedia) {
      value.vault_photos = { version: 1, photos: { imported: JPEG } };
      value.vault_extras = { version: 1, wear: { '2026-12-01': ['imported'] }, serials: { imported: 'ABC123' } };
    }
    const text = JSON.stringify(value);
    return { size: text.length, text: async () => { if (state.beforeFileRead) state.beforeFileRead(); return text; } };
  };
  const run = {
    'find and add': async () => { try { await saveEasy({ source: 'manual', brand: 'Omega', model: 'Seamaster' }, 'Omega Seamaster'); } catch (e) { state.easyError = e; } },
    'photo add': async () => {
      await action('photo-add');
      byId('owner-photo-input').files = [{ name: 'photo.jpg', type: 'image/jpeg' }];
      await byId('owner-photo-input').fire('change'); await tick();
    },
    'photo delete': async () => { await action('photo-delete'); await tick(); },
    wear: async () => {
      const button = { dataset: { wear: id } };
      await byId('wrist-check').fire('click', { target: { closest: () => button } });
    },
    serial: async () => {
      const row = new Element(); row.dataset.id = id; row.dataset.name = 'Tudor';
      const input = new Element('input'); input.value = 'NEW123';
      row.append(input, new Element('button'));
      input.closest = selector => selector === 'input' ? input : selector === '.serial-row' ? row : null;
      await byId('insurance-serials').fire('change', { target: input });
    },
    'serial removal': async () => {
      const row = new Element(); row.dataset.id = id;
      const input = new Element('input'); input.value = '';
      row.append(input, new Element('button'));
      input.closest = selector => selector === 'input' ? input : selector === '.serial-row' ? row : null;
      await byId('insurance-serials').fire('change', { target: input });
    },
    'manual add': async () => {
      const f = byId('watch-entry'); f.elements.brand.value = 'Seiko'; f.elements.model.value = 'Alpinist';
      await f.fire('submit'); await tick(); await tick();
    },
    edit: async () => {
      await action('edit'); byId('watch-entry').elements.notes.value = 'Edited';
      await byId('watch-entry').fire('submit'); await tick(); await tick();
    },
    'delete watch': async () => { await action('delete'); await tick(); await tick(); },
    service: async () => {
      const f = byId('service-entry'); f.elements.watchId.value = id; f.elements.date.value = '2026-06-15';
      f.elements.cost.value = '100'; f.elements.description.value = 'Full service'; f.elements.nextDate.value = '';
      await f.fire('submit'); await tick(); await tick();
    },
    clear: async () => { await byId('clear-vault').fire('click'); await tick(); await tick(); }
  };
  return { run, state, storage, saved, snap, protect, byId, id, get extras() { return extras; }, wear };
}

function assertProtected(h) {
  const notice = h.byId('vault-status');
  assert.ok(notice.textContent.includes(MESSAGE), 'Expected protected message, got: ' + notice.textContent);
  assert.ok(notice.children.some(c => c && c.href === '/app/'), 'Expected a link to /app/');
}

for (const when of ['opened protected', 'protected after loading']) {
  for (const name of ['find and add', 'photo add', 'photo delete', 'wear', 'serial', 'serial removal', 'manual add', 'edit', 'delete watch', 'service', 'clear']) {
    test(name + ': ' + when + ' leaves storage unchanged and shows the app link', async () => {
      const h = await harness({ protectedAtStart: when === 'opened protected' });
      if (name === 'photo add') {
        // Open the picker on an unprotected page, then return to the intended protected state.
        const wasProtected = h.storage.getItem(SEALED) !== null;
        h.storage.removeItem(SEALED);
        const button = new Element('button'); button.dataset.action = 'photo-add';
        button.closest = selector => selector === '[data-action]' ? button : { dataset: { id: h.id } };
        await h.byId('#vault').fire('click', { target: button });
        if (wasProtected) h.protect();
      }
      h.protect();
      const before = h.snap();
      h.byId('vault-status').replaceChildren();
      if (name === 'photo add') {
        h.byId('owner-photo-input').files = [{ name: 'photo.jpg', type: 'image/jpeg' }];
        await h.byId('owner-photo-input').fire('change'); await tick();
      } else await h.run[name]();
      assert.equal(h.snap(), before);
      assertProtected(h);
    });
  }
}

const races = [
  ['photo preparation', 'photo add', h => { h.state.beforePrepare = h.protect; }, false],
  ['photo IndexedDB opening', 'photo add', h => { h.state.beforePhotoOpen = h.protect; }, false],
  ['photo deletion IndexedDB opening', 'photo delete', h => { h.state.beforePhotoOpen = h.protect; }, false],
  ['photo deletion confirmation', 'photo delete', h => { h.state.confirmAction = h.protect; }, false],
  ['collection lock before find and add', 'find and add', h => { h.state.beforeLock = h.protect; }, false],
  ['collection lock before edit', 'edit', h => { h.state.beforeLock = h.protect; }, false]
];
for (const [label, name, arm, empty] of races) {
  test('protection enabled during ' + label + ' prevents the write', async () => {
    const h = await harness({ empty });
    const before = JSON.parse(h.snap());
    if (label.includes('IndexedDB opening')) h.state.photoDb.onversionchange();
    arm(h);
    await h.run[name]();
    before.local.push([SEALED, 'synthetic sealed vault']);
    before.local.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    assert.equal(h.snap(), JSON.stringify(before));
    assertProtected(h);
  });
}

test('clearing Wrist Check data on a protected Vault writes nothing and importExtras is absent', async () => {
  const h = await harness({ protectedAtStart: true });
  const before = h.snap();
  h.byId('vault-status').replaceChildren();
  h.extras.clear();
  assert.equal(h.snap(), before);
  assertProtected(h);
  assert.equal('importExtras' in h.extras, false);
});

for (const name of ['find and add', 'photo add', 'photo delete', 'wear', 'serial', 'manual add', 'edit', 'delete watch', 'service', 'clear']) {
  test(name + ': unprotected Vault still saves normally', async () => {
    const h = await harness();
    const before = h.snap();
    await h.run[name]();
    assert.notEqual(h.snap(), before, h.byId('vault-status').textContent);
    assert.ok(!h.byId('vault-status').textContent.includes(MESSAGE));
  });
}

test('default shared stores used by the app still write to a protected Vault', async () => {
  const h = await harness({ protectedAtStart: true });
  h.wear.openExtras().serial(h.id, 'APP123');
  assert.equal(JSON.parse(h.storage.getItem(EXTRAS)).serials[h.id], 'APP123');
  const photos = await load('assets/js/vault-photos.js');
  await photos.openPhotoStore().clear();
  assert.equal(h.saved.size, 0);
  const collection = await load('watch-search/collection-store.js');
  const db = collection.openCollection();
  await db.add({ source: 'manual', brand: 'Omega', model: 'Seamaster', era: 'modern' }, db.load().revision);
  assert.equal(db.load().watches.length, 2);
});

test('mrtictoctalk:vault-sealed-staging:v1 blocks writes just like vault-sealed:v1', async () => {
  const h = await harness();
  h.storage.setItem('mrtictoctalk:vault-sealed-staging:v1', 'staging');
  const before = h.snap();
  h.byId('vault-status').replaceChildren();
  await h.run['find and add']();
  assert.equal(h.snap(), before);
  assertProtected(h);
});

test('export JSON and CSV refuse on a protected Vault without creating a download', async () => {
  const h = await harness({ protectedAtStart: true });
  let created = 0;
  const orig = globalThis.URL.createObjectURL;
  globalThis.URL.createObjectURL = () => { created += 1; return 'blob:x'; };
  try {
    for (const btnId of ['export-json', 'export-csv']) {
      h.byId('vault-status').replaceChildren();
      await h.byId(btnId).fire('click');
      await tick();
      assert.equal(created, 0);
      assert.ok(h.byId('vault-status').textContent.includes('Your Vault is protected. Open the app to export a backup.'));
      assert.ok(h.byId('vault-status').children.some(c => c && c.href === '/app/'));
    }
  } finally {
    globalThis.URL.createObjectURL = orig;
  }
});

test('damaged storage tells the owner to open the app to recover instead of restoring here', async () => {
  const h = await harness();
  h.storage.setItem(KEY, '{broken');
  await h.byId('vault-status').replaceChildren();
  await globalThis.window.listeners?.get('storage')?.[0]?.({ key: KEY });
  // Trigger reload via collectionchange event on document
  const reloadListeners = globalThis.document.listeners?.get('collectionchange') || [];
  for (const fn of reloadListeners) fn();
  await tick();
  const notice = h.byId('vault-status');
  assert.ok(notice.textContent.includes('Open the app to recover it.'), notice.textContent);
  assert.ok(!notice.textContent.includes('Restore a valid backup'));
  assert.ok(notice.children.some(c => c && c.href === '/app/'));
});

test('writes wait for shared lock without hanging and keep working without Web Locks', async () => {
  const hung = await harness({ lockMode: 'hang' });
  const before = hung.snap();
  await hung.run['find and add']();
  assert.equal(hung.snap(), before);
  assert.equal(hung.state.easyError?.message, 'Another tab is finishing a change. Wait a moment and try again.');

  const noLocks = await harness({ lockMode: 'none' });
  const before2 = noLocks.snap();
  await noLocks.run['manual add']();
  assert.notEqual(noLocks.snap(), before2);
});


// Round 3 reproductions (Gemini and Muse review of a20f0c3b).
const EXPORT_MESSAGE = 'Your Vault is protected. Open the app to export a backup.';
const BUSY = 'Another tab is finishing a change. Wait a moment and try again.';
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
function stubCanvas(h) {
  const canvas = h.byId('share-canvas');
  canvas.getContext = () => new Proxy({}, { get: (o, k) => k === 'measureText' ? () => ({ width: 10 }) : (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
  canvas.toBlob = cb => cb(new Blob(['png'], { type: 'image/png' }));
  globalThis.Image = class { set src(v) { this.width = 10; this.height = 10; setTimeout(() => this.onload?.(), 0); } };
}
function countDownloads() {
  const state = { created: 0, orig: globalThis.URL.createObjectURL };
  globalThis.URL.createObjectURL = () => { state.created += 1; return 'blob:r3/' + state.created; };
  state.done = () => { globalThis.URL.createObjectURL = state.orig; };
  return state;
}
function assertExportRefused(h) {
  const notice = h.byId('vault-status');
  assert.ok(notice.textContent.includes(EXPORT_MESSAGE), 'Expected export refusal, got: ' + notice.textContent);
  assert.ok(notice.children.some(c => c && c.href === '/app/'), 'Expected a link to /app/');
}
function serialRow(h) {
  const list = h.byId('insurance-serials');
  const row = list.children.find(c => c && c.dataset && c.dataset.id === h.id);
  assert.ok(row, 'serial row rendered');
  const field = row.children.find(c => c.className === undefined || true) && row.querySelector('input') ? row : row;
  const input = row.querySelector('input');
  const eye = row.querySelector('button');
  eye.closest = selector => selector === '.serial-eye' ? eye : selector === '.serial-row' ? row : null;
  return { row, input, eye, click: () => list.fire('click', { target: eye }) };
}

for (const when of ['opened protected', 'protected after loading']) {
  test('R3 share card, insurance PDF and serial reveal refuse when ' + when, async () => {
    const h = await harness({ protectedAtStart: when === 'opened protected' });
    stubCanvas(h);
    h.storage.setItem(EXTRAS, JSON.stringify({ format: h.wear.EXTRAS_FORMAT, version: 1, wear: {}, serials: { [h.id]: 'SERIAL9999' } }));
    for (const fn of globalThis.window.listeners?.get('storage') || []) fn({ key: EXTRAS });
    h.protect();
    const dl = countDownloads();
    try {
      h.byId('vault-status').replaceChildren();
      await h.byId('share-post').fire('click'); await settle(60);
      assert.equal(dl.created, 0, 'share card was made while protected');
      assert.ok(!h.byId('share-preview').src, 'share preview was shown while protected');
      assertExportRefused(h);
      h.byId('vault-status').replaceChildren();
      await h.byId('insurance-pdf').fire('click'); await settle(60);
      assert.equal(dl.created, 0, 'insurance PDF was made while protected');
      assertExportRefused(h);
      const s = serialRow(h);
      h.byId('vault-status').replaceChildren();
      await s.click();
      assert.notEqual(s.input.value, 'SERIAL9999', 'serial number was revealed while protected');
      assertProtected(h);
    } finally { dl.done(); }
  });
}

test('R3 JSON and CSV download wait for the shared lock while the app holds it exclusively', async () => {
  const h = await harness({ lockMode: 'hang' });
  const dl = countDownloads();
  try {
    for (const id of ['export-json', 'export-csv']) {
      h.byId('vault-status').replaceChildren();
      await h.byId(id).fire('click'); await settle(1800);
    }
    assert.equal(dl.created, 0, 'download created a file while another tab held the exclusive lock');
    assert.ok(h.byId('vault-status').textContent.includes(BUSY), h.byId('vault-status').textContent);
  } finally { dl.done(); }
});

test('R3 JSON download rechecks protection after photos are added', async () => {
  const h = await harness();
  const dl = countDownloads();
  const orig = h.saved;
  try {
    // photos.exportAll reads each photo; protect while that read is pending.
    const photos = globalThis.window.VaultOwnerPhotos;
    const realExport = photos.exportAll.bind(photos);
    photos.exportAll = async () => { const out = await realExport(); h.protect(); return out; };
    await h.byId('export-json').fire('click'); await settle(60);
    assert.equal(dl.created, 0, 'JSON downloaded after protection was turned on during photo export');
    assertExportRefused(h);
  } finally { dl.done(); }
});

test('R3 clear waits for the lock and rechecks after the confirm', async () => {
  const h = await harness({ lockMode: 'hang' });
  const before = h.snap();
  await h.run.clear();
  await settle(1800);
  assert.equal(h.snap(), before, 'clear changed storage while another tab held the exclusive lock');
  assert.ok(!h.byId('vault-status').textContent.includes('Vault cleared.'), h.byId('vault-status').textContent);
});

test('R3 clear does not clear or report success when another tab changes the list while the confirm is open', async () => {
  const h = await harness();
  const collection = await load('watch-search/collection-store.js');
  h.state.confirmAction = async () => {};
  h.state.confirmAction = () => {
    const db = collection.openCollection(h.storage);
    // another tab adds a watch synchronously through storage
    const state = db.load();
    const data = JSON.parse(h.storage.getItem(KEY));
    data.watches.push({ ...data.watches[0], id: 'other-tab', model: 'Black Bay' });
    data.revision = 'other-tab-revision';
    h.storage.setItem(KEY, JSON.stringify(data));
    for (const fn of globalThis.window.listeners?.get('storage') || []) fn({ key: KEY });
  };
  await h.run.clear();
  await settle(60);
  const raw = h.storage.getItem(KEY) || '';
  assert.ok(raw.includes('Black Bay') && raw.includes('Pelagos'), 'clear removed the watch added in another tab: ' + raw);
  assert.ok(!h.byId('vault-status').textContent.includes('Vault cleared.'), h.byId('vault-status').textContent);
});

test('R3 clear never shows success or resets as if it worked when protection lands partway', async () => {
  const h = await harness();
  h.state.confirmAction = () => {};
  // Protect right after the collection is cleared, before extras and photos are cleared.
  const origSet = h.storage.setItem;
  let cleared = false;
  h.storage.setItem = (k, v) => { origSet(k, v); if (k === KEY && !cleared && !String(v).includes('Pelagos')) { cleared = true; h.protect(); } };
  await h.run.clear();
  await settle(60);
  h.storage.setItem = origSet;
  assert.ok(cleared, 'clear did not run');
  assert.ok(!h.byId('vault-status').textContent.includes('Vault cleared.'), h.byId('vault-status').textContent);
});

test('R3 damaged storage wording that routes to the app message stays in collection-store.js', () => {
  const store = fs.readFileSync(path.join(root, 'watch-search/collection-store.js'), 'utf8');
  assert.ok(store.includes('Restore a valid backup'), 'collection-store.js no longer says Restore a valid backup, so update isDamaged');
  const page = fs.readFileSync(path.join(root, 'assets/js/collector-vault.js'), 'utf8');
  assert.ok(page.includes("msg.includes('Restore a valid backup')"));
});

test('R3 CSV download waits for the shared lock and rechecks protection before the download', async () => {
  const h = await harness({ lockMode: 'delayed' });
  const dl = countDownloads();
  try {
    const clicked = h.byId('export-csv').fire('click');
    await settle();
    h.protect();
    h.state.releaseShared?.();
    await clicked; await settle(60);
    assert.equal(dl.created, 0, 'CSV downloaded after protection was turned on while waiting for the lock');
  } finally { dl.done(); }
});

test('R3 a rejected shared lock request is not treated as holding the lock', async () => {
  const h = await harness({ lockMode: 'reject' });
  const before = h.snap();
  await h.run['manual add']();
  await settle(1800);
  assert.equal(h.snap(), before, 'a write went ahead after the shared lock request was rejected');
});
