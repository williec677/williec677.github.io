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
      if (sealed) {
        await page.waitForSelector('#vault-lock-screen', { timeout: 8000 });
      } else {
        await page.waitForFunction(() => document.getElementById('count')?.textContent?.includes('1'), null, { timeout: 8000 });
      }
      assert.deepEqual(errs, [], 'mixed old vault-security-gate.js must produce zero page errors (sealed=' + sealed + ')');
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
      assert.equal(getHits('/app/app.js'), 2, 'app.js should fail once then succeed after 1 automatic reload');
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
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-boot-error', { timeout: 8000 });
      await page.waitForTimeout(1200);
      assert.ok(getHits('/app/app.js') <= 2, 'must never loop when sessionStorage is unavailable; got hits=' + getHits('/app/app.js'));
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
      // Simulate Cloudflare edge returning stale v52 body when requested WITHOUT ?v=54,
      // and fresh v54 body when requested WITH ?v=54.
      if (url.pathname === '/app/vault-security-gate.js') {
        const body = url.search === '?v=54' ? '// fresh-v54' : '// stale-v52-edge';
        return new Response(body, { status: 200 });
      }
      return new Response('// ok', { status: 200 });
    }
  };
  vm.runInNewContext(swSource, sandbox);
  let waitPromise;
  listeners.get('install')({ waitUntil(p) { waitPromise = p; } });
  await waitPromise;
  const shell = stores.get('mrtictoctalk-vault-app-shell-54');
  assert.ok(shell, 'shell-54 cache must exist');
  const cachedGate = shell.get('/app/vault-security-gate.js');
  assert.ok(cachedGate, 'canonical /app/vault-security-gate.js key must be stored');
  assert.equal(await cachedGate.text(), '// fresh-v54', 'precache must bypass stale unversioned CDN edge copy');
  assert.ok(requestedUrls.includes('/app/vault-security-gate.js?v=54'), 'precache must request ?v=54');
});


test('PR242-1: hanging collection-store.js shows boot error after wait while keeping writes blocked, then closes cleanly on late load', async () => {
  const { chromium } = await import(playwrightPath());
  const executablePath = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
  const { server } = createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r)); const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await seedVault(page, baseUrl, true);
    await page.clock.install();
    let releaseHang;
    const hangPromise = new Promise(resolve => { releaseHang = resolve; });
    await ctx.route('**/app/collection-store.js*', async route => {
      await hangPromise;
      await route.continue();
    });
    const nav = page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(300);
    // Advance clock past the 10s hang threshold
    await page.clock.fastForward(11000);
    await page.waitForTimeout(100);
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

test('PR242-2 & PR242-3: startVaultSecurity throw auto-reloads at most once (Chromium & WebKit, with and without sessionStorage), keeps writes blocked, and late load recovers', async () => {
  const pw = await import(playwrightPath());
  const chromePath = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(p => fs.existsSync(p));
  const { server, resetHits, getHits } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const realCs = fs.readFileSync(path.join(root, 'app/collection-store.js'), 'utf8');

  const engines = [
    { name: 'chromium', launch: () => pw.chromium.launch({ headless: true, executablePath: chromePath }) }
  ];
  if (fs.existsSync(pw.webkit.executablePath())) {
    engines.push({ name: 'webkit', launch: () => pw.webkit.launch({ headless: true }) });
  }

  try {
    for (const eng of engines) {
      const browser = await eng.launch();
      try {
        for (const disableSessionStorage of [false, true]) {
          const ctx = await browser.newContext();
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
          // Count real document loads via domcontentloaded (ignores history.replaceState and SW precache fetches; must be <= 2: 1 initial + at most 1 auto-reload!)
          let docLoads = 0;
          page.on('domcontentloaded', () => docLoads++);
          await ctx.route('**/app/collection-store.js*', async route => {
            await route.fulfill({
              status: 200,
              contentType: 'application/javascript',
              body: 'export function isLocked(){ return true; } export function subscribe(){ return () => {}; } export function startVaultSecurity(){ throw new Error("boom"); }'
            });
          });
          await page.reload({ waitUntil: 'load' });
          await page.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 10000 });
          // Wait 1.2s to prove NO reload loop occurs
          await page.waitForTimeout(1200);
          // docLoads counted via domcontentloaded
          assert.ok(docLoads >= 1 && docLoads <= 2, eng.name + ' (noSS=' + disableSessionStorage + '): expected at most 1 auto-reload (<=2 doc loads), got ' + docLoads);
          const errVisible = await page.locator('#vault-boot-error:not([hidden])').isVisible();
          const writeBlocked = await page.evaluate(() => {
            try { localStorage.setItem('mrtictoctalk:collection:v1', '[]'); return false; } catch { return true; }
          });
          assert.equal(errVisible, true, eng.name + ': boot error must stay visible');
          assert.equal(writeBlocked, true, eng.name + ': writes must stay blocked after startVaultSecurity throw');
          await ctx.close();
        }

        // PR242-3: after #vault-boot-error is shown on a failed load, a later successful ensureVaultSecurity() removes error and shows lock screen
        const ctx3 = await browser.newContext();
        const page3 = await ctx3.newPage();
        await seedVault(page3, baseUrl, true);
        let attempts = 0;
        await ctx3.route('**/app/collection-store.js*', async route => {
          attempts++;
          if (attempts <= 2) {
            await route.fulfill({ status: 500, body: 'err' });
          } else {
            await route.fulfill({ status: 200, contentType: 'application/javascript', body: realCs });
          }
        });
        await page3.reload({ waitUntil: 'load' });
        await page3.waitForSelector('#vault-boot-error:not([hidden])', { timeout: 10000 });
        await page3.evaluate(async () => {
          const gate = await import('/app/vault-security-gate.js');
          await gate.ensureVaultSecurity();
        });
        await page3.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 10000 });
        assert.equal(await page3.locator('[data-vault-boot-error]').count(), 0, eng.name + ': boot error must disappear on late load');
        await ctx3.close();
      } finally {
        await browser.close();
      }
    }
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
    assert.equal(res.stores.has('mrtictoctalk-vault-app-shell-54'), false, 'shell-54 must not be created when ' + file + ' is stale');
  }

  const multi = await runInstall(new Set(['/app/', '/app/app.js', '/app/vault-security-gate.js']));
  assert.ok(multi.err, 'install must fail when several files are stale');
  assert.equal(multi.stores.has('mrtictoctalk-vault-app-shell-54'), false, 'shell-54 must not be created when several files are stale');

  const ok = await runInstall(new Set());
  assert.equal(ok.err, null, 'install must succeed once all fresh files arrive');
  const shell = ok.stores.get('mrtictoctalk-vault-app-shell-54');
  assert.ok(shell, 'shell-54 must exist after fresh install');
  for (const file of staticFiles) assert.ok(shell.has(file), file + ' must be stored in shell-54');
});
