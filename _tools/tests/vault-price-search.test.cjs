const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const nicknames = JSON.parse(fs.readFileSync(path.join(root, 'watch-search/lookup/nicknames.json'), 'utf8'));

function catalogueRecord(reference, predicate = () => true) {
  for (const file of fs.readdirSync(path.join(root, 'watch-search/data')).filter(name => /^rolex-\d+\.json$/.test(name))) {
    const data = JSON.parse(fs.readFileSync(path.join(root, 'watch-search/data', file), 'utf8'));
    const records = Array.isArray(data) ? data : Object.values(data).find(Array.isArray) ?? [];
    const hit = records.find(record => record.reference === reference && predicate(record));
    if (hit) return hit;
  }
  return null;
}

test('See current prices searches the exact reference, dial and metal of the opened watch', async () => {
  const { priceSearch, priceSearchUrl } = await import('../../app/price-search.mjs');

  // Discontinued 1989 GMT-Master II 16710 Coke is not in the catalogue; the owner named Coke.
  const coke = priceSearch({ brand: 'Rolex', model: 'GMT-Master II Coke', reference: '16710' }, null, nicknames);
  assert.equal(coke.query, '"Rolex" "16710" GMT-Master II Coke');
  assert.equal(coke.exact, true);

  const sea = catalogueRecord('126600');
  assert.ok(sea, 'catalogue has the steel Sea-Dweller 126600');
  const seaSearch = priceSearch({ brand: 'Rolex', model: 'Sea-Dweller', reference: '126600', specs: { dial: sea.dial, metal: sea.metal } }, sea, nicknames);
  assert.equal(seaSearch.query, '"Rolex" "126600" Sea-Dweller black steel');
  assert.ok(!/two tone|gold/.test(seaSearch.query), 'steel Sea-Dweller never searches the two-tone 126603');

  const twoTone = catalogueRecord('126603');
  if (twoTone) {
    const tt = priceSearch({ brand: 'Rolex', model: 'Sea-Dweller', reference: '126603', specs: { dial: twoTone.dial, metal: twoTone.metal } }, twoTone, nicknames);
    assert.match(tt.query, /"126603"/);
    assert.match(tt.query, /two tone/);
  }

  const dj = catalogueRecord('126231', record => /black set with diamonds/i.test(record.dial));
  assert.ok(dj, 'catalogue has the Datejust 36 black diamond dial');
  const djSearch = priceSearch({ brand: 'Rolex', model: 'Datejust 36', reference: '126231', specs: { dial: dj.dial, metal: dj.metal } }, dj, nicknames);
  assert.equal(djSearch.query, '"Rolex" "126231" Datejust 36 black diamond everose two tone');

  // Two watches of the same brand and model but different references get different searches.
  const batman = priceSearch({ brand: 'Rolex', model: 'GMT-Master II', reference: '126710BLNR' }, null, nicknames);
  const sprite = priceSearch({ brand: 'Rolex', model: 'GMT-Master II', reference: '126720VTNR' }, null, nicknames);
  assert.notEqual(batman.query, sprite.query);
  assert.match(batman.query, /"126710BLNR"/);
  assert.match(sprite.query, /"126720VTNR"/);

  // No reference saved: say so instead of pretending the search is exact.
  const none = priceSearch({ brand: 'Omega', model: 'Speedmaster' }, null, nicknames);
  assert.equal(none.exact, false);
  assert.equal(none.query, '"Omega" "Speedmaster"');

  const url = new URL(priceSearchUrl(seaSearch));
  assert.equal(url.searchParams.get('tbm'), 'shop');
  assert.equal(url.searchParams.get('q'), seaSearch.query);
});

test('The app builds the price link from the opened watch and caches the new module', () => {
  const app = fs.readFileSync(path.join(root, 'app/app.js'), 'utf8');
  assert.match(app, /priceSearch\(watch, exactRecord\(watch, catalogue\), nicknames\)/);
  assert.doesNotMatch(app, /tbm=shop/);
  const sw = fs.readFileSync(path.join(root, 'app/sw.js'), 'utf8');
  assert.match(sw, /'\/app\/price-search\.mjs'/);
});
