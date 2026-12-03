import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, rename, copyFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { normalize, priceRejection, titleFor, visiblePrice } from './model.mjs';
import { SCHEMA_VERSION, previewPolicy } from './policy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(await readFile(join(here, 'schema.json'), 'utf8'));
export const seed = JSON.parse(await readFile(join(here, 'review.json'), 'utf8'));
const statuses = new Set(['verified', 'editorial_approved', 'assigned', 'unknown', 'needs_source']);
const forbiddenImages = new Set(['rolex-submariner.webp', 'rolex-datejust.webp', 'rolex-daytona.webp', 'tissot-prx-40.webp', 'seiko-5-sports-srpd-lineup.webp']);
const value = field => field?.value;
const confirmed = field => field?.status === 'verified' && typeof value(field) === 'string' && value(field).trim();
const fail = (id, field, reason) => { throw new Error(id + ' · ' + field + ' · ' + reason); };

const approvedAliases = new Map([
  ['batman', 'rolex-126710blnr-oyster'], ['batgirl', 'rolex-126710blnr-jubilee'],
  ['coke', 'rolex-16710-red-black'], ['pepsi', 'rolex-16710-red-blue']
]);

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
      if (value(entry.publication) === 'private_only' || value(source.publication) !== 'local_sample') continue;
      for (const field of ['official_name', 'reference_number']) {
        if (!confirmed(source[field])) fail(id, field, 'Local sample identity requires confirmed evidence in the plan');
      }
      const maker = value(entry.maker);
      const record = {
        id, maker, official_name: value(source.official_name), reference_number: value(source.reference_number)
      };
      if (confirmed(source.maker_product_code)) record.maker_product_code = value(source.maker_product_code);
      if (confirmed(source.distinguishing_feature)) record.distinguishing_feature = value(source.distinguishing_feature);
      if (Array.isArray(value(source.search_variants))) record.search_variants = value(source.search_variants);
      record.historical = id.startsWith('rolex-16710-') || id.startsWith('omega-') || id.startsWith('rolex-16610lv-');
      record.shard = normalize(maker).replaceAll(' ', '_');
      assertIdentity(record, labels);
      records.push(record);
      details[record.shard] ??= {};
      details[record.shard][id] = {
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
  return { index: { records, aliases, articles }, details };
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

export async function compile(output, input = seed) {
  const compiled = project(input);
  await mkdir(output, { recursive: true });
  const sizes = {};
  async function release(version, index, details) {
    const files = {};
    async function put(name, object, category) {
      const data = Buffer.from(JSON.stringify(object) + '\n');
      const path = 'releases/' + version + '/' + name;
      const size = verifyBudget(category, data, path);
      await mkdir(dirname(join(output, path)), { recursive: true });
      await writeFile(join(output, path), data);
      files[name] = { path, sha256: digest(data), ...size };
      sizes[path] = size;
    }
    await put('index.json', index, 'index');
    for (const [maker, shard] of Object.entries(details)) await put(maker + '.json', shard, 'shard');
    return { schema_version: SCHEMA_VERSION, catalog_version: version, files };
  }
  const version = 'sample-' + digest(Buffer.from(JSON.stringify(compiled))).slice(0, 16);
  let prior = null;
  try {
    prior = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const previous = prior?.catalog_version === version ? prior.previous
    : prior ? { schema_version: prior.schema_version, catalog_version: prior.catalog_version, files: prior.files }
      : await release('sample-0', { records: [], aliases: [], articles: [] }, {});
  const current = await release(version, compiled.index, compiled.details);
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

  const source = await readFile(join(here, 'index.html'), 'utf8');
  if (!source.startsWith('---\npublished: false\nsitemap: false\n---\n')) fail('Preview page', 'front matter', 'Missing unpublished gate');
  await writeFile(join(output, 'index.html'), source.split('---\n').slice(2).join('---\n'));
  await copyFile(join(here, 'preview.css'), join(output, 'preview.css'));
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
