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
  const dispatch = (url, init = {}) => {
    let responded;
    handlers.get('fetch')({ request: new Request(url, init), respondWith: p => { responded = Promise.resolve(p); } });
    return responded;
  };
  return { stores, dispatch, fetched, webp, setOffline: v => { offline = v; } };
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
  assert.equal(w.fetched[0].mode, 'cors');
  assert.equal(w.fetched[0].credentials, 'omit');
  const photos = w.stores.get('mrtictoctalk-vault-app-photos-26');
  assert.ok(photos && photos.has(url), 'stored in the v26 PHOTOS cache');
  assert.equal(w.stores.has('mrtictoctalk-vault-app-shell-26') && w.stores.get('mrtictoctalk-vault-app-shell-26').has(url), false);
  const thumb = cdn + sha + '/tudor/black-bay-thumb.webp';
  assert.equal((await w.dispatch(thumb)).status, 200);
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
