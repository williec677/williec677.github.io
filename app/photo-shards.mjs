// Keeps Collector's Vault from downloading every brand photo shard at once.
//
// watch-search/photos.js loads every declared brand shard together in private views (Private Vault, Wishlist,
// saved watch cards and the Add search cards) so that a visitor's saved watches never decide which shard is
// requested. With 34 brand shards live that means several megabytes whenever a saved or searched watch is shown.
// This module wraps fetch inside the /app/ page only. When photos.js asks for every shard, a shard reaches the
// network only if a saved collection or Wishlist watch belongs to that brand, or a watch card of that brand is on
// the page (for example Add search results). Requests made for one brand on demand always pass through unchanged.
// Public pages never load this module.

const SHARD_PATH = /^\/watch-search\/data\/photos\/([a-z0-9-]+)\.json$/;
const COLLECTION_KEY = 'mrtictoctalk:collection:v1';
const WISHLIST_KEY = 'mrtictoctalk:app-wishlist:v1';
const LEGACY_KEYS = ['mrtictoctalk:my-collection', 'mrtictoctalk:/collector-vault/:v2'];
const LEGACY_PREFIX = 'mrtictoctalk:/collector-vault/:v1:';
const SETTLE_MS = 50;

export const brandSlug = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

const object = value => value && typeof value === 'object' && !Array.isArray(value);

function watchesOf(value) {
  if (Array.isArray(value)) return value.flatMap(entry => Array.isArray(entry) ? entry : [entry]);
  if (!object(value)) return [];
  return ['watches', 'conflicts', 'held'].flatMap(key => Array.isArray(value[key]) ? value[key] : [])
    .flatMap(entry => Array.isArray(entry) ? entry : [entry])
    .flatMap(entry => object(entry) && object(entry.record) ? [entry, entry.record] : [entry]);
}

function addWatchBrands(brands, watch) {
  if (!object(watch)) return;
  for (const name of [watch.brand, watch.maker, watch.vault?.brand, watch.vault?.maker]) {
    const slug = brandSlug(name);
    if (slug) brands.add(slug);
  }
  // Catalogue ids start with the brand slug, for example "audemars-piguet-...".
  if (typeof watch.catalogue_id === 'string' && watch.catalogue_id) brands.add('id:' + watch.catalogue_id.toLowerCase());
}

// Brand slugs of every watch saved on this device (collection, legacy copies and Wishlist).
export function savedBrands(storage) {
  const brands = new Set();
  let store = storage;
  try { store ??= globalThis.localStorage; } catch { return brands; }
  if (!store) return brands;
  const read = key => { try { const raw = store.getItem(key); return raw === null ? null : JSON.parse(raw); } catch { return null; } };
  for (const key of [COLLECTION_KEY, WISHLIST_KEY, ...LEGACY_KEYS]) {
    for (const watch of watchesOf(read(key))) addWatchBrands(brands, watch);
  }
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(LEGACY_PREFIX)) addWatchBrands(brands, read(key));
    }
  } catch { /* Storage that cannot be listed simply adds no brands. */ }
  return brands;
}

function brandSaved(brands, brand) {
  if (brands.has(brand)) return true;
  for (const entry of brands) {
    if (entry.startsWith('id:' + brand + '-')) return true;
    // A saved brand written with extra words, such as "Omega Watches", still names its shard.
    if (!entry.startsWith('id:') && (entry.startsWith(brand + '-') || entry.endsWith('-' + brand))) return true;
  }
  return false;
}

// Text of the watch cards on the page, padded with '-' so a brand slug matches whole words only.
export function shownText(doc = globalThis.document) {
  if (!doc?.querySelectorAll) return '';
  const parts = [];
  for (const figure of doc.querySelectorAll('figure.watch-photo')) {
    const card = figure.closest('li, article, dialog, .card, .detail-overview') ?? figure.parentElement ?? figure;
    parts.push(brandSlug(card.textContent));
  }
  return '-' + parts.join('-') + '-';
}

const shownIn = (text, brand) => text.includes('-' + brand + '-');

// photos.js asks for every shard only from loadAllPhotoShards, which appears in the call stack.
const loadsEveryShard = stack => /\bloadAllPhotoShards\b/.test(stack);

export function installPhotoShardGate({ target = globalThis, storage, stack = () => String(new Error().stack ?? ''),
  settleMs = SETTLE_MS } = {}) {
  if (target.__vaultPhotoShardGate || typeof target.fetch !== 'function') return target.__vaultPhotoShardGate;
  const nativeFetch = target.fetch;
  const base = target.location?.href ?? 'https://mrtictoctalk.com/app/';
  const origin = new URL(base).origin;
  const loaded = new Map(); // brand -> Promise of a buffered shard response
  const stats = { passed: [], served: [], skipped: [], deduped: [] };

  const network = (brand, input, init) => {
    if (loaded.has(brand)) {
      stats.deduped.push(brand);
    } else {
      stats.served.push(brand);
      loaded.set(brand, nativeFetch.call(target, input, init).then(async response => {
        if (!response.ok) throw Object.assign(new Error('shard unavailable'), { response });
        const body = await response.arrayBuffer();
        return { body, status: response.status, statusText: response.statusText, headers: [...response.headers] };
      }).catch(error => { loaded.delete(brand); throw error; }));
    }
    return loaded.get(brand).then(
      shard => new Response(shard.body.slice(0), { status: shard.status, statusText: shard.statusText, headers: shard.headers }),
      error => { if (error?.response) return error.response; throw error; });
  };

  const gate = function fetch(input, init) {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    let url;
    try { url = new URL(raw, base); } catch { return nativeFetch.call(target, input, init); }
    const method = String(init?.method ?? (typeof input === 'object' && input !== null ? input.method : undefined) ?? 'GET').toUpperCase();
    const match = url.origin === origin && method === 'GET' && !url.search ? SHARD_PATH.exec(url.pathname) : null;
    if (!match || !loadsEveryShard(stack())) {
      if (match) stats.passed.push(match[1]);
      return nativeFetch.call(target, input, init);
    }
    const brand = match[1];
    if (brandSaved(savedBrands(storage), brand) || loaded.has(brand)) return network(brand, input, init);
    // The card that triggered the request may not be attached to the page yet, so decide after rendering settles.
    return new Promise(resolve => setTimeout(resolve, settleMs)).then(() => {
      if (brandSaved(savedBrands(storage), brand) || loaded.has(brand) || shownIn(shownText(target.document), brand)) {
        return network(brand, input, init);
      }
      stats.skipped.push(brand);
      // photos.js treats a failed shard as unavailable and keeps the other shards usable.
      return new Response(null, { status: 404, statusText: 'Photo shard not needed for this view' });
    });
  };
  gate.stats = stats;
  gate.nativeFetch = nativeFetch;
  target.fetch = gate;
  Object.defineProperty(target, '__vaultPhotoShardGate', { value: gate, configurable: true });
  return gate;
}
