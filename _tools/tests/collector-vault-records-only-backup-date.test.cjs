'use strict';
// Audit 4 Finding 1 on the public pages: Export JSON on /collector-vault/ saves records,
// photos and Wrist Check data, not the whole Vault, so it must not set the complete backup
// date that the Collector's Vault app at /app/ reads from the same browser storage.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../../assets/js/collector-vault.js'), 'utf8');

test('Export JSON on the collector vault register never marks the collection as backed up', () => {
  const from = source.indexOf('async function download(format)');
  const to = source.indexOf("byId('export-json')", from);
  assert.ok(from >= 0 && to > from);
  assert.doesNotMatch(source.slice(from, to), /markBackedUp/);
  assert.doesNotMatch(source, /markBackedUp/);
});
