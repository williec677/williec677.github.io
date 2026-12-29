'use strict';
// Audit 4 Finding 1 on the public pages: "Download a backup" in My Collection on /watch-search/
// saves a records only JSON file, so it must not set the complete backup date that the
// Collector's Vault app at /app/ reads from the same browser storage.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../../watch-search/collection.js'), 'utf8');

test('My Collection download on watch search never marks the collection as backed up', () => {
  const from = source.indexOf('async function download(state, status)');
  const to = source.indexOf('\nfunction saved(', from);
  assert.ok(from >= 0 && to > from);
  const download = source.slice(from, to);
  assert.doesNotMatch(download, /markBackedUp/);
  assert.match(download, /Your backup is ready to download\./);
  assert.doesNotMatch(source, /markBackedUp/);
});
