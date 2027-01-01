// Regression tests for Collector's Vault startup loading safety guard.
// Verifies that when encryption or startup modules fail or load slowly on a sealed Vault,
// no writes or Permanent Erase can run, stored bytes stay untouched, and a Reload screen appears.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

function playwrightPath() {
  const candidates = [
    '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs',
    path.join(root, 'node_modules/playwright/index.mjs')
  ];
  return candidates.find(file => fs.existsSync(file));
}

function createServer() {
  const layout = read('_layouts/vault-app.html');
  const body = read('app/index.html').replace(/^---[\s\S]*?---\s*/, '');
  const html = layout.replace(/\{\{(?! content)[^}]*\}\}/g, '').replace('{{ content }}', body);
  const mime = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.webmanifest': 'application/manifest+json'
  };
  let faults = {};
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://x').pathname;
    const fault = faults[pathname];
    const finish = () => {
      if (fault?.status) {
        res.writeHead(fault.status, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
        res.end('fault');
        return;
      }
      if (pathname === '/app/' || pathname === '/app' || pathname === '/app/index.html') {
        res.writeHead(200, { 'content-type': mime['.html'], 'cache-control': 'no-store' });
        res.end(html);
        return;
      }
      if (pathname === '/app/observations.json') {
        res.writeHead(200, { 'content-type': mime['.json'], 'cache-control': 'no-store' });
        res.end(fs.readFileSync(path.join(root, '_data/market/prices.json')));
        return;
      }
      const file = path.join(root, pathname.slice(1));
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(fs.readFileSync(file));
    };
    if (fault?.delayMs) setTimeout(finish, fault.delayMs); else finish();
  });
  return { server, setFaults: next => { faults = { ...next }; } };
}

async function seedAndSeal(page, origin) {
  await page.goto(origin + '/app/', { waitUntil: 'load' });
  const watchId = await page.evaluate(async pngB64 => {
    localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
    const { openCollection } = await import('/watch-search/collection-store.js');
    const { itemOf } = await import('/watch-search/collection-actions.js');
    const idx = await (await fetch('/watch-search/data/index.json')).json();
    let rec;
    for (const brand of idx.brands) {
      for (const file of brand.files) {
        const rows = await (await fetch('/watch-search/data/' + file)).json();
        rec ??= rows.find(row => row.id === 'breitling-a10310121q1p1');
        if (rec) break;
      }
      if (rec) break;
    }
    const db = openCollection();
    if (!db.load().watches.length) await db.add(itemOf(rec), db.load().revision);
    const id = db.load().watches[0].id;
    const bin = atob(pngB64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/png' });
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('mrtictoctalk-vault-photos', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('photos')) req.result.createObjectStore('photos', { keyPath: 'id' });
      };
      req.onsuccess = () => {
        const idb = req.result;
        const tx = idb.transaction('photos', 'readwrite');
        tx.objectStore('photos').put({ id, full: blob, thumb: blob, updated: '2026-12-29' });
        tx.oncomplete = () => { idb.close(); resolve(); };
        tx.onerror = () => { idb.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
    return id;
  }, TINY_PNG_B64);
  await page.click('.tab-bar [data-open="more"]');
  await page.evaluate(async () => {
    const mod = await import('/app/collection-store.js');
    await mod._debug.enableEncryptionCore('correct horse battery');
    await mod.flush();
  });
  await page.waitForFunction(() => localStorage.getItem('mrtictoctalk:vault-sealed:v1') !== null, null, { timeout: 25000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#vault-lock-screen', { timeout: 10000 });
  return watchId;
}

async function rawSnapshot(context, origin) {
  const probe = await context.newPage();
  try {
    await probe.goto(origin + '/app/manifest.webmanifest', { waitUntil: 'load' });
    return await probe.evaluate(async () => {
      const ls = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('mrtictoctalk:')) ls[k] = localStorage.getItem(k);
      }
      const photos = await new Promise((resolve, reject) => {
        const req = indexedDB.open('mrtictoctalk-vault-photos', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('photos')) req.result.createObjectStore('photos', { keyPath: 'id' });
        };
        req.onsuccess = () => {
          const idb = req.result;
          const tx = idb.transaction('photos', 'readonly');
          const g = tx.objectStore('photos').getAll();
          g.onsuccess = () => {
            idb.close();
            resolve((g.result || []).map(r => ({ id: r.id, sealed: Boolean(r.sealed), envelope: r.envelope ?? null })));
          };
          g.onerror = () => { idb.close(); reject(g.error); };
        };
        req.onerror = () => reject(req.error);
      });
      return { ls, photos };
    });
  } finally {
    await probe.close();
  }
}

test('browser: loading safety guard blocks add, photo, and Erase All on failed or slow security module loads', async t => {
  const modulePath = playwrightPath();
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file));
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome are required for the loading safety guard browser check.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server, setFaults } = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });

  try {
    // 1. Failed collection-store.js and crypto.mjs: Add watch, photo, and Erase All must all be blocked.
    for (const failedFile of ['/app/collection-store.js', '/app/crypto.mjs', '/app/app.js', '/app/vault-security-gate.js']) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      page.on('dialog', d => d.accept());
      setFaults({});
      await seedAndSeal(page, origin);
      const before = await rawSnapshot(ctx, origin);

      setFaults({ [failedFile]: { status: 500 } });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-boot-error', { timeout: 6000 });
      assert.equal(
        await page.locator('#vault-boot-error p').textContent(),
        'Your Vault could not finish opening. Your watches are still saved. Reload to try again.'
      );
      assert.equal(await page.locator('#vault-boot-reload').isVisible(), true);
      assert.equal(await page.locator('.tab-bar').isVisible(), false);

      // Direct storage and IndexedDB write/erase attempts must throw while blocked.
      const blocked = await page.evaluate(async () => {
        let lsBlocked = false;
        let idbDeleteBlocked = false;
        try { localStorage.setItem('mrtictoctalk:collection:v1', '{"watches":[]}'); } catch { lsBlocked = true; }
        try { indexedDB.deleteDatabase('mrtictoctalk-vault-photos'); } catch { idbDeleteBlocked = true; }
        return { lsBlocked, idbDeleteBlocked };
      });
      assert.equal(blocked.lsBlocked, true, failedFile + ' must block localStorage writes');
      assert.equal(blocked.idbDeleteBlocked, true, failedFile + ' must block IndexedDB deleteDatabase');

      const after = await rawSnapshot(ctx, origin);
      assert.deepEqual(after, before, failedFile + ' must leave every stored byte untouched');

      // Reload button recovers cleanly once the file works again.
      setFaults({});
      await page.click('#vault-boot-reload');
      await page.waitForSelector('#vault-lock-screen', { timeout: 10000 });
      await page.fill('#vault-unlock-passphrase', 'correct horse battery');
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForFunction(() => !document.getElementById('vault-lock-screen'), null, { timeout: 10000 });
      await ctx.close();
    }

    // 2. Slow (not failed) collection-store.js: sealed Vault must not be usable before lock screen shows,
    // and once loaded, normal unlock + add + lock + disable/re-enable passphrase must all work.
    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      page.on('dialog', d => d.accept());
      setFaults({});
      await seedAndSeal(page, origin);
      const before = await rawSnapshot(ctx, origin);

      setFaults({ '/app/collection-store.js': { delayMs: 2200 } });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(450);

      // During the slow load, app UI must be hidden and writes must be blocked.
      assert.equal(await page.locator('#vault-lock-screen').count(), 0);
      assert.equal(await page.locator('.tab-bar').isVisible(), false, 'app tabs must stay hidden during slow security load');
      const slowBlocked = await page.evaluate(() => {
        try { localStorage.setItem('mrtictoctalk:collection:v1', '{"watches":[]}'); return false; } catch { return true; }
      });
      assert.equal(slowBlocked, true, 'writes must be blocked during slow security load');
      assert.deepEqual(await rawSnapshot(ctx, origin), before);

      // Once collection-store.js finishes loading, lock screen appears and normal operations work.
      await page.waitForSelector('#vault-lock-screen', { timeout: 10000 });
      await page.fill('#vault-unlock-passphrase', 'correct horse battery');
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForFunction(() => !document.getElementById('vault-lock-screen'), null, { timeout: 10000 });
      assert.equal(await page.locator('.tab-bar').isVisible(), true);

      // Verify adding a watch after unlock works (write block did not stay stuck on).
      await page.click('.tab-bar [data-open="add"]');
      await page.click('#manual');
      await page.fill('#add-form input[name="brand"]', 'Omega');
      await page.fill('#add-form input[name="model"]', 'Speedmaster');
      await page.click('#save-watch');
      await page.waitForFunction(() => document.getElementById('status')?.textContent?.includes('Watch added'), null, { timeout: 8000 });
      // Verify manual lock, unlock, and turning passphrase off & back on still work.
      await page.click('.tab-bar [data-open="more"]');
      await page.click('button:has-text("Lock Vault")');
      await page.waitForSelector('#vault-lock-screen', { timeout: 8000 });
      await page.fill('#vault-unlock-passphrase', 'correct horse battery');
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForFunction(() => !document.getElementById('vault-lock-screen'), null, { timeout: 10000 });
      // Protection enable/disable UI is paused in v54; normal unlock + add + lock + unlock verified above.
      await ctx.close();
    }

    // 3. Unprotected Vault (no passphrase) still works normally with no write block.
    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      setFaults({});
      await page.goto(origin + '/app/', { waitUntil: 'load' });
      await page.click('.tab-bar [data-open="add"]');
      await page.click('#manual');
      await page.fill('#add-form input[name="brand"]', 'Seiko');
      await page.fill('#add-form input[name="model"]', 'SKX007');
      await page.click('#save-watch');
      await page.waitForFunction(() => document.getElementById('status')?.textContent?.includes('Watch added'), null, { timeout: 8000 });
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
});

async function probeBlocked(page) {
  return page.evaluate(async () => {
    const sealedBefore = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
    const attempt = fn => { try { fn(); return false; } catch { return true; } };
    const setBlocked = attempt(() => localStorage.setItem('mrtictoctalk:collection:v1', '{"watches":[]}'));
    const removeBlocked = attempt(() => localStorage.removeItem('mrtictoctalk:vault-sealed:v1'));
    const clearBlocked = attempt(() => localStorage.clear());
    let deleteBlocked = false;
    try { indexedDB.deleteDatabase('mrtictoctalk-vault-photos'); } catch { deleteBlocked = true; }
    let putBlocked = false;
    try {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('mrtictoctalk-vault-photos', 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('photos')) req.result.createObjectStore('photos', { keyPath: 'id' }); };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          try {
            const tx = db.transaction('photos', 'readwrite');
            tx.objectStore('photos').put({ id: 'probe', sealed: true });
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
          } catch (error) { db.close(); reject(error); }
        };
      });
    } catch { putBlocked = true; }
    const sealedAfter = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
    return {
      bootError: Boolean(document.getElementById('vault-boot-error')),
      reloadButton: Boolean(document.getElementById('vault-boot-reload')),
      lockScreen: Boolean(document.getElementById('vault-lock-screen')),
      setBlocked, removeBlocked, clearBlocked, deleteBlocked, putBlocked,
      sealedIntact: Boolean(sealedBefore) && sealedAfter === sealedBefore
    };
  });
}

test('async startVaultSecurity failures stay blocked with the error screen and Reload button', async t => {
  const modulePath = playwrightPath();
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file));
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome are required for the async startup failure check.');
  const pw = await import(pathToFileURL(modulePath).href);
  const { server, setFaults } = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const realStore = read('app/collection-store.js');

  const patches = {
    install: src => src.replace('export function install(storage = globalThis.localStorage) {', 'export function install(storage = globalThis.localStorage) { throw new Error("forced install failure");'),
    installHalfway: src => src.replace('  installStorage(storage);\n  installPhotos();', '  installStorage(storage);\n  throw new Error("forced install halfway failure");\n  installPhotos();'),
    settingsPanel: src => src.replace('function settingsPanel() {', 'function settingsPanel() { throw new Error("forced settingsPanel failure");'),
    lockScreen: src => src.replace('function lockScreen(onUnlocked) {', 'function lockScreen(onUnlocked) { throw new Error("forced lockScreen failure");'),
    listeners: src => src.replace('\n    armAutoLock(showLock);\n', '\n    armAutoLock(showLock);\n    throw new Error("forced listener setup failure");\n'),
    delayedLockScreen: src => src.replace(
      '    if (document.readyState === \'loading\') {',
      '    if (true) {\n      await new Promise(resolve => setTimeout(resolve, 40));\n      throw new Error("forced delayed lockScreen failure");\n    }\n    if (document.readyState === \'loading\') {'
    )
  };

  const engines = [['chromium', pw.chromium, chrome]];

  try {
    for (const [engineName, engine, executablePath] of engines) {
      const browser = await engine.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: engineName === 'chromium' ? ['--no-sandbox'] : [] });
      try {
        for (const [name, patch] of Object.entries(patches)) {
          const patched = patch(realStore);
          assert.notEqual(patched, realStore, name + ' patch must change collection-store.js');
          const ctx = await browser.newContext({ serviceWorkers: 'block' });
          const page = await ctx.newPage();
          // Record when the error screen first appears on each document, and every main frame navigation.
          const timeline = [];
          page.on('console', m => { if (m.text() === 'BOOTERR_SEEN') timeline.push({ t: Date.now(), type: 'error' }); });
          page.on('request', q => { if (q.isNavigationRequest() && q.frame() === page.mainFrame()) timeline.push({ t: Date.now(), type: 'nav' }); });
          await page.addInitScript(() => {
            let told = false;
            setInterval(() => {
              if (!told && document.getElementById('vault-boot-error')) { told = true; console.log('BOOTERR_SEEN'); }
            }, 5);
          });
          setFaults({});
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
            await (cs._debug?.enableEncryptionCore ?? cs.enableEncryption)('correct horse battery');
            await cs.lock();
          });
          await ctx.route('**/app/collection-store.js*', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: patched }));
          await page.reload({ waitUntil: 'load' });
          await page.waitForSelector('#vault-boot-error', { timeout: 8000 });
          // The error screen must be the final state. The one automatic reload has to happen before it
          // appears, never after, or the Reload button is wiped away by a navigation.
          await page.waitForTimeout(1500);
          const firstError = timeline.find(e => e.type === 'error');
          assert.ok(firstError, name + ': error screen appearance was recorded');
          const navAfterError = timeline.filter(e => e.type === 'nav' && e.t > firstError.t);
          assert.equal(navAfterError.length, 0, name + ': no navigation after the error screen appears');
          await page.waitForSelector('#vault-boot-error', { timeout: 8000 });
          const result = await probeBlocked(page);
          assert.equal(result.bootError, true, engineName + ' ' + name + ': error screen');
          assert.equal(result.reloadButton, true, engineName + ' ' + name + ': Reload button');
          assert.equal(result.setBlocked, true, engineName + ' ' + name + ': setItem blocked');
          assert.equal(result.removeBlocked, true, engineName + ' ' + name + ': sealed removeItem blocked');
          assert.equal(result.clearBlocked, true, engineName + ' ' + name + ': clear blocked');
          assert.equal(result.deleteBlocked, true, engineName + ' ' + name + ': deleteDatabase blocked');
          assert.equal(result.putBlocked, true, engineName + ' ' + name + ': photo put blocked');
          assert.equal(result.sealedIntact, true, engineName + ' ' + name + ': sealed Vault intact');
          await ctx.close();
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    server.close();
  }
});

test('gate fails closed on unreadable or corrupt sealed key, sticky retries, and pre-start ensureVaultSecurity, while allowing leftover staging key', async () => {
  const gateUrl = pathToFileURL(path.join(root, 'app/vault-security-gate.js')).href;
  const csMod = await import(pathToFileURL(path.join(root, 'app/collection-store.js')).href);
  const origLS = globalThis.localStorage;
  let seq = 0;

  function makeStorage(initial = {}, { throwOnSealed = false } = {}) {
    const map = new Map(Object.entries(initial));
    const proto = {
      get length() { return map.size; },
      key(i) { return [...map.keys()][i] ?? null; },
      getItem(k) {
        if (throwOnSealed && k === 'mrtictoctalk:vault-sealed:v1') throw new Error('storage read failed');
        return map.has(String(k)) ? map.get(String(k)) : null;
      },
      setItem(k, v) { map.set(String(k), String(v)); },
      removeItem(k) { map.delete(String(k)); },
      clear() { map.clear(); }
    };
    return { map, storage: Object.create(proto) };
  }

  try {
    // 1a. Unreadable sealed key stays blocked and locked.
    {
      csMod._debug.reset(); delete globalThis.__vaultLoadGuard;
      const { storage } = makeStorage({ 'mrtictoctalk:vault-sealed:v1': '{"v":1}' }, { throwOnSealed: true });
      globalThis.localStorage = storage;
      const gate = await import(gateUrl + '?u=' + (++seq));
      gate.startVaultSecurity({ reload() {} });
      await assert.rejects(() => gate.ensureVaultSecurity());
      assert.equal(gate.isLocked(), true);
      assert.throws(() => storage.setItem('mrtictoctalk:collection:v1', '{}'), /could not finish opening/i);
    }

    // 1b. Corrupt sealed key (non-envelope) stays blocked, and 2nd/3rd retries stay blocked.
    {
      csMod._debug.reset(); delete globalThis.__vaultLoadGuard;
      const { storage } = makeStorage({ 'mrtictoctalk:vault-sealed:v1': '{not-a-valid-envelope' });
      globalThis.localStorage = storage;
      const gate = await import(gateUrl + '?u=' + (++seq));
      gate.startVaultSecurity({ reload() {} });
      await assert.rejects(() => gate.ensureVaultSecurity());
      await assert.rejects(() => gate.ensureVaultSecurity());
      await assert.rejects(() => gate.ensureVaultSecurity());
      assert.equal(gate.isLocked(), true);
      assert.throws(() => storage.setItem('mrtictoctalk:collection:v1', '{}'), /could not finish opening/i);
    }

    // 1c. Leftover staging key with no sealed key discards staging and opens normally as plain.
    {
      csMod._debug.reset(); delete globalThis.__vaultLoadGuard;
      const { map, storage } = makeStorage({ 'mrtictoctalk:vault-sealed-staging:v1': '{"format":"mrtictoctalk-vault-at-rest-v1"}' });
      globalThis.localStorage = storage;
      const gate = await import(gateUrl + '?u=' + (++seq));
      gate.startVaultSecurity({ reload() {} });
      await gate.ensureVaultSecurity();
      assert.equal(gate.isLocked(), false);
      storage.setItem('mrtictoctalk:collection:v1', '{"watches":[]}');
      assert.equal(map.get('mrtictoctalk:collection:v1'), '{"watches":[]}');
    }

    // 3. ensureVaultSecurity() before startVaultSecurity() fails closed when a sealed key is present.
    {
      csMod._debug.reset(); delete globalThis.__vaultLoadGuard;
      const { storage } = makeStorage({ 'mrtictoctalk:vault-sealed:v1': '{"format":"mrtictoctalk-vault-at-rest-v1"}' });
      globalThis.localStorage = storage;
      const gate = await import(gateUrl + '?u=' + (++seq));
      await assert.rejects(() => gate.ensureVaultSecurity());
      assert.equal(gate.isLocked(), true);
      assert.throws(() => storage.setItem('mrtictoctalk:collection:v1', '{}'), /could not finish opening/i);
    }
  } finally {
    globalThis.localStorage = origLS;
    csMod._debug.reset(); delete globalThis.__vaultLoadGuard;
  }
});
