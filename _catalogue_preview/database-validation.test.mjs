import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { project, seed } from './compile.mjs';
import { MAKER_EVIDENCE, OPEN_EVIDENCE } from './model.mjs';
import { CHECKS, INFORMATIONAL, SEED_LABEL, loadInputs, questionableCsv, reportMarkdown, validateDatabase } from './validate.mjs';

const inputs = await loadInputs();
const result = validateDatabase(inputs);

test('every one of the 41,249 searchable records goes through validation', () => {
  assert.equal(result.total, 41249);
  assert.deepEqual(result.origins, { open: 40337, maker: 901, seed: 11 });
  assert.equal(result.brands, 207);
  assert.equal(result.verifiedChanged, 0);
  assert.equal(result.counts.duplicate_id, 0);
  assert.equal(result.counts.missing_name + result.counts.missing_reference + result.counts.missing_source, 0);
  assert.equal(result.counts.invalid_evidence, 0);
});

test('Phase One seeds are labelled unreviewed and seed configurations are not duplicates', () => {
  const seeds = result.issues.filter(issue => issue.record.origin === 'seed');
  assert.ok(seeds.every(issue => issue.check !== 'duplicate_code'), JSON.stringify(seeds.map(issue => issue.record.id)));
  assert.ok(result.questionable.every(issue => !['rolex-126710blnr-oyster', 'rolex-16710-red-blue'].includes(issue.record.id)));
  assert.equal(SEED_LABEL, 'Phase One seed (unreviewed)');
  assert.match(reportMarkdown(result), /Phase One seed records \(unreviewed\) \| 11/);
});

test('the committed validation report and questionable list match a fresh run', async () => {
  const report = await readFile(new URL('./reports/database-validation.md', import.meta.url), 'utf8');
  const csv = await readFile(new URL('./reports/questionable-records.csv', import.meta.url), 'utf8');
  assert.equal(report, reportMarkdown(result));
  assert.equal(csv, questionableCsv(result));
  assert.match(report, /\| Records checked \| 41,249 \|/);
  assert.equal(csv.trim().split('\n').length - 1, result.questionable.length);
  assert.ok(result.questionable.every(issue => !INFORMATIONAL.has(issue.check)));
});

test('validation reports problems but never removes or verifies a record', () => {
  const openDatabase = { evidence: OPEN_EVIDENCE, reviewer: null, brands: {
    Example: [
      ['Diver', 'Diver 300', 'D-100', ['D100', 'X-1']], ['Diver', 'Diver 300', 'D100A', []],
      ['Dress', 'Diver 300', 'X-1', []], ['', 'Unknown', 'N/A', []], ['', 'Year', '1912', []],
      ['', 'Pipe', 'A1|B2', []], ['', 'Rolex Homage', 'R-1', []], ['', 'Short', 'Q', []],
      ['Example', 'Brand family', 'BF-1', []], ['Diver', 'Diver 300', 'D.100', []]
    ],
    Rolex: [['', 'Fixture', 'R-9', []]]
  } };
  const makerDatabase = { evidence: MAKER_EVIDENCE, reviewer: null, brands: { Example: [['', 'Maker row', 'M-1', []]] } };
  const audit = validateDatabase({ seed, project, openDatabase, makerDatabase, makerCsv: 'brand,model_name,reference,source_url,date_checked\n' });
  for (const check of ['alias_collision', 'placeholder_reference', 'reference_is_year', 'invalid_reference_characters',
    'other_brand_in_name', 'reference_length', 'family_is_brand', 'name_in_several_families', 'missing_source', 'missing_family', 'duplicate_code']) {
    assert.ok(audit.counts[check] > 0, check);
  }
  assert.equal(audit.total, 10 + 1 + 1 + 11);
  assert.equal(audit.verifiedChanged, 0);
  assert.ok(Object.keys(audit.counts).every(check => check in CHECKS));
});
