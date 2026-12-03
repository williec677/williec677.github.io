import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { project, seed } from './compile.mjs';
import { identityDirectory } from './maker-identities.mjs';
import {
  findWatches, hasTerm, identifierPrefix, matchOpen, MAKER_EVIDENCE, nextSelection, normalize, openEntries, queryWords,
  searchWatches, selectionCount, suggestWatches, titleFor, WATCH_MESSAGES
} from './model.mjs';
import { previewPolicy } from './policy.mjs';

const rows = [['', 'C1 Moonglow', 'C01-40AMP2-S00K0-B1', []], ['', 'The C12 Loco', 'C12-41H6D1-S00B0-B0', []],
  ['', 'C1', 'C1', []], ['', 'C12', 'C12', []], ['', 'C1A Example', 'C1A', []]];
const entries = openEntries('Example', { evidence: MAKER_EVIDENCE, reviewer: null, records: rows });
const open = JSON.parse(await readFile(new URL('./open_database/catalogue.json', import.meta.url)));
const maker = JSON.parse(await readFile(new URL('./maker_identities.json', import.meta.url)));
const directory = identityDirectory(open, maker, seed);
const brandEntries = name => directory.find(([brand]) => brand === name)[1]
  .flatMap(({ row, evidence }) => openEntries(name, { evidence, reviewer: null, records: [row] }));
const { index } = project(seed);
// The same steps the page takes: seed search first, then the open catalogue.
function pageSearch(brand, text) {
  let result = searchWatches(index, brand, text, undefined, previewPolicy);
  if (!['exact', 'choices'].includes(result.mode)) {
    const found = matchOpen(brandEntries(brand), text);
    if (found.mode !== 'none') result = result.mode === 'browse' ? { ...found, records: result.records.concat(found.records) } : found;
  }
  return result;
}
const pageSuggest = (brand, text) => suggestWatches(index, brand, text, previewPolicy)
  .concat(matchOpen(brandEntries(brand), text, 8).records.map(record => ({ record }))).slice(0, 8);

test('identifier prefixes stop only where letters and digits change', () => {
  assert.equal(identifierPrefix('c12', 'c1'), false);
  assert.equal(identifierPrefix('c1', 'c1'), true);
  assert.equal(identifierPrefix('c1a', 'c1'), true);
  assert.equal(identifierPrefix('srpd55', 'srpd'), true);
  assert.equal(identifierPrefix('srpd55', 'srpd5'), false);
  assert.equal(identifierPrefix('126710blnr', '126710'), true);
  assert.equal(hasTerm('the c12 loco', 'c1'), false);
  assert.equal(hasTerm('c1 moonglow', 'c1'), true);
  assert.equal(hasTerm('seamaster diver 300m', 'seamas'), true);
});

test('a space or hyphen between letters and digits is part of the number', () => {
  assert.deepEqual(queryWords('C 1'), ['c1']);
  assert.deepEqual(queryWords('C-1'), ['c1']);
  assert.deepEqual(queryWords('GA-2100'), ['ga2100']);
  assert.deepEqual(queryWords('Seamaster 300'), ['seamaster', '300']);
  assert.deepEqual(queryWords('C60 Pro 300'), ['c60', 'pro', '300']);
  for (const text of ['C1', 'c1', 'C 1', 'C-1']) {
    const found = matchOpen(entries, text);
    assert.equal(found.mode, 'exact', text);
    assert.deepEqual(found.records.map(record => record.reference_number), ['C1'], text);
  }
});

test('final Search never returns C12 for C1, while typing still offers partial numbers', () => {
  for (const text of ['C1', 'C 1', 'C-1']) {
    const all = matchOpen(brandEntries('Christopher Ward'), text);
    assert.equal(all.total, 20, text);
    assert.ok(all.records.every(record => record.official_name.startsWith('C1 ')), text);
    const fork = nextSelection(all.records);
    assert.equal(selectionCount(fork.step, all.records.length, fork.groups.length), 'We found 20 watches in 10 models.');
  }
  assert.ok(matchOpen(brandEntries('Christopher Ward'), 'C12').records.every(record => record.reference_number.startsWith('C12-')));
  const typing = matchOpen(entries, 'C1', 8);
  assert.equal(typing.records[0].reference_number, 'C1');
  const strict = typing.records.findIndex(record => record.reference_number === 'C12');
  const whole = typing.records.findIndex(record => record.reference_number === 'C01-40AMP2-S00K0-B1');
  assert.ok(whole >= 0 && strict > whole, 'whole identifiers come before partial ones');
  const seedIndex = { records: entries.map(([record]) => record), aliases: [] };
  assert.deepEqual(findWatches(seedIndex, 'Example', 'Moonglow C1').records.map(record => record.reference_number), ['C01-40AMP2-S00K0-B1']);
  assert.ok(suggestWatches(seedIndex, 'Example', 'moong', previewPolicy).some(({ record }) => record.official_name === 'C1 Moonglow'));
});

test('partial numbers keep giving live suggestions while typing', () => {
  for (const [brand, text, starts] of [['Rolex', '1267', '1267'], ['Seiko', 'srpd5', 'SRPD5'], ['Tudor', 'm79', 'M79'],
    ['Grand Seiko', 'sbgm22', 'SBGM22']]) {
    const list = pageSuggest(brand, text);
    assert.ok(list.length > 0, brand + ' ' + text);
    const key = normalize(starts);
    assert.ok(list.every(({ record }) => [record.reference_number, ...(record.search_variants ?? [])]
      .some(value => normalize(value).replaceAll(' ', '').startsWith(key)) || normalize(titleFor(record)).includes(key)), brand + ' ' + text);
  }
});

test('126710 finds the 126710BLNR watches, and a missing number gets a number message', () => {
  const found = pageSearch('Rolex', '126710');
  assert.ok(found.records.some(record => record.reference_number === '126710BLNR'));
  assert.ok(found.records.every(record => /^126710[A-Z]/.test(record.reference_number)));
  assert.equal(pageSearch('Rolex', '1267').records.length, 0);
  assert.match(WATCH_MESSAGES.number, /exact number/);
  assert.doesNotMatch(WATCH_MESSAGES.number, /shorter name/);
});

test('across every brand, short identifiers return only whole identifier matches', () => {
  let checked = 0;
  for (const [name] of directory) {
    const list = brandEntries(name);
    const tokens = new Set();
    for (const [record] of list) {
      for (const token of normalize(record.reference_number + ' ' + record.official_name).split(' ')) {
        if (/^[a-z]*\d+$/.test(token) && token.length <= 4) tokens.add(token);
      }
    }
    for (const token of [...tokens].slice(0, 40)) {
      checked++;
      for (const record of matchOpen(list, token).records) {
        const words = normalize(titleFor(record) + ' ' + record.family).split(' ');
        const refs = [record.reference_number, ...record.search_variants].map(value => normalize(value).replaceAll(' ', ''));
        assert.ok(words.some(word => identifierPrefix(word, token)) || refs.some(ref => identifierPrefix(ref, token)),
          name + ' ' + token + ' ' + record.reference_number);
      }
    }
  }
  assert.equal(checked, 2357);
});
