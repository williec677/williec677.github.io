import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const json = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const text = path => readFileSync(resolve(root, path), 'utf8');

const manifest = json('watch-search/data/index.json');
const records = manifest.brands.flatMap(brand => brand.files.flatMap(file => json('watch-search/data/' + file)));
const nicknames = json('watch-search/lookup/nicknames.json');
const lookupModule = import('../watch-search/lookup.js');

const APPROVED_STATEMENT =
  'Our catalogue currently includes 17,580 watch versions across 65 brands. Specifications are checked against manufacturer information, authorized retailer listings and documented historical sources where available.';

test('TEST 11–12: Coke separates confirmed and related references without 1675 or non-Coke 16710 bezels', async () => {
  const { createLookup, nicknameMessage } = await lookupModule;
  const lookup = createLookup(records, nicknames);
  const coke = lookup.query('Coke');

  assert.ok(coke.nickname, 'Coke nickname entry exists');
  assert.equal(coke.nickname.available, true, 'Coke is dynamically available');
  assert.equal(coke.nickname.references.includes('1675'), false, 'Coke must not associate 1675 GMT-Master');
  assert.deepEqual(coke.watches.map(r => r.id), ['rolex-16760']);
  assert.deepEqual(coke.related.map(r => r.id), ['rolex-16710']);
  const msg = nicknameMessage(coke.nickname);
  assert.doesNotMatch(msg, /don't list that one yet/i, 'Available Coke must not show unavailable message');
  assert.match(msg, /16760.*1 watch listed.*16710: related reference/);
  assert.match(msg, /Confirm the bezel before treating it as a Coke/);
  assert.doesNotMatch(msg, /Pepsi|16710 is (?:a |confirmed )?Coke/i);

  // Non-Coke 16710 bezel configs (Pepsi blue/red or all-black LN) must NOT be classified as Coke
  const base16710 = records.find(r => r.reference === '16710');
  const synthetic = [
    { ...base16710, id: 'syn-16710-coke', bezel: 'Two-colour black and red 24-hour' },
    { ...base16710, id: 'syn-16710-pepsi', bezel: 'Two-colour blue and red 24-hour' },
    { ...base16710, id: 'syn-16710-ln', bezel: 'Black 24-hour ceramic' },
    { ...base16710, id: 'unknown', bezel: '' },
    { ...base16710, id: 'model', model: 'GMT-Master II Coke' },
    { ...base16710, id: 'mixed', model: 'Pepsi', bezel: 'Red and black' },
    { ...base16710, id: 'older', reference: '1675', bezel: 'Red and black' },
    records.find(r => r.reference === '16760')
  ];
  const synCoke = createLookup(synthetic, nicknames).query('Coke');
  assert.deepEqual(synCoke.watches.map(r => r.id).sort(), ['model', 'rolex-16760', 'syn-16710-coke']);
  assert.deepEqual(synCoke.related.map(r => r.id), ['unknown']);

  // Dynamic availability flips to unavailable if no matching Coke records exist in catalogue
  const withoutCoke = records.filter(r => r.reference !== '16710' && r.reference !== '16760');
  const emptyCoke = createLookup(withoutCoke, nicknames).query('Coke');
  assert.equal(emptyCoke.nickname.available, false);
  assert.equal(emptyCoke.watches.length, 0);
  assert.match(nicknameMessage(emptyCoke.nickname), /don't list that one yet/i);
});

test('Coke related reference link uses a colon and no dash punctuation', async t => {
  const { searchNotes } = await import('../watch-search/search-box.js');
  const lookup = await lookupModule;
  const result = lookup.createLookup(records.filter(r => r.maker === 'Rolex'), nicknames).query('Coke');
  const labels = [];
  const previous = globalThis.document;
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  globalThis.document = { createDocumentFragment: () => ({ append() {} }) };
  searchNotes({ ...lookup, make() {}, link: label => labels.push(label) }, result, 'Coke', []);
  assert.equal(labels.length, 1);
  assert.doesNotMatch(labels[0], /[—–]|\s-\s/);
  assert.equal(labels[0], 'Related reference, bezel not confirmed: Rolex GMT-Master II 16710');
});

test('Section 6: all 19 additional Rolex nicknames are registered, accurate, and dynamically verified', async () => {
  const { createLookup, nicknameMessage } = await lookupModule;
  const lookup = createLookup(records, nicknames);
  const required = [
    ['Pepsi', false, []],
    ['Batman', true, ['116710BLNR', '126710BLNR']],
    ['Batgirl', true, ['126710BLNR']],
    ['Sprite', true, ['126720VTNR']],
    ['Bruce Wayne', true, ['126710GRNR']],
    ['Root Beer', true, ['126711CHNR', '126715CHNR']],
    ['Kermit', true, ['16610LV']],
    ['Starbucks', true, ['126610LV']],
    ['Hulk', true, ['116610LV']],
    ['Cookie Monster', false, []],
    ['Smurf', false, []],
    ['Panda', true, ['126500LN']],
    ['Paul Newman', false, []],
    ['John Mayer', false, []],
    ['Wimbledon', true, ['126234', '126333', '126334']],
    ['James Cameron', true, ['136660']],
    ['Polar', true, ['226570']],
    ['Fat Lady', true, ['16760']],
    ['Sophia Loren', true, ['16760']]
  ];

  for (const [name, expectedAvailable, expectedRefs] of required) {
    const res = lookup.query(name);
    assert.ok(res.nickname, name + ' must exist in nicknames.json');
    assert.equal(res.nickname.nickname, name);
    assert.equal(res.nickname.available, expectedAvailable, name + ' dynamic availability');
    const actualRefs = [...new Set(res.watches.map(r => r.reference))].sort();
    assert.deepEqual(actualRefs, [...expectedRefs].sort(), name + ' matched references');
    const msg = nicknameMessage(res.nickname);
    if (expectedAvailable) {
      assert.doesNotMatch(msg, /don't list that one yet/i, name + ' must not say unavailable');
    } else {
      assert.match(msg, /don't list that one yet/i, name + ' should say unavailable when unlisted');
    }
  }

  // Dial-specific nicknames exclude non-matching dials
  assert.deepEqual(lookup.query('Batgirl').watches.map(r => r.id), ['rolex-m126710blnr-0002']);
  assert.deepEqual(lookup.query('Panda').watches.map(r => r.id), ['rolex-m126500ln-0001']);
  assert.deepEqual(lookup.query('James Cameron').watches.map(r => r.id), ['rolex-m136660-0005']);
  assert.deepEqual(lookup.query('Polar').watches.map(r => r.id), ['rolex-m226570-0001']);
  assert.ok(lookup.query('Wimbledon').watches.every(r => r.dial === 'Slate'));
});

test('TEST 10, 13–15: published nickname IDs agree with Vault and direct references remain searchable', async () => {
  const { createLookup } = await lookupModule;
  const { createFastLookup, decodeSearchShard } = await import('../app/split-search.mjs');
  const shard = json('watch-search/data/search-shards/rolex.json');
  const app = createFastLookup(decodeSearchShard(shard, shard.brand).records, nicknames);
  const web = createLookup(records.filter(r => r.maker === 'Rolex'), nicknames);
  const ids = result => result.watches.map(r => r.id).sort();
  const rolex = nicknames.filter(alias => alias.maker === 'Rolex');
  assert.equal(rolex.length, 20);
  for (const { nickname } of rolex) {
    const result = web.query(nickname);
    const vault = app.query(nickname);
    assert.equal(result.nickname.nickname, nickname);
    assert.equal(vault.nickname.nickname, nickname);
    assert.deepEqual(ids(result), ids(vault), nickname);
  }
  assert.deepEqual(ids(web.query('Batman')), ['rolex-116710blnr', 'rolex-m126710blnr-0002', 'rolex-m126710blnr-0003']);
  assert.deepEqual(ids(web.query('Batgirl')), ['rolex-m126710blnr-0002']);
  for (const name of ['Batman', 'Batgirl']) {
    assert.match(web.query(name).nickname.note, /116710BLNR and 126710BLNR on any bracelet.*Jubilee-bracelet 126710BLNR only/);
  }
  for (const ref of ['16710', '16760']) assert.ok(ids(web.query(ref)).includes('rolex-' + ref));

  // No published 116508 yet. Exercise both the dial and reference restrictions.
  const daytona = { maker: 'Rolex', collection: 'Cosmograph Daytona', reference: '116508', dial: 'Green' };
  const fixture = createLookup([
    { ...daytona, id: 'green' }, { ...daytona, id: 'white', dial: 'White' },
    { ...daytona, id: 'other', reference: '126508' }
  ], nicknames);
  assert.deepEqual(ids(fixture.query('John Mayer')), ['green']);
});

test('TEST 16: all public catalogue snapshots agree with watch-search/data/index.json (17,580 / 65 / 393 Rolex)', async () => {
  const { slug } = await lookupModule;
  assert.equal(manifest.count, 17580);
  assert.equal(manifest.brands.length, 65);
  assert.equal(manifest.brands.find(b => b.name === 'Rolex').count, 393);

  const watchesIndex = text('watches/index.html');
  const rolexIndex = text('watches/rolex/index.html');
  const wsIndex = text('watch-search/index.html');

  assert.ok(!watchesIndex.includes('Rolex<span>377 watches</span>'));
  assert.ok(!rolexIndex.includes('Explore 377 watches'));
  assert.ok(!wsIndex.includes('Rolex, 377 watches'));

  for (const brand of manifest.brands) {
    const s = slug(brand.name);
    const label = brand.count + (brand.count === 1 ? ' watch' : ' watches');
    assert.match(watchesIndex, new RegExp('href="/watches/' + s + '/">[^<]+<span>' + label + '</span>'), 'watches/index.html ' + brand.name);
    assert.match(wsIndex, new RegExp('href="/watches/' + s + '/">[^<]+, ' + label + '</a>'), 'watch-search/index.html ' + brand.name);
    assert.match(text('watches/' + s + '/index.html'), new RegExp('Explore ' + label), 'watches/' + s + '/index.html');
  }
});

test('Section 8: general attribution statement and deterministic record-level source classification', async () => {
  const { SOURCE_CLASSIFICATIONS, catalogueAttribution, classifySource, sourceLinkLabel } = await lookupModule;

  assert.equal(catalogueAttribution(17580, 65), APPROVED_STATEMENT);
  assert.ok(text('watch-search/index.html').includes(APPROVED_STATEMENT), 'watch-search/index.html has approved statement');
  assert.ok(text('watches/index.html').includes(APPROVED_STATEMENT), 'watches/index.html has approved statement');

  // Verify exact 6 labels
  assert.deepEqual(Object.values(SOURCE_CLASSIFICATIONS).sort(), [
    'Authorized retailer',
    'Certified Pre-Owned listing',
    'Historical documentation',
    'Independent reference source',
    'Manufacturer',
    'Unverified information'
  ]);

  // Live 16710 CPO -> Certified Pre-Owned listing
  const ref16710 = records.find(r => r.id === 'rolex-16710');
  assert.equal(classifySource(ref16710), 'Certified Pre-Owned listing');
  assert.equal(sourceLinkLabel(ref16710), 'View Certified Pre-Owned listing');

  // Live official rolex.com -> Manufacturer
  const sub = records.find(r => r.id === 'rolex-m126610ln-0001');
  assert.equal(classifySource(sub), 'Manufacturer');
  assert.equal(sourceLinkLabel(sub), 'See it on the Rolex website');

  // Other 4 classifications
  assert.equal(classifySource({ maker: 'Rolex', source_url: 'https://www.watches-of-switzerland.co.uk/Rolex-Submariner/p/123' }), 'Authorized retailer');
  assert.equal(classifySource({ maker: 'Omega', source_url: 'https://www.omegawatches.com/archive/speedmaster-1969' }), 'Historical documentation');
  assert.equal(classifySource({ maker: 'Rolex', source_url: 'https://example-reference.org/rolex/16710' }), 'Independent reference source');
  assert.equal(classifySource({ maker: 'Rolex', source_url: '' }), 'Unverified information');

  // Every live record classifies cleanly (zero Unverified, 15 CPO, 17,565 Manufacturer)
  const counts = {};
  for (const r of records) {
    const label = classifySource(r);
    counts[label] = (counts[label] ?? 0) + 1;
  }
  assert.equal(counts['Certified Pre-Owned listing'], 15);
  assert.equal(counts['Manufacturer'], 17565);
  assert.equal(counts['Unverified information'] ?? 0, 0);

  // Templates display source classification
  const watchSource = text('_includes/watch-source.html');
  assert.ok(watchSource.includes('Certified Pre-Owned listing'));
  assert.ok(watchSource.includes('Authorized retailer'));
  assert.ok(watchSource.includes('Historical documentation'));
  assert.ok(watchSource.includes('Unverified information'));
  assert.ok(watchSource.includes('class="source-classification"'));
  const collActions = text('watch-search/collection-actions.js');
  assert.ok(collActions.includes("'Source classification'"));
  assert.ok(collActions.includes('classifySource(record)'));
});

test('Rolex nickname filters reject unrelated references and unverified Daytona dials', async () => {
  const { createLookup } = await lookupModule;
  const fixture = (collection, reference, dial = '', bezel = '') => ({
    maker: 'Rolex', collection, reference, dial, bezel, id: reference + dial
  });
  const daytona = 'Cosmograph Daytona';
  const lookup = createLookup([
    fixture('GMT-Master II', '126710BLNR', '', 'Black and blue'),
    fixture('GMT-Master II', '16710', '', 'Black and red'),
    fixture('Submariner', '126619LB'),
    fixture('Submariner', '116619LB'),
    fixture(daytona, '116508', 'Green'),
    fixture(daytona, '116508', 'Black'),
    fixture(daytona, '126508', 'Green'),
    ...['6239', '6241', '6262', '6263', '6264', '6265'].flatMap(ref => [
      fixture(daytona, ref, 'Black'), fixture(daytona, ref, 'Exotic dial')
    ])
  ], nicknames);
  const ids = name => lookup.query(name).watches.map(record => record.id);
  assert.deepEqual(ids('Pepsi'), []);
  assert.deepEqual(ids('Cookie Monster'), ['126619LB']);
  assert.deepEqual(ids('Smurf'), ['116619LB']);
  assert.deepEqual(ids('John Mayer'), ['116508Green']);
  // A dial label alone cannot establish official evidence for a configuration.
  assert.deepEqual(ids('Paul Newman'), []);
});
