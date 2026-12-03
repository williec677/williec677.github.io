import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertIdentity, brandSources, compile, project, seed } from './compile.mjs';
import { nicknameNote, searchWatches, suggestWatches, watchCount, WATCH_MESSAGES } from './model.mjs';
import { previewPolicy } from './policy.mjs';

const { index, details } = project(seed);
const search = (query, brand = '') => searchWatches(index, brand, query, undefined, previewPolicy);

function makerRead() {
  const input = structuredClone(seed);
  const config = input.entries.find(entry => entry.maker.value === 'Casio').configurations[0];
  config.official_name = { status: 'assigned', value: 'F91W-1', source_ids: ['C1'] };
  config.publication.value = 'local_sample';
  config.review = {
    status: 'assigned',
    source_url: 'https://www.casio.com/us/watches/casio/product.F-91W-1/',
    publisher: 'Casio',
    territory: 'US',
    read_on: '2026-12-02',
    method: 'automated read of the page text',
    evidence_text: 'F91W-1',
    reviewer: null,
    next_action: 'Request human source review.'
  };
  return { input, config };
}

test('maker evidence gates preview identity and normalizes reference variants', () => {
  const { input, config } = makerRead();
  assert.ok(brandSources.Casio.includes(new URL(config.review.source_url).hostname));
  const data = project(input);
  for (const spelling of ['F91W-1', 'F-91W-1', 'f 91w 1']) {
    const found = searchWatches(data.index, 'Casio', spelling, undefined, previewPolicy);
    assert.equal(found.records[0].id, config.id.value);
    assert.equal(found.records[0].reference_number, 'F91W-1');
    assertIdentity(found.records[0]);
  }
  config.review.status = 'needs_source';
  assert.ok(!project(input).index.records.some(record => record.maker === 'Casio'));
});

test('compiler rejects invalid source states and public release', async () => {
  const faults = [
    ['source_url', 'https://www.casio.com.example.org/us/', /source_url · Address is not on the maker allowlist/],
    ['evidence_text', 'F-91W-1', /official_name · Missing verbatim value/],
    ['status', 'unrecognized', /review.status · Invalid evidence status/],
    ['reviewer', 'Reviewer', /reviewer · Expected a null reviewer/]
  ];
  for (const [field, value, error] of faults) {
    const { input, config } = makerRead();
    config.review[field] = value;
    assert.throws(() => project(input), error);
  }
  const { input, config } = makerRead();
  config.reference_number.value = 'Other';
  assert.throws(() => project(input), /reference_number · Missing verbatim value/);
  input.publication = 'public';
  await assert.rejects(compile('/unused-public-output-path', input), /Public release is disabled/);
});

test('selection keeps exact matches, limits suggestions and preserves ambiguity', () => {
  assert.equal(search('', '').mode, 'empty');
  assert.equal(WATCH_MESSAGES.empty, 'Please pick a brand or type a model first.');
  assert.equal(search('batman', 'Omega').mode, 'none');
  assert.equal(search('submarner').mode, 'none');
  assert.equal(search('Batman').records[0].id, 'rolex-126710blnr-oyster');
  assert.equal(search('16710', 'Rolex').mode, 'choices');
  assert.equal(search('116610LV').mode, 'none');
  assert.equal(search('16610LV').records.length, 1);
  assert.ok(search('Submariner').records.every(record => record.reference_number !== '16610LV'));
  assert.equal(watchCount(1), 'We found 1 watch.');
  assert.equal(watchCount(3), 'We found 3 watches.');
  const suggestions = suggestWatches(index, 'Rolex', 'bat', previewPolicy);
  assert.equal(suggestions[0].alias, 'Batman');
  assert.equal(nicknameNote(suggestions[0].alias), 'Matched your search for Batman');
  assert.deepEqual(suggestWatches(index, 'Omega', 'bat', previewPolicy), []);
  const large = { aliases: [], records: Array.from({ length: 12 }, (_, i) => ({
    id: String(i), maker: 'Rolex', official_name: 'Model', reference_number: '98765', historical: true
  })) };
  assert.equal(suggestWatches(large, 'Rolex', 'm', previewPolicy).length, 8);
  assert.equal(searchWatches(large, 'Rolex', '98765', undefined, previewPolicy).records.length, 5);
});

test('displayed source identities and the local projection stay within scope', () => {
  const configurations = new Map(seed.entries.flatMap(entry => entry.configurations.map(config => [config.id.value, config])));
  for (const record of index.records) {
    assertIdentity(record);
    const source = configurations.get(record.id);
    assert.equal(record.official_name, source.official_name.value, record.id + ' official_name');
    assert.equal(record.reference_number, source.reference_number.value, record.id + ' reference_number');
    assert.equal(source.review.reviewer, null, record.id + ' reviewer');
    assert.equal(source.image.status, 'needs_source', record.id + ' image');
    assert.notEqual(source.review.status, 'needs_source', record.id + ' review');
    for (const field of ['price', 'image']) {
      assert.ok(!Object.hasOwn(record, field), record.id + ' ' + field);
      assert.ok(!Object.hasOwn(details[record.shard][record.id], field), record.id + ' ' + field);
    }
  }
  // Maker list prices were removed from the repository; none may come back.
  assert.equal([...configurations.values()].filter(config => Object.hasOwn(config, 'price')).length, 0);
});
