#!/usr/bin/env node
// Builds the split catalogue search index from the compact search index, for a fast cold first search.
//
//   node _catalogue_preview/tools/build-split-search-index.mjs            write the router and the per-brand shards
//   node _catalogue_preview/tools/build-split-search-index.mjs --check    fail if any committed split file is stale or missing
//
// Outputs (all deterministic, no timestamps):
//   watch-search/data/search-router.json              tiny routing manifest: brands, reference prefixes and word tokens -> brand shards
//   watch-search/data/search-shards/<brand-slug>.json one compact shard per brand, same columnar layout as search-index.json
//
// watch-search/data/search-index.json is read, never written, so existing readers keep working unchanged.
// Only public catalogue identity fields are copied. Prices, source URLs and check dates are never included.
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSearchIndex, serialize } from './build-search-index.mjs';

export const ROUTER_FORMAT = 'mrtictoctalk.catalogue-search-router';
export const SHARD_FORMAT = 'mrtictoctalk.catalogue-search-shard';
export const VERSION = 1;
export const PREFIX_LENGTH = 3;
export const ROUTER_PATH = 'data/search-router.json';
export const SHARD_DIR = 'data/search-shards';

const normalize = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const referenceKey = value => normalize(value).replace(/[^\p{L}\p{N}]/gu, '');
const numerals = new Map([['one', '1'], ['two', '2'], ['ii', '2'], ['three', '3'], ['iii', '3'], ['four', '4'], ['iv', '4'],
  ['five', '5'], ['six', '6'], ['vi', '6'], ['seven', '7'], ['vii', '7'], ['eight', '8'], ['viii', '8'],
  ['nine', '9'], ['ix', '9'], ['ten', '10']]);
const rawWords = value => (normalize(value).match(/[\p{L}\p{N}]+/gu) ?? []).map(word => numerals.get(word) ?? word);
const referenceSuffix = reference => String(reference).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const column = value => Array.isArray(value) ? value : value.i.map(i => value.d[i]);

// Same dictionary encoding rule as build-search-index.mjs.
function encodeColumns(columns) {
  const encoded = {};
  for (const [name, values] of Object.entries(columns)) {
    if (name === 'b') { encoded[name] = values; continue; }
    const distinct = [...new Set(values.map(String))].sort();
    if (distinct.length < values.length * 0.6) {
      const position = new Map(distinct.map((value, i) => [value, i]));
      encoded[name] = { d: distinct, i: values.map(value => position.get(String(value))) };
    } else encoded[name] = values;
  }
  return encoded;
}

const frontCodedKeys = (set, sort = true) => {
  let previous = '';
  return (sort ? [...set].sort() : [...set]).map(key => {
    let shared = 0;
    while (shared < previous.length && shared < key.length && previous[shared] === key[shared] && shared < 35) shared++;
    previous = key;
    return shared.toString(36) + key.slice(shared);
  });
};
const packBrands = brands => [...brands].sort((a, b) => a - b).map(b => b.toString(36)).join('.');

export function buildSplitSearchIndex(index, nicknames = []) {
  const brands = index.brands;
  const cols = Object.fromEntries(Object.entries(index.columns).map(([name, value]) => [name, column(value)]));
  const count = index.count;
  const rowsByBrand = brands.map(() => []);
  for (let i = 0; i < count; i++) rowsByBrand[cols.b[i]].push(i);

  const shards = new Map();
  brands.forEach((brand, b) => {
    const rows = rowsByBrand[b];
    const columns = {};
    for (const name of Object.keys(index.columns)) {
      if (name === 'b') continue;
      columns[name] = rows.map(i => cols[name][i]);
    }
    const files = [...new Set(columns.f ?? [])].sort();
    const encodedColumns = encodeColumns(columns);
    if (Array.isArray(encodedColumns.reference) && encodedColumns.reference.every(value => typeof value === 'string')) {
      encodedColumns.reference = { q: frontCodedKeys(encodedColumns.reference, false) };
    }
    shards.set(brand.slug, {
      format: SHARD_FORMAT,
      version: VERSION,
      brand: { name: brand.name, slug: brand.slug, index: b },
      count: rows.length,
      fields: index.fields,
      id_rule: index.id_rule,
      shards: files,
      columns: encodedColumns
    });
  });

  // Reference prefixes: every reference key, every record id and every id suffix, cut to PREFIX_LENGTH.
  const prefixes = new Map();
  const addPrefix = (prefix, b) => { if (!prefixes.has(prefix)) prefixes.set(prefix, new Set()); prefixes.get(prefix).add(b); };
  // Word tokens: model and collection words, case-size words (including "<size>mm"), brand names and nicknames.
  const tokens = new Map();
  const details = new Set();
  const detailBrands = new Map();
  const addToken = (token, b) => { if (!token) return; if (!tokens.has(token)) tokens.set(token, new Set()); tokens.get(token).add(b); };
  for (let i = 0; i < count; i++) {
    const b = cols.b[i];
    const slug = brands[b].slug;
    const stored = cols.id[i];
    const suffix = stored === 0 || stored === '0' || stored === '' || stored == null ? referenceSuffix(cols.reference[i]) : String(stored);
    for (const key of new Set([referenceKey(cols.reference[i]), referenceKey(slug + '-' + suffix), referenceKey(suffix)])) {
      if (key) addPrefix(key.slice(0, PREFIX_LENGTH), b);
    }
    for (const field of ['model', 'collection']) {
      for (const word of rawWords(cols[field][i])) addToken(word, b);
    }
    for (const field of ['dial', 'bezel', 'metal', 'bracelet']) {
      for (const word of rawWords(cols[field][i])) {
        details.add(word);
        if (!detailBrands.has(word)) detailBrands.set(word, new Set());
        detailBrands.get(word).add(b);
      }
    }
    for (const size of String(cols.case_size_mm[i] ?? '').split(' x ').filter(Boolean)) {
      for (const word of [size, size + 'mm', ...rawWords(size + ' mm')]) addToken(normalize(word), b);
    }
  }
  brands.forEach((brand, b) => { for (const word of rawWords(brand.name)) addToken(word, b); });
  const identityWords = new Set(tokens.keys());
  const detailList = [...details].sort();
  const startsDetailWord = word => {
    let lo = 0, hi = detailList.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (detailList[mid] < word) lo = mid + 1; else hi = mid; }
    return lo < detailList.length && detailList[lo].startsWith(word);
  };
  const detailWords = new Set([...identityWords].filter(startsDetailWord));
  // An identity or brand word that also starts a detail word keeps the brands whose detail text starts with it.
  const detailList2 = [...detailBrands].sort((a, b) => a[0] < b[0] ? -1 : 1);
  for (const word of detailWords) {
    let lo = 0, hi = detailList2.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (detailList2[mid][0] < word) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < detailList2.length && detailList2[i][0].startsWith(word); i++) for (const b of detailList2[i][1]) addToken(word, b);
  }
  const brandByName = new Map(brands.map((brand, b) => [brand.name, b]));
  for (const alias of Array.isArray(nicknames) ? nicknames : []) {
    const b = brandByName.get(alias.maker);
    if (b !== undefined) for (const word of rawWords(alias.nickname)) addToken(word, b);
  }
  // A nickname can share its word with another brand's model name (Citizen "Hulk" and the Rolex Submariner 116610LV).
  // A query that names that other brand plus the nickname, such as "Citizen Hulk", is answered by the nickname, so the
  // nickname maker's shard must stay routed. Adding the nickname maker to the other brand's name tokens keeps it, while a
  // further model word of that brand still narrows the route back to that brand.
  const nicknameWords = new Map();
  for (const alias of Array.isArray(nicknames) ? nicknames : []) {
    const b = brandByName.get(alias.maker);
    if (b === undefined) continue;
    for (const word of rawWords(alias.nickname)) {
      if (!nicknameWords.has(word)) nicknameWords.set(word, new Set());
      nicknameWords.get(word).add(b);
    }
  }
  brands.forEach((brand, other) => {
    for (const [word, makers] of nicknameWords) {
      const owners = tokens.get(word);
      if (!owners || !owners.has(other) || makers.has(other)) continue;
      for (const maker of makers) for (const name of rawWords(brand.name)) addToken(name, maker);
    }
  });
  const sortedEntries = map => [...map].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    .map(([key, set]) => key + ':' + packBrands(set)).join(',');
  // Front coding: each key is <shared prefix length in base 36><rest of key>, relative to the key before it.
  const frontCodedEntries = map => {
    let previous = '';
    return [...map].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map(([key, set]) => {
      let shared = 0;
      while (shared < previous.length && shared < key.length && previous[shared] === key[shared]) shared++;
      previous = key;
      return shared.toString(36) + key.slice(shared) + ':' + packBrands(set);
    }).join(',');
  };

  const router = {
    format: ROUTER_FORMAT,
    version: VERSION,
    count,
    prefix_length: PREFIX_LENGTH,
    shard_dir: 'search-shards',
    shard_format: SHARD_FORMAT,
    brands: brands.map((brand, b) => ({ name: brand.name, slug: brand.slug, count: rowsByBrand[b].length, shard: 'search-shards/' + brand.slug + '.json' })),
    prefixes: sortedEntries(prefixes),
    tokens: frontCodedEntries(tokens),
    token_coding: 'front',  };
  return { router, shards };
}

export async function splitOutputs(dataDir) {
  const index = await buildSearchIndex(dataDir);
  const nicknames = JSON.parse(await readFile(join(dataDir, '..', 'lookup', 'nicknames.json'), 'utf8').catch(() => '[]'));
  const { router, shards } = buildSplitSearchIndex(index, nicknames);
  const outputs = new Map([[ROUTER_PATH, serialize(router)]]);
  for (const [slug, shard] of [...shards].sort((a, b) => a[0] < b[0] ? -1 : 1)) outputs.set(SHARD_DIR + '/' + slug + '.json', serialize(shard));
  return outputs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const dataDir = join(root, 'watch-search/data');
  const outputs = await splitOutputs(dataDir);
  const check = process.argv.includes('--check');
  let stale = 0;
  const expectedShards = new Set([...outputs.keys()].filter(path => path.startsWith(SHARD_DIR + '/')).map(path => path.split('/').pop()));
  for (const [path, text] of outputs) {
    const target = join(root, 'watch-search', path);
    if (check) {
      const current = await readFile(target, 'utf8').catch(() => null);
      if (current !== text) { console.error('watch-search/' + path + ' is stale; run node _catalogue_preview/tools/build-split-search-index.mjs'); stale++; }
    } else {
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, text);
    }
  }
  for (const name of await readdir(join(root, 'watch-search', SHARD_DIR)).catch(() => [])) {
    if (!expectedShards.has(name)) {
      if (check) { console.error('watch-search/' + SHARD_DIR + '/' + name + ' is not a planned split shard'); stale++; }
      else await rm(join(root, 'watch-search', SHARD_DIR, name));
    }
  }
  if (stale) process.exit(1);
  const gz = text => gzipSync(Buffer.from(text), { level: 9 }).length;
  const shardSizes = [...outputs].filter(([path]) => path !== ROUTER_PATH).map(([, text]) => gz(text)).sort((a, b) => a - b);
  console.log((check ? 'split search index is up to date: ' : 'wrote ') + (outputs.size - 1) + ' brand shards; router ' +
    gz(outputs.get(ROUTER_PATH)) + ' bytes gzip; shard gzip median ' + shardSizes[Math.floor(shardSizes.length / 2)] +
    ', max ' + shardSizes[shardSizes.length - 1]);
}

// Reference reader and router for the split index. The Collector's Vault app will use the same rules.
export function decodeFrontCoded(text) {
  const entries = [];
  let previous = '';
  for (const item of String(text ?? '').split(',').filter(Boolean)) {
    const colon = item.indexOf(':');
    const shared = parseInt(item[0], 36);
    const key = previous.slice(0, shared) + item.slice(1, colon);
    previous = key;
    entries.push([key, item.slice(colon + 1).split('.').map(code => parseInt(code, 36))]);
  }
  return entries;
}

export function decodeEntries(text) {
  return String(text ?? '').split(',').filter(Boolean).map(item => {
    const colon = item.indexOf(':');
    return [item.slice(0, colon), item.slice(colon + 1).split('.').map(code => parseInt(code, 36))];
  });
}

export function createRouter(router) {
  if (router?.format !== ROUTER_FORMAT || router.version !== VERSION) throw Error('Invalid search router');
  const brands = router.brands;
  const L = router.prefix_length;
  const prefixes = decodeEntries(router.prefixes);
  const tokens = router.token_coding === 'front' ? decodeFrontCoded(router.tokens) : decodeEntries(router.tokens);
  const details = [];
  {
    let previous = '';
    for (const item of String(router.detail_words ?? '').split(' ').filter(Boolean)) {
      previous = previous.slice(0, parseInt(item[0], 36)) + item.slice(1);
      details.push(previous);
    }
    details.sort();
  }
  const lowerBound = (list, word) => {
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < word) lo = mid + 1; else hi = mid; }
    return lo;
  };
  // True when the word starts a stored identity/brand word that itself starts a detail word.
  const startsDetail = word => { const i = lowerBound(details, word); return i < details.length && details[i].startsWith(word); };
  const startsIdentity = word => { const i = lowerBound(tokenKeys, word); return i < tokenKeys.length && tokenKeys[i].startsWith(word); };
  const startsReference = word => {
    for (const [prefix] of prefixes) if (prefix.startsWith(word) || (word.length >= prefix.length && word.startsWith(prefix))) return true;
    return false;
  };
  // Detail text can match any brand: either the word starts an identity word that is also a detail prefix, or the word is
  // not an identity word or reference at all (it may be a detail word or a typo).
  const detailRisk = word => startsDetail(word) || (!startsIdentity(word) && !startsReference(word));
  const tokenKeys = tokens.map(([key]) => key);
  const all = () => new Set(brands.map((_, b) => b));
  const prefixBrands = key => {
    const out = new Set();
    if (key.length >= L) {
      const head = key.slice(0, L);
      for (const [prefix, list] of prefixes) if (prefix === head) for (const b of list) out.add(b);
    } else {
      for (const [prefix, list] of prefixes) if (prefix.startsWith(key)) for (const b of list) out.add(b);
    }
    return out;
  };
  const wordBrands = word => {
    const out = new Set();
    if (/\p{N}/u.test(word)) {
      // A word with digits can be a model word ("Series8", "1950") or a reference; keep both kinds of brands.
      let start = 0, end = tokenKeys.length;
      while (start < end) { const mid = (start + end) >> 1; if (tokenKeys[mid] < word) start = mid + 1; else end = mid; }
      for (let i = start; i < tokenKeys.length && tokenKeys[i].startsWith(word); i++) for (const b of tokens[i][1]) out.add(b);
      for (const b of prefixBrands(word)) out.add(b);
      return out;
    }
    let lo = 0, hi = tokenKeys.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tokenKeys[mid] < word) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < tokenKeys.length && tokenKeys[i].startsWith(word); i++) for (const b of tokens[i][1]) out.add(b);
    return out;
  };
  // Returns the brand indexes whose shards can contain results for the query. Conservative: never drops a brand that matches.
  function route(query) {
    const text = normalize(query);
    const words = rawWords(query);
    if (!words.length) return all();
    // Decimal case sizes ("39.3 x 31.9") and short digit words ("100") match model, size or detail text across brands.
    if (/\d\.\d/.test(text) && (referenceKey(text).length < 5 || /\d\s*[x×]\s*\d/.test(text))) return all();
    if (words.length === 1 && /^\d{1,4}$/.test(words[0])) return all();
    const pieces = text.trim().split(/\s+/).filter(Boolean);
    const windows = new Set();
    for (let start = 0; start < pieces.length; start++) {
      for (let end = start + 1; end <= Math.min(start + 8, pieces.length); end++) {
        const key = referenceKey(pieces.slice(start, end).join(' '));
        // Multi-word windows that start with a letter ("Orion 33 duo") are model words plus a size, not references.
        if (key.length >= 3 && /\p{N}/u.test(key) && (end === start + 1 || /^\p{N}/u.test(key))) windows.add(key);
      }
    }
    const referenceBrands = new Set();
    for (const key of windows) for (const b of prefixBrands(key)) referenceBrands.add(b);
    // A word that starts a dial, bezel, metal or bracelet word can match watches of any brand through that detail.
    if (!referenceBrands.size && words.some(word => !startsIdentity(word) && !startsReference(word))) return all();
    let intersection = all();
    for (const word of words) {
      const selected = wordBrands(word);
      if (!selected.size) continue;
      intersection = new Set([...intersection].filter(b => selected.has(b)));
    }
    // A reference window can also be a model word ("Series8", "1950"), so keep both the reference brands and the word brands.
    for (const b of referenceBrands) intersection.add(b);
    return intersection.size ? intersection : all();
  }
  return { route, brands };
}

export function decodeFrontCodedList(list) {
  const out = [];
  let previous = '';
  for (const item of list) {
    const shared = parseInt(item[0], 36);
    previous = previous.slice(0, shared) + item.slice(1);
    out.push(previous);
  }
  return out;
}

// Rebuilds search-index.json rows for one brand shard, in the shard's own row order.
export function decodeShard(shard) {
  if (shard?.format !== SHARD_FORMAT || shard.version !== VERSION) throw Error('Invalid search shard');
  const cols = Object.fromEntries(Object.entries(shard.columns).map(([name, value]) => [name, value && Array.isArray(value.q) ? decodeFrontCodedList(value.q) : column(value)]));
  return Array.from({ length: shard.count }, (_, i) => {
    const stored = cols.id[i];
    const suffix = stored === 0 || stored === '0' || stored === '' || stored == null ? referenceSuffix(cols.reference[i]) : String(stored);
    const record = { id: shard.brand.slug + '-' + suffix, maker: shard.brand.name, reference: String(cols.reference[i] ?? ''), compact: true };
    for (const field of ['model', 'collection', 'dial', 'bezel', 'metal', 'bracelet']) {
      if (typeof cols[field]?.[i] === 'string' && cols[field][i] !== '') record[field] = cols[field][i];
    }
    if (record.collection === undefined) record.collection = record.model ?? '';
    const size = cols.case_size_mm?.[i];
    if (size !== undefined && size !== null && size !== '') {
      const number = Number(size);
      record.case_size_mm = Number.isFinite(number) && String(size).trim() !== '' && !String(size).includes('x') ? number : String(size);
    }
    record.shard = cols.f?.[i];
    return record;
  });
}
