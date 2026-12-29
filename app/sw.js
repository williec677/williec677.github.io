// Bump VERSION when the app shell or one of its shared static dependencies changes.
const VERSION = 53;
const PREFIX = 'mrtictoctalk-vault-app-';
const SHELL = PREFIX + 'shell-' + VERSION;
const PHOTOS = PREFIX + 'photos-' + VERSION;
const PHOTO_LIMIT = 80;
const MAX_PHOTO_BYTES = 512 * 1024;
const CATALOGUE = '/watch-search/data/index.json';
const SILHOUETTE = '/assets/img/models/silhouette-sport.svg';
const STATIC = [
  "/assets/css/market-tiers.css",
  '/app/', '/app/app.css', '/app/vault-secondary.css', '/app/boot-app.js', '/app/app.js', '/app/discovery.js', '/app/install.js', '/app/values.mjs', '/app/vault-organize.mjs', '/app/portfolio.mjs',
  '/app/prices.mjs', '/app/split-search.mjs', '/app/catalogue-search.mjs', '/app/observations.json', '/app/price-search.mjs', '/app/wishlist.mjs', '/app/wishlist-view.js', '/app/backup.js', '/app/erase.js',
  '/app/crypto.mjs', '/app/vault-security-gate.js', '/app/collection-store.js', '/app/vault-exclusive.js',
  '/app/wrist.js', '/app/milestones.js', '/app/compare.js', '/app/insights.js', '/app/manifest.webmanifest', '/app/maskable-512.png',
  '/assets/img/brand/logo-mark.png', '/assets/img/brand/favicon-32x32.png',
  '/assets/img/brand/android-chrome-192x192.png', '/assets/img/brand/android-chrome-512x512.png',
  '/assets/img/brand/apple-touch-icon.png',
  SILHOUETTE, '/assets/img/models/silhouette-chrono.svg', '/assets/img/models/silhouette-dress.svg',
  '/assets/js/vault-store.js', '/assets/js/vault-photos.js', '/assets/js/vault-wear-log.js',
  '/assets/vendor/minisearch-7.2.0.mjs',
  '/watch-search/catalogue.js', '/watch-search/search-box.js', '/watch-search/lookup.js',
  '/watch-search/collection-store.js', '/watch-search/collection-actions.js', '/watch-search/photos.js',
  '/watch-search/collection.js', '/watch-search/model.js',
  '/watch-search/data/search-index.json', '/watch-search/data/search-router.json', '/watch-search/data/photos.json', '/watch-search/lookup/nicknames.json', '/watch-search/lookup/styles.json'
];
const brandFile = /^[a-z0-9]+(?:-[a-z0-9]+)*-[1-9]\d*\.json$/;
const photoShardFile = /^[a-z0-9-]+\.json$/;
const searchShardFile = /^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/;
const photoPath = /^\/assets\/img\/(?:watches|models)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.webp$/;
// First-party official watch photos served by GitHub Pages from the media repository.
const mediaPhotoPath = /^\/mrtictoctalk-watch-media\/[a-z0-9-]+\/[a-z0-9-]+\.webp$/;
// Verified watch photos pinned to a commit of the media repository on jsDelivr only.
// Only an immutable 40-character lowercase commit SHA is accepted; mutable @vN tags are not pinned.
const cdnPhoto = /^https:\/\/cdn\.jsdelivr\.net\/gh\/williec677\/mrtictoctalk-watch-media@[0-9a-f]{40}\/[a-z0-9-]+\/[a-z0-9-]+\.webp$/;
const publicRequest = path => new Request(new URL(path, self.location.origin), {
  credentials: 'omit', cache: 'reload', referrerPolicy: 'no-referrer'
});

async function precache() {
  const index = await fetch(publicRequest(CATALOGUE));
  if (!index.ok) throw Error('Catalogue index unavailable');
  const { brands } = await index.clone().json();
  const files = brands.flatMap(brand => brand.files);
  if (!files.length || files.some(file => !brandFile.test(file))) throw Error('Invalid catalogue files');
  const cache = await caches.open(SHELL);
  // Precache the app shell and the compact search index. Legacy brand shards stay on demand.
  await cache.addAll(STATIC.map(publicRequest));
  await cache.put(CATALOGUE, index);
}

self.addEventListener('install', event => event.waitUntil(precache()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const keys = await caches.keys();
  const older = keys.filter(key => {
    if (!key.startsWith(PREFIX)) return false;
    const version = /^(?:shell|photos)-(\d+)$/.exec(key.slice(PREFIX.length));
    return version && Number(version[1]) < VERSION;
  });
  await Promise.all(older.map(key => caches.delete(key)));
  await self.clients.claim();
})()));
self.addEventListener('message', event => {
  if (event.data === 'activate-vault-update') event.waitUntil(self.skipWaiting());
  if (event.data?.type === 'vault-open-windows') {
    event.waitUntil((async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const paths = windows.map(client => {
        try { return new URL(client.url).pathname; } catch { return ''; }
      });
      event.ports?.[0]?.postMessage({ paths });
    })());
  }
});

let photoWrites = Promise.resolve();
async function cachedPhoto(path, remote = false, event = null) {
  const cache = await caches.open(PHOTOS);
  const cached = await cache.match(path);
  if (cached) return cached;
  try {
    // Cross-origin media is fetched in CORS mode so the status and bytes can be checked before caching.
    const response = await fetch(remote ? new Request(path, {
      mode: 'cors', credentials: 'omit', cache: 'reload', referrerPolicy: 'no-referrer'
    }) : publicRequest(path));
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (response.ok && response.type !== 'opaque' && (type?.startsWith('image/') || type === 'application/octet-stream')) {
      const copy = response.clone();
      // Serialize writes so concurrent results cannot exceed the cap.
      photoWrites = photoWrites.catch(() => {}).then(async () => {
        const blob = await copy.clone().blob();
        if (blob.size < 20 || blob.size > MAX_PHOTO_BYTES) return;
        const header = new DataView(await blob.slice(0, 12).arrayBuffer());
        // A .webp URL can still return a generic error page or another binary.
        if (header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57454250 ||
          header.getUint32(4, true) !== blob.size - 8) return;
        await cache.put(path, copy);
        const keys = await cache.keys();
        for (const oldest of keys.slice(0, Math.max(0, keys.length - PHOTO_LIMIT))) await cache.delete(oldest);
      });
      if (event) {
        // Media photos are shown immediately; the cache write and 80-photo cap trim finish in the background.
        event.waitUntil(photoWrites.catch(() => {}));
      } else {
        await photoWrites.catch(() => {}); // A storage quota must not prevent displaying the photo.
      }
    }
    if (response.ok) return response;
  } catch { /* A photo may not have been viewed before going offline. */ }
  // The thumbnail loader already shows a silhouette. An empty response keeps
  // the fallback from being displayed and credited as a catalogue photo.
  return new Response(null, { status: 204 });
}

// Split search brand shards are cached the first time a public Find a Watch query routes to them,
// so repeat queries are instant and work offline. They are never precached.
async function cachedSearchShard(path) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(path);
  if (cached) return cached;
  const response = await fetch(publicRequest(path));
  if (response.ok) {
    const copy = response.clone();
    try {
      const data = await copy.clone().json();
      if (data && data.format === 'mrtictoctalk.catalogue-search-shard' && data.version === 1) {
        await cache.put(path, copy);
      }
    } catch { /* Non-JSON or quota failure must not block the response. */ }
  }
  return response;
}

async function cachedPhotoShard(path) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(path);
  if (cached) return cached;
  const response = await fetch(publicRequest(path));
  if (response.ok) {
    const copy = response.clone();
    try {
      const data = await copy.clone().json();
      if (data && data.format === 'mrtictoctalk.watch-photos-shard' && data.version === 1) {
        await cache.put(path, copy);
      }
    } catch { /* Non-JSON or quota failure must not block the response. */ }
  }
  return response;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET') return;
  if (url.origin !== self.location.origin) {
    // Only exact verified jsDelivr watch media URLs are handled; every other cross-origin request is untouched.
    // Cache both visible <img> loads (destination 'image') and Vault thumbnailBlob() CORS fetches (destination ''),
    // while ignoring other destinations (e.g. script/document). preparePhotos() never bulk-prefetches jsDelivr URLs.
    if ((request.destination === 'image' || request.destination === '') && !url.search && !url.hash &&
        url.href.startsWith('https://cdn.jsdelivr.net/gh/williec677/mrtictoctalk-watch-media@') &&
        cdnPhoto.test(url.href)) {
      event.respondWith(cachedPhoto(url.href, true, event));
    }
    return;
  }
  const path = url.pathname;
  const home = request.mode === 'navigate' && (path === '/app' || path === '/app/' || path === '/app/index.html');
  if (request.mode === 'navigate' && !home || url.search && !home) return;
  if (home || STATIC.includes(path) || path === CATALOGUE ||
      path.startsWith('/watch-search/data/') && brandFile.test(path.slice('/watch-search/data/'.length))) {
    event.respondWith(caches.open(SHELL).then(async cache => {
      const cached = await cache.match(home ? '/app/' : path);
      if (cached) return cached;
      const response = await fetch(request);
      // Cache a brand shard only after the app asks for that one file.
      if (response.ok && !home && path.startsWith('/watch-search/data/') &&
          brandFile.test(path.slice('/watch-search/data/'.length))) {
        cache.put(path, response.clone()).catch(() => {});
      }
      return response;
    }));
  } else if (path.startsWith('/watch-search/data/search-shards/') && searchShardFile.test(path.slice('/watch-search/data/search-shards/'.length))) {
    event.respondWith(cachedSearchShard(path));
  } else if (path.startsWith('/watch-search/data/photos/') && photoShardFile.test(path.slice('/watch-search/data/photos/'.length))) {
    event.respondWith(cachedPhotoShard(path));
  } else if (photoPath.test(path) || mediaPhotoPath.test(path)) {
    event.respondWith(cachedPhoto(path, false, mediaPhotoPath.test(path) ? event : null));
  }
});
