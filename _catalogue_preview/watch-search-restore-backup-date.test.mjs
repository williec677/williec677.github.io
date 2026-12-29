import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Audit 4 Finding 1 on the public pages: "Download a backup" in My Collection on /watch-search/
// saves a records only JSON file, so it must not set the complete backup date that the
// Collector's Vault app at /app/ reads from the same browser storage.
// A later Merge or Replace on /watch-search/ or /collector-vault/ must not adopt the date
// written inside such a file either, and a merge that adds records must not keep an older
// complete backup date that no longer covers the collection.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(resolve(root, 'watch-search/collection.js'), 'utf8');
const store = import('../watch-search/collection-store.js');

let queue = Promise.resolve();
Object.defineProperty(navigator, 'locks', { configurable: true, value: {
  request(_, task) {
    const next = queue.then(task);
    queue = next.catch(() => {});
    return next;
  }
} });

function storage() {
  const keys = new Map();
  return {
    get length() { return keys.size; },
    key: index => [...keys.keys()][index] ?? null,
    getItem: key => keys.get(key) ?? null,
    setItem: (key, value) => { keys.set(key, String(value)); },
    removeItem: key => { keys.delete(key); }
  };
}

async function seeded(watches, backedUp) {
  const s = await store;
  const db = s.openCollection(storage());
  for (const watch of watches) await db.add(watch, db.load().revision);
  if (backedUp) await db.markBackedUp(db.load().revision);
  return db;
}

const seamaster = { brand: 'Omega', model: 'Seamaster' };
const submariner = { brand: 'Rolex', model: 'Submariner' };

test('My Collection download on watch search never marks the collection as backed up', () => {
  const from = source.indexOf('async function download(state, status)');
  const to = source.indexOf('\nfunction saved(', from);
  assert.ok(from >= 0 && to > from);
  const download = source.slice(from, to);
  assert.doesNotMatch(download, /markBackedUp/);
  assert.match(download, /Your backup is ready to download\./);
  assert.doesNotMatch(source, /markBackedUp/);
});

test('My Collection download keeps the held or conflicting records warning in its status', () => {
  const from = source.indexOf('async function download(state, status)');
  const to = source.indexOf('\nfunction saved(', from);
  const download = source.slice(from, to);
  assert.match(download, /status\.textContent = \['Your backup is ready to download\.', collectionNotice\(state\)\]/);
});

test('a parsed backup file never carries a complete backup date, and an invalid date is still rejected', async () => {
  const s = await store;
  const saved = await seeded([submariner], false);
  const file = JSON.parse(s.backupText(saved.load(), s.today()));
  assert.equal(file.backed_up_on, s.today());
  assert.equal(s.parseBackup(JSON.stringify(file)).backed_up_on, '');
  assert.equal(s.parseBackup(JSON.stringify(file)).watches.length, 1);
  assert.throws(() => s.parseBackup(JSON.stringify({ ...file, backed_up_on: '2026-02-30' })), /Nothing was changed/);
});

test('Replace from a public page download does not hide the full backup reminder', async () => {
  const s = await store;
  const exported = await seeded([seamaster], false);
  const file = s.backupText(exported.load(), s.today());
  assert.equal(JSON.parse(file).backed_up_on, s.today());
  const db = await seeded([submariner], false);
  assert.equal(s.needsBackup(db.load()), true);
  const restored = await db.restore(s.parseBackup(file), 'replace', db.load().revision);
  assert.equal(restored.backed_up_on, '');
  assert.equal(s.needsBackup(db.load()), true);
  assert.deepEqual(db.load().watches.map(w => w.model), ['Seamaster']);
});

test('Replace from a public page download clears an earlier complete backup date', async () => {
  const s = await store;
  const exported = await seeded([seamaster], false);
  const file = s.backupText(exported.load(), s.today());
  const db = await seeded([submariner], true);
  assert.equal(s.needsBackup(db.load()), false);
  await db.restore(s.parseBackup(file), 'replace', db.load().revision);
  assert.equal(db.load().backed_up_on, '');
  assert.equal(s.needsBackup(db.load()), true);
});

test('Merge that adds a watch never adopts the file date and clears an earlier complete backup date', async () => {
  const s = await store;
  const exported = await seeded([seamaster], false);
  const file = s.backupText(exported.load(), s.today());
  const fresh = await seeded([submariner], false);
  await fresh.restore(s.parseBackup(file), 'merge', fresh.load().revision);
  assert.equal(fresh.load().backed_up_on, '');
  assert.equal(s.needsBackup(fresh.load()), true);
  assert.equal(fresh.load().watches.length, 2);

  const backed = await seeded([submariner], true);
  await backed.restore(s.parseBackup(file), 'merge', backed.load().revision);
  assert.equal(backed.load().backed_up_on, '');
  assert.equal(s.needsBackup(backed.load()), true);
  assert.equal(backed.load().watches.length, 2);
});

test('Merge of records already saved keeps the complete backup date', async () => {
  const s = await store;
  const db = await seeded([submariner], true);
  const file = s.backupText(db.load(), s.today());
  await db.restore(s.parseBackup(file), 'merge', db.load().revision);
  assert.equal(db.load().backed_up_on, s.today());
  assert.equal(s.needsBackup(db.load()), false);
  assert.equal(db.load().watches.length, 1);
});

test('an internal replace that carries the current date keeps it, and stored dates survive reload', async () => {
  const s = await store;
  const db = await seeded([seamaster, submariner], true);
  const current = db.load();
  assert.equal(current.backed_up_on, s.today());
  const kept = await db.restore({ watches: [current.watches[0]], conflicts: current.conflicts, held: current.held,
    backed_up_on: current.backed_up_on }, 'replace', current.revision);
  assert.equal(kept.backed_up_on, s.today());
  assert.equal(db.load().backed_up_on, s.today());
});
