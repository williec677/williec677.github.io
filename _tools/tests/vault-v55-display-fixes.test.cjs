'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');

test('Item 7a: app/app.js includes phone display fixes (immediate cached thumb, completion guard, post-tools render)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app/app.js'), 'utf8');
  assert.ok(src.includes('if (catalogue && toolsReady())') || src.includes('if (catalogue && completion)'),
    'render() must guard completion before calling completion(catalogue, watches)');
  assert.ok(src.includes('if (catalogue && !privateDataHidden()) render();'),
    'loadCatalogueTools() must re-render once catalogue tools load');
  const qIdx = src.indexOf('function queueCollectionPhoto(slot, watch)');
  assert.ok(qIdx >= 0);
  const qBlock = src.slice(qIdx, qIdx + 500);
  assert.ok(qBlock.includes('if (photos?.thumb(watch.id))'),
    'queueCollectionPhoto must render cached thumbs immediately');
});

test('Item 7b: collector-vault.js does not show a zero count or empty list beside the protected message', () => {
  const src = fs.readFileSync(path.join(ROOT, 'assets/js/collector-vault.js'), 'utf8');
  const rIdx = src.indexOf('function render()');
  assert.ok(rIdx >= 0);
  const rBlock = src.slice(rIdx, rIdx + 1200);
  assert.ok(rBlock.includes('isProtected()'),
    'render() must check isProtected() so zero count / empty list are hidden beside the protected message');
  assert.ok(rBlock.includes('watch-count'),
    'render() must replace the 0 watch count when protected');
});
