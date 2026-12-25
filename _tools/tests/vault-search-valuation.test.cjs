// Collector's Vault: compact search index loading, fast lookup, loading/Retry UI hooks, and valuation clarity labels.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const dataDir = path.join(root, 'watch-search/data');

// Minimal DOM so the safe-DOM renderer can run in Node. innerHTML throws, proving it is never used.
class FakeNode {
  constructor(tag) {
    this.tagName = tag; this.children = []; this.attributes = {}; this.dataset = {}; this.className = ''; this._text = '';
  }
  set innerHTML(_) { throw new Error('innerHTML must not be used'); }
  get innerHTML() { return this.children.map(child => typeof child === 'string' ? child : child.outerHTML).join(''); }
  get outerHTML() {
    const attrs = Object.entries(this.attributes).map(([k, v]) => ' ' + k + '="' + v + '"').join('');
    return '<' + this.tagName + attrs + '>' + this.innerHTML + '</' + this.tagName + '>';
  }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
  get childElementCount() { return this.children.filter(child => typeof child !== 'string').length; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
}
globalThis.document = { createElement: tag => new FakeNode(tag) };
const all = (node, predicate, out = []) => {
  for (const child of node.children) if (typeof child !== 'string') { if (predicate(child)) out.push(child); all(child, predicate, out); }
  return out;
};

function shards() {
  const index = JSON.parse(read('watch-search/data/index.json'));
  const records = [];
  for (const brand of index.brands) for (const file of brand.files) records.push(...JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8')));
  return { index, records };
}

// Same columnar, dictionary-encoded layout as the catalogue compact search index (format mrtictoctalk.catalogue-search-index v1).
function compactIndex({ index, records }) {
  const slugOf = file => /^([a-z0-9]+(?:-[a-z0-9]+)*)-[1-9]\d*\.json$/.exec(file)[1];
  const brands = [...new Map(index.brands.map(b => [slugOf(b.files[0]), b.name])).entries()]
    .map(([slug, name]) => ({ name, slug })).sort((a, b) => a.slug < b.slug ? -1 : 1);
  const brandIndex = new Map(brands.map((b, i) => [b.slug, i]));
  const shardOfId = new Map();
  for (const brand of index.brands) for (const file of brand.files) for (const r of JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'))) shardOfId.set(r.id, file);
  const rows = [...records].sort((a, b) => a.id < b.id ? -1 : 1);
  const dict = values => {
    const d = [...new Set(values.map(String))].sort();
    const pos = new Map(d.map((v, i) => [v, i]));
    return d.length < values.length * 0.6 ? { d, i: values.map(v => pos.get(String(v))) } : values;
  };
  const fields = ['id', 'model', 'reference', 'collection', 'dial', 'bezel', 'metal', 'bracelet', 'case_size_mm'];
  const columns = { b: rows.map(r => brandIndex.get(slugOf(shardOfId.get(r.id)))), f: dict(rows.map(r => shardOfId.get(r.id))) };
  for (const field of fields) columns[field] = dict(rows.map(r => r[field] ?? ''));
  return { format: 'mrtictoctalk.catalogue-search-index', version: 1, count: rows.length, fields, brands,
    shards: [...new Set(shardOfId.values())].sort(), columns };
}

function mockFetch({ searchIndex = 'ok', fail = false } = {}) {
  const calls = [];
  const fetcher = async url => {
    const u = new URL(url);
    const rel = u.pathname.slice(u.pathname.indexOf('/watch-search/') + 1);
    calls.push(rel);
    if (fail) throw new TypeError('Failed to fetch');
    if (rel === 'watch-search/data/search-index.json') {
      if (searchIndex === 'missing') return { ok: false, status: 404, json: async () => ({}) };
      const data = searchIndex === 'array'
        ? shards().records.map(r => ({ ...r, shard: undefined })).map(({ source_url, checked_on, ...rest }) => rest)
        : searchIndex;
      return { ok: true, status: 200, json: async () => data };
    }
    try {
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      return { ok: true, status: 200, json: async () => JSON.parse(text) };
    } catch { return { ok: false, status: 404, json: async () => ({}) }; }
  };
  return { fetcher, calls };
}

const quantile = (values, q) => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const stats = values => ({ median: quantile(values, 0.5), p95: quantile(values, 0.95), max: Math.max(...values) });
const fmt = s => 'median ' + s.median.toFixed(2) + ' ms, p95 ' + s.p95.toFixed(2) + ' ms, max ' + s.max.toFixed(2) + ' ms';

test('compact columnar search index loads first and decodes every catalogue record', async () => {
  const catalogue = shards();
  const { fetcher, calls } = mockFetch({ searchIndex: compactIndex(catalogue) });
  const original = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    const { loadSearchCatalogue } = await import('../../app/catalogue-search.mjs');
    const started = performance.now();
    const loaded = await loadSearchCatalogue({ base: 'https://mrtictoctalk.com/app/app.js', fetcher });
    const loadMs = performance.now() - started;
    assert.equal(loaded.compact, true);
    assert.equal(loaded.records.length, catalogue.index.count);
    assert.ok(calls.includes('watch-search/data/search-index.json'));
    const shardCalls = calls.filter(c => /data\/[a-z0-9-]+-[1-9]\d*\.json$/.test(c));
    assert.equal(shardCalls.length, 0, 'no brand shard is fetched for search: ' + shardCalls.join(', '));
    console.log('compact load + index build: ' + loadMs.toFixed(0) + ' ms for ' + loaded.records.length + ' watches; requests: ' + calls.join(', '));

    const exact = ['126600', '126610LN', '310.30.42.50.01.001', 'M126610LN-0001'.replace(/^M/, '')];
    const words = ['Sea-Dweller', 'Rolex Submariner', 'submariner', 'omega speedmaster', 'tudor black bay', 'batman'];
    const time = list => list.flatMap(q => Array.from({ length: 20 }, () => { const t = performance.now(); loaded.lookup.query(q); return performance.now() - t; }));
    const exactStats = stats(time(exact));
    const wordStats = stats(time(words));
    console.log('exact reference lookup (' + exact.length * 20 + ' runs): ' + fmt(exactStats));
    console.log('brand/model lookup (' + words.length * 20 + ' runs): ' + fmt(wordStats));
    assert.ok(exactStats.p95 < 100, 'exact reference p95 ' + exactStats.p95);
    assert.ok(wordStats.p95 < 150, 'brand/model p95 ' + wordStats.p95);
    assert.equal(loaded.lookup.query('Sea-Dweller').watches.length, 2);

    // Selecting a watch fetches only its own brand shard, then serves repeats from memory.
    const before = calls.length;
    const pick = loaded.lookup.query('126600').watches[0];
    assert.equal(pick.compact, true);
    const full = await loaded.hydrate(pick);
    assert.equal(full.id, pick.id);
    assert.ok(full.product_code && full.source_url);
    const fetched = calls.slice(before);
    assert.equal(fetched.length, 1, fetched.join(', '));
    assert.match(fetched[0], /^watch-search\/data\/rolex-/);
    await loaded.hydrate(pick);
    assert.equal(calls.length, before + 1, 'repeat lookup is served from memory');
    // Maker codes that differ from the reference resolve once that brand shard is loaded.
    assert.equal(loaded.lookup.query('M126610LN-0001').watches.length >= 1, true);
  } finally { globalThis.fetch = original; }
});

test('array-of-objects search index format is accepted', async () => {
  const catalogue = shards();
  const { fetcher } = mockFetch({ searchIndex: 'array' });
  const original = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    const { loadSearchCatalogue } = await import('../../app/catalogue-search.mjs');
    const loaded = await loadSearchCatalogue({ base: 'https://mrtictoctalk.com/app/app.js', fetcher });
    assert.equal(loaded.compact, true);
    assert.equal(loaded.records.length, catalogue.index.count);
    assert.equal(loaded.lookup.query('Sea-Dweller').watches.length, 2);
  } finally { globalThis.fetch = original; }
});

test('falls back to the full catalogue when search-index.json is not published (404)', async () => {
  const catalogue = shards();
  const { fetcher, calls } = mockFetch({ searchIndex: 'missing' });
  const original = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    const { loadSearchCatalogue } = await import('../../app/catalogue-search.mjs');
    const loaded = await loadSearchCatalogue({ base: 'https://mrtictoctalk.com/app/app.js', fetcher });
    assert.equal(loaded.compact, false);
    assert.equal(loaded.records.length, catalogue.index.count);
    assert.equal(loaded.lookup.query('Sea-Dweller').watches.length, 2);
    assert.equal(loaded.lookup.query('M126610LN-0001').watches.length >= 1, true);
    const exactStats = stats(Array.from({ length: 50 }, () => { const t = performance.now(); loaded.lookup.query('126600'); return performance.now() - t; }));
    console.log('fallback exact reference lookup: ' + fmt(exactStats));
    assert.ok(exactStats.p95 < 100);
    assert.equal(await loaded.hydrate(loaded.records[0]), loaded.records[0]);
    assert.ok(calls.includes('watch-search/data/search-index.json'));
  } finally { globalThis.fetch = original; }
});

test('a network failure rejects so the app can show the Retry button', async () => {
  const { fetcher } = mockFetch({ fail: true });
  const original = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    const { loadSearchCatalogue } = await import('../../app/catalogue-search.mjs');
    await assert.rejects(loadSearchCatalogue({ base: 'https://mrtictoctalk.com/app/app.js', fetcher }));
  } finally { globalThis.fetch = original; }
});

test('fast lookup matches the existing lookup engine on result sets', async () => {
  const catalogue = shards();
  const nicknames = JSON.parse(read('watch-search/lookup/nicknames.json'));
  const { createLookup } = await import('../../watch-search/lookup.js');
  const { createFastLookup, decodeSearchIndex } = await import('../../app/catalogue-search.mjs');
  const old = createLookup(catalogue.records, nicknames);
  const fastFull = createFastLookup(catalogue.records, nicknames);
  const compact = decodeSearchIndex(compactIndex(catalogue), catalogue.index);
  const fastCompact = createFastLookup(compact.records, nicknames);
  const queries = ['126600', '126610LN', 'Sea-Dweller', 'Rolex Submariner', 'submariner', 'batman', 'rolex', 'omega speedmaster',
    'speedmaster profesional', 'gmt 2', '310.30', 'tudor black bay', 'seiko 5', '41mm', '39.3', 'panda', 'cartier tank',
    'datejust 36', 'omega', 'sub', 'black bay 58', 'rolex batman', 'daytona panda', 'nomos 701.1', 'xyzzy'];
  for (const q of queries) {
    const a = old.query(q).watches.map(r => r.id).sort();
    assert.deepEqual(fastFull.query(q).watches.map(r => r.id).sort(), a, 'full records: ' + q);
    assert.deepEqual(fastCompact.query(q).watches.map(r => r.id).sort(), a, 'compact records: ' + q);
  }
});

test('Add tab shows an accessible loading state and a Retry button, and hydrates on selection', () => {
  const app = read('app/app.js');
  assert.match(app, /Loading watch catalogue…/);
  assert.match(app, /catalogueSpinner\.setAttribute\('aria-hidden', 'true'\)/);
  assert.match(app, /byId\('results'\)\.setAttribute\('aria-busy', 'true'\)/);
  assert.match(app, /const catalogueRetry = button\('Retry'/);
  assert.match(app, /function showCatalogueError\(\)[\s\S]*catalogueRetry\.hidden = false/);
  assert.match(app, /openPreviewHydrated\(record\)/);
  assert.match(app, /quickAddHydrated\(record, item, destination, quick\)/);
  assert.match(read('app/app.css'), /\.catalogue-spinner/);
  assert.match(read('app/sw.js'), /'\/app\/catalogue-search\.mjs'/);
});

test('valuation panel labels all six categories with dates, sources and warnings, without innerHTML', async () => {
  const { renderPricePanel, VALUATION_CATEGORIES, valueCategory, observationWarnings } = await import('../../app/prices.mjs');
  assert.deepEqual(Object.values(VALUATION_CATEGORIES), ['Official Retail (MSRP)', 'Owner Purchase Price', 'Personal Estimate',
    'Dealer Asking Price', 'Verified Completed Sale', 'Market Estimate']);
  const now = new Date('2026-12-24T12:00:00Z');
  const watch = { catalogue_id: 'rolex-m126600-0002', reference: '126600', purchase: 1250000, purchase_date: '2024-05-01', estimate: 1300000 };
  const groups = [
    { id: watch.catalogue_id, reference: '126600', price_type: 'msrp', count: 1, price_usd: 14250, condition: 'unworn',
      observed_date: '2026-12-01', source_name: 'Rolex US', source_url: 'https://www.rolex.com/', sources: [] },
    { id: watch.catalogue_id, reference: '126600', price_type: 'listing', count: 4, median: 1500000, low: 1400000, high: 1600000,
      condition: 'preowned', observed_date: '2026-06-01', source_name: '<img src=x onerror=alert(1)>', source_url: 'javascript:alert(1)', sources: [] },
    { id: 'other-variant', reference: '126610LN', price_type: 'sold', count: 3, median: 1450000, low: 1400000, high: 1500000,
      condition: 'preowned', observed_date: '2026-12-10', source_name: 'Auction', source_url: 'https://www.phillips.com/', currency: 'EUR', sources: [] },
    { id: watch.catalogue_id, reference: '126600', price_type: 'market', count: 1, price_usd: 14800, condition: 'unworn',
      observed_date: '2026-12-20', source_name: 'Market', source_url: 'https://example.com/', sources: [] }
  ];
  const panel = renderPricePanel({ groups }, 'h2', watch, { now });
  const text = panel.textContent;
  for (const label of Object.values(VALUATION_CATEGORIES)) assert.ok(text.includes(label), label);
  assert.ok(text.includes('$12,500'), 'owner purchase price amount');
  assert.ok(text.includes('$13,000'), 'personal estimate amount');
  assert.ok(text.includes('$14,250'), 'official retail amount');
  assert.match(text, /Observed: /);
  assert.match(text, /Dec 1, 2026/);
  assert.match(text, /Source: Rolex US/);
  assert.match(text, /Stale price: observed 206 days ago/);
  assert.match(text, /Currency mismatch: recorded in EUR/);
  assert.match(text, /Reference mismatch: this price is for 126610LN/);
  assert.match(text, /Reference mismatch/);
  assert.match(text, /Median of dealer asking prices/);
  // Untrusted source text stays text; unsafe URLs never become links.
  assert.equal(all(panel, n => n.tagName === 'img').length, 0);
  assert.ok(text.includes('<img src=x onerror=alert(1)>'));
  for (const link of all(panel, n => n.tagName === 'a')) assert.doesNotMatch(link.attributes.href ?? '', /^javascript:/i);
  assert.equal(observationWarnings({ observed_date: '2026-12-01' }, {}, now).length, 0);
  assert.equal(valueCategory('Purchase price'), 'Owner Purchase Price');
  assert.equal(valueCategory('Personal estimate'), 'Personal Estimate');
  assert.equal(valueCategory('Official MSRP'), 'Official Retail (MSRP)');

  const empty = renderPricePanel(null, 'h2', {}, { now });
  assert.match(empty.textContent, /No verified prices yet/);
  assert.match(empty.textContent, /Dealer Asking Price/);

  const app = read('app/app.js');
  assert.doesNotMatch(app, /innerHTML/);
  assert.match(app, /renderPricePanel\(summary, 'h2', watch \?\? \{\}\)/);
  assert.doesNotMatch(read('app/prices.mjs').split('export function renderPricePanel')[1], /\.innerHTML/);
});

// Exact schema published by the catalogue compact search-index PR: columns.id uses id_rule
// (0 = <brand slug>-<reference slug>, otherwise <brand slug>-<columns.id>), dictionary encoded.
function pr179Index(catalogue) {
  const base = compactIndex(catalogue);
  const slugOf = file => /^([a-z0-9]+(?:-[a-z0-9]+)*)-[1-9]\d*\.json$/.exec(file)[1];
  const col = value => Array.isArray(value) ? value : value.i.map(i => value.d[i]);
  const ids = col(base.columns.id), refs = col(base.columns.reference), files = col(base.columns.f);
  const suffix = ref => String(ref).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const encodedIds = ids.map((id, i) => {
    const slug = slugOf(files[i]);
    const rest = id.startsWith(slug + '-') ? id.slice(slug.length + 1) : id;
    return rest === suffix(refs[i]) ? 0 : rest;
  });
  const d = [...new Set(encodedIds.map(String))].sort();
  const pos = new Map(d.map((v, i) => [v, i]));
  return { ...base, id_rule: 'columns.id 0 means <brand slug>-<reference lowercased, non-alphanumerics as ->; otherwise <brand slug>-<columns.id>',
    columns: { ...base.columns, id: { d, i: encodedIds.map(v => pos.get(String(v))) } } };
}

test('decodes the catalogue compact search index schema (id_rule) to the exact catalogue ids and shards', async () => {
  const catalogue = shards();
  const { decodeSearchIndex } = await import('../../app/catalogue-search.mjs');
  const { records, shardOf } = decodeSearchIndex(pr179Index(catalogue), catalogue.index);
  const real = new Map();
  for (const brand of catalogue.index.brands) for (const file of brand.files) {
    for (const record of JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'))) real.set(record.id, { record, file });
  }
  assert.equal(records.length, real.size);
  for (const record of records) {
    const expected = real.get(record.id);
    assert.ok(expected, 'decoded id exists in the catalogue: ' + record.id);
    assert.equal(shardOf.get(record.id), expected.file, record.id + ' shard');
    assert.equal(record.reference, expected.record.reference);
    assert.equal(record.maker, expected.record.maker);
  }
  const published = path.join(dataDir, 'search-index.json');
  if (fs.existsSync(published)) {
    const decoded = decodeSearchIndex(JSON.parse(fs.readFileSync(published, 'utf8')), catalogue.index);
    assert.equal(decoded.records.length, real.size);
    for (const record of decoded.records) assert.ok(real.has(record.id), record.id);
  }
  const { fetcher, calls } = mockFetch({ searchIndex: pr179Index(catalogue) });
  const original = globalThis.fetch;
  globalThis.fetch = fetcher;
  try {
    const { loadSearchCatalogue } = await import('../../app/catalogue-search.mjs');
    const loaded = await loadSearchCatalogue({ base: 'https://mrtictoctalk.com/app/app.js', fetcher });
    assert.equal(loaded.compact, true);
    const sea = loaded.lookup.query('Sea-Dweller').watches;
    assert.equal(sea.length, 2);
    const before = calls.length;
    await loaded.hydrate(sea[0]);
    assert.equal(calls.length, before + 1);
  } finally { globalThis.fetch = original; }
});

test('large collections do not eager-fetch owned brand shards, and collection filters reuse cards', () => {
  const app = read('app/app.js');
  assert.doesNotMatch(app, /load only the brands the owner has/);
  assert.doesNotMatch(app, /hydrateRecords\(targets\)/);
  assert.match(app, /function syncCollectionCards/);
  assert.match(app, /collectionCards/);
  assert.match(app, /if \(immediate \|\| catalogue\) runSearch\(\)/);
});

test('service worker v36 precaches the compact search index and not legacy brand shards', async () => {
  const source = read('app/sw.js');
  assert.match(source, /const VERSION = 36;/);
  assert.match(source, /search-index\.json/);
  assert.doesNotMatch(source, /files\.map\(file => '\/watch-search\/data\/' \+ file\)/);
});
