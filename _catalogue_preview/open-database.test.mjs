import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { checkOpenDatabase, compile, seed } from './compile.mjs';
import { MAKER_EVIDENCE, matchOpen, OPEN_EVIDENCE, openEntries } from './model.mjs';

const residualSpec = /\b(?:steel|gold|titanium|platinum|bronze|ceramic|carbon[\s-]+fiber|silver[\s-]+plated|pvd|two[\s-]+tone|rolesor|mother[\s-]+of[\s-]+pearl|tantalum|dlc|ros[ée]gold|rotgold|gelbgold|wei(?:ß|ss)gold|edelstahl|stahl|platin|titane|nacre|\d+(?:[.,]\d+)?\s*(?:mm|bar|atm))\b/i;

test('the compiled open catalogue carries only flagged identities and alternate references', async () => {
  const root = await mkdtemp(join(tmpdir(), 'open-catalogue-fixture-'));
  try {
    const sizes = await compile(root);
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json')));
    assert.equal(manifest.publication, 'local_sample');
    const directory = JSON.parse(await readFile(join(root, manifest.files['open_directory.json'].path)));
    const brands = new Map();
    const claimed = new Map();
    const makerRead = [];
    const legacy = new Set(seed.entries.flatMap(entry => [entry, ...entry.configurations]
      .flatMap(item => [item.reference_number?.value, item.maker_product_code?.value].filter(Boolean))
      .map(reference => entry.maker.value + ':' + reference.toLowerCase())));
    for (const [brandIndex, [maker, parts]] of directory.entries()) {
      assert.ok(!brands.has(maker), maker + ' duplicate brand');
      assert.ok(parts.length, maker + ' has no identities');
      const records = [];
      for (const [part, [bytes, hash]] of parts.entries()) {
        const path = 'releases/' + manifest.catalog_version + '/open_' + brandIndex + '_' + part + '.json';
        const raw = await readFile(join(root, path));
        assert.equal(raw.length, bytes);
        assert.equal(createHash('sha256').update(raw).digest('hex'), hash);
        const compressed = await readFile(join(root, path + '.gz'));
        assert.equal(compressed.length, sizes[path].gzip_bytes);
        assert.ok(gunzipSync(compressed).equals(raw));
        const shard = JSON.parse(raw);
        assert.deepEqual(Object.keys(shard).sort(), ['evidence', 'records', 'reviewer']);
        assert.ok([OPEN_EVIDENCE, MAKER_EVIDENCE].includes(shard.evidence));
        assert.equal(shard.reviewer, null);
        for (const row of shard.records) {
          assert.equal(row.length, 4, maker + ' identity projection');
          const [family, name, reference, aliases] = row;
          assert.equal(typeof family, 'string');
          assert.ok(name.trim() && reference.trim(), maker + ' ' + reference);
          assert.doesNotMatch(name, residualSpec, maker + ' ' + reference);
          assert.ok(Array.isArray(aliases));
          if (maker !== 'Christopher Ward') assert.ok(aliases.length <= 4);
          assert.ok(!legacy.has(maker + ':' + reference.toLowerCase()), maker + ' ' + reference + ' overlaps a seed');
        }
        records.push(...openEntries(maker, shard));
      }
      for (const [record] of records) {
        assert.deepEqual(Object.keys(record).sort(), [
          'evidence', 'family', 'id', 'maker', 'official_name', 'reference_number', 'reviewer', 'search_variants'
        ]);
        if (record.evidence === MAKER_EVIDENCE) makerRead.push(record);
        else assert.equal(record.evidence, OPEN_EVIDENCE);
        assert.equal(record.reviewer, null);
        const id = record.id.toLowerCase();
        assert.ok(!claimed.has(id), id);
        claimed.set(id, record);
      }
      brands.set(maker, records);
    }
    const dropdown = new Set([...brands.keys(), ...manifest.brands.map(brand => brand.name)]);
    assert.equal(dropdown.size, 207);
    assert.equal(brands.size, 207);
    assert.equal(claimed.size, 41238);
    assert.equal(makerRead.length, 901);
    assert.equal(claimed.size - makerRead.length, 40337);
    for (const [brand, count] of Object.entries({
      Casio: 122, Seiko: 360, 'Grand Seiko': 140, 'Christopher Ward': 157, Citizen: 1, Tissot: 2097, Direnzo: 23
    })) assert.equal(brands.get(brand).length, count, brand);
    for (const brand of ['Autodromo', 'Baltic', 'Bulova', 'Mermont']) assert.ok(!dropdown.has(brand), brand);
    let seedCount = 0;
    for (const { name, indexes } of manifest.brands) {
      assert.ok(dropdown.has(name), name);
      for (const index of indexes) {
        const { records } = JSON.parse(await readFile(join(root, manifest.files[index].path)));
        assert.ok(records.every(record => record.maker === name && !record.evidence), name);
        seedCount += records.length;
      }
    }
    assert.equal(seedCount, 11);
    const imported = JSON.parse(await readFile(new URL('./maker_identities.json', import.meta.url)));
    const wardGroups = new Set();
    for (const [maker, rows] of Object.entries(imported.brands)) {
      for (const [, , reference] of rows) {
        const match = matchOpen(brands.get(maker), reference, 20);
        assert.equal(match.mode, 'exact', maker + ' ' + reference);
        assert.equal(match.records[0].evidence, MAKER_EVIDENCE, maker + ' ' + reference);
        if (maker === 'Christopher Ward') wardGroups.add(match.records[0].id);
      }
    }
    assert.equal(wardGroups.size, 153);
    assert.equal(matchOpen(brands.get('Rolex'), 'm126900-0001', 20).records[0].reference_number, '126900-0001');
    assert.equal(matchOpen(brands.get('Rolex'), 'datejust', 8).records.length, 8);
    const broad = matchOpen(brands.get('Omega'), 'seamaster', 20);
    assert.equal(broad.records.length, 20);
    assert.ok(broad.total > 20);
    assert.equal(matchOpen(brands.get('Seiko'), 'Batman', 20).mode, 'none');
    assert.equal(matchOpen(brands.get('Seiko'), 'SRP787K1', 20).records[0].reference_number, 'SRP787');
    assert.ok(!claimed.has('rolex:6239'));
    assert.ok(!claimed.has('rolex:116610lv'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('importer removes material suffixes, finish text and sizes from display names', () => {
  const cases = [
    'Test Model Steel/ Green', 'Test Model Gold/ Blue', 'Test Model Titanium/ Black',
    'Test Model Yellow Gold/ Brown', 'Test Model Rose Gold/ White', 'Test Model 42mm',
    '38mm Test Model', 'Test Model 42 mm', 'Test Model (PVD)',
    'Test Model Mother of Pearl', 'Test Model Two-Tone', 'Test Model Rolesor',
    'Test Model Tantalum', 'Test Model gold-plated', 'Test Model Roségold', 'Test Model Titane DLC'
  ];
  const importer = fileURLToPath(new URL('./tools/import-open-database.py', import.meta.url));
  const result = execFileSync('python3', ['-B', '-c', [
    'import json, re, runpy, sys',
    'trim = runpy.run_path(sys.argv[1])["trim_name"]',
    'nicknames = re.compile(r"Batman", re.I)',
    'print(json.dumps([trim(name, nicknames) for name in json.loads(sys.argv[2])]))'
  ].join('\n'), importer, JSON.stringify(cases)], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), Array(cases.length).fill('Test Model'));
});

test('the open snapshot rejects extra columns and human review claims', () => {
  const valid = { evidence: OPEN_EVIDENCE, reviewer: null, brands: { Example: [['Family', 'Name', '123', []]] } };
  checkOpenDatabase(valid);
  assert.throws(() => checkOpenDatabase({ ...valid, evidence: 'verified' }), /open source flag/);
  assert.throws(() => checkOpenDatabase({ ...valid, reviewer: 'Reviewer' }), /null reviewer/);
  valid.brands.Example[0].push({ price: 123, diameter_mm: 20, image_url: 'example' });
  assert.throws(() => checkOpenDatabase(valid), /Invalid identity row/);
});
