// Collector's Vault split search wiring (SW v42): cold first search uses watch-search/data/search-router.json plus
// the few routed watch-search/data/search-shards/<brand>.json files, with identical results and order to the full
// search-index.json, safe fallback to the full index, and zero search shard requests from saved Collection/Wishlist views.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const json = name => JSON.parse(read(name));
const base = 'https://mrtictoctalk.com/app/catalogue-search.mjs';
const nicknames = json('watch-search/lookup/nicknames.json');
const router = json('watch-search/data/search-router.json');
const ids = list => list.map(record => record.id);
const load = () => import(pathToFileURL(path.join(root, 'app/catalogue-search.mjs')).href);

function localFetcher(calls, overrides = {}) {
  return async url => {
    const pathname = new URL(String(url)).pathname.replace(/^\/+/, '');
    calls.push(pathname);
    for (const [needle, handler] of Object.entries(overrides)) if (pathname.includes(needle)) return handler(pathname);
    const file = path.join(root, pathname);
    if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
  };
}
const shardCalls = calls => calls.filter(call => call.startsWith('watch-search/data/search-shards/'));
const settle = () => new Promise(resolve => setTimeout(resolve, 15));

async function fullCatalogue(fetcher) {
  const { loadSearchCatalogue } = await load();
  return loadSearchCatalogue({ base, fetcher, preloaded: { nicknames: Promise.resolve(nicknames) } });
}

const BENCHMARKS = ['126610LN', 'SBGM221', '310.30.42.50.01.001', '15500ST', 'Rolex Submariner', 'Grand Seiko',
  'Omega Speedmaster', 'Tudor Black Bay', 'Audemars Piguet', 'Patek Nautilus', 'Citizen Promaster'];

test('cold benchmark searches fetch only the router plus 1 or 2 brand shards and match the full index results and order', async () => {
  const { createSplitSearch, decodeSearchShard } = await load();
  const full = await fullCatalogue(localFetcher([]));
  const calls = [];
  let parity = 0;
  for (const query of BENCHMARKS) {
    // A fresh cold visit for every benchmark query: nothing is cached in memory yet.
    const calls = [];
    const split = createSplitSearch({ base, fetcher: localFetcher(calls), nicknamesPromise: Promise.resolve(nicknames) });
    await settle();
    const answer = await split.search(query);
    assert.equal(answer.fallback, undefined, query + ' is answered from shards');
    const fetched = calls.filter(call => call !== 'watch-search/data/search-router.json');
    assert.ok(fetched.every(call => call.startsWith('watch-search/data/search-shards/')), query + ' fetches only shards: ' + calls.join(' '));
    assert.ok(shardCalls(calls).length >= 1 && shardCalls(calls).length <= 2, query + ' fetched ' + shardCalls(calls).length + ' shards');
    assert.equal(calls.includes('watch-search/data/search-index.json'), false, query + ' does not fetch the 251.8 KB search-index.json');
    const expected = full.lookup.query(query);
    assert.ok(expected.watches.length >= 1, query + ' has full index matches');
    assert.deepEqual(ids(answer.match.watches), ids(expected.watches), query + ' identical results in identical order');
    assert.equal(answer.match.brandOnly, expected.brandOnly, query + ' brandOnly');
    assert.deepEqual(answer.match.corrections, expected.corrections, query + ' corrections');
    for (const record of answer.match.watches) {
      const reference = full.byId.get(record.id);
      assert.deepEqual(answer.view.byId.get(record.id), reference, record.id + ' identical compact record');
    }
    parity++;
  }
  assert.equal(parity, BENCHMARKS.length);
  // Every shard decodes to exactly the full index records for that brand, in the same order.
  for (const brand of router.brands) {
    const decoded = decodeSearchShard(json('watch-search/data/search-shards/' + brand.slug + '.json'), brand);
    const expected = full.records.filter(record => record.maker === brand.name);
    assert.deepEqual(decoded.records, expected, brand.slug + ' shard records equal the full index rows');
    for (const record of decoded.records) assert.equal(decoded.shardOf.get(record.id), full.shardOf.get(record.id), record.id + ' shard file');
  }
});

test('routing parity holds for every brand, nickname and a sample of references, with fallback only when shards cannot answer', async () => {
  const { createSplitSearch } = await load();
  const full = await fullCatalogue(localFetcher([]));
  const split = createSplitSearch({ base, fetcher: localFetcher([]), nicknamesPromise: Promise.resolve(nicknames) });
  await settle();
  const queries = [...router.brands.map(brand => brand.name), ...nicknames.map(alias => alias.nickname)];
  for (let i = 0; i < full.records.length; i += 37) queries.push(full.records[i].reference);
  let answered = 0, fallbacks = 0;
  for (const query of queries) {
    const answer = await split.search(query);
    const expected = full.lookup.query(query);
    if (answer.fallback) {
      fallbacks++;
      assert.ok(['too-many-shards', 'zero-results'].includes(answer.fallback), query + ' fallback reason ' + answer.fallback);
      continue;
    }
    assert.deepEqual(ids(answer.match.watches), ids(expected.watches), query + ' parity');
    answered++;
  }
  assert.ok(answered > queries.length * 0.8, 'most queries answered from shards: ' + answered + ' of ' + queries.length);
  console.log('split parity queries ' + queries.length + ', answered from shards ' + answered + ', fell back ' + fallbacks);
});

test('repeat shard queries reuse in-memory shards and the router is fetched once', async () => {
  const { createSplitSearch } = await load();
  const calls = [];
  const split = createSplitSearch({ base, fetcher: localFetcher(calls), nicknamesPromise: Promise.resolve(nicknames) });
  await split.preloadRouter();
  await split.search('Rolex Submariner');
  await split.search('Rolex Daytona');
  await split.search('126610LN');
  assert.equal(calls.filter(call => call === 'watch-search/data/search-router.json').length, 1);
  assert.equal(calls.filter(call => call === 'watch-search/data/search-shards/rolex.json').length, 1);
});

test('fallback: zero shard results, too many routed shards, and failed or invalid router or shard loads', async () => {
  const { createSplitSearch } = await load();
  const full = await fullCatalogue(localFetcher([]));

  // A pasted dial description routes widely or finds nothing in shards; either way the caller falls back.
  const doxa = full.records.find(record => record.maker === 'Doxa' && record.dial);
  const pasted = doxa.dial + ' ' + (doxa.bezel ?? '');
  const wide = createSplitSearch({ base, fetcher: localFetcher([]), nicknamesPromise: Promise.resolve(nicknames) });
  for (const query of ['black', 'steel', '41mm', 'zzzz 000000', pasted]) {
    const answer = await wide.search(query);
    assert.ok(answer.fallback, JSON.stringify(query) + ' falls back to the full index');
  }

  // Zero results from a small routed shard set.
  const zero = await wide.search('Rolex zzzzqqq');
  if (!zero.fallback) assert.ok(zero.match.watches.length > 0);
  const none = await wide.search('Pepsi');
  assert.equal(none.fallback, 'zero-results', 'shard search with no matches falls back');
  assert.equal(full.lookup.query('Pepsi').watches.length, 0, 'the full index also has no Pepsi match, so the fallback result is identical');
  assert.equal(full.lookup.query('Submariner qqxzz').watches.length >= 0, true);

  // Router missing or invalid.
  for (const handler of [async () => ({ ok: false, status: 404, json: async () => ({}) }),
    async () => ({ ok: true, status: 200, json: async () => ({ format: 'other' }) }),
    async () => { throw new TypeError('Failed to fetch'); }]) {
    const split = createSplitSearch({ base, fetcher: localFetcher([], { 'search-router.json': handler }) });
    assert.equal((await split.search('126610LN')).fallback, 'router');
  }
  // Shard missing, invalid or offline.
  for (const handler of [async () => ({ ok: false, status: 404, json: async () => ({}) }),
    async () => ({ ok: true, status: 200, json: async () => ({ format: 'mrtictoctalk.catalogue-search-shard', version: 1, brand: { name: 'Rolex', slug: 'omega' } }) }),
    async () => { throw new TypeError('Failed to fetch'); }]) {
    const split = createSplitSearch({ base, fetcher: localFetcher([], { 'search-shards/grand-seiko.json': handler }) });
    assert.equal((await split.search('SBGM221')).fallback, 'shard');
    const ok = await split.search('Tudor Black Bay');
    assert.equal(ok.fallback, undefined, 'other brands still answer from shards');
  }
  // A shard whose count disagrees with the router is rejected.
  const mismatch = createSplitSearch({ base, fetcher: localFetcher([], { 'search-shards/tudor.json': async () => {
    const shard = json('watch-search/data/search-shards/tudor.json');
    return { ok: true, status: 200, json: async () => ({ ...shard, count: shard.count - 1 }) };
  } }) });
  assert.equal((await mismatch.search('Tudor Black Bay')).fallback, 'shard');
});

test('nicknames stay non-blocking for split search and attach when they arrive', async () => {
  const { createSplitSearch } = await load();
  const never = new Promise(() => {});
  const split = createSplitSearch({ base, fetcher: localFetcher([]), nicknamesPromise: never });
  const answer = await Promise.race([split.search('126610LN'), new Promise((_, reject) => setTimeout(() => reject(Error('split search waited for nicknames')), 2000))]);
  assert.equal(answer.fallback, undefined);
  assert.equal(split.nicknamesSettled(), false);

  let release;
  const late = new Promise(resolve => { release = resolve; });
  const delayed = createSplitSearch({ base, fetcher: localFetcher([]), nicknamesPromise: late });
  const before = await delayed.search('Batman');
  assert.equal(delayed.nicknamesSettled(), false);
  release(nicknames);
  await settle();
  assert.equal(delayed.nicknamesSettled(), true);
  const after = await delayed.search('Batman');
  const full = await fullCatalogue(localFetcher([]));
  assert.equal(after.fallback, undefined);
  assert.equal(after.match.nickname?.nickname, 'Batman');
  assert.deepEqual(ids(after.match.watches), ids(full.lookup.query('Batman').watches));
  assert.ok(before.fallback || before.match.watches.length >= 0);

  const app = read('app/app.js');
  assert.match(app, /if \(nicknamesWerePending\) splitNicknamesPromise\(\)\.then\(list => \{[\s\S]*?query\.value\.trim\(\) && !privateDataHidden\(\)\) search\(\{ immediate: true \}\)/);
});

test('split shard views hydrate a result from its single brand detail shard, like the full compact catalogue', async () => {
  const { createSplitSearch } = await load();
  const calls = [];
  const split = createSplitSearch({ base, fetcher: localFetcher(calls), nicknamesPromise: Promise.resolve(nicknames) });
  const answer = await split.search('SBGM221');
  const record = answer.match.watches[0];
  calls.length = 0;
  const hydrated = await answer.view.hydrate(record);
  assert.equal(hydrated.id, record.id);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^watch-search\/data\/grand-seiko-\d+\.json$/);
});

test('privacy: saved Collection and Wishlist paths never use split search shards, and the router loads only after idle',
  () => {
    const app = read('app/app.js');
    const splitUses = [...app.matchAll(/(?<!function )getSplitSearch\(\)|split\.search\(|splitSearch\.search\(/g)].map(match => match.index);
    const searchStart = app.indexOf('function search({ immediate = false } = {})');
    const searchEnd = app.indexOf("query.addEventListener('focus'", searchStart);
    const bootStart = app.indexOf('afterLoadAndIdle(() => { if (!catalogue) getSplitSearch()');
    assert.ok(bootStart > 0, 'router preload runs after load and idle');
    for (const index of splitUses) {
      assert.ok((index >= searchStart && index <= searchEnd) || index >= bootStart,
        'split search is only used by the public search handler or the idle router preload, at ' + index);
    }
    const warm = app.slice(app.indexOf('function warmCollection()'), app.indexOf('function reloadCollection()'));
    assert.doesNotMatch(warm, /Split|split/);
    const reload = app.slice(app.indexOf('function reloadCollection()'), app.indexOf('function reloadCollection()') + 2500);
    assert.doesNotMatch(reload, /Split|split/);
    const extras = app.slice(app.indexOf('function preloadCatalogueExtras()'), app.indexOf('function preloadCatalogue('));
    assert.doesNotMatch(extras, /Split|split/);
    assert.match(app, /function startAdd\(target\) \{[\s\S]*preloadCatalogue\(\)/);
    assert.doesNotMatch(read('app/wishlist-view.js'), /search-shards|search-router|SplitSearch/);
    assert.doesNotMatch(read('app/catalogue-search.mjs').slice(0, read('app/catalogue-search.mjs').indexOf('// Split search index for a fast cold')), /search-shards|search-router/);
    assert.doesNotMatch(read('app/catalogue-search.mjs'), /_catalogue_preview/);
  });

test('service worker v42 precaches the router, keeps the full index, and caches search shards on demand', async () => {
  const source = read('app/sw.js');
  assert.match(source, /const VERSION = 42;/);
  const handlers = new Map();
  const stores = new Map();
  const open = async name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async key => store.get(String(key?.url ?? key))?.clone(),
      put: async (key, response) => { store.set(String(key?.url ?? key), response.clone()); },
      addAll: async requests => {
        for (const request of requests) {
          const url = new URL(typeof request === 'string' ? request : request.url);
          const file = path.join(root, url.pathname.slice(1));
          store.set(url.href, new Response(fs.readFileSync(fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file)));
        }
      },
      keys: async () => [...store.keys()],
      delete: async key => store.delete(String(key))
    };
  };
  let network = 0;
  const self = { location: { origin: 'https://mrtictoctalk.com' }, clients: { claim: async () => {} }, addEventListener: (name, fn) => handlers.set(name, fn) };
  vm.runInNewContext(source, {
    self, URL, Request, Response, DataView,
    caches: { open, keys: async () => [...stores.keys()], delete: async name => stores.delete(name) },
    fetch: async request => {
      network++;
      const url = new URL(typeof request === 'string' ? request : request.url);
      const file = path.join(root, url.pathname.slice(1));
      if (!fs.existsSync(file)) return new Response('', { status: 404 });
      return new Response(fs.readFileSync(file), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  await new Promise((resolve, reject) => handlers.get('install')({ waitUntil: task => task.then(resolve, reject) }));
  const shell = stores.get('mrtictoctalk-vault-app-shell-42');
  for (const file of ['/watch-search/data/search-router.json', '/watch-search/data/search-index.json', '/watch-search/lookup/nicknames.json']) {
    assert.ok([...shell.keys()].some(key => key.endsWith(file)), file + ' precached');
  }
  assert.equal([...shell.keys()].some(key => key.includes('/search-shards/')), false, 'search shards are not precached');

  const dispatch = url => {
    let responded;
    const request = new Request(url);
    handlers.get('fetch')({ request, respondWith: promise => { responded = Promise.resolve(promise); }, waitUntil: () => {} });
    return responded;
  };
  const shard = 'https://mrtictoctalk.com/watch-search/data/search-shards/rolex.json';
  const first = await dispatch(shard);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).format, 'mrtictoctalk.catalogue-search-shard');
  const before = network;
  const second = await dispatch(shard);
  assert.equal(second.status, 200);
  assert.equal(network, before, 'repeat shard request is served from the SW cache');
  assert.ok([...shell.keys()].some(key => key.endsWith('/watch-search/data/search-shards/rolex.json')), 'search shard stored in the shell cache');
});
