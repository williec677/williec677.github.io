const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('Vault app values precede retail, match the full identity and add exact cents', async () => {
  const { collectionValue, formatValue } = await import('../../app/values.mjs');
  const { priceIndex } = await import('../../app/prices.mjs');
  const record = { id: 'test-silver', maker: 'Test', model: 'One', reference: '01',
    bracelet:'Steel', case_size_mm:40, product_code: '01A', dial: 'Silver', metal: 'Steel' };
  const watch = { brand: record.maker, model: record.model, reference: record.reference,
    catalogue_id: record.id, specs: { size:'40 mm', bracelet:'Steel', dial: record.dial, metal: record.metal } };
  const prices = priceIndex([record], [{ ...record, brand:record.maker, count:1, price_type: 'retail', price_usd: 6900, observed_date: '2025-11-03' }]);
  const unknown = [{ ...watch, brand: 'Other' }, { ...watch, reference: '1' },
    { ...watch, reference: '0' }, { ...watch, reference: undefined }];
  assert.deepEqual(collectionValue([watch, { ...watch, estimate: 0 }, ...unknown], prices), {
    total: 690000n, missing: 4,
    values: [{ cents: 690000, label: 'Retail', tracked: true },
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
  const handlers = new Map(), cached = [], removed = [], opened = [], lifecycle = [];
  const origin = 'https://example.test';
  const cache = {
    addAll: async requests => cached.push(...requests.map(request => new URL(request.url).pathname)),
    put: async key => cached.push(new URL(typeof key === 'string' ? key : key.url, origin).pathname),
    match: async key => cached.includes(key) && new Response('cached')
  };
  const self = { location: { origin }, clients: { claim: async () => lifecycle.push('claim') },
    skipWaiting: async () => lifecycle.push('skipWaiting'),
    addEventListener: (name, fn) => handlers.set(name, fn) };
  const index = read('watch-search/data/index.json');
  const source = read('app/sw.js');
  const version = Number(/const VERSION = (\d+);/.exec(source)[1]);
  const prefix = 'mrtictoctalk-vault-app-';
  const old = [prefix + 'shell-9', prefix + 'photos-9', prefix + 'shell-10', prefix + 'photos-10'];
  vm.runInNewContext(source, {
    caches: { open: async key => { opened.push(key); return cache; },
      keys: async () => [...old, prefix + 'shell-' + version, prefix + 'photos-' + version, prefix + 'shell-' + (version + 1), 'unrelated'],
      delete: async key => { removed.push(key); lifecycle.push('delete'); } },
    fetch: async () => new Response(index), self, URL, Request
  });
  return { handlers, cached, removed, opened, lifecycle, origin, index, old, version, prefix };
}

test('Vault worker preloads the shell and compact search index, not legacy brand shards, then deletes only old app caches', async () => {
  const { handlers, cached, removed, opened, lifecycle, index, old, version, prefix } = worker();
  const run = name => new Promise((resolve, reject) => handlers.get(name)({ waitUntil: task => task.then(resolve, reject) }));
  await run('install');
  const shards = JSON.parse(index).brands.flatMap(brand => brand.files.map(file => '/watch-search/data/' + file));
  for (const url of ['/app/', '/app/app.js', '/app/install.js', '/app/app.css', '/app/values.mjs', '/app/prices.mjs', '/app/observations.json',
    '/app/wishlist.mjs', '/app/wishlist-view.js', '/app/manifest.webmanifest', '/app/maskable-512.png',
    '/watch-search/data/index.json',
    '/watch-search/data/search-index.json',
    '/watch-search/data/photos.json', '/watch-search/lookup/nicknames.json', '/watch-search/lookup/styles.json',
    '/watch-search/collection-store.js', '/assets/js/vault-photos.js']) assert.ok(cached.includes(url), url);
  for (const url of shards) assert.equal(cached.includes(url), false, 'legacy brand shard precached: ' + url);
  for (const url of cached.filter(url => url !== '/app/')) assert.ok(fs.existsSync(path.join(root, url.slice(1))), url);
  assert.equal(cached.length, new Set(cached).size);
  assert.deepEqual(opened, [prefix + 'shell-' + version]);
  assert.deepEqual(lifecycle, []);
  handlers.get('message')({ data: 'unrelated', waitUntil: () => assert.fail('Unexpected activation') });
  await new Promise(resolve => handlers.get('message')({
    data: 'activate-vault-update', waitUntil: task => resolve(task)
  }));
  await run('activate');
  assert.deepEqual(removed, old);
  assert.deepEqual(lifecycle, ['skipWaiting', ...old.map(() => 'delete'), 'claim']);
});

test('Vault worker caches real binary WebP thumbnails for offline use', async () => {
  const data = JSON.parse(read('watch-search/data/photos.json'));
  const photo = Object.values(data.photos).find(entry => entry.thumb.startsWith('/assets/img/models/'));
  const path = photo.thumb;
  const webp = fs.readFileSync(root + path);
  const cache = new Map();
  const handlers = new Map();
  const origin = 'https://example.test';
  let offline = false;
  const self = { location: { origin }, addEventListener: (name, fn) => handlers.set(name, fn) };
  vm.runInNewContext(read('app/sw.js'), {
    self, URL, Request, Response, DataView,
    caches: { open: async () => ({
      match: key => cache.get(key)?.clone(),
      put: (key, response) => cache.set(key, response.clone()),
      keys: () => [...cache.keys()]
    }) },
    fetch: async request => {
      if (offline) throw Error('Offline');
      return new Response(request.url.endsWith('/invalid.webp') ? 'A generic response' : webp,
        { headers: { 'content-type': 'application/octet-stream' } });
    }
  });
  const get = path => new Promise(resolve => handlers.get('fetch')({
    request: new Request(origin + path), respondWith: resolve
  }));
  const invalid = '/assets/img/models/invalid.webp';
  assert.equal((await get(path)).status, 200);
  assert.equal((await get(invalid)).status, 200);
  offline = true;
  const result = await get(path);
  assert.equal(result.status, 200);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), webp);
  assert.equal((await get(invalid)).status, 204);
});

test('portfolio backup round-trips value history and binder assignments', async t => {
  const { backupPortfolio, restorePortfolio, HISTORY, BINDERS } = await import('../../app/portfolio.mjs');
  const date = '2026-01-01';
  const points = [{ date, total_cents: 15000, count: 2 }];
  const binders = [{ id: 'daily', name: 'Daily', created: date }];
  const watches = [{ id: 'one' }, { id: 'two' }];
  const storage = new Map([
    [HISTORY, JSON.stringify(points)],
    [BINDERS, JSON.stringify({ binders, assign: { one: 'daily', missing: 'daily', two: 'absent' } })]
  ]);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  const backup = JSON.parse(JSON.stringify(backupPortfolio(watches)));
  assert.deepEqual(backup, { value_history: points, binders: { binders, assign: { one: 'daily' } } });
  storage.clear();
  restorePortfolio(backup, watches);
  assert.deepEqual(JSON.parse(JSON.stringify(backupPortfolio(watches))), backup);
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


test('Wishlist stores exact prices separately and preserves records on stale or failed writes', async t => {
  const { openWishlist, WISHLIST_KEY, wishlistBackup, readWishlistBackup } = await import('../../app/wishlist.mjs');
  const { KEY, dollarsToCents } = await import('../../watch-search/collection-store.js');
  const owned = 'existing collection data';
  const data = new Map([[KEY, owned]]);
  let unavailable = false;
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    async request(name, write) {
      assert.equal(name, WISHLIST_KEY);
      return write();
    }
  } });
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => data.get(key) ?? null,
    setItem(key, value) {
      if (unavailable) throw Error('Quota exceeded');
      data.set(key, value);
    }
  } });
  t.after(() => {
    if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
    else delete navigator.locks;
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });

  const db = openWishlist();
  assert.deepEqual(db.load(), []);
  assert.equal(data.has(WISHLIST_KEY), false);
  const watch = { brand: ' Omega ', model: ' Speedmaster ', reference: ' 310.30 ', target: dollarsToCents('4,250.05') };
  const [withoutTarget] = await db.save({ ...watch, target: null });
  assert.equal(db.load()[0].target, null);
  assert.deepEqual(readWishlistBackup(wishlistBackup([withoutTarget])), [withoutTarget]);
  await db.remove(withoutTarget);
  await assert.rejects(db.save({ ...watch, model: ' ' }), /Enter the model/);
  await assert.rejects(db.save({ ...watch, target: -10 }), /Check the watch details/);
  const [saved] = await db.save(watch);
  assert.deepEqual(openWishlist().load(), [{ id: saved.id, brand: 'Omega', model: 'Speedmaster',
    reference: '310.30', target: 425005 }]);
  const [other] = await db.save({ brand: '', model: 'Other', reference: '', target: 0 });
  assert.equal(readWishlistBackup(wishlistBackup([other]))[0].target, 0);
  const [, updated] = await db.save({ ...saved, target: 400000 }, saved);
  assert.equal(updated.id, saved.id);
  await assert.rejects(db.remove(saved), /changed in another tab/);
  unavailable = true;
  await assert.rejects(db.remove(updated), /could not be saved/);
  assert.deepEqual(db.load(), [other, updated]);
  unavailable = false;
  assert.deepEqual(await db.remove(updated), [other]);
  assert.equal(data.get(KEY), owned);

  data.set(WISHLIST_KEY, '{"bad":"shape"}');
  assert.throws(() => db.load(), /could not be read/);
  await assert.rejects(db.save(watch), /could not be read/);
  assert.equal(data.get(WISHLIST_KEY), '{"bad":"shape"}');
});

test('Vault app counts purchase prices when an estimate and exact retail match are absent', async () => {
  const { collectionValue } = await import('../../app/values.mjs');
  const { priceIndex } = await import('../../app/prices.mjs');
  const record = { id: 'test-1', maker: 'Test', model: 'One', reference: 'H1',
    bracelet:'Steel', case_size_mm:40, product_code: 'H1', metal: 'Steel', dial: 'Black' };
  const prices = priceIndex([record], [{ ...record, brand:record.maker, count:1, price_type: 'retail', price_usd: 675, observed_date: '2025-06-01' }]);
  const priced = { brand: 'Test', reference: 'H1', catalogue_id: record.id, bracelet:'Steel', case_size_mm:40, metal: 'Steel', dial: 'Black', purchase: 950000 };
  assert.deepEqual(collectionValue([priced, { ...priced, estimate: 0 }, { purchase: 950025 }, { purchase: 0 }, {}], prices), {
    total: 1017525n, missing: 1,
    values: [{ cents: 67500, label: 'Retail', tracked: true }, { cents: 0, label: 'Personal estimate' },
      { cents: 950025, label: 'Purchase price' }, { cents: 0, label: 'Purchase price' },
      { cents: null, label: 'Add value' }]
  });
});

test('Wishlist checks each price tier independently and ignores absent or invalid prices', async () => {
  const { priceIndex, targetHits } = await import('../../app/prices.mjs');
  const record = { id: 'one', maker: 'Rolex', product_code: 'AB', reference: 'AB', metal: 'steel', dial: 'blue',
    bracelet: 'steel', bezel: 'black', case_size_mm: 40 };
  const row = (price_type, extra, observed_date = '2026-01-02') =>
    ({ ...record, brand: 'Rolex', price_type, count: 1, observed_date, condition: 'unworn', ...extra });
  const prices = priceIndex([record], [row('retail', { price_usd: 101 }),
    row('listing', { count: 4, median: 9900 }),
    row('sold', { count: 3, median: 8000 }), row('sold', { count: 2, median: 100 }),
    row('msrp', { price_usd: null }), row('listing', { count: 3, median: 0 }),
    row('sold', { count: 5, median: 7000, stale: ['old'] }),
    { ...row('msrp', { price_usd: 1 }), dial: 'red' }]);
  const summary = prices.forRecord(record);
  assert.deepEqual(targetHits(summary, null), []);
  assert.deepEqual(targetHits(null, 10000), []);
  assert.deepEqual(targetHits(summary, 7999), []);
  assert.deepEqual(targetHits(summary, 10000), [
    'Dealer Asking · unworn · $99 · 2026-01-02', 'Completed Sold · unworn · $80 · 2026-01-02'
  ]);
  assert.equal(targetHits(summary, 10100).length, 3);
});

test('Built Vault has one public canonical, matching structured data and one sitemap entry', t => {
  if (!process.env.SITE_DIR) return t.skip('Provide SITE_DIR to verify the Jekyll build.');
  const built = name => fs.readFileSync(path.join(process.env.SITE_DIR, name), 'utf8');
  const html = built('app/index.html');
  const url = 'https://mrtictoctalk.com/app/';
  assert.deepEqual([...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(match => match[1]), [url]);
  // Sponsored links carry rel="nofollow" independently of the page's indexing policy.
  assert.match(html, /<meta name="robots" content="index, follow">/i);
  assert.doesNotMatch(html, /<meta\b[^>]*(?:noindex|nofollow)/i);
  assert.match(html, /Where are my watches saved/);
  const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(data['@type'], 'WebApplication');
  assert.equal(data.url, url);
  assert.equal(built('sitemap.xml').split('<loc>' + url + '</loc>').length, 2);
});

test('Vault worker v23 caches validated photo shard JSON on fetch for offline use', async () => {
  const source = read('app/sw.js');
  assert.match(source, /const VERSION = 55;/);
  const shard = JSON.stringify({ format: 'mrtictoctalk.watch-photos-shard', version: 1, brand: 'rolex', photos: {} });
  const cache = new Map();
  const handlers = new Map();
  const origin = 'https://example.test';
  let offline = false;
  const self = { location: { origin }, addEventListener: (name, fn) => handlers.set(name, fn) };
  vm.runInNewContext(source, {
    self, URL, Request, Response, DataView,
    caches: { open: async () => ({
      match: key => cache.get(key)?.clone(),
      put: (key, response) => cache.set(key, response.clone()),
      keys: () => [...cache.keys()]
    }) },
    fetch: async request => {
      if (offline) throw Error('Offline');
      return new Response(request.url.endsWith('/bad.json') ? '{"format":"other"}' : shard,
        { headers: { 'content-type': 'application/json' } });
    }
  });
  const get = path => new Promise(resolve => handlers.get('fetch')({
    request: new Request(origin + path), respondWith: resolve
  }));
  const goodPath = '/watch-search/data/photos/rolex.json';
  const badPath = '/watch-search/data/photos/bad.json';
  assert.equal((await get(goodPath)).status, 200);
  assert.equal((await get(badPath)).status, 200);
  assert.ok(cache.has(goodPath), 'valid photo shard should be cached');
  assert.ok(!cache.has(badPath), 'invalid photo shard must not be cached');
  offline = true;
  const offlineRes = await get(goodPath);
  assert.equal(offlineRes.status, 200);
  assert.equal(await offlineRes.text(), shard);
});

test('Vault share meta tags sit inside head, use the app title, description, canonical and on site image, with no dash punctuation', () => {
  const decode = text => text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const source = read('app/index.html');
  const layout = read('_layouts/vault-app.html');
  const url = 'https://mrtictoctalk.com/app/';
  const description = /^description: (.+)$/m.exec(source)[1].trim();
  const image = 'https://mrtictoctalk.com/assets/img/og-default.png';
  const title = "Collector's Vault | MrTicTocTalk";
  const alt = "MrTicTocTalk Collector's Vault watch collection app";
  const expected = {
    'og:type': 'website', 'og:site_name': 'MrTicTocTalk Journal', 'og:title': title, 'og:description': description,
    'og:url': url, 'og:image': image, 'og:image:alt': alt, 'twitter:card': 'summary_large_image',
    'twitter:title': title, 'twitter:description': description, 'twitter:image': image
  };
  const shareTag = /<meta (?:property|name)="(?:og|twitter):/;
  const split = html => {
    const headEnd = html.indexOf('</head>'), bodyStart = html.indexOf('<body');
    assert.ok(headEnd > 0 && bodyStart > headEnd, 'page has head before body');
    return [html.slice(0, headEnd), html.slice(bodyStart)];
  };
  const check = (head, rendered) => {
    const found = {};
    for (const [, key, value] of head.matchAll(/<meta (?:property|name)="((?:og|twitter):[^"]+)" content="([^"]*)">/g)) {
      assert.ok(!(key in found), 'duplicate ' + key);
      found[key] = rendered ? decode(value) : value;
    }
    for (const [key, value] of Object.entries(expected)) {
      if (rendered) assert.equal(found[key], value, key);
      else assert.ok(key in found, 'layout head has ' + key);
    }
    if (rendered) for (const key of ['og:url', 'og:image', 'twitter:image']) assert.ok(found[key].startsWith('https://mrtictoctalk.com/'), key);
    for (const [key, value] of Object.entries(found)) {
      assert.doesNotMatch(value, /[\u2013\u2014\u2012\u2015]| - |--/, key + ' has dash punctuation');
    }
  };
  // The layout that renders the /app/ head carries the tags, and the app page body source carries none.
  const [layoutHead, layoutBody] = split(layout);
  assert.match(layoutHead, shareTag);
  assert.doesNotMatch(layoutBody, shareTag);
  check(layoutHead, false);
  assert.ok(layoutHead.includes('content="{{ page.url | absolute_url }}"'));
  assert.match(layoutHead, /og:image" content="\{\{ page\.image \| default: '\/assets\/img\/og-default\.png' \| absolute_url \| escape \}\}"/);
  assert.doesNotMatch(source, shareTag);
  assert.match(source, /^layout: vault-app$/m);
  if (process.env.SITE_DIR) {
    const built = fs.readFileSync(path.join(process.env.SITE_DIR, 'app/index.html'), 'utf8');
    const [head, body] = split(built);
    assert.match(head, shareTag, 'built /app/ has share tags in head');
    assert.doesNotMatch(body, shareTag, 'built /app/ has no share tags in body');
    check(head, true);
  }
  assert.ok(fs.existsSync(path.join(root, 'assets/img/og-default.png')), 'share image exists in the repo');
});
