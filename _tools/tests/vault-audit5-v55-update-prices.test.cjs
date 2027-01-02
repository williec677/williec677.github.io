'use strict';
// Audit 5 item 06: an installed v55 app that updates to v56 must serve the January 2, 2027 Rolex prices.
// The v55 app files and the pre-2027 price list are committed under fixtures so this runs without git history.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const V55 = 'e193992dfd52f0bcaf540bf94b5414c1b7e7494c';
const fixture = path.join(__dirname, 'fixtures/vault-older/v55');

function playwrightPath() {
  return [process.env.PLAYWRIGHT_MODULE, path.join(root, 'node_modules/playwright/index.mjs'),
    '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs'].filter(Boolean).find(f => fs.existsSync(f));
}
const findChrome = () => [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find(f => fs.existsSync(f));

function gitShow(ref, file) {
  try { return execFileSync('git', ['-C', root, 'show', ref + ':' + file], { maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
}
function v55File(rel) {
  const saved = path.join(fixture, rel);
  const fromFixture = fs.existsSync(saved) ? fs.readFileSync(saved) : null;
  const fromGit = gitShow(V55, rel);
  if (fromGit && fromFixture && Buffer.compare(fromGit, fromFixture) !== 0) throw new Error('v55 fixture differs from git: ' + rel);
  return fromFixture ?? fromGit;
}
function oldPrices() {
  const saved = zlib.gunzipSync(fs.readFileSync(path.join(fixture, 'prices-before-jan2027.json.gz')));
  const fromGit = gitShow(V55, '_data/market/prices.json');
  if (fromGit && Buffer.compare(fromGit, saved) !== 0) throw new Error('v55 price fixture differs from git');
  return saved;
}
function renderFrom(layout, body) {
  return layout
    .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '')
    .replace(/\{\{(?! content)[^}]*\}\}/g, '')
    .replace('{{ content }}', body.replace(/^---[\s\S]*?---\s*/, ''));
}

test('browser: an installed v55 app that updates to v56 serves the January 2, 2027 Rolex price', { timeout: 240000 }, async t => {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.webp': 'image/webp' };
  let phase = 'v55';
  const before = oldPrices();
  const after = fs.readFileSync(path.join(root, '_data/market/prices.json'));
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const send = (data, type) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(data); };
    const fileFor = rel => {
      if (phase === 'v55') {
        const old = v55File(rel);
        if (old) return old;
      }
      const file = path.join(root, rel);
      try { if (fs.statSync(file).isFile()) return fs.readFileSync(file); } catch {}
      return null;
    };
    if (p === '/app/observations.json') return send(phase === 'v55' ? before : after, mime['.json']);
    if (p === '/app/' || p === '/app' || p === '/app/index.html') {
      const layout = fileFor('_layouts/vault-app.html');
      const body = fileFor('app/index.html');
      if (!layout || !body) { res.writeHead(404); return res.end(); }
      return send(renderFrom(layout.toString(), body.toString()), mime['.html']);
    }
    const data = fileFor(p.slice(1));
    if (!data) { res.writeHead(404); return res.end(); }
    return send(data, mime[path.extname(p)] || 'application/octet-stream');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  const priceOf = rows => rows.filter(r => r.id === 'rolex-m126500ln-0001' && r.price_type === 'msrp').map(r => [r.price_usd, r.observed_date]);
  try {
    assert.deepEqual(priceOf(JSON.parse(before)), [[16900, '2026-12-21']], 'installed v55 starts with the December price');
    assert.deepEqual(priceOf(JSON.parse(after)), [[19100, '2027-01-02']], 'v56 ships the January 2, 2027 price');
    const ctx = await browser.newContext({ serviceWorkers: 'allow' });
    const page = await ctx.newPage();
    await page.goto(origin + '/app/', { waitUntil: 'load' });
    await page.evaluate(() => localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true })));
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(async () => Boolean((await navigator.serviceWorker.getRegistration('/app/'))?.active), null, { timeout: 60000 });
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 30000 });
    const installed = await page.evaluate(async () => {
      const keys = await caches.keys();
      const cache = await caches.open('mrtictoctalk-vault-app-shell-55');
      const hit = await cache.match('/app/observations.json');
      const rows = hit ? await hit.json() : [];
      const sw = await (await fetch('/app/sw.js', { cache: 'no-store' })).text();
      return { keys, cached: rows.filter(r => r.id === 'rolex-m126500ln-0001').map(r => [r.price_usd, r.observed_date]), version: /const VERSION = (\d+);/.exec(sw)?.[1] };
    });
    assert.ok(installed.keys.includes('mrtictoctalk-vault-app-shell-55'), 'v55 shell cache exists: ' + installed.keys);
    assert.equal(installed.version, '55');
    assert.deepEqual(installed.cached, [[16900, '2026-12-21']], 'v55 cached the December price');

    const search = async () => {
      await page.click('nav.tab-bar button[data-open="add"]').catch(() => {});
      await page.fill('#query', '');
      await page.fill('#query', '126500LN');
      await page.waitForFunction(() => document.querySelectorAll('#results li .watch-value').length > 0, null, { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(1500);
      return page.evaluate(() => [...document.querySelectorAll('#results li')].map(li => ({ id: li.dataset.record, text: li.querySelector('.watch-value')?.textContent ?? '' })).filter(x => /126500ln/i.test(x.id || '')));
    };
    const oldRows = await search();
    assert.ok(oldRows.length > 0 && oldRows.every(r => r.text.includes('$16,900')), 'v55 search shows $16,900: ' + JSON.stringify(oldRows));

    phase = 'v56';
    await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration('/app/'); await reg.update(); });
    await page.waitForFunction(async () => Boolean((await navigator.serviceWorker.getRegistration('/app/'))?.waiting), null, { timeout: 60000 });
    await page.waitForSelector('#update:not([hidden])', { timeout: 30000 });
    // The Reload button activates the waiting worker, and the app then reloads itself. Wait for that
    // navigation instead of starting a second reload, which can race it and abort.
    await page.evaluate(() => { window.__beforeUpdateReload = true; });
    const navigated = page.waitForEvent('load', { timeout: 60000 });
    await page.click('#reload');
    await navigated;
    await page.waitForFunction(() => window.__beforeUpdateReload !== true && document.readyState === 'complete' && Boolean(navigator.serviceWorker.controller), null, { timeout: 30000 });
    await page.waitForFunction(async () => (await caches.keys()).includes('mrtictoctalk-vault-app-shell-56'), null, { timeout: 30000 });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 30000 });
    const updated = await page.evaluate(async () => {
      const keys = await caches.keys();
      const cache = await caches.open('mrtictoctalk-vault-app-shell-56');
      const hit = await cache.match('/app/observations.json');
      const rows = hit ? await hit.json() : [];
      return { keys, cached: rows.filter(r => r.id === 'rolex-m126500ln-0001').map(r => [r.price_usd, r.observed_date]), controlled: Boolean(navigator.serviceWorker.controller) };
    });
    assert.equal(updated.controlled, true);
    assert.ok(updated.keys.includes('mrtictoctalk-vault-app-shell-56'), 'v56 shell cache exists: ' + updated.keys);
    assert.equal(updated.keys.includes('mrtictoctalk-vault-app-shell-55'), false, 'old v55 shell cache is removed: ' + updated.keys);
    assert.deepEqual(updated.cached, [[19100, '2027-01-02']], 'updated cache holds the January 2, 2027 price');
    const newRows = await search();
    assert.ok(newRows.length > 0 && newRows.every(r => r.text.includes('$19,100')), 'updated search shows $19,100: ' + JSON.stringify(newRows));
    assert.ok(newRows.every(r => !r.text.includes('2027 pricing verification pending')), 'January 2027 price is not labeled pending: ' + JSON.stringify(newRows));
    console.log('UPDATE ' + JSON.stringify({ oldRows, newRows, keys: updated.keys }));
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
});
