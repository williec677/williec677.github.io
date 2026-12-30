// Bump VERSION when the app shell or one of its shared static dependencies changes.
const VERSION = 54;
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
  '/app/boot-app.js': '8ba1a8ea8ffe1117b2e059cf1e2aef382bedb56664bb72fe53bde609534c93ab',
  '/app/app.js': '2dd9bea9a4bad1b00db23448ddf179afdff648ca48377696933f5dd16f4f8ba3',
  '/app/discovery.js': '8256608af993aaa6d8b9be8058bbd3fc2dab27d331adf895e60db4ffde525711',
  '/app/install.js': '096ec38d10848a08d7feebeb724a06ce1e60c670e532d948fb09c3d660b7ebfd',
  '/app/values.mjs': '118acdbabc4058eff984460615d6573f25d2c1eac0d22ebf70066722bf7b734c',
  '/app/vault-organize.mjs': 'e6d63354426d8288a5d91ccc100988d46c5a8f700d0213700a267996d23df15d',
  '/app/portfolio.mjs': 'fa526151e9eac339d4f5a5724a6ad55cdbbdde2c4ec183a2a1839fe7ec74ba67',
  '/app/prices.mjs': 'd486271719f6a3eff47e273cb031e388c67c4f0ce2054132750bddcfd02c2806',
  '/app/split-search.mjs': '90afa9e65cfe29c222d298be7a7e7e1f73ffec22f0c10908964a7c35f598ecd9',
  '/app/catalogue-search.mjs': '9417f31bd912f4493ecab308c918262dd1d87db6e64ddb1dc4d111e9848afb30',
  '/app/price-search.mjs': '76065ff15aaa63b07aef0851d5d00eb1431dc651120cae537bf7dfcdfe90126c',
  '/app/wishlist.mjs': '9a6236ac9b7ed6cf46100d502b544ca900f2c2b93715ee95b8ea3e06d6dd4a43',
  '/app/wishlist-view.js': '3972027bdd4fed27c13515ef9c3ab22eb7867e6a5fa24807f8f14dd7c85b80f9',
  '/app/backup.js': '5223c866258594b1cc3208c5bd70e994086a4cd4d7e0acf9039aed6faab77b68',
  '/app/erase.js': '73f24d348d99677a6f75fb764bfcb180fd75725590b1177ebee0ed052e6b0aea',
  '/app/crypto.mjs': 'aae9a828f63b7a6056c847caa5a1386efac24db08081e162865f49551a89e47f',
  '/app/vault-security-gate.js': '587dd4f90312019ed1093acf6f8161917a021b5364d1ff2acea374dae3f2adc5',
  '/app/vault-backup-token.js': 'a0e14faf61efa105a22df38b1353624e662631583cbb91fa930461b2cd58baa1',
  '/app/collection-store.js': '3c07896156f06fe15cef4967b908300e02f61291cb45b18f0922a0fe1b06f050',
  '/app/vault-exclusive.js': '10d203ea65629694c11a2fbdbf0c9739e90878d5ec420b05dc0caae429ce0b15',
  '/app/wrist.js': '6fd5637384d2ba8f5ab0e7a04fc2b5d37d636e69287d4359c300bdf942dca3c5',
  '/app/milestones.js': 'b0353c415d06ee2700c33a92287cc386c1774856fb7e326919a841d4a0289620',
  '/app/compare.js': '787d5c7a8a30f8dbd4f4b486a03bd66cce43ade65661e239e4dddb9bb2787dfb',
  '/app/insights.js': '1a0048b8dfeb4c722c087cae804450998fe0b7270e051af177a23674f8379139',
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
  '/assets/js/vault-store.js': '42c8d94bc7c0ab45d57f4a45e3b71f3b7eb8239b59e1b5799537d6d1b223fc81',
  '/assets/js/vault-photos.js': 'b0ce6562274eb80be668fe7ef642933344ba2d28fa7f8e90ad4881b67cf08fdb',
  '/assets/js/vault-wear-log.js': '4595d338a2d84b7ba456fb66776881c56a4da40715e003668df0cb698a7ca426',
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
