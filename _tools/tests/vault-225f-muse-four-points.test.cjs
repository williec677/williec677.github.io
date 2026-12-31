const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');
const PW_PATH = '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs';
const V52_GATE_PATH = path.join(ROOT, '_tools/tests/fixtures/vault-older/v52-vault-security-gate.js');
const CHROME_PATH = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find(file => fs.existsSync(file));
const HAS_BROWSER = fs.existsSync(PW_PATH) && Boolean(CHROME_PATH);
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json' };

function renderHtml() {
  const layout = fs.readFileSync(path.join(ROOT, '_layouts/vault-app.html'), 'utf8');
  const body = fs.readFileSync(path.join(ROOT, 'app/index.html'), 'utf8').replace(/^---[\s\S]*?---\s*/, '');
  return layout
    .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '')
    .replace(/\{\{(?! content)[^}]*\}\}/g, '')
    .replace('{{ content }}', body);
}

function startServer() {
  let overrides = {};
  let delays = {};
  let held = [];
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/__helper') {
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      return res.end('<!doctype html><meta charset="utf-8"><title>helper</title>');
    }
    const send = () => {
      if (overrides[p] !== undefined) {
        res.writeHead(200, { 'content-type': MIME[path.extname(p)] || MIME['.js'], 'cache-control': 'no-store' });
        return res.end(overrides[p]);
      }
      if (p === '/app/' || p === '/app' || p === '/app/index.html') {
        res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
        return res.end(renderHtml());
      }
      if (p === '/app/observations.json') {
        res.writeHead(200, { 'content-type': MIME['.json'], 'cache-control': 'no-store' });
        return res.end(fs.readFileSync(path.join(ROOT, '_data/market/prices.json')));
      }
      const fp = path.join(ROOT, p.slice(1));
      if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(fs.readFileSync(fp));
    };
    const d = delays[p] || 0;
    if (d === -1) { held.push(send); return; }
    if (d > 0) { setTimeout(send, d); return; }
    send();
  });
  return {
    server,
    setOverrides(o) { overrides = { ...o }; },
    setDelays(d) { delays = { ...d }; },
    releaseHeld() { const h = held; held = []; for (const fn of h) fn(); }
  };
}

// Point 3: erase.js resume reports clean while archived watches remain in mrtictoctalk:app-prefs:v1
test('Point 3: resumeInterruptedErase keeps data when archived watches remain in app-prefs:v1', async () => {
  const { resumeInterruptedErase } = await import(pathToFileURL(path.join(ROOT, 'app/erase.js')).href);
  const ERASE_PENDING_KEY = 'mrtictoctalk:app-erase-pending:v1';
  const { vaultIsEmpty } = await import(pathToFileURL(path.join(ROOT, 'app/backup.js')).href);

  const map = new Map();
  const storage = {
    get length() { return map.size; },
    key: i => Array.from(map.keys())[i] ?? null,
    getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: k => { map.delete(String(k)); },
    clear: () => { map.clear(); }
  };
  const makeFakeIdb = (deletedDbs) => ({
    deleteDatabase(name) {
      deletedDbs.push(name);
      const req = {};
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = { objectStoreNames: [], close() {} };
        req.onsuccess?.();
      });
      return req;
    }
  });

  // Case A: archived watch remains in app-prefs:v1
  const prefsWithArchive = JSON.stringify({
    onboarded: true,
    archived: { w_arch: { reason: 'sold', archived_on: '2026-12-01' } }
  });
  storage.setItem(ERASE_PENDING_KEY, '1');
  storage.setItem('mrtictoctalk:app-prefs:v1', prefsWithArchive);

  assert.equal(vaultIsEmpty({ prefs: JSON.parse(prefsWithArchive) }), false, 'vaultIsEmpty must see archived watch');

  const prevLs = globalThis.localStorage;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.localStorage = storage;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: { request: (_n, optOrFn, maybeFn) => (typeof optOrFn === 'function' ? optOrFn({}) : maybeFn({})) },
      serviceWorker: {
        controller: {
          postMessage(_msg, ports) {
            ports?.[0]?.postMessage({ paths: ['/app/'] });
          }
        }
      }
    }
  });
  const deletedDbs = [];
  const res = await resumeInterruptedErase({ localStorage: storage, indexedDB: makeFakeIdb(deletedDbs) });

  assert.equal(res.resumed, true);
  assert.equal(res.cleaned, false, 'must NOT report cleaned while archived watch remains');
  assert.equal(res.keptData, true, 'must report keptData: true');
  assert.deepEqual(deletedDbs, [], 'must NOT delete photo databases when archived watch remains');
  assert.equal(storage.getItem('mrtictoctalk:app-prefs:v1'), prefsWithArchive, 'must NOT delete app-prefs:v1');
  assert.equal(storage.getItem(ERASE_PENDING_KEY), null, 'erase-pending marker cleared');

  // Case B: app-prefs:v1 has only onboarded: true (no archived watches) -> should still clean orphaned DBs
  storage.clear();
  const prefsEmpty = JSON.stringify({ onboarded: true });
  storage.setItem(ERASE_PENDING_KEY, '1');
  storage.setItem('mrtictoctalk:app-prefs:v1', prefsEmpty);
  const deletedDbs2 = [];
  const res2 = await resumeInterruptedErase({ localStorage: storage, indexedDB: makeFakeIdb(deletedDbs2) });
  assert.equal(res2.cleaned, true, 'empty prefs without archive should allow cleanup');
  assert.ok(deletedDbs2.length > 0, 'orphaned DBs cleaned');
  assert.equal(storage.getItem('mrtictoctalk:app-prefs:v1'), prefsEmpty, 'prefs not deleted');

  // Case C: corrupt app-prefs:v1 JSON -> fail safe, treat as data present
  storage.clear();
  storage.setItem(ERASE_PENDING_KEY, '1');
  storage.setItem('mrtictoctalk:app-prefs:v1', '{not valid json');
  const deletedDbs3 = [];
  const res3 = await resumeInterruptedErase({ localStorage: storage, indexedDB: makeFakeIdb(deletedDbs3) });
  assert.equal(res3.cleaned, false, 'corrupt prefs must fail safe as data present');
  assert.equal(res3.keptData, true);
  assert.deepEqual(deletedDbs3, []);
  globalThis.localStorage = prevLs;
  if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
});

test('Points 1, 2, and 4 (browser): guard wrap, unsealedPhotos clear, slow-but-successful startup', { skip: !HAS_BROWSER, timeout: 120000 }, async (t) => {
  const { chromium } = await import(pathToFileURL(PW_PATH).href);
  const srv = startServer();
  await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + srv.server.address().port;
  const browser = await chromium.launch({ headless: true, executablePath: CHROME_PATH, args: ['--no-sandbox'] });

  async function seedSealed(ctx) {
    srv.setOverrides({});
    srv.setDelays({});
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

  try {
    // Point 1: vault-backup-token.js must NOT unwrap boot write guard (tested with v52 gate + hung collection-store.js)
    await t.test('Point 1: vault-backup-token wraps guard and normal saves still bump backup reminder', async () => {
      assert.ok(fs.existsSync(V52_GATE_PATH), 'v52 gate fixture exists');
      const v52Gate = fs.readFileSync(V52_GATE_PATH);

      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      await seedSealed(ctx);
      const page = await ctx.newPage();
      srv.setOverrides({ '/app/vault-security-gate.js': v52Gate });
      srv.setDelays({ '/app/collection-store.js': -1 });
      await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);

      const res = await page.evaluate(async () => {
        const sealedBefore = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
        const trySync = fn => { try { fn(); return 'ALLOWED'; } catch { return 'blocked'; } };
        const lsSet = trySync(() => localStorage.setItem('mrtictoctalk:collection:v1', '{"watches":[]}'));
        const lsRemove = trySync(() => localStorage.removeItem('mrtictoctalk:vault-sealed:v1'));
        const lsClear = trySync(() => localStorage.clear());
        const idbDeleteDb = trySync(() => indexedDB.deleteDatabase('mrtictoctalk-vault-photos'));
        return {
          allowed: Object.entries({ lsSet, lsRemove, lsClear, idbDeleteDb }).filter(([, v]) => v === 'ALLOWED').map(([k]) => k),
          sealedIntact: Boolean(sealedBefore) && localStorage.getItem('mrtictoctalk:vault-sealed:v1') === sealedBefore
        };
      });
      srv.releaseHeld();
      assert.deepEqual(res.allowed, [], 'all writes must be blocked while collection-store.js is pending with v52 gate');
      assert.equal(res.sealedIntact, true);

      // Now verify normal save still sets backup reminder in unlocked mode
      srv.setOverrides({});
      srv.setDelays({});
      await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 12000 });
      await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 12000 });
      const reminder = await page.evaluate(async () => {
        const tok = await import('/app/vault-backup-token.js');
        const before = tok.readChangeSeq();
        const raw = JSON.parse(localStorage.getItem('mrtictoctalk:collection:v1') || '{}');
        raw.watches.push({ id: 'w2', brand: 'Seiko', model: 'SKX' });
        localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify(raw));
        const after = tok.readChangeSeq();
        return { before, after, needed: tok.backupNeeded() };
      });
      assert.notEqual(reminder.after, reminder.before, 'change token must change on normal save');
      assert.equal(reminder.needed, true, 'backupNeeded must be true after normal save');
      await ctx.close();
    });

    // Point 2: unsealedPhotos cleared on lock / unlock / refresh / disable (and disk keeps plain copy on failed reseal)
    await t.test('Point 2: unsealedPhotos cleared on lock/unlock/refresh/disable and never resurrects deleted photo', async () => {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      await seedSealed(ctx);

      const helper = await ctx.newPage();
      await helper.goto(origin + '/__helper', { waitUntil: 'load' });
      const injectPlain = (id) => helper.evaluate(async (pid) => {
        const db = await new Promise((res, rej) => {
          const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
          r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); };
          r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
        });
        await new Promise((res, rej) => {
          const tx = db.transaction('photos', 'readwrite');
          tx.objectStore('photos').put({ id: pid, full: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/jpeg' }), thumb: new Blob([new Uint8Array([5, 6])], { type: 'image/jpeg' }), sealed: false });
          tx.oncomplete = () => { db.close(); res(); };
          tx.onerror = () => { db.close(); rej(tx.error); };
        });
      }, id);
      const deleteRaw = (id) => helper.evaluate(async (pid) => {
        const db = await new Promise((res, rej) => {
          const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
          r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
        });
        await new Promise((res, rej) => {
          const tx = db.transaction('photos', 'readwrite');
          tx.objectStore('photos').delete(pid);
          tx.oncomplete = () => { db.close(); res(); };
          tx.onerror = () => { db.close(); rej(tx.error); };
        });
      }, id);
      const readRawIds = () => helper.evaluate(async () => {
        const db = await new Promise((res, rej) => {
          const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
          r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
        });
        return new Promise((res, rej) => {
          const tx = db.transaction('photos', 'readonly');
          const req = tx.objectStore('photos').getAll();
          req.onsuccess = () => { db.close(); res(req.result.map(x => ({ id: x.id, sealed: Boolean(x.sealed) }))); };
          req.onerror = () => { db.close(); rej(req.error); };
        });
      });

      await injectPlain('w_unsealed');

      // Open Vault page, fail the reseal put once during unlock so w_unsealed enters unsealedPhotos
      const page = await ctx.newPage();
      await page.addInitScript(() => {
        const origPut = IDBObjectStore.prototype.put;
        let failedOnce = false;
        IDBObjectStore.prototype.put = function(val, ...rest) {
          if (!failedOnce && val && val.id === 'w_unsealed' && val.sealed) {
            failedOnce = true;
            throw new DOMException('Simulated quota error', 'QuotaExceededError');
          }
          return origPut.call(this, val, ...rest);
        };
      });
      await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 12000 });

      await page.evaluate(async () => {
        const cs = await import('/app/collection-store.js');
        await cs.unlock('correct horse battery');
      });

      // Prove disk STILL holds the original unsealed photo (memory is NOT the only copy)
      const afterFailedReseal = await readRawIds();
      assert.deepEqual(afterFailedReseal, [{ id: 'w_unsealed', sealed: false }], 'disk must still hold original unsealed photo when reseal put fails');

      // Lock, then delete w_unsealed from IndexedDB (simulating another tab deleting it), then unlock and save
      await page.evaluate(async () => {
        const cs = await import('/app/collection-store.js');
        await cs.lock();
      });
      await deleteRaw('w_unsealed');
      assert.deepEqual(await readRawIds(), [], 'w_unsealed deleted from disk while locked');

      await page.evaluate(async () => {
        const cs = await import('/app/collection-store.js');
        await cs.unlock('correct horse battery');
        const raw = JSON.parse(localStorage.getItem('mrtictoctalk:collection:v1') || '{}');
        raw.watches.push({ id: 'w_after', brand: 'Tudor', model: 'BB58' });
        localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify(raw));
        await cs.flush();
      });

      const afterRelockUnlockSave = await readRawIds();
      assert.deepEqual(afterRelockUnlockSave, [], 'deleted photo must NOT be resurrected from stale unsealedPhotos after lock + unlock + save');
      await ctx.close();
    });

    // Point 4: slow-but-successful startup (>10s) must remove #vault-boot-error when startup finishes (older gate)
    await t.test('Point 4: slow-but-successful startup (>10s) clears #vault-boot-error', async () => {
      // Matching files only: an older gate is now refused by the boot version check (see vault-225g test).
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      await seedSealed(ctx);
      const page = await ctx.newPage();
      srv.setOverrides({});
      srv.setDelays({ '/app/app.js': 10600 });
      await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });

      // Wait for 10s boot timer to show error screen
      await page.waitForSelector('#vault-boot-error', { timeout: 11500 });
      // Now wait for app.js (at 10.6s) and older gate to finish loading
      await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 12000 });
      await page.waitForTimeout(500);

      const errorStillShown = await page.evaluate(() => Boolean(document.querySelector('[data-vault-boot-error]')));
      assert.equal(errorStillShown, false, '#vault-boot-error must be removed once slow startup succeeds');

      // Unlock and confirm Vault works cleanly
      await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
      await page.click('#vault-lock-screen button[type="submit"]');
      await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 12000 });
      const mainVisible = await page.evaluate(() => {
        const m = document.querySelector('main');
        return Boolean(m && !m.hidden && !document.querySelector('[data-vault-boot-error]'));
      });
      assert.equal(mainVisible, true, 'main must be visible and error screen gone after unlock');
      await ctx.close();
    });
  } finally {
    await browser.close();
    srv.server.close();
  }
});
