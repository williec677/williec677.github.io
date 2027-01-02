// Regression tests for PR #192 review: verified prices must appear after a compact search-index record is
// hydrated in place, preloadCatalogueExtras() must retry after a transient failure, and a cold visit must
// still register the service worker when the collector never searches.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const json = name => JSON.parse(read(name));
const load = name => import(pathToFileURL(path.join(root, name)).href);

const localFetcher = async url => {
  const pathname = new URL(String(url)).pathname.replace(/^\/+/, '');
  const file = path.join(root, pathname);
  if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => ({}) };
  const text = fs.readFileSync(file, 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(text) };
};

test('verified price appears after hydrateRecords mutates the same compact record in place', async () => {
  const { loadSearchCatalogue } = await load('app/catalogue-search.mjs');
  const { priceIndex } = await load('app/prices.mjs');
  const rows = json('_data/market/prices.json');
  const catalogue = await loadSearchCatalogue({ base: 'https://mrtictoctalk.com/app/app.js', fetcher: localFetcher });
  assert.equal(catalogue.compact, true);
  const prices = priceIndex(catalogue.records, rows);

  const record = catalogue.byId.get('rolex-m124060-0001');
  assert.ok(record, 'compact record exists');
  assert.equal(record.compact, true);
  // Before hydration the compact record lacks the full variant identity, so no verified price is shown.
  assert.equal(prices.forRecord(record), null);

  await catalogue.hydrateRecords([record]);
  const hydrated = catalogue.byId.get('rolex-m124060-0001');
  assert.equal(hydrated, record, 'hydration mutates the same record object in place');
  assert.notEqual(record.compact, true, 'hydrated record is no longer compact');
  const summary = prices.forRecord(record);
  assert.ok(summary && summary.value, 'verified valuation is returned after in-place hydration');
  assert.equal(summary.value.cents, Math.round(rows.find(row => row.id === 'rolex-m124060-0001').price_usd * 100));
  // Repeated lookups stay stable, and a record that started hydrated is unaffected.
  assert.equal(prices.forRecord(record), summary);
  const fresh = priceIndex(catalogue.records, rows);
  assert.deepEqual(fresh.forRecord(record)?.value, summary.value);
});

test('price cache still serves records that start hydrated and records that stay compact', async () => {
  const { priceIndex } = await load('app/prices.mjs');
  const rows = json('_data/market/prices.json');
  const full = json('watch-search/data/index.json').brands.flatMap(brand =>
    brand.files.flatMap(file => json('watch-search/data/' + file))).find(record => record.id === 'rolex-m124060-0001');
  const prices = priceIndex([full], rows);
  const first = prices.forRecord(full);
  assert.ok(first && first.value);
  assert.equal(prices.forRecord(full), first, 'hydrated record reuses its cached summary');

  const compact = { ...full, compact: true };
  delete compact.product_code;
  const compactPrices = priceIndex([compact], rows);
  assert.equal(compactPrices.forRecord(compact), null);
  assert.equal(compactPrices.forRecord(compact), null, 'compact record without a match stays unpriced');
});

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' is defined');
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error('Could not extract ' + name);
}

test('preloadCatalogueExtras retries after a transient failure instead of caching the rejection', async () => {
  const app = read('app/app.js');
  const body = extractFunction(app, 'preloadCatalogueExtras');
  let attempts = 0;
  const context = {
    catalogueExtrasRequest: undefined, photoData: undefined, observationsData: undefined, catalogue: undefined,
    prices: undefined, progress: undefined, filters: undefined, priceIndex: () => ({}), completion: () => ({}),
    setupFilters: () => ({}), byId: () => ({}), showBrandProgress() {}, search() {}, refreshBrowse() {},
    updateBadges() {}, scheduleResultPhotos() {}, loadAllPhotoShards: undefined, photoShardLoadStarted: false,
    allPhotoShardsReady: false, state: { watches: [] },
    loadCatalogueTools: async () => { attempts++; if (attempts === 1) throw new Error('temporary module failure'); },
    loadPhotos: async () => ({}),
    fetch: async () => ({ ok: true, json: async () => [] }),
    window: { setTimeout() {}, addEventListener() {} },
  };
  vm.createContext(context);
  vm.runInContext(body + '\nthis.preloadCatalogueExtras = preloadCatalogueExtras;', context);
  await assert.rejects(() => context.preloadCatalogueExtras(), /temporary module failure/);
  assert.equal(context.catalogueExtrasRequest, undefined, 'a rejected extras request is not kept');
  await context.preloadCatalogueExtras();
  assert.equal(attempts, 2, 'the next call retries the load');
  assert.ok(context.catalogueExtrasRequest, 'a successful extras request is reused');
});

test('cold visit registers the service worker after load even when the collector never searches', () => {
  const app = read('app/app.js');
  const start = app.indexOf('const registerVaultWorker');
  const end = app.indexOf('scheduleVaultWorker();', start) + 'scheduleVaultWorker();'.length;
  assert.ok(start >= 0 && end > start);
  const source = app.slice(start, end);
  const run = ({ controller, readyState }) => {
    const timers = [];
    const listeners = {};
    let registered = 0;
    const context = {
      setupWorker: () => { registered++; },
      byId: () => ({}), status() {}, backup: undefined, activeDialog: undefined, photoBusy: false,
      addForm: { hidden: true }, tab: 'home', query: { value: '' },
      catalogueRequest: undefined, catalogue: undefined,
      navigator: { serviceWorker: { controller } },
      document: { readyState },
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      window: { addEventListener: (name, fn) => { listeners[name] = fn; } },
    };
    vm.createContext(context);
    vm.runInContext(source, context);
    return { timers, listeners, count: () => registered };
  };
  const cold = run({ controller: null, readyState: 'loading' });
  assert.equal(cold.count(), 0);
  cold.listeners.load();
  assert.equal(cold.timers.length, 1);
  cold.timers.shift()();
  assert.equal(cold.count(), 1, 'service worker registers after load without any search');

  const controlled = run({ controller: {}, readyState: 'complete' });
  assert.equal(controlled.count(), 1, 'controlled pages register immediately');
});
