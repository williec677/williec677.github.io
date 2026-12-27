const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const read = path => readFileSync(resolve(__dirname, '../..', path), 'utf8');
const json = path => JSON.parse(read(path));
const manifest = json('watch-search/data/index.json');
const aliases = json('watch-search/lookup/nicknames.json');
const ids = rows => rows.map(row => row.id).sort();
let app, web, createFastLookup, createLookup, records;

before(async () => {
  const search = await import('../../app/split-search.mjs');
  createFastLookup = search.createFastLookup;
  ({ createLookup } = await import('../../watch-search/lookup.js'));
  const shard = json('watch-search/data/search-shards/rolex.json');
  records = search.decodeSearchShard(shard, shard.brand).records;
  app = createFastLookup(records, aliases);
  const rolex = manifest.brands.find(brand => brand.name === 'Rolex');
  web = createLookup(rolex.files.flatMap(file => json('watch-search/data/' + file)), aliases);
});

test('TEST 10: all 20 Rolex aliases resolve with identical confirmed IDs', () => {
  const rolex = aliases.filter(alias => alias.maker === 'Rolex');
  assert.equal(rolex.length, 20);
  for (const { nickname } of rolex) {
    const result = app.query(nickname);
    assert.equal(result.nickname.nickname, nickname);
    assert.deepEqual(ids(result.watches), ids(web.query(nickname).watches), nickname);
  }
});

test('TEST 11: only undocumented 16710 bezels are related', () => {
  const coke = app.query('Coke');
  assert.deepEqual(ids(coke.watches), ['rolex-16760']);
  assert.deepEqual(ids(coke.related), ['rolex-16710']);
  assert.deepEqual(ids(coke.related), ids(web.query('Coke').related));
  const base = records.find(row => row.id === 'rolex-16710');
  const rows = [
    { id: 'unknown', bezel: '' }, { id: 'black', bezel: 'Black' },
    { id: 'pepsi', bezel: 'Blue and red' }, { id: 'partial', bezel: 'Red' },
    { id: 'named', model: 'Coke' }, { id: 'confirmed', bezel: 'Red and black' },
    { id: 'mixed', model: 'Pepsi', bezel: 'Red and black' },
    { id: 'older', reference: '1675', bezel: 'Red and black' }
  ].map(row => ({ ...base, ...row }));
  const result = createFastLookup(rows, aliases).query('Coke');
  assert.deepEqual(ids(result.watches), ['confirmed', 'named']);
  assert.deepEqual(ids(result.related), ['unknown']);
});

test('TEST 12: status counts confirmed watches separately and asks for confirmation', () => {
  const { statusText, relatedText } = app.query('Coke').nickname;
  assert.match(statusText, /1 matching version in the catalogue\./);
  assert.ok(statusText.endsWith(relatedText));
  assert.match(relatedText, /16710: related reference.*not documented.*Confirm the bezel/);
  assert.doesNotMatch(statusText, /Pepsi|16710 is (?:a |confirmed )?Coke|[—–]| - /i);
});

test('TEST 13: Batman covers both bracelets and Batgirl only Jubilee', () => {
  const batman = app.query('Batman');
  const batgirl = app.query('Batgirl');
  assert.deepEqual(ids(batman.watches), ['rolex-116710blnr', 'rolex-m126710blnr-0002', 'rolex-m126710blnr-0003']);
  assert.deepEqual(ids(batgirl.watches), ['rolex-m126710blnr-0002']);
  assert.match(batgirl.watches[0].bracelet, /^Jubilee/i);
  for (const result of [batman, batgirl]) {
    assert.match(result.nickname.statusText, /116710BLNR and 126710BLNR on any bracelet.*126710BLNR on a Jubilee bracelet only/);
  }
});

test('TEST 14: shared John Mayer alias limits green Daytonas to 116508', () => {
  const base = { maker: 'Rolex', collection: 'Cosmograph Daytona', reference: '116508', dial: 'Green' };
  const rows = [{ ...base, id: 'green' }, { ...base, id: 'white', dial: 'White' },
    { ...base, id: 'other', reference: '126508' }];
  for (const build of [createLookup, createFastLookup]) {
    assert.deepEqual(ids(build(rows, aliases).query('John Mayer').watches), ['green']);
  }
  const fallback = aliases.filter(alias => alias.nickname !== 'John Mayer');
  assert.deepEqual(ids(createFastLookup(rows, fallback).query('John Mayer').watches), ['green', 'other']);
});

test('TEST 15: direct references still return the published records', () => {
  for (const ref of ['16710', '16760']) {
    for (const lookup of [app, web]) assert.ok(ids(lookup.query(ref).watches).includes('rolex-' + ref));
  }
});

test('TEST 16: public totals match the catalogue manifest', () => {
  assert.equal(manifest.count, 17580);
  assert.equal(manifest.brands.length, 65);
  for (const page of ['watch-search/index.html', 'watches/index.html']) {
    assert.match(read(page), /17,580 watch versions across 65 brands/);
  }
});
