const assert = require('node:assert/strict');
const { readFileSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const root = join(__dirname, '../..');
const read = name => readFileSync(join(root, name), 'utf8');
const json = name => JSON.parse(read(name));
const photos = json('watch-search/data/photos.json');
const styles = json('watch-search/lookup/styles.json');
const records = json('watch-search/data/index.json').brands.flatMap(brand => brand.files.flatMap(file =>
  json('watch-search/data/' + file)));
const matcher = import('../../watch-search/photos.js');
const context = import('../../watch-search/lookup.js').then(({ createLookup }) => ({
  records, styles, lookup: createLookup(records, json('watch-search/lookup/nicknames.json'))
}));

test('photos are local, credited and within both image budgets', async () => {
  const { validPhotos } = await matcher;
  assert(validPhotos(photos));
  const raw = read('watch-search/data/photos.json');
  const ids = [...raw.matchAll(/^ {4}"([a-z0-9-]+)": \{$/gm)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const photo of Object.values(photos.photos)) {
    assert(photo.credit && photo.author && photo.license && photo.license_url && photo.source_url && photo.checked_on);
    for (const [field, max] of [['file', 90_000], ['thumb', 20_000]]) {
      assert(statSync(join(root, photo[field])).size <= max, photo[field]);
    }
  }
  assert(!validPhotos({ ...photos, matches: [...photos.matches, { ...photos.matches[0], photo: 'missing' }] }));
  assert(!read('assets/js/vault-register.js').includes('logo-mark.png'));
});

test('typo tolerant identification stays inside model families and respects photo availability', async () => {
  const { photoFor, matchWatch } = await matcher;
  const lookup = await context;
  function find(model, reference, brand = 'Rolex') {
    return photoFor({ brand, model, reference }, photos, lookup);
  }
  // Family and model names alone never borrow a single-variant photo.
  for (const model of ['Seadweller', 'sea dweller', 'Sea Dweller 43', 'sea dwellr']) {
    assert.equal(find(model).matched, null, model);
    assert.equal(find(model).level, 'silhouette', model);
  }
  assert.equal(find('', '126600').matched, 'rolex-sea-dweller-126600');
  assert.equal(find('Deepsea').level, 'silhouette');
  assert.equal(find('GMT-Master II', '16710').level, 'silhouette');
  assert.equal(find('GMT-Master II', '126720VTNR').level, 'silhouette');
  // 126710GRNR has a Jubilee and an Oyster version, so the reference alone is ambiguous.
  assert.equal(find('GMT-Master II', '126710GRNR').level, 'silhouette');
  assert.equal(photoFor({ brand: 'Rolex', model: 'GMT-Master II', reference: '126710GRNR',
    specs: { bracelet: 'Oyster, three-piece solid links' } }, photos, lookup).matched, 'rolex-gmt-master-ii-126710grnr');
  const datejust = { brand: 'Rolex', model: 'Datejust' };
  assert(lookup.lookup.query('Rolex Datejust').watches.some(record => record.collection === 'Lady-Datejust'));
  assert.equal(matchWatch(datejust, lookup).collection, 'Datejust');
  assert.equal(find('Datejust').level, 'silhouette');
  assert.equal(matchWatch({ brand: 'Rolex', model: 'Lady-Datejust' }, lookup).collection, 'Lady-Datejust');
  assert.equal(find('Lady-Datejust').level, 'silhouette');
  assert.equal(find('Constellation', '', 'Omega').level, 'silhouette');
  assert.equal(find('5 Sports', '', 'Seiko').level, 'silhouette');
  const rejected = { brand: 'Rolex', model: 'Seadweller', matched_by: 'none' };
  assert.equal(matchWatch(rejected, lookup), null);
  assert.equal(photoFor(rejected, photos, lookup).level, 'silhouette');
  assert.equal(photoFor({ maker: 'Rolex', collection: 'Sea-Dweller' }, photos, lookup).level, 'silhouette');
  assert.equal(photoFor({ ...records.find(record => record.product_code === 'M126600-0002') },
    { ...photos, takedown: ['Rolex'] }, lookup).level, 'silhouette');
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
