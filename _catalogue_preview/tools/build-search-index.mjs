#!/usr/bin/env node
// Builds the compact single-file catalogue search index from the published brand shards.
//
//   node _catalogue_preview/tools/build-search-index.mjs            write watch-search/data/search-index.json, the split
//                                                                   search router and the per-brand search shards
//   node _catalogue_preview/tools/build-search-index.mjs --check    fail if the committed index is stale
//
// The output is deterministic: shards and records are sorted, and no timestamps are written.
// Only public catalogue identity fields are included. Prices, source URLs and check dates are never copied.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const FORMAT = 'mrtictoctalk.catalogue-search-index';
export const VERSION = 1;
export const FIELDS = ['id', 'model', 'reference', 'collection', 'dial', 'bezel', 'metal', 'bracelet', 'case_size_mm'];
const TEXT_FIELDS = new Set(FIELDS);
const FORBIDDEN = /price|cost|msrp|retail|currency|usd/i;
export const referenceSuffix = reference => String(reference).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const shardName = /^([a-z0-9]+(?:-[a-z0-9]+)*)-[1-9]\d*\.json$/;

export async function buildSearchIndex(dataDir = 'watch-search/data') {
  const index = JSON.parse(await readFile(join(dataDir, 'index.json'), 'utf8'));
  const planned = new Map();
  for (const brand of index.brands) for (const file of brand.files) planned.set(file, brand.name);
  const files = (await readdir(dataDir)).filter(name => shardName.test(name)).sort();
  if (files.length !== planned.size || files.some(file => !planned.has(file))) {
    throw Error('Brand shards on disk do not match watch-search/data/index.json');
  }
  const brands = [...new Map(index.brands.map(brand => {
    const slug = shardName.exec(brand.files[0])[1];
    return [slug, [brand.name, slug]];
  })).values()].sort((a, b) => a[1] < b[1] ? -1 : 1);
  const brandIndex = new Map(brands.map(([, slug], i) => [slug, i]));
  const rows = [];
  const ids = new Set();
  for (const file of files) {
    const slug = shardName.exec(file)[1];
    const records = JSON.parse(await readFile(join(dataDir, file), 'utf8'));
    if (!Array.isArray(records)) throw Error(file + ' is not a record array');
    for (const record of records) {
      for (const key of Object.keys(record)) if (FORBIDDEN.test(key)) throw Error(record.id + ' has a price-like field ' + key);
      if (typeof record.id !== 'string' || !record.id.startsWith(slug + '-')) throw Error(file + ': unexpected id ' + record.id);
      if (ids.has(record.id)) throw Error('Duplicate id ' + record.id);
      ids.add(record.id);
      if (record.maker !== planned.get(file)) throw Error(record.id + ': maker does not match index.json');
      if (!brandIndex.has(slug)) throw Error(file + ': unknown brand slug');
      rows.push({ record, file, brand: brandIndex.get(slug) });
    }
  }
  rows.sort((a, b) => a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0);
  // Columns: brand index, shard file, then FIELDS. Repeated text is dictionary encoded.
  const columns = {
    b: rows.map(row => brandIndex.get(shardName.exec(row.file)[1])),
    f: rows.map(row => row.file)
  };
  for (const field of FIELDS) columns[field] = rows.map(row => row.record[field] ?? '');
  // Most ids are the brand slug plus the reference lowercased with other characters as '-'.
  // Store 0 for those and only the literal suffix (after the brand slug and '-') otherwise.
  columns.id = rows.map(row => {
    const slug = shardName.exec(row.file)[1];
    const suffix = row.record.id.slice(slug.length + 1);
    return suffix === referenceSuffix(row.record.reference) ? 0 : suffix;
  });
  const encoded = {};
  for (const [name, values] of Object.entries(columns)) {
    if (name === 'b') { encoded[name] = values; continue; }
    const distinct = [...new Set(values.map(String))].sort();
    if (distinct.length < values.length * 0.6) {
      const position = new Map(distinct.map((value, i) => [value, i]));
      encoded[name] = { d: distinct, i: values.map(value => position.get(String(value))) };
    } else encoded[name] = values;
  }
  // Shard file can be derived from the brand slug plus its number only when stored; keep the dictionary form.
  const shards = [...new Set(files)].sort();
  return {
    format: FORMAT,
    version: VERSION,
    count: rows.length,
    fields: FIELDS,
    id_rule: 'columns.id 0 means <brand slug>-<reference lowercased, non-alphanumerics as ->; otherwise <brand slug>-<columns.id>',
    brands: brands.map(([name, slug]) => ({ name, slug })),
    shards,
    columns: encoded
  };
}

export const serialize = index => JSON.stringify(index) + '\n';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const target = join(root, 'watch-search/data/search-index.json');
  const text = serialize(await buildSearchIndex(join(root, 'watch-search/data')));
  if (process.argv.includes('--check')) {
    const current = await readFile(target, 'utf8').catch(() => null);
    if (current !== text) { console.error('watch-search/data/search-index.json is stale; run node _catalogue_preview/tools/build-search-index.mjs'); process.exit(1); }
    console.log('search-index.json is up to date');
  } else {
    await writeFile(target, text);
  }
  // The split search index (router plus per-brand search shards) is derived from the same catalogue, so regenerate or check it too.
  const { spawnSync } = await import('node:child_process');
  const split = spawnSync(process.execPath, [fileURLToPath(new URL('./build-split-search-index.mjs', import.meta.url)), ...(process.argv.includes('--check') ? ['--check'] : [])], { stdio: 'inherit', cwd: root });
  if (split.status !== 0) process.exit(split.status ?? 1);
  const parsed = JSON.parse(text);
  console.log(parsed.count + ' watches, ' + parsed.brands.length + ' brands, ' + parsed.shards.length +
    ' shards, ' + Buffer.byteLength(text) + ' bytes raw, ' + gzipSync(text, { level: 9 }).length + ' bytes gzip');
}
