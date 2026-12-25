const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync, statSync } = require('node:fs');
const { existsSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { test } = require('node:test');

const root = join(__dirname, '../..');
const read = name => readFileSync(join(root, name), 'utf8');
const json = name => JSON.parse(read(name));
const photos = json('watch-search/data/photos.json');
const reviewedPhotos = { ...photos, takedown: [] };
const styles = json('watch-search/lookup/styles.json');
const records = json('watch-search/data/index.json').brands.flatMap(brand => brand.files.flatMap(file =>
  json('watch-search/data/' + file)));
const matcher = import('../../watch-search/photos.js');
const context = import('../../watch-search/lookup.js').then(({ createLookup }) => ({
  records, styles, lookup: createLookup(records, json('watch-search/lookup/nicknames.json'))
}));


// Pair each visually reviewed product with the approved full image and thumbnail bytes.
const verifiedPhotos = [
  ['M126900-0001', 'rolex-air-king', '90f5d411749173d75d47f75ab6cefa2fbc5ad8de709688337f8465fd76c6f59a'],
  ['M126334-0033', 'rolex-datejust', '63db41f535653886b32a2c74c41c9884965fb08b7a92711ca103c060a0cdc85f'],
  ['M136660-0005', 'rolex-deepsea', '97c3ff6eda712973caf00897fbb8558ebbc3d7230e860ed5f5a2d6cee3bf4e7f'],
  ['M124270-0001', 'rolex-explorer-36-124270', 'e11004ee21aa105dc8bfb6586812c27a81190bc527ee96103465bc752bbcceca'],
  ['M126710BLNR-0003', 'rolex-gmt-master-ii', '280f46c6fffd6b463ca98565198b4b73309491101d80cece36bb2e56e951f73e'],
  ['M126710GRNR-0004', 'rolex-gmt-master-ii-126710grnr', '3fb0ef6c38e72f5fe57d2dbc25a4e6b9d080f018f1fb593fc07d364dfa3f74d9'],
  ['M126600-0002', 'rolex-sea-dweller-126600', 'bb5dfbee38a61b5315ccca237bd36efbb8b75982a2b14dd53286e3f7db4c765b'],
  ['M126603-0001', 'rolex-sea-dweller', '2d804ecf7bc37fe9f8b2b35c7561073e289e1781b9889061cc4bd9607d03d65f'],
  ['M124060-0001', 'rolex-submariner-124060', 'acb697884818c7f61ec01c6a11cab2ad9f54501867622e5c729fe1e416eee7c7'],
  ['M126613LB-0002', 'rolex-submariner', '4abb285059f04fc50ecf68f7aea305b8d01a404bfdfab2171cb5fa807cc81911'],
  ['M226658-0001', 'rolex-yacht-master', '2db7cae0141749afa67b1f33fb1f56f56a58250f2a49d781088161f17d1fac23']
];
const catalogueRecord = code => records.find(record => record.maker === 'Rolex' && record.product_code === code);
const verifiedIds = new Map(verifiedPhotos.map(([code, id]) => [code, id]));

test('both photo manifests agree with the verified catalogue configuration and approved photo bytes', async () => {
  const { validPhotos, photoIdentityFields } = await matcher;
  assert(validPhotos(photos));
  const source = json('_data/photo_manifest.json');
  assert.equal(source.length, verifiedPhotos.length);
  assert.equal(Object.keys(photos.photos).length, verifiedPhotos.length);
  for (const [code, id, approvedHash] of verifiedPhotos) {
    const photo = photos.photos[id];
    const entry = source.find(entry => entry.id === id);
    const record = catalogueRecord(code);
    const identity = Object.fromEntries(photoIdentityFields.map(field => [field, record[field]]));
    assert.deepEqual(photo.watch, identity, id);
    assert.deepEqual(entry.watch, identity, id);
    assert.equal(entry.maker, record.maker, id);
    assert.equal(photo.source_url, record.source_url);
    assert.equal(entry.source_url, photo.source_url);
    assert(!['matches', 'family', 'generic_brand'].some(key => key in entry), id);
    const hash = createHash('sha256');
    for (const [field, max] of [['file', 90_000], ['thumb', 20_000]]) {
      assert(statSync(join(root, photo[field])).size <= max, photo[field]);
      hash.update(readFileSync(join(root, photo[field])));
    }
    assert.equal(hash.digest('hex'), approvedHash, code);
  }
  const [first, second] = Object.values(photos.photos);
  for (const change of [
    { ...photos, brands: { Rolex: 'rolex-sea-dweller' } },
    { ...photos, matches: [{ level: 'family', family: 'Sea-Dweller' }] },
    { ...photos, matches: [{ level: 'model', model: 'Sea-Dweller' }] },
    { ...photos, photos: { first, second: { ...second, thumb: first.file } } },
    { ...photos, photos: { first, second: { ...second, watch: first.watch } } },
    { ...photos, photos: { first, second: { ...second, watch: { ...second.watch, bezel: '' } } } }
  ]) assert(!validPhotos(change));
});

test('all catalogue records and brand, family and model suggestions use only exact photos', async () => {
  const { photoFor } = await matcher;
  const groups = new Map();
  for (const record of records) {
    const expected = record.maker === 'Rolex' ? verifiedIds.get(record.product_code) : null;
    const photo = photoFor(record, reviewedPhotos, { styles });
    assert.equal(photo.matched, expected ?? null, record.id);
    if (!expected) assert.equal(photo.level, 'silhouette', record.id);
    groups.set(record.maker + '\n' + record.collection, record);
  }
  for (const { maker, collection, model } of groups.values()) {
    for (const suggestion of [{ maker }, { maker, collection }, { maker, collection, model }]) {
      assert.equal(photoFor({ ...suggestion, photo_id: 'rolex-sea-dweller' }, photos).level, 'silhouette');
    }
  }
  const lookup = await context;
  const seaDweller = catalogueRecord('M126600-0002');
  const unresolved = [seaDweller.reference, '126710BLNR', 'Seadweller'];
  for (const reference of unresolved) {
    assert.equal(photoFor({ brand: 'Rolex', reference }, photos, lookup).level, 'silhouette');
  }
  for (const takedown of [['Rolex'], ['rolex-sea-dweller-126600']]) {
    assert.equal(photoFor(seaDweller, { ...photos, takedown }).level, 'silhouette');
  }
  const legacy = { version: 1, photos: photos.photos, brands: { Rolex: 'rolex-sea-dweller' } };
  assert.equal(photoFor(seaDweller, legacy).level, 'silhouette');
});

test('saved catalogue IDs and product codes must agree with every supplied identity field', async () => {
  const { exactRecord, photoFor } = await matcher;
  const lookup = await context;
  const steel = catalogueRecord('M126600-0002');
  const gold = catalogueRecord('M126603-0001');
  const saved = {
    brand: steel.maker, model: steel.model, reference: steel.reference, collection: steel.collection,
    photo_id: 'rolex-sea-dweller'
  };
  const specFields = ['metal', 'dial', 'bracelet', 'bezel'];
  const specs = Object.fromEntries(specFields.map(field => [field, steel[field]]));
  const contradictions = [
    { brand: 'Omega' }, { maker: 'Omega' }, { model: 'Deepsea' }, { collection: 'Submariner' },
    { reference: gold.reference }, { metal: gold.metal }, { case_material: gold.metal }, { material: gold.metal },
    { dial: 'Royal blue' }, { dial_color: 'Royal blue' }, { bracelet: 'Jubilee' }, { strap: 'Rubber' },
    { bezel: gold.bezel },
    ...specFields.map(field => ({ specs: { ...specs, [field]: 'Contradictory specification' } }))
  ];
  for (const link of [{ catalogue_id: steel.id }, { product_code: steel.product_code }]) {
    const watch = { ...saved, specs, ...link };
    assert.equal(exactRecord(watch, lookup), steel);
    assert.equal(photoFor(watch, reviewedPhotos, lookup).matched, 'rolex-sea-dweller-126600');
    for (const contradiction of contradictions) {
      const wrong = { ...watch, ...specs, ...contradiction };
      // Check even when a different, populated alias already agrees with the catalogue.
      assert.equal(exactRecord(wrong, lookup), null, JSON.stringify(contradiction));
      assert.equal(photoFor(wrong, photos, lookup).level, 'silhouette', JSON.stringify(contradiction));
    }
  }
  for (const wrong of [
    { ...saved, catalogue_id: gold.id, product_code: steel.product_code },
    { ...saved, catalogue_id: steel.id, product_code: gold.product_code },
    { ...saved, catalogue_id: 'missing', product_code: steel.product_code },
    { ...saved, product_code: gold.product_code },
    { ...saved, catalogue_id: steel.id, matched_by: 'none' }
  ]) {
    assert.equal(exactRecord(wrong, lookup), null);
    assert.equal(photoFor(wrong, photos, lookup).level, 'silhouette');
  }
  assert.equal(exactRecord({ brand: 'rolex', reference: ' m126600-0002 ' }, lookup), steel);
  assert.equal(photoFor({ ...steel, bracelet: 'Jubilee' }, photos).level, 'silhouette');
  assert.equal(photoFor({ ...steel, dial: 'Royal blue' }, photos).level, 'silhouette');
  assert.equal(photoFor({ ...steel, metal: gold.metal }, photos).level, 'silhouette');
});

test('direct matches require the whole configuration for Rolex and other brands', async () => {
  const { exactRecord, photoFor, photoIdentityFields } = await matcher;
  const steel = catalogueRecord('M126600-0002');
  const actualOther = records.find(record => record.maker === 'Omega' && record.model);
  // Exercise a complete non-Rolex configuration without approving any additional production photos.
  const other = { ...actualOther, metal: 'Stainless steel', dial: 'Black', bezel: 'Tachymeter', bracelet: 'Stainless steel' };
  const nonRolexPhoto = {
    ...photos.photos['rolex-sea-dweller-126600'],
    watch: Object.fromEntries(photoIdentityFields.map(field => [field, other[field]]))
  };
  const fixture = { ...reviewedPhotos, photos: { 'reviewed-other': nonRolexPhoto } };

  for (const [record, data] of [[steel, reviewedPhotos], [other, fixture]]) {
    assert.equal(photoFor(record, data).level, 'exact');
    assert.equal(photoFor({ maker: record.maker, model: record.model, product_code: record.product_code }, data, {}).level,
      'silhouette');
    for (const field of photoIdentityFields) {
      assert.equal(photoFor({ ...record, [field]: '' }, data).level, 'silhouette', record.maker + ' ' + field);
    }
    const incompleteRecord = { ...record, model: '' };
    assert.equal(exactRecord({ catalogue_id: record.id }, { records: [incompleteRecord] }), null);
    assert.equal(photoFor({ catalogue_id: record.id }, data, { records: [{ ...record, bezel: '' }] }).level, 'silhouette');
    assert.equal(photoFor({ catalogue_id: record.id, specs: { bracelet: 'Conflicting bracelet' } }, data,
      { records: [record] }).level, 'silhouette');
  }
  assert.equal(photoFor(actualOther, reviewedPhotos).level, 'silhouette');
  assert.equal(photoFor(actualOther, fixture).level, 'silhouette');
  assert.equal(photoFor({ catalogue_id: steel.id }, reviewedPhotos, { records: [steel] }).level, 'exact');
  const lookup = await context;
  for (const reference of ['126600', 'M126600', 'M126600-000', 'M1266000002']) {
    assert.equal(exactRecord({ brand: 'Rolex', reference }, lookup), null, reference);
  }
  assert.equal(exactRecord({ brand: 'Rolex', reference: steel.product_code }, lookup), steel);
});

test('confirming the steel Sea-Dweller replaces conflicting identity and removes stale photo data', async () => {
  const { confirmedWatch, exactRecord, photoFor } = await matcher;
  const { watch, fromVault, toVault } = await import('../../watch-search/collection-store.js');
  const steel = catalogueRecord('M126600-0002');
  const gold = catalogueRecord('M126603-0001');
  const original = fromVault({
    id: 'saved', catalogue_id: gold.id, brand: 'Omega', maker: 'Omega', model: 'Seamaster', collection: 'Seamaster',
    reference: gold.reference, product_code: gold.product_code, photo_id: 'rolex-sea-dweller', purchase: 100,
    warrantyDate: '2027-01-01', notes: 'Keep this note', dial: 'Blue', dial_color: 'Blue', bezel: gold.bezel, strap: 'Rubber', bracelet: 'Rubber',
    metal: gold.metal, material: gold.metal, case_material: gold.metal,
    specs: { dial: 'Blue', bezel: gold.bezel, bracelet: 'Rubber', size: '44 mm', metal: gold.metal }
  });
  assert.throws(() => confirmedWatch(original, { ...steel, model: '' }), /missing a model name/);
  const persisted = watch({ ...original, ...confirmedWatch(original, steel) });
  assert.equal(persisted.catalogue_id, steel.id);
  assert.equal(persisted.brand, steel.maker);
  for (const field of ['model', 'collection', 'reference', 'product_code']) assert.equal(persisted[field], steel[field]);
  assert.deepEqual(persisted.specs, {
    metal: steel.metal, dial: steel.dial, bezel: steel.bezel, bracelet: steel.bracelet, size: '43 mm'
  });
  const exported = toVault(persisted);
  for (const field of ['maker', 'case_material', 'metal', 'material', 'dial', 'dial_color', 'bracelet', 'strap', 'bezel', 'photo_id']) {
    assert.equal(persisted[field], undefined, field);
    assert.equal(exported[field], undefined, field);
    assert.equal(persisted.vault[field], undefined, field);
  }
  assert.equal(persisted.vault.reference, steel.reference);
  assert.deepEqual(persisted.vault.specs, persisted.specs);
  assert.equal(persisted.vault.warrantyDate, original.vault.warrantyDate);
  assert.equal(persisted.matched_by, 'you');
  assert.equal(persisted.purchase, original.purchase);
  assert.equal(persisted.notes, original.notes);
  assert.equal(exactRecord(persisted, await context), steel);
  assert.equal(photoFor(persisted, reviewedPhotos, await context).matched, 'rolex-sea-dweller-126600');
});

test('conflicting identity fields survive legacy imports and shared backups until identity is edited', async () => {
  const { photoFor, clearPhotoAfterIdentityEdit } = await matcher;
  const { parseBackup, backupText, toVault, vaultEdit, watch } = await import('../../watch-search/collection-store.js');
  const lookup = await context;
  const steel = catalogueRecord('M126600-0002');
  const input = {
    id: 'saved', brand: steel.maker, model: steel.model, reference: steel.reference,
    catalogue_id: steel.id, product_code: steel.product_code, case_material: 'Yellow Rolesor',
    specs: { metal: steel.metal }, photo_id: 'rolex-sea-dweller'
  };
  const legacy = parseBackup(JSON.stringify({ format: 'mrtictoctalk.collector-vault', version: 2, watches: [input] }));
  const saved = parseBackup(backupText(legacy)).watches[0];
  assert.equal(toVault(saved).case_material, input.case_material);
  assert.equal(photoFor(saved, photos, lookup).level, 'silhouette');
  const edited = vaultEdit({ model: 'Submariner', reference: '124060' }, saved);
  clearPhotoAfterIdentityEdit(edited, saved);
  const persisted = watch({ ...saved, ...edited });
  for (const field of ['product_code', 'case_material', 'specs', 'photo_id']) {
    assert.equal(persisted[field], undefined, field);
    assert.equal(toVault(persisted)[field], undefined, field);
  }
  assert.equal(persisted.catalogue_id, null);
});

test('the strap finder maps only approved photos to listed references', async () => {
  const images = json('_data/watch_images.json');
  const { checkStrapPhotos } = await import('../../_catalogue_preview/tools/check-production.mjs');
  const straps = json('_data/straps.json');
  const id = 'rolex-sea-dweller-126600';
  const { file, watch: steel } = photos.photos[id];
  assert.deepEqual(Object.keys(images), [id]);
  assert.equal(images[id].watch.product_code, steel.product_code);
  assert.equal(images[id].image, file);
  await checkStrapPhotos({ images, straps, records, manifest: photos, site: root });
  const workflowSite = resolve(root, '../pr_site');
  const site = process.env.SITE_DIR ?? (existsSync(join(workflowSite, 'strap-finder/index.html')) ? workflowSite : undefined);
  if (!site) return;
  const index = readFileSync(join(site, 'strap-finder/index.html'), 'utf8');
  const rows = [...index.matchAll(/<li class="sf-item" id="([^"]+)"[^>]*>([\s\S]*?)<h3>/g)];
  assert(rows.length > Object.keys(images).length);
  for (const [, id, html] of rows) {
    const expectedSrc = images[id]?.image ?? '/assets/img/models/silhouette-sport.svg';
    assert.equal(html.match(/<img src="([^"]+)"|<img class="sf-thumb" src="([^"]+)"/)?.slice(1).find(Boolean), expectedSrc, id);
  }
  const detail = readFileSync(join(site, 'strap-finder/rolex-sea-dweller-126600/index.html'), 'utf8');
  assert(detail.includes('src="' + file + '"'));
  assert(!/rolex-sea-dweller\.webp|sea-dweller-thumb\.webp/.test(index + detail));
});

test('both backup formats preserve confirmed photos and accept earlier records', async () => {
  const { fromVault, toVault, parseBackup, backupText, openCollection, VAULT_KEY } = await import('../../watch-search/collection-store.js');
  const legacy = { id: 'watch', brand: 'Rolex', model: 'Seadweller' };
  const fields = { photo_id: 'rolex-sea-dweller', matched_by: 'you', collection: 'Sea-Dweller', specs: { size: '43 mm' } };
  const payload = watch => ({ format: 'mrtictoctalk.collector-vault', version: 2, watches: [watch] });
  const withPhoto = { ...legacy, ...fields };
  const history = parseBackup(JSON.stringify(payload(withPhoto)));
  assert.equal(history.watches[0].photo_id, fields.photo_id);
  const current = backupText({ watches: [fromVault(withPhoto)], conflicts: [], held: [], backed_up_on: '' });
  const restored = toVault(parseBackup(current).watches[0]);
  for (const name of Object.keys(fields)) assert.deepEqual(restored[name], fields[name]);
  assert.equal(parseBackup(JSON.stringify(payload(legacy))).watches[0].model, legacy.model);
  const saved = openCollection({ getItem: key => key === VAULT_KEY ? JSON.stringify({
    version: 2, revision: 'old', watches: [legacy]
  }) : null }).load();
  assert.equal(saved.watches[0].model, legacy.model);
});

// Wave 12A: pinned jsDelivr delivery and lazy per-brand photo shards.
const cdn = 'https://cdn.jsdelivr.net/gh/williec677/mrtictoctalk-watch-media@';
const clone = value => JSON.parse(JSON.stringify(value));
const photoIdentityFieldsForTest = ['maker', 'collection', 'model', 'reference', 'product_code', 'metal', 'dial', 'bezel', 'bracelet'];
const tudorRecord = records.find(record => record.maker === 'Tudor' && record.model &&
  photoIdentityFieldsForTest.every(field => typeof record[field] === 'string' && record[field].trim()));
const cdnPhoto = (record, name) => ({
  ...clone(photos.photos['rolex-sea-dweller-126600']),
  file: cdn + 'v1/' + name + '/' + name + '.webp',
  thumb: cdn + 'v1/' + name + '/' + name + '-thumb.webp',
  source_url: record.source_url,
  watch: Object.fromEntries(photoIdentityFieldsForTest.map(field => [field, record[field]]))
});
const shardOf = (brand, entries) => ({ format: 'mrtictoctalk.watch-photos-shard', version: 1, brand, photos: entries });

test('photo files may be local WebP paths or pinned jsDelivr media repository URLs only', async () => {
  const { validPhotos, validPhotoShard } = await matcher;
  const base = clone(photos.photos['rolex-sea-dweller-126600']);
  const withPaths = (file, thumb) => ({ ...clone(photos), photos: { 'rolex-sea-dweller-126600': { ...base, file, thumb } } });
  const local = base.file, localThumb = base.thumb;
  for (const [file, thumb] of [
    [local, localThumb],
    [cdn + 'v1/rolex/sea-dweller-126600.webp', cdn + 'v1/rolex/sea-dweller-126600-thumb.webp'],
    [cdn + '3f2a9c1d4e5b6a7c8d9e0f1a2b3c4d5e6f7a8b9c/rolex/sea-dweller.webp', localThumb],
    [cdn + 'v1.0.0/rolex/sea-dweller.webp', cdn + 'v1.0.0/rolex/sea-dweller-thumb.webp']
  ]) assert(validPhotos(withPaths(file, thumb)), file);
  for (const bad of [
    'http://cdn.jsdelivr.net/gh/williec677/mrtictoctalk-watch-media@v1/rolex/sea-dweller.webp',
    'https://cdn.jsdelivr.net/gh/someone/mrtictoctalk-watch-media@v1/rolex/sea-dweller.webp',
    'https://cdn.jsdelivr.net/gh/williec677/other-repo@v1/rolex/sea-dweller.webp',
    'https://raw.githubusercontent.com/williec677/mrtictoctalk-watch-media/v1/rolex/sea-dweller.webp',
    'https://evil.example/rolex/sea-dweller.webp',
    '//cdn.jsdelivr.net/gh/williec677/mrtictoctalk-watch-media@v1/rolex/sea-dweller.webp',
    cdn + 'v1/rolex/sea-dweller.webp?raw=1',
    cdn + 'v1/rolex/sea-dweller.webp#x',
    cdn + 'v1/rolex/../sea-dweller.webp',
    cdn + '../rolex/sea-dweller.webp',
    cdn + 'v1/rolex/sea-dweller.png',
    cdn + 'v1/rolex/sea-dweller.jpg',
    cdn + 'v1/rolex/Sea-Dweller.webp',
    cdn + '/rolex/sea-dweller.webp',
    cdn + 'v1/rolex/sea-dweller.webp ',
    '/assets/img/watches/../secrets.webp',
    '/assets/img/watches/rolex-sea-dweller.png',
    'assets/img/watches/rolex-sea-dweller.webp'
  ]) {
    assert(!validPhotos(withPaths(bad, localThumb)), bad);
    assert(!validPhotos(withPaths(local, bad)), bad);
    assert(!validPhotoShard(shardOf('rolex', { 'rolex-sea-dweller-126600': { ...base, file: bad } }), 'rolex'), bad);
  }
});

test('shards keep every strict photo rule from the root manifest', async () => {
  const { validPhotoShard, validPhotos, photoIdentityFields, requiredPhotoIdentityFields, photoFor } = await matcher;
  assert(tudorRecord, 'Tudor fixture record');
  const entry = cdnPhoto(tudorRecord, 'tudor');
  const shard = shardOf('tudor', { 'tudor-one': entry });
  assert(validPhotoShard(shard, 'tudor'));
  const edit = change => { const copy = clone(shard); change(copy); return copy; };
  const invalid = [
    edit(s => { s.format = 'mrtictoctalk.watch-photos'; }),
    edit(s => { s.version = 2; }),
    edit(s => { s.brand = 'rolex'; }),
    edit(s => { s.matches = []; }),
    edit(s => { s.photos['tudor-two'] = { ...clone(entry), file: entry.file.replace('tudor.webp', 'two.webp'), thumb: entry.thumb.replace('tudor-thumb', 'two-thumb') }; }),
    edit(s => { s.photos['tudor-one'].kind = 'brand_uncleared'; s.photos['tudor-one'].status = 'ok'; }),
    edit(s => { s.photos['tudor-one'].thumb = s.photos['tudor-one'].file; }),
    edit(s => { s.photos['tudor-one'].width = 3001; }),
    edit(s => { s.photos['tudor-one'].height = 1.5; }),
    edit(s => { s.photos['tudor-one'].credit = ''; }),
    edit(s => { s.photos['tudor-one'].checked_on = 'today'; }),
    edit(s => { s.photos['tudor-one'].status = 'pending'; }),
    ...requiredPhotoIdentityFields.map(field => edit(s => { delete s.photos['tudor-one'].watch[field]; })),
    ...photoIdentityFields.map(field => edit(s => { s.photos['tudor-one'].watch[field] = ' '; })),
    edit(s => { s.photos['tudor-one'].watch.extra = 'not allowed'; })
  ];
  for (const bad of invalid) assert(!validPhotoShard(bad, 'tudor'), JSON.stringify(bad).slice(0, 160));
  assert(!validPhotoShard(shard, 'Tudor'));
  assert(!validPhotoShard(null, 'tudor'));
  const omittedBezel = edit(s => { delete s.photos['tudor-one'].watch.bezel; });
  assert(validPhotoShard(omittedBezel, 'tudor'), 'officially omitted optional spec fields stay valid without fabrication');
  const recWithoutBezel = { ...tudorRecord };
  delete recWithoutBezel.bezel;
  const partialData = { ...clone(photos), photos: { 'tudor-one': omittedBezel.photos['tudor-one'] } };
  assert.equal(photoFor(recWithoutBezel, partialData).matched, 'tudor-one');
  assert.equal(photoFor(tudorRecord, partialData).matched, null, 'a photo omitting bezel must not match a watch that specifies bezel');
  const held = edit(s => { s.photos['tudor-one'].kind = 'brand_uncleared'; s.photos['tudor-one'].status = 'hold'; });
  assert(validPhotoShard(held, 'tudor'));
  const rolexShard = shardOf('tudor', { 'tudor-one': clone(photos.photos['rolex-sea-dweller-126600']) });
  assert(!validPhotoShard(rolexShard, 'tudor'), 'a shard only holds its own brand');

  assert(validPhotos(photos), 'the published v2 manifest without shards stays valid');
  assert(validPhotos({ ...clone(photos), shards: { tudor: 'tudor.json', 'grand-seiko': 'grand-seiko.json' } }));
  for (const shards of [[], 'tudor', { Tudor: 'tudor.json' }, { tudor: '../tudor.json' }, { tudor: 'tudor.js' },
    { tudor: 'photos/tudor.json' }, { tudor: 1 }, { '../tudor': 'tudor.json' }]) {
    assert(!validPhotos({ ...clone(photos), shards }), JSON.stringify(shards));
  }
});

test('brand photo shards load lazily, once per brand, and merge without replacing root photos', async () => {
  const { loadBrandPhotos, photoFor, photoBrandSlug } = await matcher;
  assert.equal(photoBrandSlug('Grand Seiko'), 'grand-seiko');
  assert.equal(photoBrandSlug('A. Lange & Söhne'), 'a-lange-sohne');
  const entry = cdnPhoto(tudorRecord, 'tudor');
  const shard = shardOf('tudor', { 'tudor-one': entry });
  const calls = [];
  const originalFetch = globalThis.fetch;
  let respond = () => ({ ok: true, json: async () => clone(shard) });
  globalThis.fetch = async url => { calls.push(String(url)); return respond(String(url)); };
  try {
    const plain = clone(photos);
    delete plain.shards;
    assert.equal(await loadBrandPhotos('Tudor', { data: plain }), plain);
    assert.equal(await loadBrandPhotos('Rolex', { data: plain }), plain);
    assert.equal(calls.length, 0, 'no shard map means no network request');

    const data = { ...clone(photos), shards: { tudor: 'tudor.json' } };
    assert.equal(await loadBrandPhotos('Rolex', { data }), data);
    assert.equal(await loadBrandPhotos('Seiko', { data }), data);
    assert.equal(calls.length, 0, 'brands without a shard make no request');
    assert.equal(photoFor(tudorRecord, data).level, 'silhouette');

    const [a, b, c] = await Promise.all([
      loadBrandPhotos('Tudor', { data }), loadBrandPhotos('tudor', { data }), loadBrandPhotos('TUDOR', { data })
    ]);
    assert.equal(a, data); assert.equal(b, data); assert.equal(c, data);
    assert.equal(calls.length, 1, 'concurrent requests share one fetch');
    assert(calls[0].endsWith('/watch-search/data/photos/tudor.json'), calls[0]);
    await loadBrandPhotos('Tudor', { data });
    assert.equal(calls.length, 1, 'loaded shards are cached');
    assert.equal(photoFor(tudorRecord, data).matched, 'tudor-one');
    assert.equal(photoFor(tudorRecord, data).src, entry.file);
    assert.equal(photoFor({ ...tudorRecord, dial: 'Definitely another dial' }, data).level, 'silhouette');
    for (const [id, photo] of Object.entries(photos.photos)) assert.deepEqual(data.photos[id], photo, id);

    // Root entries win over shard entries with the same id or product code.
    const rootWins = { ...clone(photos), shards: { rolex: 'rolex.json' } };
    const changed = clone(photos.photos['rolex-sea-dweller-126600']);
    changed.file = cdn + 'v1/rolex/changed.webp';
    changed.thumb = cdn + 'v1/rolex/changed-thumb.webp';
    // Each shard stays internally unique; 'rolex-copy' repeats a root product code under a new id.
    const responses = [
      shardOf('rolex', { 'rolex-sea-dweller-126600': changed }),
      shardOf('rolex', { 'rolex-copy': { ...changed, file: cdn + 'v1/rolex/copy.webp', thumb: cdn + 'v1/rolex/copy-thumb.webp' } })
    ];
    respond = () => ({ ok: true, json: async () => responses.shift() });
    await loadBrandPhotos('Rolex', { data: rootWins });
    assert.deepEqual(rootWins.photos['rolex-sea-dweller-126600'], photos.photos['rolex-sea-dweller-126600']);
    assert(!('rolex-copy' in rootWins.photos), 'a shard cannot add a second photo for a root product code');
    const rootCode = { ...clone(photos), shards: { rolex: 'rolex-copy.json' } };
    await loadBrandPhotos('Rolex', { data: rootCode });
    assert.equal(responses.length, 0);
    assert(!('rolex-copy' in rootCode.photos), 'a shard cannot add a second photo for a root product code');
    assert.deepEqual(rootCode.photos['rolex-sea-dweller-126600'], photos.photos['rolex-sea-dweller-126600']);

    // Invalid or failed shards are rejected, leave the manifest untouched and can be retried.
    const broken = { ...clone(photos), shards: { tudor: 'tudor-retry.json' } };
    respond = () => ({ ok: true, json: async () => ({ ...clone(shard), brand: 'rolex' }) });
    await assert.rejects(loadBrandPhotos('Tudor', { data: broken }), /could not be read/);
    assert(!('tudor-one' in broken.photos));
    respond = () => ({ ok: false });
    await assert.rejects(loadBrandPhotos('Tudor', { data: broken }), /could not load/);
    respond = () => ({ ok: true, json: async () => clone(shard) });
    await loadBrandPhotos('Tudor', { data: broken });
    assert.equal(photoFor(tudorRecord, broken).matched, 'tudor-one');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('the root takedown list blocks shard photos by watch id and by maker name', async () => {
  const { loadBrandPhotos, photoFor, eligiblePhoto } = await matcher;
  const shard = shardOf('tudor', { 'tudor-one': cdnPhoto(tudorRecord, 'tudor') });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => clone(shard) });
  try {
    for (const takedown of [[], ['tudor-one'], ['Tudor'], [' tudor ']]) {
      const data = { ...clone(photos), takedown, shards: { tudor: 'tudor.json' } };
      await loadBrandPhotos('Tudor', { data });
      assert.deepEqual(data.takedown, takedown);
      const expected = takedown.length ? 'silhouette' : 'exact';
      assert.equal(photoFor(tudorRecord, data).level, expected, JSON.stringify(takedown));
      assert.equal(eligiblePhoto(data, 'tudor-one'), !takedown.length);
    }
    const withShardTakedown = { ...clone(photos), shards: { tudor: 'tudor.json' } };
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ ...clone(shard), takedown: [] }) });
    await loadBrandPhotos('Tudor', { data: withShardTakedown });
    assert.deepEqual(withShardTakedown.takedown, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('jsDelivr media URLs must be pinned to a full commit SHA or a version tag, never a mutable branch ref', async () => {
  const { validPhotos, validPhotoShard } = await matcher;
  const base = clone(photos.photos['rolex-sea-dweller-126600']);
  const withPaths = (file, thumb) => ({ ...clone(photos), photos: { 'rolex-sea-dweller-126600': { ...base, file, thumb } } });
  const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  for (const ref of [sha, 'v1', 'v1.0', 'v1.0.0', 'v12.3.4']) {
    const file = cdn + ref + '/rolex/sea-dweller.webp', thumb = cdn + ref + '/rolex/sea-dweller-thumb.webp';
    assert(validPhotos(withPaths(file, thumb)), ref);
    assert(validPhotoShard(shardOf('rolex', { 'rolex-sea-dweller-126600': { ...base, file, thumb } }), 'rolex'), ref);
  }
  for (const ref of ['main', 'master', 'latest', 'wave12', 'HEAD', '3f2a9c1', 'release_2026.12', sha.toUpperCase(),
    sha + 'a', 'v', 'v1.0.0.0', 'v1.0.0-beta', 'V1']) {
    for (const bad of [cdn + ref + '/rolex/sea-dweller.webp', cdn + ref + '/rolex/sea-dweller-thumb.webp']) {
      assert(!validPhotos(withPaths(bad, base.thumb)), bad);
      assert(!validPhotos(withPaths(base.file, bad)), bad);
      assert(!validPhotoShard(shardOf('rolex', { 'rolex-sea-dweller-126600': { ...base, file: bad } }), 'rolex'), bad);
    }
  }
});

// Minimal DOM stand-in so watchPhoto and savedPhoto can run under node --test.
function fakeElement(tag) {
  const children = [];
  return {
    tagName: tag, children: children, childNodes: children, attributes: {}, listeners: {},
    append(...nodes) { children.push(...nodes); },
    replaceChildren(...nodes) { children.splice(0, children.length, ...nodes); },
    addEventListener(name, fn) { this.listeners[name] = fn; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return name in this.attributes ? this.attributes[name] : (name === 'src' ? this.src ?? null : null); },
    querySelectorAll(selector) { return children.filter(child => child.tagName === selector); },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
    isConnected: true
  };
}
const settle = async (done, tries = 200) => {
  for (let i = 0; i < tries && !done(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setTimeout(resolve, 30));
};
const shardCalls = calls => calls.filter(url => url.includes('/watch-search/data/photos/')).map(url => url.split('/').pop()).sort();

test('private Vault views load every declared photo shard uniformly, while public views load only the browsed brand', async () => {
  const { watchPhoto, savedPhoto } = await matcher;
  const rolexRecord = records.find(record => record.maker === 'Rolex' &&
    photoIdentityFieldsForTest.every(field => typeof record[field] === 'string' && record[field].trim()));
  const shards = {
    tudor: shardOf('tudor', { 'tudor-one': cdnPhoto(tudorRecord, 'tudor') }),
    rolex: shardOf('rolex', { 'rolex-shard-one': cdnPhoto(rolexRecord, 'rolex-shard') }),
    omega: shardOf('omega', {})
  };
  // Distinct shard file names keep each scenario independent of the shared shard request cache.
  // Shard responses are cached by URL, so every scenario uses its own shard file names and every request is visible.
  let scenario = 0;
  const manifest = tag => ({ ...clone(photos), shards: Object.fromEntries(['tudor', 'rolex', 'omega'].map(brand =>
    [brand, brand + '-' + tag + '-' + scenario + '.json'])) });
  const expectedShards = tag => ['omega', 'rolex', 'tudor'].map(brand => brand + '-' + tag + '-' + scenario + '.json');
  const originalFetch = globalThis.fetch, originalDocument = globalThis.document, originalCreate = URL.createObjectURL;
  globalThis.document = { createElement: fakeElement, querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, body: fakeElement('body') };
  const hadWindow = 'window' in globalThis;
  if (!hadWindow) globalThis.window = { addEventListener() {} };
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  if (typeof location === 'undefined') Object.defineProperty(globalThis, 'location', { value: new URL('https://mrtictoctalk.com/collector-vault/'), configurable: true });
  URL.createObjectURL = () => 'blob:test';
  let calls = [], savedManifest;
  const slow = Promise.withResolvers();
  globalThis.fetch = async url => {
    url = String(url); calls.push(url);
    const name = url.split('/').pop();
    if (name.startsWith('omega-slow-')) await slow.promise;
    if (name.startsWith('rolex-public-')) return Response.json(json('watch-search/data/photos/rolex.json'));
    if (url === shards.tudor.photos['tudor-one'].thumb) return new Response('image', { headers: { 'Content-Type': 'image/webp' } });
    const brand = Object.keys(shards).find(key => name.startsWith(key + '-'));
    if (brand && url.includes('/watch-search/data/photos/') && name.endsWith('.json')) return { ok: true, json: async () => clone(shards[brand]), blob: async () => null };
    if (name === 'photos.json') return { ok: true, json: async () => savedManifest };
    // Serve real repository files so the saved view can load its catalogue context.
    const local = url.startsWith('file:') ? new URL(url) : null;
    if (local && existsSync(local) && statSync(local).isFile()) {
      return { ok: true, json: async () => JSON.parse(readFileSync(local, 'utf8')), blob: async () => null };
    }
    return { ok: false, json: async () => { throw new Error('not found'); }, blob: async () => null };
  };
  try {
    // Private view of one saved Tudor watch: every declared shard is requested, in the same fixed order.
    const privateSets = [];
    for (const watch of [tudorRecord, rolexRecord, { maker: 'Omega', model: 'Speedmaster' }]) {
      calls = []; scenario++;
      watchPhoto(watch, { size: 96, privateView: true, data: manifest('private') });
      await settle(() => shardCalls(calls).length >= 3);
      privateSets.push([shardCalls(calls), expectedShards('private')]);
    }
    for (const [set, expected] of privateSets) assert.deepEqual(set, expected);

    // One stalled shard must not hold up a ready private thumbnail.
    calls = []; scenario++;
    const frame = watchPhoto(tudorRecord, { privateView: true, data: manifest('slow') });
    await settle(() => frame.querySelector('img').src === 'blob:test');
    slow.resolve();
    assert.deepEqual(shardCalls(calls), expectedShards('slow'));
    assert.equal(frame.querySelector('img').src, 'blob:test', 'Tudor paints before Omega resolves');

    // Public browse of one Tudor: only the Tudor shard is requested.
    calls = []; scenario++;
    watchPhoto(tudorRecord, { size: 96, data: manifest('public') });
    await settle(() => shardCalls(calls).length >= 1);
    assert.deepEqual(shardCalls(calls), [expectedShards('public')[2]]);
    calls = []; scenario++;
    const app = read('app/app.js');
    const options = app.match(/photoOf\(record, (\{ owner: false, privateView: false \})/)[1];
    const addPhoto = new Function('watchPhoto', 'photoData', 'catalogue',
      app.slice(app.indexOf('function photoOf('), app.indexOf('function shoppingLink(')) +
      'return watch => photoOf(watch, ' + options + ');')(watchPhoto, manifest('public'));
    const results = ['M126200-0002', 'M128235-0009', 'M126067-0002'].map(code => {
      const img = addPhoto(records.find(record => record.product_code === code)).querySelector('img');
      return { img, expected: 'https://mrtictoctalk.com/mrtictoctalk-watch-media/rolex/' + code.toLowerCase() + '-thumb.webp' };
    });
    await settle(() => results.every(({ img, expected }) => img.src === expected));
    for (const { img, expected } of results) assert.equal(img.src, expected);
    assert.deepEqual(shardCalls(calls), [expectedShards('public')[1]]);

    // The saved Vault detail view (savedPhoto) also loads every declared shard, whatever the saved watch.
    // loadPhotos caches one root manifest, so both saved views share it. The first saved view requests every declared
    // shard, and the next saved view of a different brand adds no brand-specific shard request.
    calls = []; scenario++;
    savedManifest = manifest('saved');
    const allSaved = expectedShards('saved');
    savedPhoto(tudorRecord, 96);
    await settle(() => shardCalls(calls).length >= 3);
    assert.deepEqual(shardCalls(calls), allSaved);
    calls = [];
    savedPhoto({ maker: 'Omega', model: 'Speedmaster' }, 96);
    await settle(() => false, 20);
    assert.deepEqual(shardCalls(calls), [], 'a later saved view adds no shard request chosen by its brand');
  } finally {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreate;
    if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument;
    if (!originalLocation) delete globalThis.location;
    if (!hadWindow) delete globalThis.window;
  }
});

test('saved watch from itemOf() whose catalogue record omits model still matches its exact photo', async () => {
  const { photoFor } = await matcher;
  const { itemOf } = await import('../../watch-search/collection-actions.js');
  const gsRec = {
    id: 'grand-seiko-sbga211', maker: 'Grand Seiko', collection: 'Heritage Collection',
    reference: 'SBGA211', product_code: 'SBGA211', metal: 'High-Intensity Titanium',
    bracelet: 'High-Intensity Titanium'
  };
  const photoEntry = {
    file: cdn + '1ecf7c9460977a0d0b26cafe36c17619cda66114/grand-seiko/sbga211.webp',
    thumb: cdn + '1ecf7c9460977a0d0b26cafe36c17619cda66114/grand-seiko/sbga211-thumb.webp',
    width: 640, height: 640, alt: 'Grand Seiko SBGA211', credit: 'Grand Seiko',
    author: 'Grand Seiko', license: 'Official', license_url: 'https://www.grand-seiko.com/',
    source_url: 'https://www.grand-seiko.com/us-en/collections/sbga211g',
    kind: 'brand_cleared', status: 'ok', checked_on: '2026-12-23',
    watch: {
      maker: 'Grand Seiko', collection: 'Heritage Collection', reference: 'SBGA211',
      product_code: 'SBGA211', metal: 'High-Intensity Titanium', bracelet: 'High-Intensity Titanium'
    }
  };
  const data = { ...clone(photos), photos: { 'grand-seiko-sbga211': photoEntry } };
  const context = { records: [gsRec], styles: {} };
  const saved = itemOf(gsRec, data);
  assert.equal(saved.model, 'Heritage Collection');
  assert.equal(photoFor(saved, data, context).matched, 'grand-seiko-sbga211');
  assert.equal(photoFor({ ...saved, model: 'Wrong Model' }, data, context).matched, null);
});

test('thumbnailBlob rejects HTTP 204, empty and non-image responses, clears them, and a later 200 image/webp retry succeeds', async () => {
  const { paintPhoto } = await matcher;
  const thumb = cdn + '1ecf7c9460977a0d0b26cafe36c17619cda66114/grand-seiko/sbga211-thumb.webp';
  const originalFetch = globalThis.fetch, originalCreate = URL.createObjectURL;
  let created = 0;
  URL.createObjectURL = () => 'blob:retry-' + (++created);
  const tick = () => new Promise(resolve => setTimeout(resolve, 20));
  let attempt = 0;
  const paint = async (url = thumb) => {
    const img = { src: '', alt: '' };
    paintPhoto(img, { thumb: url, src: url.replace('-thumb', ''), alt: 'Grand Seiko SBGA211', matched: 'grand-seiko-sbga211' }, { privateView: true });
    await tick();
    return img.src;
  };
  try {
    for (const bad of [
      () => new Response(null, { status: 204 }),
      () => new Response(new Uint8Array(0), { status: 200, headers: { 'content-type': 'image/webp' } }),
      () => new Response('<html>error</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => new Response(null, { status: 404 })
    ]) {
      // A fresh URL per case, because a successful thumbnail stays cached as a blob URL.
      const url = thumb.replace('sbga211-thumb', 'sbga211-retry-' + (++attempt) + '-thumb');
      globalThis.fetch = async () => bad();
      assert.equal(await paint(url), '', 'rejected response leaves the silhouette');
      globalThis.fetch = async () => new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'content-type': 'image/webp' } });
      assert.match(await paint(url), /^blob:retry-/, 'a later 200 image/webp retry succeeds');
      globalThis.fetch = async () => { throw new Error('a successful thumbnail must stay cached'); };
      assert.match(await paint(url), /^blob:retry-/, 'successful blob reused');
    }
  } finally {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreate;
  }
});

test('concurrent jsDelivr thumbnail fetches never exceed 6 in flight', async () => {
  const { paintPhoto } = await matcher;
  const originalFetch = globalThis.fetch, originalCreate = URL.createObjectURL;
  URL.createObjectURL = () => 'blob:queued';
  let active = 0, peak = 0, started = 0;
  globalThis.fetch = async () => {
    active++; started++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 15));
    active--;
    return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'content-type': 'image/webp' } });
  };
  try {
    const imgs = Array.from({ length: 40 }, (_, i) => {
      const img = { src: '', alt: '' };
      const thumb = cdn + '1ecf7c9460977a0d0b26cafe36c17619cda66114/seiko/queue-' + i + '-thumb.webp';
      paintPhoto(img, { thumb, src: thumb, alt: 'Queued ' + i, matched: 'seiko-queue-' + i }, { privateView: true });
      return img;
    });
    for (let i = 0; i < 400 && imgs.some(img => img.src !== 'blob:queued'); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(started, 40, 'every queued thumbnail is eventually fetched');
    assert.ok(imgs.every(img => img.src === 'blob:queued'));
    assert.ok(peak <= 6, 'peak concurrent jsDelivr fetches ' + peak);
    assert.ok(peak > 1, 'fetches still run concurrently');
  } finally {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreate;
  }
});

test('Vault captions preserve hyphens in names, product codes and dial descriptions', () => {
  const caption = new Function(read('app/app.js').match(/^const caption = .*$/m)[0] + ' return caption;')();
  for (const value of ['Rolex Day-Date 36', 'M126200-0002', 'M128235-0009', 'M126067-0002', 'Rosé-colour']) {
    assert.equal(caption(value), value);
  }
  assert.equal(caption('Day - Date'), 'Day · Date');
});

test('public photo records carry no permission status: no kind field and no cleared, uncleared, confirmed or approved by Will claim', async () => {
  const { readdirSync } = require('node:fs');
  const { validPhotos, validPhotoShard, photoFor, eligiblePhoto } = await matcher;
  const NEUTRAL = 'Reference image from the brand official product page';
  const forbidden = /brand_cleared|brand_uncleared|approved by Will|\b(?:un)?confirmed\b|\buncleared\b|\bcleared\b/i;
  const shardDir = 'watch-search/data/photos';
  const shardFiles = readdirSync(join(root, shardDir)).filter(name => name.endsWith('.json')).sort();
  assert.equal(shardFiles.length, 65, 'all 65 brand photo shards are published');
  assert(validPhotos(photos), 'the published root photo manifest is valid without a kind field');
  const files = [['watch-search/data/photos.json', photos]];
  for (const file of shardFiles) {
    const shard = json(shardDir + '/' + file);
    assert(validPhotoShard(shard, shard.brand), 'invalid photo shard ' + file);
    files.push([shardDir + '/' + file, shard]);
  }
  const merged = structuredClone(photos);
  let total = 0, live = 0;
  for (const [name, data] of files) {
    assert(!forbidden.test(read(name)), name + ' still carries a public permission status claim');
    for (const [id, photo] of Object.entries(data.photos)) {
      total++;
      assert(!Object.hasOwn(photo, 'kind'), id + ' must omit the permission status field');
      assert.equal(photo.license, NEUTRAL, id + ' must carry the neutral reference image attribution');
      assert.equal(photo.status, 'ok', id + ' must stay live (status ok)');
      if (name !== 'watch-search/data/photos.json') merged.photos[id] = photo;
    }
  }
  for (const id of Object.keys(merged.photos)) if (eligiblePhoto(merged, id)) live++;
  assert.equal(total, 17316, 'all 17,316 published photo records are present');
  assert.equal(Object.keys(merged.photos).length, 17316, 'shards merge without dropping or replacing photos');
  assert.equal(live, 17316, 'all 17,316 published photos stay eligible to render');

  // Every published photo still resolves to its exact live photo (full and thumb URLs) through the public matcher.
  const ctx = await context;
  const byCode = new Map(records.map(record => [record.maker + '\n' + record.product_code, record]));
  // Index photos by product code so each lookup inspects only the candidates for that code.
  const photosByCode = new Map();
  for (const entry of Object.entries(merged.photos)) {
    const key = entry[1].watch.product_code.trim().toLowerCase();
    if (!photosByCode.has(key)) photosByCode.set(key, {});
    photosByCode.get(key)[entry[0]] = entry[1];
  }
  let matched = 0;
  for (const [id, photo] of Object.entries(merged.photos)) {
    const record = byCode.get(photo.watch.maker + '\n' + photo.watch.product_code);
    assert(record, id + ' has no catalogue record');
    const candidates = { ...merged, photos: photosByCode.get(photo.watch.product_code.trim().toLowerCase()) ?? {} };
    const found = photoFor({ ...record, brand: record.maker }, candidates, ctx);
    assert.equal(found.matched, id, id + ' no longer renders its exact photo');
    assert.equal(found.src, photo.file, id);
    assert.equal(found.thumb, photo.thumb, id);
    matched++;
  }
  assert.equal(matched, 17316, 'every published photo still matches its exact catalogue watch and renders live');

  // Records without a kind stay valid, and an unknown kind is still rejected.
  const withoutKind = structuredClone(photos);
  for (const photo of Object.values(withoutKind.photos)) delete photo.kind;
  assert(validPhotos(withoutKind));
  const badKind = structuredClone(withoutKind);
  Object.values(badKind.photos)[0].kind = 'something_else';
  assert(!validPhotos(badKind), 'an unknown kind is still rejected');
});
