// Builds the public Find a Watch page at /watch-search/ from verified records only.
// It refuses to build, rather than skipping, if anything unverified, internal or price-like would reach the output.
// Usage: node _catalogue_preview/public-build.mjs [output folder, default ../watch-search]
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile, mkdir, rm } from 'node:fs/promises';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { assertNoPrice, hasPriceText, PUBLIC_FIELDS, publicRecord, readVerifiedFile } from './verified.mjs';

import { validPhotos, validPhotoShard } from '../watch-search/photos.js';

const here = dirname(fileURLToPath(import.meta.url));
export const PUBLIC_DIR = join(here, '..', 'watch-search');
const KB = 1024;
export const BUDGETS = { data: [64, 20], search: [30, 12], collection: [30, 12] };
export const FORMAT = 'mrtictoctalk.public-catalogue';
// Words that only belong to internal data. None may appear in any public file.
export const INTERNAL = /timepiecepedia|open database|not yet checked|unreviewed|human_review|\bchecker\b|extracted_on|fixture|amount_minor|msrp|list[_ ]price|phase one seed|questionable|maker_read|evidence_text|local_sample/i;
const fail = (where, reason) => { throw new Error(where + ' · ' + reason); };
const size = data => ({ bytes: data.length, gzip_bytes: gzipSync(data, { level: 9 }).length });
function budget(kind, data, name) {
  const measured = size(data);
  const [raw, gz] = BUDGETS[kind];
  if (measured.bytes > raw * KB || measured.gzip_bytes > gz * KB) fail(name, 'Exceeds the ' + kind + ' budget');
  return measured;
}
const encode = object => Buffer.from(JSON.stringify(object) + '\n');
const slug = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export async function readVerified(dir = join(here, 'verified')) {
  let names = [];
  try { names = (await readdir(dir)).filter(name => name.endsWith('.json')).sort(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const files = [];
  for (const name of names) files.push({ name, data: JSON.parse(await readFile(join(dir, name), 'utf8')) });
  return files;
}

// Every public record must be the exact public projection of one verified record.
export function assertPublicRecords(records, allowed) {
  for (const record of records) {
    if (!record || typeof record !== 'object') fail('record', 'Expected an object');
    const extra = Object.keys(record).find(key => !PUBLIC_FIELDS.includes(key));
    if (extra) fail(record.id, 'Internal field ' + extra + ' would be public');
    assertNoPrice(record, record.id);
    const source = allowed.get(record.id);
    if (!source) fail(record.id, 'Not a verified record');
    if (JSON.stringify(publicRecord(source)) !== JSON.stringify(record)) fail(record.id, 'Differs from its verified record');
  }
}

export function plan(files) {
  const allowed = new Map();
  const byMaker = new Map();
  for (const { name, data } of files) {
    for (const record of readVerifiedFile(data, name)) {
      // Verified is not enough: a documented human review with an explicit PASS verdict must be on file before a record can be public.
      // A review marker alone never qualifies a record; UNSURE, FAIL and a missing review are all refused.
      if (!record.human_review) fail(record.id, 'A documented human review is required before a record is public');
      if (record.human_review.verdict !== 'PASS') fail(record.id, 'An explicit PASS human review verdict is required before a record is public');
      if (allowed.has(record.id)) fail(record.id, 'Duplicate ID across verified files');
      allowed.set(record.id, record);
      if (!byMaker.has(record.maker)) byMaker.set(record.maker, []);
      byMaker.get(record.maker).push(publicRecord(record));
    }
  }
  const outputs = [];
  const brands = [];
  for (const [maker, records] of [...byMaker].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    records.sort((a, b) => a.collection.localeCompare(b.collection, 'en') || a.id.localeCompare(b.id, 'en'));
    const groups = [];
    let group = [];
    for (const record of records) {
      const next = [...group, record];
      if (group.length && size(encode(next)).bytes > 60 * KB) { groups.push(group); group = [record]; } else group = next;
    }
    if (group.length) groups.push(group);
    const names = groups.map((part, i) => slug(maker) + '-' + (i + 1) + '.json');
    groups.forEach((part, i) => outputs.push({ path: 'data/' + names[i], object: part }));
    brands.push({ name: maker, count: records.length, files: names });
  }
  const count = brands.reduce((sum, brand) => sum + brand.count, 0);
  outputs.unshift({ path: 'data/index.json', object: { format: FORMAT, version: 1, count, brands } });
  for (const { path, object } of outputs) {
    if (path !== 'data/index.json') assertPublicRecords(object, allowed);
    assertNoPrice(object, path);
  }
  return { outputs, allowed, brands, count };
}

export const PUBLIC_UI = [
  'catalogue.js', 'collection-actions.js', 'find.css', 'find.js', 'index.html',
  'data/photos.json', 'photos.js', 'lookup.js', 'lookup/nicknames.json', 'lookup/styles.json', 'search-box.css', 'search-box.js'
];

const MODEL_SHIM = "// The public page needs only this one helper from the search code.\nexport const modelLabel = record => record.model ?? record.collection ?? '';\n";

export async function build(output = PUBLIC_DIR, files) {
  files ??= await readVerified();
  const { outputs, allowed, brands, count } = plan(files);
  const sizes = {};
  const written = new Map();
  for (const { path, object } of outputs) {
    const data = encode(object);
    sizes[path] = budget('data', data, path);
    written.set(path, data);
  }
  // Catalogue regeneration takes the checked-in UI as its source.
  const shardBrands = new Map();
  for (const name of PUBLIC_UI) {
    const data = await readFile(join(PUBLIC_DIR, name));
    if (name.endsWith('.js')) sizes[name] = budget('search', data, name);
    written.set(name, data);
    if (name === 'data/photos.json') {
      const photos = JSON.parse(data.toString('utf8'));
      assert(validPhotos(photos), 'Invalid photo manifest');
      for (const [brand, file] of Object.entries(photos.shards ?? {})) {
        const shardPath = 'data/photos/' + file;
        shardBrands.set(shardPath, brand);
        written.set(shardPath, await readFile(join(PUBLIC_DIR, shardPath)));
      }
    }
  }
  for (const name of ['collection-store.js', 'collection.js']) {
    const data = await readFile(join(PUBLIC_DIR, name));
    sizes[name] = budget('collection', data, name);
    written.set(name, data);
  }
  const collection = Buffer.concat(['collection-store.js', 'collection.js'].map(name => written.get(name)));
  if (size(collection).gzip_bytes > BUDGETS.collection[1] * KB) fail('collection scripts', 'Exceeds the collection gzip budget');
  const vaultSupport = await readFile(join(here, '..', 'assets', 'js', 'vault-store.js'));
  sizes['Vault storage support'] = budget('collection', vaultSupport, 'Vault storage support');
  written.set('model.js', Buffer.from(MODEL_SHIM));
  // The last check reads every byte that would be published.
  for (const [path, data] of written) {
    const text = data.toString('utf8');
    if (INTERNAL.test(text)) fail(path, 'Internal-only wording would be public: ' + text.match(INTERNAL)[0]);
    if (/[$€£¥]\s?\d/.test(text) || hasPriceText(text)) fail(path, 'Price text would be public');
    if (path.startsWith('data/') && path.endsWith('.json')) {
      const object = JSON.parse(text);
      assertNoPrice(object, path);
      if (path === 'data/photos.json') assert(validPhotos(object), 'Invalid photo manifest');
      else if (shardBrands.has(path)) assert(validPhotoShard(object, shardBrands.get(path)), 'Invalid photo shard ' + path);
      else if (path !== 'data/index.json') assertPublicRecords(object, allowed);
    }
  }
  await rm(join(output, 'data'), { recursive: true, force: true });
  await mkdir(join(output, 'data'), { recursive: true });
  for (const [path, data] of written) {
    if (resolve(output) === PUBLIC_DIR && PUBLIC_UI.includes(path) && path !== 'data/photos.json') continue;
    await mkdir(dirname(join(output, path)), { recursive: true });
    await writeFile(join(output, path), data);
  }
  return { count, brands: brands.map(({ name, count }) => ({ name, count })), sizes, files: [...written.keys()].map(path => relative('.', path)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = await build(process.argv[2] ?? PUBLIC_DIR);
  console.log(JSON.stringify({ count: result.count, brands: result.brands }, null, 2));
  console.table(result.sizes);
}
