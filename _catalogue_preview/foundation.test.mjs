import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compile, project, seed } from './compile.mjs';
import {
  PRIVATE_STORES, REVIEW_UNREVIEWED, assertPublicPreviewPayload, brandId, buildFoundation,
  configurationId, emptyFoundation, emptyPrivateStores, fact, foundationSchema, identityPayload,
  importedEntriesAreUnreviewed, modelId, referenceId, slugId
} from './foundation.mjs';
import { identityDirectory } from './maker-identities.mjs';
import {
  CHOICE_PAGE_SIZE, matchOpen, nextSelection, openEntries, searchWatches, selectionCount, titleFor
} from './model.mjs';
import { previewPolicy } from './policy.mjs';

const { index } = project(seed);

test('stable unique IDs and empty private stores stay separate from identity records', () => {
  assert.equal(foundationSchema.schema_version, 1);
  for (const key of ['brands', 'models', 'references', 'configurations', ...PRIVATE_STORES]) {
    assert.ok(foundationSchema.required.includes(key), key);
  }
  assert.equal(slugId('GMT-Master II'), 'gmt-master-ii');
  assert.equal(brandId('Rolex'), 'brand:rolex');
  assert.equal(modelId('Rolex', 'GMT-Master II'), 'model:rolex:gmt-master-ii');
  assert.equal(referenceId('Rolex', '126710BLNR'), 'reference:rolex:126710blnr');
  assert.equal(configurationId('rolex-126710blnr-oyster', 'Rolex', '126710BLNR', 'Oyster bracelet'),
    'rolex-126710blnr-oyster');
  assert.equal(configurationId(null, 'Rolex', '126710BLNR', 'Oyster bracelet'),
    'config:rolex:126710blnr:oyster-bracelet');
  const empty = emptyFoundation();
  assert.deepEqual(emptyPrivateStores(), { price_history: [], ownership: [], images: [], inventory: [] });
  assert.deepEqual(Object.keys(identityPayload(empty)).sort(), [
    'brands', 'configurations', 'models', 'references', 'schema_version'
  ]);
  assert.ok(PRIVATE_STORES.every(name => !Object.hasOwn(identityPayload(empty), name)));
  assert.deepEqual(buildFoundation({ seed }), buildFoundation({ seed }));
});

test('imported foundation fields stay unreviewed and seed configuration IDs are preserved', () => {
  const imported = [{
    maker: 'Tissot',
    family: '',
    official_name: 'Example Model',
    reference_number: 'A123',
    aliases: ['A-123'],
    source_url: 'https://www.tissotwatches.com/a',
    read_on: '2026-12-02'
  }];
  const data = buildFoundation({ imported });
  assert.equal(importedEntriesAreUnreviewed(data), true);
  assert.equal(data.brands[0].id, 'brand:tissot');
  assert.equal(data.models[0].id, 'model:tissot:example-model');
  assert.equal(data.references[0].id, 'reference:tissot:a123');
  assert.equal(data.references[0].alternate_formats[0].label, 'A-123');
  assert.equal(data.references[0].alternate_formats[0].review_status, REVIEW_UNREVIEWED);
  assert.ok(data.configurations[0].factory.dial.review_status === REVIEW_UNREVIEWED);
  assert.equal(data.configurations[0].factory.dial.value, null);
  assert.deepEqual(data.price_history, []);
  assert.deepEqual(data.ownership, []);
  assert.deepEqual(data.images, []);
  assert.deepEqual(data.inventory, []);

  const fromSeed = buildFoundation({ seed });
  const oyster = fromSeed.configurations.find(item => item.id === 'rolex-126710blnr-oyster');
  assert.ok(oyster);
  assert.equal(oyster.brand_id, 'brand:rolex');
  assert.equal(oyster.model_id, 'model:rolex:gmt-master-ii');
  assert.equal(oyster.reference_id, 'reference:rolex:126710blnr');
  const nick = fromSeed.references.find(item => item.id === 'reference:rolex:126710blnr')
    .nicknames.find(item => item.label === 'Batman');
  assert.ok(nick);
  assert.ok(!JSON.stringify(identityPayload(fromSeed)).includes('amount_minor'));
  assert.ok(!JSON.stringify(identityPayload(fromSeed)).includes('owner_notes'));
});

test('the compiled preview contains no prices, ownership, inventory or image records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'foundation-preview-'));
  try {
    await compile(root);
    const files = (await readdir(root, { recursive: true })).filter(name => name.endsWith('.json'));
    assert.ok(files.length > 3);
    for (const name of files) {
      const payload = JSON.parse(await readFile(join(root, name), 'utf8'));
      assertPublicPreviewPayload(name, payload);
      const text = JSON.stringify(payload);
      assert.doesNotMatch(text, /"price_history"|"ownership"|"owner_notes"|"inventory"|"amount_minor"|"asking_price"/);
    }
    const foundation = buildFoundation({ seed });
    assert.throws(() => assertPublicPreviewPayload('leak', {
      records: [{ id: 'x', price_history: [fact(1)] }]
    }), /Private data is not allowed in the preview/);
    assert.ok(foundation.price_history);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('selection narrows from model to reference to configuration when several matches exist', () => {
  const gmt = searchWatches(index, 'Rolex', 'GMT-Master', undefined, previewPolicy);
  assert.ok(gmt.records.length > 1);
  const first = nextSelection(gmt.records);
  assert.ok(['model', 'reference', 'configuration'].includes(first.step));
  assert.ok(first.groups.length > 1);
  const narrowed = nextSelection(first.groups[0].records);
  if (first.groups[0].records.length === 1) assert.equal(narrowed.step, 'result');
  else assert.ok(['reference', 'configuration', 'result'].includes(narrowed.step));

  const bare = searchWatches(index, 'Rolex', '126710BLNR', undefined, previewPolicy);
  const configs = nextSelection(bare.records);
  assert.equal(configs.step, 'configuration');
  assert.equal(configs.groups.length, 2);
  assert.deepEqual(new Set(configs.groups.map(group => group.label)), new Set([
    'Rolex GMT-Master II 126710BLNR, Oyster bracelet',
    'Rolex GMT-Master II 126710BLNR, Jubilee bracelet'
  ]));
  const one = nextSelection(configs.groups[0].records);
  assert.equal(one.step, 'result');
  assert.equal(one.groups.length, 1);
  assert.equal(titleFor(one.groups[0].records[0]), configs.groups[0].label);

  const exact = searchWatches(index, 'Rolex', 'Batman', undefined, previewPolicy);
  assert.equal(nextSelection(exact.records).step, 'result');

  const mixed = [
    { id: 'a', maker: 'Rolex', official_name: 'Submariner', family: 'Submariner', reference_number: '124060' },
    { id: 'b', maker: 'Rolex', official_name: 'Submariner', family: 'Submariner', reference_number: '126610LN' },
    { id: 'c', maker: 'Rolex', official_name: 'GMT-Master II', family: 'GMT-Master II', reference_number: '126710BLNR' }
  ];
  const models = nextSelection(mixed);
  assert.equal(models.step, 'model');
  assert.deepEqual(models.groups.map(group => group.label).sort(), ['GMT-Master II', 'Submariner']);
  const refs = nextSelection(models.groups.find(group => group.key === 'Submariner').records);
  assert.equal(refs.step, 'reference');
  assert.deepEqual(refs.groups.map(group => group.key).sort(), ['124060', '126610LN']);
});

const openDatabase = JSON.parse(await readFile(new URL('./open_database/catalogue.json', import.meta.url)));
const makerDatabase = JSON.parse(await readFile(new URL('./maker_identities.json', import.meta.url)));

function importedEntries(maker) {
  const found = identityDirectory(openDatabase, makerDatabase, seed).find(([name]) => name === maker);
  const groups = new Map();
  for (const item of found[1]) {
    if (!groups.has(item.evidence)) groups.set(item.evidence, []);
    groups.get(item.evidence).push(item.row);
  }
  return [...groups].flatMap(([evidence, records]) => openEntries(maker, { evidence, reviewer: null, records }));
}

const contrast = (a, b) => {
  const channel = hex => {
    const value = parseInt(hex, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const lum = colour => {
    const hex = colour.replace('#', '');
    return 0.2126 * channel(hex.slice(0, 2)) + 0.7152 * channel(hex.slice(2, 4)) + 0.0722 * channel(hex.slice(4, 6));
  };
  const values = [lum(a), lum(b)].sort((left, right) => right - left);
  return (values[0] + 0.05) / (values[1] + 0.05);
};

test('the focus outline is a dark site colour with at least 3:1 contrast on ivory and gold', async () => {
  const css = await readFile(new URL('./preview.css', import.meta.url), 'utf8');
  const tokens = Object.fromEntries([...css.matchAll(/--([a-z-]+):\s*(#[0-9A-Fa-f]{3,8})/g)].map(match => [match[1], match[2]]));
  const rule = css.match(/:focus-visible[^{]*\{([^}]+)\}/);
  assert.ok(rule);
  const outline = rule[1].match(/outline:\s*3px\s+solid\s+([^;]+)/);
  assert.ok(outline);
  let colour = outline[1].trim();
  const token = colour.match(/^var\(--([a-z-]+)\)$/);
  if (token) colour = tokens[token[1]];
  assert.equal(colour.toLowerCase(), tokens.charcoal.toLowerCase());
  assert.ok(contrast(colour, tokens.ivory) >= 4.5, contrast(colour, tokens.ivory));
  assert.ok(contrast(colour, tokens.gold) >= 4.5, contrast(colour, tokens.gold));
});

test('Omega seamaster groups every match into all 12 families', () => {
  const limited = matchOpen(importedEntries('Omega'), 'seamaster', 20);
  const all = matchOpen(importedEntries('Omega'), 'seamaster');
  assert.equal(limited.records.length, 20);
  assert.equal(limited.total, 1276);
  assert.equal(all.records.length, 1276);
  assert.equal(all.total, 1276);
  const narrow = nextSelection(limited.records);
  assert.equal(narrow.step, 'model');
  assert.equal(narrow.groups.length, 2);
  const fork = nextSelection(all.records);
  assert.equal(fork.step, 'model');
  const labels = fork.groups.map(group => group.label);
  assert.deepEqual(labels, [
    'Aqua Terra', 'Miscellaneous', 'Museum Collection', 'Railmaster', 'Seamaster', 'Seamaster 120M',
    'Seamaster 300', 'Seamaster Bullhead', 'Seamaster Diver 300M', 'Seamaster Planet Ocean',
    'Seamaster PloProf', 'X-33 / Z-33'
  ]);
  assert.equal(fork.groups.reduce((sum, group) => sum + group.records.length, 0), 1276);
  for (const name of ['Aqua Terra', 'Seamaster Diver 300M', 'Seamaster Planet Ocean', 'Seamaster 300']) {
    assert.ok(labels.includes(name), name);
  }
  const message = selectionCount(fork.step, all.records.length, fork.groups.length);
  assert.equal(message, 'We found 1,276 watches in 12 models.');
  assert.doesNotMatch(message, /try a more specific search/i);
  assert.equal(CHOICE_PAGE_SIZE, 20);
});

test('Christopher Ward C1 grouping uses every exact C1 match and never a C12 watch', () => {
  // Before the exact identifier fix this search returned 48 watches: 20 C1 and 28 C12.
  const limited = matchOpen(importedEntries('Christopher Ward'), 'C1', 20);
  const all = matchOpen(importedEntries('Christopher Ward'), 'C1');
  assert.equal(limited.records.length, 20);
  assert.equal(all.records.length, 20);
  assert.equal(all.total, 20);
  assert.ok(all.records.every(record => record.reference_number.startsWith('C01-')));
  const fork = nextSelection(all.records);
  assert.equal(fork.step, 'model');
  assert.equal(fork.groups.length, 10);
  assert.ok(fork.groups.every(group => group.label.startsWith('C1 ')));
  assert.equal(fork.groups.reduce((sum, group) => sum + group.records.length, 0), 20);
  assert.equal(selectionCount(fork.step, all.records.length, fork.groups.length),
    'We found 20 watches in 10 models.');
});
