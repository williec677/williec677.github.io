'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const load = name => JSON.parse(fs.readFileSync(path.join(root, '_data/market', name + '.json'), 'utf8'));
const retail = load('retail'), auctions = load('auctions'), editorial = load('editorial');
const all = [...retail, ...auctions, ...editorial];
const posts = new Set(fs.readdirSync(path.join(root, '_posts'))
  .filter(name => /^\d{4}-\d{2}-\d{2}-.+\.md$/.test(name))
  .map(name => '/' + name.slice(11,-3) + '/'));

function text(value, label) {
  assert.equal(typeof value, 'string', label);
  assert.ok(value.trim(), label);
}
function date(value, label) {
  assert.match(value, /^\d{4}-\d{2}-\d{2}$/, label);
  const parsed = new Date(value + 'T00:00:00Z');
  assert.ok(Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value, label);
}
function link(value, label) {
  const url = new URL(value);
  assert.equal(url.protocol,'https:', label);
  assert.ok(url.pathname.length > 1 && !url.username && !url.password, label);
  return url;
}
function price(row) {
  assert.ok(Number.isFinite(row.price) && row.price > 0 && Math.abs(Math.round(row.price * 100) / 100 - row.price) < 1e-8, row.id);
}

test('market records have unique stable IDs, a named source, verification date and relevant asset attribution', () => {
  assert.equal(new Set(all.map(row => row.id)).size, all.length);
  for (const row of all) {
    assert.match(row.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    for (const key of ['brand','model','category','source_url']) text(row[key], row.id + ' ' + key);
    assert.ok(row.reference === null || (typeof row.reference === 'string' && row.reference.trim()), row.id + ' reference');
    date(row.verified, row.id);
    if (row.article_url) assert.ok(posts.has(row.article_url), row.id + ' linked story');
    if (row.image) {
      assert.match(row.image, /^\/assets\/img\/[a-zA-Z0-9/_%.\-]+$/);
      assert.ok(!row.image.includes('..') && fs.existsSync(path.join(root, row.image)), row.id + ' image');
      text(row.credit, row.id + ' credit');
    }
  }
});
test('retail records carry manufacturer sources, one current observation per reference, and US prices', () => {
  const current = new Set();
  for (const row of retail) {
    link(row.source_url, row.id);
    text(row.reference, row.id);
    price(row);
    assert.ok(['Listed US price', row.historical ? 'Historical official MSRP' : 'Official MSRP'].includes(row.price_label), row.id);
    if (row.historical) { date(row.observed, row.id); continue; }
    const key = row.brand.toLowerCase() + '/' + row.reference.toUpperCase();
    assert.ok(!current.has(key), key);
    current.add(key);
  }
});
test('auction records contain a direct house lot, published USD result, date, premium terms and permission source', () => {
  const seen = new Set();
  for (const row of auctions) {
    const url = link(row.source_url,row.id);
    assert.ok(!seen.has(url.href), 'duplicate lot URL');
    seen.add(url.href);
    link(row.permission_url,row.id);
    text(row.house,row.id);
    assert.ok(String(row.lot ?? '').trim(), row.id + ' lot');
    text(row.premium,row.id + ' published premium treatment');
    date(row.date,row.id);
    assert.equal(row.currency,'USD');
    price(row);
  }
});
test('editorial research points to original Journal articles without importing valuations', () => {
  for (const row of editorial) {
    assert.equal(row.source_url, row.article_url, row.id);
    assert.ok(posts.has(row.source_url), row.id);
    assert.equal(row.price, undefined, row.id);
  }
});
