// Legacy bezel-less saved Vault and Wishlist watches: items saved before the official bezel backfills have no
// bezel, while their catalogue record now has a verified bezel. They must still match their exact record, price
// and photo, and must never be guessed when several bezel variants share the other identity fields.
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

const catalogue = json('watch-search/data/index.json').brands.flatMap(brand =>
  brand.files.flatMap(file => json('watch-search/data/' + file)));
const manifest = json('watch-search/data/photos.json');
const marketRows = json('_data/market/prices.json');
const withBezel = catalogue.filter(record => record.bezel);

const legacySaved = (photos, record) => {
  const specs = photos.catalogueSpecs(record);
  delete specs.bezel;
  return { id: 'saved-' + record.id, brand: record.maker, model: record.model, reference: record.reference,
    product_code: record.product_code, collection: record.collection, catalogue_id: record.id,
    matched_by: 'catalogue', specs };
};

test('legacy saved watches without a bezel still match their exact catalogue record, price and photo', async () => {
  const photos = await load('watch-search/photos.js');
  const { priceIndex } = await load('app/prices.mjs');
  const prices = priceIndex(catalogue, marketRows);
  const data = structuredClone(manifest);
  for (const file of Object.values(manifest.shards)) {
    for (const [id, photo] of Object.entries(json('watch-search/data/photos/' + file).photos)) data.photos[id] ??= photo;
  }
  const photoCodes = new Set(Object.values(data.photos).map(photo => photo.watch.product_code.toLowerCase()));
  const priced = new Set(marketRows.filter(row => ['retail', 'msrp'].includes(row.price_type)).map(row => row.id));
  let checked = 0, priceChecks = 0, photoChecks = 0;
  for (const record of withBezel) {
    const watch = legacySaved(photos, record);
    assert.equal('bezel' in watch.specs, false);
    assert.equal(photos.exactRecord(watch, { records: catalogue })?.id, record.id, record.id);
    checked++;
    if (priced.has(record.id)) {
      assert.ok(prices.forWatch(watch)?.value, 'price for ' + record.id);
      priceChecks++;
    }
    if (photoCodes.has(record.product_code.toLowerCase())) {
      assert.notEqual(photos.photoFor(watch, data, { records: catalogue }).matched, null, 'photo for ' + record.id);
      photoChecks++;
    }
  }
  assert.ok(checked >= 5000 && priceChecks > 3000 && photoChecks > 4000, JSON.stringify({ checked, priceChecks, photoChecks }));
});

test('legacy Wishlist watches without a catalogue id or bezel match only when the other fields name one variant', async () => {
  const photos = await load('watch-search/photos.js');
  const record = withBezel.find(entry => entry.maker === 'Breitling');
  const wish = { id: 'wish', brand: record.maker, model: record.model, reference: record.reference, target: null };
  assert.equal(photos.exactRecord(wish, { records: catalogue })?.id, record.id);
});

test('a bezel-less saved watch never guesses when several bezel variants share its other identity fields', async () => {
  const photos = await load('watch-search/photos.js');
  const { priceIndex } = await load('app/prices.mjs');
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

test('Vault service worker is version 34, precaches no shard gate and drops older shell and photo caches', async () => {
  const source = read('app/sw.js');
  assert.match(source, /const VERSION = 39;/);
  assert.doesNotMatch(source, /photo-shards/);
  assert.doesNotMatch(read('app/app.js'), /photo-shards|installPhotoShardGate|savedBrands/);
  assert.equal(fs.existsSync(path.join(root, 'app/photo-shards.mjs')), false);
  const prefix = 'mrtictoctalk-vault-app-';
  const handlers = new Map(), removed = [];
  const keys = [prefix + 'shell-23', prefix + 'photos-23', prefix + 'shell-24', prefix + 'photos-24',
    prefix + 'shell-25', prefix + 'photos-25', 'unrelated'];
  const self = { location: { origin: 'https://mrtictoctalk.com' }, clients: { claim: async () => {} },
    addEventListener: (name, fn) => handlers.set(name, fn) };
  vm.runInNewContext(source, { self, URL, Request, Response, fetch: async () => new Response('{}'),
    caches: { open: async () => ({}), keys: async () => keys, delete: async key => { removed.push(key); return true; } } });
  await new Promise((resolve, reject) => handlers.get('activate')({ waitUntil: task => task.then(resolve, reject) }));
  assert.deepEqual(removed.sort(), [prefix + 'photos-23', prefix + 'photos-24', prefix + 'photos-25', prefix + 'shell-23', prefix + 'shell-24', prefix + 'shell-25']);
});
