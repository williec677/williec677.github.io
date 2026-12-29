// Bump VERSION when the app shell or one of its shared static dependencies changes.
const VERSION = 55;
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
  '/app/boot-app.js': 'c15bdd91482cc59e870107505e851b4f6a9d8edb24618ad893c7da98b0bef0f7',
  '/app/app.js': '6dcec0a3a68af3167f230b0dd4a989de9af336f4f9925e7c90263000a72883d5',
  '/app/discovery.js': '068054dd38fb7fce554e3b376afadb1176b15070067127f8a68c15ba38b4b9f7',
  '/app/install.js': '66d32e99e760bcdfc31775049370f5509ff2fb1b1d65a9794435b02c7461a61d',
  '/app/values.mjs': '1dba093441a87024f3f0822d9657f0c85398a55bc993e0ea338f821c875d07c2',
  '/app/vault-organize.mjs': 'cb36e0daacd4640ee79aaefdf52ecedda59245dfe1d6b6a4972afa3c8d58c012',
  '/app/portfolio.mjs': 'fd12ac8238612b9077222b64403b71de8263f24e7455806cda2f7adcf898354f',
  '/app/prices.mjs': '8c43b93a9f4d4539e335df5ecc575df8e300f56b09b1f04fb0ff1e430092b4a6',
  '/app/split-search.mjs': '8275a63985c5952a2cf81ba9bcbd3c6ab18c1d8e8ca74fd8dfe1fb1cfef2f279',
  '/app/catalogue-search.mjs': '746eb226be3d210c8376609706325a585e12236b28835ff71b717ce29e3adc96',
  '/app/price-search.mjs': '15beec61f9e939f6b6827b41f48762d415c261b2bd35478e97e13208c0dfdf42',
  '/app/wishlist.mjs': 'c79093a54309d31c6ee64ad0d3e113d93e7cf2d6c86df8e621028af858438261',
  '/app/wishlist-view.js': 'b55315442d75314a9036d32e5f5e1a5e314fbe72aeafcc0e1debc3b7b118a5d7',
  '/app/backup.js': '4fbd1b2247b9ad5c798f552527cba35708371c0ae154062abafea0f283bbb78c',
  '/app/erase.js': '669042d1853e8eec6a9b21ea742b547e0b2af35283102cdee13f7bf3e1b808e4',
  '/app/crypto.mjs': 'eb8dd853a29bdac5fc5f1ad92c0c39a437280f63e76b944bcf0eadd0ab37d01f',
  '/app/vault-security-gate.js': '174582ad7ba850437dd1bb7b50c59c35f0dd7e46df31758e4a44e536e2fca47d',
  '/app/vault-backup-token.js': '28773f51aa0e9defac07c0f6e19316ed666f1b26a67c6bcd9521ee4e8f1aff1d',
  '/app/collection-store.js': 'ba3062f6e97b06e064f3705b10a1ca22d247aa2e6b32805068c9b938dce84c8d',
  '/app/vault-exclusive.js': 'd38dee762611a08e891ffad2ffff31c7b2458f3e9e0303c594bb126ecd267e97',
  '/app/wrist.js': '3aac2a03d022506d687e28408da83b8e499d2930f828208b82c129249429b8d3',
  '/app/milestones.js': '020695692a43e07de782ef2a9a786199ce9b6bcac7876355cb3744fca4e2e172',
  '/app/compare.js': '1950a441d1a64ef2e74a86b9877ba2fecf934a2832cbf781e6eedb4e8c6ca41d',
  '/app/insights.js': '64b060057f61d0ca446862043d95cbc88b3c67bce1638495f5e57d99a2fcc13f',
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
  '/assets/js/vault-store.js': '9f6c9e0b3a59f677828e3202d22e741d2eff5ae37c6c0c95f4a0703c1321d8a9',
  '/assets/js/vault-photos.js': '213ca5f496cf0e37bec9ff2ae3b531d1440a3591b7dee63b65d1adaef6b3e5c9',
  '/assets/js/vault-wear-log.js': '8fa196f3fdc2b59dbe2db4c5ecfa8265e2b124c61919d121e68f2797b8de5017',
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
