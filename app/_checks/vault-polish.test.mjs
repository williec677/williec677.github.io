// Unit tests for the Collector's Vault polish: on demand brand photo shards, legacy bezel-less saved
// watches, and the service worker v24 bump. Run from the repository root:
//   node --test app/_checks/vault-polish.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const json = name => JSON.parse(read(name));
const load = name => import(pathToFileURL(path.join(root, name)).href);

const { installPhotoShardGate, savedBrands, brandSlug } = await load('app/photo-shards.mjs');
const photos = await load('watch-search/photos.js');
const { priceIndex } = await load('app/prices.mjs');

const manifest = json('watch-search/data/photos.json');
const shardBrands = Object.keys(manifest.shards).sort();
const catalogue = json('watch-search/data/index.json').brands.flatMap(brand =>
  brand.files.flatMap(file => json('watch-search/data/' + file)));

function memoryStorage(entries = {}) {
  const map = new Map(Object.entries(entries).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]));
  return {
    getItem: key => map.has(key) ? map.get(key) : null,
    key: index => [...map.keys()][index] ?? null,
    get length() { return map.size; }
  };
}
const collection = watches => ({ 'mrtictoctalk:collection:v1': { format: 'mrtictoctalk.collection', version: 1, revision: 'r', watches } });
const saved = (brand, extra = {}) => ({ id: 'w-' + brandSlug(brand), brand, model: 'Model', reference: 'R1', ...extra });

// A fake network that serves the real manifest and shards and records every shard request that reaches it.
function network() {
  const calls = [];
  const fetch = async input => {
    const href = typeof input === 'string' ? input : input.url ?? input.href;
    const url = href.startsWith('file:') ? new URL('/watch-search/' + href.split('/watch-search/')[1], 'https://mrtictoctalk.com') :
      new URL(href, 'https://mrtictoctalk.com/app/');
    const shard = /^\/watch-search\/data\/photos\/([a-z0-9-]+)\.json$/.exec(url.pathname);
    if (shard) calls.push(shard[1]);
    const file = path.join(root, 'watch-search', url.pathname.replace(/^\/watch-search\//, ''));
    if (!fs.existsSync(file)) return new Response(null, { status: 404 });
    return new Response(fs.readFileSync(file), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetch };
}

// A fake page whose watch cards show the given texts.
function fakeDocument(cards = []) {
  return { querySelectorAll: () => cards.map(text => ({ closest: () => ({ textContent: text }), parentElement: null, textContent: text })) };
}
function page(storage, stackText, cards = []) {
  const net = network();
  const target = { fetch: net.fetch, location: { href: 'https://mrtictoctalk.com/app/' }, document: fakeDocument(cards) };
  let stack = stackText;
  const gate = installPhotoShardGate({ target, storage, stack: () => stack });
  return { net, target, gate, setStack: text => { stack = text; } };
}
const ALL = 'Error\n    at loadBrandPhotos (https://mrtictoctalk.com/watch-search/photos.js:95:5)\n    at https://mrtictoctalk.com/watch-search/photos.js:118:52\n    at loadAllPhotoShards (https://mrtictoctalk.com/watch-search/photos.js:118:52)';
const ONE = 'Error\n    at loadBrandPhotos (https://mrtictoctalk.com/watch-search/photos.js:95:5)\n    at show (https://mrtictoctalk.com/watch-search/photos.js:330:5)';
const shardUrl = brand => 'https://mrtictoctalk.com/watch-search/data/photos/' + manifest.shards[brand];

test('the manifest declares 34 brand photo shards', () => {
  assert.equal(shardBrands.length, 34);
});

test('private views fetch only the shards of saved collection and Wishlist brands, not all 34', async () => {
  const storage = memoryStorage({
    ...collection([saved('Rolex'), saved('Tudor', { id: 'w-t' })]),
    'mrtictoctalk:app-wishlist:v1': [{ id: 'x1', brand: 'Breitling', model: 'Navitimer', reference: '', target: null }]
  });
  const { net, target, gate } = page(storage, ALL);
  // Drive the gate exactly as photos.js loadAllPhotoShards does: one request per declared shard.
  const responses = await Promise.all(shardBrands.map(brand => target.fetch(shardUrl(brand))));
  assert.deepEqual([...new Set(net.calls)].sort(), ['breitling', 'rolex', 'tudor']);
  assert.equal(net.calls.length, 3);
  const ok = responses.filter(response => response.ok).length;
  assert.equal(ok, 3);
  assert.equal(gate.stats.skipped.length, 31);
});

test('an empty Vault fetches no brand shard from a private view', async () => {
  const { net, target } = page(memoryStorage(), ALL);
  await Promise.all(shardBrands.map(brand => target.fetch(shardUrl(brand))));
  assert.deepEqual(net.calls, []);
});

test('saved shards are cached in memory and concurrent requests for one brand share one network fetch', async () => {
  const { net, target, gate } = page(memoryStorage(collection([saved('Omega'), saved('Rolex')])), ALL);
  const [a, b, c] = await Promise.all([target.fetch(shardUrl('rolex')), target.fetch(shardUrl('rolex')), target.fetch(shardUrl('rolex'))]);
  assert.deepEqual(net.calls, ['rolex']);
  const bodies = await Promise.all([a, b, c].map(response => response.json()));
  assert.equal(bodies[0].brand, 'rolex');
  assert.deepEqual(bodies[1], bodies[0]);
  assert.deepEqual(bodies[2], bodies[0]);
  const again = await target.fetch(shardUrl('rolex'));
  assert.equal((await again.json()).brand, 'rolex');
  assert.deepEqual(net.calls, ['rolex']);
  assert.deepEqual(gate.stats.served, ['rolex']);
});

test('Add search cards load only the shards of the brands shown on those cards', async () => {
  const { net, target } = page(memoryStorage(), ALL, ['Oris Aquis Date 01 400 · 43.5 mm', 'Oris Aquis Titan']);
  await Promise.all(shardBrands.map(brand => target.fetch(shardUrl(brand))));
  assert.deepEqual(net.calls, ['oris']);
});

test('a shown brand matches whole words only, so short names do not pull in other brands', async () => {
  const { shownText } = await load('app/photo-shards.mjs');
  const text = shownText(fakeDocument(['Formex Essence', 'Mühle-Glashütte 29er']));
  assert.ok(text.includes('-formex-'));
  assert.ok(text.includes('-muhle-glashutte-'));
  assert.ok(!text.includes('-ormex-'));
});

test('single brand on demand requests from browse, search or preview always pass through', async () => {
  const { net, target } = page(memoryStorage(), ONE);
  const response = await target.fetch(shardUrl('oris'));
  assert.equal(response.ok, true);
  assert.deepEqual(net.calls, ['oris']);
  await target.fetch('https://mrtictoctalk.com/watch-search/data/photos.json');
  await target.fetch('https://mrtictoctalk.com/watch-search/data/index.json');
});

test('a saved watch whose brand text differs still finds its shard through its catalogue id', async () => {
  const storage = memoryStorage(collection([saved('', { catalogue_id: 'patek-philippe-1234' })]));
  const { net, target } = page(storage, ALL);
  await Promise.all(shardBrands.map(brand => target.fetch(shardUrl(brand))));
  assert.deepEqual(net.calls, ['patek-philippe']);
});

test('saved brands are read from the collection, the Wishlist and older saved copies', () => {
  const brands = savedBrands(memoryStorage({
    ...collection([saved('Grand Seiko')]),
    'mrtictoctalk:app-wishlist:v1': [{ id: 'a', brand: 'Mühle-Glashütte', model: 'M', reference: '' }],
    'mrtictoctalk:/collector-vault/:v2': { version: 2, watches: [{ id: 'b', brand: 'Tudor' }] }
  }));
  assert.ok(brands.has('grand-seiko'));
  assert.ok(brands.has('muhle-glashutte'));
  assert.ok(brands.has('tudor'));
});

test('the real photos.js call stack marks loadAllPhotoShards, so the gate sees private view requests', async () => {
  const seen = [];
  const net = network();
  const realStack = () => String(new Error().stack ?? '');
  const target = { location: { href: 'https://mrtictoctalk.com/app/' } };
  target.fetch = async (input, init) => { seen.push(realStack()); return net.fetch(input, init); };
  const previous = { fetch: globalThis.fetch };
  globalThis.fetch = target.fetch;
  try {
    const data = await photos.loadPhotos();
    seen.length = 0;
    await photos.loadAllPhotoShards(data);
  } finally {
    globalThis.fetch = previous.fetch;
  }
  const shardStacks = seen.filter(stack => stack);
  assert.ok(shardStacks.length >= 34, 'expected one request per shard, saw ' + shardStacks.length);
  assert.ok(shardStacks.every(stack => /\bloadAllPhotoShards\b/.test(stack)), shardStacks[0]);
});

test('the Vault installs the gate before any photo module loads and precaches it in worker v24', () => {
  const app = read('app/app.js');
  assert.match(app, /import \{ installPhotoShardGate \} from '\.\/photo-shards\.mjs';/);
  assert.match(app, /installPhotoShardGate\(\);/);
  assert.ok(app.indexOf('installPhotoShardGate();') < app.indexOf("import('../watch-search/photos.js')"));
  assert.match(read('app/sw.js'), /'\/app\/photo-shards\.mjs'/);
});

// Legacy bezel-less saved watches.
const byId = new Map(catalogue.map(record => [record.id, record]));
const marketRows = json('_data/market/prices.json');
const withBezel = catalogue.filter(record => record.bezel);
const legacySaved = record => {
  const specs = photos.catalogueSpecs(record);
  delete specs.bezel;
  return { id: 'saved-' + record.id, brand: record.maker, model: record.model, reference: record.reference,
    product_code: record.product_code, collection: record.collection, catalogue_id: record.id,
    matched_by: 'catalogue', specs };
};

test('legacy saved watches without a bezel still match their exact catalogue record, price and photo', async () => {
  const prices = priceIndex(catalogue, marketRows);
  const data = structuredClone(manifest);
  for (const file of Object.values(manifest.shards)) {
    for (const [id, photo] of Object.entries(json('watch-search/data/photos/' + file).photos)) data.photos[id] ??= photo;
  }
  const photoCodes = new Set(Object.values(data.photos).map(photo => photo.watch.product_code.toLowerCase()));
  const priced = new Set(marketRows.filter(row => ['retail', 'msrp'].includes(row.price_type)).map(row => row.id));
  let checked = 0, priceChecks = 0, photoChecks = 0;
  for (const record of withBezel) {
    const watch = legacySaved(record);
    assert.equal(photos.exactRecord(watch, { records: catalogue })?.id, record.id, record.id);
    checked++;
    if (priced.has(record.id)) {
      assert.ok(prices.forWatch(watch)?.value, 'price for ' + record.id);
      priceChecks++;
    }
    if (photoCodes.has(record.product_code.toLowerCase())) {
      assert.equal(photos.photoFor(watch, data, { records: catalogue }).matched !== null, true, 'photo for ' + record.id);
      photoChecks++;
    }
  }
  assert.ok(checked > 4000 && priceChecks > 3000 && photoChecks > 4000, JSON.stringify({ checked, priceChecks, photoChecks }));
});

test('legacy Wishlist watches without a catalogue id or bezel match only when the other fields name one variant', () => {
  const record = withBezel.find(entry => entry.maker === 'Breitling');
  const wish = { id: 'wish', brand: record.maker, model: record.model, reference: record.reference, target: null };
  assert.equal(photos.exactRecord(wish, { records: catalogue })?.id, record.id);
});

test('a bezel-less saved watch never guesses when several bezel variants share its other identity fields', () => {
  const base = { maker: 'Test', collection: 'Dive', model: 'Diver', reference: 'D1', metal: 'Steel', dial: 'Black', bracelet: 'Steel' };
  const black = { ...base, id: 'test-d1-black', product_code: 'D1', bezel: 'Black', case_size_mm: 40 };
  const blue = { ...base, id: 'test-d1-blue', product_code: 'D1', bezel: 'Blue', case_size_mm: 40 };
  const records = [black, blue];
  const legacy = { id: 'w', brand: 'Test', model: 'Diver', reference: 'D1', collection: 'Dive',
    specs: { metal: 'Steel', dial: 'Black', bracelet: 'Steel', size: '40 mm' } };
  assert.equal(photos.exactRecord(legacy, { records }), null, 'ambiguous bezel variants must not be guessed');
  assert.equal(photos.exactRecord({ ...legacy, specs: { ...legacy.specs, bezel: 'Blue' } }, { records })?.id, blue.id);
  // With a saved catalogue id the exact variant is already known, so the missing bezel is harmless.
  assert.equal(photos.exactRecord({ ...legacy, catalogue_id: black.id }, { records })?.id, black.id);
  // A saved bezel that disagrees with the record is still refused.
  assert.equal(photos.exactRecord({ ...legacy, catalogue_id: black.id, specs: { ...legacy.specs, bezel: 'Blue' } }, { records }), null);
  // Only one variant exists: the missing bezel resolves to that single record.
  assert.equal(photos.exactRecord(legacy, { records: [black] })?.id, black.id);

  const rows = records.map(record => ({ ...record, brand: record.maker, count: 1, price_type: 'msrp', price_usd: 1000, observed_date: '2026-12-01' }));
  const prices = priceIndex(records, rows);
  assert.equal(prices.forWatch(legacy), null);
  assert.ok(prices.forWatch({ ...legacy, catalogue_id: blue.id })?.value);
});

test('Vault service worker is version 24 and drops older shell and photo caches', async () => {
  const source = read('app/sw.js');
  assert.match(source, /const VERSION = 24;/);
  const prefix = 'mrtictoctalk-vault-app-';
  const handlers = new Map(), removed = [];
  const keys = [prefix + 'shell-22', prefix + 'photos-22', prefix + 'shell-23', prefix + 'photos-23',
    prefix + 'shell-24', prefix + 'photos-24', 'unrelated'];
  const self = { location: { origin: 'https://mrtictoctalk.com' }, clients: { claim: async () => {} },
    addEventListener: (name, fn) => handlers.set(name, fn) };
  vm.runInNewContext(source, { self, URL, Request, Response, fetch: async () => new Response('{}'),
    caches: { open: async () => ({}), keys: async () => keys, delete: async key => { removed.push(key); return true; } } });
  await new Promise((resolve, reject) => handlers.get('activate')({ waitUntil: task => task.then(resolve, reject) }));
  assert.deepEqual(removed.sort(), [prefix + 'photos-22', prefix + 'photos-23', prefix + 'shell-22', prefix + 'shell-23']);
});
