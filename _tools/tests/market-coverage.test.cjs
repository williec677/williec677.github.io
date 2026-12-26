'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const load = name => JSON.parse(read('_data/market/' + name + '.json'));

test('market coverage is computed from the data files, not typed by hand', () => {
  const include = read('_includes/market-coverage.html');
  assert.ok(include.includes('site.data.market.prices'));
  assert.ok(include.includes('site.data.market.auctions'));
  assert.ok(include.includes('site.data.market.retail'));
  assert.ok(!/data-coverage="[a-z-]+">\s*\d/.test(include), 'coverage figures must come from Liquid counts');
  const page = read('market-intelligence/index.html');
  assert.ok(page.includes('{% include market-coverage.html %}'));
});

test('market pages do not advertise auction results while no qualifying auction lots are published', () => {
  const auctions = load('auctions');
  if (auctions.length) return;
  const home = read('index.html');
  const market = read('market-intelligence/index.html');
  assert.ok(!/auction results/i.test(home), 'homepage must not advertise auction results before qualifying lots exist');
  const description = market.match(/^description:.*$/m)[0];
  assert.ok(!/documented auction results/i.test(description), 'market description must not advertise documented auction results');
  assert.ok(!/documented auction results and independent/i.test(market), 'market hero must not advertise documented auction results');
  assert.ok(!/What Watches Have Actually Sold For/.test(market));
});

test('built market coverage matches the published dataset exactly', t => {
  const workflowSite = path.resolve(root, '../pr_site');
  const siteDir = process.env.SITE_DIR || (fs.existsSync(path.join(workflowSite, 'market-intelligence/index.html')) ? workflowSite : null);
  if (!siteDir) {
    t.diagnostic('Set SITE_DIR to verify the built market coverage counts.');
    return;
  }
  const html = fs.readFileSync(path.join(siteDir, 'market-intelligence/index.html'), 'utf8');
  const prices = load('prices');
  const retail = load('retail');
  const auctions = load('auctions');
  const value = key => {
    const match = html.match(new RegExp('data-coverage="' + key + '">([\\s\\S]*?)</td>'));
    assert.ok(match, 'missing coverage value ' + key);
    const cell = match[1].trim();
    // Read the visible text without rewriting markup. A date cell is one <time> element, so take the
    // text between its tags by position. Any other cell must be plain text with no markup at all.
    if (cell.startsWith('<time ') && cell.endsWith('</time>')) {
      const openEnd = cell.indexOf('>');
      const text = openEnd < 0 ? '' : cell.slice(openEnd + 1, cell.length - '</time>'.length);
      assert.ok(openEnd > 0 && !/[<>]/.test(text), 'unexpected markup in coverage value ' + key + ': ' + cell);
      return text.trim();
    }
    assert.ok(!/[<>]/.test(cell), 'unexpected markup in coverage value ' + key + ': ' + cell);
    return cell;
  };
  const dates = prices.map(row => row.observed_date).sort();
  assert.equal(value('variants'), String(prices.length));
  assert.equal(value('references'), String(new Set(prices.map(row => row.reference)).size));
  assert.equal(value('brands'), String(new Set(prices.map(row => row.brand)).size));
  assert.equal(value('msrp'), String(prices.filter(row => row.price_type === 'msrp').length));
  assert.equal(value('listed'), String(prices.filter(row => row.price_type === 'retail').length));
  assert.equal(value('retail-directory'), String(retail.filter(row => row.historical !== true).length));
  assert.equal(value('retail-historical'), String(retail.filter(row => row.historical === true).length));
  assert.equal(value('asking'), String(prices.filter(row => row.price_type === 'asking').length));
  assert.equal(value('sold'), String(auctions.length));
  assert.ok(value('newest').includes(String(Number(dates.at(-1).slice(0, 4)))));
  assert.equal(value('latest-rows'), prices.filter(row => row.observed_date === dates.at(-1)).length + ' of ' + prices.length);
  assert.ok(html.includes('datetime="' + dates.at(-1) + '"'));
  assert.ok(html.includes('datetime="' + dates[0] + '"'));
  if (!auctions.length) {
    assert.ok(html.includes('No completed auction sales are published here yet.'));
    const home = fs.readFileSync(path.join(siteDir, 'index.html'), 'utf8');
    assert.ok(!/auction results/i.test(home));
  }
  for (const source of new Set(prices.map(row => row.source_name))) {
    assert.ok(html.includes(source.replace(/'/g, '&#39;')) || html.includes(source), 'missing source ' + source);
  }
});
