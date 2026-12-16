const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('Vault app values precede retail, match the full identity and add exact cents', async () => {
  const { collectionValue, formatValue, retailPrices } = await import('../../app/values.mjs');
  const prices = retailPrices({
    retail: [{ brand: 'Grand Seiko', reference: 'SBGA211', price: 6900 },
      { brand: 'Grand Seiko', reference: 'SBGA211', price: 6600 }],
    available: [{ brand: 'Seiko', ref: 'SRPD55', list_price: 350, sale_price: 200 },
      { brand: 'Tissot', ref: 'T137.407', list_price: 850 }]
  });
  const grand = { brand: 'Grand Seiko', reference: 'sbga211' };
  const seiko = { brand: 'Seiko', reference: 'SRPD55' };
  const unknown = [{ brand: 'Seiko', reference: 'SBGA211' }, { brand: 'Tissot', reference: 'T137407' },
    { brand: 'Seiko', reference: 'SRPD' }, { brand: 'Seiko', purchase: 40000 }];
  assert.deepEqual(collectionValue([grand, seiko, { ...grand, estimate: 0 }, ...unknown], prices), {
    total: 725000n, missing: 4,
    values: [{ cents: 690000, label: 'Retail price' }, { cents: 35000, label: 'Retail price' },
      { cents: 0, label: 'Personal estimate' }, ...unknown.map(() => ({ cents: null, label: 'Add value' }))]
  });
  assert.deepEqual(collectionValue([], prices), { total: null, missing: 0, values: [] });
  assert.equal(collectionValue(unknown, prices).total, null);
  assert.equal(collectionValue([{ estimate: 0 }], prices).total, 0n);
  const large = collectionValue([{ estimate: Number.MAX_SAFE_INTEGER }, { estimate: 2 }], prices);
  assert.equal(formatValue(large.total), '$90,071,992,547,409.93');
});

test('Vault app manifest has scoped standalone entry and valid PNG icon sizes', () => {
  const manifest = JSON.parse(read('app/manifest.webmanifest'));
  assert.equal(manifest.name, "MrTicTocTalk Collector's Vault");
  for (const [field, value] of Object.entries({ short_name: 'Vault', id: '/app/', start_url: '/app/',
    scope: '/app/', display: 'standalone', orientation: 'portrait', theme_color: '#171c20',
    background_color: '#171c20' })) assert.equal(manifest[field], value);
  const icons = manifest.icons.map(icon => [icon.src, icon.sizes, icon.purpose]);
  assert.deepEqual(icons.map(([, sizes, purpose]) => [sizes, purpose]),
    [['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']]);
  for (const [src, sizes] of [...icons, ['/assets/img/brand/apple-touch-icon.png', '180x180']]) {
    const png = fs.readFileSync(path.join(root, src.slice(1)));
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), sizes);
  }
});

function worker() {
  const handlers = new Map(), cached = [], removed = [];
  const origin = 'https://example.test';
  const cache = {
    addAll: async requests => cached.push(...requests.map(request => new URL(request.url).pathname)),
    put: async key => cached.push(key),
    match: async key => cached.includes(key) && new Response('cached')
  };
  const self = { location: { origin }, clients: { claim: async () => {} },
    addEventListener: (name, fn) => handlers.set(name, fn) };
  const index = read('watch-search/data/index.json');
  vm.runInNewContext(read('app/sw.js'), {
    caches: { open: async () => cache, keys: async () => ['mrtictoctalk-vault-app-shell-old', 'unrelated'],
      delete: async key => removed.push(key) },
    fetch: async () => new Response(index), self, URL, Request
  });
  return { handlers, cached, removed, origin, index };
}

test('Vault worker preloads the shell and all indexed shards, then deletes only old app caches', async () => {
  const { handlers, cached, removed, index } = worker();
  const run = name => new Promise((resolve, reject) => handlers.get(name)({ waitUntil: task => task.then(resolve, reject) }));
  await run('install');
  const shards = JSON.parse(index).brands.flatMap(brand => brand.files.map(file => '/watch-search/data/' + file));
  for (const url of ['/app/', '/app/app.js', '/app/install.js', '/app/app.css', '/app/values.mjs',
    '/app/manifest.webmanifest', '/app/maskable-512.png', '/watch-search/data/index.json',
    '/watch-search/data/photos.json', '/watch-search/lookup/nicknames.json', '/watch-search/lookup/styles.json',
    '/watch-search/collection-store.js', '/assets/js/vault-photos.js', ...shards]) assert.ok(cached.includes(url), url);
  for (const url of cached.filter(url => url !== '/app/')) assert.ok(fs.existsSync(path.join(root, url.slice(1))), url);
  assert.equal(cached.length, new Set(cached).size);
  await run('activate');
  assert.deepEqual(removed, ['mrtictoctalk-vault-app-shell-old']);
});

test('Vault worker ignores writes, private or unrelated paths, and cross origin requests', () => {
  const { handlers, origin } = worker();
  for (const [method, url, mode] of [
    ['POST', origin + '/app/', 'cors'],
    ['GET', origin + '/collector-vault/', 'navigate'],
    ['GET', origin + '/search.json', 'cors'],
    ['GET', origin + '/app/app.js?private=1', 'cors'],
    ['GET', 'https://tracker.example/app.js', 'cors']
  ]) {
    handlers.get('fetch')({ request: { method, url, mode }, respondWith: () => assert.fail(url) });
  }
});
