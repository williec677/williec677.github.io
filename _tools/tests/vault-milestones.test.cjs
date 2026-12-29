const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '../..');
const load = file => import(pathToFileURL(path.join(root, file)).href);
const watch = (id, brand = 'Omega') => ({ id, brand, model: 'Watch ' + id, reference: 'R' + id });
const badge = (badges, id) => badges.find(entry => entry.id === id);

test('collector badges stay locked with no watches and unlock from real collection state', async () => {
  const { collectorBadges } = await load('app/milestones.js');
  const none = collectorBadges({});
  assert.equal(none.length, 7);
  assert.ok(none.every(entry => !entry.unlocked));
  assert.equal(badge(none, 'rotation').progress, '0 of 3 watches');

  const one = collectorBadges({ watches: [watch('a')], matchedBrands: ['Omega'] });
  assert.equal(badge(one, 'first-watch').unlocked, true);
  assert.equal(badge(one, 'rotation').unlocked, false);
  assert.equal(badge(one, 'rotation').progress, '1 of 3 watches');

  const three = collectorBadges({ watches: [watch('a'), watch('b'), watch('c')], matchedBrands: ['Omega', 'omega', 'Omega'] });
  assert.equal(badge(three, 'rotation').unlocked, true);
  assert.equal(badge(three, 'multi-brand').unlocked, false);
  assert.equal(badge(three, 'multi-brand').progress, '1 of 3 brands');
  assert.equal(badge(three, 'five-box').progress, '3 of 5 watches');

  const brands = collectorBadges({ watches: [watch('a'), watch('b'), watch('c')], matchedBrands: ['Omega', 'Seiko', 'Tudor'] });
  assert.equal(badge(brands, 'multi-brand').unlocked, true);

  const wrist = collectorBadges({ watches: [watch('a')], wristDays: 3 });
  assert.equal(badge(wrist, 'wrist-regular').unlocked, true);
  assert.equal(badge(collectorBadges({ watches: [watch('a')], wristDays: 2 }), 'wrist-regular').progress, '2 of 3 days');

  const hunter = collectorBadges({ wishlist: [{ id: 'w', target: null }, { id: 'x', target: 250000 }] });
  assert.equal(badge(hunter, 'wishlist-hunter').unlocked, true);
  assert.equal(badge(collectorBadges({ wishlist: [{ id: 'w', target: null }] }), 'wishlist-hunter').unlocked, false);
  assert.equal(badge(hunter, 'first-watch').unlocked, false);

  const five = collectorBadges({ watches: ['a', 'b', 'c', 'd', 'e'].map(id => watch(id)), backedUp: true });
  assert.equal(badge(five, 'five-box').unlocked, true);
  assert.equal(badge(five, 'backed-up').unlocked, true);
  assert.equal(badge(collectorBadges({ backedUp: true }), 'backed-up').unlocked, false);
});

test('Wrist Regular counts distinct days logged for watches still owned', async () => {
  const { wristDayCount } = await load('app/milestones.js');
  const wear = { '2026-12-01': ['a'], '2026-12-02': ['a', 'b'], '2026-12-03': ['gone'], '2026-12-04': [] };
  assert.equal(wristDayCount(wear, ['a', 'b']), 2);
  assert.equal(wristDayCount(wear, ['b']), 1);
  assert.equal(wristDayCount(undefined, ['a']), 0);
});

test('the empty cold startup does not statically import catalogue, photo, discovery, price or Wishlist modules', () => {
  const app = fs.readFileSync(path.join(root, 'app/app.js'), 'utf8');
  const install = fs.readFileSync(path.join(root, 'app/install.js'), 'utf8');
  for (const file of ['discovery.js', 'collection-actions.js', 'photos.js', 'lookup.js', 'prices.mjs', 'wishlist-view.js',
    'milestones.js', 'compare.js', 'backup.js', 'wrist.js']) {
    assert.doesNotMatch(app, new RegExp('^import [^;]*' + file.replace('.', '\\.'), 'm'), file);
  }
  assert.doesNotMatch(install, /^import [^;]*collection-actions/m);
  assert.match(app, /import\('\.\/milestones\.js'\)/);
  assert.match(app, /import\('\.\/compare\.js'\)/);
});

test('service worker v22 precaches milestones and compare and removes v20 caches', async () => {
  const source = fs.readFileSync(path.join(root, 'app/sw.js'), 'utf8');
  assert.ok(Number(/const VERSION = (\d+);/.exec(source)?.[1]) >= 22);
  const index = fs.readFileSync(path.join(root, 'watch-search/data/index.json'), 'utf8');
  const prefix = 'mrtictoctalk-vault-app-';
  const handlers = new Map(), cached = [], removed = [];
  const self = { location: { origin: 'https://mrtictoctalk.com' }, clients: { claim: async () => {} },
    addEventListener: (name, fn) => handlers.set(name, fn) };
  const keys = [prefix + 'shell-20', prefix + 'photos-20', prefix + 'shell-21', prefix + 'photos-21', 'unrelated'];
  vm.runInNewContext(source, { self, URL, Request, Response,
    caches: { open: async () => ({ addAll: async requests => {
      for (const request of requests) cached.push(new URL(typeof request === 'string' ? request : request.url).pathname);
    }, put: async request => { cached.push(new URL(typeof request === 'string' ? request : request.url).pathname); } }), keys: async () => keys, delete: async key => { removed.push(key); return true; } },
    fetch: async () => new Response(index) });
  const run = name => new Promise((resolve, reject) => handlers.get(name)({ waitUntil: task => task.then(resolve, reject) }));
  await run('install');
  for (const file of ['/app/milestones.js', '/app/compare.js', '/app/wrist.js', '/app/backup.js', '/app/wishlist-view.js']) {
    assert.ok(cached.includes(file), file);
  }
  await run('activate');
  assert.deepEqual(removed.sort(), [prefix + 'photos-20', prefix + 'photos-21', prefix + 'shell-20', prefix + 'shell-21']);
});
