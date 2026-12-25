import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build, plan, readVerified, INTERNAL, PUBLIC_DIR } from './public-build.mjs';
import { assertVerified, officialCaseSize, FORMAT, hasPriceText, PUBLIC_FIELDS, publicBracelet, publicRecord, VERSION } from './verified.mjs';
import { existing, ingest, readExtracts, readReviews, idFor, makerOf } from './tools/ingest-verified.mjs';
import { parseCsv } from './tools/csv.mjs';
import { search, titleOf } from './public/find.mjs';

// Tests that need the private verification files (outside the repo, never in CI) or a built site are never silent. Missing inputs are reported as
// an explicit SKIP with the reason and the missing names; with REQUIRE_EXTERNAL_VERIFICATION=1 they fail loudly instead.
const OPEN_DB = process.env.OPEN_DB_DIR || '/workspace/open-db';
const REQUIRE_EXTERNAL = process.env.REQUIRE_EXTERNAL_VERIFICATION === '1';
function needs(t, what, missing) {
  if (!missing.length) return false;
  const message = 'NOT RUN: ' + what + ' (missing: ' + missing.join(', ') + '). Set REQUIRE_EXTERNAL_VERIFICATION=1 to fail instead of skipping.';
  if (REQUIRE_EXTERNAL) assert.fail(message);
  t.skip(message);
  return true;
}

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const FIXTURE = join(here, 'fixtures', 'verified-ingest');
const good = (over = {}) => ({
  id: 'rolex-m124060-0001', maker: 'Rolex', collection: 'Submariner', model: 'Submariner', reference: '124060', product_code: 'M124060-0001',
  dial: 'Black', bezel: 'Unidirectional rotatable', bracelet: 'Oyster', case_size_mm: 41, metal: 'Oystersteel',
  verification: { status: 'verified', source_url: 'https://www.rolex.com/en-us/watches/submariner/m124060-0001', extracted_on: '2026-12-03', checked_on: '2026-12-03', checker: 'Second pass' },
  human_review: { status: 'reviewed', verdict: 'PASS', source_file: 'review.csv', reviewed_on: '2026-12-03' },
  ...over
});
const file = records => [{ name: 'test.json', data: { format: FORMAT, version: VERSION, maker: 'Rolex', records } }];

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(path)); else out.push(path);
  }
  return out;
}

test('ingestion turns only all-match second-pass rows into verified records and reports the rest (FIXTURE data)', async () => {
  const extracts = await readExtracts(FIXTURE);
  const verification = parseCsv(await readFile(join(FIXTURE, 'verification_fixture.csv'), 'utf8'));
  const result = ingest({ extracts, verification, known: await existing(), today: '2026-12-03', allowFixture: true });
  assert.deepEqual(result.records.map(record => record.id), ['rolex-m900001ln-0001', 'rolex-m900003-0002']);
  assert.equal(result.records[0].bezel, 'Unidirectional, "60-minute" scale');
  assert.equal(result.records[0].case_size_mm, 41);
  assert.equal(result.records[0].verification.status, 'verified');
  assert.equal(result.records[0].verification.checker, 'FIXTURE second pass');
  assert.ok(!('model' in result.records[1]), 'a blank model stays blank and is never invented');
  assert.deepEqual(result.rejected.map(item => item.reason.split(':')[0]), [
    'Not every compared field matched', 'Second pass overall is "mismatch"', 'Unreadable', 'Reference does not match the maker address',
    'No official extract row for this address', 'Unreadable maker address', 'Listed twice in the verification file', 'Not every compared field matched']);
  // Fixture rows can never be published.
  assert.throws(() => plan(file(result.records)), /Fixture data is never public/);
});

test('ingestion never overwrites existing records and keeps earlier verified records', async () => {
  const extracts = [{ collection: 'GMT-Master II', model: 'GMT-Master II', reference: '126710BLNR', dial: 'Black', bezel: 'Blue and black', bracelet: 'Oyster',
    case_size_mm: '40', metal: 'Oystersteel', source_url: 'https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-0003', extracted_on: '2026-12-03' }];
  const verification = [{ source_url: extracts[0].source_url, overall: 'match', dial_match: 'match', checker: 'Second pass', checked_on: '2026-12-03', _line: 2 }];
  const known = await existing();
  assert.ok(known.ids.has('rolex-126710blnr-oyster'));
  const result = ingest({ extracts, verification, known, today: '2026-12-03' });
  assert.equal(result.records[0].id, 'rolex-m126710blnr-0003');
  assert.ok(!known.ids.has(result.records[0].id), 'new stable ID does not collide');
  assert.deepEqual(result.overlaps, [{ id: 'rolex-m126710blnr-0003', internal: 'rolex-126710blnr-oyster' }]);
  const blocked = ingest({ extracts, verification, known: { ids: new Set(['rolex-m126710blnr-0003']), codes: new Map() }, today: '2026-12-03' });
  assert.equal(blocked.records.length, 0);
  assert.match(blocked.rejected[0].reason, /ID already used/);
  const previous = [good()];
  const kept = ingest({ extracts, verification, known, previous, today: '2026-12-03' });
  assert.deepEqual(kept.records.map(record => record.id), ['rolex-m124060-0001', 'rolex-m126710blnr-0003']);
  assert.equal(idFor('https://www.rolex.com/en-us/watches/day-date/m228238-0042'), 'rolex-m228238-0042');
});

test('the real second-pass layout (yes per field, overall match, unscored model text) is read strictly', () => {
  const url = 'https://www.rolex.com/en-us/watches/yacht-master-ii/m116680-0002';
  const extracts = [{ collection: 'Yacht-Master II', model: 'Yacht-Master', reference: '116680', dial: 'White', bezel: 'Ring Command', bracelet: 'Oyster',
    case_size_mm: '44', metal: 'Oystersteel', source_url: url, extracted_on: '2026-12-03' }];
  const row = { collection: 'Yacht-Master II', source_url: url, model_page: 'Yacht-Master II', reference_csv_match: 'yes', dial_match: 'yes', bezel_match: 'yes',
    bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes', overall: 'match', notes: '', checked_on: '2026-12-03', checker: 'second-pass browser read', _line: 2 };
  const ok = ingest({ extracts, verification: [row], today: '2026-12-03' });
  assert.equal(ok.records.length, 1);
  assert.ok(!('model' in ok.records[0]), 'a model name the page does not show verbatim is left out');
  assert.match(ok.notes[0].note, /Model name left out/);
  for (const [change, reason] of [[{ metal_match: 'no' }, /metal_match=no/], [{ size_match: '' }, /size_match=blank/], [{ overall: 'partial' }, /overall is "partial"/],
    [{ overall: '' }, /overall is missing/], [{ collection: 'Yacht-Master' }, /Collection differs/]]) {
    const result = ingest({ extracts, verification: [{ ...row, ...change }], today: '2026-12-03' });
    assert.equal(result.records.length, 0, JSON.stringify(change));
    assert.match(result.rejected[0].reason, reason);
  }
  const bare = { source_url: url, overall: 'match', _line: 2 };
  assert.match(ingest({ extracts, verification: [bare], today: '2026-12-03' }).rejected[0].reason, /No compared fields/);
});

test('a blank extract model uses the collection name only when the page prints that name as the model', () => {
  const url = 'https://www.rolex.com/en-us/watches/padellone/m53505-0002';
  const extracts = [{ collection: 'Padellone', model: '', reference: '53505', dial: 'Intense white', bezel: 'Smooth', bracelet: 'Leather strap',
    case_size_mm: '36', metal: '18 kt Everose gold', source_url: url, extracted_on: '2026-12-03' }];
  const row = { collection: 'Padellone', source_url: url, model_page: 'Padellone', reference_csv_match: 'yes', dial_match: 'yes', bezel_match: 'yes',
    bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes', overall: 'match', checked_on: '2026-12-03', checker: 'second-pass browser read', _line: 2 };
  const ok = ingest({ extracts, verification: [row], today: '2026-12-03' });
  assert.equal(ok.records[0].model, 'Padellone');
  const blank = ingest({ extracts, verification: [{ ...row, model_page: undefined }], today: '2026-12-03' });
  assert.ok(!('model' in blank.records[0]), 'without a page model, the collection name is not invented');
});

test('official strap text is applied only from sourced rows and distinguishes otherwise identical watches', () => {
  const white = 'https://www.rolex.com/en-us/watches/1908/m52508-0005';
  const brown = 'https://www.rolex.com/en-us/watches/1908/m52508-0006';
  const unused = 'https://www.rolex.com/en-us/watches/1908/m52508-0099';
  const extracts = [
    { collection: '1908', model: '1908', reference: '52508', dial: 'Intense white', bracelet: 'Leather strap', case_size_mm: '39',
      metal: '18 kt yellow gold', source_url: white, extracted_on: '2026-12-03' },
    { collection: '1908', model: '1908', reference: '52508', dial: 'Intense white', bracelet: 'Leather strap', case_size_mm: '39',
      metal: '18 kt yellow gold', source_url: brown, extracted_on: '2026-12-03' }
  ];
  const row = (url, line) => ({ collection: '1908', source_url: url, model_page: '1908', reference_csv_match: 'yes', dial_match: 'yes',
    bezel_match: 'yes', bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes', overall: 'match', checked_on: '2026-12-03',
    checker: 'second-pass browser read', _line: line });
  const straps = [
    { id: 'rolex-m52508-0005', source_url: white, product_code: 'M52508-0005', strap_text_as_printed: 'Matt black alligator leather' },
    { id: 'rolex-m52508-0006', source_url: brown, product_code: 'M52508-0006', strap_text_as_printed: 'Matt brown alligator leather' },
    { id: 'rolex-m52508-0099', source_url: unused, product_code: 'M52508-0099', strap_text_as_printed: 'Invented pink leather' }
  ];
  const result = ingest({ extracts, verification: [row(white, 2), row(brown, 3)], straps, today: '2026-12-03' });
  assert.equal(result.straps, 2);
  assert.equal(result.records[0].strap_text, 'Matt black alligator leather');
  assert.equal(result.records[1].strap_text, 'Matt brown alligator leather');
  assert.equal(publicBracelet(result.records[0]), 'Leather strap, matt black alligator leather');
  assert.equal(publicBracelet(result.records[1]), 'Leather strap, matt brown alligator leather');
  assert.equal(publicRecord(result.records[0]).bracelet, 'Leather strap, matt black alligator leather');
  assert.ok(!('strap_text' in publicRecord(result.records[0])));
  assert.ok(result.notes.some(item => item.note.includes('Invented pink leather') && item.note.includes('not used')));
  const ids = search(result.records.map(publicRecord), '52508 intense white leather').map(record => record.id);
  assert.deepEqual(ids, ['rolex-m52508-0005', 'rolex-m52508-0006']);
  assert.deepEqual(search(result.records.map(publicRecord), '52508 brown alligator').map(record => record.id), ['rolex-m52508-0006']);
});


test('the committed verified Rolex file is exactly what the ingestion tool makes from the second-pass files and the human reviews', async t => {
  const source = join(OPEN_DB, 'enrichment', 'rolex');
  const committed = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  for (const record of committed) assertVerified(record);
  // The chain, in order: the first 67, then one second-pass file per batch. Review files are read in order and the last review of a watch wins.
  const passes = ['batch1_second_pass.csv', 'batch2a_second_pass.csv', 'batch2b_second_pass.csv', 'batch2c_second_pass.csv', 'batch2d_second_pass.csv', 'batch3a_second_pass.csv', 'batch3b_second_pass.csv', 'batch3c_second_pass.csv', 'batch3d_second_pass.csv'];
  const reviewFiles = ['human_review_67.csv', 'batch1_verification.csv', 'batch2_3_verification.csv', 'batch4_6_verification.csv', 'batch7_daydate_verification.csv', 'batch8_skydweller_verification.csv', 'batch9_daytona_verification.csv', 'unsure5_decision.csv', 'corrected29_result.csv'];
  const files = ['verification_pass1.csv', ...passes, ...reviewFiles];
  if (needs(t, 'Rolex ingestion chain against the private second-pass and review files', files.filter(name => !existsSync(join(source, name))))) return;
  const read = async name => parseCsv(await readFile(join(source, name), 'utf8'));
  let straps = [];
  if (existsSync(join(source, 'strap_details.csv'))) straps = await read('strap_details.csv');
  const reviews = [];
  for (const name of reviewFiles) reviews.push(...readReviews(await read(name), name, '2026-12-03'));
  const extracts = await readExtracts(source);
  const known = await existing();
  let result = ingest({ extracts, verification: await read('verification_pass1.csv'), known, straps, reviews, today: '2026-12-03' });
  for (const name of passes) result = ingest({ extracts, verification: await read(name), known, previous: result.records, straps, reviews, today: '2026-12-03' });
  assert.deepEqual(result.records, committed);
});

test('the public build refuses anything unverified, internal, priced or from outside the maker website', () => {
  assert.equal(plan(file([good()])).count, 1);
  const refused = [
    [good({ verification: { ...good().verification, status: 'unverified' } }), /Only verified records/],
    [good({ verification: undefined }), /Only verified records/],
    [good({ verification: { ...good().verification, status: 'match' } }), /Only verified records/],
    [good({ price: { amount_minor: 1 } }), /not allowed|Price/],
    [good({ msrp: 100 }), /not allowed|Price/],
    [good({ dial: 'Black $9,500' }), /Price text/],
    [good({ dial: 'retail price 9,000 USD' }), /Price text/],
    [good({ metal: '9,000 dollars' }), /Price text/],
    [good({ bezel: 'priced at 9000' }), /Price text/],
    [good({ human_review: 'unreviewed' }), /Expected an object/],
    [good({ verification: { ...good().verification, source_url: 'https://www.timepiecepedia.com/x' } }), /not an official maker page/],
    [good({ verification: { ...good().verification, source_url: 'http://www.rolex.com/x' } }), /not an official maker page/],
    [good({ verification: { ...good().verification, checked_on: '2026-02-30' } }), /calendar date/],
    [good({ verification: { ...good().verification, checker: '' } }), /who checked/],
    [good({ verification: { ...good().verification, listed_price: 5 } }), /Price|not allowed/],
    [good({ dial: '<img src=x>' }), /plain text/]
  ];
  for (const [record, reason] of refused) assert.throws(() => plan(file([record])), reason, JSON.stringify(record).slice(0, 120));
  assert.throws(() => plan(file([good(), good()])), /Duplicate ID/);
  assert.throws(() => plan([{ name: 'x', data: { format: 'other', records: [] } }]), /Not a verified catalogue file/);
  // Public records carry the maker page and check date, never who checked or internal fields.
  const [record] = plan(file([good()])).outputs[1].object;
  assert.deepEqual(Object.keys(record).filter(key => !PUBLIC_FIELDS.includes(key)), []);
  assert.ok(!('verification' in record) && !('checker' in record) && !('extracted_on' in record));
  assert.throws(() => assertVerified(good({ id: 'Rolex Sub' })), /stable lowercase ID/);
});

test('symbol-less price wording is refused, and ordinary references and sizes are not', async () => {
  const refused = ['retail price 9,000 USD', '9,000 dollars', 'priced at 9000', 'EUR 1,200', '12,000 francs', 'MSRP 500',
    'list 9000', 'price: 100', '9000 usd', 'GBP 2,000', 'CHF500'];
  for (const text of refused) {
    assert.equal(hasPriceText(text), true, text);
    assert.throws(() => plan(file([good({ dial: text })])), /Price text/, text);
  }
  const allowed = ['126710BLNR', 'M126710BLNR-0003', '41', '40 mm', 'Case size 41 mm', 'Jubilee, five-piece links',
    'Submariner Date', 'Oystersteel', '124060', 'From 2 of 3 watches.', 'https://www.rolex.com/en-us/watch-care-and-service/servicing-prices'];
  for (const text of allowed) assert.equal(hasPriceText(text), false, text);
  // The 67 committed records, including case sizes and references, still build.
  const verified = (await readVerified()).filter(({ data }) => data.maker === 'Rolex').flatMap(({ data }) => data.records);
  assert.equal(plan([{ name: 'rolex.json', data: { format: FORMAT, version: VERSION, maker: 'Rolex', records: verified } }]).count, verified.length);
  assert.ok(verified.length >= 67);
});

test('catalogue files have no leftover price wording, except official maker addresses', async () => {
  const files = ['brands/rolex.json', 'brands/omega.json', 'brands/casio.json', 'sources.json'];
  for (const name of files) {
    const text = await readFile(join(here, name), 'utf8');
    const withoutAddresses = text.replace(/https:\/\/www\.(?:rolex|omegawatches|casio)\.com\/[^"\s]+/g, '');
    assert.doesNotMatch(withoutAddresses, /\b(?:prices?|priced|msrp|retail|dollars?|euros?|francs?|usd|eur|chf|gbp)\b/i, name);
  }
  // The official Rolex service page path is unchanged, because that is the real address.
  const sources = await readFile(join(here, 'sources.json'), 'utf8');
  assert.match(sources, /https:\/\/www\.rolex\.com\/en-us\/watch-care-and-service\/servicing-prices/);
});

test('the committed /watch-search/ folder is exactly a fresh build of verified records only', async () => {
  const fresh = await mkdtemp(join(tmpdir(), 'watch-search-'));
  const result = await build(fresh);
  const verified = (await readVerified()).flatMap(({ data }) => data.records);
  assert.equal(result.count, verified.length);
  for (const path of await walk(fresh)) {
    const name = path.slice(fresh.length + 1);
    assert.deepEqual(await readFile(join(PUBLIC_DIR, name)), await readFile(path), name + ' is stale; run node _catalogue_preview/public-build.mjs');
  }
  // The optional compact search index is not written by public-build.mjs; it must equal its own deterministic builder output.
  const committed = (await walk(PUBLIC_DIR)).map(path => path.slice(PUBLIC_DIR.length + 1)).sort();
  if (committed.includes('data/search-index.json')) {
    const { buildSearchIndex, serialize } = await import('./tools/build-search-index.mjs');
    assert.equal(await readFile(join(PUBLIC_DIR, 'data', 'search-index.json'), 'utf8'), serialize(await buildSearchIndex(join(PUBLIC_DIR, 'data'))),
      'data/search-index.json is stale; run node _catalogue_preview/tools/build-search-index.mjs');
  }
  // The optional split search index is not written by public-build.mjs either; every split file must equal its deterministic builder output.
  const isSplit = name => name === 'data/search-router.json' || name.startsWith('data/search-shards/');
  if (committed.some(isSplit)) {
    const { splitOutputs } = await import('./tools/build-split-search-index.mjs');
    const expectedSplit = await splitOutputs(join(PUBLIC_DIR, 'data'));
    assert.deepEqual(committed.filter(isSplit), [...expectedSplit.keys()].sort(), 'split search index files differ from the builder output');
    for (const [name, text] of expectedSplit) {
      assert.equal(await readFile(join(PUBLIC_DIR, name), 'utf8'), text,
        name + ' is stale; run node _catalogue_preview/tools/build-search-index.mjs');
    }
  }
  assert.deepEqual(committed.filter(name => name !== 'data/search-index.json' && !isSplit(name)), (await walk(fresh)).map(path => path.slice(fresh.length + 1)).sort());
  const ids = new Set(verified.map(record => record.id));
  const index = JSON.parse(await readFile(join(PUBLIC_DIR, 'data', 'index.json'), 'utf8'));
  let count = 0;
  for (const brand of index.brands) {
    for (const name of brand.files) {
      const records = JSON.parse(await readFile(join(PUBLIC_DIR, 'data', name), 'utf8'));
      for (const record of records) { assert.ok(ids.has(record.id), record.id); count++; }
      const { size } = await stat(join(PUBLIC_DIR, 'data', name));
      assert.ok(size <= 64 * 1024, name);
    }
  }
  assert.equal(count, index.count);
  assert.ok(result.sizes['find.js'].bytes <= 30 * 1024 && result.sizes['find.js'].gzip_bytes <= 12 * 1024);
});

test('no price, msrp or internal-only data in any public file or catalogue data file', async t => {
  const priceKey = /"(?:[a-z_]*price[a-z_]*|msrp[a-z_]*|amount_minor|valuation)"\s*:\s*(?!null)/i;
  const scanned = [];
  for (const path of await walk(PUBLIC_DIR)) {
    const text = await readFile(path, 'utf8');
    assert.ok(!INTERNAL.test(text), path + ' has internal wording');
    assert.ok(!/[$€£¥]\s?\d/.test(text), path + ' has price text');
    if (path.endsWith('.json')) assert.ok(!priceKey.test(text), path + ' has a price field');
    scanned.push(path);
  }
  for (const path of (await walk(here)).filter(path => path.endsWith('.json') && !path.endsWith('schema.json'))) {
    const text = await readFile(path, 'utf8');
    // Coin-watch model names such as "$20 Double Eagle" are names, not prices, so internal files are checked by field.
    assert.ok(!priceKey.test(text), path + ' has a price field');
    scanned.push(path);
  }
  assert.ok(scanned.length > 10);
  // The built site, when a Jekyll build is supplied.
  const site = process.env.SITE_DIR;
  if (!site || !existsSync(site)) {
    if (REQUIRE_EXTERNAL) assert.fail('NOT RUN: built-site scan (SITE_DIR is not set to a built site). REQUIRE_EXTERNAL_VERIFICATION=1 requires it.');
    t.diagnostic('NOT RUN: built-site scan, because SITE_DIR is not set to a built site (CI checks the built site with check-production.mjs instead).');
  } else {
    assert.ok(!existsSync(join(site, '_catalogue_preview')) && !existsSync(join(site, '_preview')));
    for (const path of await walk(join(site, 'watch-search'))) {
      const text = await readFile(path, 'utf8');
      assert.doesNotMatch(text, INTERNAL, path);
      assert.doesNotMatch(text, /[$€£¥]\s?\d/, path);
    }
    for (const path of (await walk(site)).filter(path => path.endsWith('.json'))) {
      assert.doesNotMatch(await readFile(path, 'utf8'), /not yet checked against the maker|timepiecepedia|Phase One seed/i, path);
    }
  }
});

test('the public page keeps the simple search, the exact messages and the private collection', async () => {
  const page = await readFile(join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.match(page, /permalink: \/watch-search\//);
  assert.match(page, /private_tool: true/);
  assert.match(page, /include search-form.html input_id="query"/);
  for (const id of ['mine', 'by-hand', 'vault']) assert.match(page, new RegExp('id="' + id + '"'));
  const app = await readFile(join(PUBLIC_DIR, 'search-box.js'), 'utf8');
  const actions = await readFile(join(PUBLIC_DIR, 'collection-actions.js'), 'utf8');
  assert.ok(actions.includes("'Report an Error'"));
  assert.doesNotMatch(app + actions, /innerHTML|outerHTML|insertAdjacentHTML|eval\(/);
  const ui = await readFile(join(PUBLIC_DIR, 'collection.js'), 'utf8');
  assert.ok(ui.includes("'Added by you. Not verified against manufacturer information.'"));
  const nav = await readFile(join(repo, '_includes', 'primary-nav.html'), 'utf8');
  assert.match(nav, /<a href="\{\{ '\/watch-search\/' \| relative_url \}\}"[^>]*>Find a Watch<\/a>/);
  const records = [good(), good({ id: 'rolex-m126710blnr-0003', collection: 'GMT-Master II', model: 'GMT-Master II', reference: '126710BLNR', product_code: 'M126710BLNR-0003' })]
    .map(record => ({ ...record, verification: undefined }));
  for (const [text, ids] of [['124060', ['rolex-m124060-0001']], ['126710', ['rolex-m126710blnr-0003']], ['1267', []], ['m124060-0001', ['rolex-m124060-0001']],
    ['gmt', ['rolex-m126710blnr-0003']], ['submariner 124060', ['rolex-m124060-0001']], ['daytona', []], ['', []]]) {
    assert.deepEqual(search(records, text).map(record => record.id), ids, text);
  }
  assert.equal(titleOf(records[1]), 'Rolex GMT-Master II 126710BLNR');
});

const REVIEW = { status: 'reviewed', verdict: 'PASS', source_file: 'review.csv', reviewed_on: '2026-12-03' };

test('a record is public only with a documented human review on file', () => {
  assert.equal(plan(file([good()])).count, 1);
  const { human_review, ...bare } = good();
  assert.throws(() => plan(file([bare])), /documented human review is required/);
  for (const [review, reason] of [
    [{ ...REVIEW, status: 'unreviewed' }, /Only a reviewed record counts/], [{ ...REVIEW, verdict: 'FAIL' }, /explicit PASS/],
    [{ ...REVIEW, verdict: 'UNSURE' }, /explicit PASS/], [{ ...REVIEW, verdict: '' }, /explicit PASS/], [{ ...REVIEW, verdict: 'pass' }, /explicit PASS/], [{ ...REVIEW, reviewed_on: '2026-02-31' }, /calendar date/],
    [{ ...REVIEW, source_file: '' }, /review file name/], [{ ...REVIEW, notes: 'x' }, /not allowed/], ['reviewed', /Expected an object/]]) {
    assert.throws(() => plan(file([good({ human_review: review })])), reason, JSON.stringify(review));
  }
});

test('ingestion with human reviews: PASS is kept and marked, anything else is held, and the reviewed model fills a blank one', () => {
  const url = n => 'https://www.rolex.com/en-us/watches/oyster-perpetual/m124200-000' + n;
  const extract = (n, model = '') => ({ collection: 'Oyster Perpetual', model, reference: '124200', dial: 'Black', bezel: 'Domed', bracelet: 'Oyster', case_size_mm: '34',
    metal: 'Oystersteel', source_url: url(n), extracted_on: '2026-12-03' });
  const second = (n, model_page) => ({ collection: 'Oyster Perpetual', source_url: url(n), model_page, reference_csv_match: 'yes', dial_match: 'yes', bezel_match: 'yes',
    bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes', overall: 'match', checked_on: '2026-12-03', checker: 'hands-on read', _line: n + 1 });
  const review = (n, verdict, model_official = '') => ({ id: 'rolex-m124200-000' + n, verdict, model_official, source_file: 'batch.csv', reviewed_on: '2026-12-03' });
  const extracts = [extract(1, 'Oyster Perpetual 34'), extract(2), extract(3), extract(4), extract(5, 'Oyster Perpetual 34')];
  const verification = [second(1, 'Oyster Perpetual 34'), second(2, 'Oyster Perpetual 34'), second(3, 'Oyster Perpetual 34'), second(4, 'Oyster Perpetual 34'), second(5, 'Oyster Perpetual 34')];
  const result = ingest({ extracts, verification, today: '2026-12-03', reviews: [
    review(1, 'PASS', 'Oyster Perpetual 34'), review(2, 'PASS', 'Oyster Perpetual 34'), review(3, 'FAIL'), review(4, 'UNSURE', 'Oyster Perpetual 34'),
    review(5, 'PASS', 'Oyster Perpetual 36')] });
  assert.deepEqual(result.records.map(record => record.id), ['rolex-m124200-0001', 'rolex-m124200-0002']);
  assert.deepEqual(result.records[1].human_review, { status: 'reviewed', verdict: 'PASS', source_file: 'batch.csv', reviewed_on: '2026-12-03' });
  assert.equal(result.records[1].model, 'Oyster Perpetual 34', 'the reviewed model fills a blank extract model');
  assert.deepEqual(result.rejected.map(item => item.reason.split(' (')[0]), [
    'Human review verdict is FAIL', 'Human review verdict is UNSURE', 'Model differs between the extract and the human review']);
  const unreviewed = ingest({ extracts, verification, today: '2026-12-03', reviews: [review(1, 'PASS')] });
  assert.deepEqual(unreviewed.records.map(record => record.id), ['rolex-m124200-0001']);
  assert.equal(unreviewed.rejected.filter(item => item.reason === 'No documented human review').length, 4);
  // An earlier record without a review gets one from the review files; it is not changed otherwise.
  const { human_review, ...before } = good();
  const kept = ingest({ extracts: [], verification: [], previous: [before], today: '2026-12-03', reviews: [{ ...review(1, 'PASS'), id: before.id }] });
  assert.deepEqual(kept.records[0], { ...before, human_review: { ...REVIEW, source_file: 'batch.csv' } });
  // A review marker alone never qualifies a record: an earlier record whose review is UNSURE, FAIL or missing is held, and only a later explicit PASS restores it.
  const held = { ...before, human_review: { ...REVIEW, verdict: 'UNSURE' } };
  for (const reviews of [[], [{ ...review(1, 'UNSURE'), id: before.id }], [{ ...review(1, 'FAIL'), id: before.id }], [{ ...review(1, ''), id: before.id }]]) {
    const out = ingest({ extracts: [], verification: [], previous: [held], today: '2026-12-03', reviews: [{ ...review(1, 'PASS'), id: 'someone-else' }, ...reviews] });
    assert.deepEqual(out.records, [], JSON.stringify(reviews));
    assert.match(out.rejected[0].reason, /^Earlier record held/);
  }
  const lateRecheck = ingest({ extracts: [], verification: [], previous: [held], today: '2026-12-03',
    reviews: [{ ...review(1, 'UNSURE'), id: before.id }, { ...review(1, 'PASS'), id: before.id, source_file: 'recheck.csv' }] });
  assert.deepEqual(lateRecheck.records.map(record => record.human_review), [{ ...REVIEW, source_file: 'recheck.csv' }]);
  assert.equal(readReviews([{ id: 'x', result: 'PASS', printed_model_verbatim: 'Datejust 36' }], 'f.csv', '2026-12-03')[0].model_official, 'Datejust 36');
  assert.deepEqual(readReviews([{ id: '', source_url: url(1), result: 'pass', model_official: 'X' }], 'f.csv', '2026-12-03'),
    [{ id: 'rolex-m124200-0001', verdict: 'PASS', model_official: 'X', source_file: 'f.csv', reviewed_on: '2026-12-03' }]);
});

test('Batch 1: 50 reviewed Oyster Perpetual configurations were added without creating duplicates', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const op = records.filter(record => record.collection === 'Oyster Perpetual' && record.reference !== '277200');
  assert.equal(op.length, 50);
  assert.equal(records.filter(record => ['human_review_67.csv', 'unsure5_decision.csv'].includes(record.human_review.source_file)).length, 67);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  assert.ok(op.every(record => /^Oyster Perpetual (28|31|34|36|41)$/.test(record.model) && record.model.endsWith(String(record.case_size_mm))), 'model names are the printed ones');
  assert.ok(op.every(record => ['batch1_verification.csv', 'corrected29_result.csv'].includes(record.human_review.source_file) && record.human_review.verdict === 'PASS' && record.human_review.reviewed_on === '2026-12-03'));
  assert.equal(op.filter(record => record.human_review.source_file === 'corrected29_result.csv').length, 18, 'the 18 blank-model rows were read a second time');
  assert.ok(op.every(record => !('nickname' in record) && !('movement' in record) && !('strap_text' in record)));
  assert.ok(records.every(record => record.human_review?.status === 'reviewed' && record.human_review.verdict === 'PASS'), 'every public record has a documented human review with an explicit PASS');
  for (const [id, model] of [['rolex-m53505-0002', 'Padellone'], ['rolex-m53505-0003', 'Padellone'], ['rolex-m53506-0002', 'Padellone'], ['rolex-m126680-0001', 'Yacht-Master II'], ['rolex-m126688-0001', 'Yacht-Master II']]) {
    const record = records.find(item => item.id === id);
    assert.equal(record.model, model, 'the printed collection name is the model');
    assert.deepEqual(record.human_review, { status: 'reviewed', verdict: 'PASS', source_file: 'unsure5_decision.csv', reviewed_on: '2026-12-03' });
  }
  assert.ok(op.every(record => record.id === 'rolex-m' + record.product_code.slice(1).toLowerCase() && record.verification.source_url.endsWith('/m' + record.product_code.slice(1).toLowerCase())));
  for (const id of ['rolex-m124060-0001', 'rolex-m126710blnr-0003', 'rolex-m52508-0006']) assert.ok(records.some(record => record.id === id), id);
  const found = (query) => search(records.map(publicRecord), query);
  assert.equal(found('124200').length, 5);
  assert.ok(found('124200').every(record => record.reference === '124200' && record.model === 'Oyster Perpetual 34'));
  assert.equal(found('Oyster Perpetual 36').length, 11);
  assert.equal(found('126710BLNR').length, 2);
  assert.equal(found('52508 intense white leather').length, 2);
  assert.equal(found('Zzzz 000000').length, 0, 'the not-found example stays absent');
  assert.equal(found('12420').length, 0, 'a partial number is not a match');
});

// Batches 2 to 6 are added as stacked draft pull requests of at most 50 configurations each. This table is the running total after the latest one.
const TOTALS = { 'Oyster Perpetual': 56, Datejust: 56, 'Lady-Datejust': 56, 'Day-Date': 56, 'Sky-Dweller': 39, 'Cosmograph Daytona': 47};

test('the running total by collection matches the latest batch', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const byCollection = {};
  for (const record of records) byCollection[record.collection] = (byCollection[record.collection] ?? 0) + 1;
  for (const [collection, count] of Object.entries(TOTALS)) assert.equal(byCollection[collection], count, collection);
  assert.ok(records.length >= 267);
});

test('Batch 2A: the 277200 family and the 31 mm Datejust family were added with printed model names, nothing held and no duplicates', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const family = records.filter(record => record.reference === '277200');
  assert.equal(family.length, 6);
  assert.ok(family.every(record => record.model === 'Oyster Perpetual 31' && record.case_size_mm === 31 && record.collection === 'Oyster Perpetual'));
  const datejust = records.filter(record => record.collection === 'Datejust' && record.case_size_mm === 31);
  assert.equal(datejust.length, 30);
  assert.ok(datejust.every(record => record.model === 'Datejust 31' && record.case_size_mm === 31));
  assert.equal(family.length + datejust.length, 36, 'the 36 configurations of this pull request');
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  assert.ok(records.every(record => record.human_review.verdict === 'PASS' && record.id === 'rolex-m' + record.product_code.slice(1).toLowerCase()));
  assert.ok(records.every(record => !('nickname' in record) && !('movement' in record)));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('277200').length, 6);
  assert.equal(found('Oyster Perpetual 31').length, 7, 'the six 277200 rows and 277203');
  assert.equal(found('Datejust 31').length, 30);
  assert.equal(found('278274').length, records.filter(record => record.reference === '278274').length);
  assert.ok(found('278274').length > 0);
  assert.equal(found('Zzzz 000000').length, 0);
});

test('Batch 2B: the 36 mm and 41 mm Datejust families were added with printed model names, nothing held and no duplicates', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const datejust = records.filter(record => record.collection === 'Datejust');
  const small = datejust.filter(record => record.case_size_mm === 31), mid = datejust.filter(record => record.case_size_mm === 36), large = datejust.filter(record => record.case_size_mm === 41);
  assert.deepEqual([small.length, mid.length, large.length], [30, 18, 8]);
  assert.ok(mid.every(record => record.model === 'Datejust 36') && large.every(record => record.model === 'Datejust 41'));
  assert.deepEqual([...new Set(large.map(record => record.reference))].sort(), ['126300', '126331', '126333', '126334']);
  assert.deepEqual([...new Set(mid.map(record => record.reference))].sort(), ['126200', '126201', '126203', '126231', '126233', '126234', '126284RBR']);
  assert.ok([...mid, ...large].every(record => ['batch2_3_verification.csv', 'batch4_6_verification.csv', 'corrected29_result.csv'].includes(record.human_review.source_file) && record.human_review.verdict === 'PASS'));
  assert.equal(datejust.filter(record => record.human_review.source_file === 'corrected29_result.csv').length, 8, 'the 8 filled-in models were read a second time');
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Datejust 36').length, 18);
  assert.equal(found('Datejust 41').length, 8);
  assert.equal(found('126334').length, 3, 'the reference that used to be the not-found example');
  assert.ok(found('126334').every(record => record.model === 'Datejust 41'));
  assert.equal(found('Zzzz 000000').length, 0);
});

test('Batch 2C: 48 Lady-Datejust configurations keep the printed model name Lady-Datejust, with nothing held and no duplicates', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const first48 = ['279135RBR', '279138RBR', '279139RBR', '279160', '279161', '279163', '279171', '279173', '279174', '279175', '279178'];
  const lady = records.filter(record => record.collection === 'Lady-Datejust' && first48.includes(record.reference));
  assert.equal(lady.length, 48);
  assert.ok(lady.every(record => record.model === 'Lady-Datejust' && record.case_size_mm === 28), 'the pages print only the collection name as the model');
  assert.deepEqual([...new Set(lady.map(record => record.reference))].sort(),
    ['279135RBR', '279138RBR', '279139RBR', '279160', '279161', '279163', '279171', '279173', '279174', '279175', '279178']);
  assert.ok(lady.every(record => record.human_review.source_file === 'batch4_6_verification.csv' && record.human_review.verdict === 'PASS' && record.human_review.reviewed_on === '2026-12-03'));
  assert.ok(lady.every(record => !('nickname' in record) && !('movement' in record) && record.id === 'rolex-m' + record.product_code.slice(1).toLowerCase()));
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('279171').length, 6);
  assert.ok(found('279171').every(record => record.model === 'Lady-Datejust'));
  assert.equal(found('Datejust 36').length, 18, 'a Lady-Datejust is not a Datejust 36');
  assert.equal(found('Zzzz 000000').length, 0);
});

test('Batch 2D: the last 8 Lady-Datejust configurations complete the collection at 56, with the printed model name and nothing held', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const last = records.filter(record => ['279381RBR', '279383RBR', '279384RBR', '279458RBR'].includes(record.reference));
  assert.equal(last.length, 8);
  assert.deepEqual(['279381RBR', '279383RBR', '279384RBR', '279458RBR'].map(reference => last.filter(record => record.reference === reference).length), [4, 1, 2, 1]);
  assert.ok(last.every(record => record.collection === 'Lady-Datejust' && record.model === 'Lady-Datejust' && record.case_size_mm === 28 && record.human_review.verdict === 'PASS'));
  assert.equal(records.filter(record => record.collection === 'Lady-Datejust').length, 56);
  assert.ok(records.length >= 235);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Lady-Datejust').length, 56);
  assert.equal(found('279381RBR').length, 4);
  assert.equal(found('Datejust 36').length, 18);
  assert.equal(found('Zzzz 000000').length, 0);
});

test('Batch 3A: 32 Day-Date 36 configurations were added with the printed model name, nothing held and no duplicates', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const added = records.filter(record => record.model === 'Day-Date 36');
  assert.equal(added.length, 32);
  assert.ok(added.every(record => record.collection === 'Day-Date' && record.case_size_mm === 36 && record.human_review.source_file === 'batch7_daydate_verification.csv' && record.human_review.verdict === 'PASS' && record.human_review.reviewed_on === '2026-12-03'));
  assert.deepEqual([...new Set(added.map(record => record.reference))].sort(), ['128235', '128236', '128238', '128239', '128345RBR', '128348RBR', '128349RBR', '128395TBR', '128396TBR', '128398TBR', '128399TBR']);
  assert.deepEqual(['128235', '128236', '128238', '128239', '128345RBR', '128348RBR', '128349RBR', '128395TBR', '128396TBR', '128398TBR', '128399TBR'].map(reference => added.filter(record => record.reference === reference).length), [2, 5, 5, 2, 3, 3, 3, 3, 1, 3, 2]);
  assert.ok(added.every(record => !('nickname' in record) && !('movement' in record) && record.id === 'rolex-m' + record.product_code.slice(1).toLowerCase()));
  assert.ok(records.length >= 267);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  assert.ok(records.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS'));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Day-Date 36').length, 32);
  assert.equal(found('128235').length, 2);
  assert.ok(found('128235').every(record => record.model === 'Day-Date 36'));
  assert.equal(found('Zzzz 000000').length, 0);
});

test('Batch 3B: 24 Day-Date 40 configurations were added with the printed model name, nothing held and no duplicates', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const added = records.filter(record => record.model === 'Day-Date 40');
  assert.equal(added.length, 24);
  assert.ok(added.every(record => record.collection === 'Day-Date' && record.case_size_mm === 40 && record.human_review.source_file === 'batch7_daydate_verification.csv' && record.human_review.verdict === 'PASS' && record.human_review.reviewed_on === '2026-12-03'));
  assert.deepEqual([...new Set(added.map(record => record.reference))].sort(), ['228235', '228236', '228238', '228239', '228345RBR', '228348RBR', '228349RBR', '228396TBR', '228398TBR']);
  assert.deepEqual(['228235', '228236', '228238', '228239', '228345RBR', '228348RBR', '228349RBR', '228396TBR', '228398TBR'].map(reference => added.filter(record => record.reference === reference).length), [4, 4, 5, 3, 2, 2, 1, 2, 1]);
  assert.ok(added.every(record => !('nickname' in record) && !('movement' in record) && record.id === 'rolex-m' + record.product_code.slice(1).toLowerCase()));
  assert.ok(records.length >= 291);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  assert.ok(records.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS'));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Day-Date 40').length, 24);
  assert.equal(found('228235').length, 4);
  assert.ok(found('228235').every(record => record.model === 'Day-Date 40'));
  assert.equal(found('Zzzz 000000').length, 0);
});

test('Batch 3C: 39 Sky-Dweller configurations were added with the printed model name, nothing held and no duplicates', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const added = records.filter(record => record.model === 'Sky-Dweller');
  assert.equal(added.length, 39);
  assert.ok(added.every(record => record.collection === 'Sky-Dweller' && record.case_size_mm === 42 && record.human_review.source_file === 'batch8_skydweller_verification.csv' && record.human_review.verdict === 'PASS' && record.human_review.reviewed_on === '2026-12-03'));
  assert.deepEqual([...new Set(added.map(record => record.reference))].sort(), ['336235', '336238', '336239', '336933', '336934', '336935', '336938']);
  assert.deepEqual(['336235', '336238', '336239', '336933', '336934', '336935', '336938'].map(reference => added.filter(record => record.reference === reference).length), [3, 4, 2, 6, 8, 8, 8]);
  assert.ok(added.every(record => !('nickname' in record) && !('movement' in record) && record.id === 'rolex-m' + record.product_code.slice(1).toLowerCase()));
  assert.ok(records.length >= 330);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  assert.ok(records.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS'));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Sky-Dweller').length, 39);
  assert.equal(found('336235').length, 3);
  assert.ok(found('336235').every(record => record.model === 'Sky-Dweller'));
  assert.equal(found('Zzzz 000000').length, 0);
});

test('Batch 3D: 47 Cosmograph Daytona configurations were added with the printed model name, nothing held and no duplicates', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'rolex.json'), 'utf8')).records;
  const added = records.filter(record => record.model === 'Cosmograph Daytona');
  assert.equal(added.length, 47);
  assert.ok(added.every(record => record.collection === 'Cosmograph Daytona' && record.case_size_mm === 40 && record.human_review.source_file === 'batch9_daytona_verification.csv' && record.human_review.verdict === 'PASS' && record.human_review.reviewed_on === '2026-12-03'));
  assert.deepEqual([...new Set(added.map(record => record.reference))].sort(), ['126500LN', '126503', '126505', '126506', '126508', '126509', '126515LN', '126518LN', '126519LN', '126535TBR', '126538TBR', '126539TBR', '126579RBR', '126589RBR', '126595TBR', '126598TBR']);
  assert.deepEqual(['126500LN', '126503', '126505', '126506', '126508', '126509', '126515LN', '126518LN', '126519LN', '126535TBR', '126538TBR', '126539TBR', '126579RBR', '126589RBR', '126595TBR', '126598TBR'].map(reference => added.filter(record => record.reference === reference).length), [2, 4, 4, 2, 7, 4, 5, 8, 4, 1, 1, 1, 1, 1, 1, 1]);
  assert.ok(added.every(record => !('nickname' in record) && !('movement' in record) && record.id === 'rolex-m' + record.product_code.slice(1).toLowerCase()));
  assert.ok(records.length >= 377);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  assert.ok(records.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS'));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Cosmograph Daytona').length, 47);
  assert.equal(found('126500LN').length, 2);
  assert.ok(found('126500LN').every(record => record.model === 'Cosmograph Daytona'));
  assert.equal(found('Zzzz 000000').length, 0);
});

// ---- Omega Batch 1 -------------------------------------------------------------------------------------------------------------------------
const omegaUrl = (slug, code) => 'https://www.omegawatches.com/en-us/watch-omega-' + slug + '-' + code;
const OMEGA_SLUG = 'speedmaster-moonwatch-professional-co-axial-master-chronometer-chronograph-42-mm';
const omega = (over = {}) => ({
  id: 'omega-31030425004001', maker: 'Omega', collection: 'Speedmaster', model: 'Speedmaster Moonwatch Professional', reference: '310.30.42.50.04.001',
  product_code: '31030425004001', dial: 'Black', bracelet: 'Steel', case_size_mm: 42, metal: 'Steel',
  verification: { status: 'verified', source_url: omegaUrl(OMEGA_SLUG, '31030425004001'), extracted_on: '2026-12-03', checked_on: '2026-12-03', checker: 'hands-on page-by-page read' },
  human_review: { status: 'reviewed', verdict: 'PASS', source_file: 'batch1_verification.csv', reviewed_on: '2026-12-03' },
  ...over
});
const omegaFile = records => [{ name: 'omega.json', data: { format: FORMAT, version: VERSION, maker: 'Omega', records } }];

test('Omega ids are the compact official reference; Rolex ids are read exactly as before', () => {
  assert.equal(idFor(omegaUrl(OMEGA_SLUG, '31030425004001')), 'omega-31030425004001');
  assert.equal(makerOf(omegaUrl(OMEGA_SLUG, '31030425004001')), 'Omega');
  // Every kind of Rolex address keeps the id the committed catalogue already uses.
  for (const [url, id] of [['https://www.rolex.com/en-us/watches/submariner/m124060-0001', 'rolex-m124060-0001'],
    ['https://www.rolex.com/en-us/watches/day-date/m228238-0042/', 'rolex-m228238-0042'], ['https://www.rolex.com/en-us/watches/datejust/m126334-0013', 'rolex-m126334-0013']]) {
    assert.equal(makerOf(url), 'Rolex');
    assert.equal(idFor(url), id);
  }
});

test('Rolex output is byte-identical with Omega added: the same shard files are written, the Omega file is separate, and ingestion defaults to Rolex', async () => {
  const verified = await readVerified();
  const rolexOnly = plan(verified.filter(({ data }) => data.maker === 'Rolex'));
  const both = plan(verified);
  const text = built => Object.fromEntries(built.outputs.map(item => [item.path, JSON.stringify(item.object)]));
  const before = text(rolexOnly);
  const after = text(both);
  const rolexShards = Object.keys(before).filter(name => /rolex-\d+\.json$/.test(name));
  assert.ok(rolexShards.length >= 3);
  for (const name of rolexShards) assert.equal(after[name], before[name], name);
  assert.ok(Object.keys(after).some(path => /omega-1\.json$/.test(path)));
  // The Rolex ingest path is unchanged: asking for Rolex and not asking give the same records.
  const url = 'https://www.rolex.com/en-us/watches/oyster-perpetual/m124200-0007';
  const extracts = [{ collection: 'Oyster Perpetual', model: 'Oyster Perpetual 34', reference: '124200', dial: 'Black', bezel: 'Domed', bracelet: 'Oyster', case_size_mm: '34', metal: 'Oystersteel', source_url: url, extracted_on: '2026-12-03' }];
  const verification = [{ collection: 'Oyster Perpetual', source_url: url, model_page: 'Oyster Perpetual 34', reference_csv_match: 'yes', dial_match: 'yes', bezel_match: 'yes', bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes',
    overall: 'match', checked_on: '2026-12-03', checker: 'hands-on read', _line: 2 }];
  const reviews = [{ id: 'rolex-m124200-0007', verdict: 'PASS', model_official: '', source_file: 'r.csv', reviewed_on: '2026-12-03' }];
  const implicit = ingest({ extracts, verification, reviews, today: '2026-12-03' });
  const explicit = ingest({ extracts, verification, reviews, today: '2026-12-03', maker: 'Rolex' });
  assert.equal(implicit.records.length, 1);
  assert.equal(JSON.stringify(implicit), JSON.stringify(explicit));
  assert.equal(implicit.records[0].id, 'rolex-m124200-0007');
  assert.equal(implicit.records[0].product_code, 'M124200-0007');
  assert.equal(implicit.records[0].maker, 'Rolex');
  // A Rolex ingest still refuses an Omega address, exactly as it did before Omega was allowed.
  const omegaRow = { ...extracts[0], source_url: omegaUrl(OMEGA_SLUG, '31030425004001') };
  assert.equal(ingest({ extracts: [omegaRow], verification: [{ ...verification[0], source_url: omegaRow.source_url }], reviews, today: '2026-12-03' }).records.length, 0);
});

test('the committed Omega file is exactly what the ingestion tool makes from the second-pass file and the human review', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const inputs = ['batch1_second_pass.csv', 'batch1_verification.csv', 'batch2_second_pass.csv', 'batch2_verification.csv',
    'batch2_second_review_sample_result.csv', 'batch2_corrected_result.csv', 'batch3_second_pass.csv', 'batch3_verification.csv', 'batch3_second_review_sample_result.csv', 'batch4_second_pass.csv', 'batch4_verification.csv', 'batch4_browser_verification.csv', 'batch4_second_review_sample_result.csv', 'batch5_second_pass.csv', 'batch5_verification.csv', 'batch5_browser_verification.csv', 'batch5_second_review_sample_result.csv',
    'browser_extract_speedmaster-moonwatch-professional.csv', 'browser_extract_speedmaster-heritage-models.csv', 'browser_extract_speedmaster-dark-side-of-the-moon.csv',
    'browser_extract_speedmaster-38-mm.csv', 'browser_extract_constellation-observatory.csv', 'browser_extract_de-ville-ladymatic.csv', 'browser_extract_de-ville-tourbillon.csv', 'browser_extract_seamaster-planet-ocean.csv', 'browser_extract_seamaster-aqua-terra-150m-30-mm.csv', 'browser_extract_seamaster-aqua-terra-150m-small-seconds.csv', 'browser_extract_seamaster-diver-300m-007-edition.csv', 'browser_extract_seamaster-diver-300m-americas-cup-edition.csv', 'browser_extract_seamaster-diver-300m-chronograph-collection.csv', 'browser_extract_seamaster-diver-300m-milano-cortina-2026.csv', 'browser_extract_seamaster-diver-300m-paris-2024.csv', 'browser_extract_seamaster-aqua-terra-150m-the-collection.csv', 'browser_extract_seamaster-aqua-terra-150m-worldtimer.csv', 'browser_extract_seamaster-diver-300m-gents-collection.csv', 'browser_extract_seamaster-aqua-terra-150m-shades.csv', 'browser_extract_seamaster-heritage-models.csv', 'browser_extract_constellation-small-seconds.csv', 'browser_extract_seamaster-instruments.csv', 'batch6_second_pass.csv', 'batch6_verification.csv', 'batch6_browser_verification.csv', 'batch6_second_review_sample_result.csv', 'batch5_page_load_recheck_pending.csv', 'browser_extract_constellation-meteorite.csv', 'browser_extract_de-ville-mini-tresor.csv', 'browser_extract_de-ville-tresor-small-seconds.csv', 'batch7_second_pass.csv', 'batch7_verification.csv', 'batch7_browser_verification.csv', 'batch7_second_review_sample_result.csv', 'batch5_held_row_second_review.csv', 'batch5_held_row_second_review_result.csv', 'batch8_second_pass_public.csv', 'batch8_verification.csv', 'batch8_browser_verification.csv', 'batch8_independent_review.csv', 'browser_extract_seamaster-aqua-terra-150m-remaining.csv', 'browser_extract_seamaster-aqua-terra-shades-remaining.csv', 'browser_extract_seamaster-diver-300m-remaining.csv', 'browser_extract_constellation-remaining.csv', 'browser_extract_seamaster-planet-ocean-600m-extra.csv', 'batch9_second_pass_public.csv', 'batch9_second_pass.csv', 'batch9_verification.csv', 'batch9_browser_verification.csv', 'batch9_independent_review.csv', 'browser_extract_constellation-29-25-mm.csv', 'browser_extract_de-ville-prestige-first.csv', 'batch10_second_pass_public.csv', 'batch10_second_pass.csv', 'batch10_verification.csv', 'batch10_browser_verification.csv', 'batch10_independent_review.csv', 'batch11_verification.csv', 'batch11_browser_verification.csv', 'batch11_second_pass_public.csv', 'batch11_second_pass.csv', 'batch11_independent_review.csv', 'browser_extract_de-ville-prestige-remaining.csv', 'batch12_verification.csv', 'batch12_browser_verification.csv', 'batch12_second_pass_public.csv', 'batch12_second_pass.csv', 'batch12_independent_review.csv', 'browser_extract_batch12.csv', 'batch13_second_pass_public.csv', 'batch13_browser_verification.csv', 'batch13_independent_review_settlement.csv', 'batch13_second_review_sample_result.csv'];
  if (needs(t, 'Omega ingestion chain against the private second-pass and review files', inputs.filter(name => !existsSync(join(dir, name))))) return;
  const extracts = await readExtracts(dir);
  const known = await existing();
  const reviews = [
    ...readReviews(parseCsv(await readFile(join(dir, 'batch1_verification.csv'), 'utf8')), 'batch1_verification.csv', '2026-12-03'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch2_verification.csv'), 'utf8')), 'batch2_verification.csv', '2026-12-03'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch2_second_review_sample_result.csv'), 'utf8')), 'batch2_second_review_sample_result.csv', '2026-12-03'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch2_corrected_result.csv'), 'utf8')), 'batch2_corrected_result.csv', '2026-12-03'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch3_verification.csv'), 'utf8')), 'batch3_verification.csv', '2026-12-03'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch3_second_review_sample_result.csv'), 'utf8')), 'batch3_second_review_sample_result.csv', '2026-12-03'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch4_verification.csv'), 'utf8')), 'batch4_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch4_browser_verification.csv'), 'utf8')), 'batch4_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch4_second_review_sample_result.csv'), 'utf8')), 'batch4_second_review_sample_result.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch5_verification.csv'), 'utf8')), 'batch5_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch5_browser_verification.csv'), 'utf8')), 'batch5_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch5_second_review_sample_result.csv'), 'utf8')), 'batch5_second_review_sample_result.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch6_verification.csv'), 'utf8')), 'batch6_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch6_browser_verification.csv'), 'utf8')), 'batch6_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch6_second_review_sample_result.csv'), 'utf8')), 'batch6_second_review_sample_result.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch5_page_load_recheck_pending.csv'), 'utf8')), 'batch5_page_load_recheck_pending.csv', '2026-12-04')
  ];
  const first = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch1_second_pass.csv'), 'utf8')), known, reviews, today: '2026-12-03', maker: 'Omega' });
  assert.equal(first.rejected.length, 0);
  const second = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch2_second_pass.csv'), 'utf8')), known, previous: first.records, reviews, today: '2026-12-03', maker: 'Omega' });
  assert.equal(second.rejected.length, 1);
  assert.equal(second.rejected[0].source_url.endsWith('14053392199002'), true);
  const third = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch3_second_pass.csv'), 'utf8')), known, previous: second.records, reviews, today: '2026-12-03', maker: 'Omega' });
  assert.equal(third.rejected.length, 0);
  const fourth = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch4_second_pass.csv'), 'utf8')), known, previous: third.records, reviews, today: '2026-12-04', maker: 'Omega' });
  assert.equal(fourth.rejected.length, 0);
  const fifth = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch5_second_pass.csv'), 'utf8')), known, previous: fourth.records, reviews, today: '2026-12-04', maker: 'Omega' });
  assert.equal(fifth.rejected.length, 1);
  assert.equal(fifth.rejected[0].source_url.endsWith('21032422010001'), true);
  assert.match(fifth.rejected[0].reason, /UNSURE/);
  const result = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch6_second_pass.csv'), 'utf8')), known, previous: fifth.records, reviews, today: '2026-12-04', maker: 'Omega' });
  assert.equal(result.rejected.length, 0);
  assert.equal(result.records.length, 234);
  assert.ok(!result.records.some(record => record.id === 'omega-14053392199002' || record.id === 'omega-21032422010001'));
  // The last review of the held Observatory is the corrected-review FAIL; a later PASS is the only thing that could restore it, and it has not been given.
  const lastHeld = [...reviews].reverse().find(review => review.id === 'omega-14053392199002');
  assert.equal(lastHeld.source_file, 'batch2_corrected_result.csv');
  assert.equal(lastHeld.verdict, 'FAIL');
  // Through Batch 6 the last review of the held Diver is the pending-recheck UNSURE.
  const lastUnsure = [...reviews].reverse().find(review => review.id === 'omega-21032422010001');
  assert.equal(lastUnsure.source_file, 'batch5_page_load_recheck_pending.csv');
  assert.equal(lastUnsure.verdict, 'UNSURE');
  const reviews7 = [
    ...reviews,
    ...readReviews(parseCsv(await readFile(join(dir, 'batch7_verification.csv'), 'utf8')), 'batch7_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch7_browser_verification.csv'), 'utf8')), 'batch7_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch7_second_review_sample_result.csv'), 'utf8')), 'batch7_second_review_sample_result.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch5_held_row_second_review_result.csv'), 'utf8')), 'batch5_held_row_second_review_result.csv', '2026-12-04')
  ];
  const batch7Verification = [
    ...parseCsv(await readFile(join(dir, 'batch7_second_pass.csv'), 'utf8')),
    ...parseCsv(await readFile(join(dir, 'batch5_second_pass.csv'), 'utf8')).filter(row => (row.source_url || '').endsWith('21032422010001'))
  ];
  const seventh = ingest({ extracts, verification: batch7Verification, known, previous: result.records, reviews: reviews7, today: '2026-12-04', maker: 'Omega' });
  assert.equal(seventh.rejected.length, 0);
  assert.equal(seventh.records.length, 276);
  // Batch 8: plain-fetch verification, rendered-browser check, then the fresh every-field independent review (the last review of each row decides).
  const reviews8 = [
    ...reviews7,
    ...readReviews(parseCsv(await readFile(join(dir, 'batch8_verification.csv'), 'utf8')), 'batch8_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch8_browser_verification.csv'), 'utf8')), 'batch8_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch8_independent_review.csv'), 'utf8')), 'batch8_independent_review.csv', '2026-12-04')
  ];
  const eighth = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch8_second_pass_public.csv'), 'utf8')), known, previous: seventh.records, reviews: reviews8, today: '2026-12-04', maker: 'Omega' });
  assert.equal(eighth.rejected.length, 0);
  assert.equal(eighth.records.length, 321);
  // Batch 9: plain-fetch verification, rendered-browser check, then the fresh every-field independent review (the last review of each row decides).
  const reviews9 = [
    ...reviews8,
    ...readReviews(parseCsv(await readFile(join(dir, 'batch9_verification.csv'), 'utf8')), 'batch9_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch9_browser_verification.csv'), 'utf8')), 'batch9_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch9_independent_review.csv'), 'utf8')), 'batch9_independent_review.csv', '2026-12-04')
  ];
  const ninth = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch9_second_pass_public.csv'), 'utf8')), known, previous: eighth.records, reviews: reviews9, today: '2026-12-04', maker: 'Omega' });
  assert.equal(ninth.rejected.length, 0);
  assert.equal(ninth.records.length, 369);
  // Batch 10: plain-fetch verification, rendered-browser check, then the fresh every-field independent review (the last review of each row decides).
  const reviews10 = [
    ...reviews9,
    ...readReviews(parseCsv(await readFile(join(dir, 'batch10_verification.csv'), 'utf8')), 'batch10_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch10_browser_verification.csv'), 'utf8')), 'batch10_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch10_independent_review.csv'), 'utf8')), 'batch10_independent_review.csv', '2026-12-04')
  ];
  const tenth = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch10_second_pass_public.csv'), 'utf8')), known, previous: ninth.records, reviews: reviews10, today: '2026-12-04', maker: 'Omega' });
  assert.equal(tenth.rejected.length, 0);
  assert.equal(tenth.records.length, 417);
  // Batch 11: plain-fetch verification, rendered-browser check, then the fresh every-field independent review (the last review of each row decides).
  const reviews11 = [
    ...reviews10,
    ...readReviews(parseCsv(await readFile(join(dir, 'batch11_verification.csv'), 'utf8')), 'batch11_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch11_browser_verification.csv'), 'utf8')), 'batch11_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch11_independent_review.csv'), 'utf8')), 'batch11_independent_review.csv', '2026-12-04')
  ];
  const eleventh = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch11_second_pass_public.csv'), 'utf8')), known, previous: tenth.records, reviews: reviews11, today: '2026-12-04', maker: 'Omega' });
  assert.equal(eleventh.rejected.length, 0);
  assert.equal(eleventh.records.length, 466);
  // Batch 12: plain-fetch verification, rendered-browser check, then the fresh every-field independent review (the last review of each row decides).
  const reviews12 = [
    ...reviews11,
    ...readReviews(parseCsv(await readFile(join(dir, 'batch12_verification.csv'), 'utf8')), 'batch12_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch12_browser_verification.csv'), 'utf8')), 'batch12_browser_verification.csv', '2026-12-04'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch12_independent_review.csv'), 'utf8')), 'batch12_independent_review.csv', '2026-12-04')
  ];
  const twelfth = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch12_second_pass_public.csv'), 'utf8')), known, previous: eleventh.records, reviews: reviews12, today: '2026-12-04', maker: 'Omega' });
  assert.equal(twelfth.rejected.length, 0);
  assert.equal(twelfth.records.length, 504);
  // Batch 13: the 11 Batch 12 rows whose browser check later returned PASS, settled by a later independent review (last review wins).
  const reviews13 = [
    ...reviews12,
    ...readReviews(parseCsv(await readFile(join(dir, 'batch13_browser_verification.csv'), 'utf8')), 'batch13_browser_verification.csv', '2026-12-05'),
    ...readReviews(parseCsv(await readFile(join(dir, 'batch13_independent_review_settlement.csv'), 'utf8')), 'batch13_independent_review_settlement.csv', '2026-12-05')
  ];
  const thirteenth = ingest({ extracts, verification: parseCsv(await readFile(join(dir, 'batch13_second_pass_public.csv'), 'utf8')), known, previous: twelfth.records, reviews: reviews13, today: '2026-12-05', maker: 'Omega' });
  assert.equal(thirteenth.rejected.length, 0);
  const committed = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(committed.length >= 515);
  assert.equal(thirteenth.records.length, 515);
  assert.deepEqual(thirteenth.records, committed);
  // Feeding the held Batch 8 and Batch 9 rows through the same ingest is refused by their last review (FAIL), whatever the plain-fetch second pass said.
  const heldRow = parseCsv(await readFile(join(dir, 'batch8_second_pass.csv'), 'utf8')).filter(row => (row.source_url || '').endsWith('22058382099007'));
  assert.equal(heldRow.length, 1);
  const heldTry = ingest({ extracts, verification: heldRow, known, previous: [], reviews: reviews10, today: '2026-12-04', maker: 'Omega' });
  assert.equal(heldTry.records.length, 0);
  assert.match(heldTry.rejected[0].reason, /FAIL/);
  const heldRow9 = parseCsv(await readFile(join(dir, 'batch9_second_pass.csv'), 'utf8')).filter(row => (row.source_url || '').endsWith('13115286011001'));
  assert.equal(heldRow9.length, 1);
  const heldTry9 = ingest({ extracts, verification: heldRow9, known, previous: [], reviews: reviews10, today: '2026-12-04', maker: 'Omega' });
  assert.equal(heldTry9.records.length, 0);
  assert.match(heldTry9.rejected[0].reason, /FAIL|unsure/);
  const heldRow10 = parseCsv(await readFile(join(dir, 'batch10_second_pass.csv'), 'utf8')).filter(row => (row.source_url || '').endsWith('13115292060001') || (row.source_url || '').endsWith('13118292060001'));
  assert.equal(heldRow10.length, 2);
  const heldTry10 = ingest({ extracts, verification: heldRow10, known, previous: [], reviews: reviews10, today: '2026-12-04', maker: 'Omega' });
  assert.equal(heldTry10.records.length, 0);
  assert.ok(heldTry10.rejected.every(row => /FAIL|unsure/i.test(row.reason)));
  const heldRow11 = parseCsv(await readFile(join(dir, 'batch11_second_pass.csv'), 'utf8')).filter(row => (row.source_url || '').endsWith('43423402002001'));
  assert.equal(heldRow11.length, 1);
  const heldTry11 = ingest({ extracts, verification: heldRow11, known, previous: [], reviews: reviews11, today: '2026-12-04', maker: 'Omega' });
  assert.equal(heldTry11.records.length, 0);
  assert.match(heldTry11.rejected[0].reason, /FAIL|unsure|fail/);
  const heldRow12 = parseCsv(await readFile(join(dir, 'batch12_second_pass.csv'), 'utf8')).filter(row => (row.source_url || '').endsWith('43410306002001'));
  assert.equal(heldRow12.length, 1);
  const heldTry12 = ingest({ extracts, verification: heldRow12, known, previous: [], reviews: reviews12, today: '2026-12-04', maker: 'Omega' });
  assert.equal(heldTry12.records.length, 0);
  assert.match(heldTry12.rejected[0].reason, /FAIL|unsure|fail/);
  assert.ok(!committed.some(record => record.id === 'omega-43410306002001'));
  assert.ok(!committed.some(record => record.id === 'omega-13115292060001' || record.id === 'omega-13118292060001'));
  assert.ok(!committed.some(record => record.id === 'omega-43423402002001'));
  assert.ok(!committed.some(record => record.id === 'omega-13115286011001'));
  assert.ok(!committed.some(record => record.id === 'omega-14053392199002'));
  assert.ok(committed.some(record => record.id === 'omega-21032422010001'));
  const lastDiver = [...reviews7].reverse().find(review => review.id === 'omega-21032422010001');
  assert.equal(lastDiver.source_file, 'batch5_held_row_second_review_result.csv');
  assert.equal(lastDiver.verdict, 'PASS');
});

test('Omega Batch 1: 48 Speedmaster configurations with printed model names, no bezel, movement, nickname or price, unique and all PASS', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 48);
  const batch1 = records.filter(record => record.human_review.source_file === 'batch1_verification.csv');
  assert.equal(batch1.length, 48);
  const speedmaster = batch1.filter(record => record.collection === 'Speedmaster');
  assert.equal(speedmaster.length, 48);
  const count = name => speedmaster.filter(record => record.model === name).length;
  assert.deepEqual(['Speedmaster Moonwatch Professional', "Speedmaster '57", 'Speedmaster Dark Side of the Moon', 'Speedmaster Calibre 321', 'Speedmaster First OMEGA in Space', 'Speedmaster Anniversary Series'].map(count), [24, 8, 8, 4, 3, 1]);
  assert.deepEqual([...new Set(speedmaster.map(record => record.case_size_mm))].sort((a, b) => a - b), [38.6, 39.7, 40.5, 42, 44.25]);
  assert.ok(speedmaster.every(record => record.maker === 'Omega' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && /^\d{3}\.\d{2}\.\d{2}\.\d{2}\.\d{2}\.\d{3}$/.test(record.reference) && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(speedmaster.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record)));
  assert.ok(speedmaster.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.human_review.source_file === 'batch1_verification.csv'));
  assert.ok(speedmaster.every(record => new URL(record.verification.source_url).hostname === 'www.omegawatches.com' && record.verification.source_url.endsWith('-' + record.product_code)));
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
  assert.equal(new Set(records.map(record => record.product_code)).size, records.length);
  // No collision with the internal (unverified) Omega ids.
  const internal = JSON.parse(await readFile(join(here, 'brands', 'omega.json'), 'utf8'));
  const internalIds = new Set((Array.isArray(internal) ? internal : internal.records ?? internal.watches ?? []).map(record => record.id));
  assert.ok(records.every(record => !internalIds.has(record.id)));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Moonwatch Professional').length, 24);
  assert.equal(found("Speedmaster '57").length, 8);
  assert.equal(found('Dark Side of the Moon').length, 8);
  assert.equal(found('Calibre 321').length, 4);
  assert.equal(found('First OMEGA in Space').length, 3);
  assert.equal(found('Anniversary Series').length, 1);
  // The dotted reference and the compact one find the same single watch.
  assert.deepEqual(found('310.30.42.50.04.001').map(record => record.id), ['omega-31030425004001']);
  assert.deepEqual(found('31030425004001').map(record => record.id), ['omega-31030425004001']);
  assert.equal(found('Zzzz 000000').length, 0);
});

test('Omega records are public only with an explicit PASS, from omegawatches.com, never priced or internal', async () => {
  assert.equal(plan(omegaFile([omega()])).count, 1);
  const verification = omega().verification;
  const refused = [
    [omega({ human_review: undefined }), /human review is required/],
    [omega({ human_review: { ...omega().human_review, verdict: 'UNSURE' } }), /PASS/],
    [omega({ human_review: { ...omega().human_review, verdict: 'FAIL' } }), /PASS/],
    [omega({ human_review: { ...omega().human_review, verdict: '' } }), /PASS/],
    [omega({ human_review: { ...omega().human_review, status: 'unreviewed' } }), /reviewed/],
    [omega({ verification: { ...verification, status: 'unverified' } }), /Only verified records/],
    [omega({ verification: { ...verification, source_url: 'https://www.rolex.com/en-us/watches/submariner/m124060-0001' } }), /not an official maker page/],
    [omega({ verification: { ...verification, source_url: 'https://www.omegawatches.com.evil.example/x' } }), /not an official maker page/],
    [omega({ verification: { ...verification, source_url: 'http://www.omegawatches.com/x' } }), /not an official maker page/],
    [omega({ price: { amount_minor: 1 } }), /not allowed|Price/],
    [omega({ msrp: 100 }), /not allowed|Price/],
    [omega({ dial: 'Black $9,500' }), /Price text/],
    [omega({ dial: 'retail price 9,000 USD' }), /Price text/]
  ];
  for (const [record, reason] of refused) assert.throws(() => plan(omegaFile([record])), reason, JSON.stringify(record).slice(0, 140));
  // A Rolex address inside an Omega file, and an Omega address inside a Rolex file, are both refused.
  assert.throws(() => plan(file([good({ verification: { ...good().verification, source_url: omega().verification.source_url } })])), /not an official maker page/);
  assert.throws(() => plan(omegaFile([omega(), omega()])), /Duplicate ID/);
  // Public Omega records carry only the public fields.
  const out = plan(omegaFile([omega()])).outputs.find(item => /omega-1\.json$/.test(item.path)).object;
  assert.deepEqual(Object.keys(out[0]).filter(key => !PUBLIC_FIELDS.includes(key)), []);
  assert.doesNotMatch(JSON.stringify(out), INTERNAL);
});

test('Omega ingestion holds anything that is not an explicit PASS, and refuses addresses or references that do not match', async () => {
  const extract = { collection: 'Speedmaster', model: 'Speedmaster Moonwatch Professional', reference: '310.30.42.50.04.001', dial: 'Black', bezel: '', bracelet: 'Steel', case_size_mm: '42', metal: 'Steel',
    source_url: omegaUrl(OMEGA_SLUG, '31030425004001'), extracted_on: '2026-12-03' };
  const pass2 = (over = {}) => ({ collection: 'Speedmaster', source_url: extract.source_url, reference_page: extract.reference, model_page: extract.model, dial_page: 'Black', bezel_page: '', bracelet_page: 'Steel',
    case_size_page: '42 mm', metal_page: 'Steel', reference_csv_match: 'yes', dial_match: 'yes', bezel_match: 'yes', bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes', overall: 'match',
    notes: '', checked_on: '2026-12-03', checker: 'hands-on page-by-page read', ...over });
  const review = verdict => [{ id: idFor(extract.source_url), verdict, model_official: '', source_file: 'r.csv', reviewed_on: '2026-12-03' }];
  const run = (extracts, verification, reviews) => ingest({ extracts, verification, reviews, today: '2026-12-03', maker: 'Omega' });
  // With no review files at all nothing carries a review marker, and the public build refuses it.
  const unmarked = run([extract], [pass2()], undefined);
  assert.equal(unmarked.records.every(record => !record.human_review), true);
  assert.throws(() => plan(omegaFile(unmarked.records)), /human review is required/);
  assert.equal(run([extract], [pass2()], []).records.length, 0);
  assert.equal(run([extract], [pass2()], [{ ...review('PASS')[0], id: 'omega-99999999999999' }]).records.length, 0);
  for (const verdict of ['UNSURE', 'FAIL', '', 'MAYBE']) assert.equal(run([extract], [pass2()], review(verdict)).records.length, 0, verdict);
  const kept = run([extract], [pass2()], review('PASS'));
  assert.equal(kept.records.length, 1);
  assert.equal(kept.records[0].id, 'omega-31030425004001');
  assert.equal(kept.records[0].product_code, '31030425004001');
  assert.equal(kept.records[0].maker, 'Omega');
  assert.equal(kept.records[0].bezel, undefined);
  // A reference that differs from the address, and an address from the wrong maker, are refused even with a PASS.
  const wrongReference = { ...extract, reference: '310.30.42.50.04.002' };
  assert.equal(run([wrongReference], [pass2({ reference_page: wrongReference.reference })], review('PASS')).records.length, 0);
  const rolexAddress = { ...extract, source_url: 'https://www.rolex.com/en-us/watches/submariner/m124060-0001' };
  assert.equal(run([rolexAddress], [pass2({ source_url: rolexAddress.source_url })], review('PASS')).records.length, 0);
});

test('a printed Omega heading line is never read as the model name; a plain model name still is', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omega-review-'));
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(dir, 'a.csv'), 'id,result,printed_model_verbatim\nomega-1,PASS,NEW / SPEEDMASTER / MOONWATCH PROFESSIONAL / 42 mm\nomega-2,PASS,Speedmaster Calibre 321\n');
  const reviews = readReviews(parseCsv(await readFile(join(dir, 'a.csv'), 'utf8')), 'a.csv', '2026-12-03');
  assert.equal(reviews[0].model_official, '');
  assert.equal(reviews[1].model_official, 'Speedmaster Calibre 321');
});

test('the public index lists brands alphabetically, Omega before Rolex', async () => {
  const index = JSON.parse(await readFile(join(repo, 'watch-search', 'data', 'index.json'), 'utf8'));
  const names = index.brands.map(brand => brand.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
  assert.ok(names.indexOf('Omega') >= 0 && names.indexOf('Omega') < names.indexOf('Rolex'));
  assert.equal(index.count, index.brands.reduce((sum, brand) => sum + brand.count, 0));
});

test('every Omega reference matches exactly with or without dots, in any case or spacing, and never by a partial number', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records.map(publicRecord);
  assert.ok(records.length >= 48);
  for (const record of records) {
    const compact = record.reference.replaceAll('.', '');
    const forms = [record.reference, compact, record.reference.toLowerCase(), record.reference.replaceAll('.', ' '), record.reference.replaceAll('.', '-'), ' ' + compact + ' ', record.product_code];
    for (const form of forms) assert.deepEqual(search(records, form).map(item => item.id), [record.id], form);
    // A shorter or altered number is not the reference.
    for (const form of [compact.slice(0, -1), record.reference.slice(0, -1), record.reference.slice(0, -4), compact.slice(1), compact + '0']) {
      assert.ok(!search(records, form).some(item => item.id === record.id), form);
    }
  }
});

test('manufacturer identification rejects unsupported domains, look-alikes and unsupported makers', () => {
  const path = '/en-us/watch-omega-' + OMEGA_SLUG + '-31030425004001';
  const unsupported = [
    'https://omegawatches.com' + path, 'https://shop.omegawatches.com' + path, 'https://www.omegawatches.com.evil.example' + path, 'https://www.omegawatches.co' + path,
    'https://www.omega.com' + path, 'https://www.omegawatches.com@evil.example' + path, 'https://evil.example/www.omegawatches.com' + path,
    'https://www.timepiecepedia.com' + path, 'https://www.chrono24.com' + path, 'https://www.rolex.com' + path, 'https://www.cartier.com' + path,
    'http://www.omegawatches.com' + path, 'https://www.omegawatches.com:8443' + path, 'https://user:pw@www.omegawatches.com' + path,
    'https://www.omegawatches.com' + path + '?utm=1', 'https://www.omegawatches.com' + path + '#top', 'ftp://www.omegawatches.com' + path, 'not a url', ''];
  for (const url of unsupported) {
    assert.throws(() => assertVerified(omega({ verification: { ...omega().verification, source_url: url } })), /official maker page|maker address|source_url/i, url);
  }
  assert.doesNotThrow(() => assertVerified(omega()));
  // A Rolex address in a Rolex record is fine, and the same host in an Omega record is not.
  assert.doesNotThrow(() => assertVerified(good()));
  assert.throws(() => assertVerified(omega({ verification: { ...omega().verification, source_url: good().verification.source_url } })), /official maker page/);
  // A maker with no allowlist entry (even with its own domain) is refused.
  assert.throws(() => assertVerified(omega({ maker: 'Panerai', id: 'panerai-1', verification: { ...omega().verification, source_url: 'https://www.panerai.com/us/en/x' } })), /official maker page|maker/i);
  // Ingestion also refuses an unsupported domain for either maker.
  const row = { collection: 'Speedmaster', model: 'Speedmaster Moonwatch Professional', reference: '310.30.42.50.04.001', dial: 'Black', bracelet: 'Steel', case_size_mm: '42', metal: 'Steel', extracted_on: '2026-12-03' };
  const second = url => ({ collection: 'Speedmaster', source_url: url, reference_page: row.reference, model_page: row.model, dial_page: 'Black', bracelet_page: 'Steel', case_size_page: '42 mm', metal_page: 'Steel', reference_csv_match: 'yes', dial_match: 'yes',
    bezel_match: 'yes', bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes', overall: 'match', checked_on: '2026-12-03', checker: 'x', _line: 2 });
  for (const url of ['https://www.omegawatches.com.evil.example' + path, 'https://www.chrono24.com' + path, 'https://omegawatches.com' + path]) {
    for (const maker of ['Omega', 'Rolex']) {
      const reviews = [{ id: idFor(url), verdict: 'PASS', model_official: '', source_file: 'r.csv', reviewed_on: '2026-12-03' }];
      assert.equal(ingest({ extracts: [{ ...row, source_url: url }], verification: [second(url)], reviews, today: '2026-12-03', maker }).records.length, 0, maker + ' ' + url);
    }
  }
});

test('all configurations in the committed verified files and the public data have unique ids, addresses and product codes', async () => {
  const verified = (await readVerified()).flatMap(({ data }) => data.records);
  const index = JSON.parse(await readFile(join(repo, 'watch-search', 'data', 'index.json'), 'utf8'));
  const shown = [];
  for (const brand of index.brands) for (const name of brand.files) shown.push(...JSON.parse(await readFile(join(repo, 'watch-search', 'data', name), 'utf8')));
  assert.equal(shown.length, index.count);
  assert.equal(verified.length, shown.length);
  assert.ok(shown.length >= 653);
  assert.equal(new Set(shown.map(record => record.id)).size, shown.length);
  assert.equal(new Set(shown.map(record => record.source_url)).size, shown.length);
  assert.equal(new Set(verified.map(record => record.id)).size, verified.length);
  // Product codes are unique within a maker (Rolex M-codes and Omega compact references can never meet).
  for (const maker of ['Omega', 'Rolex']) {
    const own = shown.filter(record => record.maker === maker);
    assert.ok(own.length > 0);
    assert.equal(new Set(own.map(record => record.product_code)).size, own.length, maker);
  }
  assert.ok(shown.every(record => record.id.startsWith(record.maker.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-')));
});

test('Omega Batch 2: 25 PASS configurations are public with printed model names; the FAIL Observatory stays held after the corrected review also recorded FAIL', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 73);
  const batch2 = records.filter(record => record.human_review.source_file === 'batch2_verification.csv' || record.human_review.source_file === 'batch2_second_review_sample_result.csv');
  assert.equal(batch2.length, 25);
  assert.equal(batch2.filter(record => record.human_review.source_file === 'batch2_verification.csv').length, 22);
  assert.equal(batch2.filter(record => record.human_review.source_file === 'batch2_second_review_sample_result.csv').length, 3);
  assert.ok(batch2.filter(record => record.human_review.source_file === 'batch2_second_review_sample_result.csv').every(record => record.human_review.verdict === 'PASS'));
  const count = name => batch2.filter(record => record.model === name).length;
  assert.deepEqual(['Speedmaster 38', 'Constellation Observatory', 'De Ville Ladymatic', 'De Ville Tourbillon'].map(count), [11, 8, 4, 2]);
  assert.deepEqual([...new Set(batch2.map(record => record.case_size_mm))].sort((a, b) => a - b), [34, 38, 39.4, 43]);
  assert.ok(batch2.every(record => record.maker === 'Omega' && record.collection && record.model && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch2.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record)));
  assert.ok(batch2.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS'));
  assert.ok(batch2.every(record => new URL(record.verification.source_url).hostname === 'www.omegawatches.com'));
  assert.ok(!records.some(record => record.id === 'omega-14053392199002'));
  assert.ok(!records.some(record => record.model === 'Constellation Observatory' && record.dial === 'Pink'));
  // The two Tourbillon pages print "Numbered Edition"; it is kept internal because the public record has no nickname field.
  assert.ok(records.filter(record => record.model === 'De Ville Tourbillon').every(record => !('nickname' in record)));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Speedmaster 38').length, 11);
  assert.equal(found('Constellation Observatory').length, 8);
  assert.equal(found('Ladymatic').length, 4);
  assert.equal(found('Tourbillon').length, 2);
  assert.deepEqual(found('324.30.38.50.01.002').map(record => record.id), ['omega-32430385001002']);
  assert.deepEqual(found('32430385001002').map(record => record.id), ['omega-32430385001002']);
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.equal(found('14053392199002').length, 0);
  assert.equal(found('Numbered Edition').length, 0);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
});

test('a dial correction is applied only after an explicit PASS; a FAIL or a mismatch without dial_official stays held, and the public build refuses the row until then', () => {
  const url = 'https://www.omegawatches.com/en-us/watch-omega-constellation-observatory-co-axial-master-chronometer-39-4-mm-14053392199002';
  const extract = { collection: 'Constellation', model: 'Constellation Observatory', reference: '140.53.39.21.99.002', dial: 'Pink', bezel: '', bracelet: 'Alligator', case_size_mm: '39.4', metal: 'Sedna™ gold', source_url: url, extracted_on: '2026-12-03' };
  const second = (over = {}) => ({ collection: 'Constellation', source_url: url, reference_page: extract.reference, model_page: extract.model, dial_page: 'Sedna™ gold', bezel_page: '', bracelet_page: 'Alligator',
    case_size_page: '39.4 mm', metal_page: 'Sedna™ gold', reference_csv_match: 'yes', dial_match: 'no', bezel_match: 'yes', bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes', overall: 'mismatch',
    checked_on: '2026-12-03', checker: 'hands-on page-by-page read', _line: 19, ...over });
  const review = (verdict, extra = {}) => [{ id: 'omega-14053392199002', verdict, model_official: '', source_file: 'batch2_verification.csv', reviewed_on: '2026-12-03', ...extra }];
  const run = (verification, reviews) => ingest({ extracts: [extract], verification, reviews, today: '2026-12-03', maker: 'Omega' });
  // The current files: second-pass mismatch and a FAIL review. Held. The extract dial is not published.
  assert.equal(run([second()], review('FAIL')).records.length, 0);
  assert.equal(run([second()], review('FAIL')).rejected.length, 1);
  // A PASS without the official dial still cannot ignore the mismatch.
  assert.equal(run([second()], review('PASS')).records.length, 0);
  // Only an explicit PASS that names the official page dial may proceed, and the published dial is that wording, not the extract.
  const corrected = run([second()], review('PASS', { source_file: 'batch2_corrected_review_result.csv', dial_official: 'Sedna™ gold' }));
  assert.equal(corrected.records.length, 1);
  assert.equal(corrected.records[0].id, 'omega-14053392199002');
  assert.equal(corrected.records[0].dial, 'Sedna™ gold');
  assert.notEqual(corrected.records[0].dial, 'Pink');
  assert.equal(corrected.records[0].human_review.verdict, 'PASS');
  // A mismatch on another field is still held, even with a PASS and dial_official.
  assert.equal(run([second({ metal_match: 'no' })], review('PASS', { dial_official: 'Sedna™ gold' })).records.length, 0);
  // The public build refuses the row with the corrected dial until the review is an explicit PASS (FAIL, UNSURE, missing).
  const ready = { ...omega(), id: 'omega-14053392199002', collection: 'Constellation', model: 'Constellation Observatory', reference: '140.53.39.21.99.002', product_code: '14053392199002', dial: 'Sedna™ gold', bracelet: 'Alligator', metal: 'Sedna™ gold', case_size_mm: 39.4,
    verification: { status: 'verified', source_url: url, extracted_on: '2026-12-03', checked_on: '2026-12-03', checker: 'hands-on page-by-page read' },
    human_review: { status: 'reviewed', verdict: 'PASS', source_file: 'batch2_corrected_review_result.csv', reviewed_on: '2026-12-03' } };
  assert.equal(plan(omegaFile([ready])).count, 1);
  assert.throws(() => plan(omegaFile([{ ...ready, human_review: { ...ready.human_review, verdict: 'FAIL' } }])), /PASS/);
  assert.throws(() => plan(omegaFile([{ ...ready, human_review: { ...ready.human_review, verdict: 'UNSURE' } }])), /PASS/);
  assert.throws(() => plan(omegaFile([{ ...ready, human_review: undefined }])), /human review is required/);
});

test('the corrected-review result is an explicit FAIL, so the disputed Observatory cannot become public, even if the second pass is later marked as a match', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch2_corrected_result.csv', 'batch2_second_review_sample_result.csv'];
  if (needs(t, 'Omega Batch 2 corrected and sample result files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const rows = readReviews(parseCsv(await readFile(join(dir, 'batch2_corrected_result.csv'), 'utf8')), 'batch2_corrected_result.csv', '2026-12-03');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'omega-14053392199002');
  assert.equal(rows[0].verdict, 'FAIL');
  const sample = readReviews(parseCsv(await readFile(join(dir, 'batch2_second_review_sample_result.csv'), 'utf8')), 'batch2_second_review_sample_result.csv', '2026-12-03');
  assert.deepEqual(sample.map(row => [row.id, row.verdict]), [
    ['omega-32430385001002', 'PASS'], ['omega-52953432201001', 'PASS'], ['omega-14013392102001', 'PASS']
  ]);
  const url = 'https://www.omegawatches.com/en-us/watch-omega-constellation-observatory-co-axial-master-chronometer-39-4-mm-14053392199002';
  const extract = { collection: 'Constellation', model: 'Constellation Observatory', reference: '140.53.39.21.99.002', dial: 'Pink', bezel: '', bracelet: 'Alligator', case_size_mm: '39.4', metal: 'Sedna™ gold', source_url: url, extracted_on: '2026-12-03' };
  const matched = { collection: 'Constellation', source_url: url, reference_page: extract.reference, model_page: extract.model, dial_page: 'Pink', bezel_page: '', bracelet_page: 'Alligator',
    case_size_page: '39.4 mm', metal_page: 'Sedna™ gold', reference_csv_match: 'yes', dial_match: 'yes', bezel_match: 'yes', bracelet_match: 'yes', size_match: 'yes', metal_match: 'yes', overall: 'match',
    checked_on: '2026-12-03', checker: 'hands-on page-by-page read', _line: 19 };
  // Both observations are kept in the internal files; neither dial is published. A FAIL on the corrected review holds the row even if the second pass is treated as a match.
  const held = ingest({ extracts: [extract], verification: [matched], reviews: rows, today: '2026-12-03', maker: 'Omega' });
  assert.equal(held.records.length, 0);
  assert.match(held.rejected[0].reason, /FAIL/);
  const publicAttempt = { ...omega(), id: 'omega-14053392199002', collection: 'Constellation', model: 'Constellation Observatory', reference: '140.53.39.21.99.002', product_code: '14053392199002', dial: 'Pink', bracelet: 'Alligator', metal: 'Sedna™ gold', case_size_mm: 39.4,
    verification: { status: 'verified', source_url: url, extracted_on: '2026-12-03', checked_on: '2026-12-03', checker: 'hands-on page-by-page read' },
    human_review: { status: 'reviewed', verdict: 'FAIL', source_file: 'batch2_corrected_result.csv', reviewed_on: '2026-12-03' } };
  assert.throws(() => plan(omegaFile([publicAttempt])), /PASS/);
  const sedna = { ...publicAttempt, dial: 'Sedna™ gold', human_review: { ...publicAttempt.human_review, verdict: 'FAIL' } };
  assert.throws(() => plan(omegaFile([sedna])), /PASS/);
});

test('a Batch 3 sample-result file that uses verdict, field reads and note is read without changing any verdict', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  if (needs(t, 'Omega Batch 3 second-review sample result', ['batch3_second_review_sample_result.csv'].filter(name => !existsSync(join(dir, name))))) return;
  const text = await readFile(join(dir, 'batch3_second_review_sample_result.csv'), 'utf8');
  const rows = parseCsv(text);
  assert.deepEqual(Object.keys(rows[0]).filter(key => key !== '_line'), ['id', 'reference', 'field reads', 'verdict', 'note']);
  assert.ok(!('result' in rows[0]) && !('printed_model_verbatim' in rows[0]));
  const reviews = readReviews(rows, 'batch3_second_review_sample_result.csv', '2026-12-03');
  assert.deepEqual(reviews.map(row => [row.id, row.verdict]), [
    ['omega-21732422101001', 'PASS'], ['omega-21530462103001', 'PASS'], ['omega-21530462103002', 'PASS']
  ]);
  assert.ok(reviews.every(row => row.model_official === '' && row.source_file === 'batch3_second_review_sample_result.csv'));
  // The file's own verdict column is what is stored; nothing is rewritten.
  assert.deepEqual(reviews.map(row => row.verdict), rows.map(row => row.verdict.trim().toUpperCase()));
});

test('Omega Batch 3: 17 Seamaster Planet Ocean configurations are public with printed model names; nicknames stay internal; the held Observatory stays excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 90);
  const batch3 = records.filter(record => record.human_review.source_file === 'batch3_verification.csv' || record.human_review.source_file === 'batch3_second_review_sample_result.csv');
  assert.equal(batch3.length, 17);
  assert.equal(batch3.filter(record => record.human_review.source_file === 'batch3_verification.csv').length, 14);
  assert.equal(batch3.filter(record => record.human_review.source_file === 'batch3_second_review_sample_result.csv').length, 3);
  const count = name => batch3.filter(record => record.model === name).length;
  assert.deepEqual(['Seamaster Planet Ocean 600M', 'Seamaster Planet Ocean 6000M'].map(count), [9, 8]);
  assert.deepEqual([...new Set(batch3.map(record => record.case_size_mm))].sort((a, b) => a - b), [42, 45.5]);
  assert.equal(batch3.filter(record => record.model === 'Seamaster Planet Ocean 600M' && record.case_size_mm === 42).length, 7);
  assert.ok(batch3.every(record => record.maker === 'Omega' && record.collection === 'Seamaster' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch3.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record)));
  assert.ok(batch3.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS'));
  assert.ok(batch3.every(record => new URL(record.verification.source_url).hostname === 'www.omegawatches.com'));
  assert.ok(!records.some(record => record.id === 'omega-14053392199002'));
  const found = query => search(records.map(publicRecord), query);
  assert.ok(found('Planet Ocean 600M').length >= 9);
  assert.equal(found('Planet Ocean 6000M').length, 8);
  assert.deepEqual(found('217.32.42.21.01.001').map(record => record.id), ['omega-21732422101001']);
  assert.deepEqual(found('21732422101001').map(record => record.id), ['omega-21732422101001']);
  assert.equal(found('Ultra Deep').length, 0);
  assert.equal(found('Ultra Deep Summer Blue').length, 0);
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.equal(found('14053392199002').length, 0);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
});

test('Omega Batch 4 is public only where both the plain-fetch and the rendered-browser verifications are an explicit PASS', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch4_verification.csv', 'batch4_browser_verification.csv', 'batch4_second_review_sample_result.csv', 'batch4_to_verify.csv'];
  if (needs(t, 'Omega Batch 4 verification and sample result files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch4_verification.csv'), 'utf8')), 'batch4_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch4_browser_verification.csv'), 'utf8')), 'batch4_browser_verification.csv', '2026-12-04');
  const sample = readReviews(parseCsv(await readFile(join(dir, 'batch4_second_review_sample_result.csv'), 'utf8')), 'batch4_second_review_sample_result.csv', '2026-12-04');
  assert.equal(plain.length, 48);
  assert.equal(browser.length, 48);
  assert.equal(sample.length, 12);
  assert.ok(plain.every(row => row.verdict === 'PASS') && browser.every(row => row.verdict === 'PASS') && sample.every(row => row.verdict === 'PASS'));
  const plainIds = new Set(plain.map(row => row.id));
  const browserIds = new Set(browser.map(row => row.id));
  assert.deepEqual([...plainIds].sort(), [...browserIds].sort());
  assert.ok([...new Set(sample.map(row => row.id))].every(id => plainIds.has(id)));
  // The browser file uses a verdict column, not result; the value is stored as written.
  const rawBrowser = parseCsv(await readFile(join(dir, 'batch4_browser_verification.csv'), 'utf8'));
  assert.ok(rawBrowser.every(row => 'verdict' in row && !('result' in row)));
  assert.deepEqual(browser.map(row => row.verdict), rawBrowser.map(row => row.verdict.trim().toUpperCase()));
  const bothPass = new Set([...plainIds].filter(id => plain.find(row => row.id === id).verdict === 'PASS' && browser.find(row => row.id === id).verdict === 'PASS'));
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const batch4 = records.filter(record => record.human_review.source_file.startsWith('batch4_'));
  assert.equal(batch4.length, 48);
  assert.ok(batch4.every(record => bothPass.has(record.id) && record.human_review.verdict === 'PASS'));
  assert.ok(!records.some(record => record.id === 'omega-14053392199002'));
});

test('Omega Batch 4: 48 Seamaster Diver 300M and Aqua Terra 150M configurations are public with printed model names; nicknames stay internal; the held Observatory stays excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 138);
  const batch4 = records.filter(record => record.human_review.source_file === 'batch4_verification.csv' || record.human_review.source_file === 'batch4_browser_verification.csv' || record.human_review.source_file === 'batch4_second_review_sample_result.csv');
  assert.equal(batch4.length, 48);
  assert.equal(batch4.filter(record => record.human_review.source_file === 'batch4_browser_verification.csv').length, 36);
  assert.equal(batch4.filter(record => record.human_review.source_file === 'batch4_second_review_sample_result.csv').length, 12);
  const count = name => batch4.filter(record => record.model === name).length;
  assert.deepEqual(['Seamaster Diver 300M', 'Seamaster Aqua Terra 150M'].map(count), [26, 22]);
  assert.deepEqual([...new Set(batch4.map(record => record.case_size_mm))].sort((a, b) => a - b), [30, 41, 42, 43.5, 44]);
  assert.equal(batch4.filter(record => record.model === 'Seamaster Aqua Terra 150M' && record.case_size_mm === 30).length, 17);
  assert.equal(batch4.filter(record => record.model === 'Seamaster Aqua Terra 150M' && record.case_size_mm === 41).length, 5);
  assert.equal(batch4.filter(record => record.model === 'Seamaster Diver 300M' && record.case_size_mm === 42).length, 13);
  assert.ok(batch4.every(record => record.maker === 'Omega' && record.collection === 'Seamaster' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch4.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch4.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  assert.ok(batch4.every(record => new URL(record.verification.source_url).hostname === 'www.omegawatches.com'));
  assert.ok(!records.some(record => record.id === 'omega-14053392199002'));
  const found = query => search(records.map(publicRecord), query);
  assert.ok(found('Diver 300M').length >= 44);
  assert.ok(found('Aqua Terra 150M').length >= 56);
  assert.deepEqual(found('210.30.42.20.03.004').map(record => record.id), ['omega-21030422003004']);
  assert.deepEqual(found('21030422003004').map(record => record.id), ['omega-21030422003004']);
  for (const name of ['James Bond Edition', 'Spectre Edition', '007 First Light', '007 Edition', 'James Bond 60th anniversary', 'James Bond Limited Edition Set', 'Spectre Limited Edition Set', "America's Cup", 'Milano Cortina 2026', 'Paris 2024', 'Ultra Deep', 'Ultra Deep Summer Blue', 'Summer Blue']) {
    assert.equal(found(name).length, 0, name);
  }
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.equal(found('14053392199002').length, 0);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
});

test('Omega Batch 5 is public only where both the plain-fetch and the rendered-browser verifications are an explicit PASS; the page-load UNSURE is held', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch5_verification.csv', 'batch5_browser_verification.csv', 'batch5_second_review_sample_result.csv', 'batch5_to_verify.csv'];
  if (needs(t, 'Omega Batch 5 verification and sample result files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch5_verification.csv'), 'utf8')), 'batch5_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch5_browser_verification.csv'), 'utf8')), 'batch5_browser_verification.csv', '2026-12-04');
  const sample = readReviews(parseCsv(await readFile(join(dir, 'batch5_second_review_sample_result.csv'), 'utf8')), 'batch5_second_review_sample_result.csv', '2026-12-04');
  assert.equal(plain.length, 50);
  assert.ok(plain.every(review => review.verdict === 'PASS'));
  assert.equal(browser.length, 50);
  assert.equal(browser.filter(review => review.verdict === 'PASS').length, 50);
  assert.equal(browser.filter(review => review.id === 'omega-21032422010001').map(review => review.verdict).join(), 'PASS');
  assert.equal(sample.length, 13);
  assert.ok(sample.every(review => review.verdict === 'PASS'));
  assert.ok(!sample.some(review => review.id === 'omega-21032422010001'));
  const plainPass = new Set(plain.filter(review => review.verdict === 'PASS').map(review => review.id));
  const browserPass = new Set(browser.filter(review => review.verdict === 'PASS').map(review => review.id));
  const dual = [...plainPass].filter(id => browserPass.has(id));
  assert.equal(dual.length, 50);
  assert.ok(dual.includes('omega-21032422010001'));
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  assert.ok(dual.filter(id => id !== 'omega-21032422010001').every(id => publicIds.has(id)));
  // The browser file was later updated to PASS, but a subsequent pending-recheck review keeps this id excluded until a dedicated approval.
  assert.ok(publicIds.has('omega-21032422010001'));
  assert.ok(!publicIds.has('omega-14053392199002'));
});

test('Omega Batch 5: 49 Seamaster Aqua Terra 150M and Diver 300M configurations are public with printed model names; Summer Blue stays internal; the Observatory stays excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const batch5 = records.filter(record => record.human_review.source_file === 'batch5_verification.csv' || record.human_review.source_file === 'batch5_browser_verification.csv' || record.human_review.source_file === 'batch5_second_review_sample_result.csv');
  assert.equal(batch5.length, 49);
  assert.equal(batch5.filter(record => record.human_review.source_file === 'batch5_browser_verification.csv').length, 36);
  assert.equal(batch5.filter(record => record.human_review.source_file === 'batch5_second_review_sample_result.csv').length, 13);
  assert.equal(batch5.filter(record => record.human_review.source_file === 'batch5_verification.csv').length, 0);
  assert.equal(batch5.filter(record => record.model === 'Seamaster Aqua Terra 150M').length, 32);
  assert.equal(batch5.filter(record => record.model === 'Seamaster Diver 300M').length, 17);
  assert.equal(batch5.filter(record => record.model === 'Seamaster Aqua Terra 150M' && record.case_size_mm === 41).length, 24);
  assert.equal(batch5.filter(record => record.model === 'Seamaster Aqua Terra 150M' && record.case_size_mm === 43).length, 8);
  assert.equal(batch5.filter(record => record.model === 'Seamaster Diver 300M' && record.case_size_mm === 42).length, 17);
  assert.ok(batch5.every(record => record.maker === 'Omega' && record.collection === 'Seamaster' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch5.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch5.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  assert.ok(batch5.every(record => new URL(record.verification.source_url).hostname === 'www.omegawatches.com'));
  assert.ok(!records.some(record => record.id === 'omega-14053392199002'));
  assert.ok(!batch5.some(record => record.id === 'omega-21032422010001'));
  const found = query => search(records.map(publicRecord), query);
  assert.ok(found('Diver 300M').length >= 44);
  assert.ok(found('Aqua Terra 150M').length >= 56);
  assert.deepEqual(found('220.10.41.21.01.002').map(record => record.id), ['omega-22010412101002']);
  assert.deepEqual(found('22010412101002').map(record => record.id), ['omega-22010412101002']);
  assert.deepEqual(found('210.30.42.20.01.001').map(record => record.id), ['omega-21030422001001']);
  assert.deepEqual(found('21030422001001').map(record => record.id), ['omega-21030422001001']);
  for (const name of ['Summer Blue', 'James Bond Edition', 'Ultra Deep']) {
    assert.equal(found(name).length, 0, name);
  }
  assert.deepEqual(found('210.32.42.20.10.001').map(record => record.id), ['omega-21032422010001']);
  assert.deepEqual(found('21032422010001').map(record => record.id), ['omega-21032422010001']);
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
});

test('official case_size_mm accepts a single millimetre number or the maker printed two-dimension size, and nothing else', () => {
  assert.equal(officialCaseSize(41), true);
  assert.equal(officialCaseSize(46.75), true);
  assert.equal(officialCaseSize('55 x 45'), true);
  assert.equal(officialCaseSize('55 x 45 mm'), false);
  assert.equal(officialCaseSize(NaN), false);
  assert.equal(officialCaseSize(8), false);
  assert.equal(officialCaseSize(80), false);
  assert.equal(officialCaseSize('55'), false);
});

test('Omega Batch 6 is public only where both the plain-fetch and the rendered-browser verifications are an explicit PASS; the Observatory stays excluded', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch6_verification.csv', 'batch6_browser_verification.csv', 'batch6_second_review_sample_result.csv', 'batch6_to_verify.csv'];
  if (needs(t, 'Omega Batch 6 verification and sample result files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch6_verification.csv'), 'utf8')), 'batch6_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch6_browser_verification.csv'), 'utf8')), 'batch6_browser_verification.csv', '2026-12-04');
  const sample = readReviews(parseCsv(await readFile(join(dir, 'batch6_second_review_sample_result.csv'), 'utf8')), 'batch6_second_review_sample_result.csv', '2026-12-04');
  assert.equal(plain.length, 47);
  assert.ok(plain.every(review => review.verdict === 'PASS'));
  assert.equal(browser.length, 47);
  assert.ok(browser.every(review => review.verdict === 'PASS'));
  assert.equal(sample.length, 16);
  assert.ok(sample.every(review => review.verdict === 'PASS'));
  const plainPass = new Set(plain.map(review => review.id));
  const browserPass = new Set(browser.map(review => review.id));
  const dual = [...plainPass].filter(id => browserPass.has(id));
  assert.equal(dual.length, 47);
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  assert.ok(dual.every(id => publicIds.has(id)));
  assert.ok(publicIds.has('omega-21032422010001'));
  assert.ok(!publicIds.has('omega-14053392199002'));
});

test('Omega Batch 6: 47 official-name configurations are public; Summer Blue, Milano Cortina 2026 and America\'s Cup stay internal; Ploprof size is 55 x 45 as printed; the Observatory stays excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const batch6 = records.filter(record => record.human_review.source_file === 'batch6_verification.csv' || record.human_review.source_file === 'batch6_browser_verification.csv' || record.human_review.source_file === 'batch6_second_review_sample_result.csv');
  assert.equal(batch6.length, 47);
  assert.equal(batch6.filter(record => record.human_review.source_file === 'batch6_browser_verification.csv').length, 31);
  assert.equal(batch6.filter(record => record.human_review.source_file === 'batch6_second_review_sample_result.csv').length, 16);
  assert.equal(batch6.filter(record => record.human_review.source_file === 'batch6_verification.csv').length, 0);
  const count = name => batch6.filter(record => record.model === name).length;
  assert.deepEqual(['Seamaster Aqua Terra Shades', 'Seamaster 300', 'Constellation', 'Seamaster Railmaster', 'Seamaster Aqua Terra 150M', 'Seamaster Olympic Official Timekeeper', 'Seamaster 37 mm', 'Seamaster Ploprof 1200M', 'Seamaster Boutique Editions', 'Seamaster Regatta'].map(count), [22, 8, 5, 4, 2, 2, 1, 1, 1, 1]);
  assert.equal(batch6.filter(record => record.model === 'Seamaster Aqua Terra Shades' && record.case_size_mm === 38).length, 13);
  assert.equal(batch6.filter(record => record.model === 'Seamaster Aqua Terra Shades' && record.case_size_mm === 34).length, 9);
  const ploprof = batch6.find(record => record.id === 'omega-22732552103001');
  assert.equal(ploprof.model, 'Seamaster Ploprof 1200M');
  assert.equal(ploprof.case_size_mm, '55 x 45');
  assert.equal(publicRecord(ploprof).case_size_mm, '55 x 45');
  assert.ok(!('bezel' in ploprof) && !('nickname' in ploprof));
  assert.ok(batch6.every(record => record.maker === 'Omega' && (record.collection === 'Seamaster' || record.collection === 'Constellation') && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch6.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch6.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  assert.ok(!records.some(record => record.id === 'omega-14053392199002'));
  const found = query => search(records.map(publicRecord), query);
  assert.ok(found('Aqua Terra Shades').length >= 22);
  assert.ok(found('Aqua Terra 150M').length >= 56);
  assert.equal(found('Seamaster 300').length, 8);
  assert.equal(found('Railmaster').length, 4);
  assert.equal(found('Ploprof 1200M').length, 1);
  assert.ok(found('Constellation').length >= 28);
  assert.deepEqual(found('220.10.38.20.13.003').map(record => record.id), ['omega-22010382013003']);
  assert.deepEqual(found('22010382013003').map(record => record.id), ['omega-22010382013003']);
  assert.deepEqual(found('227.32.55.21.03.001').map(record => record.id), ['omega-22732552103001']);
  for (const name of ['Summer Blue', 'Milano Cortina 2026', "America's Cup", 'James Bond Edition']) {
    assert.equal(found(name).length, 0, name);
  }
  assert.deepEqual(found('210.32.42.20.10.001').map(record => record.id), ['omega-21032422010001']);
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
});

test('Omega Batch 7 is public only where both the plain-fetch and the rendered-browser verifications are an explicit PASS; official typography is used; the held Diver is included only after every-field second-review PASS', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch7_verification.csv', 'batch7_browser_verification.csv', 'batch7_second_review_sample_result.csv', 'batch7_to_verify.csv', 'batch5_held_row_second_review.csv', 'batch5_held_row_second_review_result.csv'];
  if (needs(t, 'Omega Batch 7 verification, sample result and held-row second-review files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch7_verification.csv'), 'utf8')), 'batch7_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch7_browser_verification.csv'), 'utf8')), 'batch7_browser_verification.csv', '2026-12-04');
  const sample = readReviews(parseCsv(await readFile(join(dir, 'batch7_second_review_sample_result.csv'), 'utf8')), 'batch7_second_review_sample_result.csv', '2026-12-04');
  const held = readReviews(parseCsv(await readFile(join(dir, 'batch5_held_row_second_review_result.csv'), 'utf8')), 'batch5_held_row_second_review_result.csv', '2026-12-04');
  assert.equal(plain.length, 41);
  assert.ok(plain.every(review => review.verdict === 'PASS'));
  assert.equal(browser.length, 41);
  assert.ok(browser.every(review => review.verdict === 'PASS'));
  assert.equal(sample.length, 24);
  assert.ok(sample.every(review => review.verdict === 'PASS'));
  assert.equal(held.length, 1);
  assert.equal(held[0].id, 'omega-21032422010001');
  assert.equal(held[0].verdict, 'PASS');
  const fieldReview = parseCsv(await readFile(join(dir, 'batch5_held_row_second_review.csv'), 'utf8'));
  assert.ok(fieldReview.length > 0 && fieldReview.every(row => (row.verdict || '').trim().toUpperCase() === 'PASS'));
  const dual = [...new Set(plain.map(review => review.id))].filter(id => browser.some(review => review.id === id));
  assert.equal(dual.length, 41);
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  assert.ok(dual.every(id => publicIds.has(id)));
  assert.ok(publicIds.has('omega-21032422010001'));
  assert.ok(!publicIds.has('omega-14053392199002'));
});

test('Omega Batch 7: 41 official-typography configurations plus the second-reviewed Diver 300M are public; Meteorite pages print only Constellation; Mini Trésor and Trésor keep their official names; the Observatory stays excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 276);
  const batch7 = records.filter(record => record.human_review.source_file === 'batch7_verification.csv' || record.human_review.source_file === 'batch7_browser_verification.csv' || record.human_review.source_file === 'batch7_second_review_sample_result.csv');
  assert.equal(batch7.length, 41);
  assert.equal(batch7.filter(record => record.human_review.source_file === 'batch7_second_review_sample_result.csv').length, 24);
  assert.equal(batch7.filter(record => record.human_review.source_file === 'batch7_browser_verification.csv').length, 17);
  assert.equal(batch7.filter(record => record.human_review.source_file === 'batch7_verification.csv').length, 0);
  assert.equal(batch7.filter(record => record.model === 'Constellation').length, 15);
  assert.equal(batch7.filter(record => record.model === 'De Ville Mini Trésor').length, 22);
  assert.equal(batch7.filter(record => record.model === 'De Ville Trésor').length, 4);
  assert.equal(batch7.filter(record => record.model === 'Constellation' && record.case_size_mm === 41).length, 4);
  assert.equal(batch7.filter(record => record.model === 'Constellation' && record.case_size_mm === 29).length, 4);
  assert.equal(batch7.filter(record => record.model === 'Constellation' && record.case_size_mm === 28).length, 4);
  assert.equal(batch7.filter(record => record.model === 'Constellation' && record.case_size_mm === 25).length, 3);
  assert.ok(batch7.filter(record => record.model === 'De Ville Mini Trésor').every(record => record.case_size_mm === 26));
  assert.ok(batch7.filter(record => record.model === 'De Ville Trésor').every(record => record.case_size_mm === 40));
  assert.ok(batch7.every(record => record.model !== 'Meteorite' && !/meteorite/i.test(record.model || '') && !('nickname' in record)));
  assert.ok(batch7.every(record => record.maker === 'Omega' && (record.collection === 'Constellation' || record.collection === 'De Ville') && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch7.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch7.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  const diver = records.find(record => record.id === 'omega-21032422010001');
  assert.ok(diver);
  assert.equal(diver.model, 'Seamaster Diver 300M');
  assert.equal(diver.reference, '210.32.42.20.10.001');
  assert.equal(diver.case_size_mm, 42);
  assert.equal(diver.dial, 'Green');
  assert.equal(diver.bracelet, 'Rubber strap');
  assert.equal(diver.metal, 'Steel');
  assert.equal(diver.human_review.source_file, 'batch5_held_row_second_review_result.csv');
  assert.equal(diver.human_review.verdict, 'PASS');
  assert.ok(!records.some(record => record.id === 'omega-14053392199002'));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('De Ville Mini Trésor').length, 22);
  assert.ok(found('Constellation').length >= 28);
  assert.equal(found('Constellation Observatory').length, 8);
  assert.ok(found('Diver 300M').length >= 44);
  assert.equal(found('Meteorite').length, 0);
  assert.deepEqual(found('131.30.41.21.99.001').map(record => record.id), ['omega-13130412199001']);
  assert.deepEqual(found('13130412199001').map(record => record.id), ['omega-13130412199001']);
  assert.deepEqual(found('428.17.26.60.04.008').map(record => record.id), ['omega-42817266004008']);
  assert.deepEqual(found('435.13.40.22.01.001').map(record => record.id), ['omega-43513402201001']);
  assert.deepEqual(found('210.32.42.20.10.001').map(record => record.id), ['omega-21032422010001']);
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.ok(found('131.30.41.21.99.001').every(record => record.model === 'Constellation'));
  assert.ok(found('428.17.26.60.04.008').every(record => record.model === 'De Ville Mini Trésor'));
  assert.ok(found('435.13.40.22.01.001').every(record => record.model === 'De Ville Trésor'));
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
});

test('Omega Batch 8 is public only where the plain-fetch, the rendered-browser check and the fresh every-field independent review are an explicit PASS; the disputed dial row is held', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch8_verification.csv', 'batch8_browser_verification.csv', 'batch8_independent_review.csv', 'batch8_corrections.csv', 'batch8_second_pass_public.csv', 'batch8_to_verify.csv'];
  if (needs(t, 'Omega Batch 8 verification, browser, independent review and corrections files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch8_verification.csv'), 'utf8')), 'batch8_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch8_browser_verification.csv'), 'utf8')), 'batch8_browser_verification.csv', '2026-12-04');
  const rows = parseCsv(await readFile(join(dir, 'batch8_independent_review.csv'), 'utf8'));
  const independent = readReviews(rows, 'batch8_independent_review.csv', '2026-12-04');
  assert.equal(plain.length, 46);
  assert.equal(browser.length, 46);
  assert.equal(browser.filter(review => review.verdict === 'PASS').length, 45);
  assert.equal(independent.length, 46);
  assert.equal(independent.filter(review => review.verdict === 'PASS').length, 45);
  const heldId = 'omega-22058382099007';
  assert.equal(independent.find(review => review.id === heldId).verdict, 'FAIL');
  assert.equal(browser.find(review => review.id === heldId).verdict, 'FAIL');
  // Every PASS row passed every field in the independent review.
  const fields = ['reference', 'reference_url_code', 'model', 'case_size', 'case_material', 'dial', 'bezel', 'bracelet_strap', 'caliber', 'nickname_internal_only', 'raw_pass1_vs_pass2', 'browser_read_agrees'];
  assert.ok(rows.filter(row => row.verdict === 'PASS').every(row => fields.every(field => row[field] === 'PASS')));
  assert.equal(rows.find(row => row.id === heldId).dial, 'FAIL');
  const corrections = parseCsv(await readFile(join(dir, 'batch8_corrections.csv'), 'utf8'));
  assert.equal(corrections.length, 1);
  assert.equal(corrections[0].id, heldId);
  assert.match(corrections[0].action, /NOT APPLIED/);
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  const passed = independent.filter(review => review.verdict === 'PASS').map(review => review.id);
  assert.ok(passed.every(id => publicIds.has(id) && plain.some(review => review.id === id && review.verdict === 'PASS') && browser.some(review => review.id === id && review.verdict === 'PASS')));
  assert.ok(!publicIds.has(heldId));
  assert.ok(!publicIds.has('omega-14053392199002'));
});

test('Omega Batch 8: 45 Seamaster Diver 300M, Aqua Terra 150M and Aqua Terra Shades configurations are public with printed names; Summer Blue and Black Black stay internal; the disputed dial row and the Observatory stay excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 321);
  const batch8 = records.filter(record => record.human_review.source_file === 'batch8_independent_review.csv');
  assert.equal(batch8.length, 45);
  assert.equal(batch8.filter(record => record.model === 'Seamaster Diver 300M').length, 23);
  assert.equal(batch8.filter(record => record.model === 'Seamaster Diver 300M' && record.case_size_mm === 42).length, 17);
  assert.equal(batch8.filter(record => record.model === 'Seamaster Diver 300M' && record.case_size_mm === 43.5).length, 6);
  assert.equal(batch8.filter(record => record.model === 'Seamaster Aqua Terra 150M').length, 18);
  assert.equal(batch8.filter(record => record.model === 'Seamaster Aqua Terra 150M' && record.case_size_mm === 38).length, 14);
  assert.equal(batch8.filter(record => record.model === 'Seamaster Aqua Terra 150M' && record.case_size_mm === 34).length, 4);
  assert.equal(batch8.filter(record => record.model === 'Seamaster Aqua Terra Shades').length, 4);
  assert.ok(batch8.every(record => record.maker === 'Omega' && record.collection === 'Seamaster' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch8.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch8.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  assert.ok(!JSON.stringify(batch8).match(/summer blue|black black/i));
  // The official page prints a lowercase steel for this configuration, the same as the nine live records with that wording; it is kept as printed.
  const shades = records.find(record => record.id === 'omega-22020342010002');
  assert.equal(shades.metal, 'steel - Moonshine\u2122 gold');
  assert.ok(records.filter(record => record.metal === 'steel - Moonshine\u2122 gold').length >= 10);
  assert.equal(records.filter(record => record.metal === 'Steel - Moonshine\u2122 gold').length, 0);
  // The disputed dial row, the Observatory and the unchanged 220.20.30.20.10.002 record.
  assert.ok(!records.some(record => record.id === 'omega-22058382099007' || record.id === 'omega-14053392199002'));
  const kept = records.find(record => record.id === 'omega-22020302010002');
  assert.equal(kept.dial, 'Pine green');
  assert.equal(kept.metal, 'Steel - Sedna\u2122 gold');
  assert.equal(kept.human_review.source_file !== 'batch8_independent_review.csv', true);
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Diver 300M').length, 67);
  assert.equal(found('Aqua Terra Shades').length, 26);
  assert.equal(found('Aqua Terra 150M').length, 74);
  assert.equal(found('220.58.38.20.99.007').length, 0);
  assert.equal(found('22058382099007').length, 0);
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.deepEqual(found('220.10.38.20.01.004').map(record => record.id), ['omega-22010382001004']);
  assert.deepEqual(found('22010382003004').map(record => record.id), ['omega-22010382003004']);
  assert.deepEqual(found('210.92.44.20.01.003').map(record => record.id), ['omega-21092442001003']);
  assert.equal(found('Summer Blue').length, 0);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
});

test('Omega Batch 9 is public only where the plain-fetch, the rendered-browser check and the fresh every-field independent review are an explicit PASS; the dial/hidden-colour row is held', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch9_verification.csv', 'batch9_browser_verification.csv', 'batch9_independent_review.csv', 'batch9_corrections.csv', 'batch9_second_pass_public.csv', 'batch9_to_verify.csv'];
  if (needs(t, 'Omega Batch 9 verification, browser, independent review and corrections files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch9_verification.csv'), 'utf8')), 'batch9_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch9_browser_verification.csv'), 'utf8')), 'batch9_browser_verification.csv', '2026-12-04');
  const rows = parseCsv(await readFile(join(dir, 'batch9_independent_review.csv'), 'utf8'));
  const independent = readReviews(rows, 'batch9_independent_review.csv', '2026-12-04');
  assert.equal(plain.length, 49);
  assert.equal(plain.filter(review => review.verdict === 'PASS').length, 48);
  assert.equal(browser.length, 49);
  assert.equal(browser.filter(review => review.verdict === 'PASS').length, 49);
  assert.equal(independent.length, 49);
  assert.equal(independent.filter(review => review.verdict === 'PASS').length, 48);
  const heldId = 'omega-13115286011001';
  assert.equal(independent.find(review => review.id === heldId).verdict, 'FAIL');
  assert.equal(plain.find(review => review.id === heldId).verdict, 'UNSURE');
  const fields = ['reference', 'reference_url_code', 'model', 'case_size', 'case_material', 'dial', 'bezel', 'bracelet_strap', 'caliber', 'nickname_internal_only', 'raw_pass1_vs_pass2', 'browser_read_agrees'];
  assert.ok(rows.filter(row => row.verdict === 'PASS').every(row => fields.every(field => row[field] === 'PASS')));
  assert.equal(rows.find(row => row.id === heldId).dial, 'FAIL');
  const corrections = parseCsv(await readFile(join(dir, 'batch9_corrections.csv'), 'utf8'));
  assert.equal(corrections.length, 1);
  assert.equal(corrections[0].id, heldId);
  assert.match(corrections[0].action, /NO CORRECTION/);
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  const passed = independent.filter(review => review.verdict === 'PASS').map(review => review.id);
  assert.ok(passed.every(id => publicIds.has(id) && plain.some(review => review.id === id && review.verdict === 'PASS') && browser.some(review => review.id === id && review.verdict === 'PASS')));
  assert.ok(!publicIds.has(heldId));
  assert.ok(!publicIds.has('omega-22058382099007'));
  assert.ok(!publicIds.has('omega-14053392199002'));
});

test('Omega Batch 9: 47 Constellation and 1 Seamaster Planet Ocean 600M configurations are public with printed names; Summer Blue stays internal; the held row, 220.58.38.20.99.007 and the Observatory stay excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 369);
  const batch9 = records.filter(record => record.human_review.source_file === 'batch9_independent_review.csv');
  assert.equal(batch9.length, 48);
  assert.equal(batch9.filter(record => record.model === 'Constellation').length, 47);
  assert.deepEqual([36, 39, 41, 28].map(size => batch9.filter(record => record.model === 'Constellation' && record.case_size_mm === size).length), [2, 9, 13, 23]);
  assert.equal(batch9.filter(record => record.model === 'Seamaster Planet Ocean 600M').length, 1);
  assert.ok(batch9.every(record => record.maker === 'Omega' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch9.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch9.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  assert.ok(!JSON.stringify(batch9).match(/summer blue|\u2011/i));
  // The wording matches the live records: a plain hyphen, never the non-breaking hyphen the official page prints.
  assert.ok(!JSON.stringify(records).includes('\u2011'));
  assert.ok(records.filter(record => /^Steel - (yellow gold|Sedna\u2122 gold)$/i.test(record.metal)).length >= 21);
  // The held row and the other exclusions.
  assert.ok(!records.some(record => ['omega-13115286011001', 'omega-22058382099007', 'omega-14053392199002'].includes(record.id)));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('131.15.28.60.11.001').length, 0);
  assert.equal(found('13115286011001').length, 0);
  assert.equal(found('Burgundy').filter(record => record.id === 'omega-13115286011001').length, 0);
  assert.equal(found('220.58.38.20.99.007').length, 0);
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.equal(found('Constellation Observatory').length, 8);
  assert.ok(found('Constellation').length >= 75);
  assert.equal(found('Planet Ocean 600M').length, 10);
  assert.equal(found('Summer Blue').length, 0);
  assert.deepEqual(found('215.30.40.20.03.002').map(record => record.id), ['omega-21530402003002']);
  assert.deepEqual(found('21530402003002').map(record => record.id), ['omega-21530402003002']);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
});


test('Omega Batch 10 is public only where the plain-fetch, the rendered-browser check and the fresh every-field independent review are an explicit PASS; the two Lilac/Purple dial rows are held', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch10_verification.csv', 'batch10_browser_verification.csv', 'batch10_independent_review.csv', 'batch10_corrections.csv', 'batch10_second_pass_public.csv', 'batch10_to_verify.csv'];
  if (needs(t, 'Omega Batch 10 verification, browser, independent review and corrections files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch10_verification.csv'), 'utf8')), 'batch10_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch10_browser_verification.csv'), 'utf8')), 'batch10_browser_verification.csv', '2026-12-04');
  const rows = parseCsv(await readFile(join(dir, 'batch10_independent_review.csv'), 'utf8'));
  const independent = readReviews(rows, 'batch10_independent_review.csv', '2026-12-04');
  assert.equal(plain.length, 50);
  assert.equal(plain.filter(review => review.verdict === 'PASS').length, 48);
  assert.equal(new Set(browser.map(review => review.id)).size, 50);
  assert.ok(browser.every(review => review.verdict === 'PASS'));
  assert.equal(independent.length, 50);
  assert.equal(independent.filter(review => review.verdict === 'PASS').length, 48);
  const heldIds = ['omega-13115292060001', 'omega-13118292060001'];
  assert.ok(heldIds.every(id => independent.find(review => review.id === id).verdict === 'FAIL'));
  assert.ok(heldIds.every(id => plain.find(review => review.id === id).verdict === 'UNSURE'));
  const fields = ['reference', 'reference_url_code', 'model', 'case_size', 'case_material', 'dial', 'bezel', 'bracelet_strap', 'caliber', 'nickname_internal_only', 'raw_pass1_vs_pass2', 'browser_read_agrees'];
  assert.ok(rows.filter(row => row.verdict === 'PASS').every(row => fields.every(field => row[field] === 'PASS')));
  assert.ok(heldIds.every(id => rows.find(row => row.id === id).dial === 'FAIL'));
  const corrections = parseCsv(await readFile(join(dir, 'batch10_corrections.csv'), 'utf8'));
  assert.equal(corrections.length, 2);
  assert.ok(heldIds.every(id => corrections.some(row => row.id === id)));
  assert.ok(corrections.every(row => /NO CORRECTION/.test(row.action)));
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  const passed = independent.filter(review => review.verdict === 'PASS').map(review => review.id);
  assert.ok(passed.every(id => publicIds.has(id) && plain.some(review => review.id === id && review.verdict === 'PASS') && browser.some(review => review.id === id && review.verdict === 'PASS')));
  assert.ok(heldIds.every(id => !publicIds.has(id)));
  assert.ok(!publicIds.has('omega-13115286011001'));
  assert.ok(!publicIds.has('omega-22058382099007'));
  assert.ok(!publicIds.has('omega-14053392199002'));
});

test('Omega Batch 10: 41 Constellation and 7 De Ville Prestige configurations are public with printed names; the two Lilac/Purple rows and earlier held records stay excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 417);
  const batch10 = records.filter(record => record.human_review.source_file === 'batch10_independent_review.csv');
  assert.equal(batch10.length, 48);
  assert.equal(batch10.filter(record => record.model === 'Constellation').length, 41);
  assert.deepEqual([29, 25].map(size => batch10.filter(record => record.model === 'Constellation' && record.case_size_mm === size).length), [29, 12]);
  assert.equal(batch10.filter(record => record.model === 'De Ville Prestige').length, 7);
  assert.deepEqual([42, 41].map(size => batch10.filter(record => record.model === 'De Ville Prestige' && record.case_size_mm === size).length), [4, 3]);
  assert.ok(batch10.every(record => record.maker === 'Omega' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch10.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch10.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  assert.ok(!JSON.stringify(batch10).match(/summer blue|\u2011/i));
  assert.ok(!JSON.stringify(records).includes('\u2011'));
  assert.ok(!records.some(record => ['omega-13115292060001', 'omega-13118292060001', 'omega-13115286011001', 'omega-22058382099007', 'omega-14053392199002'].includes(record.id)));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('131.15.29.20.60.001').length, 0);
  assert.equal(found('13115292060001').length, 0);
  assert.equal(found('131.18.29.20.60.001').length, 0);
  assert.equal(found('13118292060001').length, 0);
  assert.equal(found('131.15.28.60.11.001').length, 0);
  assert.equal(found('220.58.38.20.99.007').length, 0);
  assert.equal(found('140.53.39.21.99.002').length, 0);
  assert.equal(found('Constellation Observatory').length, 8);
  assert.equal(found('Constellation').length, 116);
  assert.equal(found('De Ville Prestige').length, 80);
  assert.equal(found('Summer Blue').length, 0);
  assert.deepEqual(found('131.10.29.20.52.001').map(record => record.id), ['omega-13110292052001']);
  assert.deepEqual(found('13110256002002').map(record => record.id), ['omega-13110256002002']);
  assert.deepEqual(found('434.20.42.22.02.001').map(record => record.id), ['omega-43420422202001']);
  assert.deepEqual(found('43420412102001').map(record => record.id), ['omega-43420412102001']);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
});

test('Omega Batch 11 is public only where the plain-fetch, the rendered-browser check and the fresh every-field independent review are an explicit PASS; the missing Dial color / strap Material row is held', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch11_verification.csv', 'batch11_browser_verification.csv', 'batch11_independent_review.csv', 'batch11_corrections.csv', 'batch11_second_pass_public.csv', 'batch11_to_verify.csv'];
  if (needs(t, 'Omega Batch 11 verification, browser, independent review and corrections files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch11_verification.csv'), 'utf8')), 'batch11_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch11_browser_verification.csv'), 'utf8')), 'batch11_browser_verification.csv', '2026-12-04');
  const rows = parseCsv(await readFile(join(dir, 'batch11_independent_review.csv'), 'utf8'));
  const independent = readReviews(rows, 'batch11_independent_review.csv', '2026-12-04');
  assert.equal(plain.length, 50);
  assert.equal(plain.filter(review => review.verdict === 'PASS').length, 49);
  assert.equal(new Set(browser.map(review => review.id)).size, 50);
  assert.ok(browser.every(review => review.verdict === 'PASS'));
  assert.equal(independent.length, 50);
  assert.equal(independent.filter(review => review.verdict === 'PASS').length, 49);
  const heldIds = ['omega-43423402002001'];
  assert.ok(heldIds.every(id => independent.find(review => review.id === id).verdict === 'FAIL'));
  assert.ok(heldIds.every(id => plain.find(review => review.id === id).verdict === 'FAIL'));
  const fields = ['reference', 'reference_url_code', 'model', 'case_size', 'case_material', 'dial', 'bezel', 'bracelet_strap', 'caliber', 'nickname_internal_only', 'raw_pass1_vs_pass2', 'browser_read_agrees'];
  assert.ok(rows.filter(row => row.verdict === 'PASS').every(row => fields.every(field => row[field] === 'PASS')));
  assert.ok(heldIds.every(id => {
    const row = rows.find(r => r.id === id);
    return row.dial === 'FAIL' && row.bracelet_strap === 'FAIL';
  }));
  const corrections = parseCsv(await readFile(join(dir, 'batch11_corrections.csv'), 'utf8'));
  assert.equal(corrections.length, 1);
  assert.ok(heldIds.every(id => corrections.some(row => row.id === id)));
  assert.ok(corrections.every(row => /NO CORRECTION/.test(row.action)));
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  const passed = independent.filter(review => review.verdict === 'PASS').map(review => review.id);
  assert.ok(passed.every(id => publicIds.has(id) && plain.some(review => review.id === id && review.verdict === 'PASS') && browser.some(review => review.id === id && review.verdict === 'PASS')));
  assert.ok(heldIds.every(id => !publicIds.has(id)));
  assert.ok(!publicIds.has('omega-13115292060001'));
  assert.ok(!publicIds.has('omega-13118292060001'));
  assert.ok(!publicIds.has('omega-13115286011001'));
  assert.ok(!publicIds.has('omega-22058382099007'));
  assert.ok(!publicIds.has('omega-14053392199002'));
});

test('Omega Batch 11: 49 De Ville Prestige configurations are public with printed names; the missing Dial color / strap Material row and earlier held records stay excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 504);
  const batch11 = records.filter(record => record.human_review.source_file === 'batch11_independent_review.csv');
  assert.equal(batch11.length, 49);
  assert.ok(batch11.every(record => record.model === 'De Ville Prestige' && record.collection === 'De Ville'));
  assert.deepEqual([34, 40, 41].map(size => batch11.filter(record => record.case_size_mm === size).length), [17, 17, 15]);
  assert.equal(records.filter(record => record.model === 'De Ville Prestige').length, 80);
  assert.deepEqual([34, 40, 41, 42].map(size => records.filter(record => record.model === 'De Ville Prestige' && record.case_size_mm === size).length), [24, 17, 18, 4]);
  assert.ok(batch11.every(record => record.maker === 'Omega' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch11.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch11.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  assert.ok(!JSON.stringify(batch11).match(/summer blue|\u2011/i));
  assert.ok(!JSON.stringify(records).includes('\u2011'));
  assert.ok(!records.some(record => ['omega-43423402002001', 'omega-13115292060001', 'omega-13118292060001', 'omega-13115286011001', 'omega-22058382099007', 'omega-14053392199002'].includes(record.id)));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('434.23.40.20.02.001').length, 0);
  assert.equal(found('43423402002001').length, 0);
  assert.equal(found('De Ville Prestige').length, 80);
  assert.equal(found('Summer Blue').length, 0);
  assert.deepEqual(found('434.23.41.21.02.001').map(record => record.id), ['omega-43423412102001']);
  assert.deepEqual(found('43410402010001').map(record => record.id), ['omega-43410402010001']);
  assert.deepEqual(found('434.55.34.20.61.001').map(record => record.id), ['omega-43455342061001']);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
});

test('Omega Batch 12 is public only where the plain-fetch, the rendered-browser check and the fresh every-field independent review are an explicit PASS; the Silvery rose / Silver dial row is held and unread browser rows stay out', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch12_verification.csv', 'batch12_browser_verification.csv', 'batch12_independent_review.csv', 'batch12_corrections.csv', 'batch12_second_pass_public.csv', 'batch12_to_verify.csv', 'batch12_browser_pending.csv'];
  if (needs(t, 'Omega Batch 12 verification, browser, independent review, corrections and pending files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const plain = readReviews(parseCsv(await readFile(join(dir, 'batch12_verification.csv'), 'utf8')), 'batch12_verification.csv', '2026-12-04');
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch12_browser_verification.csv'), 'utf8')), 'batch12_browser_verification.csv', '2026-12-04');
  const rows = parseCsv(await readFile(join(dir, 'batch12_independent_review.csv'), 'utf8'));
  const independent = readReviews(rows, 'batch12_independent_review.csv', '2026-12-04');
  assert.equal(plain.length, 50);
  assert.equal(plain.filter(review => review.verdict === 'PASS').length, 49);
  assert.equal(new Set(browser.map(review => review.id)).size, 50);
  assert.equal(browser.filter(review => review.verdict === 'PASS').length, 38);
  assert.equal(independent.length, 50);
  assert.equal(independent.filter(review => review.verdict === 'PASS').length, 38);
  const heldIds = ['omega-43410306002001'];
  assert.ok(heldIds.every(id => independent.find(review => review.id === id).verdict === 'FAIL'));
  assert.ok(heldIds.every(id => plain.find(review => review.id === id).verdict === 'UNSURE'));
  const pending = parseCsv(await readFile(join(dir, 'batch12_browser_pending.csv'), 'utf8'));
  assert.equal(pending.length, 11);
  const pendingIds = pending.map(row => row.id);
  assert.ok(pendingIds.every(id => independent.find(review => review.id === id).verdict === 'UNSURE'));
  assert.ok(pendingIds.every(id => browser.find(review => review.id === id).verdict === 'UNSURE'));
  const fields = ['reference', 'reference_url_code', 'model', 'case_size', 'case_material', 'dial', 'bezel', 'bracelet_strap', 'caliber', 'nickname_internal_only', 'raw_pass1_vs_pass2', 'browser_read_agrees'];
  assert.ok(rows.filter(row => row.verdict === 'PASS').every(row => fields.every(field => row[field] === 'PASS')));
  assert.ok(heldIds.every(id => {
    const row = rows.find(r => r.id === id);
    return row.dial === 'FAIL' && row.verdict === 'FAIL';
  }));
  const corrections = parseCsv(await readFile(join(dir, 'batch12_corrections.csv'), 'utf8'));
  assert.equal(corrections.length, 1);
  assert.ok(heldIds.every(id => corrections.some(row => row.id === id)));
  assert.ok(corrections.every(row => /NO CORRECTION/.test(row.action)));
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  const passed = independent.filter(review => review.verdict === 'PASS').map(review => review.id);
  assert.ok(passed.every(id => publicIds.has(id) && plain.some(review => review.id === id && review.verdict === 'PASS') && browser.some(review => review.id === id && review.verdict === 'PASS')));
  assert.ok(heldIds.every(id => !publicIds.has(id)));
  // The 11 rows listed as pending at Batch 12 merge are admitted later by Batch 13, once every gate is an explicit PASS. They must stay out of the Batch 12 second-pass public file.
  // Historical Batch 12 files still list these 11 as pending/UNSURE. Batch 13 later publishes them; they must not have been in the Batch 12 public second-pass file.
  const batch12Public = parseCsv(await readFile(join(dir, 'batch12_second_pass_public.csv'), 'utf8')).map(row => {
    const url = row.source_url || '';
    return 'omega-' + url.replace(/.*-/, '').replace(/\/$/, '');
  });
  assert.ok(pendingIds.every(id => !batch12Public.includes(id)));
  assert.ok(!publicIds.has('omega-43423402002001'));
  assert.ok(!publicIds.has('omega-13115292060001'));
  assert.ok(!publicIds.has('omega-13118292060001'));
  assert.ok(!publicIds.has('omega-13115286011001'));
  assert.ok(!publicIds.has('omega-22058382099007'));
  assert.ok(!publicIds.has('omega-14053392199002'));
});

test('Omega Batch 12: 38 De Ville Prestige, Trésor, Speedmaster Chronoscope and Pilot configurations remain public with printed names; the Silvery rose / Silver row and earlier held records stay excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.ok(records.length >= 504);
  const batch12 = records.filter(record => record.human_review.source_file === 'batch12_independent_review.csv');
  assert.equal(batch12.length, 38);
  assert.equal(batch12.filter(record => record.model === 'De Ville Prestige' && record.collection === 'De Ville').length, 24);
  assert.equal(batch12.filter(record => record.model === 'De Ville Trésor' && record.collection === 'De Ville').length, 6);
  assert.equal(batch12.filter(record => record.model === 'Speedmaster Chronoscope' && record.collection === 'Speedmaster').length, 7);
  assert.equal(batch12.filter(record => record.model === 'Speedmaster Pilot' && record.collection === 'Speedmaster').length, 1);
  assert.deepEqual([27.5, 30, 34].map(size => batch12.filter(record => record.model === 'De Ville Prestige' && record.case_size_mm === size).length), [9, 8, 7]);
  assert.deepEqual([36, 40].map(size => batch12.filter(record => record.model === 'De Ville Trésor' && record.case_size_mm === size).length), [5, 1]);
  assert.equal(batch12.filter(record => record.model === 'Speedmaster Chronoscope' && record.case_size_mm === 43).length, 7);
  assert.equal(batch12.filter(record => record.model === 'Speedmaster Pilot' && record.case_size_mm === 40.85).length, 1);
  assert.equal(records.filter(record => record.model === 'De Ville Prestige').length, 80);
  assert.deepEqual([27.5, 30, 34, 40, 41, 42].map(size => records.filter(record => record.model === 'De Ville Prestige' && record.case_size_mm === size).length), [9, 8, 24, 17, 18, 4]);
  assert.equal(records.filter(record => record.model === 'De Ville Trésor').length, 10);
  assert.equal(records.filter(record => record.model === 'Speedmaster Chronoscope').length, 11);
  assert.equal(records.filter(record => record.model === 'Speedmaster Pilot').length, 1);
  assert.ok(batch12.every(record => record.maker === 'Omega' && /^omega-\d{14}$/.test(record.id) && record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch12.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch12.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.verification.checked_on === '2026-12-04'));
  assert.ok(!JSON.stringify(batch12).match(/summer blue|paris 2024|\u2011/i));
  assert.ok(!JSON.stringify(records).includes('\u2011'));
  assert.ok(JSON.stringify(batch12).includes('Sedna\u2122') || JSON.stringify(batch12).includes('Moonshine\u2122'));
  const excluded = ['omega-43410306002001', 'omega-43423402002001', 'omega-13115292060001', 'omega-13118292060001', 'omega-13115286011001', 'omega-22058382099007', 'omega-14053392199002'];
  assert.ok(!records.some(record => excluded.includes(record.id)));
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('434.10.30.60.02.001').length, 0);
  assert.equal(found('43410306002001').length, 0);
  assert.equal(found('Paris 2024').length, 0);
  assert.equal(found('De Ville Prestige').length, 80);
  assert.equal(found('Speedmaster Chronoscope').length, 11);
  assert.equal(found('Speedmaster Pilot').length, 1);
  assert.equal(found('Summer Blue').length, 0);
  assert.deepEqual(found('434.13.34.20.52.001').map(record => record.id), ['omega-43413342052001']);
  assert.deepEqual(found('43410286009001').map(record => record.id), ['omega-43410286009001']);
  assert.deepEqual(found('428.55.36.60.99.003').map(record => record.id), ['omega-42855366099003']);
  assert.deepEqual(found('33210415101002').map(record => record.id), ['omega-33210415101002']);
  assert.deepEqual(found('329.92.43.51.10.001').map(record => record.id), ['omega-32992435110001']);
  assert.equal(new Set(records.map(record => record.id)).size, records.length);
  assert.equal(new Set(records.map(record => record.verification.source_url)).size, records.length);
});

test('Omega Batch 13 is public only where every gate is an explicit PASS; Paris 2024 stays internal and earlier held records stay out', async t => {
  const dir = join(OPEN_DB, 'enrichment', 'omega');
  const needed = ['batch13_second_pass_public.csv', 'batch13_browser_verification.csv', 'batch13_independent_review_settlement.csv', 'batch13_second_review_sample_result.csv', 'batch12_browser_recheck_2026-12-05.csv'];
  if (needs(t, 'Omega Batch 13 verification, browser re-read, settlement and second-review files', needed.filter(name => !existsSync(join(dir, name))))) return;
  const browser = readReviews(parseCsv(await readFile(join(dir, 'batch13_browser_verification.csv'), 'utf8')), 'batch13_browser_verification.csv', '2026-12-05');
  const settlement = readReviews(parseCsv(await readFile(join(dir, 'batch13_independent_review_settlement.csv'), 'utf8')), 'batch13_independent_review_settlement.csv', '2026-12-05');
  const second = readReviews(parseCsv(await readFile(join(dir, 'batch13_second_review_sample_result.csv'), 'utf8')), 'batch13_second_review_sample_result.csv', '2026-12-05');
  const pending = parseCsv(await readFile(join(dir, 'batch12_browser_pending.csv'), 'utf8'));
  const ids = ['omega-52230435102001', 'omega-52232435102001', 'omega-52260435102001', 'omega-52262435102001', 'omega-32930445101003', 'omega-32932445101001', 'omega-32930445101002', 'omega-32933445101001', 'omega-32930445101001', 'omega-32933445104001', 'omega-32930445104001'];
  assert.equal(pending.length, 11);
  assert.deepEqual(pending.map(row => row.id).sort(), [...ids].sort());
  assert.ok(pending.every(row => row.browser_verdict === 'PASS' && row.independent_review_verdict === 'PASS'));
  assert.ok(pending.every(row => (row.browser_evidence || '').includes('batch12_browser_recheck_2026-12-05.csv')));
  assert.equal(browser.length, 11);
  assert.ok(browser.every(review => review.verdict === 'PASS' && ids.includes(review.id)));
  assert.equal(settlement.length, 11);
  assert.ok(settlement.every(review => review.verdict === 'PASS' && ids.includes(review.id)));
  assert.equal(second.length, 4);
  assert.ok(second.every(review => review.verdict === 'PASS' && ids.includes(review.id)));
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  const publicIds = new Set(records.map(record => record.id));
  assert.ok(ids.every(id => publicIds.has(id)));
  const held = ['omega-43410306002001', 'omega-43423402002001', 'omega-13115292060001', 'omega-13118292060001', 'omega-13115286011001', 'omega-22058382099007', 'omega-14053392199002'];
  assert.ok(held.every(id => !publicIds.has(id)));
});

test('Omega Batch 13: 11 Speedmaster Chronoscope, Super Racing and Racing configurations are public with official names; Paris 2024 stays internal and held rows stay excluded', async () => {
  const records = JSON.parse(await readFile(join(here, 'verified', 'omega.json'), 'utf8')).records;
  assert.equal(records.length, 515);
  const batch13 = records.filter(record => record.human_review.source_file === 'batch13_independent_review_settlement.csv');
  assert.equal(batch13.length, 11);
  assert.equal(batch13.filter(record => record.model === 'Speedmaster Chronoscope').length, 4);
  assert.equal(batch13.filter(record => record.model === 'Speedmaster Super Racing').length, 1);
  assert.equal(batch13.filter(record => record.model === 'Speedmaster Racing').length, 6);
  assert.ok(batch13.every(record => record.collection === 'Speedmaster' && record.maker === 'Omega'));
  assert.ok(batch13.every(record => record.id === 'omega-' + record.product_code && record.reference.replaceAll('.', '') === record.product_code));
  assert.ok(batch13.every(record => !('bezel' in record) && !('nickname' in record) && !('movement' in record) && !('price' in record) && !('human_review' in publicRecord(record))));
  assert.ok(batch13.every(record => record.human_review.status === 'reviewed' && record.human_review.verdict === 'PASS' && record.human_review.reviewed_on === '2026-12-05'));
  assert.ok(!JSON.stringify(batch13).match(/paris 2024|currently unavailable|price|msrp/i));
  assert.ok(!JSON.stringify(records).includes('Paris 2024'));
  assert.equal(records.filter(record => record.model === 'Speedmaster Chronoscope').length, 11);
  assert.equal(records.filter(record => record.model === 'Speedmaster Super Racing').length, 1);
  assert.equal(records.filter(record => record.model === 'Speedmaster Racing').length, 6);
  const gold = batch13.filter(record => record.metal === 'Moonshine\u2122 gold');
  assert.equal(gold.length, 2);
  assert.deepEqual(gold.map(record => record.id).sort(), ['omega-52260435102001', 'omega-52262435102001']);
  const found = query => search(records.map(publicRecord), query);
  assert.equal(found('Paris 2024').length, 0);
  assert.equal(found('Speedmaster Chronoscope').length, 11);
  assert.equal(found('Speedmaster Super Racing').length, 1);
  assert.equal(found('Speedmaster Racing').length, 7);
  assert.deepEqual(found('522.30.43.51.02.001').map(record => record.id), ['omega-52230435102001']);
  assert.deepEqual(found('52262435102001').map(record => record.id), ['omega-52262435102001']);
  assert.deepEqual(found('329.30.44.51.01.003').map(record => record.id), ['omega-32930445101003']);
  assert.deepEqual(found('32930445101001').map(record => record.id), ['omega-32930445101001']);
  assert.equal(found('434.10.30.60.02.001').length, 0);
  assert.equal(found('434.23.40.20.02.001').length, 0);
  assert.equal(found('Summer Blue').length, 0);
  assert.equal(found('Chrono Chime').length, 0);
});
