// Guard for Will's rule: every watch photo must match its exact model, reference, metal and dial.
// A photo may only be shown for the one catalogue product code it was verified against.
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const root = join(__dirname, '../..');
const json = name => JSON.parse(readFileSync(join(root, name), 'utf8'));
const photos = json('watch-search/data/photos.json');
const records = json('watch-search/data/index.json').brands.flatMap(brand => brand.files.flatMap(file =>
  json('watch-search/data/' + file)));
const byCode = new Map(records.map(record => [record.product_code.toUpperCase(), record]));
const photosModule = import('../../watch-search/photos.js');
const context = import('../../watch-search/lookup.js').then(({ createLookup }) => ({
  records, styles: json('watch-search/lookup/styles.json'),
  lookup: createLookup(records, json('watch-search/lookup/nicknames.json'))
}));
const silhouette = photo => photo.level === 'silhouette' && /silhouette-(sport|dress|chrono)\.svg$/.test(photo.src);

// Verified identity of every photo that may be shown for a catalogue record: the exact product code
// and the metal, dial, bracelet and bezel visible in that photo. Update only after checking the image.
const verified = {
  'M126900-0001': { photo: 'rolex-air-king', metal: 'Oystersteel', dial: 'Black', bracelet: 'Oyster, three-piece solid links' },
  'M126334-0033': { photo: 'rolex-datejust', metal: 'White Rolesor - combination of Oystersteel and white gold', dial: 'Green ombré', bracelet: 'Oyster, three-piece solid links' },
  'M136660-0005': { photo: 'rolex-deepsea', metal: 'Oystersteel', dial: 'D-blue', bracelet: 'Oyster, three-piece solid links' },
  'M124270-0001': { photo: 'rolex-explorer-36-124270', metal: 'Oystersteel', dial: 'Black', bracelet: 'Oyster, three-piece solid links' },
  'M126710BLNR-0003': { photo: 'rolex-gmt-master-ii', metal: 'Oystersteel', dial: 'Black', bracelet: 'Oyster, three-piece solid links' },
  'M126710GRNR-0004': { photo: 'rolex-gmt-master-ii-126710grnr', metal: 'Oystersteel', dial: 'Black', bracelet: 'Oyster, three-piece solid links' },
  'M126600-0002': { photo: 'rolex-sea-dweller-126600', metal: 'Oystersteel', dial: 'Intense black', bracelet: 'Oyster, three-piece solid links' },
  'M126603-0001': { photo: 'rolex-sea-dweller', metal: 'Yellow Rolesor - combination of Oystersteel and yellow gold', dial: 'Intense black', bracelet: 'Oyster, three-piece solid links' },
  'M124060-0001': { photo: 'rolex-submariner-124060', metal: 'Oystersteel', dial: 'Black', bracelet: 'Oyster, three-piece solid links' },
  'M126613LB-0002': { photo: 'rolex-submariner', metal: 'Yellow Rolesor - combination of Oystersteel and yellow gold', dial: 'Royal blue', bracelet: 'Oyster, three-piece solid links' },
  'M226658-0001': { photo: 'rolex-yacht-master', metal: '18 kt yellow gold', dial: 'Black', bracelet: 'Oysterflex' }
};

test('photo data only binds photos to one exact product code', async () => {
  const { validPhotos } = await photosModule;
  assert(validPhotos(photos));
  const usedPhotos = new Map(), usedFiles = new Map(), usedCodes = new Map();
  for (const match of photos.matches) {
    assert.equal(match.level, 'product', 'family/model/reference photo match is not allowed: ' + JSON.stringify(match));
    assert.equal(match.product_codes.length, 1);
    const code = match.product_codes[0].toUpperCase();
    const record = byCode.get(code);
    assert(record, 'photo ' + match.photo + ' names a product code that is not in the catalogue: ' + code);
    assert.equal(record.maker, match.maker);
    assert(!usedCodes.has(code), 'product code ' + code + ' has more than one photo');
    usedCodes.set(code, match.photo);
    const file = photos.photos[match.photo].file;
    assert(!usedPhotos.has(match.photo) || usedPhotos.get(match.photo) === code, 'photo ' + match.photo + ' is shared by distinct product codes');
    assert(!usedFiles.has(file) || usedFiles.get(file) === code, 'image ' + file + ' is shared by distinct product codes');
    usedPhotos.set(match.photo, code);
    usedFiles.set(file, code);
    const check = verified[code];
    assert(check, 'no verified identity recorded for ' + code);
    assert.equal(check.photo, match.photo, code);
    for (const field of ['metal', 'dial', 'bracelet']) assert.equal(record[field], check[field], code + ' ' + field);
  }
  assert.deepEqual(photos.brands, {}, 'brand fallback photos are not allowed');
});

test('every catalogue record shows its exact verified photo or the neutral silhouette', async () => {
  const { photoFor } = await photosModule;
  const lookup = await context;
  const files = new Map();
  let exact = 0, blank = 0;
  for (const record of records) {
    for (const ctx of [lookup, { styles: lookup.styles }]) {
      const photo = photoFor(record, photos, ctx);
      assert.notEqual(photo.level, 'family', record.product_code);
      assert.notEqual(photo.level, 'model', record.product_code);
      assert.notEqual(photo.level, 'brand', record.product_code);
      const check = verified[record.product_code];
      if (check) {
        assert.equal(photo.level, 'product', record.product_code);
        assert.equal(photo.matched, check.photo, record.product_code);
        for (const field of ['metal', 'dial', 'bracelet']) assert.equal(record[field], check[field], record.product_code + ' ' + field);
      } else {
        assert(silhouette(photo), record.product_code + ' shows ' + photo.src);
      }
    }
    const photo = photoFor(record, photos, lookup);
    if (photo.level === 'product') {
      exact++;
      const codes = files.get(photo.src) ?? new Set();
      codes.add(record.product_code);
      files.set(photo.src, codes);
    } else blank++;
  }
  for (const [src, codes] of files) assert.equal(codes.size, 1, src + ' is shared by ' + [...codes].join(', '));
  assert.equal(exact, Object.keys(verified).length);
  assert.equal(exact + blank, records.length);
  console.log('exact photos: ' + exact + ', silhouettes: ' + blank + ', records: ' + records.length);
});

test('family headers, tiles and suggestions never borrow a single-variant photo', async () => {
  const { photoFor } = await photosModule;
  const lookup = await context;
  const families = new Set(records.map(record => record.maker + '\n' + record.collection));
  for (const key of families) {
    const [maker, collection] = key.split('\n');
    assert(silhouette(photoFor({ maker, collection }, photos, lookup)), key);
  }
  for (const maker of new Set(records.map(record => record.maker))) assert(silhouette(photoFor({ maker }, photos, lookup)), maker);
  for (const model of ['Seadweller', 'sea dweller', 'Sea-Dweller', 'Submariner', 'Daytona', 'Datejust']) {
    assert(silhouette(photoFor({ brand: 'Rolex', model }, photos, lookup)), model);
  }
  // Generated /watches/ pages: no family header, tile or row may show a family photo.
  const pages = require('node:fs').readdirSync(join(root, 'watches'), { recursive: true }).filter(p => p.endsWith('.html'));
  for (const page of pages) {
    const html = readFileSync(join(root, 'watches', page), 'utf8');
    assert(!html.includes('Photo shows the '), page + ' still labels a family photo');
    for (const hero of html.matchAll(/<figure class="directory-photo"><img src="([^"]+)"/g)) {
      assert(/silhouette-(sport|dress|chrono)\.svg$/.test(hero[1]), page + ' family header shows ' + hero[1]);
    }
  }
  const family = readFileSync(join(root, 'watches/rolex/sea-dweller/index.html'), 'utf8');
  assert(!/<figure class="directory-photo">[^]*?rolex-sea-dweller\.webp/.test(family), 'Sea-Dweller family header shows the two-tone');
  // The two-tone thumbnail may only appear on the two-tone 126603 row.
  for (const row of family.matchAll(/<li class="directory-row" id="([^"]+)"[^]*?<\/li>/g)) {
    if (row[0].includes('sea-dweller-thumb.webp')) assert.equal(row[1], 'rolex-m126603-0001');
  }
  assert(family.includes('sea-dweller-126600-thumb.webp'), 'steel 126600 keeps its own photo');
});

test('a saved photo_id never overrides the exact identity', async () => {
  const { photoFor } = await photosModule;
  const lookup = await context;
  const steel = records.find(record => record.product_code === 'M126600-0002');
  const saved = { catalogue_id: steel.id, brand: 'Rolex', model: 'Sea-Dweller', reference: '126600',
    collection: 'Sea-Dweller', matched_by: 'catalogue', photo_id: 'rolex-sea-dweller' };
  assert.equal(photoFor(saved, photos, lookup).matched, 'rolex-sea-dweller-126600');
  const twoTone = photoFor({ ...saved, catalogue_id: 'rolex-m126603-0001', reference: '126603' }, photos, lookup);
  assert.equal(twoTone.matched, 'rolex-sea-dweller');
  // Saved family photo on a record without an exact photo falls back to the silhouette.
  const sub = records.find(record => record.product_code === 'M126610LN-0001') ??
    records.find(record => record.reference === '126610LN');
  assert(silhouette(photoFor({ catalogue_id: sub.id, brand: 'Rolex', reference: sub.reference,
    collection: 'Submariner', photo_id: 'rolex-submariner' }, photos, lookup)));
  // Jubilee GMT variants never get the Oyster GMT photo, even with a stale photo_id.
  for (const code of ['M126710BLNR-0002', 'M126710GRNR-0003']) {
    const gmt = records.find(record => record.product_code === code);
    assert(silhouette(photoFor(gmt, photos, lookup)), code);
    assert(silhouette(photoFor({ catalogue_id: gmt.id, brand: 'Rolex', reference: gmt.reference, photo_id: 'rolex-gmt-master-ii' }, photos, lookup)), code);
  }
  for (const code of ['M126300-0005', 'M126300-0029']) {
    const dj = records.find(record => record.product_code === code);
    assert(silhouette(photoFor(dj, photos, lookup)), code);
  }
  // Manual entry: a reference alone is not enough when variants differ.
  assert(silhouette(photoFor({ brand: 'Rolex', model: 'GMT-Master II', reference: '126710BLNR' }, photos, lookup)));
  assert.equal(photoFor({ brand: 'Rolex', model: 'Sea-Dweller', reference: '126600' }, photos, lookup).matched, 'rolex-sea-dweller-126600');
  assert.equal(photoFor({ brand: 'Rolex', model: 'Seadweller', matched_by: 'none', reference: '126600' }, photos, lookup).level, 'silhouette');
});

test('strap finder images never show a mismatched Rolex variant', () => {
  const images = json('_data/watch_images.json');
  assert.equal(images['rolex-sea-dweller-126600'].image, '/assets/img/models/rolex/sea-dweller-126600.webp');
  const familyFiles = ['rolex-sea-dweller', 'rolex-submariner', 'rolex-datejust', 'rolex-daytona', 'rolex-explorer',
    'rolex-gmt-master-ii', 'rolex-oyster-perpetual', 'rolex-yacht-master', 'rolex-deepsea', 'rolex-air-king']
    .map(name => '/assets/img/watches/' + name + '.webp');
  for (const [id, entry] of Object.entries(images)) {
    assert(existsSync(join(root, entry.image)), id);
    if (id.startsWith('rolex-')) assert(!familyFiles.includes(entry.image), id + ' uses a Rolex family photo');
  }
});

test('a stale catalogue_id or product_code never beats a contradicting saved identity', async () => {
  const { photoFor, exactRecord } = await photosModule;
  const lookup = await context;
  const steel = records.find(record => record.product_code === 'M126600-0002');
  const saved = { id: 'saved-1', catalogue_id: steel.id, brand: 'Rolex', model: 'Sea-Dweller', reference: '126600',
    collection: 'Sea-Dweller', matched_by: 'catalogue', photo_id: 'rolex-sea-dweller',
    specs: { dial: steel.dial, bezel: steel.bezel, bracelet: steel.bracelet, metal: steel.metal } };
  // Unchanged saved watch keeps its exact steel photo.
  assert.equal(photoFor(saved, photos, lookup).matched, 'rolex-sea-dweller-126600');
  // (a) stale catalogue_id with a conflicting reference.
  for (const watch of [{ ...saved, reference: '126603' }, { ...saved, reference: '126610LN' }]) {
    assert.equal(exactRecord(watch, lookup), null, watch.reference);
    assert(silhouette(photoFor(watch, photos, lookup)), watch.reference);
  }
  // (b) conflicting metal, dial, bracelet/strap, bezel, model or brand on a saved watch with a catalogue_id.
  const conflicts = [
    { specs: { ...saved.specs, metal: 'Yellow Rolesor - combination of Oystersteel and yellow gold' } },
    { metal: 'Yellow Rolesor' }, { case_material: '18 kt yellow gold' },
    { specs: { ...saved.specs, dial: 'D-blue' } }, { dial_color: 'Blue' },
    { specs: { ...saved.specs, bracelet: 'Jubilee, five-piece links' } }, { strap: 'Oysterflex' },
    { specs: { ...saved.specs, bezel: 'Smooth' } },
    { model: 'Submariner' }, { collection: 'Submariner' }, { brand: 'Omega' }
  ];
  for (const change of conflicts) {
    const watch = { ...saved, ...change };
    assert.equal(exactRecord(watch, lookup), null, JSON.stringify(change));
    assert(silhouette(photoFor(watch, photos, lookup)), JSON.stringify(change));
  }
  // (b) the same conflicts on a saved watch that carries a product_code.
  const withCode = { ...saved, catalogue_id: null, product_code: 'M126600-0002' };
  assert.equal(photoFor(withCode, photos, lookup).matched, 'rolex-sea-dweller-126600');
  for (const change of [{ reference: '126603' }, ...conflicts]) {
    const watch = { ...withCode, ...change };
    assert(silhouette(photoFor(watch, photos, lookup)), 'product_code ' + JSON.stringify(change));
  }
  // Shortened saved metal that matches the catalogue metal is not a conflict.
  const twoTone = records.find(record => record.product_code === 'M126603-0001');
  assert.equal(photoFor({ id: 'saved-2', catalogue_id: twoTone.id, brand: 'Rolex', model: 'Sea-Dweller', reference: '126603',
    specs: { metal: 'Yellow Rolesor' } }, photos, lookup).matched, 'rolex-sea-dweller');
  // Every catalogue record still resolves to itself.
  for (const record of records) assert.equal(exactRecord(record, lookup), record, record.id);
});

test('the directory builder preserves the Datejust page 7 and Daytona page 6 redirect pages', async () => {
  const { build } = await import('../build-browse-pages.mjs');
  const { mkdtemp, rm, readFile } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const destination = await mkdtemp(join(tmpdir(), 'exact-photo-redirects-'));
  try {
    await build(destination);
    for (const [page, target] of [['rolex/datejust/page/7/index.html', '/watches/rolex/datejust/page/6/'],
      ['rolex/cosmograph-daytona/page/6/index.html', '/watches/rolex/cosmograph-daytona/page/5/']]) {
      const committed = readFileSync(join(root, 'watches', page), 'utf8');
      assert.equal(await readFile(join(destination, page), 'utf8'), committed, page + ' was not preserved');
      // The layout prints the single canonical link from canonical_path.
      assert(committed.includes('canonical_path: "' + target + '"') && !committed.includes('rel="canonical"'), page);
      assert(committed.includes('content="0; url=' + target + '"'), page);
      assert(/^robots: "noindex,follow"$/m.test(committed) && /^sitemap: false$/m.test(committed), page);
    }
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('the two-tone Sea-Dweller photo appears only on the M126603-0001 row', async () => {
  const { photoFor } = await photosModule;
  const lookup = await context;
  const users = records.filter(record => /sea-dweller-thumb\.webp|rolex-sea-dweller\.webp$/.test(photoFor(record, photos, lookup).src) ||
    photoFor(record, photos, lookup).matched === 'rolex-sea-dweller');
  assert.deepEqual(users.map(record => record.product_code), ['M126603-0001']);
  const pages = require('node:fs').readdirSync(join(root, 'watches'), { recursive: true }).filter(p => p.endsWith('.html'));
  for (const page of pages) {
    const html = readFileSync(join(root, 'watches', page), 'utf8');
    assert(!html.includes('rolex-sea-dweller.webp'), page + ' uses the full two-tone family photo');
    for (const row of html.matchAll(/<li class="directory-row" id="([^"]+)"[^]*?<\/li>/g)) {
      if (row[0].includes('sea-dweller-thumb.webp')) assert.equal(row[1], 'rolex-m126603-0001', page);
    }
    const outsideRows = html.replace(/<li class="directory-row"[^]*?<\/li>/g, '');
    assert(!outsideRows.includes('sea-dweller-thumb.webp'), page + ' shows the two-tone outside a record row');
  }
});
