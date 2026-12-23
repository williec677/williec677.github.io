'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const load = file => import(pathToFileURL(path.join(__dirname, '../../', file)).href);
const memory = () => {
  const data = new Map();
  return {getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k)};
};

test('Worn Today toggles today on and off, keeps days deduplicated and sorted newest first', async () => {
  const wrist = await load('app/wrist.js');
  const log = await load('assets/js/vault-wear-log.js');
  const store = log.openExtras(memory());
  const today = '2026-12-21';
  store.toggle('2026-12-10', 'a');
  store.toggle('2026-12-18', 'a');
  assert.equal(store.toggle(today, 'a'), true, 'first tap marks today');
  assert.equal(store.toggle(today, 'b'), true);
  assert.deepEqual(wrist.wearDates(store.load(), 'a', today), ['2026-12-21', '2026-12-18', '2026-12-10']);
  assert.equal(store.toggle(today, 'a'), false, 'second tap undoes today');
  assert.deepEqual(wrist.wearDates(store.load(), 'a', today), ['2026-12-18', '2026-12-10']);
  assert.deepEqual(wrist.wearDates(store.load(), 'b', today), ['2026-12-21']);
  // Duplicates and future days inside stored data never inflate the count.
  const messy = {wear: {'2026-12-18': ['a', 'a'], '2026-12-10': ['a'], '2026-12-30': ['a']}};
  assert.deepEqual(wrist.wearDates(messy, 'a', today), ['2026-12-18', '2026-12-10']);
  assert.deepEqual(wrist.wearDates(store.load(), 'missing', today), []);
});

test('wear labels stay compact', async () => {
  const {wearLabel} = await load('app/wrist.js');
  assert.equal(wearLabel([], '2026-12-21'), 'Not worn yet');
  assert.equal(wearLabel(['2026-12-21', '2026-12-02', '2026-11-30'], '2026-12-21'), 'Worn 3× · Today');
  assert.equal(wearLabel(['2026-12-20'], '2026-12-21'), 'Worn 1× · Yesterday');
  assert.equal(wearLabel(['2026-12-17', '2026-12-01'], '2026-12-21'), 'Worn 2× · 4d ago');
});

test('Most worn and Needs wrist time sort owned watches by wear count', async () => {
  const {sortByWear, wearDates} = await load('app/wrist.js');
  const data = {wear: {
    '2026-12-21': ['a'], '2026-12-20': ['a', 'c'], '2026-12-01': ['a'], '2026-11-01': ['c']
  }};
  const entries = ['a', 'b', 'c', 'd'].map(id => ({watch: {id, brand: 'B', model: id.toUpperCase()}}));
  const name = w => w.model;
  const ids = list => list.map(e => e.watch.id).join('');
  const dates = id => wearDates(data, id, '2026-12-21');
  assert.equal(ids(sortByWear(entries, dates, 'most', name)), 'acbd');
  assert.equal(ids(sortByWear(entries, dates, 'least', name)), 'bdca');
  assert.equal(ids(entries), 'abcd', 'input order is not changed');
});

test('brand progress counts unique matched catalogue variants per brand, most owned first', async () => {
  const {brandProgress} = await load('app/wrist.js');
  const {completion} = await load('app/discovery.js');
  const catalogue = {
    index: {brands: [{name: 'Rolex', count: 377}, {name: 'Tudor', count: 209}, {name: 'Hamilton', count: 284}]},
    records: [
      {id: 'r1', maker: 'Rolex', model: 'Submariner', collection: 'Submariner', product_code: 'M124060-0001', reference: '124060'},
      {id: 'r2', maker: 'Rolex', model: 'GMT-Master II', collection: 'GMT-Master II', product_code: 'M126710BLNR-0002', reference: '126710BLNR'},
      {id: 'h1', maker: 'Hamilton', model: 'Khaki Field Mechanical 38mm', collection: 'Khaki Field', product_code: 'H69439931', reference: 'H69439931'}
    ]
  };
  const sub = {brand: 'Rolex', model: 'Submariner', reference: '124060', catalogue_id: 'r1'};
  const watches = [
    {id: '1', ...sub},
    {id: '2', ...sub}, // second copy of the same catalogue variant
    {id: '3', brand: 'Rolex', model: 'GMT-Master II', reference: '126710BLNR', catalogue_id: 'r2'},
    {id: '4', brand: 'Hamilton', model: 'Khaki Field Mechanical 38mm', reference: 'H69439931', catalogue_id: 'h1'},
    {id: '5', brand: 'Rolex', model: 'My custom Rolex build', reference: ''}, // unmatched manual watch
    {id: '6', brand: 'Tudor', model: 'Handmade Tudor homage', reference: ''}, // unmatched manual watch
    {id: '7', brand: 'Custom Brand', model: 'One off'}
  ];
  assert.deepEqual(brandProgress(watches, catalogue), [
    {brand: 'Rolex', owned: 2, total: 377}, {brand: 'Hamilton', owned: 1, total: 284}
  ]);
  // Matches the existing catalogue completion counts exactly.
  assert.deepEqual([...completion(catalogue, watches).brands].sort(), [['Hamilton', 1], ['Rolex', 2]]);
  // Two copies alone count as 1, and an unmatched manual watch alone shows no brand bar.
  assert.deepEqual(brandProgress([{id: 'a', ...sub}, {id: 'b', ...sub}], catalogue), [{brand: 'Rolex', owned: 1, total: 377}]);
  assert.deepEqual(brandProgress([{id: 'c', brand: 'Rolex', model: 'My custom Rolex build'}], catalogue), []);
  assert.deepEqual(brandProgress([], catalogue), []);
});

test('Wrist Check days survive JSON backup export, merge and replace', async () => {
  const wrist = await load('app/wrist.js');
  const store = await load('watch-search/collection-store.js');
  const log = await load('assets/js/vault-wear-log.js');
  let queue = Promise.resolve();
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {request(_, task) { const next = queue.then(task); queue = next.catch(() => {}); return next; }}});
  const device = () => { const raw = memory(); return {db: store.openCollection(raw), extras: log.openExtras(raw)}; };
  const phone = device();
  await phone.db.add({brand: 'Rolex', model: 'Sea-Dweller', reference: '126600'}, phone.db.load().revision);
  await phone.db.add({brand: 'Tudor', model: 'Black Bay'}, phone.db.load().revision);
  const [sd, bb] = phone.db.load().watches.map(w => w.id);
  for (const day of ['2026-12-15', '2026-12-19', '2026-12-21']) phone.extras.toggle(day, sd);
  phone.extras.toggle('2026-12-18', bb);
  const file = log.withExtras(store.backupText(phone.db.load()), phone.extras.load());

  // Replace on a new phone.
  const fresh = device();
  let split = log.splitBackup(file);
  await fresh.db.restore(store.parseBackup(split.main), 'replace', fresh.db.load().revision);
  fresh.extras.save(split.extras ? log.mergeExtras(fresh.extras.load(), split.extras) : fresh.extras.load());
  assert.deepEqual(wrist.wearDates(fresh.extras.load(), sd, '2026-12-21'), ['2026-12-21', '2026-12-19', '2026-12-15']);
  assert.deepEqual(wrist.wearDates(fresh.extras.load(), bb, '2026-12-21'), ['2026-12-18']);

  // Merge into a phone with its own Wrist Check days keeps both.
  const other = device();
  await other.db.add({brand: 'Omega', model: 'Speedmaster'}, other.db.load().revision);
  const [speed] = other.db.load().watches.map(w => w.id);
  other.extras.toggle('2026-12-21', speed);
  split = log.splitBackup(file);
  await other.db.restore(store.parseBackup(split.main), 'merge', other.db.load().revision);
  other.extras.save(log.mergeExtras(other.extras.load(), split.extras));
  assert.deepEqual(wrist.wearDates(other.extras.load(), sd, '2026-12-21'), ['2026-12-21', '2026-12-19', '2026-12-15']);
  assert.deepEqual(wrist.wearDates(other.extras.load(), speed, '2026-12-21'), ['2026-12-21']);

  // Replace on a phone that already logged days keeps the saved days too.
  split = log.splitBackup(file);
  await other.db.restore(store.parseBackup(split.main), 'replace', other.db.load().revision);
  other.extras.save(log.mergeExtras(other.extras.load(), split.extras));
  assert.deepEqual(wrist.wearDates(other.extras.load(), sd, '2026-12-21'), ['2026-12-21', '2026-12-19', '2026-12-15']);
});

test('the service worker precaches the Wrist Check module at version 22', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(path.join(__dirname, '../../app/sw.js'), 'utf8');
  assert.ok(Number(/const VERSION = (\d+);/.exec(source)?.[1]) >= 22);
  assert.match(source, /'\/app\/wrist\.js'/);
});

test('service worker v22 precaches wrist.js and deletes the v20 shell and photo caches', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, '../../app/sw.js'), 'utf8');
  const index = fs.readFileSync(path.join(__dirname, '../../watch-search/data/index.json'), 'utf8');
  const prefix = 'mrtictoctalk-vault-app-';
  const handlers = new Map(), cached = [], removed = [], opened = [];
  const self = {location: {origin: 'https://mrtictoctalk.com'}, clients: {claim: async () => {}}, skipWaiting: async () => {},
    addEventListener: (name, fn) => handlers.set(name, fn)};
  const keys = [prefix + 'shell-20', prefix + 'photos-20', prefix + 'shell-21', prefix + 'photos-21', 'unrelated'];
  vm.runInNewContext(source, {self, URL, Request, Response,
    caches: {open: async key => { opened.push(key); return {addAll: async requests => { for (const request of requests) cached.push(new URL(typeof request === 'string' ? request : request.url).pathname); }, put: async () => {}}; },
      keys: async () => keys, delete: async key => { removed.push(key); return true; },
      match: async () => undefined},
    fetch: async request => { cached.push(new URL(typeof request === 'string' ? request : request.url).pathname); return new Response(index); }});
  const run = name => new Promise((resolve, reject) => handlers.get(name)({waitUntil: task => task.then(resolve, reject)}));
  await run('install');
  const version = Number(/const VERSION = (\d+);/.exec(source)[1]);
  assert.ok(opened.includes(prefix + 'shell-' + version), opened.join(','));
  assert.ok(cached.includes('/app/wrist.js'), 'wrist.js is precached');
  await run('activate');
  assert.deepEqual(removed.sort(), [prefix + 'photos-20', prefix + 'photos-21', prefix + 'shell-20', prefix + 'shell-21']);
});
