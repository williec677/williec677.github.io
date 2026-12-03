import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile, rename, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MAKER_EVIDENCE, normalize, OPEN_EVIDENCE, priceRejection, titleFor, visiblePrice } from './model.mjs';
import { identityDirectory } from './maker-identities.mjs';
import { assertPublicPreviewPayload } from './foundation.mjs';
import { SCHEMA_VERSION, PROPOSED_SEED_LIMITS, previewPolicy } from './policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(await readFile(join(here, 'schema.json'), 'utf8'));
const readJson = async (...parts) => JSON.parse(await readFile(join(here, ...parts), 'utf8'));
export const brandSources = await readJson('brand_sources.json');
const openDatabase = await readJson('open_database', 'catalogue.json');
const makerDatabase = await readJson('maker_identities.json').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return { evidence: MAKER_EVIDENCE, reviewer: null, brands: {} };
});
export const batches = await Promise.all((await readdir(join(here, 'brands')))
  .filter(name => name.endsWith('.json')).sort().map(name => readJson('brands', name)));
for (const { maker, entries } of batches) {
  if (!Object.hasOwn(PROPOSED_SEED_LIMITS, maker) ||
      entries.reduce((sum, entry) => sum + Math.max(1, entry.configurations.length), 0) > PROPOSED_SEED_LIMITS[maker]) {
    throw new Error(maker + ' exceeds the proposed batch cap');
  }
  if (entries.some(entry => entry.maker.value !== maker)) throw new Error(maker + ' file contains another maker');
}
export const seed = {
  ...await readJson('sources.json'),
  entries: ['Rolex', 'Omega', 'Casio'].flatMap(maker => batches.find(batch => batch.maker === maker)?.entries ?? [])
};

const statuses = new Set(['verified', 'editorial_approved', 'assigned', 'unknown', 'needs_source']);
const forbiddenImages = new Set(['rolex-submariner.webp', 'rolex-datejust.webp', 'rolex-daytona.webp', 'tissot-prx-40.webp', 'seiko-5-sports-srpd-lineup.webp']);
const value = field => field?.value;
const confirmed = field => field?.status === 'verified' && typeof value(field) === 'string' && value(field).trim();
const fail = (id, field, reason) => { throw new Error(id + ' · ' + field + ' · ' + reason); };

const approvedAliases = new Map([
  ['batman', 'rolex-126710blnr-oyster'], ['batgirl', 'rolex-126710blnr-jubilee'],
  ['coke', 'rolex-16710-red-black'], ['pepsi', 'rolex-16710-red-blue']
]);

// The original local sample IDs retain their earlier eligibility.
const phaseOneSamples = new Set([
  'rolex-126710blnr-oyster', 'rolex-126710blnr-jubilee', 'rolex-16710-red-black', 'rolex-16710-red-blue',
  'rolex-16610lv-green-bezel-black-dial', 'rolex-126610lv-oyster', 'rolex-126720vtnr-oyster',
  'rolex-126711chnr-oyster', 'rolex-126710grnr-oyster', 'omega-st-145022-68', 'omega-st-145022-69'
]);

export function validateMakerRead(id, maker, source) {
  const review = source.review;
  if (review?.reviewer !== null) fail(id, 'reviewer', 'Expected a null reviewer');
  if (review.status !== 'assigned') fail(id, 'review.status', 'Invalid evidence status');
  let address;
  try { address = new URL(review.source_url); } catch { fail(id, 'source_url', 'Expected an HTTPS maker address'); }
  if (address.protocol !== 'https:' || address.username || address.password || address.port ||
      !brandSources[maker]?.includes(address.hostname)) fail(id, 'source_url', 'Address is not on the maker allowlist');
  for (const field of ['publisher', 'territory', 'read_on', 'method', 'evidence_text', 'next_action']) {
    if (typeof review[field] !== 'string' || !review[field].trim()) fail(id, field, 'Expected source details');
  }
  const date = new Date(review.read_on + 'T00:00:00Z');
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== review.read_on) fail(id, 'read_on', 'Expected a calendar date');
  for (const field of ['official_name', 'reference_number']) {
    if (!['assigned', 'verified'].includes(source[field]?.status) || typeof value(source[field]) !== 'string' ||
        !value(source[field]).trim()) fail(id, field, 'Missing maker identity');
    if (!review.evidence_text.includes(value(source[field]))) fail(id, field, 'Missing verbatim value in maker evidence');
  }
  return { url: review.source_url, publisher: review.publisher, read_on: review.read_on };
}

function checkFact(field, id, name, sources) {
  if (!statuses.has(field?.status) || !Array.isArray(field.source_ids)) fail(id, name, 'Invalid evidence status or source list');
  if (field.source_ids.some(source => !Object.hasOwn(sources, source))) fail(id, name, 'Unknown evidence source');
  if (field.status === 'unknown' && field.value !== null) fail(id, name, 'Unknown fields have no value');
  if (field.status === 'verified' && !field.source_ids.some(source => sources[source].url && !['W', 'PLAN'].includes(source))) fail(id, name, 'Missing cited evidence');
  if (field.status === 'editorial_approved' && field.source_ids.join() !== 'W') fail(id, name, 'Outside the recorded editorial decision');
}

export function assertNicknameFree(id, field, text, aliasLabels) {
  const tokens = ' ' + normalize(text) + ' ';
  const joined = normalize(text).replaceAll(' ', '');
  if (aliasLabels.some(label => {
    const key = normalize(label);
    return tokens.includes(' ' + key + ' ') || joined.includes(key.replaceAll(' ', ''));
  })) fail(id, field, 'Collector nickname in identity text');
}

export function assertIdentity(record, aliasLabels = []) {
  for (const field of schema.required) {
    if (typeof record[field] !== 'string' || !record[field].trim()) fail(record.id ?? 'Missing ID', field, 'Public identity requires a nonempty value');
  }
  for (const [field, text] of [['id', record.id], ['title', titleFor(record)]]) assertNicknameFree(record.id, field, text, aliasLabels);
}

export function assertImageBinding(id, image, rightsMap = {}) {
  if (!image?.path) return;
  const filename = image.path.split('/').at(-1);
  if (forbiddenImages.has(filename) && rightsMap[image.path]?.configuration_id !== id) fail(id, 'image', 'Protected asset does not match this configuration');
  if (image.status !== 'verified' || !image.reuse_permission || !image.maker_source ||
      image.configuration_id !== id || rightsMap[image.path]?.configuration_id !== id) fail(id, 'image', 'Image rights or exact configuration evidence missing');
}

export function assertPriceProjection(price, output, id, asOf) {
  const reason = priceRejection(price, id, asOf);
  if (reason) fail(id, 'price', reason);
  const expected = visiblePrice(price, id, asOf, true);
  for (const field of Object.keys(expected)) {
    if (output?.[field] !== expected[field]) fail(id, field, 'Rendered price differs from the approved observation');
  }
}

export function project(input) {
  if (input.publication === 'public' || input.scope === 'public') fail('Catalogue', 'publication', 'Public release is disabled for this draft');
  if (input.schema_version !== SCHEMA_VERSION) fail('Catalogue', 'schema_version', 'Unsupported version');
  const ids = new Set();
  const aliases = [];
  const records = [];
  const details = {};
  const labels = input.entries.flatMap(entry => entry.configurations.flatMap(record => record.aliases.map(alias => alias.value)));

  function checkRecord(source, nested = []) {
    const id = value(source.id) ?? value(source.period_id);
    if (!id || ids.has(id)) fail(id ?? 'Missing ID', 'id', 'Missing or duplicate ID');
    ids.add(id);
    assertNicknameFree(id, 'id', id, labels);
    for (const [name, field] of Object.entries(source)) {
      if (['configurations', 'generations', 'aliases', 'review', ...nested].includes(name)) continue;
      checkFact(field, id, name, input.sources);
      if (field.status === 'editorial_approved' && !(id === 'rolex-126710blro' && name === 'lifecycle' && field.value === 'US discontinued')) {
        fail(id, name, 'Outside the recorded editorial decision');
      }
    }
    if (value(source.publication) === 'public') {
      for (const name of ['official_name', 'reference_number']) {
        if (!confirmed(source[name])) fail(id, name, 'Public identity requires confirmed evidence');
      }
      fail(id, 'publication', 'Public release is disabled for this draft');
    }
    return id;
  }

  for (const entry of input.entries) {
    checkRecord(entry);
    for (const generation of entry.generations ?? []) checkRecord(generation);
    for (const source of entry.configurations) {
      const id = checkRecord(source);
      assertImageBinding(id, value(source.image));
      if (value(source.image) || source.image?.status !== 'needs_source') fail(id, 'image', 'Every image must remain held');
      if (source.price && !['needs_source', 'unknown'].includes(source.price.status)) fail(id, 'price', 'Preview observations must remain held');
      for (const alias of source.aliases) {
        checkFact(alias, id, 'aliases', input.sources);
        if (alias.configuration_id !== id) fail(id, 'aliases', 'Binding must use its exact configuration');
        if (alias.status === 'editorial_approved' && approvedAliases.get(normalize(alias.value)) !== id) fail(id, 'aliases', 'Binding is not a recorded editorial decision');
      }
      const maker = value(entry.maker);
      const review = source.review;
      if (review?.reviewer !== null) fail(id, 'reviewer', 'Expected a null reviewer');
      if (review.status !== undefined && !['assigned', 'needs_source'].includes(review.status)) {
        fail(id, 'review.status', 'Invalid evidence status');
      }
      const makerRead = review.status === 'assigned' ? validateMakerRead(id, maker, source) : null;
      if (makerRead && !phaseOneSamples.has(id) && id !== 'casio-f91w-1' && (source.price || source.aliases.length)) {
        fail(id, 'review', 'New identities cannot carry price observations or nicknames');
      }
      if (value(entry.publication) === 'private_only' || value(source.publication) !== 'local_sample' ||
          review.status === 'needs_source' ||
          (value(entry.id) === 'rolex-6239' && previewPolicy.proposedReference6239 === 'seed_after_approval')) continue;
      if (!makerRead && !phaseOneSamples.has(id)) fail(id, 'review', 'Local sample requires a qualifying maker read');
      for (const field of ['official_name', 'reference_number']) {
        if (!makerRead && !confirmed(source[field])) fail(id, field, 'Local sample identity requires confirmed evidence in the plan');
      }
      const record = {
        id, maker, official_name: value(source.official_name), reference_number: value(source.reference_number)
      };
      for (const field of ['maker_product_code', 'distinguishing_feature']) {
        if (confirmed(source[field]) || (makerRead && source[field]?.status === 'assigned' && value(source[field]))) {
          record[field] = value(source[field]);
        }
      }
      if (Array.isArray(value(source.search_variants))) record.search_variants = value(source.search_variants);
      record.historical = (phaseOneSamples.has(id) && /^(?:rolex-(?:16710|16610lv)-|omega-)/.test(id)) ||
        (maker === 'Rolex' && previewPolicy.proposedHistoricalReferences.includes(record.reference_number));
      if (record.historical && previewPolicy.proposedHistoricalReferences.includes(record.reference_number)) record.reference_only = true;
      record.shard = normalize(maker).replaceAll(' ', '_');
      assertIdentity(record, labels);
      records.push(record);
      details[record.shard] ??= {};
      details[record.shard][id] = {
        ...(makerRead ? { maker_read: makerRead } : {}),
        sources: [...new Set([...source.official_name.source_ids, ...source.reference_number.source_ids])]
          .map(key => ({ publisher: input.sources[key].publisher, url: input.sources[key].url })),
        article_paths: value(entry.article_paths) ?? []
      };
      for (const alias of source.aliases.filter(alias => alias.status === 'editorial_approved')) {
        if (aliases.some(binding => normalize(binding.label) === normalize(alias.value))) fail(id, 'aliases', 'Duplicate active nickname');
        aliases.push({ label: alias.value, configuration_id: id });
      }
    }
  }
  records.sort((a, b) => titleFor(a).localeCompare(titleFor(b), 'en') || a.id.localeCompare(b.id, 'en'));
  const articles = [
    { title: 'Journal guide to Rolex GMT-Master II 16710', path: input.sources.J1.url, references: ['16710'] },
    { title: 'Journal guide to Omega Speedmaster 145.022', path: input.sources.J2.url, references: ['ST 145.022-68', '145.022-69'] }
  ];
  for (const article of articles) {
    assertNicknameFree(article.path, 'link text', article.title, labels);
    if (!/^\/[a-z0-9-]+\/$/.test(article.path)) fail(article.path, 'url', 'Expected a local article path');
  }
  const collections = Object.fromEntries(input.entries.flatMap(entry => entry.configurations
    .map(config => [value(config.id), value(entry.family) ?? value(entry.official_name) ?? value(entry.maker)])));
  return { index: { records, aliases, articles }, details, collections };

}

const KB = 1024;
const budgets = { manifest: [12, 4], index: [64, 20], shard: [64, 24], script: [30, 12] };
const bytes = data => ({ bytes: data.length, gzip_bytes: gzipSync(data, { level: 9 }).length });
const digest = data => createHash('sha256').update(data).digest('hex');

export function verifyBudget(category, data, name) {
  const size = bytes(data);
  const [raw, compressed] = budgets[category];
  if (size.bytes > raw * KB || size.gzip_bytes > compressed * KB) fail(name, 'bytes', 'Exceeds ' + category + ' budget');
  return size;
}

const encode = object => Buffer.from(JSON.stringify(object) + '\n');
function fits(category, object) {
  const size = bytes(encode(object));
  const [raw, compressed] = budgets[category];
  return size.bytes <= raw * KB && size.gzip_bytes <= compressed * KB;
}

function byCollection(records, collections) {
  const groups = new Map();
  for (const record of records) {
    const name = collections[record.id];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(record);
  }
  return [...groups.values()];
}

export function checkOpenDatabase(data, evidence = OPEN_EVIDENCE) {
  if (Object.keys(data).sort().join() !== 'brands,evidence,reviewer' ||
      data.evidence !== evidence || data.reviewer !== null) {
    fail('Timepiecepedia', 'evidence', 'Expected an open source flag and null reviewer');
  }
  for (const [maker, rows] of Object.entries(data.brands)) {
    const refs = new Set();
    for (const row of rows) {
      const [family, name, reference, aliases] = row;
      if (row.length !== 4 || [family, name, reference].some(value => typeof value !== 'string') ||
          !name.trim() || !reference.trim() || !Array.isArray(aliases) || aliases.length > 4 ||
          aliases.some(alias => !(typeof alias === 'string' && alias.trim()) &&
            !(Array.isArray(alias) && alias.length === 1 && typeof alias[0] === 'string' && alias[0].trim()))) {
        fail(maker, reference, 'Invalid identity row');
      }
      const key = reference.normalize('NFC').toLowerCase();
      if (refs.has(key)) fail(maker, reference, 'Duplicate open reference');
      refs.add(key);
    }
  }
}

checkOpenDatabase(openDatabase);
export async function compile(output, input = seed, makerData = makerDatabase) {
  checkOpenDatabase(makerData, MAKER_EVIDENCE);
  const compiled = project(input);
  const identities = identityDirectory(openDatabase, makerData, input);
  await mkdir(output, { recursive: true });
  const sizes = {};
  async function release(version, catalogue, includeOpen = false) {
    const { index, details, collections } = catalogue;
    const files = {};
    async function put(name, object, category) {
      assertPublicPreviewPayload(name, object);
      const data = encode(object);
      const path = 'releases/' + version + '/' + name;
      const size = verifyBudget(category, data, path);
      await mkdir(dirname(join(output, path)), { recursive: true });
      await writeFile(join(output, path), data);
      files[name] = { path, sha256: digest(data), ...size };
      sizes[path] = size;
      return name;
    }
    const brands = [];
    const routing = new Map();
    for (const [maker, shard] of Object.entries(details)) {
      const records = index.records.filter(record => record.shard === maker);
      const selectDetails = group => Object.fromEntries(group.map(record => [record.id, shard[record.id]]));
      const detailGroups = fits('shard', shard) ? [records] : byCollection(records, collections);
      for (const [part, group] of detailGroups.entries()) {
        const name = maker + (part ? '_' + part : '') + '.json';
        await put(name, selectDetails(group), 'shard');
        for (const record of group) routing.set(record.id, name.slice(0, -5));
      }
      const selectIndex = group => {
        const ids = new Set(group.map(record => record.id));
        const references = new Set(group.map(record => record.reference_number));
        return {
          records: group.map(record => ({ ...record, shard: routing.get(record.id) })),
          aliases: index.aliases.filter(alias => ids.has(alias.configuration_id)),
          articles: index.articles.filter(article => article.references.some(ref => references.has(ref)))
        };
      };
      const groups = fits('index', selectIndex(records)) ? [records] : byCollection(records, collections);
      const indexes = [];
      for (const [part, group] of groups.entries()) {
        indexes.push(await put('index_' + maker + (part ? '_' + part : '') + '.json', selectIndex(group), 'index'));
      }
      brands.push({ name: records[0].maker, indexes });
    }
    brands.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    const full = { ...index, records: index.records.map(record => ({ ...record, shard: routing.get(record.id) })) };
    const all_brands = previewPolicy.proposedAllBrandsWhenWithinBudget && fits('index', full);
    if (all_brands) await put('index.json', full, 'index');
    if (includeOpen) {
      const directory = [];
      for (const [maker, items] of identities) {
        const parts = [];
        let group = [];
        let raw = 0;
        let evidence;
        async function writeGroup(records) {
          const payload = { evidence, reviewer: null, records };
          if (!fits('index', payload) && records.length > 1) {
            const half = Math.floor(records.length / 2);
            await writeGroup(records.slice(0, half));
            await writeGroup(records.slice(half));
            return;
          }
          const file = 'open_' + directory.length + '_' + parts.length + '.json';
          await put(file, payload, 'index');
          const { bytes, sha256, path } = files[file];
          await writeFile(join(output, path + '.gz'), gzipSync(encode(payload), { level: 9 }));
          parts.push([bytes, sha256]);
          delete files[file];
        }
        for (const item of items) {
          const size = encode(item.row).length;
          if (group.length && (raw + size > 60 * KB || evidence !== item.evidence)) {
            await writeGroup(group);
            group = [];
            raw = 0;
          }
          evidence = item.evidence;
          group.push(item.row);
          raw += size;
        }
        if (group.length) await writeGroup(group);
        directory.push([maker, parts]);
      }
      const key = await put('open_directory.json', directory, 'index');
      await writeFile(join(output, files[key].path + '.gz'), gzipSync(encode(directory), { level: 9 }));
    }
    return { schema_version: SCHEMA_VERSION, catalog_version: version, files, brands, all_brands };
  }
  const version = 'sample-' + digest(encode([compiled, identities])).slice(0, 16);
  let prior = null;
  try {
    prior = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const previous = prior?.catalog_version === version ? prior.previous
    : prior ? { schema_version: prior.schema_version, catalog_version: prior.catalog_version, files: prior.files, brands: prior.brands, all_brands: prior.all_brands }
      : await release('sample-0', { index: { records: [], aliases: [], articles: [] }, details: {}, collections: {} });
  const current = await release(version, compiled, true);
  const parts = [];
  for (const name of ['model.mjs', 'policy.mjs', 'app.mjs']) {
    const data = await readFile(join(here, name));
    parts.push(data);
    sizes[name] = verifyBudget('script', data, name);
    await copyFile(join(here, name), join(output, name));
  }
  sizes['script total'] = {
    bytes: parts.reduce((sum, part) => sum + bytes(part).bytes, 0),
    gzip_bytes: parts.reduce((sum, part) => sum + bytes(part).gzip_bytes, 0)
  };
  if (sizes['script total'].bytes > 30 * KB || sizes['script total'].gzip_bytes > 12 * KB) fail('Catalogue scripts', 'bytes', 'Combined scripts exceed budget');
  // My Collection scripts load only after a collection button is pressed, so they have their own budget.
  const later = [];
  for (const name of ['collection-store.mjs', 'collection.mjs']) {
    const data = await readFile(join(here, name));
    later.push(data);
    sizes[name] = verifyBudget('script', data, name);
    await copyFile(join(here, name), join(output, name));
  }
  sizes['collection script total'] = {
    bytes: later.reduce((sum, part) => sum + part.length, 0),
    gzip_bytes: later.reduce((sum, part) => sum + bytes(part).gzip_bytes, 0)
  };
  if (sizes['collection script total'].bytes > 30 * KB || sizes['collection script total'].gzip_bytes > 12 * KB) fail('Collection scripts', 'bytes', 'Combined scripts exceed budget');

  const source = await readFile(join(here, 'index.html'), 'utf8');
  if (!source.startsWith('---\npublished: false\nsitemap: false\n---\n')) fail('Preview page', 'front matter', 'Missing unpublished gate');
  const page = source.split('---\n').slice(2).join('---\n');
  await writeFile(join(output, 'index.html'), page);
  sizes['index.html'] = bytes(Buffer.from(page));
  const css = await readFile(join(here, 'preview.css'));
  await writeFile(join(output, 'preview.css'), css);
  sizes['preview.css'] = bytes(css);
  const manifest = Buffer.from(JSON.stringify({
    ...current, publication: 'local_sample', published_at: '2026-12-02T00:00:00Z', previous, policy: previewPolicy
  }) + '\n');
  sizes['manifest.json'] = verifyBudget('manifest', manifest, 'manifest.json');
  await writeFile(join(output, 'manifest.pending'), manifest);
  await rename(join(output, 'manifest.pending'), join(output, 'manifest.json'));
  return sizes;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!process.argv[2]) throw new Error('Supply a local output directory');
  console.table(await compile(process.argv[2]));
}
