'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

test('market-tiers-async.html is consolidated into market-tiers.html', () => {
  assert.ok(!fs.existsSync(path.join(root, '_includes/market-tiers-async.html')));
  for (const page of ['watches/index.html', 'market-intelligence/index.html']) {
    const html = read(page);
    assert.ok(html.includes('{% include market-tiers.html src="/app/observations.json" %}'), page + ' must use market-tiers.html with src');
    assert.ok(!html.includes('market-tiers-async.html'), page + ' must not reference market-tiers-async.html');
  }
});

test('external variant price data loads lazily, not on initial page load', () => {
  const include = read('_includes/market-tiers.html');
  const external = include.split('{%- else %}')[0];
  assert.match(external, /\{%- if include\.src %\}/);
  // Exactly one fetch call, and it lives inside load(), which only runs from explicit interaction triggers.
  assert.equal((external.match(/fetch\(/g) || []).length, 1);
  const loadBody = external.slice(external.indexOf('function load()'), external.indexOf('function watch()'));
  assert.ok(loadBody.includes("fetch(source, { credentials: 'omit' })"), 'fetch must be inside load()');
  assert.ok(!external.slice(external.indexOf('function watch()')).includes('fetch('), 'watch() must not fetch');
  assert.match(external, /\n\s*watch\(\);\s*\n/, 'startup only arms the lazy triggers');
  assert.ok(!/DOMContentLoaded/.test(external));
  for (const type of ['focus', 'pointerdown', 'mousedown', 'touchstart', 'click', 'keydown']) {
    assert.ok(external.includes("'" + type + "'"), 'missing interaction trigger ' + type);
  }
  assert.ok(!include.includes('IntersectionObserver'), 'scrolling must never trigger the price data request');
  assert.ok(!/\bscroll\b|onscroll|addEventListener\(\s*['"]scroll/.test(external), 'no scroll based trigger');
  assert.ok(external.includes('if (pending) return pending;'), 'fetch must be deduplicated');
  assert.ok(!include.includes('7,046'), 'loading copy must not hardcode a price count');
  assert.ok(external.includes("'Loading official US prices...'"), 'evergreen loading copy');
  assert.ok(!/Loading[^'"]*[-\u2013\u2014]/.test(external), 'loading copy must not use dash punctuation');
  assert.ok(external.includes('Unable to load verified price comparisons right now.'));
});

test('inline tier data behavior is preserved when src is not passed', () => {
  const include = read('_includes/market-tiers.html');
  const inline = include.split('{%- else %}')[1];
  assert.ok(inline.includes('<script type="application/json" id="tier-data">'));
  assert.ok(!inline.includes('fetch('));
});

test('built pages keep the lazy loader and no inline price blob', t => {
  const siteDir = process.env.SITE_DIR;
  if (!siteDir) {
    t.diagnostic('Set SITE_DIR to verify built tier picker pages.');
    return;
  }
  for (const page of ['watches/index.html', 'market-intelligence/index.html']) {
    const html = fs.readFileSync(path.join(siteDir, page), 'utf8');
    assert.ok(!html.includes('id="tier-data"'), page);
    assert.ok(html.includes('const source = "/app/observations.json";'), page);
    assert.ok(html.includes('selector.addEventListener(type, load'), page);
    assert.ok(!html.includes('await fetch("/app/observations.json"'), page + ' must not fetch eagerly');
  }
});
