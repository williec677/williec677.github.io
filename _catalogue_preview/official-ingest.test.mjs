import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestOfficial, officialId } from './tools/ingest-official.mjs';
import { MAKER_HOSTS } from './verified.mjs';

const row = (extra = {}) => ({
  maker: 'Patek Philippe', collection: 'Aquanaut', model: 'Aquanaut', reference: '5167A-001', product_code: '5167A-001', dial: 'Black', bezel: '',
  bracelet: 'Composite material, black.', case_size_mm: '40.8', metal: 'Steel', source_url: 'https://www.patek.com/en/collection/aquanaut/5167a-001',
  extracted_on: '2026-12-14', reference_match: 'match', dial_match: 'match', ...extra
});
const review = (verdict = 'PASS') => [{ id: officialId('Patek Philippe', '5167A-001'), verdict, source_file: 'review.csv', reviewed_on: '2026-12-14' }];
const run = (rows, reviews = review()) => ingestOfficial({ maker: 'Patek Philippe', rows, reviews, checker: 'test', today: '2026-12-14' });

test('a fully matched official row with a PASS review becomes one verified record', () => {
  const { records, held } = run([row()]);
  assert.equal(records.length, 1);
  assert.equal(held.length, 0);
  assert.equal(records[0].id, 'patek-philippe-5167a-001');
  assert.equal(records[0].case_size_mm, 40.8);
});

test('any mismatched field, a missing or non-PASS review, or a non-maker address is held, never published', () => {
  assert.equal(run([row({ dial_match: 'mismatch' })]).records.length, 0);
  assert.equal(run([row()], []).records.length, 0);
  assert.equal(run([row()], review('UNSURE')).records.length, 0);
  assert.equal(run([row({ source_url: 'https://www.chrono24.com/patek/5167a-001' })]).records.length, 0);
  assert.equal(run([row({ case_size_mm: '40 mm or so' })]).records.length, 0);
});

test('a printed two-dimension size is kept as the maker printed it', () => {
  assert.equal(run([row({ case_size_mm: '19 x 27' })]).records[0].case_size_mm, '19 x 27');
});

test('Rolex and Omega stay on their own ingest tool, and only allowlisted makers are accepted', () => {
  assert.throws(() => ingestOfficial({ maker: 'Rolex', rows: [], reviews: [] }));
  assert.throws(() => ingestOfficial({ maker: 'Unknown Maker', rows: [], reviews: [] }));
  for (const hosts of Object.values(MAKER_HOSTS)) for (const host of hosts) assert.match(host, /^(?:(?:(?:www|gshock)\.)?[a-z0-9-]+\.(?:com|ch|de)|www\.watches-of-switzerland\.co\.uk)$/);
});
