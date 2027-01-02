'use strict';
// Audit 5 tests 10, 11 and 12.
// 10: Merge and Replace are removed from the visible restore flow while imports only run into an empty Vault.
// 11: The populated Vault restriction is shown before file selection.
// 12: A backup file can be checked before any deletion, and checking changes no stored data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const EXPLAIN = 'This version supports restoration into an empty collection. Merging with an existing collection and replacing saved records are temporarily unavailable.';

test('Audit 5 tests 10 and 11: Collection Import offers only Restore into an empty Vault, with the explanation before the file picker', () => {
  const html = read('app/index.html');
  const form = html.slice(html.indexOf('<form id="backup-import">'), html.indexOf('</form>', html.indexOf('<form id="backup-import">')));
  assert.ok(form.includes('Restore into an empty Vault'), 'single restore option label');
  assert.equal(form.includes('Merge with saved watches'), false, 'merge option removed');
  assert.equal(form.includes('Replace saved watches'), false, 'replace option removed');
  assert.equal(/<select id="restore-mode"/.test(form), false, 'no restore mode selector');
  assert.ok(form.includes(EXPLAIN), 'audit explanation text');
  assert.ok(form.indexOf(EXPLAIN) < form.indexOf('id="backup-file"'), 'explanation comes before file selection');
  assert.ok(form.indexOf('Restore into an empty Vault') < form.indexOf('id="backup-file"'), 'restore option comes before file selection');
  assert.equal(html.includes('Merge with saved watches'), false);
  assert.equal(html.includes('Replace saved watches'), false);
  for (const text of ['Restore into an empty Vault', EXPLAIN]) assert.equal(/[\u2013\u2014]| - /.test(text), false, 'no dash punctuation');
});

test('Audit 5 test 12: the Erase All dialog offers Check this backup file before the erase steps', () => {
  const html = read('app/index.html');
  const dialog = html.slice(html.indexOf('<dialog id="erase-dialog"'), html.indexOf('</dialog>', html.indexOf('<dialog id="erase-dialog"')));
  assert.ok(dialog.includes('id="backup-check-button"'), 'check button in the erase dialog');
  assert.ok(dialog.includes('Check this backup file'), 'check button label');
  assert.ok(dialog.indexOf('id="backup-check-button"') < dialog.indexOf('id="erase-continue"'), 'check comes before Continue');
  assert.ok(dialog.indexOf('id="backup-check-button"') < dialog.indexOf('id="erase-confirm"'), 'check comes before the final erase');
});

function playwrightPath() {
  return [process.env.PLAYWRIGHT_MODULE, path.join(root, 'node_modules/playwright/index.mjs'), '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs'].filter(Boolean).find(f => fs.existsSync(f));
}
const findChrome = () => [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find(f => fs.existsSync(f));
function renderFrom(layout, body) {
  return layout.replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '').replace(/\{\{(?! content)[^}]*\}\}/g, '').replace('{{ content }}', body.replace(/^---[\s\S]*?---\s*/, ''));
}
function createServer() {
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  return http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/app/' || p === '/app/index.html') {
      let html = renderFrom(read('_layouts/vault-app.html'), read('app/index.html'));
      html = html.replace(/\{%[\s\S]*?%\}/g, '');
      res.writeHead(200, { 'content-type': mime['.html'], 'cache-control': 'no-store' });
      return res.end(html);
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

const watch = (id, brand, model, reference) => ({ id, catalogue_id: null, brand, model, reference, era: 'unknown', source: 'manual', added_on: '2026-12-20', purchase_date: '', last_service: '', next_service: '', purchase: null, estimate: null, condition: '', box_papers: '', notes: '' });

async function snapshot(page) {
  return page.evaluate(async () => {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); ls[k] = localStorage.getItem(k); }
    const ss = {};
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); ss[k] = sessionStorage.getItem(k); }
    const dbs = await indexedDB.databases();
    const idb = {};
    for (const info of dbs) {
      const db = await new Promise((res, rej) => { const r = indexedDB.open(info.name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      idb[info.name] = {};
      for (const store of [...db.objectStoreNames]) {
        const rows = await new Promise((res, rej) => { const tx = db.transaction(store, 'readonly'); const q = tx.objectStore(store).getAll(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
        idb[info.name][store] = await Promise.all(rows.map(async row => {
          const o = {};
          for (const [k, v] of Object.entries(row || {})) o[k] = v instanceof Blob ? 'blob:' + v.size + ':' + v.type : v;
          return o;
        }));
      }
      db.close();
    }
    const cachesOut = {};
    if (globalThis.caches) for (const name of await caches.keys()) cachesOut[name] = (await (await caches.open(name)).keys()).map(r => r.url).sort();
    return JSON.stringify({ ls, ss, idb, cachesOut });
  });
}

test('Audit 5 tests 10 to 12 in the browser: restore controls, and a backup check that changes nothing', { timeout: 180000 }, async t => {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin + '/app/', { waitUntil: 'load' });
    await page.evaluate(ws => {
      localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
      localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, revision: 'r1', watches: ws, conflicts: [], held: [], backed_up_on: '' }));
      localStorage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([{ id: 'wish1', brand: 'Rolex', model: 'Submariner Date', reference: '126610LV', target: null }]));
    }, [watch('w1', 'Omega', 'Speedmaster', '310.30.42.50.01.001'), watch('w2', 'Seiko', 'Prospex', 'SPB143')]);
    await page.reload({ waitUntil: 'load' });
    await page.click('nav.tab-bar button[data-open="more"]');
    await page.waitForSelector('#backup-import', { state: 'visible', timeout: 15000 });

    // Tests 10 and 11 on screen.
    const visible = await page.evaluate(() => {
      const form = document.getElementById('backup-import');
      const text = form.innerText;
      const selects = [...form.querySelectorAll('select')].filter(s => s.offsetParent !== null);
      return { text, selects: selects.length, options: [...form.querySelectorAll('option')].map(o => o.textContent) };
    });
    assert.ok(visible.text.includes('Restore into an empty Vault'), 'restore option visible: ' + visible.text);
    assert.ok(visible.text.includes('This version supports restoration into an empty collection.'), 'explanation visible');
    assert.equal(/Merge with saved watches|Replace saved watches/.test(visible.text), false, 'merge and replace not visible');
    assert.equal(visible.options.some(o => /Merge|Replace/.test(o)), false, 'no merge or replace option');
    const order = await page.evaluate(() => {
      const label = document.getElementById('restore-mode-label');
      const help = document.getElementById('backup-help');
      const file = document.getElementById('backup-file');
      return Boolean(label.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(help.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    assert.equal(order, true, 'restriction shown before file selection');

    // Make a Full Vault bundle to check.
    const downloadPromise = page.waitForEvent('download');
    await page.click('#export-bundle');
    const download = await downloadPromise;
    const bundlePath = await download.path();
    const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    assert.equal(bundle.collection.watches.length, 2, 'bundle has both watches');

    // Test 12: check the bundle from the Erase All dialog while the Vault has items.
    await page.click('#erase-all');
    await page.waitForSelector('#erase-dialog[open]', { timeout: 10000 });
    await page.waitForSelector('#backup-check-button', { state: 'visible' });
    const before = await snapshot(page);
    await page.setInputFiles('#backup-check-file', { name: 'bundle.json', mimeType: 'application/json', buffer: fs.readFileSync(bundlePath) });
    await page.click('#backup-check-button');
    await page.waitForFunction(() => /Backup check:/.test(document.getElementById('backup-check-preview').innerText), null, { timeout: 15000 });
    const preview = await page.locator('#backup-check-preview').innerText();
    const after = await snapshot(page);
    assert.equal(after, before, 'checking a backup changes no stored data');
    for (const expected of ['Incoming watches: 2.', 'Watches saved in your Vault now: 2.', 'Incoming watches that match a saved watch: 2.', 'Incoming archived watches: 0.', 'Incoming photos: 0.', 'Incoming Wishlist entries: 1.', 'Incoming service records: 0.', 'Your Vault already has items', 'watches after restoring this backup would be 2']) {
      assert.ok(preview.includes(expected), 'preview shows "' + expected + '": ' + preview);
    }
    assert.equal(/[\u2013\u2014]| - /.test(preview), false, 'preview has no dash punctuation');
    // Checking does not unlock the erase steps.
    assert.equal(await page.locator('#erase-continue').isDisabled(), true, 'erase still requires its own backup verification');
    await page.click('#erase-cancel');

    // A records backup with a service record, checked while populated.
    const records = { format: 'mrtictoctalk.collection', version: 1, exported_on: '2026-12-21', watches: [watch('w1', 'Omega', 'Speedmaster', '310.30.42.50.01.001'), watch('w3', 'Tudor', 'Black Bay', 'M7941A1A0NU')], conflicts: [], held: [], backed_up_on: '' };
    await page.click('#erase-all');
    await page.waitForSelector('#erase-dialog[open]');
    const before2 = await snapshot(page);
    await page.setInputFiles('#backup-check-file', { name: 'records.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(records)) });
    await page.click('#backup-check-button');
    await page.waitForFunction(() => /Backup check:/.test(document.getElementById('backup-check-preview').innerText), null, { timeout: 15000 });
    const preview2 = await page.locator('#backup-check-preview').innerText();
    assert.equal(await snapshot(page), before2, 'checking a records backup changes no stored data');
    assert.ok(preview2.includes('Collection records backup'), preview2);
    assert.ok(preview2.includes('Incoming watches that match a saved watch: 1.'), preview2);
    await page.click('#erase-cancel');

    // An unreadable file reports the problem and changes nothing.
    await page.click('#erase-all');
    await page.waitForSelector('#erase-dialog[open]');
    const before3 = await snapshot(page);
    await page.setInputFiles('#backup-check-file', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{not json') });
    await page.click('#backup-check-button');
    await page.waitForFunction(() => /not a backup/.test(document.getElementById('backup-check-preview').textContent), null, { timeout: 15000 });
    assert.equal(await snapshot(page), before3, 'a bad file changes no stored data');
    await page.click('#erase-cancel');

    assert.deepEqual(errors, [], 'no page errors');
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
});
