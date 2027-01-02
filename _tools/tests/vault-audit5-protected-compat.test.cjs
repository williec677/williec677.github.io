'use strict';
// Audit 5 test 13: Vaults protected with a passphrase by older versions (v52, v53, v54) still open on the
// current version. The fixtures were sealed by the older collection-store.js files themselves.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const fixtureDir = path.join(__dirname, 'fixtures/vault-older/protected');

function playwrightPath() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    path.join(root, 'node_modules/playwright/index.mjs'),
    '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs'
  ].filter(Boolean);
  return candidates.find(file => fs.existsSync(file));
}
const findChrome = () => [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find(f => fs.existsSync(f));

function renderFrom(layout, body) {
  return layout
    .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '')
    .replace(/\{\{(?! content)[^}]*\}\}/g, '')
    .replace('{{ content }}', body.replace(/^---[\s\S]*?---\s*/, ''));
}

function createServer() {
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  return http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/blank') { res.writeHead(200, { 'content-type': mime['.html'], 'cache-control': 'no-store' }); return res.end('<!doctype html><html><body>blank</body></html>'); }
    if (p === '/app/' || p === '/app/index.html') {
      res.writeHead(200, { 'content-type': mime['.html'], 'cache-control': 'no-store' });
      return res.end(renderFrom(read('_layouts/vault-app.html'), read('app/index.html')));
    }
    if (p === '/app/observations.json') { res.writeHead(200, { 'content-type': mime['.json'] }); return res.end(fs.readFileSync(path.join(root, '_data/market/prices.json'))); }
    const file = path.join(root, p.slice(1));
    try {
      if (fs.statSync(file).isDirectory()) throw new Error('dir');
      res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(fs.readFileSync(file));
    } catch { res.writeHead(404); res.end('not found'); }
  });
}

async function seedFixture(page, origin, fixture) {
  await page.goto(origin + '/blank', { waitUntil: 'load' });
  await page.evaluate(async fx => {
    localStorage.clear();
    sessionStorage.clear();
    for (const [k, v] of Object.entries(fx.localStorage)) localStorage.setItem(k, v);
    await new Promise(res => { const r = indexedDB.deleteDatabase('mrtictoctalk-vault-photos'); r.onsuccess = r.onerror = r.onblocked = () => res(); });
    const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
    await new Promise((res, rej) => {
      const tx = db.transaction('photos', 'readwrite');
      for (const rec of fx.photos) {
        const row = { ...rec };
        for (const k of ['full', 'thumb']) {
          if (row[k] && row[k].blobType !== undefined) row[k] = new Blob([fromB64(row[k].base64)], { type: row[k].blobType });
          else if (row[k] && row[k].bytes !== undefined) row[k] = fromB64(row[k].bytes);
        }
        tx.objectStore('photos').put(row);
      }
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, fixture);
}

for (const version of [52, 53, 54]) {
  test('Audit 5 test 13: a Vault protected by v' + version + ' opens with its passphrase on the current version', { timeout: 120000 }, async t => {
    const modulePath = playwrightPath();
    const chrome = findChrome();
    if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
    const { chromium } = await import(pathToFileURL(modulePath).href);
    const fixture = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'v' + version + '-protected.json'), 'utf8'));
    assert.ok(fixture.localStorage['mrtictoctalk:vault-sealed:v1'], 'fixture is sealed');
    assert.equal(fixture.localStorage['mrtictoctalk:collection:v1'], undefined, 'fixture keeps no plain collection');
    const server = createServer();
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
    try {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await seedFixture(page, origin, fixture);
      await page.goto(origin + '/app/', { waitUntil: 'load' });
      await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 30000 });
      // While locked the app refuses reads of private keys, so read the raw store directly.
      // A helper page on the same origin has no Vault guard, so it can read the raw stored values.
      const helper = await ctx.newPage();
      await helper.goto(origin + '/blank', { waitUntil: 'load' });
      const rawGet = key => helper.evaluate(k => localStorage.getItem(k), key);
      const locked = {
        sealed: (await rawGet('mrtictoctalk:vault-sealed:v1')) !== null,
        plain: await rawGet('mrtictoctalk:collection:v1'),
        body: await page.evaluate(() => document.body.innerText)
      };
      assert.equal(locked.sealed, true, 'sealed key kept while locked');
      assert.equal(locked.plain, null, 'no plain collection while locked');
      assert.equal(locked.body.includes('Speedmaster'), false, 'protected watch is not shown while locked');

      // A wrong passphrase must not open it or damage it.
      await page.fill('#vault-lock-screen input[type="password"]', 'wrong horse battery');
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForTimeout(1500);
      assert.equal(await page.evaluate(() => Boolean(document.querySelector('#vault-lock-screen:not([hidden])'))), true, 'wrong passphrase keeps the lock screen');
      assert.equal(await rawGet('mrtictoctalk:vault-sealed:v1'), fixture.localStorage['mrtictoctalk:vault-sealed:v1'], 'wrong passphrase leaves the sealed data unchanged');

      await page.fill('#vault-lock-screen input[type="password"]', fixture.passphrase);
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 30000 });
      const opened = await page.evaluate(async () => {
        const cs = await import('/app/collection-store.js');
        const raw = cs.status();
        const collection = JSON.parse(localStorage.getItem('mrtictoctalk:collection:v1') || 'null');
        return { status: raw, plainWhileUnlocked: collection };
      });
      // Read the watches through the app's own collection view.
      await page.click('nav.tab-bar button[data-open="collection"]').catch(() => {});
      await page.waitForTimeout(800);
      await page.waitForFunction(() => [...document.querySelectorAll('#watches li')].some(li => li.innerText.includes('Speedmaster')), null, { timeout: 15000 }).catch(() => {});
      const text = await page.evaluate(() => [...document.querySelectorAll('#watches li')].map(li => li.innerText).join('\n'));
      const stored = await page.evaluate(async () => {
        const cs = await import('/app/collection-store.js');
        return { mode: cs.status().mode, locked: cs.status().locked };
      });
      assert.equal(stored.locked, false, 'Vault is unlocked');
      const ids = await page.evaluate(async () => {
        const mod = await import('/watch-search/collection-store.js');
        const db = mod.openCollection(localStorage);
        const state = db.load();
        return (state.watches || []).map(w => w.id).sort();
      });
      assert.deepEqual(ids, ['w1', 'w2'], 'both protected watches are readable after unlock: ' + JSON.stringify(opened.status));
      assert.ok(text.includes('Speedmaster'), 'the protected watch is visible after unlock');

      // Reload: the protected Vault locks again and opens again with the same passphrase.
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 30000 });
      await page.fill('#vault-lock-screen input[type="password"]', fixture.passphrase);
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 30000 });
      const again = await page.evaluate(async () => {
        const mod = await import('/watch-search/collection-store.js');
        return mod.openCollection(localStorage).load().watches.map(w => w.id).sort();
      });
      assert.deepEqual(again, ['w1', 'w2'], 'protected watches survive a reload and second unlock');
      assert.deepEqual(errors, [], 'no page errors');
      await ctx.close();
    } finally {
      await browser.close();
      server.close();
    }
  });
}
