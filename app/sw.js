// Bump VERSION when the app shell or one of its shared static dependencies changes.
const VERSION = 56;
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
  '/app/crypto.mjs', '/app/vault-security-gate.js', '/app/vault-backup-token.js', '/app/collection-store.js', '/app/vault-exclusive.js',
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

const PRECACHE_HASHES = {
  '/assets/css/market-tiers.css': 'ace65796954a1631841fd62bb05db6762c9a463b8156f4741acc1d33e265fc02',
  '/app/app.css': 'b4fd5519a84273e826c5503ec668b8b8612dade2c394e387a6a7a85eebe9d5a2',
  '/app/vault-secondary.css': 'f5dc1cb2de196e9402a3ae67ff0413ea12b1713de3a2082f536166810fcb13f0',
  '/app/boot-app.js': '925a85ff9a0b191b32048ae8941935d028b180175a6cba9e9d8136ffc44ee379',
  '/app/app.js': '92b3decd22578b593704f9f033a0902d25c22ebec7f909cccce05b61a3c6e98e',
  '/app/discovery.js': '11174b2d42bb8c27a631fc75c016ccf0d29dbca56049e9276d18f42080743dab',
  '/app/install.js': '9bce3fd316df7cfdebbdf7be60fcc9c0478870c120b69aac61b634e556cf00c9',
  '/app/values.mjs': '380bdc8d37aa5c9367a8bc6bda118ac998f740133f71ad42fe0c8341ee18ebc4',
  '/app/vault-organize.mjs': '55668f9bee10c6f7075f8f9d9676b6e877d72e67c68f5d6fe23e20b46cc8bb4e',
  '/app/portfolio.mjs': '306ef196b99581d51126d46b72ccb9e36281033cdfe90fad8f425184ffd9d011',
  '/app/prices.mjs': '417136cdb28d7b3efa0e4ed1d2c3b6ca74f7813a61b8f45c5e17d290ff5ebfdc',
  '/app/split-search.mjs': '7cf3d85572856cc7d908380efba52378d2c7128946ba750b1c8c1033dc06522d',
  '/app/catalogue-search.mjs': 'fa534596399648e8c758838affcada2726a1372c4ed2887509506026e859ac4d',
  '/app/price-search.mjs': '437c4e48d06ee1315ee3c562de4d4279f432e06bb34e5c439bceaa26c48ddd50',
  '/app/wishlist.mjs': '526ed8d8611be97bfbc58fbc191e7ab48213d963f5317f80705b0717451849bf',
  '/app/wishlist-view.js': '7f0ec364c845d660ea1fe112fbd4c3f58a6cc4bdd836772acd6d87168be2660c',
  '/app/backup.js': '65e93f54009639f9b2c3179732d63c425809e3a0e931ebcdb57726265029754b',
  '/app/erase.js': '01425a6f266a5b64db79662174557d7b97de222a2de5e12e7d39a2ccae29f421',
  '/app/crypto.mjs': 'b6f97c1a0ae8058a39764f1a46855499e58473850ca14665896edea85daf2aaa',
  '/app/vault-security-gate.js': 'd8a4fda88092309530a55e4c4f97fbee0a49ef2892f3ea839194638fe8f86c13',
  '/app/vault-backup-token.js': '124b33c6628e7971c6ac33c43a6a8224b1159a0baf3924fd1814c0de8bfa1384',
  '/app/collection-store.js': '613fa2a70948360676da811ced6ed421d2e0a936721f2f4cecb85365f62bbcc4',
  '/app/vault-exclusive.js': '0817e01404e242e009223cc19fc11d7b14cf1614931f85fd87e0add436dcfb80',
  '/app/wrist.js': 'ac058b85735df9828d3cb850781f2c0234fd77a18e9ff84f49ca702e28f1ef72',
  '/app/milestones.js': 'f8d5c85d383178582f2f7f1a35233d8d709066ea558f7e221fb1e2c3a36badca',
  '/app/compare.js': 'c1977e0afe7ce7b9faa188471b8eaf4be670aae376940b393d55bc28248b8868',
  '/app/insights.js': 'b85e76774330ae4fadf08262537b4c32550822ac6411bb78347ec9742632058c',
  '/app/manifest.webmanifest': 'e8437420fa8a9df2e92f394e52033a8ee4d48c63e61df96abed07cc495bdca65',
  '/app/maskable-512.png': '30828c3358cca33de3d98ac811e9396a22414d1cbd3ae071f85a600d6f8ddbae',
  '/assets/img/brand/logo-mark.png': '04743636049cc51c37f5b87ad09633ef9b91e52911c9f031ba891f514693f2ed',
  '/assets/img/brand/favicon-32x32.png': '216db1d17b154c993c1df62d20b3b8a7007182a9d48118095c5548960e370c77',
  '/assets/img/brand/android-chrome-192x192.png': '0cd599d1f5fbc3492863b8f69418b79512442d46dec21f2745e29b9a2f83e506',
  '/assets/img/brand/android-chrome-512x512.png': '7f21e1d6d03f1840b9f5999c10795537224df6a76ca4865ccf70aa6cb431aa82',
  '/assets/img/brand/apple-touch-icon.png': '90a6f2ffb00a837a27943da8120870ce33c783b6da3e1e5aa9b27db909482136',
  '/assets/img/models/silhouette-sport.svg': '78037f1da29593fe690ae08da5f637f75faa64696fe37c2541c0fb1ed6fecf29',
  '/assets/img/models/silhouette-chrono.svg': '7d326c2f8f20a4b78213df1779ed25af5c4f90bf9fa30a09b0638deb87803651',
  '/assets/img/models/silhouette-dress.svg': 'd73eb7ac649bf5ecca80707466569f40d29d5eaa398441e7372a44bf5214d5b9',
  '/assets/js/vault-store.js': '8626ce7803b38ccc7fb6fd471057b7fb4b04cafc702ffff2b4191de6fefba0d2',
  '/assets/js/vault-photos.js': '938bc79adca6978bcd812b2d035de18ece16423cbac1b9d86c1f9a82692dc8b8',
  '/assets/js/vault-wear-log.js': '62981ae72b5eb51fc8ae356245adde6ec227eeb050fd2de5684306669f299660',
  '/assets/vendor/minisearch-7.2.0.mjs': 'be655f42574cbfc32f7143d8f9ed20d287a98f70d76fe16e7d422918174b5c04',
  '/watch-search/catalogue.js': '608b07050bd72a3a854838c0fc06dba647ce46604e1baa4404fc48b50f4f39da',
  '/watch-search/search-box.js': '149fdcbf7afbf4e6bd9657c42d3a2c164aa44ce4196e563f8f8c744b2069d44d',
  '/watch-search/lookup.js': 'a6ff559efa375d936775a85e61671439973145096376ea8e47ee7c73465030d2',
  '/watch-search/collection-store.js': 'e1336411586b0acd1f19ef3f13257e2eab29f394c86427f4896e278c41aba208',
  '/watch-search/collection-actions.js': '858081516782bab0d5211442f8f278c90a744939abadabd73fca10c86f41cb1c',
  '/watch-search/photos.js': '920ec556eae8d66dba0c6edf3e2d6865792677254fb8715ae80a7ebbea476690',
  '/watch-search/collection.js': 'bd558765d7d33b697ec4769e8f561a4bc92c0293e14cc5ab513e37b9f17017b0',
  '/watch-search/model.js': '855ee407068293187da74446ffe8423985702e66431acb16b4193a60a9f395ed',
  '/watch-search/data/search-index.json': '92f3c9d4d8ae7b80940367bf22487c36fc8abec01dc188bb6349d100a14569d0',
  '/watch-search/data/search-router.json': 'd8fec8951e7568e3e91b381da3ff1edb53ce8c828345b352aa9ceada9578a779',
  '/watch-search/data/photos.json': '3b564d69e4a0ffa593d3b63cbc36d9f421cbb0cdc7de0204f35b36317701ce03',
  '/watch-search/lookup/nicknames.json': 'aa0e7891629bd5b753ac10d09bfe190277dd8f207b1397a0836250b2c568e2b3',
  '/watch-search/lookup/styles.json': '2ef0c357c3bd2adeaf586476e831fdee02899ed9a54e67afc68bdf7b6745a7b2'
};

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

async function precache() {
  const index = await fetch(publicRequest(CATALOGUE));
  if (!index.ok) throw Error('Catalogue index unavailable');
  const { brands } = await index.clone().json();
  const files = brands.flatMap(brand => brand.files);
  if (!files.length || files.some(file => !brandFile.test(file))) throw Error('Invalid catalogue files');
  const verify = typeof crypto !== 'undefined' && Boolean(crypto?.subtle);
  // Fetch and verify every static file before writing to SHELL so a stale CDN edge copy aborts install cleanly.
  const verified = await Promise.all(STATIC.map(async path => {
    const response = await fetch(publicRequest(path + '?v=' + VERSION));
    if (!response.ok) throw Error('Precache failed: ' + path);
    if (verify) {
      const buf = await response.clone().arrayBuffer();
      if (path === '/app/') {
        const html = new TextDecoder().decode(buf);
        if (!html.includes('data-vault-shell="' + VERSION + '"')) throw Error('Precache shell marker mismatch: ' + path);
      } else if (path === '/app/observations.json') {
        JSON.parse(new TextDecoder().decode(buf));
      } else {
        const expected = PRECACHE_HASHES[path];
        if (!expected) throw Error('Missing precache hash: ' + path);
        const actual = await sha256Hex(buf);
        if (actual !== expected) throw Error('Precache hash mismatch: ' + path);
      }
    }
    return [new URL(path, self.location.origin).href, response];
  }));
  const cache = await caches.open(SHELL);
  await Promise.all(verified.map(([key, response]) => cache.put(key, response)));
  await cache.put(new URL(CATALOGUE, self.location.origin).href, index);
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
