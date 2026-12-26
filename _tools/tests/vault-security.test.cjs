'use strict';
// Security and privacy checks for Collector's Vault (/app/). All data below is synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const moduleUrl = name => require('node:url').pathToFileURL(path.join(root, name)).href;

// Minimal DOM so the safe price panel renderer can run in Node without a browser.
class FakeText { constructor(text) { this.nodeType = 3; this.text = String(text); } }
class FakeElement {
  constructor(tag) { this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attributes = {}; this.childNodes = []; this.className = ''; }
  set textContent(value) { this.childNodes = [new FakeText(value)]; }
  get textContent() { return this.childNodes.map(node => node.nodeType === 3 ? node.text : node.textContent).join(''); }
  setAttribute(name, value) { this.attributes[name.toLowerCase()] = String(value); }
  getAttribute(name) { return this.attributes[name.toLowerCase()] ?? null; }
  append(...nodes) {
    for (const node of nodes) this.childNodes.push(node instanceof FakeElement || node instanceof FakeText ? node : new FakeText(node));
  }
  *elements() { for (const node of this.childNodes) if (node.nodeType === 1) { yield node; yield* node.elements(); } }
}
const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const escapeAttr = text => escapeText(text).replaceAll('"', '&quot;');
function serialize(node) {
  if (node.nodeType === 3) return escapeText(node.text);
  const attrs = Object.entries(node.attributes).map(([k, v]) => ' ' + k + '="' + escapeAttr(v) + '"').join('') +
    (node.className ? ' class="' + escapeAttr(node.className) + '"' : '');
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '<br>';
  return '<' + tag + attrs + '>' + node.childNodes.map(serialize).join('') + '</' + tag + '>';
}
async function withDom(work) {
  const previous = globalThis.document;
  globalThis.document = {
    createElement: tag => new FakeElement(tag),
    createTextNode: text => new FakeText(text)
  };
  try { return await work(); } finally {
    if (previous === undefined) delete globalThis.document; else globalThis.document = previous;
  }
}

test('/app/ loads no Google Analytics and carries a strict interim meta CSP', () => {
  const layout = read('_layouts/vault-app.html');
  assert.doesNotMatch(layout, /analytics\.html|gtag|googletagmanager|google-analytics/i);
  const app = read('app/index.html');
  assert.doesNotMatch(app, /analytics\.html|gtag|googletagmanager|google-analytics\.com/i);
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(layout);
  assert.ok(meta, 'meta CSP present');
  const directives = Object.fromEntries(meta[1].split(';').map(part => part.trim()).filter(Boolean)
    .map(part => { const [name, ...values] = part.split(/\s+/); return [name, values]; }));
  assert.deepEqual(directives['default-src'], ["'none'"]);
  // script-src stays 'self' plus only the sha256 of the inlined cold-boot module (no unsafe-inline).
  const inlineBoot = /<script type="module">([\s\S]*?)<\/script>/.exec(layout);
  assert.ok(inlineBoot, 'inline boot module present');
  const bootHash = "'sha256-" + require('node:crypto').createHash('sha256').update(inlineBoot[1]).digest('base64') + "'";
  assert.deepEqual(directives['script-src'], ["'self'", bootHash]);
  const inlineCss = /<style>([\s\S]*?)<\/style>/.exec(layout);
  assert.ok(inlineCss, 'inline critical CSS present');
  const cssHash = "'sha256-" + require('node:crypto').createHash('sha256').update(inlineCss[1]).digest('base64') + "'";
  assert.ok(directives['style-src'].includes(cssHash), 'style-src must allow the inlined critical CSS by hash');
  assert.ok(!directives['style-src'].some(v => /unsafe-inline/.test(v)), 'style-src must not allow unsafe-inline');
  assert.deepEqual(directives['object-src'], ["'none'"]);
  assert.deepEqual(directives['base-uri'], ["'none'"]);
  for (const name of ['script-src', 'default-src']) {
    assert.ok(!directives[name].some(value => /unsafe-inline|unsafe-eval|\*|google/.test(value)), name);
  }
  assert.ok(!/https?:/.test(directives['script-src'].join(' ')), 'no remote script origins');
  assert.match(layout, /frame-ancestors/);
  // The CSP must come before any script or stylesheet it governs.
  assert.ok(layout.indexOf('Content-Security-Policy') < layout.indexOf('<script'));
});

test('price panel rendering uses safe DOM APIs with zero innerHTML sinks in /app/ and the watch directory', () => {
  for (const file of ['app/app.js', 'app/prices.mjs', 'app/backup.js', 'app/erase.js', 'assets/js/watch-directory.js']) {
    assert.doesNotMatch(read(file), /\.innerHTML|insertAdjacentHTML|outerHTML|document\.write/, file);
  }
  assert.match(read('app/app.js'), /panel\.append\(renderPricePanel\(/); // merged with PR 184: renderPricePanel is the safe DOM valuation panel
  assert.match(read('assets/js/watch-directory.js'), /\.before\(\s*pricePanelNode\(/);
});

test('price panel neutralizes XSS payloads in text and javascript: URLs', async () => {
  const { pricePanelNode, pricePanel } = await import(moduleUrl('app/prices.mjs'));
  const payloads = ['<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '"><svg onload=alert(1)>'];
  for (const payload of payloads) {
    const groups = [{
      id: 'synthetic"><img src=x onerror=alert(1)>', brand: payload, maker: payload, product_code: payload, reference: payload,
      price_type: 'listing', condition: 'pre_owned', count: 4, median: 100000, low: 90000, high: 110000,
      observed_date: '2026-12-01', source_name: payload, source_url: 'javascript:alert(1)',
      sources: [{ source_name: payload, source_url: 'https://example.test/"><img src=x onerror=alert(1)>', observed_date: '2026-12-02' }],
      buyer_premium: payload, alert: payload, stale: [payload]
    }, {
      id: 'two', price_type: 'sold', condition: 'new', count: 1, observed_date: '2026-12-01',
      source_name: "javascript", source_url: "JaVaScRiPt:alert(1)", sources: []
    }];
    const node = await withDom(() => pricePanelNode({ groups }, 'h2', { brand: payload, product_code: payload }));
    const html = serialize(node);
    assert.doesNotMatch(html, /<img|<script|<svg/i, 'no injected elements: ' + html);
    for (const element of node.elements()) {
      assert.ok(!['IMG', 'SCRIPT', 'SVG', 'IFRAME'].includes(element.tagName), element.tagName);
      for (const name of Object.keys(element.attributes)) assert.ok(!/^on/i.test(name), 'event handler attribute ' + name);
      const href = element.getAttribute('href');
      if (href !== null) assert.doesNotMatch(href.replace(/[\s\u0000-\u001f]/g, ''), /^javascript:/i, href);
    }
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;|&lt;script&gt;/);
    // The build-time string renderer still escapes the same payloads.
    const legacy = pricePanel({ groups }, 'h4', { maker: payload, product_code: payload });
    assert.doesNotMatch(legacy, /<img|<script|href="javascript:/i);
  }
  const safe = await withDom(() => pricePanelNode({ groups: [{ id: 'a', price_type: 'listing', condition: 'new', count: 1,
    observed_date: '2026-12-01', source_name: 'Shop', source_url: 'https://shop.example.test/item' }] }));
  assert.ok([...safe.elements()].some(element => element.getAttribute('href') === 'https://shop.example.test/item'));
});

test('DOM price panel matches the build-time markup for ordinary prices', async () => {
  const { pricePanelNode, pricePanel } = await import(moduleUrl('app/prices.mjs'));
  const cases = [null, { groups: [] }, { groups: [
    { id: 'x1', brand: 'Rolex', product_code: '126600', price_type: 'retail', condition: 'new', count: 1, price_usd: 14250,
      observed_date: '2026-12-01', source_name: 'Rolex & Co', source_url: 'https://www.rolex.com/a?b=1&c=2', sources: [] },
    { id: 'x1', brand: 'Rolex', product_code: '126600', price_type: 'listing', condition: 'pre_owned', count: 5, median: 1300000,
      low: 1200000, high: 1400000, observed_date: '2026-12-01', source_name: 'Dealer', source_url: 'http://insecure.test/',
      sources: [{ source_name: 'Other', source_url: 'https://other.test/', observed_date: '2026-11-30' }], stale: ['Dealer'] }
  ] }];
  const normalize = html => html.replace(/\s+/g, ' ').replace(/> </g, '><').trim();
  for (const summary of cases) for (const heading of ['h2', 'h4']) {
    const node = await withDom(() => pricePanelNode(summary, heading, { maker: 'Omega', product_code: 'A<B' }));
    assert.equal(normalize(serialize(node)), normalize(pricePanel(summary, heading, { maker: 'Omega', product_code: 'A<B' })));
  }
});

test('backup import rejects prototype pollution, malformed JSON and keeps XSS strings as plain text', async () => {
  const store = await import(moduleUrl('watch-search/collection-store.js'));
  const pollution = ['{"__proto__":{"polluted":"yes"},"format":"mrtictoctalk.my-collection","version":1,"watches":[]}',
    '{"constructor":{"prototype":{"polluted":"yes"}},"format":"mrtictoctalk.my-collection","version":1,"watches":[]}'];
  for (const raw of pollution) assert.throws(() => store.parseBackup(raw), /backup/i, raw);
  for (const raw of ['{broken', '', 'null', '42', '"text"', '{"watches":', '[{"__proto__":{"polluted":"yes"}}]']) {
    assert.throws(() => store.parseBackup(raw), undefined, raw);
  }
  const xss = '<img src=x onerror=alert(1)>';
  const watch = { id: 'synthetic-1', brand: xss, model: '<script>alert(1)</script>', reference: 'javascript:alert(1)',
    notes: xss + ' <script>alert(1)</script>', purchase: 12345 };
  const pollutedWatch = JSON.stringify({ format: 'mrtictoctalk.my-collection', version: 1, watches: [watch] })
    .replace('"id":"synthetic-1"', '"id":"synthetic-1","__proto__":{"polluted":"yes"}');
  assert.throws(() => store.parseBackup(pollutedWatch), /backup/i);
  const parsed = store.parseBackup(JSON.stringify({ format: 'mrtictoctalk.my-collection', version: 1, watches: [watch] }));
  assert.equal(parsed.watches.length, 1);
  assert.equal(parsed.watches[0].notes, watch.notes);
  assert.equal(parsed.watches[0].brand, xss);
  assert.equal(Object.getPrototypeOf(parsed.watches[0]), Object.prototype);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  const protoWatch = JSON.parse('{"id":"p1","brand":"B","model":"M","__proto__":{"polluted":"yes"}}');
  assert.throws(() => store.parseBackup(JSON.stringify({ format: 'mrtictoctalk.my-collection', version: 1, watches: [protoWatch] })));
});

// ---- Storage fakes for the permanent erase ----
function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get length() { return data.size; },
    key: i => [...data.keys()][i] ?? null,
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => { data.delete(key); },
    clear: () => data.clear()
  };
}

function memoryIndexedDB(initial = {}) {
  const dbs = new Map(Object.entries(initial).map(([name, records]) => [name, new Map(Object.entries(records))]));
  const later = fn => queueMicrotask(fn);
  return {
    dbs,
    databases: async () => [...dbs.keys()].map(name => ({ name })),
    open(name) {
      const request = {};
      later(() => {
        if (!dbs.has(name)) { dbs.set(name, new Map()); request.onupgradeneeded?.(); }
        const store = dbs.get(name);
        request.result = {
          objectStoreNames: ['records'],
          close() {},
          transaction() {
            const tx = {};
            tx.objectStore = () => ({
              clear() { store.clear(); },
              count() { const r = {}; later(() => { r.result = store.size; r.onsuccess?.(); }); return r; }
            });
            later(() => tx.oncomplete?.());
            return tx;
          }
        };
        request.onsuccess?.();
      });
      return request;
    },
    deleteDatabase(name) {
      const request = {};
      later(() => { dbs.delete(name); request.onsuccess?.(); });
      return request;
    }
  };
}

function memoryCaches(names) {
  const set = new Set(names);
  return { set, keys: async () => [...set], delete: async key => set.delete(key) };
}

const MARKER = 'SYNTH-MARKER-7f3a9c';
function seededEnvironment() {
  const local = {
    'mrtictoctalk:collection:v1': JSON.stringify({ format: 'mrtictoctalk.my-collection', notes: MARKER }),
    'mrtictoctalk:collection:v1:legacy-backup': '2026-12-01',
    'mrtictoctalk:my-collection': MARKER,
    'mrtictoctalk:/collector-vault/:v2': MARKER,
    'mrtictoctalk:/collector-vault/:v1:old-watch': MARKER,
    'mrtictoctalk:app-before-replace:v1': MARKER,
    'mrtictoctalk:app-wishlist:v1': MARKER,
    'mrtictoctalk:app-prefs:v1': MARKER,
    'mrtictoctalk:app-value-history:v1': MARKER,
    'mrtictoctalk:app-binders:v1': MARKER,
    'mrtictoctalk:app-dismissed-ownership:v1': MARKER,
    'mrtictoctalk:vault-extras:v1': JSON.stringify({ serials: { a: MARKER }, wear: {} }),
    'mrtictoctalk:recent-searches:v1': MARKER,
    'mrtictoctalk:vault-analytics-optout': '1',
    'unrelated-site-key': 'keep'
  };
  let unregistered = 0;
  return {
    localStorage: memoryStorage(local),
    sessionStorage: memoryStorage({ 'mtt:calculator:collector-vault': MARKER, other: MARKER }),
    indexedDB: memoryIndexedDB({
      'mrtictoctalk-vault-photos': { a: MARKER },
      'mrtictoctalk:collection:v1:lock': { gate: '1' },
      'mrtictoctalk:/collector-vault/:v2:lock': { gate: '1' }
    }),
    caches: memoryCaches(['mrtictoctalk-vault-app-shell-36', 'mrtictoctalk-vault-app-photos-36']),
    navigator: { serviceWorker: {
      getRegistrations: async () => [{ scope: 'https://mrtictoctalk.com/app/', active: { scriptURL: 'https://mrtictoctalk.com/app/sw.js' },
        unregister: async () => { unregistered++; return true; } }],
      unregistered: () => unregistered
    } }
  };
}

const vaultKeysLeft = storage => [...storage.data.keys()].filter(key =>
  key !== 'mrtictoctalk:vault-analytics-optout' && /^(mrtictoctalk[:.\-]|mtt:)/.test(key));

test('permanentlyEraseAllData leaves zero current, legacy, recovery, conflict or private keys and keeps the analytics opt-out', async () => {
  const { permanentlyEraseAllData, KNOWN_KEYS } = await import(moduleUrl('app/erase.js'));
  for (const key of ['mrtictoctalk:collection:v1', 'mrtictoctalk:/collector-vault/:v2', 'mrtictoctalk:my-collection',
    'mrtictoctalk:app-before-replace:v1', 'mrtictoctalk:vault-extras:v1', 'mrtictoctalk:app-wishlist:v1',
    'mrtictoctalk:app-value-history:v1', 'mrtictoctalk:app-binders:v1']) assert.ok(KNOWN_KEYS.includes(key), key);
  const env = seededEnvironment();
  const report = await permanentlyEraseAllData(env);
  assert.equal(report.complete, true, JSON.stringify(report));
  assert.deepEqual(vaultKeysLeft(env.localStorage), []);
  for (const key of ['mrtictoctalk:/collector-vault/:v2', 'mrtictoctalk:my-collection', 'mrtictoctalk:/collector-vault/:v1:old-watch',
    'mrtictoctalk:app-before-replace:v1']) assert.equal(env.localStorage.getItem(key), null, key);
  assert.equal(env.localStorage.getItem('mrtictoctalk:vault-analytics-optout'), '1', 'analytics opt-out preserved');
  assert.equal(env.localStorage.getItem('unrelated-site-key'), 'keep');
  assert.equal(env.sessionStorage.length, 0, 'sessionStorage (including mtt:calculator:*) cleared');
  assert.equal(env.indexedDB.dbs.size, 0, 'photos and lock databases deleted');
  assert.equal(env.caches.set.size, 0, 'all CacheStorage caches deleted');
  assert.equal(env.navigator.serviceWorker.unregistered(), 1);
  assert.ok(!JSON.stringify([...env.localStorage.data]).includes(MARKER));
});

test('permanentlyEraseAllData is idempotent on an already empty device', async () => {
  const { permanentlyEraseAllData } = await import(moduleUrl('app/erase.js'));
  const env = { localStorage: memoryStorage(), sessionStorage: memoryStorage(), indexedDB: memoryIndexedDB(),
    caches: memoryCaches([]), navigator: {} };
  const report = await permanentlyEraseAllData(env);
  assert.equal(report.complete, true);
});

test('the erase confirmation explains downloaded files and browser storage limits, and uses two steps', () => {
  const html = read('app/index.html');
  assert.match(html, /id="erase-all"[^>]*>Permanently Erase All Data</);
  assert.match(html, /id="erase-dialog"/);
  assert.match(html, /id="erase-continue"/);
  assert.match(html, /Type ERASE to confirm/);
  assert.match(html, /Downloaded backup files outside the app cannot be erased automatically/);
  assert.match(html, /flash storage reclamation is outside app control/);
  assert.match(read('app/erase.js'), /sessionStorage/);
});

test('synthetic private markers never reach analytics, third-party requests or URLs (browser)', async t => {
  const { spawnSync } = require('node:child_process');
  const site = process.env.SITE_DIR;
  const python = process.env.PLAYWRIGHT_PYTHON || '/workspace/pw-venv/bin/python';
  const script = path.join(root, '_tools/tests/vault-security-browser.py');
  if (!site || !fs.existsSync(python) || !fs.existsSync(path.join(site, 'app/index.html'))) {
    t.skip('Set SITE_DIR to a built site (and PLAYWRIGHT_PYTHON) to run the browser privacy check.');
    return;
  }
  const result = spawnSync(python, [script, site], { encoding: 'utf8', timeout: 240000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /PASS vault security browser checks/);
});

// ---- Permanent erase must never report success when IndexedDB deletion fails, is blocked, or cannot be verified ----

// Wraps the memory IndexedDB: deleteDatabase can fail or be blocked, open can fail, and a held
// connection in this tab blocks deletion until it is closed (as a real browser does).
function faultyIndexedDB(initial, faults = {}) {
  const base = memoryIndexedDB(initial);
  const log = { deletes: [], closes: 0, held: new Set(faults.heldOpen ?? []) };
  const later = fn => queueMicrotask(fn);
  return {
    log,
    dbs: base.dbs,
    databases: base.databases,
    closeHeld() { log.closes++; log.held.clear(); },
    open(name) {
      if (faults.openError) {
        const request = {};
        later(() => request.onerror?.());
        return request;
      }
      const request = base.open(name);
      if (faults.readError) {
        const baseSuccess = () => request.onsuccess;
        let handler;
        Object.defineProperty(request, 'onsuccess', {
          get: () => handler,
          set: fn => {
            handler = () => {
              const db = request.result;
              const transaction = db.transaction;
              db.transaction = (stores, mode) => {
                if (mode === 'readonly') {
                  const tx = {};
                  tx.objectStore = () => ({ count() { const r = {}; later(() => tx.onerror?.()); return r; } });
                  return tx;
                }
                return transaction(stores, mode);
              };
              fn();
            };
          }
        });
        void baseSuccess;
      }
      return request;
    },
    deleteDatabase(name) {
      log.deletes.push(name);
      const request = {};
      if (faults.deleteError) { later(() => request.onerror?.()); return request; }
      if (faults.deleteBlocked || log.held.has(name)) {
        later(() => request.onblocked?.());
        if (faults.deleteBlocked) return request;
        // Held by this tab: completes only once that connection is closed.
        const poll = setInterval(() => {
          if (!log.held.has(name)) { clearInterval(poll); base.dbs.delete(name); request.onsuccess?.(); }
        }, 5);
        return request;
      }
      return base.deleteDatabase(name);
    }
  };
}

const eraseEnv = indexedDB => ({ localStorage: memoryStorage({ 'mrtictoctalk:collection:v1': MARKER }),
  sessionStorage: memoryStorage(), indexedDB, caches: memoryCaches([]), navigator: {}, eraseDeleteWaitMs: 30 });

test('deleteDatabase onerror makes Permanent Erase report failure, never success', async () => {
  const { permanentlyEraseAllData, eraseFailureMessage } = await import(moduleUrl('app/erase.js'));
  const indexedDB = faultyIndexedDB({ 'mrtictoctalk-vault-photos': { a: MARKER } }, { deleteError: true });
  const report = await permanentlyEraseAllData(eraseEnv(indexedDB));
  assert.equal(report.complete, false, JSON.stringify(report));
  assert.equal(report.ok, false);
  assert.ok(report.databasesBlocked.includes('mrtictoctalk-vault-photos'));
  assert.ok(report.databaseFailures.every(item => item.failure === 'error'), JSON.stringify(report.databaseFailures));
  const message = eraseFailureMessage(report);
  assert.match(message, /Erase did not finish/);
  assert.match(message, /mrtictoctalk-vault-photos.* could not be deleted because the browser reported an error/);
  assert.match(message, /Close every other Collector's Vault tab or window, then try again\./);
});

test('deleteDatabase onblocked makes Permanent Erase report failure after waiting and retrying, never success', async () => {
  const { permanentlyEraseAllData, eraseFailureMessage } = await import(moduleUrl('app/erase.js'));
  const indexedDB = faultyIndexedDB({ 'mrtictoctalk-vault-photos': { a: MARKER } }, { deleteBlocked: true });
  const report = await permanentlyEraseAllData(eraseEnv(indexedDB));
  assert.equal(report.complete, false, JSON.stringify(report));
  assert.equal(report.ok, false);
  // Stores were emptied, which the old code treated as success; a blocked delete is now a failure.
  assert.equal(indexedDB.dbs.get('mrtictoctalk-vault-photos')?.size ?? 0, 0);
  assert.ok(report.databaseFailures.some(item => item.name === 'mrtictoctalk-vault-photos' && item.failure === 'blocked'));
  assert.ok(indexedDB.log.deletes.filter(name => name === 'mrtictoctalk-vault-photos').length >= 2, 'blocked delete retried');
  assert.match(eraseFailureMessage(report), /could not be deleted because it is still open/);
});

test('erase closes IndexedDB connections held by this tab before deleteDatabase, so its own photo connection cannot block it', async () => {
  const { permanentlyEraseAllData } = await import(moduleUrl('app/erase.js'));
  const indexedDB = faultyIndexedDB({ 'mrtictoctalk-vault-photos': { a: MARKER } }, { heldOpen: ['mrtictoctalk-vault-photos'] });
  const env = eraseEnv(indexedDB);
  env.closeVaultConnections = () => indexedDB.closeHeld();
  const report = await permanentlyEraseAllData(env);
  assert.ok(indexedDB.log.closes >= 1, 'own connections closed');
  assert.equal(report.complete, true, JSON.stringify(report));
  assert.equal(indexedDB.dbs.has('mrtictoctalk-vault-photos'), false);
});

test('the owner photo store closes its connection on request and on versionchange', async () => {
  const photos = await import(moduleUrl('assets/js/vault-photos.js'));
  const connections = [];
  const previous = globalThis.indexedDB;
  globalThis.indexedDB = {
    open() {
      const request = {};
      queueMicrotask(() => {
        const db = { closed: false, close() { this.closed = true; },
          transaction() { const tx = { objectStore: () => ({ getAll() { const r = { result: [] }; queueMicrotask(() => tx.oncomplete?.()); return r; } }) }; return tx; } };
        connections.push(db);
        request.result = db;
        request.onsuccess?.();
      });
      return request;
    }
  };
  try {
    const store = photos.openPhotoStore();
    await store.init();
    assert.equal(connections.length, 1);
    connections[0].onversionchange();
    assert.equal(connections[0].closed, true, 'versionchange closes the connection');
    await store.init();
    assert.equal(connections.length, 2, 'store reopens after its connection closed');
    photos.closePhotoDatabase();
    assert.equal(connections[1].closed, true, 'closePhotoDatabase closes the connection');
  } finally {
    if (previous === undefined) delete globalThis.indexedDB; else globalThis.indexedDB = previous;
  }
});

test('countRecords never returns 0 on IndexedDB open or read errors, and erase verification fails', async () => {
  const { permanentlyEraseAllData, countRecords, eraseFailureMessage } = await import(moduleUrl('app/erase.js'));
  const openFails = faultyIndexedDB({ 'mrtictoctalk-vault-photos': { a: MARKER } }, { openError: true });
  const opened = await countRecords(openFails, 'mrtictoctalk-vault-photos');
  assert.equal(opened.ok, false);
  assert.equal(opened.count, null);
  assert.notEqual(opened.count, 0);
  const throws = await countRecords({ open() { throw new Error('denied'); } }, 'mrtictoctalk-vault-photos');
  assert.equal(throws.ok, false);
  assert.equal(throws.count, null);

  const readFails = faultyIndexedDB({ 'mrtictoctalk-vault-photos': { a: MARKER } }, { readError: true });
  const read = await countRecords(readFails, 'mrtictoctalk-vault-photos');
  assert.equal(read.ok, false);
  assert.equal(read.count, null);

  const empty = await countRecords(memoryIndexedDB(), 'mrtictoctalk-vault-photos');
  assert.deepEqual(empty, { ok: true, count: 0 }, 'a missing database really is empty');

  // Every database open fails (for example storage access denied): the verification read cannot run, so erase must not claim success.
  const verifyFails = faultyIndexedDB({ 'mrtictoctalk-vault-photos': { a: MARKER } }, { openError: true });
  const report = await permanentlyEraseAllData(eraseEnv(verifyFails));
  assert.equal(report.complete, false, JSON.stringify(report));
  assert.equal(report.ok, false);
  assert.ok(report.databaseFailures.some(item => item.failure === 'unverified'));
  assert.match(eraseFailureMessage(report), /could not be checked to confirm it is empty/);
});

test('build-time price escaping is a clean single pass for ampersands and markup characters', async () => {
  const { pricePanel } = await import(moduleUrl('app/prices.mjs'));
  const html = pricePanel({ groups: [{ id: 'x1', price_type: 'listing', condition: 'new', count: 1,
    observed_date: '2026-12-01', source_name: 'Rolex & Co <A> "B"', source_url: 'https://shop.example.test/a?b=1&c=2', sources: [] }] });
  assert.match(html, /Rolex &amp; Co &lt;A&gt; &quot;B&quot;/);
  assert.match(html, /href="https:\/\/shop\.example\.test\/a\?b=1&amp;c=2"/);
  assert.doesNotMatch(html, /&amp;(amp|lt|gt|quot);/, 'no double-escaped entities');
});
