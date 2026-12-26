import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { assertVerified, readVerifiedFile, MAKER_HOSTS, ROLEX_CPO_HOST } from './verified.mjs';

const CPO = 'https://www.watches-of-switzerland.co.uk/Rolex-Certified-Pre+Owned-Submariner-14060/p/406106051490';
const CPO_EXTRA_SEGMENT = 'https://www.watches-of-switzerland.co.uk/Rolex-Certified-Pre+Owned-GMT+Master-1675/0/p/406105484490';
const RETAILER_NEW = 'https://www.watches-of-switzerland.co.uk/Rolex-Submariner-Date-126610LN/p/126610LN-0001';

const record = (maker, url, production_status, over = {}) => ({
  id: maker.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-test-14060', maker, collection: 'Submariner', model: 'Submariner',
  reference: '14060', product_code: '14060', dial: 'Black', bezel: 'Black', bracelet: 'Oyster', metal: 'Steel',
  ...(production_status === undefined ? {} : { production_status }),
  verification: { status: 'verified', source_url: url, extracted_on: '2026-12-26', checked_on: '2026-12-26', checker: 'Test pass' },
  ...over
});
const rejected = rec => assert.throws(() => assertVerified(rec), /not an official maker page/);

test('the retailer host is not a maker host for any brand', () => {
  for (const hosts of Object.values(MAKER_HOSTS)) assert.ok(!hosts.includes(ROLEX_CPO_HOST));
  assert.deepEqual(MAKER_HOSTS.Rolex, ['www.rolex.com']);
});

test('an official Rolex Certified Pre-Owned listing is accepted on a discontinued Rolex record', () => {
  assert.equal(assertVerified(record('Rolex', CPO, 'discontinued')).verification.source_url, CPO);
  assert.equal(assertVerified(record('Rolex', CPO_EXTRA_SEGMENT, 'discontinued')).verification.source_url, CPO_EXTRA_SEGMENT);
});

test('an ordinary non CPO Watches of Switzerland UK page is rejected for Rolex, even when discontinued', () => {
  rejected(record('Rolex', RETAILER_NEW, 'discontinued'));
  rejected(record('Rolex', 'https://www.watches-of-switzerland.co.uk/rolex/c/rolex', 'discontinued'));
  rejected(record('Rolex', 'https://www.watches-of-switzerland.co.uk/Rolex-Certified-Pre-Owned/c/rolex-certified-pre-owned', 'discontinued'));
  rejected(record('Rolex', 'https://watches-of-switzerland.co.uk/Rolex-Certified-Pre+Owned-Submariner-14060/p/406106051490', 'discontinued'));
  rejected(record('Rolex', CPO + '?x=1', 'discontinued'));
  rejected(record('Rolex', CPO.replace('https:', 'http:'), 'discontinued'));
});

test('a Rolex Certified Pre-Owned listing is rejected on a Rolex record that is not discontinued', () => {
  rejected(record('Rolex', CPO, 'current'));
  rejected(record('Rolex', CPO, undefined));
  rejected(record('Rolex', CPO, 'vintage'));
  rejected(record('Rolex', CPO, 'limited'));
  rejected(record('Rolex', CPO_EXTRA_SEGMENT, 'current'));
});

test('a Watches of Switzerland UK URL is rejected for another brand', () => {
  for (const maker of ['Omega', 'Tudor']) {
    rejected(record(maker, CPO, 'discontinued'));
    rejected(record(maker, RETAILER_NEW, 'discontinued'));
  }
});

test('Rolex pages on rolex.com stay accepted', () => {
  const url = 'https://www.rolex.com/en-us/watches/submariner/m124060-0001';
  assert.equal(assertVerified(record('Rolex', url, undefined)).verification.source_url, url);
});

test('every discontinued Rolex record in the catalogue still validates', async () => {
  const data = JSON.parse(await readFile(new URL('./verified/rolex-discontinued.json', import.meta.url), 'utf8'));
  const records = readVerifiedFile(data, 'rolex-discontinued.json');
  const cpo = records.filter(r => new URL(r.verification.source_url).hostname === ROLEX_CPO_HOST);
  assert.equal(cpo.length, 15);
  for (const r of cpo) assert.equal(r.production_status, 'discontinued');
});
