// Regression: /watch-search/lookup/nicknames.json must never block loadCompactCatalogue() or the first search.
// In the live SW v40 benchmark one cold first search stalled 15 s because nicknames.json took 15,153 ms.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const json = name => JSON.parse(read(name));
const base = 'https://mrtictoctalk.com/app/app.js';
const nicknames = json('watch-search/lookup/nicknames.json');
const ids = result => result.watches.map(record => record.id).sort();

function localFetcher(overrides = {}) {
  return async url => {
    const href = String(url);
    for (const [needle, handler] of Object.entries(overrides)) if (href.includes(needle)) return handler(href);
    const pathname = new URL(href).pathname.replace(/^\/+/, '');
    const file = path.join(root, pathname);
    if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
  };
}

const load = () => import(pathToFileURL(path.join(root, 'app/catalogue-search.mjs')).href);

test('a nicknames.json request that never resolves does not block the compact catalogue or exact and brand searches', async () => {
  const { loadSearchCatalogue, loadCompactCatalogue } = await load();
  const never = new Promise(() => {});
  const started = performance.now();
  const catalogue = await Promise.race([
    loadSearchCatalogue({ base, fetcher: localFetcher(), preloaded: { nicknames: never } }),
    new Promise((_, reject) => setTimeout(() => reject(Error('loadSearchCatalogue waited for nicknames.json')), 2000))
  ]);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1500, 'catalogue resolved in ' + elapsed.toFixed(1) + ' ms while nicknames.json hung');
  assert.equal(catalogue.compact, true);

  const t0 = performance.now();
  const exact = catalogue.lookup.query('126610LN');
  const brand = catalogue.lookup.query('Rolex Submariner');
  const searchMs = performance.now() - t0;
  assert.ok(exact.watches.length >= 1, 'exact reference returns results');
  assert.ok(exact.watches.every(record => record.reference === '126610LN'));
  assert.ok(brand.watches.length >= 1, 'brand/model search returns results');
  assert.ok(brand.watches.every(record => record.maker === 'Rolex'));
  assert.ok(searchMs < 50, 'exact and brand searches took ' + searchMs.toFixed(1) + ' ms');

  const direct = await Promise.race([
    loadCompactCatalogue({ base, fetcher: localFetcher(), nicknamesPromise: never }),
    new Promise((_, reject) => setTimeout(() => reject(Error('loadCompactCatalogue waited for nicknames.json')), 2000))
  ]);
  assert.equal(direct.lookup.query('126610LN').watches.length, exact.watches.length);
});

test('nicknames that arrive late attach to the same lookup so nickname queries match without a reload', async () => {
  const { loadSearchCatalogue, createFastLookup } = await load();
  let release;
  const late = new Promise(resolve => { release = resolve; });
  const catalogue = await loadSearchCatalogue({ base, fetcher: localFetcher(), preloaded: { nicknames: late } });
  const lookup = catalogue.lookup;
  for (const name of ['Pepsi', 'Batman', 'Hulk']) {
    assert.equal(lookup.query(name).nickname, undefined, name + ' is not a nickname before nicknames load');
  }
  const before = ids(lookup.query('126610LN'));

  setTimeout(() => release(nicknames), 20);
  const attached = await catalogue.nicknamesReady;
  assert.equal(attached.length, nicknames.length);
  assert.equal(catalogue.lookup, lookup, 'the lookup object is reused, not replaced');

  const reference = createFastLookup(catalogue.records, nicknames);
  for (const name of ['Pepsi', 'Batman', 'Hulk', 'pepsi', 'Rolex Hulk', 'Sprite', 'Root Beer']) {
    const got = lookup.query(name);
    const want = reference.query(name);
    assert.equal(want.nickname?.nickname.toLowerCase(), name.replace('Rolex ', '').toLowerCase(), name + ' is recognised as a nickname');
    assert.deepEqual(ids(got), ids(want), name + ' matches the lookup built with nicknames');
    assert.equal(got.nickname?.nickname, want.nickname?.nickname, name + ' nickname label');
  }
  assert.deepEqual(ids(lookup.query('126610LN')), before, 'exact reference results unchanged after nicknames attach');
});

test('late nicknames give the same results as nicknames loaded up front across the nickname and typo queries', async () => {
  const { loadSearchCatalogue } = await load();
  const early = await loadSearchCatalogue({ base, fetcher: localFetcher(), preloaded: { nicknames: Promise.resolve(nicknames) } });
  let release;
  const late = new Promise(resolve => { release = resolve; });
  const delayed = await loadSearchCatalogue({ base, fetcher: localFetcher(), preloaded: { nicknames: late } });
  release(nicknames);
  await delayed.nicknamesReady;
  const queries = [];
  for (const alias of nicknames) {
    queries.push(alias.nickname, alias.nickname.toLowerCase(), alias.nickname.toUpperCase(), 'rolex ' + alias.nickname,
      alias.nickname.slice(0, -1), alias.nickname + ' dial');
  }
  queries.push('126610LN', 'Rolex Submariner', 'Omega Speedmaster', 'hulk submariner', 'batmn', 'pepsy');
  for (const q of queries) {
    const a = early.lookup.query(q), b = delayed.lookup.query(q);
    assert.deepEqual(ids(b), ids(a), q);
    assert.equal(b.nickname?.nickname, a.nickname?.nickname, q + ' nickname');
    assert.deepEqual(b.corrections, a.corrections, q + ' corrections');
  }
});

test('nicknames already resolved before the catalogue finishes are attached before loadSearchCatalogue resolves', async () => {
  const { loadSearchCatalogue } = await load();
  const catalogue = await loadSearchCatalogue({ base, fetcher: localFetcher() });
  assert.equal(catalogue.lookup.query('Batman').nickname?.nickname, 'Batman');
  assert.equal(catalogue.lookup.query('Pepsi').nickname?.nickname, 'Pepsi');
  const sync = await loadSearchCatalogue({ base, fetcher: localFetcher(), preloaded: { nicknames: Promise.resolve(nicknames) } });
  assert.equal(sync.lookup.query('Hulk').nickname?.nickname, 'Hulk');
});

test('a failed nicknames.json request leaves search working', async () => {
  const { loadSearchCatalogue } = await load();
  const catalogue = await loadSearchCatalogue({ base, fetcher: localFetcher(), preloaded: { nicknames: Promise.reject(Error('offline')) } });
  assert.deepEqual(await catalogue.nicknamesReady, []);
  assert.ok(catalogue.lookup.query('126610LN').watches.length >= 1);
});

test('the app re-runs an active search after late nicknames arrive, only while the Vault is unlocked', () => {
  const app = read('app/app.js');
  const start = app.indexOf('function preloadCatalogue(');
  const body = app.slice(start, app.indexOf('function savedWishlistSafe', start));
  assert.match(body, /catalogue\.nicknamesReady\?\.then\(list => \{[\s\S]*query\.value\.trim\(\) && !privateDataHidden\(\)\) search\(\{ immediate: true \}\)/);
  assert.match(read('app/sw.js'), /const VERSION = 45;/);
  assert.match(read('app/sw.js'), /'\/watch-search\/lookup\/nicknames\.json'/);
});
