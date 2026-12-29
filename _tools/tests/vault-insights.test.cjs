const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '../..');
const load = file => import(pathToFileURL(path.join(root, file)).href);
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const records = fs.readdirSync(path.join(root, 'watch-search/data')).filter(file => /-\d+\.json$/.test(file))
  .flatMap(file => { const data = JSON.parse(read('watch-search/data/' + file)); return Array.isArray(data) ? data : data.records; });
const observations = JSON.parse(read('_data/market/prices.json'));
const catalogue = { records };

// An owned watch saved from an exact catalogue record, as the Vault stores it.
const owned = (record, extra = {}) => ({
  id: 'w-' + record.id, catalogue_id: record.id, matched_by: 'catalogue', brand: record.maker, model: record.model,
  reference: record.reference, product_code: record.product_code, collection: record.collection,
  specs: { metal: record.metal, dial: record.dial, bracelet: record.bracelet, size: String(record.case_size_mm) }, ...extra
});
const msrpById = new Map(observations.filter(row => row.price_type === 'msrp').map(row => [row.id, row]));
const pricedRecords = records.filter(record => msrpById.has(record.id) && typeof record.case_size_mm === 'number');

test('insights: 0 owned watches gives an empty snapshot', async () => {
  const { collectionInsights } = await load('app/insights.js');
  const data = collectionInsights([], { catalogue });
  assert.equal(data.owned, 0);
  assert.equal(data.priced, 0);
  assert.equal(data.totalCents, null);
  assert.equal(data.coverage, '');
  assert.equal(data.brands, 0);
  assert.equal(data.averageCase, null);
});

test('insights: owned watches without a verified MSRP say No verified MSRP yet', async () => {
  const { collectionInsights } = await load('app/insights.js');
  const manual = [
    { id: 'm1', brand: 'Seiko', model: 'Manual', reference: 'X1', estimate: 50000, purchase: 40000 },
    { id: 'm2', brand: 'Seiko', model: 'Manual 2', reference: 'X2', matched_by: 'none', purchase: 10000 }
  ];
  const data = collectionInsights(manual, { catalogue });
  assert.equal(data.priced, 0);
  assert.equal(data.total, 'No verified MSRP yet');
  assert.equal(data.coverage, 'No verified MSRP yet');
  assert.equal(data.brands, 1);
  assert.equal(data.topBrand, 'Seiko');
});

test('insights: mixed priced and unpriced watches total only exact official US MSRPs', async () => {
  const [{ collectionInsights }, { priceIndex }] = await Promise.all([load('app/insights.js'), load('app/prices.mjs')]);
  const prices = priceIndex(records, observations);
  const picks = [];
  for (const record of pricedRecords) if (!picks.some(p => p.maker === record.maker)) picks.push(record);
  const chosen = picks.slice(0, 3);
  assert.equal(chosen.length, 3);
  const watches = [...chosen.map(record => owned(record)),
    { id: 'm1', brand: chosen[0].maker, model: 'Manual', reference: 'ZZZ', estimate: 999900 },
    owned(chosen[1], { id: 'changed', specs: { ...owned(chosen[1]).specs, dial: 'Not the real dial' } })];
  const data = collectionInsights(watches, { catalogue, prices });
  const expected = chosen.reduce((sum, record) => sum + Math.round(msrpById.get(record.id).price_usd * 100), 0);
  assert.equal(data.owned, 5);
  assert.equal(data.priced, 3);
  assert.equal(data.totalCents, expected);
  assert.equal(data.coverage, '3 of 5 watches priced');
  assert.match(data.total, /^\$[\d,]+$/);
  assert.equal(data.brands, 3);
  assert.equal(data.topBrand, chosen[0].maker);
  assert.equal(data.topBrandCount, 2);
});

test('insights: official retail rows that are not MSRP and missing prices stay unpriced', async () => {
  const [{ officialMsrp }, { priceIndex }] = await Promise.all([load('app/insights.js'), load('app/prices.mjs')]);
  const prices = priceIndex(records, observations);
  for (const row of observations.filter(entry => entry.price_type === 'retail')) {
    const record = records.find(entry => entry.id === row.id);
    if (record) assert.equal(officialMsrp(owned(record), { catalogue, prices }), null, row.id);
  }
  assert.equal(officialMsrp(owned(pricedRecords[0]), { catalogue }), null);
  assert.equal(officialMsrp(owned(pricedRecords[0]), { prices }), null);
});

test('insights: rectangular case sizes are skipped in the average', async () => {
  const { collectionInsights, numericCaseSize } = await load('app/insights.js');
  assert.equal(numericCaseSize('26 x 32'), null);
  assert.equal(numericCaseSize('37.5 x 38.9'), null);
  assert.equal(numericCaseSize('40 mm'), 40);
  assert.equal(numericCaseSize(36.5), 36.5);
  assert.equal(numericCaseSize(''), null);
  const rectangle = records.find(record => typeof record.case_size_mm === 'string' && / x /.test(record.case_size_mm));
  assert.ok(rectangle, 'catalogue has a rectangular case');
  const data = collectionInsights([
    owned(rectangle),
    { id: 'a', brand: 'A', case_size_mm: 40 },
    { id: 'b', brand: 'B', specs: { size: '42 mm' } },
    { id: 'c', brand: 'C', specs: { size: '26 x 32' } }
  ], { catalogue });
  assert.equal(data.sizedCount, 2);
  assert.equal(data.averageCase, 41);
  const only = collectionInsights([owned(rectangle)], { catalogue });
  assert.equal(only.averageCase, null);
});

test('insights: user facing strings never use dash punctuation', async () => {
  const source = read('app/insights.js');
  for (const match of source.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)) {
    const value = match[1] ?? match[2];
    if (/replace|\\s/.test(value)) continue;
    assert.doesNotMatch(value, /[\u2013\u2014]| - /, value);
  }
});

test('insights stay lazy: app.js imports insights.js only when a watch is owned', () => {
  const app = read('app/app.js');
  assert.doesNotMatch(app, /^import [^;]*insights\.js/m);
  assert.match(app, /if \(!owned\.length\)/);
  assert.match(app, /import\('\.\/insights\.js'\)/);
  assert.doesNotMatch(read('app/index.html'), /insights/);
});

async function worker() {
  const source = read('app/sw.js');
  const handlers = new Map(), cached = [];
  const index = read('watch-search/data/index.json');
  vm.runInNewContext(source, { self: { location: { origin: 'https://mrtictoctalk.com' }, clients: { claim: async () => {} },
    addEventListener: (name, fn) => handlers.set(name, fn) }, URL, Request, Response,
    caches: { open: async () => ({ addAll: async requests => {
      for (const request of requests) cached.push(new URL(typeof request === 'string' ? request : request.url).pathname); }, put: async request => { cached.push(new URL(typeof request === 'string' ? request : request.url).pathname); } }) },
    fetch: async () => new Response(index) });
  await new Promise((resolve, reject) => handlers.get('install')({ waitUntil: task => task.then(resolve, reject) }));
  return { source, cached };
}

test('service worker v22 precaches every lazy Collector Vault module for offline use', async () => {
  const { source, cached } = await worker();
  assert.ok(Number(/const VERSION = (\d+);/.exec(source)?.[1]) >= 22);
  // Walk every static and dynamic import reachable from the app shell.
  const seen = new Set();
  const queue = ['app/app.js', 'app/install.js'];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const dir = path.posix.dirname(file);
    for (const match of read(file).matchAll(/(?:\bfrom|\bimport\s*\()\s*['"](\.[^'"]+)['"]/g)) {
      queue.push(path.posix.normalize(path.posix.join(dir, match[1])));
    }
  }
  for (const file of ['app/insights.js', 'app/discovery.js', 'app/wishlist-view.js', 'app/milestones.js', 'app/compare.js',
    'app/wrist.js', 'app/backup.js', 'app/prices.mjs', 'watch-search/collection-actions.js', 'watch-search/photos.js',
    'watch-search/lookup.js', 'assets/vendor/minisearch-7.2.0.mjs']) assert.ok(seen.has(file), file);
  for (const file of seen) assert.ok(cached.includes('/' + file), file + ' is precached');
  for (const file of ['/app/insights.js', '/app/', '/app/app.css', '/app/observations.json']) assert.ok(cached.includes(file), file);
  for (const file of cached.filter(url => url !== '/app/')) assert.ok(fs.existsSync(path.join(root, file.slice(1))), file);
});
