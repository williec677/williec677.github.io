const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function extract(source, name) {
  const start = source.indexOf('async function ' + name + '(');
  assert.ok(start >= 0, name + ' is defined');
  let depth = 0;
  let started = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') { depth++; started = true; }
    else if (source[i] === '}') {
      depth--;
      if (started && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('Could not extract ' + name);
}

test('offline brand-shard failure falls back to the compact record for Quick Add and watch detail', async () => {
  const app = read('app/app.js');
  const fullRecord = extract(app, 'fullRecord');
  assert.match(app, /async function quickAddHydrated[\s\S]*await fullRecord\(record\)/);
  assert.match(app, /async function openPreviewHydrated[\s\S]*await fullRecord\(record\)/);

  const compact = {
    id: 'rolex-126610ln',
    maker: 'Rolex',
    model: 'Submariner Date',
    reference: '126610LN',
    compact: true
  };
  const catalogue = {
    hydrate: async () => { throw new Error('Failed to fetch'); }
  };
  const context = { catalogue, record: compact };
  vm.createContext(context);
  const result = await vm.runInContext(fullRecord + '\nfullRecord(record);', context);
  assert.equal(result, compact);
  assert.equal(result.maker, 'Rolex');
  assert.equal(result.model, 'Submariner Date');
  assert.equal(result.reference, '126610LN');
  assert.equal(result.id, 'rolex-126610ln');

  const { loadSearchCatalogue } = await import('../../app/catalogue-search.mjs');
  const index = JSON.parse(read('watch-search/data/index.json'));
  const searchIndex = JSON.parse(read('watch-search/data/search-index.json'));
  const fetcher = async url => {
    const href = String(url);
    if (href.includes('search-index.json')) return { ok: true, status: 200, json: async () => searchIndex };
    if (href.includes('/watch-search/data/index.json')) return { ok: true, status: 200, json: async () => index };
    if (href.includes('nicknames.json')) return { ok: true, status: 200, json: async () => [] };
    if (/\/watch-search\/data\/[a-z0-9-]+-[1-9]\d*\.json/.test(href)) throw new TypeError('Failed to fetch');
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const loaded = await loadSearchCatalogue({
    base: 'https://mrtictoctalk.com/app/app.js',
    fetcher,
    preloaded: { index: Promise.resolve(index), searchIndex: Promise.resolve({ data: searchIndex }), nicknames: Promise.resolve([]) }
  });
  const pick = loaded.lookup.query('126610LN').watches[0];
  assert.equal(pick.compact, true);
  await assert.rejects(() => loaded.hydrate(pick));
  const offline = { catalogue: loaded, record: pick };
  vm.createContext(offline);
  const fallback = await vm.runInContext(fullRecord + '\nfullRecord(record);', offline);
  assert.equal(fallback.id, pick.id);
  assert.equal(fallback.reference, pick.reference);
  assert.equal(fallback.maker, pick.maker);
  assert.equal(fallback.compact, true);
});

test('rendering saved collection cards does not fetch brand shards', () => {
  const app = read('app/app.js');
  const start = app.indexOf('function syncCollectionCards');
  const end = app.indexOf('function renderCollection');
  const renderStart = app.indexOf('function renderCollection');
  const renderEnd = app.indexOf('function render()', renderStart);
  const collection = app.slice(start, end) + app.slice(renderStart, renderEnd);
  assert.doesNotMatch(collection, /hydrate|watch-search\/data\//);
  const preloadStart = app.indexOf('function preloadCatalogue');
  const preloadEnd = app.indexOf('function savedWishlistSafe');
  const preload = app.slice(preloadStart, preloadEnd);
  assert.doesNotMatch(preload, /hydrateRecords\(targets\)/);
  assert.doesNotMatch(preload, /brands the owner has/);
});

test('vault lock and permanent erase clear cached collection cards and the watches list', () => {
  const app = read('app/app.js');
  const erase = read('app/erase.js');
  assert.match(app, /function clearCollectionCardCache\(\) \{[\s\S]*collectionCards\.clear\(\)/);
  assert.match(app, /function clearCollectionCardCache\(\) \{[\s\S]*byId\('watches'\)\?\.replaceChildren\(\)/);
  assert.match(app, /subscribeVaultLock\(lockState => \{ if \(lockState\?\.locked\) clearCollectionCardCache\(\); \}\)/);
  assert.match(app, /window\.addEventListener\('vault-erased', \(\) => clearCollectionCardCache\(\)\)/);
  assert.match(erase, /window\.dispatchEvent\(new Event\('vault-erased'\)\)/);
  const eraseDispatch = erase.indexOf("vault-erased");
  const reload = erase.indexOf('location.replace(location.pathname)');
  assert.ok(eraseDispatch >= 0 && eraseDispatch < reload, 'erase clears collection DOM before reload');
});

test('older in-flight search and hydration cannot overwrite a newer query', () => {
  const app = read('app/app.js');
  assert.match(app, /const request = \+\+searchRequest;/);
  assert.match(app, /if \(request !== searchRequest\) return;/);
  assert.match(app, /const request = searchRequest;[\s\S]*if \(request !== searchRequest \|\|/);
});
