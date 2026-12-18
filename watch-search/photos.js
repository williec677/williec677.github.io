import { display, normalize, referenceKey, stylesOf } from './lookup.js';

const imagePath = /^\/assets\/img\/(?:watches|models)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.webp$/;
const photoId = /^[a-z0-9-]+$/;
export const photoIdentityFields = ['maker', 'collection', 'model', 'reference', 'product_code', 'metal', 'dial', 'bezel', 'bracelet'];
const kinds = ['own', 'open_license', 'brand_cleared', 'brand_uncleared', 'illustration'];
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const label = value => normalize(value).trim().replace(/\s+/g, ' ');
const present = value => value != null && (typeof value !== 'string' || value.trim() !== '');
const models = '/assets/img/models/';
let photoRequest;

export function validPhotos(data) {
  if (data?.format !== 'mrtictoctalk.watch-photos' || data.version !== 2 || !object(data.photos) ||
      'matches' in data || 'brands' in data || !Array.isArray(data.takedown) || !data.takedown.every(nonempty)) return false;
  const codes = new Set(), files = new Set();
  for (const [id, photo] of Object.entries(data.photos)) {
    if (!photoId.test(id) || !object(photo) || !object(photo.watch) ||
        Object.keys(photo.watch).length !== photoIdentityFields.length ||
        !photoIdentityFields.every(field => nonempty(photo.watch[field])) ||
        ![photo.file, photo.thumb].every(path => typeof path === 'string' && imagePath.test(path) && !files.has(path)) ||
        ![photo.width, photo.height].every(n => Number.isInteger(n) && n > 0 && n <= 3000) ||
        !['alt', 'credit', 'author', 'license', 'license_url', 'source_url'].every(key => nonempty(photo[key])) ||
        !kinds.includes(photo.kind) || !['ok', 'hold'].includes(photo.status) ||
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
    return (!requireAll || supplied.length > 0) && supplied.every(value =>
      typeof value === 'string' && expected.some(candidate => nonempty(candidate) && label(value) === label(candidate)));
  };
  return nonempty(record.model) &&
    agrees([watch.maker, watch.brand], record.maker) &&
    agrees([watch.reference], record.reference, requireAll ? undefined : record.product_code) &&
    agrees([watch.product_code], record.product_code) &&
    agrees([watch.collection], record.collection) &&
    agrees([watch.model], record.model) &&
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
function thumbnailBlob(path) {
  if (!blobs.has(path)) {
    blobs.set(path, fetch(path, { mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(response => response.ok ? response.blob() : null)
      .then(blob => blob ? URL.createObjectURL(blob) : null).catch(() => null));
  }
  return blobs.get(path);
}

// All approved register thumbnails are requested together. A visitor's saved watches never select a request.
export function preparePhotos(data) {
  for (const [id, photo] of Object.entries(data.photos)) {
    if (eligiblePhoto(data, id)) thumbnailBlob(photo.thumb);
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
    blobs.get(photo.thumb)?.then(apply);
  } else apply(large ? photo.src : photo.thumb);
}

export function watchPhoto(watch, { size = 96, large = false, privateView = false, caption = false, badge = false, context, data } = {}) {
  const frame = document.createElement('figure');
  frame.className = 'watch-photo';
  const img = document.createElement('img');
  img.width = img.height = size;
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => {
    if (img.getAttribute('src') !== initial.src) paintPhoto(img, initial);
  });
  frame.append(img);
  const initial = fallback(watch, context?.styles);
  paintPhoto(img, initial);
  const render = (photos, lookups) => {
    const photo = photoFor(watch, photos, lookups);
    if (privateView && !blobs.size) preparePhotos(photos);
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
  if (data) render(data, context);
  else if (!privateView || context) {
    loadPhotos().then(photos => render(photos, context)).catch(() => {});
  }
  return frame;
}

export function savedPhoto(watch, size, caption = false) {
  const frame = watchPhoto(watch, { size, privateView: true });
  loadPhotoContext().then(async context => {
    if (!frame.isConnected) return;
    const data = await loadPhotos();
    frame.replaceChildren(...watchPhoto(watch, { size, caption, privateView: true, context, data }).childNodes);
  }).catch(() => {});
  return frame;
}
