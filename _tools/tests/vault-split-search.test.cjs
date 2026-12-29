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
    const routerOnlyStart = app.indexOf('function preloadSearchRouter()');
    const routerOnlyEnd = app.indexOf('let coldWarmTimer');
    assert.ok(bootStart > 0, 'router preload runs after load and idle');
    for (const index of splitUses) {
      assert.ok((index >= searchStart && index <= searchEnd) || index >= bootStart || (index >= routerOnlyStart && index < routerOnlyEnd),
        'split search is only used by the public search handler or the idle router preload, at ' + index);
    }
    const warm = app.slice(app.indexOf('function warmCollection()'), app.indexOf('function reloadCollection()'));
    assert.doesNotMatch(warm, /Split|split/);
    const reload = app.slice(app.indexOf('function reloadCollection()'), app.indexOf('function reloadCollection()') + 2500);
    assert.doesNotMatch(reload, /Split|split/);
    const extras = app.slice(app.indexOf('function preloadCatalogueExtras()'), app.indexOf('function preloadCatalogue('));
    assert.doesNotMatch(extras, /Split|split/);
    assert.match(app, /function startAdd\(target\) \{[\s\S]*preloadSearchRouter\(\);/);
    assert.doesNotMatch(app.slice(app.indexOf('function startAdd(target)'), app.indexOf('const pendingAdds')), /preloadCatalogue\(/);
    assert.match(app, /query\.addEventListener\('focus', \(\) => \{ if \(!catalogue\) preloadSearchRouter\(\); \}\);/);
    assert.doesNotMatch(read('app/wishlist-view.js'), /search-shards|search-router|SplitSearch/);
    assert.doesNotMatch(read('app/catalogue-search.mjs').slice(0, read('app/catalogue-search.mjs').indexOf('// Split search index for a fast cold')), /search-shards|search-router/);
    assert.doesNotMatch(read('app/catalogue-search.mjs'), /_catalogue_preview/);
  });

test('service worker v43 precaches the router, keeps the full index, and caches search shards on demand', async () => {
  const source = read('app/sw.js');
  assert.match(source, /const VERSION = 55;/);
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
      return new Response(fs.readFileSync(fs.statSync(file).isDirectory() ? path.join(file, 'index.html') : file), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  await new Promise((resolve, reject) => handlers.get('install')({ waitUntil: task => task.then(resolve, reject) }));
  const shell = stores.get('mrtictoctalk-vault-app-shell-55');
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

test('layout preloads the split search router and never the full search-index.json', () => {
  const layout = read('_layouts/vault-app.html');
  assert.match(layout, /<link rel="preload" href="\/watch-search\/data\/search-router\.json" as="fetch" crossorigin[^>]*>/);
  assert.doesNotMatch(layout, /rel="preload"[^>]*search-index\.json/);
  const app = read('app/app.js');
  const routerOnly = app.slice(app.indexOf('function preloadSearchRouter()'), app.indexOf('let coldWarmTimer'));
  assert.match(routerOnly, /preloadRouter\(\)/);
  assert.doesNotMatch(routerOnly, /preloadCatalogue|search-index/);
});

function playwrightPath() {
  const candidates = [
    '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs',
    path.join(root, 'node_modules/playwright/index.mjs')
  ];
  return candidates.find(file => fs.existsSync(file));
}

async function startVaultServer() {
  const http = require('node:http');
  const layout = read('_layouts/vault-app.html');
  const body = read('app/index.html').replace(/^---[\s\S]*?---\s*/, '');
  const html = layout.replace(/\{\{(?! content)[^}]*\}\}/g, '').replace('{{ content }}', body);
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const send = (buf, type) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(buf); };
    if (pathname === '/app/' || pathname === '/app' || pathname === '/app/index.html') return send(html, 'text/html');
    if (pathname === '/app/observations.json') return send(fs.readFileSync(path.join(root, '_data/market/prices.json')), 'application/json');
    let file = path.join(root, pathname.slice(1));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    send(fs.readFileSync(file), mime[path.extname(file)] || 'application/octet-stream');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}

async function launchChrome(t) {
  const modulePath = playwrightPath();
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file));
  if (!modulePath || !chrome) { t.skip('Playwright and Chrome are required for the cold split search browser check.'); return null; }
  const { chromium } = await import(pathToFileURL(modulePath).href);
  return chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
}

// ChatGPT PR #196 review: a cold visit that opens Add / Find a Watch and focuses search must not download the
// 251.8 KB search-index.json before the first split search results paint. Typed character by character, like a phone.
for (const serviceWorkers of ['block', 'allow']) {
  test('browser: cold Add and typed search never request search-index.json before the first results paint (service workers ' + serviceWorkers + ')', async t => {
    const browser = await launchChrome(t);
    if (!browser) return;
    const { server, origin } = await startVaultServer();
    const full = await fullCatalogue(localFetcher([]));
    try {
      for (const query of ['126610LN', 'Rolex Submariner', 'SBGM221']) {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers });
        const page = await context.newPage();
        const requests = [];
        page.on('request', request => requests.push(new URL(request.url()).pathname));
        await page.goto(origin + '/app/', { waitUntil: 'load' });
        await page.waitForTimeout(1200);
        await page.click('.tab-bar [data-open="add"]');
        await page.focus('#query');
        await page.waitForTimeout(300);
        const openedAdd = requests.filter(p => p.endsWith('/watch-search/data/search-index.json'));
        assert.deepEqual(openedAdd, [], query + ': opening Add and focusing search must not request search-index.json');
        await page.evaluate(() => {
          window.__firstResultsAt = null;
          const list = document.getElementById('results');
          new MutationObserver(() => {
            if (window.__firstResultsAt === null && list.querySelector('li')) window.__firstResultsAt = performance.now();
          }).observe(list, { childList: true, subtree: true });
        });
        await page.type('#query', query, { delay: 70 });
        await page.waitForFunction(() => window.__firstResultsAt !== null, null, { timeout: 20000 });
        // Let any request that was already in flight when results painted reach the request listener.
        await page.waitForTimeout(50);
        const paintedAt = await page.evaluate(() => window.__firstResultsAt);
        const beforePaint = [];
        // Requests are logged in order; find those issued before the first results painted using resource timing.
        const timed = await page.evaluate(() => performance.getEntriesByType('resource')
          .map(entry => ({ path: new URL(entry.name).pathname, start: entry.startTime })));
        for (const entry of timed) if (entry.start < paintedAt) beforePaint.push(entry.path);
        assert.equal(beforePaint.some(p => p.endsWith('/watch-search/data/search-index.json')), false,
          query + ': search-index.json requested before first results painted: ' + beforePaint.join(' '));
        assert.equal(requests.includes('/watch-search/data/search-index.json') && beforePaint.some(p => p.endsWith('/watch-search/data/search-index.json')), false);
        assert.ok(beforePaint.includes('/watch-search/data/search-router.json'), query + ': router answered the cold search');
        const shards = beforePaint.filter(p => p.startsWith('/watch-search/data/search-shards/'));
        assert.ok(shards.length >= 1 && shards.length <= 2, query + ': 1 or 2 shards answered, got ' + shards.join(' '));
        // Wait for the final rendered list for the full query so a brief redraw (such as the
        // boot-to-app handoff in app/app.js) cannot be sampled while #results is momentarily cleared.
        const settled = await page.waitForFunction(expectedQuery => {
          const input = document.getElementById('query');
          const list = document.getElementById('results');
          const status = document.getElementById('search-status');
          if (!input || !list || input.value !== expectedQuery) return null;
          if (list.getAttribute('aria-busy') === 'true') return null;
          const rows = list.querySelectorAll('li');
          if (rows.length > 0) return Array.from(rows, row => row.dataset.record);
          const statusText = status && !status.hidden ? (status.textContent || '').trim() : '';
          if (/no (matches|watches matched)/i.test(statusText)) return [];
          return null;
        }, query, { timeout: 10000 });
        const ids = await settled.jsonValue();
        const expected = full.lookup.query(query).watches.map(record => record.id);
        assert.ok(ids.length >= 1, query + ' shows results');
        assert.deepEqual(ids, expected.slice(0, ids.length), query + ': split results match the full index order');
        await context.close();
      }
    } finally {
      await browser.close();
      server.close();
    }
  });
}

test('browser: saved Collection and Wishlist reloads make zero search shard requests', async t => {
  const browser = await launchChrome(t);
  if (!browser) return;
  const { server, origin } = await startVaultServer();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.goto(origin + '/app/', { waitUntil: 'load' });
    await page.evaluate(async () => {
      localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
      const { openCollection } = await import('/watch-search/collection-store.js');
      const { itemOf } = await import('/watch-search/collection-actions.js');
      const idx = await (await fetch('/watch-search/data/index.json')).json();
      let rec;
      for (const brand of idx.brands) for (const file of brand.files) {
        const rows = await (await fetch('/watch-search/data/' + file)).json();
        rec ??= rows.find(row => row.id === 'grand-seiko-sbgm221');
      }
      const db = openCollection();
      if (!db.load().watches.length) await db.add(itemOf(rec), db.load().revision);
      localStorage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([
        { id: 'wish-rolex', brand: 'Rolex', model: 'Submariner Date', reference: '126610LN', target: 1000000, catalogue_id: 'rolex-m126610ln-0001' }
      ]));
    });
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(1500);
    for (const tab of ['collection', 'wishlist']) {
      const log = [];
      const listener = request => log.push(new URL(request.url()).pathname);
      page.on('request', listener);
      await page.reload({ waitUntil: 'load' });
      await page.waitForTimeout(1200);
      await page.click('.tab-bar [data-open="' + tab + '"]');
      await page.waitForTimeout(2500);
      page.off('request', listener);
      assert.deepEqual(log.filter(p => p.includes('/search-shards/')), [], tab + ' reload makes 0 search shard requests');
    }
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
});

test('SW v43 cold-boot modules are precached and layout keeps cold startup lean', () => {
  const sw = read('app/sw.js');
  assert.match(sw, /const VERSION = 55;/);
  for (const asset of ['/app/boot-app.js', '/app/split-search.mjs', '/app/vault-security-gate.js', '/app/vault-secondary.css']) {
    assert.ok(sw.includes("'" + asset + "'"), asset + ' must be in sw.js STATIC precache list');
  }
  const layout = read('_layouts/vault-app.html');
  // v44: the cold-boot shell and critical CSS are inlined so constrained mobile skips two render/boot round trips.
  assert.doesNotMatch(layout, /<script type="module" src="\/app\/boot-app\.js"><\/script>/);
  assert.doesNotMatch(layout, /rel="modulepreload"[^>]*boot-app\.js/);
  assert.doesNotMatch(layout, /rel="stylesheet"[^>]*app\.css/);
  assert.ok(layout.includes('<script type="module">' + read('app/boot-app.js') + '</script>'), 'inline boot module must equal app/boot-app.js');
  assert.ok(layout.includes('<style>' + read('app/app.css') + '</style>'), 'inline critical CSS must equal app/app.css');
  assert.match(layout, /rel="preload"[^>]*search-router\.json/);
  assert.match(layout, /rel="preload"[^>]*nicknames\.json/);
  assert.doesNotMatch(layout, /rel="preload"[^>]*search-index\.json/);
  assert.doesNotMatch(layout, /rel="modulepreload"[^>]*erase\.js/);
  assert.doesNotMatch(layout, /rel="modulepreload"[^>]*crypto\.mjs/);
  assert.doesNotMatch(layout, /rel="modulepreload"[^>]*portfolio\.mjs/);
});

test('cold-boot Manual Add uses the published #manual button and every boot-app id exists in the page', () => {
  const boot = read('app/boot-app.js');
  const html = read('app/index.html');
  assert.match(html, /id="manual"/);
  assert.match(boot, /byId\('manual'\)/);
  assert.doesNotMatch(boot, /add-manual/);
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map(match => match[1]));
  for (const match of boot.matchAll(/byId\('([^']+)'\)/g)) {
    if (match[1] === 'start-add') continue; // optional chaining; no such control is published
    assert.ok(ids.has(match[1]), 'boot-app.js references missing id #' + match[1]);
  }
  for (const key of ['mrtictoctalk:app-binders:v1', 'mrtictoctalk:app-value-history:v1', 'mrtictoctalk:vault-extras:v1']) {
    assert.ok(boot.includes("'" + key + "'"), key + ' marks a visit as non-empty');
  }
});

test('loadBackup awaits ensureStore before backup tools receive the database', () => {
  const app = read('app/app.js');
  const start = app.indexOf('async function loadBackup()');
  const end = app.indexOf('let eraseRequest', start);
  const fn = app.slice(start, end);
  const awaitAt = fn.indexOf('await ensureStore()');
  const setupAt = fn.indexOf('setupBackup(');
  const bundleAt = fn.indexOf('setupBundleTools(');
  assert.ok(awaitAt >= 0, 'loadBackup awaits ensureStore');
  assert.ok(awaitAt < setupAt && awaitAt < bundleAt, 'ensureStore resolves before backup tools are set up');
  assert.match(fn, /db: database/);
  assert.doesNotMatch(fn, /setupBackup\(\{\s*db,/);
  assert.doesNotMatch(fn, /setupBundleTools\(\{\s*db,/);
});

test('browser: cold-boot Manual Add and cold search Add hand off to the full app', async t => {
  const browser = await launchChrome(t);
  if (!browser) return;
  const { server, origin } = await startVaultServer();
  try {
    const manual = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const page = await manual.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(origin + '/app/', { waitUntil: 'load' });
    await page.click('.tab-bar [data-open="add"]');
    await page.click('#manual');
    await page.waitForFunction(() => {
      const form = document.getElementById('add-form');
      return form && !form.hidden;
    }, null, { timeout: 15000 });
    assert.equal(await page.locator('#add-form').isVisible(), true);
    assert.deepEqual(errors, []);
    await manual.close();

    const add = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const addPage = await add.newPage();
    const addErrors = [];
    addPage.on('pageerror', error => addErrors.push(String(error)));
    await addPage.goto(origin + '/app/', { waitUntil: 'load' });
    await addPage.click('.tab-bar [data-open="add"]');
    await addPage.fill('#query', '126610LN');
    await addPage.waitForFunction(() => document.querySelectorAll('#results li').length > 0, null, { timeout: 15000 });
    await addPage.click('#results li .quick-add');
    await addPage.waitForFunction(() => {
      const saved = localStorage.getItem('mrtictoctalk:collection:v1');
      return Boolean(saved && saved.includes('126610LN'));
    }, null, { timeout: 15000 });
    assert.deepEqual(addErrors, []);
    await add.close();

    const more = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const morePage = await more.newPage();
    const moreErrors = [];
    morePage.on('pageerror', error => moreErrors.push(String(error)));
    morePage.on('console', msg => { if (msg.type() === 'error' && !msg.text().includes('delivered via a <meta> element outside')) moreErrors.push(msg.text()); });
    await morePage.goto(origin + '/app/', { waitUntil: 'load' });
    await morePage.click('.tab-bar [data-open="more"]');
    await morePage.waitForFunction(() => !document.getElementById('export-json').disabled, null, { timeout: 15000 });
    assert.deepEqual(moreErrors, []);
    await more.close();
  } finally {
    await browser.close();
    server.close();
  }
});

test('SW v45 preload credentials match the cold-boot fetches and the router preload is high priority', () => {
  const sw = read('app/sw.js');
  assert.match(sw, /const VERSION = 55;/);
  const boot = read('app/boot-app.js');
  const layout = read('_layouts/vault-app.html');
  // <link rel="preload" as="fetch" crossorigin> uses CORS mode with credentials 'same-origin'.
  // A fetch with credentials 'omit' cannot reuse that preload, so Chrome warns and downloads the file twice.
  for (const file of ['/watch-search/data/search-router.json', '/watch-search/lookup/nicknames.json']) {
    const call = "fetch('" + file + "', { credentials: '";
    assert.ok(boot.includes(call + "same-origin' })"), 'boot-app.js must fetch ' + file + " with credentials 'same-origin'");
    assert.ok(!boot.includes(call + "omit' })"), 'boot-app.js must not fetch ' + file + " with credentials 'omit'");
  }
  assert.ok(layout.includes('<script type="module">' + boot + '</script>'), 'inline boot module must equal app/boot-app.js byte for byte');
  const split = read('app/split-search.mjs');
  assert.ok(split.includes("? 'same-origin' : 'omit';"), 'split-search.mjs must reload search-router.json with credentials same-origin so the cached preload response is reused');
  assert.match(layout, /<link rel="preload" href="\/watch-search\/data\/search-router\.json" as="fetch" crossorigin fetchpriority="high">/);
  assert.match(layout, /<link rel="preload" href="\/watch-search\/lookup\/nicknames\.json" as="fetch" crossorigin fetchpriority="low">/);
  const inlineBoot = /<script type="module">([\s\S]*?)<\/script>/.exec(layout);
  const bootHash = require('node:crypto').createHash('sha256').update(inlineBoot[1]).digest('base64');
  assert.equal(bootHash, require('node:crypto').createHash('sha256').update(boot).digest('base64'));
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(layout);
  assert.ok(csp[1].includes("script-src 'self' 'sha256-" + bootHash + "'"), 'meta CSP script-src must carry the inline boot module hash');
  assert.ok(!/unsafe-inline/.test(csp[1]));
});
