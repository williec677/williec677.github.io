// Tests for the split catalogue search index: watch-search/data/search-router.json plus
// watch-search/data/search-shards/<brand-slug>.json, built by tools/build-split-search-index.mjs.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  ROUTER_FORMAT, SHARD_FORMAT, ROUTER_PATH, SHARD_DIR, buildSplitSearchIndex, splitOutputs, createRouter, decodeShard, decodeFrontCoded
} from './tools/build-split-search-index.mjs';
import { buildSearchIndex, serialize } from './tools/build-search-index.mjs';
import { decodeSearchIndex, createFastLookup } from '../app/catalogue-search.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(repo, 'watch-search', 'data');
const read = async path => readFile(join(repo, path), 'utf8');
const gz = text => gzipSync(Buffer.from(text), { level: 9 }).length;

const index = JSON.parse(await read('watch-search/data/search-index.json'));
const catalogue = JSON.parse(await read('watch-search/data/index.json'));
const nicknames = JSON.parse(await read('watch-search/lookup/nicknames.json'));
const routerText = await read('watch-search/' + ROUTER_PATH);
const router = JSON.parse(routerText);
const shardNames = (await readdir(join(repo, 'watch-search', SHARD_DIR))).sort();
const shardTexts = new Map(await Promise.all(shardNames.map(async name => [name, await read('watch-search/' + SHARD_DIR + '/' + name)])));
const { records } = decodeSearchIndex(index, catalogue);

test('the committed split search index is exactly the deterministic builder output', async () => {
  const outputs = await splitOutputs(dataDir);
  assert.equal(routerText, outputs.get(ROUTER_PATH));
  assert.deepEqual(shardNames.map(name => SHARD_DIR + '/' + name), [...outputs.keys()].filter(path => path !== ROUTER_PATH).sort());
  for (const name of shardNames) assert.equal(shardTexts.get(name), outputs.get(SHARD_DIR + '/' + name), name);
  const again = await splitOutputs(dataDir);
  assert.deepEqual([...again], [...outputs], 'generation is deterministic');
  // search-index.json itself is untouched by the split builder.
  assert.equal(await read('watch-search/data/search-index.json'), serialize(await buildSearchIndex(dataDir)));
});

test('schema: router and shards name their formats, brands and counts', () => {
  assert.equal(router.format, ROUTER_FORMAT);
  assert.equal(router.version, 1);
  assert.equal(router.count, 17564);
  assert.equal(router.prefix_length, 3);
  assert.equal(router.brands.length, 65);
  assert.equal(router.token_coding, 'front');
  assert.equal(shardNames.length, 65);
  for (const brand of router.brands) {
    assert.equal(brand.shard, 'search-shards/' + brand.slug + '.json');
    const shard = JSON.parse(shardTexts.get(brand.slug + '.json'));
    assert.equal(shard.format, SHARD_FORMAT);
    assert.equal(shard.brand.slug, brand.slug);
    assert.equal(shard.brand.name, brand.name);
    assert.equal(shard.count, brand.count);
    assert.deepEqual(shard.fields, index.fields);
  }
  assert.equal(router.brands.reduce((sum, brand) => sum + brand.count, 0), 17564);
  const decoded = decodeFrontCoded(router.tokens);
  assert.ok(decoded.length > 1000 && decoded.every(([key]) => key.length));
});

test('every watch is in exactly one brand shard, with the same fields as search-index.json', () => {
  const full = new Map(records.map(record => [record.id, record]));
  const seen = new Set();
  for (const name of shardNames) {
    for (const record of decodeShard(JSON.parse(shardTexts.get(name)))) {
      assert.ok(!seen.has(record.id), 'duplicate id ' + record.id);
      seen.add(record.id);
      const expected = full.get(record.id);
      assert.ok(expected, 'unknown id ' + record.id);
      const { shard, ...fields } = record;
      assert.deepEqual(fields, expected, record.id);
    }
  }
  assert.equal(seen.size, 17564);
  for (const id of full.keys()) assert.ok(seen.has(id), 'missing id ' + id);
});

test('size budget: router plus the largest brand shard is at most 50 KB gzip', () => {
  const routerGz = gz(routerText);
  const sizes = shardNames.map(name => gz(shardTexts.get(name))).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)];
  assert.ok(routerGz + sizes[sizes.length - 1] <= 50 * 1024,
    'router ' + routerGz + ' + max shard ' + sizes[sizes.length - 1] + ' exceeds 50 KB gzip');
  assert.ok(routerGz + median < gz(await0(index)) / 5, 'router plus median shard should be over 5x smaller than search-index.json');
  console.log('router gzip ' + routerGz + ', shard gzip median ' + median + ', max ' + sizes[sizes.length - 1] +
    ', search-index.json gzip ' + gz(await0(index)));
});
function await0(value) { return JSON.stringify(value) + '\n'; }

// Query corpus: every reference, every brand, every brand plus collection, the benchmark queries and the lookup test queries.
async function corpus() {
  const queries = new Set();
  for (const record of records) queries.add(record.reference);
  for (const brand of index.brands) queries.add(brand.name);
  for (const record of records) queries.add(record.maker + ' ' + record.collection);
  for (const query of ['126610LN', 'SBGM221', '310.30.42.50.01.001', '15500ST', '126600', '124060', 'Rolex', 'Submariner',
    'Omega Speedmaster', 'Citizen Promaster', 'Seiko', 'Grand Seiko', 'Tudor Black Bay', 'Rolex Submariner', 'Patek Nautilus',
    'Rolex Submariner 126610LN', '126610 LN', '126610-ln', 'm126610ln-0001', '126610', '12661', 'GMT 2', 'gmtmaster ii',
    'submarnier', 'daytonna', 'speedmastar', 'Panda', 'Batman', 'black', 'steel', '41mm', '39.3 x 31.9', 'Code 11.59',
    'Hamilton 32 x 50', 'Omega 310.20', 'zzzz 000000']) queries.add(query);
  const lookupTest = await read('_tools/tests/search-lookup.test.cjs');
  for (const match of lookupTest.matchAll(/'([^'\\\n]{2,60})'/g)) {
    if (/^[\p{L}\p{N} .\-×x]+$/u.test(match[1]) && !/\.json|\.js|\.html|\//.test(match[1])) queries.add(match[1]);
  }
  for (const alias of nicknames) queries.add(alias.nickname);
  return [...queries].filter(query => typeof query === 'string' && query.trim());
}

test('routing keeps 100% result parity with the full compact index for every reference, brand, collection and benchmark query', async () => {
  const full = createFastLookup(records, nicknames);
  full.buildWords();
  const { route } = createRouter(router);
  const shardRecords = router.brands.map(brand => decodeShard(JSON.parse(shardTexts.get(brand.slug + '.json'))));
  const cache = new Map();
  const subset = selected => {
    const key = [...selected].sort((a, b) => a - b).join('.');
    if (!cache.has(key)) {
      if (cache.size > 30) cache.clear();
      const lookup = createFastLookup([...selected].flatMap(b => shardRecords[b]), nicknames);
      lookup.buildWords();
      cache.set(key, lookup);
    }
    return cache.get(key);
  };
  const queries = await corpus();
  const failures = [];
  let routedAll = 0;
  const brandsSeen = new Set();
  for (const query of queries) {
    const expected = full.query(query).watches.map(record => record.id);
    const selected = route(query);
    if (selected.size === router.brands.length) routedAll++;
    for (const b of selected) brandsSeen.add(b);
    const actual = selected.size === router.brands.length ? expected : subset(selected).query(query).watches.map(record => record.id);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(query);
  }
  assert.deepEqual(failures.slice(0, 20), [], failures.length + ' queries lost parity');
  assert.equal(brandsSeen.size, 65, 'every brand shard is reachable through the router');
  for (const brand of index.brands) {
    const selected = route(brand.name);
    assert.ok([...selected].some(b => router.brands[b].name === brand.name), brand.name + ' routes to its own shard');
  }
  for (const record of records) {
    const selected = route(record.reference);
    const b = router.brands.findIndex(brand => brand.name === record.maker);
    assert.ok(selected.has(b), record.reference + ' routes to ' + record.maker);
  }
  console.log('parity queries ' + queries.length + ', routed to every shard ' + routedAll);
});

test('split files carry no prices, preview paths or internal wording', () => {
  for (const [name, text] of [['router', routerText], ...shardTexts]) {
    assert.doesNotMatch(text, /price|msrp|retail|currency|\busd\b/i, name);
    assert.doesNotMatch(text, /_catalogue_preview|_preview/, name);
  }
  assert.ok(buildSplitSearchIndex(index, nicknames).shards.size === 65);
});
