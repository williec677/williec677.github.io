import { normalize, referenceKey, stylesOf } from './lookup.js';

const imagePath = /^\/assets\/img\/(?:watches|models)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.webp$/;
const photoId = /^[a-z0-9-]+$/;
// Photos are matched only to one exact catalogue product code (reference + dial + bezel + bracelet).
const scopes = ['product'];
const kinds = ['own', 'open_license', 'brand_cleared', 'brand_uncleared', 'illustration'];
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const label = value => normalize(value).trim();
const models = '/assets/img/models/';
let photoRequest;

export function validPhotos(data) {
  if (data?.format !== 'mrtictoctalk.watch-photos' || data.version !== 1 || !object(data.photos) ||
      !Array.isArray(data.matches) || !object(data.brands) || !Array.isArray(data.takedown)) return false;
  const hasPhoto = id => typeof id === 'string' && Object.hasOwn(data.photos, id);
  for (const [id, photo] of Object.entries(data.photos)) {
    if (!photoId.test(id) || !object(photo) ||
        ![photo.file, photo.thumb].every(path => typeof path === 'string' && imagePath.test(path)) ||
        ![photo.width, photo.height].every(n => Number.isInteger(n) && n > 0 && n <= 3000) ||
        !['alt', 'credit', 'author', 'license', 'license_url', 'source_url'].every(key => nonempty(photo[key])) ||
        !kinds.includes(photo.kind) || !['ok', 'hold'].includes(photo.status) ||
        photo.kind === 'brand_uncleared' && photo.status !== 'hold' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(photo.checked_on)) return false;
  }
  return Object.values(data.brands).every(hasPhoto) &&
    data.takedown.every(nonempty) &&
    data.matches.every(match => object(match) && hasPhoto(match.photo) && nonempty(match.maker) && nonempty(match.family) &&
      scopes.includes(match.level) && Array.isArray(match.product_codes) && match.product_codes.length === 1 &&
      match.product_codes.every(nonempty) && match.model === undefined && match.references === undefined);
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

export function eligiblePhoto(data, id, maker = '') {
  const entry = data && Object.hasOwn(data.photos, id) && data.photos[id];
  return entry?.status === 'ok' && !data.takedown.some(value => label(value) === id || label(value) === label(maker));
}

export function clearPhotoAfterIdentityEdit(watch, original) {
  if (!original || !['brand', 'model', 'reference'].some(key => watch[key] !== original[key])) return;
  delete watch.photo_id;
  if (watch.matched_by !== 'none') delete watch.matched_by;
  delete watch.collection;
  delete watch.specs;
  watch.catalogue_id = null;
  watch.source = 'manual';
}

export function matchWatch(watch, context) {
  if (!context?.lookup || watch.matched_by === 'none') return null;
  const maker = label(watch.maker ?? watch.brand);
  const records = context.records;
  const saved = watch.catalogue_id && records.find(record => record.id === watch.catalogue_id);
  if (saved && (!maker || maker === label(saved.maker))) return saved;
  if (watch.maker && watch.collection) return watch;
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
  return options.sort((a, b) => a.reference.localeCompare(b.reference))[0];
}

const productKey = value => typeof value === 'string' ? value.trim().toUpperCase() : '';

// Resolve the one exact catalogue record (product code) a watch stands for, or null.
// Family, brand and model-only lookups never resolve to a record, so they never borrow a photo.
// True when a saved identity field is present and disagrees with the resolved catalogue record.
// Metal may be stored shortened ("Yellow Rolesor" for "Yellow Rolesor - combination of ...").
const agrees = (saved, actual) => label(saved) === label(actual);
const metalAgrees = (saved, actual) => agrees(saved, actual) ||
  (nonempty(actual) && label(actual).startsWith(label(saved) + ' - '));
export function identityConflicts(watch, record) {
  if (!record) return true;
  const specs = watch.specs && typeof watch.specs === 'object' ? watch.specs : {};
  const maker = watch.maker ?? watch.brand;
  if (nonempty(maker) && !agrees(maker, record.maker)) return true;
  if (nonempty(watch.reference)) {
    const ref = referenceKey(watch.reference);
    if (![record.reference, record.product_code, String(record.product_code ?? '').replace(/^M/i, '')]
      .some(value => referenceKey(value) === ref)) return true;
  }
  if (nonempty(watch.product_code) && productKey(watch.product_code) !== productKey(record.product_code)) return true;
  if (nonempty(watch.collection) && !agrees(watch.collection, record.collection)) return true;
  if (nonempty(watch.model)) {
    // A saved model is the catalogue model, or the collection when the record has no model name.
    const names = [record.model, record.collection, record.model && record.maker + ' ' + record.model,
      record.collection && record.maker + ' ' + record.collection].filter(nonempty);
    if (!names.some(name => agrees(watch.model, name))) return true;
  }
  for (const [field, value, same] of [
    ['metal', watch.metal ?? watch.case_material ?? watch.material ?? specs.metal, metalAgrees],
    ['dial', watch.dial ?? watch.dial_color ?? specs.dial, agrees],
    ['bracelet', watch.bracelet ?? watch.strap ?? specs.bracelet, agrees],
    ['bezel', watch.bezel ?? specs.bezel, agrees]
  ]) {
    if (nonempty(value) && !same(value, record[field])) return true;
  }
  return false;
}

export function exactRecord(watch, context) {
  if (watch.matched_by === 'none') return null;
  const records = Array.isArray(context?.records) ? context.records : null;
  const verified = record => record && !identityConflicts(watch, record) ? record : null;
  // Catalogue records carry their own product code and need no catalogue lookup.
  // Catalogue records have no saved catalogue_id; saved watches always carry that field.
  if (watch.product_code && watch.maker && watch.collection && !watch.catalogue_id) {
    if (records && !records.includes(watch)) {
      const hits = records.filter(record => productKey(record.product_code) === productKey(watch.product_code) &&
        label(record.maker) === label(watch.maker));
      return hits.length === 1 ? verified(hits[0]) : null;
    }
    // Without the catalogue (directory builder) the object must still be self-consistent.
    if (nonempty(watch.reference) && !referenceKey(watch.product_code).includes(referenceKey(watch.reference))) return null;
    return verified(watch);
  }
  if (watch.product_code) {
    if (!records) return null;
    const maker = label(watch.maker ?? watch.brand);
    const hits = records.filter(record => productKey(record.product_code) === productKey(watch.product_code) &&
      (!maker || label(record.maker) === maker));
    return hits.length === 1 ? verified(hits[0]) : null;
  }
  if (!records) return null;
  const maker = label(watch.maker ?? watch.brand);
  const sameMaker = record => !maker || label(record.maker) === maker;
  if (watch.id && records.includes(watch)) return verified(watch);
  if (watch.catalogue_id) {
    // A stale catalogue link never wins over a saved reference, metal, dial, bezel, bracelet or model
    // that contradicts the linked record.
    const saved = records.find(record => record.id === watch.catalogue_id);
    return saved && sameMaker(saved) ? verified(saved) : null;
  }
  if (watch.id) {
    const own = records.find(record => record.id === watch.id);
    if (own && sameMaker(own)) return verified(own);
  }
  // A saved or manual watch without a catalogue link: only an unambiguous reference (plus dial,
  // bracelet, bezel and metal when saved) may pick a product code.
  const reference = referenceKey(watch.reference);
  if (!reference || !maker) return null;
  let hits = records.filter(record => label(record.maker) === maker &&
    [record.reference, record.product_code, String(record.product_code ?? '').replace(/^M/i, '')]
      .some(value => referenceKey(value) === reference));
  const specs = watch.specs ?? {};
  for (const [field, value] of [['dial', watch.dial ?? specs.dial], ['bracelet', watch.bracelet ?? specs.bracelet],
    ['bezel', watch.bezel ?? specs.bezel], ['metal', watch.metal ?? specs.metal]]) {
    if (nonempty(value)) hits = hits.filter(record => label(record[field]) === label(value));
  }
  hits = hits.filter(record => !identityConflicts(watch, record));
  return hits.length === 1 ? hits[0] : null;
}

export function photoFor(watch, data, context) {
  const identity = watch.maker && watch.collection ? watch : matchWatch(watch, context);
  const maker = watch.maker ?? watch.brand ?? identity?.maker;
  const family = watch.collection ?? identity?.collection;
  const defaultPhoto = fallback({ ...watch, maker, collection: family }, context?.styles);
  if (!data || !maker || watch.matched_by === 'none') return defaultPhoto;
  // A stored photo_id is never trusted: the photo is always recomputed from the exact product code.
  const record = exactRecord(watch, context);
  const code = productKey(record?.product_code);
  if (!code) return defaultPhoto;
  const active = data.matches.find(match => match.level === 'product' && label(match.maker) === label(record.maker) &&
    match.product_codes.some(value => productKey(value) === code) && eligiblePhoto(data, match.photo, record.maker));
  if (!active) return defaultPhoto;
  const photo = data.photos[active.photo];
  return { ...photo, src: photo.file, matched: active.photo, level: 'product', family: record.collection, brand: record.maker };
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
    const makers = data.matches.filter(match => match.photo === id).map(match => match.maker)
      .concat(Object.keys(data.brands).filter(maker => data.brands[maker] === id));
    if (makers.some(maker => eligiblePhoto(data, id, maker))) thumbnailBlob(photo.thumb);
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
