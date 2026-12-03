import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertIdentity, assertImageBinding, assertNicknameFree, assertPriceProjection, compile, project, seed, verifyBudget } from './compile.mjs';
import { findWatches, placeholderFor, titleFor, priceRejection, visiblePrice } from './model.mjs';
import { PROPOSED_PRICE_FRESHNESS_DAYS } from './policy.mjs';

const data = project(seed);
const lookup = (query, brand = '') => findWatches(data.index, brand, query);
const ids = result => result.records.map(record => record.id);
const source = id => seed.entries.flatMap(entry => entry.configurations).find(config => config.id.value === id);
const labels = seed.entries.flatMap(entry => entry.configurations.flatMap(config => config.aliases.map(alias => alias.value)));
const oyster = 'rolex-126710blnr-oyster';
const jubilee = 'rolex-126710blnr-jubilee';

test('historical nickname matches never fall through to unrelated current references', () => {
  assert.deepEqual(ids(lookup('Coke')), ['rolex-16710-red-black']);
  assert.deepEqual(ids(lookup('Pepsi')), ['rolex-16710-red-blue']);
  for (const label of ['Hulk', 'Kermit', 'Paul Newman']) assert.equal(lookup(label).records.length, 0, label);
  assert.equal(lookup('Coke 126710BLNR').records.length, 0);
  for (const label of ['Coke', 'Pepsi']) assert.ok(lookup(label).records.every(record => record.historical && !record.price));
});

// A synthetic, made-up observation for testing the price rules. No real price is kept in this repository.
const samplePrice = id => ({ type: 'maker_list_price', market: 'US', currency: 'USD', amount_minor: 100, checked_on: '2026-11-30',
  configuration_id: id, source_id: 'R1', us_browser_review: null, second_review: null, status: 'needs_source' });

test('exact configuration aliases, full product codes and bare reference choices have no price', () => {
  for (const [alias, brandCode, id] of [['Batman', 'm126710blnr-0003', oyster], ['Batgirl', 'm126710blnr-0002', jubilee]]) {
    assert.deepEqual(ids(lookup(alias)), [id]);
    assert.deepEqual(ids(lookup('Rolex ' + brandCode)), [id]);
    assert.equal(lookup(alias).records[0].maker_product_code, brandCode);
    assert.ok(!Object.hasOwn(lookup(alias).records[0], 'price'));
    assert.ok(!Object.hasOwn(source(id), 'price'));
    assert.equal(visiblePrice(samplePrice(id), id, '2026-12-02', true), null);
  }
  const bare = lookup('126710BLNR');
  assert.equal(bare.mode, 'choices');
  assert.deepEqual(new Set(ids(bare)), new Set([oyster, jubilee]));
  assert.ok(bare.records.every(record => !Object.hasOwn(record, 'price')));
  const casio = source('casio-f91w-1');
  assert.ok(!Object.hasOwn(casio, 'price'));
  assert.equal(visiblePrice(samplePrice(casio.id.value), casio.id.value, '2026-12-02', true), null);
  for (const spelling of ['F91W-1', 'F-91W-1']) assert.equal(lookup(spelling).records.length, 0, spelling);
});

test('proposed aliases stay out of exact search and cannot be promoted outside scope', () => {
  for (const label of ['Starbucks', 'Sprite', 'Root Beer', 'Bruce Wayne']) assert.equal(lookup(label).records.length, 0, label);
  const modified = structuredClone(seed);
  const proposed = modified.entries.find(entry => entry.id.value === 'rolex-126610lv').configurations[0].aliases[0];
  proposed.status = 'editorial_approved';
  proposed.source_ids = ['W'];
  assert.throws(() => project(modified), /rolex-126610lv-oyster · aliases · Binding is not a recorded editorial decision/);
});

test('lookup normalizes case and separators and restricts typo results to leads', () => {
  assert.deepEqual(ids(lookup('ROLEX M126710BLNR 0003')), [oyster]);
  assert.deepEqual(ids(lookup('  BÁT-MAN ')), [oyster]);
  assert.deepEqual(ids(lookup('  RÓLEX   BÁTMan ')), [oyster]);
  assert.equal(lookup('submarner').mode, 'suggestions');
  assert.equal(lookup('Batman', 'Omega').records.length, 0);
  assert.equal(lookup('16710').mode, 'ambiguous');
  assert.equal(lookup('unknown seamaster').records.length, 0);
});

test('source and compiled public identities require maker name and reference', () => {
  for (const field of ['official_name', 'reference_number']) {
    const copy = structuredClone(seed);
    copy.entries[0].publication.value = 'public';
    delete copy.entries[0][field];
    assert.throws(() => project(copy), new RegExp('rolex-126710blnr · ' + field + ' · Public identity'));
    copy.entries[0].publication.value = 'seed_after_approval';
    const config = copy.entries[0].configurations[0];
    config.publication.value = 'public';
    delete config[field];
    assert.throws(() => project(copy), new RegExp(oyster + ' · ' + field + ' · Public identity'));
    const compiled = { ...lookup('Batman').records[0], [field]: '' };
    assert.throws(() => assertIdentity(compiled), new RegExp(oyster + ' · ' + field + ' · Public identity'));
  }
  for (const record of data.index.records) assertIdentity(record, labels);
});

test('approved nickname notes are separate from complete proper titles and placeholders', () => {
  const expected = {
    Batman: 'Rolex GMT-Master II 126710BLNR, Oyster bracelet',
    Batgirl: 'Rolex GMT-Master II 126710BLNR, Jubilee bracelet',
    Coke: 'Rolex GMT-Master II 16710, red and black bezel',
    Pepsi: 'Rolex GMT-Master II 16710, red and blue bezel'
  };
  for (const [label, title] of Object.entries(expected)) {
    const result = lookup(label);
    assert.equal(result.alias, label);
    assert.equal(titleFor(result.records[0]), title);
    assert.equal(placeholderFor(result.records[0]), 'Illustration unavailable for ' + title);
    for (const field of ['title', 'heading', 'link text', 'id', 'file name', 'sort key']) {
      assertNicknameFree(result.records[0].id, field, title, labels);
      assert.throws(() => assertNicknameFree(result.records[0].id, field, 'Preferred ' + label + ' Watch', labels),
        /Collector nickname in identity text/);
    }
  }
});

test('held, unknown, private and unapproved identities do not enter compiled cards or counts', () => {
  const spectrum = data.index.records.map(record => record.id);
  for (const id of [
    'rolex-6239-exotic-dial', 'casio-f91w-1', 'omega-st-145022', 'omega-st-145022-71', 'omega-st-145022-74',
    'omega-st-145022-76', 'omega-st-145022-78', 'sample-unidentified-configuration', 'rolex-116610lv-green-bezel-green-dial'
  ]) assert.ok(!spectrum.includes(id), id);
  assert.deepEqual(ids(lookup('145.022-69')), ['omega-st-145022-69']);
  assert.deepEqual(ids(lookup('ST 145.022-68')), ['omega-st-145022-68']);
  assert.equal(titleFor(lookup('145.022-69').records[0]), 'Omega Speedmaster 145.022-69');
  assert.equal(lookup('145.022-69ST').records.length, 0);
  assert.equal(lookup('ST 145.022').records.length, 0);
  assert.equal(lookup('6239').records.length, 0);
  assert.ok(!JSON.stringify(data).includes('owner_notes'));
});

test('specimen facts are scoped and held family and alternative code remain held', () => {
  const omega = seed.entries.find(entry => entry.id.value === 'omega-st-145022');
  assert.equal(omega.family.status, 'needs_source');
  assert.equal(omega.source_model_name.value, 'Speedmaster');
  const reference = source('omega-st-145022-69');
  assert.equal(reference.reference_number.value, '145.022-69');
  assert.equal(reference.alternate_product_code.value, '145.022-69ST');
  assert.equal(reference.alternate_product_code.status, 'needs_source');
  assert.equal(reference.lifecycle.status, 'assigned');
  assert.deepEqual(reference.production_coverage.value, { specimen_sale: { date: '1970-08-26', place: 'Virgin Islands' } });
  assert.equal(source('omega-2576-white-gold-specimen').case_material.value, '18K white gold');
  assert.deepEqual(source('rolex-16710-red-black').production_coverage.value, { specimen_year: 1995, precision: 'circa' });
  assert.match(seed.sources.R4.url, /\/auction\/2024\//);
});

test('protected images and undocumented mappings are rejected', () => {
  const images = ['rolex-submariner.webp', 'rolex-datejust.webp', 'rolex-daytona.webp', 'tissot-prx-40.webp', 'seiko-5-sports-srpd-lineup.webp'];
  for (const filename of images) {
    const path = '/assets/img/watches/' + filename;
    assert.throws(() => assertImageBinding(oyster, { path }), /Protected asset does not match this configuration/);
    assert.throws(() => assertImageBinding(oyster, { path }, { [path]: { configuration_id: oyster } }), /rights or exact configuration evidence/);
  }
  assert.ok(seed.entries.flatMap(entry => entry.configurations).every(config => config.image.status === 'needs_source' && !config.image.value));
});

test('future approved price validation applies freshness, exact shape and rendering policy', () => {
  const original = samplePrice(oyster);
  const price = {
    ...original, checked_on: '2026-12-01', status: 'verified',
    us_browser_review: 'Sample browser review', second_review: 'Sample independent review'
  };
  const checked = new Date(price.checked_on + 'T00:00:00Z');
  const dateAfter = days => new Date(checked.getTime() + days * 86400000).toISOString().slice(0, 10);
  const exact = dateAfter(PROPOSED_PRICE_FRESHNESS_DAYS);
  assert.deepEqual(visiblePrice(price, oyster, exact, true), {
    amount_minor: price.amount_minor, currency: price.currency, checked_on: price.checked_on, label: 'Maker list price'
  });
  assert.equal(visiblePrice(price, oyster, exact), null);
  assert.equal(visiblePrice(price, oyster, dateAfter(PROPOSED_PRICE_FRESHNESS_DAYS + 1), true), null);
  assert.equal(priceRejection(price, oyster, dateAfter(-1)), 'Future check date');
  assert.equal(priceRejection({ ...price, checked_on: '' }, oyster, exact), 'Missing or invalid check date');
  assert.equal(priceRejection({ ...price, market: 'GB' }, oyster, exact), 'Wrong market or currency');
  assert.equal(priceRejection({ ...price, currency: 'GBP' }, oyster, exact), 'Wrong market or currency');
  assert.equal(priceRejection({ ...price, type: 'auction' }, oyster, exact), 'Unsupported price label');
  assert.equal(priceRejection({ ...price, type: 'msrp' }, oyster, exact), 'Unsupported price label');
  assert.equal(priceRejection({ ...price, withdrawn: true }, oyster, exact), 'Withdrawn listing');
  assert.equal(priceRejection(price, jubilee, exact), 'Wrong configuration');
  assert.equal(priceRejection({ ...price, second_review: price.us_browser_review }, oyster, exact), 'Missing independent review');

  const approved = visiblePrice(price, oyster, exact, true);
  assertPriceProjection(price, approved, oyster, exact);
  for (const key of ['amount_minor', 'checked_on', 'currency']) {
    assert.throws(() => assertPriceProjection(price, { ...approved, [key]: null }, oyster, exact),
      new RegExp(oyster + ' · ' + key + ' · Rendered price differs'));
  }
  assert.throws(() => assertPriceProjection(price, approved, oyster, dateAfter(PROPOSED_PRICE_FRESHNESS_DAYS + 1)), /Expired check date/);
});

test('duplicate IDs and out of scope editorial claims fail at the source', () => {
  const copy = structuredClone(seed);
  copy.entries.push(copy.entries[0]);
  assert.throws(() => project(copy), /Missing or duplicate ID/);
  copy.entries.pop();
  copy.entries[0].configurations[0].official_name = { status: 'editorial_approved', value: 'GMT-Master II', source_ids: ['W'] };
  assert.throws(() => project(copy), /Outside the recorded editorial decision/);
});

test('versioned manifest verifies bytes and hashes and retains the previous release', async () => {
  const root = await mkdtemp(join(tmpdir(), 'catalogue-fixture-'));
  try {
    const sizes = await compile(root);
    const first = JSON.parse(await readFile(join(root, 'manifest.json')));
    assert.equal(first.schema_version, 1);
    assert.ok(first.published_at.endsWith('Z'));
    assert.ok(sizes['script total'].bytes <= 30 * 1024);
    assert.ok(sizes['script total'].gzip_bytes <= 12 * 1024);
    for (const entry of Object.values(first.files)) {
      const payload = await readFile(join(root, entry.path));
      assert.equal(payload.length, entry.bytes);
      assert.equal(createHash('sha256').update(payload).digest('hex'), entry.sha256);
    }
    const changed = structuredClone(seed);
    changed.entries[0].configurations[0].publication.value = 'review_queue';
    await compile(root, changed);
    const second = JSON.parse(await readFile(join(root, 'manifest.json')));
    assert.notEqual(second.catalog_version, first.catalog_version);
    assert.equal(second.previous.catalog_version, first.catalog_version);
    assert.deepEqual(JSON.parse(await readFile(join(root, second.previous.files['index.json'].path))), data.index);
    assert.throws(() => verifyBudget('index', Buffer.alloc(64 * 1024 + 1), 'index.json'), /Exceeds index budget/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
