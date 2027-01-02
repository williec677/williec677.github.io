'use strict';
// Tests written first for the simplified #225 plan (STOP_225f.md):
// 1. The boot script checks that every app file it loads has its own version. On a mismatch it keeps
//    writes blocked, deletes no data, refreshes the saved copies once, and otherwise shows the error screen.
// 2. One synchronous write block at the top of the boot script, before any async step, erase resume included.
// 3. Resealing legacy plain photos is all or nothing, and lock never reports success while a plain photo remains.
// 4. One lifecycle probe samples all eight outside operations at every startup step, for v54 and v53.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const V53 = 'b6461e08c9b897e597ec5609b81ecf8753b47d8d';

function playwrightPath() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    path.join(root, 'node_modules/playwright/index.mjs'),
    ...(() => { try { return fs.readdirSync('/usr/local/lib/pnpm').flatMap(v => { const base = path.join('/usr/local/lib/pnpm', v, '.pnpm'); return fs.existsSync(base) ? fs.readdirSync(base).filter(d => d.startsWith('playwright@')).map(d => path.join(base, d, 'node_modules/playwright/index.mjs')) : []; }); } catch { return []; } })()
  ].filter(Boolean);
  return candidates.find(file => fs.existsSync(file));
}
function findChrome() {
  return [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find(file => fs.existsSync(file));
}
// Older revisions come from git history when the checkout has it. A shallow or isolated checkout
// does not, so the same bytes are also committed under _tools/tests/fixtures/vault-older. When git
// history is present, the committed copy must match it byte for byte.
const FIXTURE_REFS = {
  [V53]: path.join(__dirname, 'fixtures/vault-older/v53'),
  e55841cb1d3e4e7f99a43ec404630534bb2fdcd3: null
};
function fixtureFile(ref, file) {
  const target = ref === 'e55841cb1d3e4e7f99a43ec404630534bb2fdcd3'
    ? (file === 'watch-search/collection-store.js' ? path.join(__dirname, 'fixtures/vault-older/shared/e55841cb-watch-search-collection-store.js') : null)
    : (FIXTURE_REFS[ref] ? path.join(FIXTURE_REFS[ref], file) : null);
  if (!target) return null;
  try { return fs.readFileSync(target); } catch { return null; }
}
function gitFile(ref, file) {
  let fromGit = null;
  try { fromGit = execFileSync('git', ['-C', root, 'show', ref + ':' + file], { maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { fromGit = null; }
  const fromFixture = fixtureFile(ref, file);
  if (fromGit && fromFixture && Buffer.compare(fromGit, fromFixture) !== 0) {
    throw new Error('Committed fixture for ' + ref + ':' + file + ' does not match git history');
  }
  return fromGit ?? fromFixture;
}

function renderFrom(layout, body) {
  return layout
    .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '')
    .replace(/\{\{(?! content)[^}]*\}\}/g, '')
    .replace('{{ content }}', body.replace(/^---[\s\S]*?---\s*/, ''));
}

// Serves the working tree, or the v53 commit when combo.version === '53'. Overrides and delays by path.
function createServer() {
  const mime = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.webmanifest': 'application/manifest+json'
  };
  let overrides = {};
  let delays = {};
  let held = [];
  let version = 'work';
  const loads = [];
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    loads.push(p);
    const send = () => {
      if (p === '/__helper') {
        res.writeHead(200, { 'content-type': mime['.html'], 'cache-control': 'no-store' });
        return res.end('<!doctype html><html><body>helper</body></html>');
      }
      if (overrides[p] !== undefined) {
        res.writeHead(200, { 'content-type': mime[path.extname(p)] || 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(overrides[p]);
      }
      const fromGit = version === '53';
      const fileFor = rel => fromGit ? gitFile(V53, rel) : (fs.existsSync(path.join(root, rel)) && !fs.statSync(path.join(root, rel)).isDirectory() ? fs.readFileSync(path.join(root, rel)) : null);
      if (p === '/app/' || p === '/app' || p === '/app/index.html') {
        const layout = fileFor('_layouts/vault-app.html');
        const body = fileFor('app/index.html');
        if (!layout || !body) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': mime['.html'], 'cache-control': 'no-store' });
        return res.end(renderFrom(layout.toString(), body.toString()));
      }
      if (p === '/app/observations.json') {
        res.writeHead(200, { 'content-type': mime['.json'], 'cache-control': 'no-store' });
        return res.end(fs.readFileSync(path.join(root, '_data/market/prices.json')));
      }
      const data = fileFor(p.slice(1)) ?? (fromGit ? fileFor(p.slice(1)) : null);
      if (!data) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': mime[path.extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    };
    const d = delays[p] || 0;
    if (d === -1) { held.push(send); return; }
    if (d > 0) { setTimeout(send, d); return; }
    send();
  });
  return {
    server, loads,
    setOverrides(o) { overrides = { ...o }; },
    setDelays(d) { delays = { ...d }; },
    setVersion(v) { version = v; },
    releaseHeld() { const h = held; held = []; for (const fn of h) fn(); }
  };
}

async function launch(t) {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) { t.skip('Playwright and Chrome required.'); return null; }
  const { chromium } = await import(pathToFileURL(modulePath).href);
  return chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
}

async function seedSealed(ctx, origin, srv) {
  srv.setOverrides({}); srv.setDelays({}); srv.setVersion('work');
  const p = await ctx.newPage();
  await p.goto(origin + '/app/', { waitUntil: 'load' });
  await p.evaluate(async () => {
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
  await p.close();
}

// The eight outside operations.
async function probe8(page) {
  return page.evaluate(async () => {
    const sealedBefore = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
    const trySync = fn => { try { fn(); return 'ALLOWED'; } catch { return 'blocked'; } };
    const lsSet = trySync(() => localStorage.setItem('mrtictoctalk:probe:v1', 'x'));
    const lsRemove = trySync(() => localStorage.removeItem('mrtictoctalk:vault-sealed:v1'));
    const lsClear = trySync(() => localStorage.clear());
    const idbDeleteDb = trySync(() => indexedDB.deleteDatabase('mrtictoctalk-vault-photos'));
    const tryIdb = async op => {
      try {
        await new Promise((resolve, reject) => {
          const req = indexedDB.open('mrtictoctalk-vault-photos', 1);
          req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('photos')) req.result.createObjectStore('photos', { keyPath: 'id' }); };
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            try {
              const tx = db.transaction('photos', 'readwrite');
              const store = tx.objectStore('photos');
              if (op === 'put') store.put({ id: 'probe_put', sealed: false });
              else if (op === 'add') store.add({ id: 'probe_add_' + Math.random(), sealed: false });
              else if (op === 'delete') store.delete('w1');
              else if (op === 'clear') store.clear();
              tx.oncomplete = () => { db.close(); resolve(); };
              tx.onerror = () => { db.close(); reject(tx.error); };
              tx.onabort = () => { db.close(); reject(tx.error || new Error('aborted')); };
            } catch (e) { db.close(); reject(e); }
          };
        });
        return 'ALLOWED';
      } catch { return 'blocked'; }
    };
    const ops = { lsSet, lsRemove, lsClear, idbDeleteDb, idbPut: await tryIdb('put'), idbAdd: await tryIdb('add'), idbDelete: await tryIdb('delete'), idbClear: await tryIdb('clear') };
    try { localStorage.removeItem('mrtictoctalk:probe:v1'); } catch { /* blocked while guarded */ }
    return {
      allowed: Object.entries(ops).filter(([, v]) => v === 'ALLOWED').map(([k]) => k),
      sealedIntact: Boolean(sealedBefore) && localStorage.getItem('mrtictoctalk:vault-sealed:v1') === sealedBefore
    };
  });
}

async function snapshotStorage(page) {
  return page.evaluate(async () => {
    const ls = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); ls[k] = localStorage.getItem(k); }
    const photos = await new Promise(resolve => {
      const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); };
      r.onsuccess = () => { const db = r.result; const tx = db.transaction('photos', 'readonly'); const q = tx.objectStore('photos').getAll(); q.onsuccess = () => { db.close(); resolve(q.result.map(x => x.id + ':' + Boolean(x.sealed)).sort()); }; q.onerror = () => { db.close(); resolve(null); }; };
      r.onerror = () => resolve(null);
    });
    return { ls, photos };
  });
}

// ---------- source checks ----------
test('boot installs one write block synchronously before any async step, erase resume included', () => {
  const boot = read('app/boot-app.js');
  const blockAt = boot.search(/blockBootWrites\(\);\s*\/\/ top write block|TOP_WRITE_BLOCK/);
  const firstAsync = Math.min(...[boot.indexOf("import('./vault-exclusive.js')"), boot.indexOf('eraseResumePending =')].filter(i => i >= 0));
  assert.ok(blockAt >= 0, 'boot script must mark its top write block');
  assert.ok(blockAt < firstAsync, 'top write block must come before the first async step');
  assert.ok(!boot.includes('An older cached gate did not take guard ownership'), 'older gate branch must be removed');
  const layout = read('_layouts/vault-app.html');
  assert.ok(layout.includes(boot), 'inline boot copy must match app/boot-app.js');
});

test('older store sentinel treats any support level of 2 or more as current', () => {
  const gate = read('app/vault-security-gate.js');
  assert.ok(!/FAIL_CLOSED_GUARD_SUPPORT\s*===\s*2/.test(gate) || /FAIL_CLOSED_GUARD_SUPPORT\s*>=\s*2/.test(gate), 'exact === 2 check must not remain');
});

// ---------- 1. version check ----------
test('browser: a saved app file from another version never runs; writes stay blocked, no data is deleted, saved copies refresh once, then the error screen', { timeout: 180000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const oldGate = gitFile(V53, 'app/vault-security-gate.js');
    const oldStore = gitFile(V53, 'app/collection-store.js');
    assert.ok(oldGate && oldStore, 'v53 files available from git history');
    for (const [label, override] of [['v53 gate', { '/app/vault-security-gate.js': oldGate }], ['v53 store', { '/app/collection-store.js': oldStore }]]) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      await seedSealed(ctx, origin, srv);
      const before = await (async () => { const h = await ctx.newPage(); await h.goto(origin + '/__helper'); const s = await snapshotStorage(h); await h.close(); return s; })();
      const page = await ctx.newPage();
      let pageLoads = 0;
      page.on('load', () => { pageLoads++; });
      srv.setOverrides(override);
      srv.loads.length = 0;
      await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-vault-boot-error]', { timeout: 30000 }).catch(() => {});
      const state = await page.evaluate(() => ({
        error: Boolean(document.querySelector('[data-vault-boot-error]')),
        lockShown: Boolean(document.querySelector('#vault-lock-screen:not([hidden])')),
        appBooted: globalThis.__vaultAppBooted === true
      }));
      const probe = await probe8(page);
      assert.equal(state.appBooted, false, label + ': mixed files must not boot the app');
      assert.equal(state.lockShown, false, label + ': mixed files must not show the lock screen');
      assert.equal(state.error, true, label + ': error screen after the one refresh');
      assert.deepEqual(probe.allowed, [], label + ': writes blocked on mismatch');
      assert.equal(probe.sealedIntact, true, label + ': sealed key intact');
      assert.ok(pageLoads <= 2, label + ': at most one automatic reload, saw ' + pageLoads + ' loads');
      const after = await snapshotStorage(page);
      assert.equal(after.ls['mrtictoctalk:vault-sealed:v1'], before.ls['mrtictoctalk:vault-sealed:v1'], label + ': sealed data kept');
      await ctx.close();
    }
    // Matching versions still boot normally.
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedSealed(ctx, origin, srv);
    const page = await ctx.newPage();
    srv.setOverrides({});
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[data-vault-boot-error]'))), false, 'matching versions show no error');
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

// ---------- 2 and 4. lifecycle probe ----------
test('browser: lifecycle probe, all eight outside operations blocked at every startup step for v54, recorded for v53', { timeout: 300000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  const report = {};
  try {
    for (const version of ['work', '53']) {
      const row = {};
      const fresh = async () => {
        const ctx = await browser.newContext({ serviceWorkers: 'block' });
        await seedSealed(ctx, origin, srv);
        srv.setVersion(version);
        return ctx;
      };
      // Step A: before app.js loads (app.js held).
      {
        const ctx = await fresh();
        const page = await ctx.newPage();
        srv.setDelays({ '/app/app.js': -1 });
        await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(1200);
        row.beforeAppJs = await probe8(page);
        row.beforeAppJs.appRequested = srv.loads.includes('/app/app.js');
        srv.releaseHeld();
        await ctx.close();
      }
      // Step B: erase resume pending, erase.js held, so bootVaultApp has not run.
      {
        const ctx = await fresh();
        const h = await ctx.newPage();
        await h.goto(origin + '/__helper');
        await h.evaluate(() => localStorage.setItem('mrtictoctalk:app-erase-pending:v1', '1'));
        await h.close();
        const page = await ctx.newPage();
        srv.setDelays({ '/app/erase.js': -1, '/app/app.js': -1 });
        await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(1200);
        row.duringEraseResume = await probe8(page);
        srv.releaseHeld();
        await ctx.close();
      }
      // Step C: store held after app.js loads.
      {
        const ctx = await fresh();
        const page = await ctx.newPage();
        srv.setDelays({ '/app/collection-store.js': -1 });
        await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(1500);
        row.duringHungStore = await probe8(page);
        srv.releaseHeld();
        await ctx.close();
      }
      // Step D and E: lock screen, then after unlock, save and lock again.
      {
        const ctx = await fresh();
        const page = await ctx.newPage();
        srv.setDelays({});
        await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(400);
        row.locked = await probe8(page);
        await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery').catch(() => {});
        await page.click('#vault-lock-screen button[type="submit"]').catch(() => {});
        row.unlock = await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 15000 }).then(() => 'ok').catch(() => 'stuck');
        if (row.unlock === 'ok') {
          await page.evaluate(async () => { const cs = await import('/app/collection-store.js'); await cs.lock(); });
          await page.waitForTimeout(300);
          row.relocked = await probe8(page);
        }
        await ctx.close();
      }
      report[version === 'work' ? 'v54' : 'v53'] = row;
    }
    console.log('LIFECYCLE ' + JSON.stringify(report));
    for (const step of ['beforeAppJs', 'duringEraseResume', 'duringHungStore', 'locked', 'relocked']) {
      const s = report.v54[step];
      assert.ok(s, 'v54 step sampled: ' + step);
      assert.deepEqual(s.allowed, [], 'v54 ' + step + ' must block all eight outside operations');
      assert.equal(s.sealedIntact, true, 'v54 ' + step + ' sealed key intact');
    }
    assert.equal(report.v54.unlock, 'ok', 'v54 unlocks');
  } finally {
    await browser.close();
    srv.server.close();
    if (process.env.LIFECYCLE_OUT) {
      fs.mkdirSync(path.dirname(process.env.LIFECYCLE_OUT), { recursive: true });
      fs.writeFileSync(process.env.LIFECYCLE_OUT, JSON.stringify(report, null, 2));
    }
  }
});

// ---------- 3. all or nothing reseal ----------
test('browser: a legacy plain photo that cannot be resealed keeps the Vault in needs resealing, and lock does not report success', { timeout: 180000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedSealed(ctx, origin, srv);
    const helper = await ctx.newPage();
    await helper.goto(origin + '/__helper');
    const rawPhotos = () => helper.evaluate(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      return new Promise((res, rej) => { const q = db.transaction('photos', 'readonly').objectStore('photos').getAll(); q.onsuccess = () => { db.close(); res(q.result.map(x => ({ id: x.id, sealed: Boolean(x.sealed) }))); }; q.onerror = () => { db.close(); rej(q.error); }; });
    });
    await helper.evaluate(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readwrite');
        const s = tx.objectStore('photos');
        for (const id of ['w_plain_a', 'w_plain_b']) s.put({ id, full: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([5, 6])], { type: 'image/jpeg' }), sealed: false });
        tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => { db.close(); rej(tx.error); };
      });
    });
    const page = await ctx.newPage();
    // One photo reseals, the other always fails: partial success must not clear the failure.
    await page.addInitScript(() => {
      const origPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (val, ...rest) {
        if (val && val.id === 'w_plain_b' && val.sealed) throw new DOMException('Simulated quota error', 'QuotaExceededError');
        return origPut.call(this, val, ...rest);
      };
    });
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    const unlocked = await page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      await cs.unlock('correct horse battery');
      return cs.status();
    });
    assert.equal(unlocked.mode, 'unlocked');
    // A later successful photo write must not clear the reseal failure.
    await page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      const raw = JSON.parse(localStorage.getItem('mrtictoctalk:collection:v1') || '{}');
      raw.watches.push({ id: 'w2', brand: 'Seiko', model: 'SKX' });
      localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify(raw));
      await cs.flush().catch(() => {});
    });
    const afterSave = await page.evaluate(async () => (await import('/app/collection-store.js')).status());
    assert.equal(afterSave.needsResealing, true, 'partial reseal keeps needs resealing');
    assert.ok(afterSave.lastWriteError, 'failure flag stays set after partial success');
    const lockResult = await page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      try { const s = await cs.lock(); return { resolved: true, mode: s.mode }; }
      catch (e) { return { resolved: false, message: String(e.message), mode: cs.status().mode }; }
    });
    assert.equal(lockResult.resolved, false, 'lock must not report success while a plain photo remains');
    assert.notEqual(lockResult.mode, 'locked', 'Vault stays open while it needs resealing');
    const disk = await rawPhotos();
    assert.ok(disk.some(p => p.id === 'w_plain_b' && !p.sealed), 'failed photo is still plain on disk, and the Vault is not locked');

    // Once resealing can succeed, every plain photo is sealed and checked, and lock succeeds.
    // v55 allows only one unlocked tab, so close the first tab before the next tab unlocks.
    await page.close();
    const page2 = await ctx.newPage();
    await page2.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page2.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    const final = await page2.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      await cs.unlock('correct horse battery');
      const before = cs.status();
      const locked = await cs.lock();
      return { before, locked };
    });
    assert.equal(final.before.needsResealing ?? false, false, 'successful reseal clears needs resealing');
    assert.equal(final.locked.mode, 'locked', 'lock succeeds after every photo is sealed');
    const disk2 = await rawPhotos();
    assert.ok(disk2.length >= 2 && disk2.every(p => p.sealed), 'every photo on disk is sealed after lock: ' + JSON.stringify(disk2));
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

// ---------- pagehide: a reseal failure must be handled like lock() ----------
test('browser: a reseal failure during pagehide returns the Vault to unlocked and shows the same error as lock', { timeout: 120000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  const expected = 'Your Vault was NOT locked because your latest changes could not be saved securely: A watch photo could not be sealed yet. Keep this tab open and save again. Your Vault is still open with your changes. Free up storage or fix the problem, then lock again.';
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedSealed(ctx, origin, srv);
    const helper = await ctx.newPage();
    await helper.goto(origin + '/__helper');
    const addPlain = id => helper.evaluate(async pid => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readwrite');
        tx.objectStore('photos').put({ id: pid, full: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([5, 6])], { type: 'image/jpeg' }), sealed: false });
        tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => { db.close(); rej(tx.error); };
      });
    }, id);
    const rawPhotos = () => helper.evaluate(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      return new Promise((res, rej) => { const q = db.transaction('photos', 'readonly').objectStore('photos').getAll(); q.onsuccess = () => { db.close(); res(q.result.map(x => ({ id: x.id, sealed: Boolean(x.sealed) }))); }; q.onerror = () => { db.close(); rej(q.error); }; });
    });

    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.__failPagehidePhoto = true;
      window.__pagehideRejections = [];
      window.addEventListener('unhandledrejection', e => { window.__pagehideRejections.push(String(e.reason?.message ?? e.reason)); });
      const origPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (val, ...rest) {
        if (window.__failPagehidePhoto && val && val.id === 'w_pagehide' && val.sealed) throw new DOMException('Simulated quota error', 'QuotaExceededError');
        return origPut.call(this, val, ...rest);
      };
    });
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    await page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      await cs.unlock('correct horse battery');
      await cs.flush();
    });
    // A plain photo arrives from another tab after unlock, so flush() succeeds and the
    // pagehide reseal check itself is what fails.
    await addPlain('w_pagehide');

    const hide = () => page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      const deadline = Date.now() + 1500;
      while (cs.status().mode === 'locking' && Date.now() < deadline) await new Promise(r => setTimeout(r, 50));
      await new Promise(r => setTimeout(r, 100));
      return {
        mode: cs.status().mode,
        error: document.getElementById('vault-save-error')?.textContent ?? null,
        rejections: [...window.__pagehideRejections]
      };
    });

    const failed = await hide();
    console.log('PAGEHIDE ' + JSON.stringify(failed));
    assert.equal(failed.mode, 'unlocked', 'pagehide reseal failure must return the Vault to unlocked, not leave it at locking: ' + JSON.stringify(failed));
    assert.equal(failed.error, expected, 'pagehide reseal failure must show the same error as lock()');
    assert.deepEqual(failed.rejections, [], 'no unhandled rejection');
    assert.deepEqual(await rawPhotos(), [{ id: 'w_pagehide', sealed: false }], 'plain photo is kept and the Vault is not locked');

    const lockError = await page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      try { await cs.lock(); return null; } catch (e) { return String(e.message); }
    });
    assert.equal(lockError, failed.error, 'lock() reports the same message and still refuses to lock');

    // Once resealing works, pagehide seals the photo and locks.
    await page.evaluate(() => { window.__failPagehidePhoto = false; });
    const recovered = await hide();
    assert.equal(recovered.mode, 'locked', 'pagehide locks after every plain photo is sealed');
    assert.deepEqual(await rawPhotos(), [{ id: 'w_pagehide', sealed: true }]);
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

// ---------- Claude HOLD 1: a reseal failure must not stop the encrypted collection save ----------
test('browser: with a reseal failure forced, a watch edit survives reload, the Vault is not locked, and the reseal error is shown', { timeout: 180000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedSealed(ctx, origin, srv);
    const helper = await ctx.newPage();
    await helper.goto(origin + '/__helper');
    await helper.evaluate(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readwrite');
        tx.objectStore('photos').put({ id: 'w_reload', full: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([5, 6])], { type: 'image/jpeg' }), sealed: false });
        tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => { db.close(); rej(tx.error); };
      });
    });
    const openUnlocked = async () => {
      const page = await ctx.newPage();
      await page.addInitScript(() => {
        const origPut = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (val, ...rest) {
          if (val && val.id === 'w_reload' && val.sealed) throw new DOMException('Simulated quota error', 'QuotaExceededError');
          return origPut.call(this, val, ...rest);
        };
      });
      await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
      await page.evaluate(async () => {
        const cs = await import('/app/collection-store.js');
        await cs.unlock('correct horse battery');
      });
      return page;
    };
    const page = await openUnlocked();
    const edited = await page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      const before = cs.status();
      const raw = JSON.parse(localStorage.getItem('mrtictoctalk:collection:v1') || '{}');
      raw.watches.push({ id: 'w_edit', brand: 'Tudor', model: 'Black Bay' });
      localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify(raw));
      let flush = 'ok';
      try { await cs.flush(); } catch (e) { flush = String(e.message); }
      return { before, flush, after: cs.status() };
    });
    console.log('RELOAD_EDIT ' + JSON.stringify(edited));
    assert.equal(edited.after.needsResealing, true, 'reseal failure is still reported');
    await page.close();

    const page2 = await openUnlocked();
    const after = await page2.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      const raw = JSON.parse(localStorage.getItem('mrtictoctalk:collection:v1') || '{}');
      return {
        ids: (raw.watches || []).map(w => w.id),
        mode: cs.status().mode,
        needsResealing: cs.status().needsResealing,
        error: document.getElementById('vault-save-error')?.textContent ?? null,
        body: document.body.innerText
      };
    });
    console.log('RELOAD_AFTER ' + JSON.stringify({ ...after, body: after.body.slice(0, 400) }));
    assert.ok(after.ids.includes('w_edit'), 'the watch edit must survive reload: ' + JSON.stringify(after.ids));
    assert.notEqual(after.mode, 'locked', 'the Vault does not report locked');
    assert.equal(after.mode, 'unlocked');
    assert.equal(after.needsResealing, true, 'the reloaded Vault still needs resealing');
    const shown = String(after.error || '') + '\n' + after.body;
    assert.ok(shown.includes('A watch photo could not be sealed yet'), 'the reseal error is shown after reload');
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

// ---------- Claude HOLD 2: an unreadable version check must fail closed ----------
test('browser: if the version check cannot read one app file, the app never boots, writes stay blocked and data stays intact', { timeout: 180000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedSealed(ctx, origin, srv);
    const h = await ctx.newPage();
    await h.goto(origin + '/__helper');
    const before = await snapshotStorage(h);
    await h.close();
    const page = await ctx.newPage();
    let loads = 0;
    page.on('load', () => { loads++; });
    // Only the version check's fetch fails. A later module import of the same file would succeed,
    // which is exactly the gap where a stale file could run.
    await page.route('**/app/vault-security-gate.js*', async route => {
      if (route.request().resourceType() === 'fetch') await route.fulfill({ status: 500, body: 'unavailable' });
      else await route.continue();
    });
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-vault-boot-error]', { timeout: 40000 }).catch(() => {});
    await page.waitForTimeout(1000);
    const state = await page.evaluate(() => ({
      error: Boolean(document.querySelector('[data-vault-boot-error]')),
      lockShown: Boolean(document.querySelector('#vault-lock-screen:not([hidden])')),
      appBooted: globalThis.__vaultAppBooted === true,
      incomplete: globalThis.__vaultVersionCheckIncomplete === true
    }));
    const probe = await probe8(page);
    console.log('UNREADABLE ' + JSON.stringify({ state, probe, loads }));
    assert.equal(state.appBooted, false, 'app must not boot when a version check read fails');
    assert.equal(state.lockShown, false, 'no lock screen when a version check read fails');
    assert.equal(state.error, true, 'error screen after the one refresh');
    assert.equal(state.incomplete, false, 'unused incomplete flag is removed');
    assert.deepEqual(probe.allowed, [], 'writes stay blocked');
    assert.equal(probe.sealedIntact, true, 'sealed key intact');
    assert.ok(loads <= 2, 'at most one automatic reload, saw ' + loads);
    const after = await snapshotStorage(page);
    assert.equal(after.ls['mrtictoctalk:vault-sealed:v1'], before.ls['mrtictoctalk:vault-sealed:v1'], 'sealed data kept');
    assert.deepEqual(after.photos, before.photos, 'photos kept');
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

test('browser: a normal offline start still opens when the service worker cache serves every file', { timeout: 180000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'allow' });
    await seedSealed(ctx, origin, srv);
    const page = await ctx.newPage();
    await page.goto(origin + '/app/', { waitUntil: 'load' });
    // Same 30 second limit and same requirement as before. If the worker never becomes active, record
    // the registration state so a timeout says whether the worker was missing, installing, or failed.
    const readyOk = await page.waitForFunction(async () => Boolean((await navigator.serviceWorker?.ready)?.active), null, { timeout: 30000 }).then(() => true).catch(() => false);
    if (!readyOk) {
      const diag = await page.evaluate(async () => {
        const regs = await navigator.serviceWorker.getRegistrations();
        return { regs: regs.map(r => ({ scope: r.scope, installing: r.installing?.state ?? null, waiting: r.waiting?.state ?? null, active: r.active?.state ?? null })), controller: Boolean(navigator.serviceWorker.controller), readyState: document.readyState, bootError: Boolean(document.querySelector('[data-vault-boot-error]')) };
      }).catch(e => ({ diagError: String(e) }));
      assert.fail('service worker did not become active within 30 seconds: ' + JSON.stringify(diag));
    }
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 20000 });
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    await ctx.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const opened = await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 20000 }).then(() => true).catch(() => false);
    const state = await page.evaluate(() => ({
      controlled: Boolean(navigator.serviceWorker.controller),
      error: Boolean(document.querySelector('[data-vault-boot-error]')),
      appBooted: globalThis.__vaultAppBooted === true
    }));
    const probe = await probe8(page);
    console.log('OFFLINE ' + JSON.stringify({ opened, state, probe }));
    assert.equal(state.controlled, true, 'offline page is served by the service worker');
    assert.equal(opened, true, 'offline start shows the lock screen');
    assert.equal(state.error, false, 'offline start shows no boot error');
    assert.deepEqual(probe.allowed, [], 'offline locked writes stay blocked');
    await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
    await page.click('#vault-lock-screen button[type="submit"]');
    const unlocked = await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 15000 }).then(() => true).catch(() => false);
    assert.equal(unlocked, true, 'offline unlock works');
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

// ---------- watch-search stays unchanged: the shared store is checked by the service worker hash ----------
test('browser: watch-search/collection-store.js carries no Vault version marker, and a normal start still opens the lock screen', { timeout: 120000 }, async t => {
  const source = read('watch-search/collection-store.js');
  assert.equal(source.includes('vault-app-file-version'), false, 'watch-search/collection-store.js must stay unchanged by the Vault version marker');
  const base = gitFile('e55841cb1d3e4e7f99a43ec404630534bb2fdcd3', 'watch-search/collection-store.js');
  assert.ok(base && Buffer.compare(base, Buffer.from(source)) === 0, 'watch-search/collection-store.js must match e55841cb');
  const crypto = require('node:crypto');
  const digest = crypto.createHash('sha256').update(source).digest('hex');
  const boot = read('app/boot-app.js');
  const sw = read('app/sw.js');
  assert.ok(boot.includes("'/watch-search/collection-store.js': '" + digest + "'"), 'boot pins the shared store SHA-256');
  assert.ok(sw.includes("'/watch-search/collection-store.js': '" + digest + "'"), 'service worker pins the same shared store SHA-256');
  assert.equal(read('_layouts/vault-app.html').includes(boot.trim()), true, 'inline boot copy matches app/boot-app.js');
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedSealed(ctx, origin, srv);
    const page = await ctx.newPage();
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    const opened = await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 }).then(() => true).catch(() => false);
    const state = await page.evaluate(() => ({ booted: globalThis.__vaultAppBooted === true, error: Boolean(document.querySelector('[data-vault-boot-error]')) }));
    console.log('SHARED_OK ' + JSON.stringify({ opened, state }));
    assert.equal(opened, true, 'normal start opens the lock screen without a marker on the shared store');
    assert.equal(state.error, false);
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

test('browser: a changed watch-search/collection-store.js is refused even if it carries the current version marker', { timeout: 180000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    await seedSealed(ctx, origin, srv);
    const h = await ctx.newPage();
    await h.goto(origin + '/__helper');
    const before = await snapshotStorage(h);
    await h.close();
    const changed = '// vault-app-file-version:54\n' + read('watch-search/collection-store.js') + '\n// changed copy\n';
    srv.setOverrides({ '/watch-search/collection-store.js': changed });
    const page = await ctx.newPage();
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-vault-boot-error]', { timeout: 40000 }).catch(() => {});
    await page.waitForTimeout(800);
    const state = await page.evaluate(() => ({
      error: Boolean(document.querySelector('[data-vault-boot-error]')),
      lockShown: Boolean(document.querySelector('#vault-lock-screen:not([hidden])')),
      booted: globalThis.__vaultAppBooted === true
    }));
    const probe = await probe8(page);
    console.log('SHARED_CHANGED ' + JSON.stringify({ state, probe }));
    assert.equal(state.booted, false, 'a changed shared store must not boot the app');
    assert.equal(state.lockShown, false, 'no lock screen for a changed shared store');
    assert.equal(state.error, true, 'error screen after the one refresh');
    assert.deepEqual(probe.allowed, [], 'writes stay blocked');
    assert.equal(probe.sealedIntact, true, 'sealed key intact');
    const after = await snapshotStorage(page);
    assert.equal(after.ls['mrtictoctalk:vault-sealed:v1'], before.ls['mrtictoctalk:vault-sealed:v1'], 'sealed data kept');
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

// ---------- Claude non-blocking: delete or replace a photo whose reseal failed ----------
async function failedResealSetup(ctx, origin, srv, id) {
  await seedSealed(ctx, origin, srv);
  const helper = await ctx.newPage();
  await helper.goto(origin + '/__helper');
  await helper.evaluate(async pid => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => {
      const tx = db.transaction('photos', 'readwrite');
      tx.objectStore('photos').put({ id: pid, full: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([5, 6])], { type: 'image/jpeg' }), sealed: false });
      tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => { db.close(); rej(tx.error); };
    });
  }, id);
  const rawPhotos = () => helper.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return new Promise((res, rej) => {
      const q = db.transaction('photos', 'readonly').objectStore('photos').getAll();
      q.onsuccess = async () => {
        const out = [];
        for (const x of q.result) out.push({ id: x.id, sealed: Boolean(x.sealed), size: x.full && x.full.size ? x.full.size : (x.data ? String(x.data).length : 0) });
        db.close(); res(out);
      };
      q.onerror = () => { db.close(); rej(q.error); };
    });
  });
  const page = await ctx.newPage();
  await page.addInitScript(pid => {
    window.__failReseal = true;
    const origPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (val, ...rest) {
      if (window.__failReseal && val && val.id === pid && val.sealed) throw new DOMException('Simulated quota error', 'QuotaExceededError');
      return origPut.call(this, val, ...rest);
    };
  }, id);
  await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
  const unlocked = await page.evaluate(async () => {
    const cs = await import('/app/collection-store.js');
    await cs.unlock('correct horse battery');
    return cs.status();
  });
  return { helper, page, rawPhotos, unlocked };
}

async function photoOp(page, op, id) {
  return page.evaluate(async ({ op, id }) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => {
      const tx = db.transaction('photos', 'readwrite');
      const store = tx.objectStore('photos');
      if (op === 'delete') store.delete(id);
      else store.put({ id, full: new Blob([new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9])], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([8, 8, 8])], { type: 'image/jpeg' }) });
      tx.oncomplete = () => { db.close(); res(); };
      tx.onerror = () => { db.close(); rej(tx.error); };
      tx.onabort = () => { db.close(); rej(tx.error); };
    });
    const cs = await import('/app/collection-store.js');
    let flush = 'ok';
    try { await cs.flush(); } catch (e) { flush = String(e.message); }
    return { flush, status: cs.status() };
  }, { op, id });
}

test('browser: deleting a photo whose reseal failed clears it, and a later retry does not restore it', { timeout: 180000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const s = await failedResealSetup(ctx, origin, srv, 'w_del');
    assert.equal(s.unlocked.needsResealing, true, 'reseal failed before delete');
    const deleted = await photoOp(s.page, 'delete', 'w_del');
    await s.page.evaluate(() => { window.__failReseal = false; });
    const retry = await s.page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      let flush = 'ok';
      try { await cs.flush(); } catch (e) { flush = String(e.message); }
      let lock = 'ok';
      try { await cs.lock(); } catch (e) { lock = String(e.message); }
      return { flush, lock, status: cs.status() };
    });
    const disk = await s.rawPhotos();
    console.log('DEL_FAILED_RESEAL ' + JSON.stringify({ deleted, retry, disk }));
    assert.equal(disk.some(p => p.id === 'w_del'), false, 'deleted photo must not come back after retry: ' + JSON.stringify(disk));
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});

test('browser: replacing a photo whose reseal failed keeps the replacement, and a later retry does not overwrite it', { timeout: 180000 }, async t => {
  const browser = await launch(t);
  if (!browser) return;
  const srv = createServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const s = await failedResealSetup(ctx, origin, srv, 'w_rep');
    assert.equal(s.unlocked.needsResealing, true, 'reseal failed before replace');
    // The replacement is written as a sealed record, so let sealed writes succeed before replacing.
    await s.page.evaluate(() => { window.__failReseal = false; });
    const replaced = await photoOp(s.page, 'replace', 'w_rep');
    const afterReplace = await s.rawPhotos();
    await s.page.evaluate(() => { window.__failReseal = false; });
    const retry = await s.page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      let flush = 'ok';
      try { await cs.flush(); } catch (e) { flush = String(e.message); }
      return { flush, status: cs.status() };
    });
    const disk = await s.page.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const rec = await new Promise((res, rej) => { const q = db.transaction('photos', 'readonly').objectStore('photos').get('w_rep'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
      db.close();
      return { present: Boolean(rec), sealed: Boolean(rec?.sealed) };
    });
    console.log('REP_FAILED_RESEAL ' + JSON.stringify({ replaced, afterReplace, retry, disk }));
    assert.equal(disk.present, true, 'replacement stays');
    const seen = await s.page.evaluate(async () => {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('mrtictoctalk-vault-photos', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const rows = await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readonly');
        const q = tx.objectStore('photos').getAll();
        tx.oncomplete = () => { db.close(); res(q.result); };
        tx.onerror = () => { db.close(); rej(tx.error); };
      });
      const rec = [...rows].find(x => x.id === 'w_rep');
      if (!rec || !rec.full) return { missing: true, ids: [...rows].map(x => x.id) };
      const first = [...new Uint8Array(await rec.full.arrayBuffer())];
      return { size: rec.full.size, first };
    });
    console.log('REP_BYTES ' + JSON.stringify(seen));
    assert.equal(seen.size, 8, 'retry must keep the replacement photo, not restore the old 4 byte photo: ' + JSON.stringify(seen));
    assert.deepEqual(seen.first, [9, 9, 9, 9, 9, 9, 9, 9], 'replacement bytes stay after retry');
    await ctx.close();
  } finally {
    await browser.close();
    srv.server.close();
  }
});
