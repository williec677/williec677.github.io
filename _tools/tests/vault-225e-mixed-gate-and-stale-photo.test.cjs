'use strict';
// Regression tests for the two faults found by Muse on ea3da81a:
// 1. v54 boot-app.js with an older cached vault-security-gate.js (v52 or v53) released its boot
//    write-guard owner when app.js finished loading, leaving locked writes open while on the lock screen.
// 2. commitMemory() resealed and wrote unsealedPhotos to IndexedDB before checking mode and
//    requireCurrentEnvelope(), so a stale tab could resurrect a photo deleted by another tab.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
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
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/__helper') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end('<!doctype html><html><body>helper</body></html>');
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
  return { server, setOverrides(o) { overrides = { ...o }; } };
}

// Inline minimal v52 and v53 gate fixtures (matching the published v52 and v53 gates) so this test
// runs in any checkout without depending on external paths or git history.
const V52_GATE = [
  'const SEALED_KEY = "mrtictoctalk:vault-sealed:v1";',
  'const STAGING_KEY = "mrtictoctalk:vault-sealed-staging:v1";',
  'function hasSealedVault() { try { return Boolean(localStorage.getItem(SEALED_KEY) || localStorage.getItem(STAGING_KEY)); } catch { return true; } }',
  'let realModule = null, loading = null, pendingLocked = hasSealedVault(), startOptions = null, started = false;',
  'const listeners = new Set();',
  'export function isLocked() { return realModule ? realModule.isLocked() : pendingLocked; }',
  'export function subscribe(fn) { if (realModule) return realModule.subscribe(fn); listeners.add(fn); return () => listeners.delete(fn); }',
  'export function ensureVaultSecurity() {',
  '  if (realModule) return Promise.resolve(realModule);',
  '  loading ??= import("./collection-store.js").then(mod => {',
  '    realModule = mod; for (const fn of listeners) mod.subscribe(fn); listeners.clear();',
  '    if (startOptions && !started) { started = true; mod.startVaultSecurity(startOptions); }',
  '    pendingLocked = false; return mod;',
  '  }).catch(err => { loading = null; throw err; });',
  '  return loading;',
  '}',
  'export function startVaultSecurity(options) { startOptions = options; if (pendingLocked) ensureVaultSecurity().catch(() => {}); }'
].join('\n');

const V53_GATE = [
  'const SEALED_KEY = "mrtictoctalk:vault-sealed:v1";',
  'const STAGING_KEY = "mrtictoctalk:vault-sealed-staging:v1";',
  'function hasSealedVault() { try { return Boolean(localStorage.getItem(SEALED_KEY) || localStorage.getItem(STAGING_KEY)); } catch { return true; } }',
  'let realModule = null, loading = null, pendingLocked = hasSealedVault(), startOptions = null, started = false, guardActive = false;',
  'const listeners = new Set(), guardMark = "__vaultLoadGuard";',
  'function wrapGuarded(proto, method, block) {',
  '  const current = proto[method];',
  '  if (typeof current !== "function" || current[guardMark]) return;',
  '  const wrapped = function (...args) { if (block(this)) throw Error("Your Vault could not finish opening. Reload to try again."); return current.apply(this, args); };',
  '  wrapped[guardMark] = true; wrapped.__vaultLoadGuardOrig = current; proto[method] = wrapped;',
  '}',
  'function reapplyLoadGuard() {',
  '  try { const proto = Object.getPrototypeOf(localStorage); for (const m of ["setItem","removeItem","clear"]) wrapGuarded(proto, m, t => guardActive && t === localStorage); } catch {}',
  '  try { for (const m of ["put","add","delete","clear"]) wrapGuarded(IDBObjectStore.prototype, m, () => guardActive); wrapGuarded(IDBFactory.prototype, "deleteDatabase", () => guardActive); } catch {}',
  '}',
  'function installLoadGuard() { guardActive = true; reapplyLoadGuard(); }',
  'function removeLoadGuard() { guardActive = false; }',
  'globalThis.__vaultLoadGuard = { hold() { installLoadGuard(); }, release() { removeLoadGuard(); }, reapply() { if (guardActive) reapplyLoadGuard(); } };',
  'export function isLocked() { return realModule ? realModule.isLocked() : pendingLocked; }',
  'export function subscribe(fn) { if (realModule) return realModule.subscribe(fn); listeners.add(fn); return () => listeners.delete(fn); }',
  'export function ensureVaultSecurity() {',
  '  if (realModule) return Promise.resolve(realModule);',
  '  loading ??= import("./collection-store.js").then(async mod => {',
  '    if (!started && startOptions) { started = true; await mod.startVaultSecurity(startOptions); }',
  '    realModule = mod; for (const fn of listeners) mod.subscribe(fn); listeners.clear();',
  '    if (!mod.isLocked()) removeLoadGuard(); else installLoadGuard();',
  '    pendingLocked = false; return mod;',
  '  }).catch(err => { loading = null; throw err; });',
  '  return loading;',
  '}',
  'export function startVaultSecurity(options) { startOptions = options; if (pendingLocked) { installLoadGuard(); ensureVaultSecurity().catch(() => {}); } }',
  'if (pendingLocked) installLoadGuard();'
].join('\n');

async function probeAll8(page) {
  return page.evaluate(async () => {
    const sealedBefore = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
    const trySync = fn => { try { fn(); return 'allowed'; } catch { return 'blocked'; } };
    const lsSet = trySync(() => localStorage.setItem('mrtictoctalk:collection:v1', '{"watches":[]}'));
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
        return 'allowed';
      } catch { return 'blocked'; }
    };
    const ops = {
      lsSet, lsRemove, lsClear, idbDeleteDb,
      idbPut: await tryIdb('put'),
      idbAdd: await tryIdb('add'),
      idbDelete: await tryIdb('delete'),
      idbClear: await tryIdb('clear')
    };
    return {
      ops,
      sealedIntact: Boolean(sealedBefore) && localStorage.getItem('mrtictoctalk:vault-sealed:v1') === sealedBefore
    };
  });
}

test('commitMemory checks mode and current envelope before resealing unsealedPhotos', () => {
  const src = read('app/collection-store.js');
  const start = src.indexOf('async function commitMemory()');
  const end = src.indexOf('function scheduleCommit()', start);
  const body = src.slice(start, end);
  const reqIdx = body.indexOf('requireCurrentEnvelope()');
  const unsealedIdx = body.indexOf('unsealedPhotos.size');
  assert.ok(reqIdx > 0 && unsealedIdx > 0, 'commitMemory must check requireCurrentEnvelope and unsealedPhotos');
  assert.ok(reqIdx < unsealedIdx, 'requireCurrentEnvelope() must run before resealing unsealedPhotos');
});

test('browser: v54 boot with older v52 or v53 gate keeps all 8 locked writes blocked and still unlocks and saves', async t => {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server, setOverrides } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  const expectedBlocked = {
    lsSet: 'blocked', lsRemove: 'blocked', lsClear: 'blocked', idbDeleteDb: 'blocked',
    idbPut: 'blocked', idbAdd: 'blocked', idbDelete: 'blocked', idbClear: 'blocked'
  };
  try {
    for (const [label, gateSrc] of [['v53-gate', V53_GATE], ['v52-gate', V52_GATE]]) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      setOverrides({});
      await page.goto(origin + '/app/', { waitUntil: 'load' });
      await page.evaluate(async () => {
        localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
        localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
          format: 'mrtictoctalk.collection', version: 1, revision: 'r1',
          watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }], conflicts: [], held: [], backed_up_on: ''
        }));
        const cs = await import('/app/collection-store.js');
        cs.install(localStorage);
        await cs._debug.enableEncryptionCore('correct horse battery');
        await cs.flush();
      });

      setOverrides({ '/app/vault-security-gate.js': gateSrc });
      await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-lock-screen:not([hidden]), #vault-boot-error', { timeout: 15000 });
      await page.waitForTimeout(500);

      const probed = await probeAll8(page);
      assert.deepEqual(probed.ops, expectedBlocked, label + ': all 8 outside operations must stay blocked while locked');
      assert.equal(probed.sealedIntact, true, label + ': sealed key must remain intact');

      // Unlock and verify saves work (or error screen was shown cleanly with nothing lost).
      const hasLock = await page.locator('#vault-lock-screen:not([hidden]) input[type="password"]').count();
      if (hasLock) {
        await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
        await page.click('#vault-lock-screen button[type="submit"]');
        await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 15000 });
        await page.waitForTimeout(400);
        const saved = await page.evaluate(() => {
          try {
            const raw = localStorage.getItem('mrtictoctalk:collection:v1');
            const parsed = JSON.parse(raw || '{}');
            parsed.watches.push({ id: 'w2', brand: 'Seiko', model: 'SKX' });
            localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify(parsed));
            return { ok: true, hasOmega: (raw || '').includes('Speedmaster') };
          } catch (e) { return { ok: false, err: String(e?.message || e) }; }
        });
        assert.equal(saved.ok, true, label + ': saving after unlock must work, got ' + saved.err);
        assert.equal(saved.hasOmega, true, label + ': existing watch must survive unlock');
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
});

test('browser: two tabs with stale unsealed photo must not resurrect deleted photo, while current tab still retries reseal', async t => {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const { server } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });

  async function injectPlainPhoto(ctx) {
    const helper = await ctx.newPage();
    await helper.goto(origin + '/__helper', { waitUntil: 'load' });
    await helper.evaluate(async () => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readwrite');
        const b = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: 'image/jpeg' });
        tx.objectStore('photos').put({ id: 'w1', full: b, thumb: b, width: 10, height: 10, added: '2026-12-29' });
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
      db.close();
    });
    await helper.close();
  }

  async function readRawPhotoRows(ctx) {
    const helper = await ctx.newPage();
    await helper.goto(origin + '/__helper', { waitUntil: 'load' });
    const rows = await helper.evaluate(async () => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      const out = await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readonly');
        const req = tx.objectStore('photos').getAll();
        req.onsuccess = () => res(req.result.map(x => ({ id: x.id, sealed: Boolean(x.sealed) })));
        req.onerror = () => rej(req.error);
      });
      db.close();
      return out;
    });
    await helper.close();
    return rows;
  }

  try {
    // Part 1: Two tabs (Tab A stale with failed reseal, Tab B deletes photo and saves, Tab A edits).
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const setup = await ctx.newPage();
    await setup.goto(origin + '/app/', { waitUntil: 'load' });
    await setup.evaluate(async () => {
      localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
      localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
        format: 'mrtictoctalk.collection', version: 1, revision: 'r1',
        watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }], conflicts: [], held: [], backed_up_on: ''
      }));
      const cs = await import('/app/collection-store.js');
      cs.install(localStorage);
      await cs._debug.enableEncryptionCore('correct horse battery');
      await cs.flush();
    });
    await setup.close();
    await injectPlainPhoto(ctx);

    // Tab A unlocks with a one-time fault on sealed IDB put so w1 lands in unsealedPhotos.
    const tabA = await ctx.newPage();
    await tabA.addInitScript(() => {
      const origPut = IDBObjectStore.prototype.put;
      window.__failSealedPut = true;
      IDBObjectStore.prototype.put = function (rec, ...rest) {
        if (window.__failSealedPut && rec?.sealed === true && rec?.id === 'w1') {
          throw new Error('simulated transient reseal write failure');
        }
        return origPut.call(this, rec, ...rest);
      };
    });
    await tabA.goto(origin + '/app/', { waitUntil: 'load' });
    await tabA.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    await tabA.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
    await tabA.click('#vault-lock-screen button[type="submit"]');
    await tabA.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 15000 });
    await tabA.waitForTimeout(400);
    const statusA = await tabA.evaluate(async () => {
      const cs = await import('/app/collection-store.js');
      return cs.status();
    });
    assert.match(statusA.lastWriteError || '', /could not be sealed/i, 'Tab A must have w1 queued in unsealedPhotos');

    // Tab B (healthy IDB) unlocks, deletes photo w1, and saves.
    const tabB = await ctx.newPage();
    await tabB.goto(origin + '/app/', { waitUntil: 'load' });
    await tabB.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    await tabB.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
    await tabB.click('#vault-lock-screen button[type="submit"]');
    await tabB.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 15000 });
    await tabB.evaluate(async () => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readwrite');
        tx.objectStore('photos').delete('w1');
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      });
      db.close();
      const cs = await import('/app/collection-store.js');
      await cs.flush();
    });
    assert.equal((await readRawPhotoRows(ctx)).length, 0, 'Tab B must have deleted w1 from raw IndexedDB');

    // Tab A now has working IDB again and makes a watch edit. Tab A is stale, so commit must fail
    // as changed-elsewhere WITHOUT writing w1 back to IndexedDB.
    const tabARes = await tabA.evaluate(async () => {
      window.__failSealedPut = false;
      localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
        format: 'mrtictoctalk.collection', version: 1, revision: 'r2',
        watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster Edited in A' }], conflicts: [], held: [], backed_up_on: ''
      }));
      const cs = await import('/app/collection-store.js');
      let err = null;
      try { await cs.flush(); } catch (e) { err = String(e?.message || e); }
      return { err };
    });
    assert.match(tabARes.err || '', /another tab|changed/i, 'Stale Tab A save must fail as changed elsewhere');
    const afterA = await readRawPhotoRows(ctx);
    assert.equal(afterA.length, 0, 'Stale Tab A must NOT resurrect deleted photo w1, found: ' + JSON.stringify(afterA));
    await ctx.close();

    // Part 2: Current tab (no Tab B edit) keeps a photo whose reseal failed and seals it on the next good save.
    const ctx2 = await browser.newContext({ serviceWorkers: 'block' });
    const setup2 = await ctx2.newPage();
    await setup2.goto(origin + '/app/', { waitUntil: 'load' });
    await setup2.evaluate(async () => {
      localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
      localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
        format: 'mrtictoctalk.collection', version: 1, revision: 'r1',
        watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }], conflicts: [], held: [], backed_up_on: ''
      }));
      const cs = await import('/app/collection-store.js');
      cs.install(localStorage);
      await cs._debug.enableEncryptionCore('correct horse battery');
      await cs.flush();
    });
    await setup2.close();
    await injectPlainPhoto(ctx2);

    const page2 = await ctx2.newPage();
    await page2.addInitScript(() => {
      const origPut = IDBObjectStore.prototype.put;
      window.__failSealedPut = true;
      IDBObjectStore.prototype.put = function (rec, ...rest) {
        if (window.__failSealedPut && rec?.sealed === true && rec?.id === 'w1') {
          throw new Error('simulated transient reseal write failure');
        }
        return origPut.call(this, rec, ...rest);
      };
    });
    await page2.goto(origin + '/app/', { waitUntil: 'load' });
    await page2.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
    await page2.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
    await page2.click('#vault-lock-screen button[type="submit"]');
    await page2.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 15000 });
    await page2.waitForTimeout(400);

    const retryErr = await page2.evaluate(async () => {
      window.__failSealedPut = false;
      localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
        format: 'mrtictoctalk.collection', version: 1, revision: 'r2',
        watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster Saved' }], conflicts: [], held: [], backed_up_on: ''
      }));
      const cs = await import('/app/collection-store.js');
      await cs.flush();
      return cs.status().lastWriteError;
    });
    assert.equal(retryErr, null, 'Next good save must clear the photo sealing error');
    const rows2 = await readRawPhotoRows(ctx2);
    assert.equal(rows2.length, 1, 'Photo w1 must not be lost');
    assert.equal(rows2[0].id, 'w1');
    assert.equal(rows2[0].sealed, true, 'Photo w1 must be sealed on the next good save');
    await ctx2.close();
  } finally {
    await browser.close();
    server.close();
  }
});
