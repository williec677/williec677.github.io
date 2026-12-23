const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const cdn = 'https://cdn.jsdelivr.net/gh/williec677/mrtictoctalk-watch-media@';
const sha = 'd74665ed6d458714691bcd52671f684f380974b1';

function cdnWorker() {
  const stores = new Map();
  const handlers = new Map();
  const fetched = [];
  let offline = false;
  let status = 200;
  const webp = (() => {
    const dir = path.join(root, 'assets/img/models');
    const file = fs.readdirSync(dir).find(name => name.endsWith('.webp'));
    if (file) return fs.readFileSync(path.join(dir, file));
    const found = [];
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.webp')) found.push(p); } };
    walk(path.join(root, 'assets/img'));
    return fs.readFileSync(found[0]);
  })();
  const open = async name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async key => store.get(String(key))?.clone(),
      put: async (key, response) => { store.set(String(key), response.clone()); },
      keys: async () => [...store.keys()],
      delete: async key => store.delete(String(key))
    };
  };
  const self = { location: { origin: 'https://mrtictoctalk.com' }, addEventListener: (name, fn) => handlers.set(name, fn) };
  vm.runInNewContext(read('app/sw.js'), {
    self, URL, Request, Response, DataView,
    caches: { open, keys: async () => [...stores.keys()], delete: async n => stores.delete(n) },
    fetch: async request => {
      const url = typeof request === 'string' ? request : request.url;
      fetched.push({ url, mode: request.mode, credentials: request.credentials });
      if (offline) throw Error('Offline');
      if (url.endsWith('/not-image.webp')) return new Response('<html>error</html>', { status, headers: { 'content-type': 'text/html' } });
      if (url.endsWith('/missing.webp')) return new Response(null, { status: 404 });
      return new Response(webp, { status, headers: { 'content-type': 'image/webp' } });
    }
  });
  const pending = [];
  // Node's Request always reports destination '', so the browser destination ('image' for <img>, '' for fetch()) is set explicitly.
  const dispatch = (url, init = {}, destination = 'image') => {
    let responded;
    const request = new Request(url, init);
    Object.defineProperty(request, 'destination', { value: destination });
    handlers.get('fetch')({ request, respondWith: p => { responded = Promise.resolve(p); },
      waitUntil: p => { pending.push(Promise.resolve(p)); } });
    return responded;
  };
  const settle = () => Promise.all(pending.splice(0));
  return { stores, dispatch, settle, fetched, webp, setOffline: v => { offline = v; } };
}

test('Vault service worker is version 26 and app.js is untouched by the CDN photo cache', () => {
  assert.match(read('app/sw.js'), /const VERSION = 26;/);
  assert.doesNotMatch(read('app/app.js'), /jsdelivr/);
});

test('Vault worker caches verified jsDelivr watch photos in PHOTOS for offline use', async () => {
  const w = cdnWorker();
  const url = cdn + sha + '/rolex/sea-dweller-126600.webp';
  const first = await w.dispatch(url);
  assert.equal(first.status, 200);
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), w.webp);
  await w.settle(); // background cache write
  assert.equal(w.fetched[0].mode, 'cors');
  assert.equal(w.fetched[0].credentials, 'omit');
  const photos = w.stores.get('mrtictoctalk-vault-app-photos-26');
  assert.ok(photos && photos.has(url), 'stored in the v26 PHOTOS cache');
  assert.equal(w.stores.has('mrtictoctalk-vault-app-shell-26') && w.stores.get('mrtictoctalk-vault-app-shell-26').has(url), false);
  const thumb = cdn + sha + '/tudor/black-bay-thumb.webp';
  assert.equal((await w.dispatch(thumb)).status, 200);
  await w.settle();
  w.setOffline(true);
  const offline = await w.dispatch(url);
  assert.equal(offline.status, 200);
  assert.deepEqual(Buffer.from(await offline.arrayBuffer()), w.webp);
  assert.equal((await w.dispatch(cdn + sha + '/omega/unseen.webp')).status, 204);
});

test('Vault worker does not cache jsDelivr photo errors or non-image responses', async () => {
  const w = cdnWorker();
  assert.equal((await w.dispatch(cdn + sha + '/rolex/missing.webp')).status, 204); // same empty fallback as local photos
  assert.equal((await w.dispatch(cdn + sha + '/rolex/not-image.webp')).status, 200);
  await w.settle();
  const photos = w.stores.get('mrtictoctalk-vault-app-photos-26') ?? new Map();
  assert.equal(photos.size, 0);
});

test('Vault worker leaves every other cross-origin request untouched', async () => {
  const w = cdnWorker();
  for (const url of [
    'https://cdn.jsdelivr.net/npm/other/file.webp',
    'https://cdn.jsdelivr.net/gh/someone/mrtictoctalk-watch-media@' + sha + '/rolex/sea-dweller.webp',
    'https://cdn.jsdelivr.net/gh/williec677/other-repo@' + sha + '/rolex/sea-dweller.webp',
    'https://evil.example/watch.webp',
    'https://evil.example/gh/williec677/mrtictoctalk-watch-media@' + sha + '/rolex/sea-dweller.webp',
    'http://cdn.jsdelivr.net/gh/williec677/mrtictoctalk-watch-media@' + sha + '/rolex/sea-dweller.webp',
    cdn + sha + '/rolex/sea-dweller.webp?raw=1',
    cdn + sha + '/rolex/sea-dweller.png',
    cdn + sha + '/rolex/../sea-dweller.webp',
    'https://www.googletagmanager.com/gtag/js?id=G-TEST'
  ]) {
    assert.equal(await w.dispatch(url), undefined, url);
  }
  assert.equal(await w.dispatch(cdn + sha + '/rolex/sea-dweller.webp', { method: 'POST' }), undefined);
  assert.equal(w.fetched.length, 0);
  assert.equal([...w.stores.values()].reduce((n, s) => n + s.size, 0), 0);
});

test('Vault worker only accepts jsDelivr photos pinned to a 40-character lowercase commit SHA', async () => {
  const w = cdnWorker();
  for (const ref of ['v1', 'v1.2', 'v1.2.3', sha.toUpperCase(), sha.slice(0, 12), 'main']) {
    assert.equal(await w.dispatch(cdn + ref + '/rolex/sea-dweller-126600.webp'), undefined, ref);
  }
  await w.settle();
  assert.equal(w.fetched.length, 0);
  assert.equal([...w.stores.values()].reduce((n, s) => n + s.size, 0), 0);
  assert.equal((await w.dispatch(cdn + sha + '/rolex/sea-dweller-126600.webp')).status, 200);
});

test('Vault worker returns a visible jsDelivr image before its background cache write finishes', async () => {
  const w = cdnWorker();
  const url = cdn + sha + '/rolex/sea-dweller-126600.webp';
  const response = await Promise.race([
    w.dispatch(url),
    new Promise(resolve => setTimeout(() => resolve('blocked'), 2000))
  ]);
  assert.notEqual(response, 'blocked');
  assert.equal(response.status, 200);
  await w.settle();
  assert.ok(w.stores.get('mrtictoctalk-vault-app-photos-26').has(url));
});

test('300 concurrent preparePhotos() CORS prefetches never delay or evict 3 visible saved-watch images', async () => {
  const w = cdnWorker();
  const prefetches = Array.from({ length: 300 }, (_, i) =>
    cdn + sha + '/seiko/prefetch-' + i + '-thumb.webp');
  const saved = ['rolex/sea-dweller-126600-thumb.webp', 'tudor/black-bay-thumb.webp', 'omega/speedmaster-thumb.webp']
    .map(name => cdn + sha + '/' + name);
  // Cold cache: every preparePhotos() prefetch is a CORS fetch() whose destination is '' (or 'empty').
  const prefetchResults = prefetches.map((url, i) => w.dispatch(url, { mode: 'cors' }, i % 2 ? 'empty' : ''));
  for (const result of prefetchResults) assert.equal(result, undefined, 'prefetch passes straight through the worker');
  const started = Date.now();
  const images = await Promise.race([
    Promise.all(saved.map(url => w.dispatch(url, {}, 'image'))),
    new Promise(resolve => setTimeout(() => resolve('blocked'), 3000))
  ]);
  assert.notEqual(images, 'blocked', 'visible saved-watch images must not wait behind prefetches');
  assert.ok(Date.now() - started < 3000);
  for (const image of images) assert.equal(image.status, 200);
  await w.settle();
  const photos = w.stores.get('mrtictoctalk-vault-app-photos-26');
  assert.ok(photos, 'PHOTOS cache exists');
  for (const url of saved) assert.ok(photos.has(url), 'saved-watch image cached: ' + url);
  for (const url of prefetches) assert.equal(photos.has(url), false, 'prefetch not cached: ' + url);
  assert.deepEqual([...photos.keys()].sort(), [...saved].sort());
  assert.equal(w.fetched.length, 3, 'the worker itself only fetched the 3 visible images');
});

test('Vault page viewport meta enables safe-area insets with viewport-fit=cover', () => {
  const layout = read('_layouts/vault-app.html');
  const head = /<head>([\s\S]*?)<\/head>/.exec(layout)[1];
  assert.match(head, /<meta name="viewport" content="[^"]*viewport-fit=cover[^"]*">/);
  assert.match(read('app/app.css'), /env\(safe-area-inset-/);
  const site = process.env.SITE_DIR;
  if (site && fs.existsSync(path.join(site, 'app/index.html'))) {
    const built = fs.readFileSync(path.join(site, 'app/index.html'), 'utf8');
    const builtHead = /<head>([\s\S]*?)<\/head>/.exec(built)[1];
    const viewport = /<meta name="viewport" content="([^"]*)">/.exec(builtHead);
    assert.ok(viewport, 'built /app/index.html has a viewport meta in head');
    assert.match(viewport[1], /(?:^|,\s*)viewport-fit=cover(?:,|$)/);
    assert.match(builtHead, /property="og:title"/);
    assert.match(builtHead, /name="twitter:card"/);
  }
});
