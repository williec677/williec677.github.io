import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize } from './model.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const FOUNDATION_SCHEMA_VERSION = 1;
export const REVIEW_UNREVIEWED = 'unreviewed';
export const FACTORY_FIELDS = Object.freeze(['dial', 'bezel', 'bracelet', 'strap', 'case_material', 'movement']);
export const PRODUCTION_FIELDS = Object.freeze(['years', 'generation', 'discontinued', 'vintage']);
export const PRIVATE_STORES = Object.freeze(['price_history', 'ownership', 'images', 'inventory']);
export const PRIVATE_PREVIEW_KEYS = Object.freeze([
  'price', 'price_history', 'ownership', 'owner_notes', 'inventory',
  'image', 'images', 'amount_minor', 'reuse_permission', 'asking_price', 'purchase_price'
]);

export const foundationSchema = JSON.parse(
  await readFile(join(here, 'foundation-schema.json'), 'utf8')
);

export const slugId = value => normalize(value).replaceAll(' ', '-');
export const brandId = name => 'brand:' + slugId(name);
export const modelId = (name, model) => 'model:' + slugId(name) + ':' + slugId(model);
export const referenceId = (name, reference) => 'reference:' + slugId(name) + ':' + slugId(reference);
export function configurationId(existing, name, reference, feature) {
  if (existing) return existing;
  const parts = ['config', slugId(name), slugId(reference)];
  if (feature) parts.push(slugId(feature));
  return parts.join(':');
}

export function provenance(source_url = null, verified_on = null, review_status = REVIEW_UNREVIEWED) {
  return { source_url, verified_on, review_status };
}

export function fact(value = null, source_url = null, verified_on = null, review_status = REVIEW_UNREVIEWED) {
  return { value, source_url, verified_on, review_status };
}

function reviewStatus(status) {
  return status === 'verified' || status === 'editorial_approved' ? 'verified' : REVIEW_UNREVIEWED;
}

function fieldFact(field, fallbackUrl = null, fallbackDate = null, forceUnreviewed = false) {
  if (!field) return fact(null, fallbackUrl, fallbackDate, REVIEW_UNREVIEWED);
  const url = fallbackUrl;
  const date = fallbackDate;
  const status = forceUnreviewed ? REVIEW_UNREVIEWED : reviewStatus(field.status);
  return fact(field.value ?? null, url, date, status);
}

export function emptyFactory(source_url = null, verified_on = null, review_status = REVIEW_UNREVIEWED) {
  return Object.fromEntries(FACTORY_FIELDS.map(name => [name, fact(null, source_url, verified_on, review_status)]));
}

export function emptyProduction(source_url = null, verified_on = null, review_status = REVIEW_UNREVIEWED) {
  return Object.fromEntries(PRODUCTION_FIELDS.map(name => [name, fact(null, source_url, verified_on, review_status)]));
}

export function emptyPrivateStores() {
  return { price_history: [], ownership: [], images: [], inventory: [] };
}

export function emptyFoundation() {
  return {
    schema_version: FOUNDATION_SCHEMA_VERSION,
    brands: [],
    models: [],
    references: [],
    configurations: [],
    ...emptyPrivateStores()
  };
}

function sourceUrl(sources, field) {
  const ids = field?.source_ids ?? [];
  for (const id of ids) {
    const url = sources?.[id]?.url;
    if (typeof url === 'string' && url.startsWith('https://')) return url;
  }
  return null;
}

export function identityPayload(foundation) {
  const { price_history, ownership, images, inventory, ...identity } = foundation;
  return identity;
}

export function assertPublicPreviewPayload(name, value) {
  const walk = (node, path) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, path + '[' + index + ']'));
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (PRIVATE_PREVIEW_KEYS.includes(key)) {
        throw new Error(name + ' · ' + path + '.' + key + ' · Private data is not allowed in the preview');
      }
      walk(child, path + '.' + key);
    }
  };
  walk(value, '$');
}

function remember(map, id, record) {
  if (!map.has(id)) map.set(id, record);
  return map.get(id);
}

function namedAlias(label, source_url, verified_on, review_status) {
  return { label, source_url, verified_on, review_status };
}

export function buildFoundation({ seed, imported = [] } = {}) {
  const foundation = emptyFoundation();
  const brands = new Map();
  const models = new Map();
  const references = new Map();
  const configurations = new Map();
  const sources = seed?.sources ?? {};

  function addBrand(name, url, date, status) {
    const id = brandId(name);
    return remember(brands, id, { id, name, name_fact: fact(name, url, date, status) }).id;
  }

  function addModel(name, model, url, date, status, production) {
    const id = modelId(name, model);
    return remember(models, id, {
      id, brand_id: brandId(name), name: model,
      name_fact: fact(model, url, date, status),
      production: production ?? emptyProduction(url, date, status)
    }).id;
  }

  function addReference(name, model, reference, url, date, status, extras = {}) {
    const id = referenceId(name, reference);
    if (!references.has(id)) {
      references.set(id, {
        id, brand_id: brandId(name), model_id: modelId(name, model),
        reference_number: reference,
        reference_number_fact: fact(reference, url, date, status),
        aliases: [],
        alternate_formats: [],
        nicknames: [],
        production: extras.production ?? emptyProduction(url, date, status)
      });
    }
    const record = references.get(id);
    const merge = (list, values, kindStatus) => {
      const seen = new Set(list.map(item => normalize(item.label)));
      for (const label of values ?? []) {
        if (!label || seen.has(normalize(label))) continue;
        seen.add(normalize(label));
        list.push(namedAlias(label, url, date, kindStatus));
      }
    };
    merge(record.aliases, extras.aliases, status);
    merge(record.alternate_formats, extras.alternate_formats, status);
    merge(record.nicknames, extras.nicknames, extras.nickname_status ?? status);
    return id;
  }

  if (seed?.entries) {
    for (const entry of seed.entries) {
      const maker = entry.maker?.value;
      if (!maker) continue;
      const family = entry.family?.value || entry.official_name?.value || maker;
      const url = sourceUrl(sources, entry.maker) ?? sourceUrl(sources, entry.official_name);
      addBrand(maker, url, null, reviewStatus(entry.maker?.status));
      addModel(maker, family, url, null, reviewStatus(entry.family?.status ?? entry.official_name?.status));
      for (const config of entry.configurations ?? []) {
        const reference = config.reference_number?.value;
        if (!reference) continue;
        const configUrl = sourceUrl(sources, config.reference_number) ?? url;
        const status = reviewStatus(config.reference_number?.status);
        const nicknames = (config.aliases ?? []).filter(alias => alias.status === 'editorial_approved').map(alias => alias.value);
        const variants = config.search_variants?.value ?? [];
        const production = emptyProduction(configUrl, null, REVIEW_UNREVIEWED);
        if (config.lifecycle?.value) {
          production.discontinued = fieldFact({
            status: config.lifecycle.status,
            value: /discontinued|historical|vintage/i.test(String(config.lifecycle.value))
          }, configUrl);
        }
        addReference(maker, family, reference, configUrl, null, status, {
          aliases: variants, alternate_formats: variants, nicknames,
          nickname_status: nicknames.length ? 'verified' : status,
          production
        });
        const factory = emptyFactory(configUrl, null, REVIEW_UNREVIEWED);
        for (const name of FACTORY_FIELDS) {
          if (config[name]) factory[name] = fieldFact(config[name], sourceUrl(sources, config[name]) ?? configUrl);
        }
        if (config.case_material) factory.case_material = fieldFact(config.case_material, sourceUrl(sources, config.case_material) ?? configUrl);
        const id = configurationId(config.id?.value, maker, reference, config.distinguishing_feature?.value);
        if (!configurations.has(id)) {
          configurations.set(id, {
            id,
            brand_id: brandId(maker),
            model_id: modelId(maker, family),
            reference_id: referenceId(maker, reference),
            factory
          });
        }
      }
    }
  }

  for (const row of imported) {
    const maker = row.maker;
    const model = (row.family && String(row.family).trim()) || row.official_name;
    const reference = row.reference_number;
    if (!maker || !model || !reference) continue;
    const url = row.source_url ?? null;
    const date = row.read_on ?? null;
    addBrand(maker, url, date, REVIEW_UNREVIEWED);
    addModel(maker, model, url, date, REVIEW_UNREVIEWED, emptyProduction(url, date, REVIEW_UNREVIEWED));
    addReference(maker, model, reference, url, date, REVIEW_UNREVIEWED, {
      aliases: row.aliases ?? [],
      alternate_formats: row.aliases ?? [],
      nicknames: row.nicknames ?? []
    });
    const id = configurationId(row.id, maker, reference, row.distinguishing_feature);
    if (!configurations.has(id)) {
      configurations.set(id, {
        id,
        brand_id: brandId(maker),
        model_id: modelId(maker, model),
        reference_id: referenceId(maker, reference),
        factory: emptyFactory(url, date, REVIEW_UNREVIEWED)
      });
    }
  }

  foundation.brands = [...brands.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  foundation.models = [...models.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  foundation.references = [...references.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  foundation.configurations = [...configurations.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  return foundation;
}

export function importedEntriesAreUnreviewed(foundation) {
  const facts = [];
  const collect = node => {
    if (!node || typeof node !== 'object') return;
    if (Object.hasOwn(node, 'review_status')) facts.push(node);
    if (Array.isArray(node)) node.forEach(collect);
    else Object.values(node).forEach(collect);
  };
  collect(foundation);
  return facts.every(item => item.review_status === REVIEW_UNREVIEWED);
}
