'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

test('reloadCollection does not read storage or write a false storage-unavailable status while the Vault is locked', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app/app.js'), 'utf8');
  const start = src.indexOf('function reloadCollection()');
  assert.ok(start >= 0, 'reloadCollection function should exist in app/app.js');
  const body = src.slice(start, start + 400);
  const lockGuard = body.indexOf('if (isLocked()) return;');
  const ensureIdx = body.indexOf('ensureStore()');
  assert.ok(
    lockGuard > 0 && lockGuard < ensureIdx,
    'reloadCollection must return early when isLocked() is true so locked boots do not call db.load() and leave "Browser storage is unavailable. Allow site storage and try again." in #status after unlock'
  );
});
