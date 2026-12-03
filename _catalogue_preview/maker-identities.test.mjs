import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile, seed } from './compile.mjs';
import { matchOpen, MAKER_EVIDENCE, openEntries } from './model.mjs';

const importer = fileURLToPath(new URL('./tools/import-maker-identities.py', import.meta.url));

async function projectedBrand(root, manifest, maker) {
  const directory = JSON.parse(await readFile(join(root, manifest.files['open_directory.json'].path)));
  const slot = directory.findIndex(([name]) => name === maker);
  assert.notEqual(slot, -1, maker);
  return Promise.all(directory[slot][1].map(async (_, part) =>
    JSON.parse(await readFile(join(root, 'releases', manifest.catalog_version, 'open_' + slot + '_' + part + '.json')))));
}

test('supplied CSV keeps only deduplicated identities with no human review claim', async () => {
  const root = await mkdtemp(join(tmpdir(), 'maker-identities-'));
  try {
    const source = join(root, 'maker_identities.csv');
    const target = join(root, 'maker_identities.json');
    await writeFile(source, [
       'Brand,Model Name,Reference Number,source_url,date_checked,Price,Image,Case',
      'Tissot,Tissot Example Model 42mm,A123,https://www.tissotwatches.com/a,2026-12-02,945,photo.webp,steel',
      'tissot,"Example Model, Edition",a123,https://www.tissotwatches.com/a,2026-12-02,933,other.webp,gold',
      'Tissot,Another Model,A124,https://www.tissotwatches.com/b,2026-12-02,111,also.webp,platinum',
      'Tissot,Unknown,,https://www.tissotwatches.com/b,2026-12-02,411,yes.webp,gold',
      'Tissot,Different Model,unknown,https://www.tissotwatches.com/b,2026-12-02,0,,'
    ].join('\n'));
    const counts = JSON.parse(execFileSync('python3', ['-B', importer, source, '--output', target], { encoding: 'utf8' }));
    const result = JSON.parse(await readFile(target));
    assert.equal(counts.source_rows, 5);
    assert.equal(counts.duplicate_rows, 1);
    assert.equal(counts.distinct_identities, 2);
    assert.equal(counts.held_rows, 2);
    assert.deepEqual(result, {
      evidence: MAKER_EVIDENCE, reviewer: null,
      brands: { Tissot: [['', 'Another Model', 'A124', []], ['', 'Example Model', 'A123', []]] }
    });
    assert.doesNotMatch(JSON.stringify(result), /verified|945|photo\.webp|42mm|platinum/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('only matching Christopher Ward reference families collapse and all band references remain searchable', async () => {
  const root = await mkdtemp(join(tmpdir(), 'maker-projection-'));
  try {
    const supplied = {
      evidence: MAKER_EVIDENCE, reviewer: null,
      brands: {
        'christopher ward': [
          ['', 'C60 Trident Pro 600', 'C60-38ADA2-S0RK0-B0', []],
          ['', 'C60 Trident Pro 600', 'C60-38ADA2-S0RK0-RBB', []],
          ['', 'C60 Trident Pro 600', 'C60-38ADA2-S0GK0-B0', []]
        ],
        Rolex: [['', 'Example Seed Overlap', '126710BLNR', []],
          ['', 'Example Historical Overlap', 'm116610LV-0001', []],
          ['', 'Example Maker Identity', '126900-0001', []]]
      }
    };
    await compile(root, seed, supplied);
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json')));
    assert.equal(manifest.publication, 'local_sample');
    const ward = await projectedBrand(root, manifest, 'Christopher Ward');
    const wardEntries = ward.flatMap(shard => openEntries('Christopher Ward', shard));
    const group = ['C60-38ADA2-S0RK0-B0', 'C60-38ADA2-S0RK0-RBB', 'C60-38ADA2-S0RK0-RK', 'C60-38ADA2-S0RK0'];
    const chosen = group.map(ref => matchOpen(wardEntries, ref, 20).records);
    for (const records of chosen) {
      assert.equal(records.length, 1);
      assert.equal(records[0].reference_number, 'C60-38ADA2-S0RK0-B0');
      assert.equal(records[0].evidence, MAKER_EVIDENCE);
      assert.equal(records[0].reviewer, null);
    }
    assert.equal(matchOpen(wardEntries, 'C60-38ADA2-S0GK0-B0', 20).records[0].reference_number, 'C60-38ADA2-S0GK0-B0');
    for (const ref of ['C5GWT', 'C5SKS', 'C5SWT']) assert.equal(matchOpen(wardEntries, ref, 20).records[0].reference_number, ref);
    for (const shard of ward) assert.deepEqual(Object.keys(shard).sort(), ['evidence', 'records', 'reviewer']);

    const rolex = await projectedBrand(root, manifest, 'Rolex');
    const rolexEntries = rolex.flatMap(shard => openEntries('Rolex', shard));
    assert.equal(matchOpen(rolexEntries, '126710BLNR', 20).records.length, 0);
    assert.equal(matchOpen(rolexEntries, 'm116610LV-0001', 20).records.length, 0);
    const duplicate = matchOpen(rolexEntries, '126900-0001', 20).records;
    assert.equal(duplicate.length, 1);
    assert.equal(duplicate[0].evidence, MAKER_EVIDENCE);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the committed maker snapshot is an exact reproducible import of 1338 distinct references', async () => {
  const root = await mkdtemp(join(tmpdir(), 'maker-reproduction-'));
  try {
    const csv = fileURLToPath(new URL('./open_database/maker_identities.csv', import.meta.url));
    const target = join(root, 'maker_identities.json');
    const counts = JSON.parse(execFileSync('python3', ['-B', importer, csv, '--output', target], { encoding: 'utf8' }));
    assert.equal(counts.source_rows, 1338);
    assert.equal(counts.distinct_identities, 1338);
    assert.equal(counts.duplicate_rows ?? 0, 0);
    assert.equal(counts.held_source_rows ?? 0, 0);
    assert.equal(counts.held_rows ?? 0, 0);
    assert.ok((await readFile(target)).equals(await readFile(new URL('./maker_identities.json', import.meta.url))));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
