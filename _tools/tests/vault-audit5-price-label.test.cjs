'use strict';
// Audit 5 interim fix (f): Rolex search results whose retail price was observed before 2027 show
// "Last verified retail price, observed <that record's own date>, 2027 pricing verification pending".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function catalogueRecords() {
  const out = [];
  for (const file of fs.readdirSync(path.join(root, 'watch-search/data')).filter(n => /\.json$/.test(n) && !n.startsWith('photos') && n !== 'search-index.json' && n !== 'search-router.json')) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(root, 'watch-search/data', file), 'utf8'));
      const list = Array.isArray(data) ? data : Object.values(data).find(Array.isArray) ?? [];
      out.push(...list);
    } catch { /* not a catalogue shard */ }
  }
  return out;
}

test('price entries carry the observation date and brand of the matched price row', async () => {
  const { priceIndex, matchesVariant } = await import(pathToFileURL(path.join(root, 'app/prices.mjs')).href);
  const rows = JSON.parse(read('_data/market/prices.json'));
  const records = catalogueRecords();
  const rolexRows = rows.filter(r => r.brand === 'Rolex' && ['retail', 'msrp'].includes(r.price_type) && r.count);
  let checked = 0;
  for (const row of rolexRows) {
    const record = records.find(rec => matchesVariant(rec, row));
    if (!record) continue;
    const entry = priceIndex(records, rows).forRecord(record);
    const value = entry?.value;
    if (!value) continue;
    assert.deepEqual(Object.keys(value).sort(), ['cents', 'label', 'tracked'], 'price value shape is unchanged');
    assert.equal(entry.brand, 'Rolex');
    assert.match(String(entry.observed_date), /^\d{4}-\d{2}-\d{2}$/);
    checked++;
    if (checked >= 25) break;
  }
  assert.ok(checked >= 5, 'checked several Rolex price entries, got ' + checked);
});

test('search results use the interim Rolex label and the owned watch label map is unchanged', () => {
  const app = read('app/app.js');
  assert.ok(app.includes("const FALLBACK_LABELS = { 'Personal estimate': 'Personal Estimate', 'Purchase price': 'Owner Purchase Price', 'Official MSRP': 'Official Retail (MSRP)', Retail: 'Official Retail (MSRP)' };"), 'label map unchanged');
  assert.ok(app.includes("formatValue(price.cents) + ' · ' + searchPriceLabel(price, priceEntry)"), 'search result row uses the interim label');
  const fn = app.slice(app.indexOf('function searchPriceLabel(price, entry'), app.indexOf('const chartElements'));
  assert.ok(fn.includes("entry?.brand === 'Rolex'"), 'only Rolex rows');
  assert.ok(fn.includes("date < '2027-01-01'"), 'only observations before 2027');
  assert.ok(fn.includes("'Last verified retail price, observed ' + shown + ', 2027 pricing verification pending'"), 'audit wording with the record date');
  assert.equal(/Dec 21, 2026/.test(fn), false, 'no hardcoded observation date');
  assert.equal(/[\u2013\u2014]/.test(fn), false, 'no dash punctuation');
});

function playwrightPath() {
  return [process.env.PLAYWRIGHT_MODULE, path.join(root, 'node_modules/playwright/index.mjs'), '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs'].filter(Boolean).find(f => fs.existsSync(f));
}
const findChrome = () => [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find(f => fs.existsSync(f));

test('browser: Rolex search results observed before 2027 show the pending label with the record date', { timeout: 180000 }, async t => {
  const site = process.env.SITE_DIR;
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!site || !fs.existsSync(path.join(site, 'app/index.html'))) return t.skip('Provide SITE_DIR to verify the Jekyll build.');
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const http = require('node:http');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = path.join(site, p.slice(1));
    try { if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html'); } catch { res.writeHead(404); return res.end(); }
    try { res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(fs.readFileSync(file)); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  try {
    const observations = JSON.parse(fs.readFileSync(path.join(site, 'app/observations.json'), 'utf8'));
    const rows = Array.isArray(observations) ? observations : observations.rows ?? [];
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.goto(origin + '/app/', { waitUntil: 'load' });
    await page.evaluate(() => localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true })));
    await page.reload({ waitUntil: 'load' });
    const fmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const summary = {};
    for (const ref of ['126500LN', '124060', '126710BLNR', '126710BLNR']) {
      await page.click('nav.tab-bar button[data-open="add"]').catch(() => {});
      await page.fill('#query', ref);
      await page.waitForFunction(() => document.querySelectorAll('#results li .watch-value').length > 0, null, { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const labels = await page.evaluate(() => [...document.querySelectorAll('#results li')].map(li => ({ id: li.dataset.record, text: li.querySelector('.watch-value')?.textContent ?? '' })).filter(x => x.text));
      summary[ref] = labels;
    }
    const all = Object.values(summary).flat();
    assert.ok(all.length > 0, 'search results show prices');
    let pending = 0, verified = 0;
    for (const item of all) {
      const row = rows.find(r => r.id === item.id && r.brand === 'Rolex' && ['retail', 'msrp'].includes(r.price_type));
      if (!row) {
        assert.equal(item.text.includes('2027 pricing verification pending'), false, 'non Rolex rows keep their label: ' + item.text);
        continue;
      }
      if (row.observed_date < '2027-01-01') {
        const expected = 'Last verified retail price, observed ' + fmt.format(new Date(row.observed_date + 'T00:00:00Z')) + ', 2027 pricing verification pending';
        assert.ok(item.text.includes(expected), item.id + ' shows "' + expected + '" but was "' + item.text + '"');
        assert.equal(item.text.includes('Official Retail'), false, 'no bare Official Retail label: ' + item.text);
        pending++;
      } else {
        assert.equal(item.text.includes('2027 pricing verification pending'), false, 'Rolex observed in 2027 is not pending: ' + item.text);
        verified++;
      }
    }
    console.log('PRICE_LABEL ' + JSON.stringify({ pending, verified, total: all.length }));
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
});
