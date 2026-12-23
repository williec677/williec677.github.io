'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const MAX_RAW_HTML_BYTES = 150 * 1024;

test('market-intelligence source defers variant price data instead of inlining prices.json', () => {
  const page = fs.readFileSync(path.join(root, 'market-intelligence/index.html'), 'utf8');
  assert.ok(page.includes('{% include market-tiers.html src="/app/observations.json" %}'));
  assert.ok(!page.includes('market-tiers-async.html'));
  assert.ok(!page.includes('site.data.market.prices'));
  assert.ok(!fs.existsSync(path.join(root, '_includes/market-tiers-async.html')), 'market-tiers-async.html was consolidated into market-tiers.html');

  const include = fs.readFileSync(path.join(root, '_includes/market-tiers.html'), 'utf8');
  assert.ok(include.includes("fetch(source, { credentials: 'omit' })"));
  assert.ok(!include.split('{%- else %}')[0].includes('id="tier-data"'));
  assert.ok(!include.split('{%- else %}')[0].includes('site.data.market.prices'));
});

test('built market-intelligence HTML stays slim and preserves SEO metadata and data integrity', t => {
  const workflowSite = path.resolve(root, '../pr_site');
  const siteDir = process.env.SITE_DIR || (fs.existsSync(path.join(workflowSite, 'market-intelligence/index.html')) ? workflowSite : null);
  if (!siteDir) {
    t.diagnostic('Set SITE_DIR to verify built market-intelligence HTML weight and metadata.');
    return;
  }

  const htmlPath = path.join(siteDir, 'market-intelligence/index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const rawBytes = Buffer.byteLength(html, 'utf8');

  assert.ok(
    rawBytes < MAX_RAW_HTML_BYTES,
    'Expected market-intelligence/index.html to stay under ' + MAX_RAW_HTML_BYTES + ' bytes, got ' + rawBytes + ' bytes'
  );
  assert.ok(!html.includes('id="tier-data"'), 'Inline #tier-data blob must not be embedded in HTML');
  assert.ok(html.includes('const source = "/app/observations.json";'), 'Tier picker must point to /app/observations.json');

  // Preserve SEO-critical SSR HTML and head metadata
  assert.match(html, /<link[^>]+rel="canonical"[^>]+href="https:\/\/mrtictoctalk\.com\/market-intelligence\/"/i);
  assert.match(html, /<meta[^>]+property="og:title"/i);
  assert.match(html, /<meta[^>]+property="og:description"/i);
  assert.match(html, /<meta[^>]+name="twitter:card"/i);
  assert.match(html, /<script[^>]+type="application\/ld\+json"/i);
  assert.match(html, /<h1[\s>]/i);

  // Externalized JSON payload matches source data
  const sourcePrices = JSON.parse(fs.readFileSync(path.join(root, '_data/market/prices.json'), 'utf8'));
  const builtPrices = JSON.parse(fs.readFileSync(path.join(siteDir, 'app/observations.json'), 'utf8'));
  assert.deepEqual(builtPrices, sourcePrices);
  assert.ok(builtPrices.length > 0);
});
