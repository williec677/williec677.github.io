// Regression tests for mixed-version upgrade safety and at-most-once boot auto-reload.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

// Exact v52 vault-security-gate.js (only 4 original exports: isLocked, subscribe, ensureVaultSecurity, startVaultSecurity)
const OLD_V52_GATE = `const SEALED_KEY = 'mrtictoctalk:vault-sealed:v1';
const STAGING_KEY = 'mrtictoctalk:vault-sealed-staging:v1';
function hasSealedVault() { try { return Boolean(localStorage.getItem(SEALED_KEY) || localStorage.getItem(STAGING_KEY)); } catch { return true; } }
let realModule = null, loading = null, pendingLocked = hasSealedVault(), startOptions = null, started = false;
const listeners = new Set();
export function isLocked() { return realModule ? realModule.isLocked() : pendingLocked; }
export function subscribe(fn) { if (realModule) return realModule.subscribe(fn); listeners.add(fn); return () => listeners.delete(fn); }
export function ensureVaultSecurity() {
  if (realModule) return Promise.resolve(realModule);
  loading ??= import('./collection-store.js').then(mod => {
    realModule = mod; for (const fn of listeners) mod.subscribe(fn); listeners.clear();
    if (startOptions && !started) { started = true; mod.startVaultSecurity(startOptions); }
    pendingLocked = false; return mod;
  }).catch(err => { loading = null; throw err; });
  return loading;
}
export function startVaultSecurity(options) { startOptions = options; if (pendingLocked) ensureVaultSecurity().catch(() => {}); }
`;

function playwrightPath() {
  const candidates = [
    '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs',
    path.join(root, 'node_modules/playwright/index.mjs')
  ];
  return candidates.find(file => fs.existsSync(file));
}

function findChrome() {
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file)) || null;
}

function findWebKit(pw) {
  try {
    const def = pw.webkit.executablePath();
    if (def && fs.existsSync(def)) return def;
    const cacheDir = path.dirname(path.dirname(def));
    if (fs.existsSync(cacheDir)) {
      const sibling = fs.readdirSync(cacheDir)
        .filter(d => d.startsWith('webkit-'))
        .sort()
        .reverse()
        .map(d => path.join(cacheDir, d, 'pw_run.sh'))
        .find(p => fs.existsSync(p));
      if (sibling) return sibling;
    }
  } catch { /* Not installed. */ }
  return null;
}

function createServer() {
  const layout = read('_layouts/vault-app.html');
  const body = read('app/index.html').replace(/^---[\s\S]*?---\s*/, '');
  const html = layout.replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '').replace(/\{\{(?! content)[^}]*\}\}/g, '').replace('{{ content }}', body);
  const mime = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.webmanifest': 'application/manifest+json'
  };
  let overrides = {};
  let failCounts = {}; // pathname -> remaining HTTP 500s (Infinity for always)
  let hitCounts = {};
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://x').pathname;
    hitCounts[pathname] = (hitCounts[pathname] || 0) + 1;
    if (failCounts[pathname] > 0) {
      failCounts[pathname] -= 1;
      res.writeHead(500, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('fault');
      return;
    }
    if (overrides[pathname] !== undefined) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(overrides[pathname]);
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
  });
  return {
    server,
    setOverrides: next => { overrides = { ...next }; },
    setFailCounts: next => { failCounts = { ...next }; },
    resetHits: () => { hitCounts = {}; },
    getHits: p => hitCounts[p] || 0
  };
}

async function seedVault(page, origin, sealed) {
  await page.goto(origin + '/app/', { waitUntil: 'load' });
  await page.evaluate(async () => {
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
  });
  if (sealed) {
    await page.click('.tab-bar [data-open="more"]');
    await page.evaluate(async () => {
      const mod = await import('/app/collection-store.js');
      await mod._debug.enableEncryptionCore('correct horse battery');
      await mod.flush();
    });
    await page.waitForFunction(() => localStorage.getItem('mrtictoctalk:vault-sealed:v1') !== null, null, { timeout: 25000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-lock-screen', { timeout: 10000 });
  } else {
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('count')?.textContent?.includes('1'), null, { timeout: 10000 });
  }
}

test('browser: old v52 vault-security-gate.js mixed with v54 app.js boots cleanly (sealed and plain) and auto-reload runs at most once', async t => {
  const modulePath = playwrightPath();
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file));
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server, setOverrides, setFailCounts, resetHits, getHits } = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });

  try {
    // 1. Old v52 vault-security-gate.js mixed with v54 app.js — both sealed AND plain must boot with zero errors.
    for (const sealed of [true, false]) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', e => errs.push(String(e)));
      setOverrides({}); setFailCounts({});
      await seedVault(page, origin, sealed);

      setOverrides({ '/app/vault-security-gate.js': OLD_V52_GATE });
      errs.length = 0;
      await page.reload({ waitUntil: 'domcontentloaded' });
      // The boot version check now refuses an older gate, so mixed files never run together.
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 30000 });
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => globalThis.__vaultAppBooted === true), false, 'mixed old vault-security-gate.js must not boot the app (sealed=' + sealed + ')');
      assert.equal(await page.locator('#vault-lock-screen:not([hidden])').count(), 0, 'no lock screen from an older gate (sealed=' + sealed + ')');
      if (sealed) {
        const blocked = await page.evaluate(() => { try { localStorage.removeItem('mrtictoctalk:vault-sealed:v1'); return false; } catch { return true; } });
        assert.equal(blocked, true, 'sealed removal stays blocked when an older gate is refused');
        assert.ok(await page.evaluate(() => localStorage.getItem('mrtictoctalk:vault-sealed:v1') !== null), 'sealed data kept');
      }
      await ctx.close();
    }

    // 2. Single transient failure of app.js triggers automatic reload ONCE and recovers without touching Vault data.
    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      setOverrides({}); setFailCounts({});
      await seedVault(page, origin, true);
      const sealedBefore = await page.evaluate(() => localStorage.getItem('mrtictoctalk:vault-sealed:v1'));

      resetHits();
      setFailCounts({ '/app/app.js': 1 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-lock-screen', { timeout: 10000 });
      // The version check reads app.js once per load, and a failed read now fails closed and uses the one
      // automatic reload. So app.js is requested 3 times: the failed check, then the check and the import after the reload.
      assert.equal(getHits('/app/app.js'), 3, 'app.js should fail once in the version check, then succeed after 1 automatic reload');
      const sealedAfter = await page.evaluate(() => localStorage.getItem('mrtictoctalk:vault-sealed:v1'));
      assert.equal(sealedAfter, sealedBefore, 'auto-reload must never touch sealed Vault bytes');
      await ctx.close();
    }

    // 3. Persistent failure of app.js reloads AT MOST ONCE (even when sessionStorage throws), then shows #vault-boot-error with no loop.
    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      setOverrides({}); setFailCounts({});
      await seedVault(page, origin, true);
      await page.addInitScript(() => {
        Object.defineProperty(window, 'sessionStorage', {
          get() { throw new Error('sessionStorage blocked'); }
        });
      });

      resetHits();
      setFailCounts({ '/app/app.js': Infinity });
      let loopDocLoads = 0;
      page.on('domcontentloaded', () => { loopDocLoads++; });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-boot-error', { timeout: 8000 });
      await page.waitForTimeout(1200);
      // The boot version check reads app.js once before the app loads it, so each page load can request it twice.
      assert.ok(loopDocLoads <= 2, 'must never loop when sessionStorage is unavailable; got page loads=' + loopDocLoads);
      assert.ok(getHits('/app/app.js') <= 4, 'must never loop when sessionStorage is unavailable; got hits=' + getHits('/app/app.js'));
      assert.equal(
        await page.locator('#vault-boot-error p').textContent(),
        'Your Vault could not finish opening. Your watches are still saved. Reload to try again.'
      );
      assert.equal(await page.locator('#vault-boot-reload').isVisible(), true);
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
});

test('sw precache busts CDN edge cache with ?v=VERSION while storing under canonical path', async () => {
  const vm = require('node:vm');
  const swSource = read('app/sw.js');
  const listeners = new Map();
  const stores = new Map();
  const requestedUrls = [];
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const map = stores.get(name);
      return {
        async addAll(reqs) {
          for (const req of reqs) {
            const r = await sandbox.fetch(req);
            if (!r.ok) throw Error('addAll failed');
            map.set(new URL(req.url).pathname, r);
          }
        },
        async put(key, resp) {
          const k = new URL(typeof key === 'string' ? key : key.url, 'https://mrtictoctalk.com').pathname;
          map.set(k, resp);
        },
        async match(key) {
          const k = new URL(typeof key === 'string' ? key : key.url, 'https://mrtictoctalk.com').pathname;
          return map.get(k);
        },
        async keys() { return [...map.keys()]; }
      };
    },
    async keys() { return [...stores.keys()]; },
    async delete(k) { return stores.delete(k); }
  };
  const sandbox = {
    URL, Request, Response, Headers, caches,
    self: {
      location: { origin: 'https://mrtictoctalk.com' },
      addEventListener(type, fn) { listeners.set(type, fn); },
      clients: { claim: async () => {}, matchAll: async () => [] },
      skipWaiting: async () => {}
    },
    fetch: async req => {
      const url = new URL(typeof req === 'string' ? req : req.url);
      requestedUrls.push(url.pathname + url.search);
      if (url.pathname === '/watch-search/data/index.json') {
        return new Response(JSON.stringify({ brands: [{ name: 'Rolex', files: ['rolex-1.json'] }] }), { status: 200 });
      }
      // Simulate Cloudflare edge returning stale v52 body when requested WITHOUT ?v=55,
      // and fresh v54 body when requested WITH ?v=55.
      if (url.pathname === '/app/vault-security-gate.js') {
        const body = url.search === '?v=55' ? '// fresh-v54' : '// stale-v52-edge';
        return new Response(body, { status: 200 });
      }
      return new Response('// ok', { status: 200 });
    }
  };
  vm.runInNewContext(swSource, sandbox);
  let waitPromise;
  listeners.get('install')({ waitUntil(p) { waitPromise = p; } });
  await waitPromise;
  const shell = stores.get('mrtictoctalk-vault-app-shell-55');
  assert.ok(shell, 'shell-54 cache must exist');
  const cachedGate = shell.get('/app/vault-security-gate.js');
  assert.ok(cachedGate, 'canonical /app/vault-security-gate.js key must be stored');
  assert.equal(await cachedGate.text(), '// fresh-v54', 'precache must bypass stale unversioned CDN edge copy');
  assert.ok(requestedUrls.includes('/app/vault-security-gate.js?v=55'), 'precache must request ?v=55');
});


test('PR242-1: hanging collection-store.js shows boot error after wait while keeping writes blocked, then closes cleanly on late load', async t => {
  const modulePath = playwrightPath();
  const executablePath = findChrome();
  if (!modulePath || !executablePath) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server } = createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await seedVault(page, baseUrl, true);
    await page.clock.install();
    let releaseHang;
    const hangPromise = new Promise(resolve => { releaseHang = resolve; });
    let markCsRequested;
    const csRequested = new Promise(resolve => { markCsRequested = resolve; });
    await ctx.route('**/app/collection-store.js*', async route => {
      markCsRequested();
      await hangPromise;
      await route.continue();
    });
    const nav = page.reload({ waitUntil: 'domcontentloaded' });
    // Wait deterministically until the page actually requests collection-store.js (so loadTimer is armed)
    await csRequested;
    // Advance clock past the 10s hang threshold
    await page.clock.fastForward(11000);
    await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 5000 });
    const errVisibleDuringHang = await page.locator('#vault-boot-error:not([hidden])').isVisible();
    const writeBlockedDuringHang = await page.evaluate(() => {
      try { localStorage.setItem('mrtictoctalk:collection:v1', '[]'); return false; } catch { return true; }
    });
    assert.equal(errVisibleDuringHang, true, 'boot error must appear after sensible wait on hanging load');
    assert.equal(writeBlockedDuringHang, true, 'writes must remain blocked while boot error is shown');

    // Now release the hanging module load -> boot error must close and lock screen must appear
    await page.clock.resume();
    releaseHang();
    await nav;
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 10000 });
    const errStillPresent = await page.locator('[data-vault-boot-error]').count();
    assert.equal(errStillPresent, 0, 'boot error must close cleanly once the late load succeeds');
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
});

test('PR242-2 & PR242-3: startVaultSecurity throw auto-reloads at most once (Chromium & WebKit, with and without sessionStorage), keeps writes blocked, and late load recovers', async t => {
  const modulePath = playwrightPath();
  if (!modulePath) return t.skip('Playwright required.');
  const pw = await import(pathToFileURL(modulePath).href);
  const chromePath = findChrome();
  const webkitPath = findWebKit(pw);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const realCs = fs.readFileSync(path.join(root, 'app/collection-store.js'), 'utf8');

  async function runEngineChecks(engName, browser) {
    for (const disableSessionStorage of [false, true]) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, true);
      if (disableSessionStorage) {
        await page.addInitScript(() => {
          Object.defineProperty(window, 'sessionStorage', {
            configurable: true,
            get() { throw new Error('sessionStorage blocked'); }
          });
        });
      }
      let docLoads = 0;
      page.on('domcontentloaded', () => docLoads++);
      let routeHits = 0;
      await ctx.route('**/app/collection-store.js*', async route => {
        routeHits++;
        await route.fulfill({
          status: 200,
          contentType: 'application/javascript',
          body: '// vault-app-file-version:54\nexport function isLocked(){ return true; } export function subscribe(){ return () => {}; } export function startVaultSecurity(){ throw new Error("boom"); }'
        });
      });
      await page.reload({ waitUntil: 'load' });
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 10000 });
      await page.waitForTimeout(1200);
      assert.ok(routeHits >= 1, engName + ': route handler must have intercepted collection-store.js');
      assert.ok(docLoads >= 1 && docLoads <= 2, engName + ' (noSS=' + disableSessionStorage + '): expected at most 1 auto-reload (<=2 doc loads), got ' + docLoads);
      const errVisible = await page.locator('#vault-boot-error:not([hidden])').isVisible();
      const writeBlocked = await page.evaluate(() => {
        try { localStorage.setItem('mrtictoctalk:collection:v1', '[]'); return false; } catch { return true; }
      });
      assert.equal(errVisible, true, engName + ': boot error must stay visible');
      assert.equal(writeBlocked, true, engName + ': writes must stay blocked after startVaultSecurity throw');
      await ctx.close();
    }

    // PR242-3: collection-store.js answers 500, so the version check cannot read it. That now fails closed
    // like a mismatch: the error screen stays, writes stay blocked, and a later ensureVaultSecurity() in the
    // same page must not boot the app, because the versions were never confirmed. Once the file is readable
    // again, a manual reload opens the lock screen. Data stays intact throughout.
    const ctx3 = await browser.newContext({ serviceWorkers: 'block' });
    const page3 = await ctx3.newPage();
    await seedVault(page3, baseUrl, true);
    const sealedBefore3 = await page3.evaluate(() => localStorage.getItem('mrtictoctalk:vault-sealed:v1'));
    let allowLoad = false;
    await ctx3.route('**/app/collection-store.js*', async route => {
      if (!allowLoad) {
        await route.fulfill({ status: 500, body: 'err' });
      } else {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: realCs });
      }
    });
    await page3.reload({ waitUntil: 'load' });
    await page3.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 10000 });
    allowLoad = true;
    await page3.evaluate(async () => {
      const gate = await import('/app/vault-security-gate.js');
      try { await gate.ensureVaultSecurity(); } catch { /* refused startup stays refused */ }
    });
    await page3.waitForTimeout(800);
    assert.equal(await page3.evaluate(() => globalThis.__vaultAppBooted === true), false, engName + ': app must not boot after an unreadable version check');
    assert.equal(await page3.locator('#vault-lock-screen:not([hidden])').count(), 0, engName + ': no lock screen after an unreadable version check');
    assert.equal(await page3.locator('#vault-boot-error:not([hidden])').isVisible(), true, engName + ': boot error stays visible');
    const blocked3 = await page3.evaluate(() => { try { localStorage.setItem('mrtictoctalk:collection:v1', '[]'); return false; } catch { return true; } });
    assert.equal(blocked3, true, engName + ': writes stay blocked after an unreadable version check');
    assert.equal(await page3.evaluate(() => localStorage.getItem('mrtictoctalk:vault-sealed:v1')), sealedBefore3, engName + ': sealed data kept');
    await page3.reload({ waitUntil: 'load' });
    await page3.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 10000 });
    assert.equal(await page3.locator('[data-vault-boot-error]').count(), 0, engName + ': manual reload opens the Vault once the file is readable');
    await ctx3.close();
  }

  try {
    await t.test('chromium', async st => {
      if (!chromePath) return st.skip('Chrome/Chromium not installed.');
      const browser = await pw.chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
      try { await runEngineChecks('chromium', browser); } finally { await browser.close(); }
    });
    await t.test('webkit', async st => {
      if (!webkitPath) return st.skip('WebKit not installed.');
      const browser = await pw.webkit.launch({ headless: true, executablePath: webkitPath });
      try { await runEngineChecks('webkit', browser); } finally { await browser.close(); }
    });
  } finally {
    server.close();
  }
});

test('PR225-active-sw: active service worker serving broken collection-store.js still triggers boot error and blocks writes', async t => {
  const modulePath = playwrightPath();
  const chromePath = findChrome();
  if (!modulePath || !chromePath) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await seedVault(page, baseUrl, true);
    // Wait for real Service Worker to install and control the page
    await page.waitForFunction(async () => {
      const reg = await navigator.serviceWorker?.ready;
      return Boolean(reg?.active);
    }, null, { timeout: 15000 });
    await page.reload({ waitUntil: 'load' });
    const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
    assert.equal(controlled, true, 'page must be controlled by the active Service Worker');
    // Replace collection-store.js inside the active SW cache with a throwing module so the SW itself serves the broken file
    await page.evaluate(async () => {
      const cache = await caches.open('mrtictoctalk-vault-app-shell-55');
      await cache.put('/app/collection-store.js', new Response(
        'export function isLocked(){ return true; } export function subscribe(){ return () => {}; } export function startVaultSecurity(){ throw new Error("sw-boom"); }',
        { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8' } }
      ));
    });
    // Also mark session retry used so we test the active SW cache directly without auto-reload deleting the cache
    await page.evaluate(() => { sessionStorage.setItem('vaultBootRetry', '1'); });
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 10000 });
    const writeBlocked = await page.evaluate(() => {
      try { localStorage.setItem('mrtictoctalk:collection:v1', '[]'); return false; } catch { return true; }
    });
    assert.equal(writeBlocked, true, 'writes must remain blocked when active SW serves a broken collection-store.js');
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
});

test('PR225-late-load: >10s delayed app.js + collection-store.js keeps writes blocked with no plain-write window, then unlock and saves persist (Chromium & WebKit)', async t => {
  const modulePath = playwrightPath();
  if (!modulePath) return t.skip('Playwright required.');
  const pw = await import(pathToFileURL(modulePath).href);
  const chromePath = findChrome();
  const webkitPath = findWebKit(pw);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  async function runLateLoad(engName, browser) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await seedVault(page, baseUrl, true);
    let releaseApp, releaseCs;
    const appHold = new Promise(r => { releaseApp = r; });
    const csHold = new Promise(r => { releaseCs = r; });
    let appHits = 0, csHits = 0;
    await ctx.route('**/app/app.js*', async route => { appHits++; await appHold; await route.continue(); });
    await ctx.route('**/app/collection-store.js*', async route => { csHits++; await csHold; await route.continue(); });

    const t0 = Date.now();
    const nav = page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
    const waitedMs = Date.now() - t0;
    assert.ok(waitedMs >= 9500, engName + ': boot error should appear after ~10s delay, got ' + waitedMs + 'ms');
    assert.ok(appHits >= 1, engName + ': app.js must have been intercepted');
    const blockedAtTimeout = await page.evaluate(() => {
      try { localStorage.setItem('mrtictoctalk:probe', '1'); return false; } catch { return true; }
    });
    assert.equal(blockedAtTimeout, true, engName + ': writes must be blocked after 10s boot timeout');

    // Release app.js while collection-store.js stays held: NO plain-write window allowed!
    releaseApp();
    await page.waitForTimeout(800);
    assert.ok(csHits >= 1, engName + ': collection-store.js must have been intercepted');
    const midWindow = await page.evaluate(() => {
      const main = document.querySelector('main');
      const navEl = document.querySelector('.tab-bar');
      let blocked = false;
      try { localStorage.setItem('mrtictoctalk:plain-probe', 'oops'); } catch { blocked = true; }
      return { mainHidden: main?.hidden, mainInert: main?.inert, navHidden: navEl?.hidden, blocked };
    });
    assert.equal(midWindow.blocked, true, engName + ': writes must stay blocked between app.js and collection-store.js');
    assert.equal(midWindow.mainHidden, true, engName + ': main must stay hidden while collection-store.js is pending');
    assert.equal(midWindow.mainInert, true, engName + ': main must stay inert while collection-store.js is pending');

    // Now release collection-store.js -> unlock -> save wishlist + IDB + flush -> reload -> verify persisted!
    releaseCs();
    await nav.catch(() => {});
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 10000 });
    await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
    await page.click('#vault-lock-screen button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 20000 });

    const saveRes = await page.evaluate(async () => {
      localStorage.setItem('mrtictoctalk:wishlist:v1', JSON.stringify([{ id: 'late-load-ok' }]));
      const mod = await import('/app/collection-store.js');
      await mod.flush();
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('late-load-probe', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('s');
        req.onsuccess = () => {
          const tx = req.result.transaction('s', 'readwrite');
          tx.objectStore('s').put('ok', 'k');
          tx.oncomplete = () => { req.result.close(); resolve(); };
          tx.onerror = () => { req.result.close(); reject(tx.error); };
        };
        req.onerror = () => reject(req.error);
      });
      return true;
    });
    assert.equal(saveRes, true, engName + ': post-unlock saves must succeed after >10s late load');

    await page.unrouteAll();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 10000 });
    await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
    await page.click('#vault-lock-screen button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 20000 });
    const persisted = await page.evaluate(() => (localStorage.getItem('mrtictoctalk:wishlist:v1') || '').includes('late-load-ok'));
    assert.equal(persisted, true, engName + ': edits saved after >10s late load must persist across reload');
    await ctx.close();
  }

  try {
    await t.test('chromium', async st => {
      if (!chromePath) return st.skip('Chrome/Chromium not installed.');
      const browser = await pw.chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
      try { await runLateLoad('chromium', browser); } finally { await browser.close(); }
    });
    await t.test('webkit', async st => {
      if (!webkitPath) return st.skip('WebKit not installed.');
      const browser = await pw.webkit.launch({ headless: true, executablePath: webkitPath });
      try { await runLateLoad('webkit', browser); } finally { await browser.close(); }
    });
  } finally {
    server.close();
  }
});

test('PR225-retry-and-offline: single retry budget across app.js + collection-store.js and offline shell cache preserved', async t => {
  const modulePath = playwrightPath();
  const chromePath = findChrome();
  if (!modulePath || !chromePath) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
  try {
    // 1. Failing app.js once AND collection-store.js once triggers at most ONE auto-reload total (docLoads === 2)
    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, true);
      let docLoads = 0, appHits = 0, csHits = 0;
      page.on('domcontentloaded', () => docLoads++);
      await ctx.route('**/app/app.js*', async route => {
        appHits++;
        if (appHits === 1) await route.fulfill({ status: 500, body: 'fail1' });
        else await route.continue();
      });
      await ctx.route('**/app/collection-store.js*', async route => {
        csHits++;
        if (csHits === 1) await route.fulfill({ status: 500, body: 'fail2' });
        else await route.continue();
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      // The version check reads each app file before boot, so a failure that happens only once is
      // already over by the time the app loads. Either way there is at most one automatic reload,
      // and the Vault ends on the lock screen or the error screen with writes blocked.
      await page.waitForSelector('#vault-boot-error:not([hidden]), #vault-lock-screen:not([hidden])', { timeout: 15000 });
      await page.waitForTimeout(800);
      assert.ok(docLoads >= 1 && docLoads <= 2, 'must perform at most 1 auto-reload across both app.js and collection-store.js stages; got docLoads=' + docLoads);
      if (await page.locator('#vault-lock-screen:not([hidden])').count()) {
        assert.equal(await page.locator('#vault-boot-error:not([hidden])').count(), 0, 'no error screen after a successful start');
      } else {
        const blocked = await page.evaluate(() => { try { localStorage.setItem('mrtictoctalk:collection:v1', '[]'); return false; } catch { return true; } });
        assert.equal(blocked, true, 'writes blocked on the error screen');
      }
      await ctx.close();
    }
    // 2. When offline, tryAutoReloadOnce must NOT delete mrtictoctalk-vault-app-shell-55
    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, true);
      await page.evaluate(async () => {
        const c = await caches.open('mrtictoctalk-vault-app-shell-55');
        await c.put('/app/', new Response('cached-shell'));
      });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      });
      await ctx.route('**/app/app.js*', async route => { await route.fulfill({ status: 500, body: 'offline' }); });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 10000 });
      const keys = await page.evaluate(() => caches.keys());
      assert.ok(keys.includes('mrtictoctalk-vault-app-shell-55'), 'offline boot failure must preserve installed v54 shell cache');
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
});

async function shellSnapshot(page) {
  return page.evaluate(async () => {
    const name = 'mrtictoctalk-vault-app-shell-55';
    const keys = await caches.keys();
    if (!keys.includes(name)) return { present: false, entries: 0, digest: '' };
    const cache = await caches.open(name);
    const reqs = (await cache.keys()).sort((a, b) => a.url.localeCompare(b.url));
    const parts = [];
    for (const req of reqs) {
      const res = await cache.match(req);
      const buf = await res.arrayBuffer();
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), b => b.toString(16).padStart(2, '0')).join('');
      parts.push(new URL(req.url).pathname + ':' + hash);
    }
    return { present: true, entries: reqs.length, digest: parts.join('|') };
  });
}

async function installVault(page, origin) {
  await seedVault(page, origin, true);
  await page.waitForFunction(async () => Boolean((await navigator.serviceWorker?.ready)?.active), null, { timeout: 20000 });
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('#vault-lock-screen', { timeout: 15000 });
  const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
  assert.equal(controlled, true, 'installed Vault page must be controlled by its service worker');
  // Keep the installed worker registered and its saved files, but make the next load come from the network.
  await page.evaluate(async () => {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map(r => r.unregister()));
  });
}

test('PR225-weak-connection: online phone with failing requests keeps the saved v54 files and the installed Vault still opens offline', async t => {
  const modulePath = playwrightPath();
  const chromePath = findChrome();
  if (!modulePath || !chromePath) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
  try {
    for (const mode of ['every request fails', 'some fail partway through', 'responses never finish']) {
      await t.test(mode, async () => {
        const ctx = await browser.newContext();
        const page = await ctx.newPage();
        try {
          await installVault(page, baseUrl);
          const before = await shellSnapshot(page);
          assert.equal(before.present, true, 'saved v54 shell must exist before the failed load');
          assert.ok(before.entries > 10, 'saved v54 shell must be complete, entries=' + before.entries);
          let hits = 0;
          await ctx.route('**/*', async route => {
            const pathname = new URL(route.request().url()).pathname;
            if (pathname === '/app/' || pathname === '/app' || pathname === '/app/index.html') return route.continue();
            hits++;
            if (mode === 'every request fails') return route.abort('failed');
            if (mode === 'some fail partway through') {
              if (hits % 2 === 0) return route.abort('failed');
              return route.fulfill({ status: 200, contentType: 'text/javascript', body: '// cut off' });
            }
            await new Promise(() => {});
          });
          assert.equal(await page.evaluate(() => navigator.onLine), true, 'phone must report online');
          await page.reload({ waitUntil: 'commit', timeout: 15000 }).catch(() => {});
          await page.waitForTimeout(mode === 'responses never finish' ? 18000 : 8000);
          const after = await shellSnapshot(page);
          assert.equal(after.present, true, mode + ': saved v54 shell must not be deleted');
          assert.equal(after.digest, before.digest, mode + ': saved v54 files must stay byte identical');
          await ctx.unrouteAll({ behavior: 'ignoreErrors' });
          // Network is back only long enough to register the worker again. The saved files were
          // already compared above, before any online reload could refill them.
          await page.goto(baseUrl + '/app/', { waitUntil: 'load', timeout: 20000 });
          await page.evaluate(async () => {
            await navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' });
            await navigator.serviceWorker.ready;
          });
          await page.reload({ waitUntil: 'load' });
          await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 15000 });
          await ctx.setOffline(true);
          await page.goto(baseUrl + '/app/', { waitUntil: 'domcontentloaded', timeout: 15000 });
          await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
          assert.equal(await page.locator('#vault-lock-screen:not([hidden])').isVisible(), true, mode + ': installed Vault must open offline afterward');
        } finally {
          await ctx.close();
        }
      });
    }
  } finally {
    await browser.close();
    server.close();
  }
});

test('PR225-broken-cache: a genuinely broken cached file is replaced only by verified fresh files and recovers with at most one automatic reload', async t => {
  const modulePath = playwrightPath();
  const chromePath = findChrome();
  if (!modulePath || !chromePath) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await seedVault(page, baseUrl, true);
    await page.waitForFunction(async () => Boolean((await navigator.serviceWorker?.ready)?.active), null, { timeout: 20000 });
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#vault-lock-screen', { timeout: 15000 });
    assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), true);
    await page.evaluate(async () => {
      const cache = await caches.open('mrtictoctalk-vault-app-shell-55');
      await cache.put('/app/collection-store.js', new Response('export function isLocked(){ return true; } export function subscribe(){ return () => {}; } export function startVaultSecurity(){ throw new Error("broken cached file"); }', { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8' } }));
    });
    let docLoads = 0;
    page.on('domcontentloaded', () => docLoads++);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 20000 });
    await page.waitForTimeout(1000);
    assert.ok(docLoads >= 1 && docLoads <= 2, 'broken cached file must recover with at most one automatic reload, docLoads=' + docLoads);
    const restored = await page.evaluate(async () => {
      const cache = await caches.open('mrtictoctalk-vault-app-shell-55');
      const res = await cache.match('/app/collection-store.js');
      return res ? await res.text() : '';
    });
    assert.equal(restored.includes('broken cached file'), false, 'broken cached file must be replaced by the verified fresh file');
    assert.equal(await page.locator('#vault-boot-error:not([hidden])').count(), 0, 'boot error must not stay after recovery');
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
});

async function unlockVault(page) {
  await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
  await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
  await page.click('#vault-lock-screen button[type="submit"]');
  await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 20000 });
}

test('PR225-late-load-gate-holds: boot error clears and lock screen shows after late load while gate still holds the guard, and a second late failure shows the error again with writes blocked', async t => {
  const modulePath = playwrightPath();
  if (!modulePath) return t.skip('Playwright required.');
  const pw = await import(pathToFileURL(modulePath).href);
  const chromePath = findChrome();
  const webkitPath = findWebKit(pw);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  async function run(engName, browser) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await seedVault(page, baseUrl, true);
    let releaseApp, releaseCs;
    const appHold = new Promise(r => { releaseApp = r; });
    const csHold = new Promise(r => { releaseCs = r; });
    let appHits = 0, csHits = 0;
    await ctx.route('**/app/app.js*', async route => { appHits++; await appHold; await route.continue(); });
    await ctx.route('**/app/collection-store.js*', async route => { csHits++; await csHold; await route.continue(); });
    const nav = page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
    assert.ok(appHits >= 1, engName + ': app.js delay must have taken effect');
    releaseApp();
    await page.waitForTimeout(800);
    assert.ok(csHits >= 1, engName + ': collection-store.js delay must have taken effect');
    const whileGateHolds = await page.evaluate(() => {
      let blocked = false;
      try { localStorage.setItem('mrtictoctalk:probe-gate', '1'); } catch { blocked = true; }
      return {
        blocked,
        errorVisible: Boolean(document.querySelector('#vault-boot-error:not([hidden])')),
        mainHidden: document.querySelector('main')?.hidden === true
      };
    });
    assert.equal(whileGateHolds.blocked, true, engName + ': writes must stay blocked while the gate still holds the guard');
    releaseCs();
    await nav.catch(() => {});
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    assert.equal(await page.locator('#vault-boot-error').count(), 0, engName + ': boot error must disappear after the late load');
    assert.equal(await page.locator('#vault-lock-screen:not([hidden])').isVisible(), true, engName + ': lock screen must show after the late load');
    await unlockVault(page);
    const saved = await page.evaluate(() => {
      localStorage.setItem('mrtictoctalk:wishlist:v1', JSON.stringify([{ id: 'late-gate-ok' }]));
      return true;
    });
    assert.equal(saved, true, engName + ': save after late load must succeed');

    // Second late failure: hang collection-store.js again past the timeout.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    let releaseCs2;
    const csHold2 = new Promise(r => { releaseCs2 = r; });
    let csHits2 = 0;
    await ctx.route('**/app/collection-store.js*', async route => { csHits2++; await csHold2; await route.continue(); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
    assert.ok(csHits2 >= 1, engName + ': second hanging load must have been intercepted');
    const second = await page.evaluate(() => {
      let blocked = false;
      try { localStorage.setItem('mrtictoctalk:collection:v1', '[]'); } catch { blocked = true; }
      return { blocked, errorVisible: Boolean(document.querySelector('#vault-boot-error:not([hidden])')) };
    });
    assert.equal(second.errorVisible, true, engName + ': second late failure must show the boot error again');
    assert.equal(second.blocked, true, engName + ': writes must be blocked on the second late failure');
    releaseCs2();
    await ctx.close();
  }

  try {
    await t.test('chromium', async st => {
      if (!chromePath) return st.skip('Chrome/Chromium not installed.');
      const browser = await pw.chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
      try { await run('chromium', browser); } finally { await browser.close(); }
    });
    await t.test('webkit', async st => {
      if (!webkitPath) return st.skip('WebKit not installed.');
      const browser = await pw.webkit.launch({ headless: true, executablePath: webkitPath });
      try { await run('webkit', browser); } finally { await browser.close(); }
    });
  } finally {
    server.close();
  }
});

test('PR225-async-start: setup errors stay blocked with boot error and Reload, unlock and plain Vault still save (Chromium & WebKit)', async t => {
  const modulePath = playwrightPath();
  if (!modulePath) return t.skip('Playwright required.');
  const pw = await import(pathToFileURL(modulePath).href);
  const chromePath = findChrome();
  const webkitPath = findWebKit(pw);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const original = fs.readFileSync(path.join(root, 'app/collection-store.js'), 'utf8');

  function mutate(which, delayed) {
    if (which === 'install') {
      const needle = 'export function install(storage = globalThis.localStorage) {';
      assert.ok(original.includes(needle), 'install must exist');
      if (!delayed) return original.replace(needle, needle + " throw new Error('forced async start failure');");
      return original.replace(needle, needle + " return (async () => { await new Promise(r => setTimeout(r, 300)); throw new Error('forced async start failure'); })();");
    }
    const needle = which === 'settingsPanel' ? 'function settingsPanel() {' : 'function lockScreen(onUnlocked) {';
    assert.ok(original.includes(needle), which + ' must exist');
    if (!delayed) return original.replace(needle, needle + " throw new Error('forced async start failure');");
    return original.replace(needle, needle + " return new Promise((_, reject) => setTimeout(() => reject(new Error('forced async start failure')), 400));");
  }

  async function probe(page) {
    return page.evaluate(() => {
      const sealedBefore = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
      const tries = {};
      for (const [name, fn] of [
        ['setItem', () => localStorage.setItem('mrtictoctalk:collection:v1', '[]')],
        ['removeSealed', () => localStorage.removeItem('mrtictoctalk:vault-sealed:v1')],
        ['clear', () => localStorage.clear()],
        ['deleteDatabase', () => indexedDB.deleteDatabase('mrtictoctalk-vault-photos')],
      ]) {
        try { fn(); tries[name] = 'allowed'; } catch { tries[name] = 'blocked'; }
      }
      return {
        tries,
        sealedIntact: sealedBefore !== null && localStorage.getItem('mrtictoctalk:vault-sealed:v1') === sealedBefore,
        bootError: Boolean(document.querySelector('#vault-boot-error:not([hidden])')),
        reloadBtn: Boolean(document.querySelector('#vault-boot-reload')),
      };
    });
  }

  async function runEngine(engName, browser) {
    for (const which of ['install', 'settingsPanel', 'lockScreen']) {
      for (const delayed of [false, true]) {
        const ctx = await browser.newContext({ serviceWorkers: 'block' });
        const page = await ctx.newPage();
        await seedVault(page, baseUrl, true);
        const body = mutate(which, delayed);
        await ctx.route('**/app/collection-store.js*', route => route.fulfill({ status: 200, contentType: 'application/javascript', body }));
        await page.reload({ waitUntil: 'domcontentloaded' });
        if (delayed) {
          await page.waitForFunction(() => Boolean(globalThis.__vaultWriteGuard && globalThis.__vaultWriteGuard.active()), null, { timeout: 8000 }).catch(() => {});
          const mid = await probe(page).catch(err => {
            if (!String(err.message).includes('Execution context was destroyed')) throw err;
            return null;
          });
          if (mid) {
            const midLabel = engName + ' ' + which + ' delayed mid';
            assert.deepEqual(mid.tries, { setItem: 'blocked', removeSealed: 'blocked', clear: 'blocked', deleteDatabase: 'blocked' }, midLabel + ': writes and deletes must stay blocked before the error appears');
            assert.equal(mid.sealedIntact, true, midLabel + ': sealed Vault bytes must stay intact');
          }
        }
        await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
        // A setup failure may use the single automatic reload. Wait until that navigation settles.
        await page.waitForLoadState('domcontentloaded');
        await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
        let state;
        try { state = await probe(page); }
        catch (err) {
          if (!String(err.message).includes('Execution context was destroyed')) throw err;
          await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
          state = await probe(page);
        }
        const label = engName + ' ' + which + (delayed ? ' delayed' : ' immediate');
        assert.equal(state.bootError, true, label + ': boot error must show');
        assert.equal(state.reloadBtn, true, label + ': Reload button must show');
        assert.deepEqual(state.tries, { setItem: 'blocked', removeSealed: 'blocked', clear: 'blocked', deleteDatabase: 'blocked' }, label + ': writes and deletes must stay blocked');
        assert.equal(state.sealedIntact, true, label + ': sealed Vault bytes must stay intact');
        await ctx.close();
      }
    }

    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, true);
      const locked = await probe(page);
      assert.equal(locked.tries.setItem, 'blocked', engName + ': writes stay blocked while locked');
      assert.equal(locked.tries.removeSealed, 'blocked', engName + ': sealed key removal stays blocked while locked');
      assert.equal(locked.tries.deleteDatabase, 'blocked', engName + ': deleteDatabase stays blocked while locked');
      await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 20000 });
      const save = await page.evaluate(() => {
        try { localStorage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([{ id: 'after-unlock' }])); return 'saved'; }
        catch (e) { return 'blocked'; }
      });
      assert.equal(save, 'saved', engName + ': save after successful unlock must work');
      await ctx.close();
    }

    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, false);
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => document.getElementById('count')?.textContent?.includes('1'), null, { timeout: 15000 });
      const save = await page.evaluate(() => {
        try { localStorage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([{ id: 'plain-ok' }])); return 'saved'; }
        catch (e) { return 'blocked'; }
      });
      assert.equal(save, 'saved', engName + ': Vault without a passphrase must still save');
      await ctx.close();
    }
  }

  try {
    await t.test('chromium', async st => {
      if (!chromePath) return st.skip('Chrome/Chromium not installed.');
      const browser = await pw.chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
      try { await runEngine('chromium', browser); } finally { await browser.close(); }
    });
    await t.test('webkit', async st => {
      if (!webkitPath) return st.skip('WebKit not installed.');
      const browser = await pw.webkit.launch({ headless: true, executablePath: webkitPath });
      try { await runEngine('webkit', browser); } finally { await browser.close(); }
    });
  } finally {
    server.close();
  }
});


test('PR225-fail-closed-cases: sealed read failure, second start, ensure before start options, and old cached collection-store', async t => {
  const modulePath = playwrightPath();
  if (!modulePath) return t.skip('Playwright required.');
  const pw = await import(pathToFileURL(modulePath).href);
  const chromePath = findChrome();
  const webkitPath = findWebKit(pw);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const currentStore = fs.readFileSync(path.join(root, 'app/collection-store.js'), 'utf8');
  // Real older cached collection-store.js files, stored beside the tests so a shallow CI checkout can read them.
  const olderStores = [
    ['v52', fs.readFileSync(path.join(__dirname, 'fixtures/vault-older/v52-collection-store.js'), 'utf8')],
    ['v53', fs.readFileSync(path.join(__dirname, 'fixtures/vault-older/v53-collection-store.js'), 'utf8')],
  ];

  async function blockedProbe(page) {
    return page.evaluate(() => {
      const sealedBefore = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
      const tries = {};
      for (const [name, fn] of [
        ['setItem', () => localStorage.setItem('mrtictoctalk:collection:v1', '[]')],
        ['removeSealed', () => localStorage.removeItem('mrtictoctalk:vault-sealed:v1')],
        ['clear', () => localStorage.clear()],
        ['deleteDatabase', () => indexedDB.deleteDatabase('mrtictoctalk-vault-photos')],
      ]) {
        try { fn(); tries[name] = 'allowed'; } catch { tries[name] = 'blocked'; }
      }
      return {
        tries,
        sealedIntact: sealedBefore !== null && localStorage.getItem('mrtictoctalk:vault-sealed:v1') === sealedBefore,
        bootError: Boolean(document.querySelector('#vault-boot-error:not([hidden])')),
        reloadBtn: Boolean(document.querySelector('#vault-boot-reload')),
      };
    });
  }

  async function runEngine(engName, browser) {
    {
      const needle = "if (raw.get(SEALED_KEY) !== null && isAtRestEnvelope(raw.get(SEALED_KEY))) mode = 'locked';";
      assert.ok(currentStore.includes(needle), 'sealed read must exist');
      const body = currentStore.replace(needle, "throw new Error('forced sealed read failure');");
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, true);
      await ctx.route('**/app/collection-store.js*', route => route.fulfill({ status: 200, contentType: 'application/javascript', body }));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
      await page.waitForLoadState('domcontentloaded');
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
      let state;
      try { state = await blockedProbe(page); }
      catch (err) {
        if (!String(err.message).includes('Execution context was destroyed')) throw err;
        await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
        state = await blockedProbe(page);
      }
      assert.equal(state.bootError, true, engName + ' sealed read: boot error');
      assert.equal(state.reloadBtn, true, engName + ' sealed read: Reload');
      assert.deepEqual(state.tries, { setItem: 'blocked', removeSealed: 'blocked', clear: 'blocked', deleteDatabase: 'blocked' }, engName + ' sealed read: writes stay blocked');
      assert.equal(state.sealedIntact, true, engName + ' sealed read: sealed intact');
      await ctx.close();
    }

    {
      const body = currentStore.replace('export function install(storage = globalThis.localStorage) {', "export function install(storage = globalThis.localStorage) { throw new Error('forced install failure');");
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, true);
      await ctx.route('**/app/collection-store.js*', route => route.fulfill({ status: 200, contentType: 'application/javascript', body }));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
      await page.waitForTimeout(500);
      await page.evaluate(async () => {
        const gate = await import('/app/vault-security-gate.js');
        gate.startVaultSecurity({ reload() {} });
        await gate.ensureVaultSecurity().catch(() => {});
      }).catch(() => {});
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 15000 });
      const state = await blockedProbe(page);
      assert.equal(state.bootError, true, engName + ' second start: boot error stays');
      assert.deepEqual(state.tries, { setItem: 'blocked', removeSealed: 'blocked', clear: 'blocked', deleteDatabase: 'blocked' }, engName + ' second start: writes stay blocked');
      assert.equal(state.sealedIntact, true, engName + ' second start: sealed intact');
      await ctx.close();
    }

    {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, true);
      await ctx.route('**/app/app.js*', async route => {
        await new Promise(resolve => setTimeout(resolve, 4000));
        await route.continue().catch(() => {});
      });
      const reload = page.reload({ waitUntil: 'domcontentloaded' }).catch(err => err);
      await reload;
      await page.waitForFunction(() => Boolean(globalThis.__vaultWriteGuard && globalThis.__vaultWriteGuard.active()), null, { timeout: 8000 });
      await page.evaluate(async () => {
        const gate = await import('/app/vault-security-gate.js');
        await gate.ensureVaultSecurity().catch(() => {});
      });
      const state = await blockedProbe(page);
      assert.deepEqual(state.tries, { setItem: 'blocked', removeSealed: 'blocked', clear: 'blocked', deleteDatabase: 'blocked' }, engName + ' ensure before start options: writes stay blocked');
      assert.equal(state.sealedIntact, true, engName + ' ensure before start options: sealed intact');
      await reload;
      await ctx.close();
    }

    for (const [olderName, oldStore] of olderStores) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await seedVault(page, baseUrl, true);
      await ctx.route('**/app/collection-store.js*', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: oldStore }));
      await page.reload({ waitUntil: 'domcontentloaded' });
      // The boot version check refuses an older store, so it never runs.
      await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 30000 });
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => globalThis.__vaultAppBooted === true), false, engName + ' ' + olderName + ' old store: must not boot the app');
      const locked = await blockedProbe(page);
      assert.equal(locked.tries.removeSealed, 'blocked', engName + ' old store: sealed removal blocked while locked');
      assert.equal(locked.tries.setItem, 'blocked', engName + ' ' + olderName + ' old store: writes blocked while locked');
      assert.equal(locked.tries.deleteDatabase, 'blocked', engName + ' ' + olderName + ' old store: database deletion blocked while locked');
      assert.equal(locked.sealedIntact ?? true, true, engName + ' old store: sealed intact');
      await ctx.close();
    }
  }

  try {
    await t.test('chromium', async st => {
      if (!chromePath) return st.skip('Chrome/Chromium not installed.');
      const browser = await pw.chromium.launch({ headless: true, executablePath: chromePath, args: ['--no-sandbox'] });
      try { await runEngine('chromium', browser); } finally { await browser.close(); }
    });
    await t.test('webkit', async st => {
      if (!webkitPath) return st.skip('WebKit not installed.');
      const browser = await pw.webkit.launch({ headless: true, executablePath: webkitPath });
      try { await runEngine('webkit', browser); } finally { await browser.close(); }
    });
  } finally {
    server.close();
  }
});

test('sw PRECACHE_HASHES matches exact SHA-256 of every static precached file and layout has version marker', () => {
  const crypto = require('node:crypto');
  const swSource = read('app/sw.js');
  const verMatch = /const VERSION = (\d+);/.exec(swSource);
  assert.ok(verMatch, 'VERSION must exist in app/sw.js');
  const version = verMatch[1];
  const layout = read('_layouts/vault-app.html');
  assert.ok(layout.includes('data-vault-shell="' + version + '"'), '_layouts/vault-app.html must carry data-vault-shell="' + version + '"');

  const staticMatch = /const STATIC = \[([\s\S]*?)\];/.exec(swSource);
  assert.ok(staticMatch, 'STATIC array must exist in app/sw.js');
  const sil = /const SILHOUETTE = '([^']+)';/.exec(swSource)[1]; const staticFiles = [...staticMatch[1].matchAll(/'([^']+)'|"([^"]+)"|\b(SILHOUETTE)\b/g)].map(m => m[1] || m[2] || sil);

  const hashMatch = /const PRECACHE_HASHES = \{([\s\S]*?)\};/.exec(swSource);
  assert.ok(hashMatch, 'PRECACHE_HASHES map must exist in app/sw.js');
  const hashes = Object.fromEntries([...hashMatch[1].matchAll(/'([^']+)'\s*:\s*'([0-9a-f]{64})'/g)].map(m => [m[1], m[2]]));

  const jekyllBuilt = new Set(['/app/', '/app/observations.json']);
  const expectedFiles = staticFiles.filter(f => !jekyllBuilt.has(f));
  assert.deepEqual(Object.keys(hashes).sort(), [...expectedFiles].sort(), 'PRECACHE_HASHES keys must match every non-Jekyll STATIC file');
  for (const file of expectedFiles) {
    const diskBytes = fs.readFileSync(path.join(root, file.slice(1)));
    assert.notEqual(diskBytes.slice(0, 4).toString('utf8'), '---\n', file + ' has Jekyll front matter and cannot be source-hashed');
    const actual = crypto.createHash('sha256').update(diskBytes).digest('hex');
    assert.equal(hashes[file], actual, 'SHA-256 mismatch for ' + file + ' (update PRECACHE_HASHES in app/sw.js)');
  }
});

test('sw precache rejects stale edge copy (single file, multiple files, and stale /app/ marker) without creating shell cache, then succeeds when fresh files arrive', async () => {
  const vm = require('node:vm');
  const swSource = read('app/sw.js');
  const layout = read('_layouts/vault-app.html');
  const body = read('app/index.html').replace(/^---[\s\S]*?---\s*/, '');
  const freshHtml = layout.replace(/\{\{(?! content)[^}]*\}\}/g, '').replace('{{ content }}', body);

  async function runInstall(stalePaths) {
    const stores = new Map();
    const listeners = new Map();
    const caches = {
      async open(name) {
        if (!stores.has(name)) stores.set(name, new Map());
        const map = stores.get(name);
        return {
          async addAll(reqs) { for (const r of reqs) map.set(new URL(typeof r === 'string' ? r : r.url, 'https://mrtictoctalk.com').pathname, new Response('ok')); },
          async put(key, resp) { map.set(new URL(typeof key === 'string' ? key : key.url, 'https://mrtictoctalk.com').pathname, resp); },
          async match(key) { return map.get(new URL(typeof key === 'string' ? key : key.url, 'https://mrtictoctalk.com').pathname); },
          async keys() { return [...map.keys()]; }
        };
      },
      async keys() { return [...stores.keys()]; },
      async delete(k) { return stores.delete(k); }
    };
    const sandbox = {
      URL, Request, Response, Headers, TextDecoder, Uint8Array, crypto: globalThis.crypto, caches,
      self: {
        location: { origin: 'https://mrtictoctalk.com' },
        addEventListener(type, fn) { listeners.set(type, fn); },
        clients: { claim: async () => {}, matchAll: async () => [] },
        skipWaiting: async () => {}
      },
      fetch: async req => {
        const url = new URL(typeof req === 'string' ? req : req.url);
        if (url.pathname === '/watch-search/data/index.json') {
          return new Response(JSON.stringify({ brands: [{ name: 'Rolex', files: ['rolex-1.json'] }] }), { status: 200 });
        }
        if (stalePaths.has(url.pathname)) {
          if (url.pathname === '/app/') return new Response('<html><body>stale v52 shell</body></html>', { status: 200 });
          return new Response('// stale edge bytes for ' + url.pathname, { status: 200 });
        }
        if (url.pathname === '/app/') return new Response(freshHtml, { status: 200 });
        if (url.pathname === '/app/observations.json') return new Response(JSON.stringify({ observations: [] }), { status: 200 });
        return new Response(fs.readFileSync(path.join(root, url.pathname.slice(1))), { status: 200 });
      }
    };
    vm.runInNewContext(swSource, sandbox);
    let p;
    listeners.get('install')({ waitUntil(promise) { p = promise; } });
    let err = null;
    try { await p; } catch (e) { err = e; }
    return { err, stores };
  }

  const staticMatch = /const STATIC = \[([\s\S]*?)\];/.exec(swSource);
  const sil = /const SILHOUETTE = '([^']+)';/.exec(swSource)[1]; const staticFiles = [...staticMatch[1].matchAll(/'([^']+)'|"([^"]+)"|\b(SILHOUETTE)\b/g)].map(m => m[1] || m[2] || sil);
  for (const file of staticFiles) {
    const res = await runInstall(new Set([file]));
    assert.ok(res.err, 'install must fail when ' + file + ' is stale');
    assert.equal(res.stores.has('mrtictoctalk-vault-app-shell-55'), false, 'shell-54 must not be created when ' + file + ' is stale');
  }

  const multi = await runInstall(new Set(['/app/', '/app/app.js', '/app/vault-security-gate.js']));
  assert.ok(multi.err, 'install must fail when several files are stale');
  assert.equal(multi.stores.has('mrtictoctalk-vault-app-shell-55'), false, 'shell-54 must not be created when several files are stale');

  const ok = await runInstall(new Set());
  assert.equal(ok.err, null, 'install must succeed once all fresh files arrive');
  const shell = ok.stores.get('mrtictoctalk-vault-app-shell-55');
  assert.ok(shell, 'shell-54 must exist after fresh install');
  for (const file of staticFiles) assert.ok(shell.has(file), file + ' must be stored in shell-54');
});
