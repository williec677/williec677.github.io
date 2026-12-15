'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const load = file => import(pathToFileURL(path.join(__dirname, '../../assets/js', file)).href);
const jpeg = (size = 40, fill = 7) => new Blob([Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, ...Array(size).fill(fill), 0xFF, 0xD9])], {type: 'image/jpeg'});

function adapter() {
  const rows = new Map();
  return {rows, getAll: async () => [...rows.values()], put: async record => { rows.set(record.id, record); }, delete: async id => { rows.delete(id); }, clear: async () => rows.clear()};
}
const made = (blob = jpeg()) => ({full: blob, thumb: jpeg(10), width: 900, height: 1200});

test('photos are scaled to a 1200 pixel edge and never enlarged', async () => {
  const {fitSize, MAX_EDGE, THUMB_EDGE, JPEG_QUALITY} = await load('vault-photos.js');
  assert.deepEqual(fitSize(4000, 3000), {width: 1200, height: 900});
  assert.deepEqual(fitSize(3000, 4000), {width: 900, height: 1200});
  assert.deepEqual(fitSize(800, 600), {width: 800, height: 600});
  assert.deepEqual(fitSize(4000, 3000, THUMB_EDGE), {width: 320, height: 240});
  assert.equal(MAX_EDGE, 1200);
  assert.equal(JPEG_QUALITY, 0.8);
});

test('the store saves, shows, deletes and clears photos per watch', async () => {
  const {createPhotoStore} = await load('vault-photos.js');
  const rows = adapter();
  const store = createPhotoStore(rows);
  let changes = 0;
  store.subscribe(() => { changes += 1; });
  await store.set('a', made());
  await store.set('b', made(jpeg(60)));
  assert.equal(store.count(), 2);
  assert.ok(store.has('a') && store.thumb('a').startsWith('blob:') && store.full('a').startsWith('blob:'));
  await store.set('a', made(jpeg(80)));
  assert.equal(store.count(), 2, 'a second photo replaces the first');
  assert.equal(rows.rows.size, 2);
  await store.remove('a');
  assert.equal(store.has('a'), false);
  assert.equal(rows.rows.has('a'), false);
  await store.remove('missing');
  assert.equal(store.count(), 1);
  assert.ok(changes >= 4);
  // A fresh start reads them back.
  const again = createPhotoStore(rows);
  await again.init();
  assert.deepEqual([again.has('b'), again.has('a')], [true, false]);
  await again.clear();
  assert.equal(rows.rows.size, 0);
  await assert.rejects(store.set('bad id!', made()), /could not be read/);
  const broken = createPhotoStore({getAll: async () => [], put: async () => { throw Error('quota'); }, delete: async () => {}, clear: async () => {}});
  await assert.rejects(broken.set('a', made()), /Photos cannot be saved/);
  assert.equal(broken.has('a'), false);
});

test('backups carry photos as plain JPEG text, reject anything else and leave old backups alone', async () => {
  const {withPhotos, splitPhotos, jpegFromDataUrl} = await load('vault-photos.js');
  const main = JSON.stringify({format: 'mrtictoctalk.my-collection', version: 1, watches: []}, null, 2) + '\n';
  assert.equal(withPhotos(main, {}), main);
  assert.deepEqual(splitPhotos(main), {rest: main, photos: null, skipped: 0});
  const good = 'data:image/jpeg;base64,' + Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3]).toString('base64');
  assert.ok(jpegFromDataUrl(good));
  for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,AAAA', 'data:image/jpeg;base64,not base64!', 'javascript:alert(1)', 5, null])
    assert.equal(jpegFromDataUrl(bad), null);
  const file = withPhotos(main, {a: good, 'b c': good, d: 'data:image/png;base64,AAAA'});
  const split = splitPhotos(file);
  assert.deepEqual(Object.keys(split.photos), ['a']);
  assert.equal(split.skipped, 2);
  assert.deepEqual(JSON.parse(split.rest), JSON.parse(main));
  assert.throws(() => splitPhotos(JSON.stringify({watches: [], vault_photos: 'nope'})), /could not be read/);
});

test('a full export and restore round trip brings photos back with the watches, wear days and serials', async () => {
  const {createPhotoStore, withPhotos, splitPhotos} = await load('vault-photos.js');
  const log = await load('vault-wear-log.js');
  const store = await import(pathToFileURL(path.join(__dirname, '../../watch-search/collection-store.js')).href);
  let queue = Promise.resolve();
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {request(_, task) { const next = queue.then(task); queue = next.catch(() => {}); return next; }}});
  const device = () => {
    const keys = new Map();
    const raw = {get length() { return keys.size; }, key: i => [...keys.keys()][i] ?? null, getItem: k => keys.get(k) ?? null, setItem: (k, v) => keys.set(k, String(v)), removeItem: k => keys.delete(k)};
    return {db: store.openCollection(raw), extras: log.openExtras(raw), photos: createPhotoStore(adapter())};
  };
  const one = device();
  await one.db.add({brand: 'Rolex', model: 'Sea-Dweller'}, one.db.load().revision);
  await one.db.add({brand: 'Omega', model: 'Speedmaster'}, one.db.load().revision);
  const ids = one.db.load().watches.map(w => w.id);
  one.extras.toggle('2026-12-13', ids[0]);
  one.extras.serial(ids[0], 'D1234567');
  await one.photos.set(ids[0], made(jpeg(500, 9)));
  const file = withPhotos(log.withExtras(store.backupText(one.db.load()), one.extras.load()), await one.photos.exportAll());
  assert.match(file, /vault_photos/);
  // Restore on a new phone, in the same order the Vault page uses.
  const two = device();
  const apart = splitPhotos(file);
  const {main, extras} = log.splitBackup(apart.rest);
  await two.db.restore(store.parseBackup(main), 'replace', two.db.load().revision);
  two.extras.save(extras);
  const result = await two.photos.importAll(apart.photos, 'replace', new Set(two.db.load().watches.map(w => w.id)), async blob => ({thumb: blob, width: 900, height: 1200}));
  assert.deepEqual(result, {added: 1, skipped: 0});
  assert.deepEqual(two.db.load().watches.map(w => w.id), ids);
  assert.equal(two.extras.load().serials[ids[0]], 'D1234567');
  assert.equal(two.photos.has(ids[0]), true);
  assert.equal(two.photos.has(ids[1]), false);
  assert.equal((await two.photos.exportAll())[ids[0]], (await one.photos.exportAll())[ids[0]], 'the photo is byte for byte the same');
  // Merge keeps a photo already on the phone and skips photos for watches that are not there.
  const three = device();
  await three.db.restore(store.parseBackup(main), 'replace', three.db.load().revision);
  await three.photos.set(ids[0], made(jpeg(20, 1)));
  const kept = await three.photos.exportAll();
  const merged = await three.photos.importAll({...apart.photos, ghost: apart.photos[ids[0]]}, 'merge', new Set(ids), async blob => ({thumb: blob, width: 1, height: 1}));
  assert.deepEqual(merged, {added: 0, skipped: 2});
  assert.deepEqual(await three.photos.exportAll(), kept);
  // An old backup without photos changes nothing.
  assert.deepEqual(await two.photos.importAll(splitPhotos(store.backupText(one.db.load())).photos, 'replace', new Set(ids), async b => ({thumb: b})), {added: 0, skipped: 0});
  assert.equal(two.photos.has(ids[0]), true, 'a backup with no photos leaves the photos alone');
  // Size estimate for the warning.
  assert.ok(one.photos.backupBytes() > 500);
});

test('the insurance PDF labels owner photos and reference photos differently', async () => {
  const {insurancePdf} = await load('vault-insurance.js');
  const watches = [{id: 'a', brand: 'Rolex', model: 'Sea-Dweller', services: []}, {id: 'b', brand: 'Omega', model: 'Speedmaster', services: []}];
  const bytes = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9]);
  const photos = new Map([['a', {bytes, width: 1, height: 1, owner: true, credit: ''}], ['b', {bytes, width: 1, height: 1, credit: 'Omega'}]]);
  const text = Buffer.from(insurancePdf(watches, {photos, today: '2026-12-14'})).toString('latin1');
  assert.match(text, /\(Owner photo\)/);
  assert.match(text, /Reference photo\. Image: Omega/);
});
