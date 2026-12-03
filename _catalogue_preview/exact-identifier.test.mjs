import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { seed } from './compile.mjs';
import { identityDirectory } from './maker-identities.mjs';
import { findWatches, hasTerm, identifierPrefix, matchOpen, MAKER_EVIDENCE, openEntries, suggestWatches } from './model.mjs';
import { previewPolicy } from './policy.mjs';

const rows = [['', 'C1 Moonglow', 'C01-40AMP2-S00K0-B1', []], ['', 'The C12 Loco', 'C12-41H6D1-S00B0-B0', []],
  ['', 'C1', 'C1', []], ['', 'C12', 'C12', []], ['', 'C1A Example', 'C1A', []]];
const entries = openEntries('Example', { evidence: MAKER_EVIDENCE, reviewer: null, records: rows });

test('identifier prefixes stop only where letters and digits change', () => {
  assert.equal(identifierPrefix('c12', 'c1'), false);
  assert.equal(identifierPrefix('c1', 'c1'), true);
  assert.equal(identifierPrefix('c1a', 'c1'), true);
  assert.equal(identifierPrefix('srpd55', 'srpd'), true);
  assert.equal(identifierPrefix('srpd55', 'srpd5'), false);
  assert.equal(identifierPrefix('126710blnr', '126710'), true);
  assert.equal(identifierPrefix('126710blnr', '12671'), false);
  assert.equal(hasTerm('the c12 loco', 'c1'), false);
  assert.equal(hasTerm('c1 moonglow', 'c1'), true);
  assert.equal(hasTerm('seamaster diver 300m', 'seamas'), true);
});

test('C1 never matches C12 in open search, references, suggestions or seed search', () => {
  for (const query of ['C1', 'c1', 'C-1']) {
    const found = matchOpen(entries, query);
    assert.ok(found.records.every(record => !/C12/.test(record.reference_number)), query);
    assert.ok(found.records.some(record => record.reference_number === 'C1'), query);
  }
  assert.equal(matchOpen(entries, 'C1').mode, 'exact');
  assert.deepEqual(matchOpen(entries, 'C1 Moonglow').records.map(record => record.reference_number), ['C01-40AMP2-S00K0-B1']);
  assert.ok(matchOpen(entries, 'C12').records.every(record => record.reference_number.startsWith('C12')));
  assert.ok(matchOpen(entries, 'C1', 8).records.every(record => !record.reference_number.startsWith('C12')));
  const index = { records: entries.map(([record]) => record), aliases: [] };
  const browse = findWatches(index, 'Example', 'Moonglow C1');
  assert.deepEqual(browse.records.map(record => record.reference_number), ['C01-40AMP2-S00K0-B1']);
  assert.ok(suggestWatches(index, 'Example', 'C1', previewPolicy).every(({ record }) => !record.reference_number.startsWith('C12')));
  // Plain words still suggest by prefix while typing.
  assert.ok(suggestWatches(index, 'Example', 'moong', previewPolicy).some(({ record }) => record.official_name === 'C1 Moonglow'));
  assert.ok(suggestWatches(index, 'Example', 'the c', previewPolicy).some(({ record }) => record.official_name === 'The C12 Loco'));
});

test('real Christopher Ward data: every C1 search result is a C1 watch', async () => {
  const open = JSON.parse(await readFile(new URL('./open_database/catalogue.json', import.meta.url)));
  const maker = JSON.parse(await readFile(new URL('./maker_identities.json', import.meta.url)));
  const ward = identityDirectory(open, maker, seed).find(([name]) => name === 'Christopher Ward')[1];
  const all = ward.flatMap(({ row, evidence }) => openEntries('Christopher Ward', { evidence, reviewer: null, records: [row] }));
  const c1 = matchOpen(all, 'C1');
  assert.equal(c1.total, 20);
  assert.ok(c1.records.every(record => record.official_name.startsWith('C1 ')));
  const c12 = matchOpen(all, 'C12');
  assert.equal(c12.total, 28);
  assert.ok(c12.records.every(record => record.reference_number.startsWith('C12-')));
});
