import { display, normalize, referenceKey, slug, stylesOf } from './lookup.js';

const imagePath = /^\/assets\/img\/(?:watches|models)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.webp$/;
// Official brand photos may also be served from the dedicated media repository, pinned to one commit or tag on jsDelivr.
// Only immutable refs are accepted: a full 40 character commit SHA or a version tag such as v1 or v1.0.0.
const cdnPath = /^https:\/\/cdn\.jsdelivr\.net\/gh\/williec677\/mrtictoctalk-watch-media@(?:[0-9a-f]{40}|v\d+(?:\.\d+){0,2})\/[a-z0-9-]+\/[a-z0-9-]+\.webp$/;
// Sharded official photos are served first party by GitHub Pages for the media repository, under the site's own domain.
// Only the exact repository path is accepted: no query string, fragment, uppercase or nested folders.
const pagesPath = /^https:\/\/mrtictoctalk\.com\/mrtictoctalk-watch-media\/[a-z0-9-]+\/[a-z0-9-]+\.webp$/;
const imageUrl = path => typeof path === 'string' && !path.includes('..') &&
  (imagePath.test(path) || cdnPath.test(path) || pagesPath.test(path));
const photoId = /^[a-z0-9-]+$/;
const brandSlug = /^[a-z0-9-]+$/;
const shardFile = /^[a-z0-9-]+\.json$/;
export const photoIdentityFields = ['maker', 'collection', 'model', 'reference', 'product_code', 'metal', 'dial', 'bezel', 'bracelet'];
export const requiredPhotoIdentityFields = ['maker', 'collection', 'reference', 'product_code'];
const photoIdentityFieldSet = new Set(photoIdentityFields);
const kinds = ['own', 'open_license', 'brand_cleared', 'brand_uncleared', 'illustration'];
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const label = value => normalize(value).trim().replace(/\s+/g, ' ');
const present = value => value != null && (typeof value !== 'string' || value.trim() !== '');
const models = '/assets/img/models/';
let photoRequest;

function validEntries(photos) {
  const codes = new Set(), files = new Set();
  for (const [id, photo] of Object.entries(photos)) {
    if (!photoId.test(id) || !object(photo) || !object(photo.watch) ||
        !Object.keys(photo.watch).every(field => photoIdentityFieldSet.has(field) && nonempty(photo.watch[field])) ||
        !requiredPhotoIdentityFields.every(field => nonempty(photo.watch[field])) ||
        ![photo.file, photo.thumb].every(path => imageUrl(path) && !files.has(path)) ||
        ![photo.width, photo.height].every(n => Number.isInteger(n) && n > 0 && n <= 3000) ||
        !['alt', 'credit', 'author', 'license', 'license_url', 'source_url'].every(key => nonempty(photo[key])) ||
        // The rights kind is optional: public photo records omit it, and display never depends on it.
        !(photo.kind === undefined || kinds.includes(photo.kind)) || !['ok', 'hold'].includes(photo.status) ||
        photo.kind === 'brand_uncleared' && photo.status !== 'hold' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(photo.checked_on)) return false;
    const code = label(photo.watch.product_code);
    if (codes.has(code) || photo.file === photo.thumb) return false;
    codes.add(code);
    files.add(photo.file);
    files.add(photo.thumb);
  }
  return true;
}

// Optional per-brand shards: { "grand-seiko": "grand-seiko.json" }. Omitted shards keep the plain v2 manifest valid.
function validShardMap(shards) {
  return shards === undefined || object(shards) &&
    Object.entries(shards).every(([brand, file]) => brandSlug.test(brand) && typeof file === 'string' && shardFile.test(file));
}

export function validPhotos(data) {
  return data?.format === 'mrtictoctalk.watch-photos' && data.version === 2 && object(data.photos) &&
    !('matches' in data) && !('brands' in data) && Array.isArray(data.takedown) && data.takedown.every(nonempty) &&
    validShardMap(data.shards) && validEntries(data.photos);
}

export function validPhotoShard(data, brand) {
  return typeof brand === 'string' && brandSlug.test(brand) && data?.format === 'mrtictoctalk.watch-photos-shard' &&
    data.version === 1 && data.brand === brand && object(data.photos) &&
    !('matches' in data) && !('brands' in data) && validEntries(data.photos) &&
    Object.values(data.photos).every(photo => slug(photo.watch.maker) === brand);
}

export function photoBrandSlug(brandOrMaker) {
  const value = slug(brandOrMaker);
  return brandSlug.test(value) ? value : '';
}

const shardRequests = new Map();
const mergedShards = new WeakMap();

// Adds one validated shard to the root manifest in place. Root entries always win, and the root takedown list is kept,
// so a takedown by watch id or maker name also blocks shard photos.
function mergeShard(data, shard) {
  const codes = new Set(Object.values(data.photos).map(photo => label(photo.watch.product_code)));
  const files = new Set(Object.values(data.photos).flatMap(photo => [photo.file, photo.thumb]));
  for (const [id, photo] of Object.entries(shard.photos)) {
    const code = label(photo.watch.product_code);
    if (Object.hasOwn(data.photos, id) || codes.has(code) || files.has(photo.file) || files.has(photo.thumb)) continue;
    data.photos[id] = photo;
    codes.add(code);
    files.add(photo.file);
    files.add(photo.thumb);
  }
  return data;
}

// Loads one brand's photo shard on demand. Brands without a shard return the manifest unchanged with no network request.
export async function loadBrandPhotos(brandOrMaker, { data } = {}) {
  data ??= await loadPhotos();
  const brand = photoBrandSlug(brandOrMaker);
  const file = brand && object(data?.shards) && Object.hasOwn(data.shards, brand) ? data.shards[brand] : undefined;
  if (typeof file !== 'string' || !shardFile.test(file) || !validPhotos(data)) return data;
  let loaded = mergedShards.get(data);
  if (!loaded) mergedShards.set(data, loaded = new Set());
  if (loaded.has(brand)) return data;
  const url = brand + ' ' + new URL('./data/photos/' + file, import.meta.url).href;
  if (!shardRequests.has(url)) {
    shardRequests.set(url, fetch(url.slice(brand.length + 1), {
      mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000)
    }).then(async response => {
      if (!response.ok) throw new Error('The watch photos could not load.');
      const shard = await response.json();
      if (!validPhotoShard(shard, brand)) throw new Error('The watch photos could not be read.');
      return shard;
    }).catch(error => {
      shardRequests.delete(url);
      throw error;
    }));
  }
  const shard = await shardRequests.get(url);
  if (!loaded.has(brand)) {
    mergeShard(data, shard);
    loaded.add(brand);
  }
  return data;
}

// Loads every declared shard in a fixed alphabetical order, whatever watch is shown. Private Vault views use this so
// a visitor's saved watches never decide which brand shards are requested. A shard that fails leaves the rest usable.
const privateLoads = new WeakMap();
function privateShardLoads(data) {
  if (!object(data?.shards)) return;
  if (privateLoads.has(data)) return privateLoads.get(data);
  if (!Object.keys(data.shards).some(brand => shardPending(data, brand)) || !validPhotos(data)) return;
  const loads = new Map();
  for (const brand of Object.keys(data.shards).sort()) {
    loads.set(brand, loadBrandPhotos(brand, { data }).catch(() => undefined));
  }
  privateLoads.set(data, loads);
  // Share the batch across figures, but allow failed shards to retry on a later visit.
  Promise.all(loads.values()).then(() => privateLoads.delete(data));
  return loads;
}

export async function loadAllPhotoShards(data) {
  data ??= await loadPhotos();
  const loads = privateShardLoads(data);
  if (loads) await Promise.all(loads.values());
  return data;
}

function shardPending(data, brandOrMaker) {
  const brand = photoBrandSlug(brandOrMaker);
  return Boolean(brand && object(data?.shards) && Object.hasOwn(data.shards, brand) && !mergedShards.get(data)?.has(brand));
}

export function loadPhotos() {
  photoRequest ??= fetch(new URL('./data/photos.json', import.meta.url), {
    mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000)
  }).then(async response => {
    if (!response.ok) throw new Error('The watch photos could not load.');
    const data = await response.json();
    if (!validPhotos(data)) throw new Error('The watch photos could not be read.');
    return data;
  }).catch(error => {
    photoRequest = undefined;
    throw error;
  });
  return photoRequest;
}

function fallback(watch, styles = {}) {
  const style = stylesOf(watch, styles);
  const type = style.includes('Chronograph') ? 'chrono' : style.includes('Dress') ||
    /^(1908|padellone|de ville)$/i.test(watch.collection ?? '') ? 'dress' : 'sport';
  const src = models + 'silhouette-' + type + '.svg';
  return { src, thumb: src, alt: '', credit: '', level: 'silhouette', matched: null,
    brand: watch.maker ?? watch.brand ?? '' };
}

export function eligiblePhoto(data, id) {
  const entry = data && Object.hasOwn(data.photos, id) && data.photos[id];
  return entry?.status === 'ok' && !data.takedown.some(value =>
    label(value) === id || label(value) === label(entry.watch.maker));
}

const specificationAliases = {
  metal: ['metal', 'case_material', 'material'], dial: ['dial', 'dial_color'],
  bracelet: ['bracelet', 'strap'], bezel: ['bezel']
};

function clearCatalogueFields(watch) {
  for (const key of ['maker', 'product_code', 'photo_id', 'collection', 'specs', ...Object.values(specificationAliases).flat()]) {
    watch[key] = undefined;
  }
}

export function clearPhotoAfterIdentityEdit(watch, original) {
  if (!original || !['brand', 'model', 'reference'].some(key => watch[key] !== original[key])) return;
  clearCatalogueFields(watch);
  if (watch.matched_by !== 'none') watch.matched_by = undefined;
  watch.catalogue_id = null;
  watch.source = 'manual';
}

export function catalogueSpecs(record) {
  const specs = {
    dial: record.dial, bezel: record.bezel, bracelet: record.bracelet,
    size: record.case_size_mm ? record.case_size_mm + ' mm' : '', metal: record.metal
  };
  return Object.fromEntries(Object.entries(specs).filter(([, value]) => value).map(([key, value]) => [key, display(value)]));
}

export function confirmedWatch(watch, record) {
  if (!nonempty(record.model)) throw new Error('The catalogue match is missing a model name.');
  const identity = {
    brand: record.maker, model: record.model, reference: record.reference,
    catalogue_id: record.id, product_code: record.product_code, collection: record.collection,
    specs: catalogueSpecs(record), matched_by: 'you'
  };
  const updated = { ...watch };
  clearCatalogueFields(updated);
  if (watch.vault) {
    updated.vault = { ...watch.vault };
    clearCatalogueFields(updated.vault);
    Object.assign(updated.vault, identity);
  }
  return { ...updated, ...identity };
}

function identityAgrees(watch, record, requireAll = false) {
  const agrees = (values, ...expected) => {
    const supplied = values.filter(present);
    const hasExpected = expected.some(nonempty);
    if (!hasExpected) return supplied.length === 0;
    return (!requireAll || supplied.length > 0) && supplied.every(value =>
      typeof value === 'string' && expected.some(candidate => nonempty(candidate) && label(value) === label(candidate)));
  };
  return (record.model === undefined || nonempty(record.model)) &&
    agrees([watch.maker, watch.brand], record.maker) &&
    agrees([watch.reference], record.reference, requireAll ? undefined : record.product_code) &&
    agrees([watch.product_code], record.product_code) &&
    agrees([watch.collection], record.collection) &&
    agrees([watch.model], record.model, !requireAll && !nonempty(record.model) ? record.collection : undefined) &&
    Object.entries(specificationAliases).every(([key, fields]) =>
      agrees([...fields.map(field => watch[field]), watch.specs?.[key]], record[key]));
}

export function exactRecord(watch, context) {
  if (!context?.records || watch.matched_by === 'none') return null;
  if (present(watch.catalogue_id)) {
    const record = context.records.find(entry => entry.id === watch.catalogue_id);
    return record && identityAgrees(watch, record) ? record : null;
  }
  // A saved reference can also contain a full maker code. A variant reference on its own is ambiguous.
  const code = present(watch.product_code) ? watch.product_code : watch.reference;
  if (!nonempty(code)) return null;
  const candidates = context.records.filter(record =>
    label(record.product_code) === label(code) && identityAgrees(watch, record));
  return candidates.length === 1 ? candidates[0] : null;
}

export function matchWatch(watch, context) {
  if (!context?.lookup || watch.matched_by === 'none') return null;
  if (present(watch.catalogue_id) || present(watch.product_code)) return exactRecord(watch, context);
  const maker = label(watch.maker ?? watch.brand);
  const text = [watch.brand, watch.model, watch.reference].filter(Boolean).join(' ');
  const reference = referenceKey(watch.reference);
  const search = context.lookup.query(text);
  if (!text || search.brandOnly || search.ignored.length || search.nickname && !search.nickname.available) return null;
  let options = search.watches.filter(record => (!maker || label(record.maker) === maker) &&
    (!reference || referenceKey(record.reference) === reference || referenceKey(record.product_code) === reference));
  const model = referenceKey(watch.model);
  const exactFamily = options.filter(record => model && referenceKey(record.collection) === model);
  if (exactFamily.length) options = exactFamily;
  if (!options.length) return null;
  if (new Set(options.map(record => record.maker + '\n' + record.collection)).size !== 1) return null;
  const [candidate] = options.sort((a, b) => a.reference.localeCompare(b.reference));
  return nonempty(candidate.model) ? candidate : null;
}

export function photoFor(watch, data, context) {
  const defaultPhoto = fallback(watch, context?.styles);
  if (data?.version !== 2 || watch.matched_by === 'none') return defaultPhoto;
  const record = context?.records ? exactRecord(watch, context) : !present(watch.catalogue_id) && watch;
  if (!nonempty(record?.product_code)) return defaultPhoto;
  const match = Object.entries(data.photos).find(([id, photo]) =>
    label(photo.watch.product_code) === label(record.product_code) &&
    identityAgrees(record, photo.watch, true) && eligiblePhoto(data, id));
  if (!match) return defaultPhoto;
  const [id, photo] = match;
  return { ...photo, src: photo.file, matched: id, level: 'exact', brand: photo.watch.maker };
}

const blobs = new Map();
// At most 6 sharded media thumbnail fetches run at once, so a large saved collection never floods the browser.
const CDN_FETCH_LIMIT = 6;
let cdnActive = 0;
const cdnWaiting = [];
async function withCdnSlot(task) {
  if (cdnActive >= CDN_FETCH_LIMIT) await new Promise(resolve => cdnWaiting.push(resolve));
  else cdnActive++;
  try {
    return await task();
  } finally {
    const next = cdnWaiting.shift();
    if (next) next();
    else cdnActive--;
  }
}
// One thumbnail download. Only an HTTP 200 image with bytes becomes a blob URL; HTTP 403, any other status, an empty
// body (including the service worker's offline 204) and non-image bodies return null and are never kept.
async function fetchThumbnail(path, remote) {
  const response = await fetch(path, { mode: remote ? 'cors' : 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(12000) });
  if (response.status !== 200) return null;
  const blob = await response.blob();
  if (!blob || blob.size === 0 || !/^image\//i.test(blob.type)) return null;
  return URL.createObjectURL(blob);
}
// A failed download (network error, HTTP 403 or any other non-200 status, or an empty or non-image body) is retried
// exactly once. Only a successful image is returned, so a failure can never be kept as a thumbnail.
async function loadThumbnail(path, remote) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const url = await fetchThumbnail(path, remote);
      if (url) return url;
    } catch { /* network failure: fall through to the single retry */ }
  }
  return null;
}
function thumbnailBlob(path) {
  if (!blobs.has(path)) {
    // Pages media is same-origin in production but requires CORS on alternate Vault hosts.
    const remote = cdnPath.test(path) || (pagesPath.test(path) && new URL(path).origin !== globalThis.location?.origin);
    const load = () => loadThumbnail(path, remote);
    blobs.set(path, (remote || pagesPath.test(path) ? withCdnSlot(load) : load()).then(url => {
      // Failures are dropped from memory, so the next paint tries the photo again instead of reusing a failure.
      if (!url) blobs.delete(path);
      return url;
    }).catch(() => {
      blobs.delete(path);
      return null;
    }));
  }
  return blobs.get(path);
}

// Same-origin register thumbnails are requested together so a visitor's saved watches never select a same-origin
// image request. Pages and jsDelivr thumbnails (thousands of sharded entries) are fetched on demand with
// credentials: 'omit' and referrerPolicy: 'no-referrer' to prevent browser resource exhaustion.
export function preparePhotos(data) {
  for (const [id, photo] of Object.entries(data.photos)) {
    if (eligiblePhoto(data, id) && imagePath.test(photo.thumb)) thumbnailBlob(photo.thumb);
  }
}

let contextRequest;
export function loadPhotoContext() {
  contextRequest ??= import('./search-box.js').then(module => module.searchCatalogue())
    .catch(error => { contextRequest = undefined; throw error; });
  return contextRequest;
}

export function paintPhoto(img, photo, { large = false, privateView = false } = {}) {
  const apply = src => {
    if (!src) return;
    img.alt = photo.alt;
    img.src = src;
  };
  if (privateView && photo.matched) {
    thumbnailBlob(photo.thumb).then(apply);
  } else apply(large ? photo.src : photo.thumb);
}

export function watchPhoto(watch, { size = 96, large = false, privateView = false, caption = false, badge = false, context, data, frame = document.createElement('figure') } = {}) {
  frame.className = 'watch-photo';
  const img = document.createElement('img');
  img.width = img.height = size;
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  // A photo that fails to load is requested once more before the figure falls back to its silhouette.
  const retried = new Set();
  img.addEventListener('error', () => {
    const failed = img.getAttribute('src');
    if (!failed || failed === initial.src) return;
    if (!retried.has(failed) && (pagesPath.test(failed) || cdnPath.test(failed) || imagePath.test(failed))) {
      retried.add(failed);
      img.removeAttribute('src');
      img.src = failed;
      return;
    }
    paintPhoto(img, initial);
  });
  frame.replaceChildren(img);
  const initial = fallback(watch, context?.styles);
  paintPhoto(img, initial);
  const render = (photos, lookups) => {
    const photo = photoFor(watch, photos, lookups);
    // Private views request every approved thumbnail together, including thumbnails from a shard that just loaded.
    if (privateView) preparePhotos(photos);
    for (const previous of frame.querySelectorAll('figcaption')) previous.remove();
    paintPhoto(img, photo, { large, privateView });
    if (!caption && !(badge && photo.level === 'silhouette')) return;
    const text = document.createElement('figcaption');
    if (photo.matched) {
      const credit = document.createElement('a');
      credit.href = '/photo-credits/#' + photo.matched;
      credit.textContent = 'Image: ' + photo.credit + (photo.kind === 'open_license' ? ', ' + photo.license : '');
      text.append(credit);
    } else if (photo.brand) text.append(photo.brand);
    if (text.textContent) frame.append(text);
  };
  const show = (photos, lookups) => {
    render(photos, lookups);
    // Start every private request in fixed order before selecting the promise for this figure.
    const loads = privateView ? privateShardLoads(photos) : undefined;
    const maker = watch.maker ?? watch.brand ?? (lookups?.records ? exactRecord(watch, lookups)?.maker : undefined);
    if (!shardPending(photos, maker)) return;
    const ready = privateView ? loads?.get(photoBrandSlug(maker)) : loadBrandPhotos(maker, { data: photos });
    ready?.then(merged => {
      if (merged) render(merged, lookups);
    }).catch(() => {});
  };
  if (data) show(data, context);
  else if (!privateView || context) {
    loadPhotos().then(photos => show(photos, context)).catch(() => {});
  }
  return frame;
}

export function savedPhoto(watch, size, caption = false) {
  const frame = watchPhoto(watch, { size, privateView: true });
  loadPhotoContext().then(async context => {
    if (!frame.isConnected) return;
    const data = await loadPhotos();
    if (!frame.isConnected) return;
    watchPhoto(watch, { size, caption, privateView: true, context, data, frame });
  }).catch(() => {});
  return frame;
}
