'use strict';
// Regression tests for PR #225 follow-up:
// 1. Deterministic app.js failure after ensureVaultSecurity() resolves reloads at most once, then shows #vault-boot-error.
// 2. Layout inline boot script stays in sync with app/boot-app.js and never creates an allowBypass=true wrapper after allowOlderStoreWrites().
// 3. While locked with an older store (v52, v53, or permissive), all outside localStorage and IndexedDB writes/deletes stay blocked.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function playwrightPath() {
  const candidates = [
    '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs',
    path.join(root, 'node_modules/playwright/index.mjs')
  ];
  return candidates.find(file => fs.existsSync(file));
}

function findChrome() {
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file));
}

function createServer() {
  const layout = read('_layouts/vault-app.html');
  const body = read('app/index.html').replace(/^---[\s\S]*?---\s*/, '');
  const html = layout
    .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '')
    .replace(/\{\{(?! content)[^}]*\}\}/g, '')
    .replace('{{ content }}', body);
  const mime = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.webmanifest': 'application/manifest+json'
  };
  let overrides = {};
  let faults = {};
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (faults[p]) {
      res.writeHead(faults[p], { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      return res.end('fault');
    }
    if (overrides[p] !== undefined) {
      res.writeHead(200, { 'content-type': mime[path.extname(p)] || 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(overrides[p]);
    }
    if (p === '/app/' || p === '/app' || p === '/app/index.html') {
      res.writeHead(200, { 'content-type': mime['.html'], 'cache-control': 'no-store' });
      return res.end(html);
    }
    if (p === '/app/observations.json') {
      res.writeHead(200, { 'content-type': mime['.json'], 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(path.join(root, '_data/market/prices.json')));
    }
    const file = path.join(root, p.slice(1));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(fs.readFileSync(file));
  });
  return { server, setOverrides(o) { overrides = { ...o }; }, setFaults(f) { faults = { ...f }; } };
}

test('layout inline boot copy matches app/boot-app.js, uses single-path guard, and has accurate cache comment', () => {
  const layout = read('_layouts/vault-app.html');
  const boot = read('app/boot-app.js');
  const gate = read('app/vault-security-gate.js');
  const inlineMatch = /<script type="module">([\s\S]*?)<\/script>/.exec(layout);
  assert.ok(inlineMatch, 'layout must contain inline module script');
  const inline = inlineMatch[1];
  assert.equal(inline, boot, 'layout inline script must be byte-identical to app/boot-app.js');

  for (const [name, src] of [['_layouts/vault-app.html inline', inline], ['app/boot-app.js', boot], ['app/vault-security-gate.js', gate]]) {
    assert.equal(src.includes('wrapped.allowBypass = true'), false, name + ' must not hardcode allowBypass = true');
    assert.equal(src.includes('must never delete the saved app files'), false, name + ' must not keep stale never-delete comment');
    assert.match(src, /wrapped.allowBypass = !outerPhase && method !== 'deleteDatabase'/, name + ' must gate allowBypass on !outerPhase');
  }
});

test('browser: deterministic app.js failure after gate loads reloads once then shows error screen, and later visit still gets a retry', async t => {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server, setOverrides, setFaults } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const realApp = read('app/app.js');
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });

  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await page.goto(origin + '/app/', { waitUntil: 'load' });
    await page.evaluate(async () => {
      localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
      localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
        format: 'mrtictoctalk.collection', version: 1, revision: 'r1',
        watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }],
        conflicts: [], held: [], backed_up_on: ''
      }));
      const cs = await import('/app/collection-store.js');
      cs.install(localStorage);
      await cs._debug.enableEncryptionCore('correct horse battery');
      await cs.flush();
    });

    // Fail app.js deterministically AFTER ensureVaultSecurity() has resolved.
    const failingApp = realApp + '\nawait new Promise(r => setTimeout(r, 250));\nthrow new Error("deterministic post-gate failure");\n';
    setOverrides({ '/app/app.js': failingApp });
    let loads = 0;
    page.on('domcontentloaded', () => { loads++; });
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-boot-error', { timeout: 10000 });
    // Wait long enough that an infinite reload loop would trigger several reloads.
    await page.waitForTimeout(3000);
    const failedState = await page.evaluate(() => ({
      bootError: Boolean(document.querySelector('#vault-boot-error')),
      reloadBtn: Boolean(document.querySelector('#vault-boot-reload')),
      retrySS: sessionStorage.getItem('vaultBootRetry'),
      writeBlocked: (() => { try { localStorage.setItem('mrtictoctalk:collection:v1', '[]'); return false; } catch { return true; } })()
    }));
    assert.equal(loads, 2, 'must reload automatically exactly once (2 loads total), saw ' + loads);
    assert.equal(failedState.bootError, true, 'error screen must be shown after the single reload');
    assert.equal(failedState.reloadBtn, true, 'Reload button must be present');
    assert.equal(failedState.retrySS, '1', 'retry mark must stay set while failing');
    assert.equal(failedState.writeBlocked, true, 'writes must remain blocked');

    // Recover cleanly on a normal visit: retry mark must clear once both app.js and gate succeed.
    setOverrides({});
    await page.click('#vault-boot-reload');
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 10000 });
    await page.waitForTimeout(400);
    const cleared = await page.evaluate(() => ({
      retrySS: sessionStorage.getItem('vaultBootRetry'),
      winName: window.name
    }));
    assert.equal(cleared.retrySS, null, 'sessionStorage retry mark must clear after full startup');
    assert.equal(cleared.winName.includes('vaultBootRetry=1'), false, 'window.name retry mark must clear after full startup');

    // A later, separate failure in a new visit must still get its one automatic reload.
    setFaults({ '/app/values.mjs': 500 });
    loads = 0;
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-boot-error', { timeout: 10000 });
    await page.waitForTimeout(1000);
    assert.equal(loads, 2, 'later separate failure must still get its one automatic reload');
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
});

test('browser: older stores and permissive store keep all outside localStorage and IndexedDB writes blocked while locked', async t => {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server, setOverrides } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const v52 = read('_tools/tests/fixtures/vault-older/v52-collection-store.js');
  const v53 = read('_tools/tests/fixtures/vault-older/v53-collection-store.js');
  const permissiveOld = [
    'export function isLocked() { return true; }',
    'export function status() { return { mode: "locked" }; }',
    'export function subscribe() { return () => {}; }',
    'export async function startVaultSecurity() {',
    '  const proto = Object.getPrototypeOf(localStorage);',
    '  const origGet = proto.getItem;',
    '  proto.getItem = function(k) { if (this === localStorage && k === "mrtictoctalk:collection:v1") throw new Error("Your Vault is locked"); return origGet.call(this, k); };',
    '  const origSet = proto.setItem; proto.setItem = function(k, v) { return origSet.call(this, k, v); };',
    '  const origPut = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function(...a) { return origPut.apply(this, a); };',
    '  const box = document.createElement("div"); box.id = "vault-lock-screen";',
    '  box.innerHTML = "<form><input type=password><button type=submit>Unlock</button></form>";',
    '  box.querySelector("form").addEventListener("submit", e => e.preventDefault());',
    '  document.body?.append(box);',
    '}'
  ].join('\n');

  async function probe(page) {
    return page.evaluate(async () => {
      const sealedBefore = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
      const sync = fn => { try { fn(); return 'allowed'; } catch { return 'blocked'; } };
      const idb = async op => {
        try {
          await new Promise((resolve, reject) => {
            const req = indexedDB.open('mrtictoctalk-vault-photos', 1);
            req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('photos')) req.result.createObjectStore('photos', { keyPath: 'id' }); };
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              const db = req.result;
              try {
                const tx = db.transaction('photos', 'readwrite');
                const st = tx.objectStore('photos');
                if (op === 'put') st.put({ id: 'p1', sealed: false });
                else if (op === 'add') st.add({ id: 'p2_' + Math.random(), sealed: false });
                else if (op === 'delete') st.delete('w1');
                else if (op === 'clear') st.clear();
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = () => { db.close(); reject(tx.error); };
                tx.onabort = () => { db.close(); reject(tx.error || new Error('aborted')); };
              } catch (e) { db.close(); reject(e); }
            };
          });
          return 'allowed';
        } catch { return 'blocked'; }
      };
      const ops = {
        setItem: sync(() => localStorage.setItem('mrtictoctalk:collection:v1', '[]')),
        removeSealed: sync(() => localStorage.removeItem('mrtictoctalk:vault-sealed:v1')),
        clear: sync(() => localStorage.clear()),
        deleteDatabase: sync(() => indexedDB.deleteDatabase('mrtictoctalk-vault-photos')),
        idbPut: await idb('put'),
        idbAdd: await idb('add'),
        idbDelete: await idb('delete'),
        idbClear: await idb('clear')
      };
      return { ops, sealedIntact: Boolean(sealedBefore) && localStorage.getItem('mrtictoctalk:vault-sealed:v1') === sealedBefore };
    });
  }

  const expected = {
    setItem: 'blocked', removeSealed: 'blocked', clear: 'blocked', deleteDatabase: 'blocked',
    idbPut: 'blocked', idbAdd: 'blocked', idbDelete: 'blocked', idbClear: 'blocked'
  };
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  try {
    for (const [name, src] of [['v52', v52], ['v53', v53], ['permissiveOld', permissiveOld]]) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      setOverrides({});
      await page.goto(origin + '/app/', { waitUntil: 'load' });
      await page.evaluate(async () => {
        localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
        localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }], conflicts: [], held: [], backed_up_on: '' }));
        const cs = await import('/app/collection-store.js');
        cs.install(localStorage);
        await cs._debug.enableEncryptionCore('correct horse battery');
        await cs.flush();
      });

      setOverrides({ '/app/collection-store.js': src });
      await page.goto(origin + '/app/', { waitUntil: 'load' });
      // An older or unknown store is refused by the boot version check. Writes must stay blocked.
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 30000 });
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => globalThis.__vaultAppBooted === true), false, name + ' must not boot the app');

      const before = await probe(page);
      assert.deepEqual(before.ops, expected, name + ' before passphrase');
      assert.equal(before.sealedIntact, true, name + ' sealed intact before passphrase');

      await page.waitForTimeout(600);
      const wrong = await probe(page);
      assert.deepEqual(wrong.ops, expected, name + ' after wrong passphrase');

      await page.evaluate(() => {
        globalThis.__vaultWriteGuard?.reapply?.();
        globalThis.__vaultWriteGuard?.acquire?.('recheck');
      });
      const afterReapply = await probe(page);
      assert.deepEqual(afterReapply.ops, expected, name + ' after reapply/acquire');
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
});
