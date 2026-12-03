import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { checkOpenDatabase, compile, seed } from './compile.mjs';
import { matchOpen, OPEN_EVIDENCE, openEntries } from './model.mjs';

test('the compiled open catalogue carries only flagged identities and alternate references', async () => {
  const root = await mkdtemp(join(tmpdir(), 'open-catalogue-fixture-'));
  try {
    const sizes = await compile(root);
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json')));
    assert.equal(manifest.publication, 'local_sample');
    const directory = JSON.parse(await readFile(join(root, manifest.files['open_directory.json'].path)));
    const brands = new Map();
    const claimed = new Map();
    const legacy = new Set(seed.entries.flatMap(entry => [entry, ...entry.configurations]
      .flatMap(item => [item.reference_number?.value, item.maker_product_code?.value].filter(Boolean))
      .map(reference => entry.maker.value + ':' + reference.toLowerCase())));
    for (const [brandIndex, [maker, parts]] of directory.entries()) {
      assert.ok(!brands.has(maker), maker + ' duplicate brand');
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
        assert.equal(shard.evidence, OPEN_EVIDENCE);
        assert.equal(shard.reviewer, null);
        for (const row of shard.records) {
          assert.equal(row.length, 4, maker + ' identity projection');
          const [family, name, reference, aliases] = row;
          assert.equal(typeof family, 'string');
          assert.ok(name.trim() && reference.trim(), maker + ' ' + reference);
          assert.ok(Array.isArray(aliases) && aliases.length <= 4);
          assert.ok(!legacy.has(maker + ':' + reference.toLowerCase()), maker + ' ' + reference + ' overlaps a seed');
        }
        records.push(...openEntries(maker, shard));
      }
      for (const [record] of records) {
        assert.deepEqual(Object.keys(record).sort(), [
          'evidence', 'family', 'id', 'maker', 'official_name', 'reference_number', 'reviewer', 'search_variants'
        ]);
        assert.equal(record.evidence, 'open database, not yet checked against the maker');
        assert.equal(record.reviewer, null);
        const id = record.id.toLowerCase();
        assert.ok(!claimed.has(id), id);
        claimed.set(id, record);
      }
      brands.set(maker, records);
    }
    assert.equal(brands.size, 227);
    assert.equal(claimed.size, 40681);
    for (const [brand, count] of Object.entries({
      Casio: 122, Seiko: 138, 'Grand Seiko': 104, 'Christopher Ward': 4, Citizen: 1, Bulova: 0, Mermont: 0, Direnzo: 0
    })) assert.equal(brands.get(brand).length, count, brand);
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

test('the open snapshot rejects extra columns and human review claims', () => {
  const valid = { evidence: OPEN_EVIDENCE, reviewer: null, brands: { Example: [['Family', 'Name', '123', []]] } };
  checkOpenDatabase(valid);
  assert.throws(() => checkOpenDatabase({ ...valid, evidence: 'verified' }), /open source flag/);
  assert.throws(() => checkOpenDatabase({ ...valid, reviewer: 'Reviewer' }), /null reviewer/);
  valid.brands.Example[0].push({ price: 123, diameter_mm: 20, image_url: 'example' });
  assert.throws(() => checkOpenDatabase(valid), /Invalid identity row/);
});
