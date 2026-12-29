'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'collector-vault', 'index.html'), 'utf8');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'js', 'collector-vault.js'), 'utf8');

test('collector-vault pauses import with plain text and exposes no import controls', () => {
  assert.ok(html.includes('Import is paused for now. Keep your backup file.'));
  assert.doesNotMatch(html, /id="import-file"|id="import-mode"|id="import-apply"/);
  assert.doesNotMatch(src, /import-file|import-mode|import-apply|\.restore\(/);
});
