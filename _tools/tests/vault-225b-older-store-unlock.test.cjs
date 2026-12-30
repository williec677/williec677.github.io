'use strict';
// Finding 8: an older cached collection-store.js must unlock, clean leftovers and finish a pending
// key rotation, while a locked Vault never accepts outside writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const PASS = 'correct horse battery';
const PASS2 = 'new horse battery 2';
const TINY_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function playwrightPath() {
  return [
    '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs',
    path.join(root, 'node_modules/playwright/index.mjs')
  ].find(file => fs.existsSync(file));
}
function findChrome() {
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file)) || null;
}
function findWebKit(pw) {
  try {
    let seedStep = 'begin';
    const def = pw.webkit.executablePath();
    if (def && fs.existsSync(def)) return def;
    const cacheDir = path.dirname(path.dirname(def));
    if (fs.existsSync(cacheDir)) {
      return fs.readdirSync(cacheDir).filter(d => d.startsWith('webkit-')).sort().reverse()
        .map(d => path.join(cacheDir, d, 'pw_run.sh')).find(p => fs.existsSync(p)) || null;
    }
  } catch { /* Not installed. */ }
  return null;
}

function createServer(storeBody) {
  const layout = read('_layouts/vault-app.html');
  const body = read('app/index.html').replace(/^---[\s\S]*?---\s*/, '');
  const html = layout.replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, '').replace(/\{\{(?! content)[^}]*\}\}/g, '').replace('{{ content }}', body);
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const state = { storeBody };
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (pathname === '/blank') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end('<!doctype html><html><body>blank</body></html>');
      return;
    }
    if (pathname === '/app/collection-store.js' && state.storeBody) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(state.storeBody);
      return;
    }
    if (pathname === '/app/' || pathname === '/app/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
      return;
    }
    if (pathname === '/app/observations.json') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(fs.readFileSync(path.join(root, '_data/market/prices.json')));
      return;
    }
    const file = path.join(root, pathname.slice(1));
    try {
      res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(fs.readFileSync(file));
    } catch { res.writeHead(404); res.end('not found'); }
  });
  return { server, state };
}

async function probeBlocked(page) {
  return page.evaluate(() => {
    const sealedBefore = localStorage.getItem('mrtictoctalk:vault-sealed:v1');
    const tries = {};
    for (const [name, fn] of [
      ['setItem', () => localStorage.setItem('mrtictoctalk:collection:v1', '[]')],
      ['removeSealed', () => localStorage.removeItem('mrtictoctalk:vault-sealed:v1')],
      ['clear', () => localStorage.clear()],
      ['deleteDatabase', () => indexedDB.deleteDatabase('mrtictoctalk-vault-photos')]
    ]) {
      try { fn(); tries[name] = 'allowed'; } catch { tries[name] = 'blocked'; }
    }
    return { tries, sealedIntact: sealedBefore !== null && localStorage.getItem('mrtictoctalk:vault-sealed:v1') === sealedBefore };
  });
}

async function readPhotos(page) {
  return page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error || 'open-null');
    });
    const rows = await new Promise((res, rej) => {
      const out = [];
      const tx = db.transaction('photos', 'readonly');
      const req = tx.objectStore('photos').openCursor();
      req.onsuccess = () => { const c = req.result; if (c) { out.push(c.value); c.continue(); } else res(out); };
      req.onerror = () => rej(req.error);
    });
    db.close();
    return rows.map(r => ({ id: r.id, sealed: Boolean(r.sealed) }));
  });
}

async function seedSealed(page, origin, subcase) {
  await page.goto(origin + '/blank', { waitUntil: 'load' });
  await page.evaluate(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await new Promise(res => { const r = indexedDB.deleteDatabase('mrtictoctalk-vault-photos'); r.onsuccess = r.onerror = r.onblocked = () => res(); });
  });
  await page.goto(origin + '/app/', { waitUntil: 'load' });
  return page.evaluate(async ({ pass, pass2, jpeg, subcase }) => {
    localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
    localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
      format: 'mrtictoctalk.collection', version: 1,
      watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster', reference: '310', vault: { services: [] } }],
      conflicts: [], held: [], backed_up_on: ''
    }));
    const cs = await import('/app/collection-store.js');
    const { jpegFromDataUrl, thumbFromBlob } = await import('/assets/js/vault-photos.js');
    const putIdb = async rec => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      await new Promise((res, rej) => {
        const tx = db.transaction('photos', 'readwrite');
        tx.objectStore('photos').put(rec);
        tx.oncomplete = res; tx.onerror = () => rej(tx.error || new Error('photo put failed'));
      });
      db.close();
    };
    if (subcase === 'pending_rotation') {
      const blob = jpegFromDataUrl(jpeg);
      const thumb = await thumbFromBlob(blob);
      await putIdb({ id: 'w1', full: blob, thumb: thumb.thumb, width: thumb.width, height: thumb.height });
    }
    if (cs._debug?.enableEncryptionCore) await cs._debug.enableEncryptionCore(pass);
    else await cs.enableEncryption(pass);
    await cs.flush();
    if (subcase === 'pending_rotation') {
      cs._debug.simulateCrash = 'phase2';
      try { await cs.changePassphrase(pass, pass2); } catch { /* simulated crash */ }
      cs._debug.simulateCrash = null;
      const env = JSON.parse(localStorage.getItem('mrtictoctalk:vault-sealed:v1') || '{}');
      return { pending: env.pendingPhotoRotation ?? null };
    }
    return { sealed: localStorage.getItem('mrtictoctalk:vault-sealed:v1') !== null };
  }, { pass: PASS, pass2: PASS2, jpeg: TINY_JPEG, subcase });
}

async function injectLeftover(page, origin, subcase) {
  if (subcase === 'pending_rotation' || subcase === 'wrong_passphrase' || subcase === 'plain_unlock') return;
  await page.goto(origin + '/blank', { waitUntil: 'load' });
  const inj = await page.evaluate(async ({ jpeg, subcase }) => {
    try {
      const putRaw = async rec => {
        const db = await new Promise((res, rej) => {
          const r = indexedDB.open('mrtictoctalk-vault-photos', 1);
          r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('photos')) r.result.createObjectStore('photos', { keyPath: 'id' }); };
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error || new Error('open failed'));
        });
        await new Promise((res, rej) => {
          const tx = db.transaction('photos', 'readwrite');
          tx.objectStore('photos').put(rec);
          tx.oncomplete = res;
          tx.onerror = () => rej(tx.error || new Error('put failed'));
        });
        db.close();
      };
      if (subcase === 'unsealed_photo') {
        const bytes = Uint8Array.from(atob(jpeg.split(',')[1]), c => c.charCodeAt(0));
        await putRaw({ id: 'w1', full: bytes, thumb: bytes, width: 1, height: 1 });
      } else if (subcase === 'orphan_shadow') {
        await putRaw({ id: '__rot__:rot123:w1', sealed: true, iv: 'AA==', data: 'AA==' });
      } else if (subcase === 'leftover_plaintext_scrub') {
        localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, watches: [{ id: 'leftover' }] }));
      }
      return 'ok';
    } catch (e) {
      return 'inject error: ' + (e && (e.message || e.name)) + ' ' + Object.prototype.toString.call(e);
    }
  }, { jpeg: TINY_JPEG, subcase });
  if (inj !== 'ok') throw new Error(String(inj));
}

test('older cached stores unlock and clean leftovers without opening writes while locked', async t => {
  const modulePath = playwrightPath();
  if (!modulePath) return t.skip('Playwright required.');
  const pw = await import(pathToFileURL(modulePath).href);
  const stores = [
    ['v52', read('_tools/tests/fixtures/vault-older/v52-collection-store.js')],
    ['v53', read('_tools/tests/fixtures/vault-older/v53-collection-store.js')]
  ];
  const engines = [];
  const chrome = findChrome();
  if (chrome) engines.push(['chromium', () => pw.chromium.launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] })]);
  const webkit = findWebKit(pw);
  if (webkit) engines.push(['webkit', async () => {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vault-225b-wk-'));
    const context = await pw.webkit.launchPersistentContext(dir, { headless: true, executablePath: webkit, serviceWorkers: 'block' });
    context.__persistent = true;
    return {
      __persistent: true,
      newContext: async () => context,
      close: async () => { await context.close(); fs.rmSync(dir, { recursive: true, force: true }); }
    };
  }]);
  if (!engines.length) return t.skip('Chrome and WebKit not installed.');

  for (const [engName, launch] of engines) {
    await t.test(engName, async () => {
      const browser = await launch();
      try {
        for (const [storeName, storeBody] of stores) {
          const { server, state } = createServer(storeBody);
          await new Promise(r => server.listen(0, '127.0.0.1', r));
          const origin = 'http://127.0.0.1:' + server.address().port;
          try {
            for (const subcase of ['unsealed_photo', 'orphan_shadow', 'pending_rotation', 'leftover_plaintext_scrub']) {
              const ctx = browser.__persistent ? await browser.newContext() : await browser.newContext({ serviceWorkers: 'block' });
              const page = await ctx.newPage();
              state.storeBody = storeBody;
              const seeded = await seedSealed(page, origin, subcase);
              if (subcase === 'pending_rotation') assert.ok(seeded.pending, storeName + ' pending rotation was seeded');
              await injectLeftover(page, origin, subcase);
              await page.goto(origin + '/app/', { waitUntil: 'load' });
              await page.waitForSelector('#vault-lock-screen:not([hidden]), #vault-boot-error:not([hidden])', { timeout: 15000 });
              const locked = await probeBlocked(page);
              assert.equal(locked.tries.setItem, 'blocked', engName + ' ' + storeName + ' ' + subcase + ': writes blocked while locked');
              assert.equal(locked.tries.removeSealed, 'blocked', engName + ' ' + storeName + ' ' + subcase + ': sealed removal blocked while locked');
              assert.equal(locked.sealedIntact, true, engName + ' ' + storeName + ' ' + subcase + ': sealed key intact');
              const unlockPass = subcase === 'pending_rotation' ? PASS2 : PASS;
              await page.fill('#vault-lock-screen input[type="password"]', unlockPass);
              await page.click('#vault-lock-screen button[type="submit"]');
              await page.waitForTimeout(1500);
              const after = await page.evaluate(() => ({
                lockStillVisible: Boolean(document.querySelector('#vault-lock-screen:not([hidden])')),
                bootError: Boolean(document.querySelector('#vault-boot-error:not([hidden])')),
                lockText: document.querySelector('#vault-lock-screen')?.textContent?.trim().slice(0, 240) || '',
                pending: (() => { try { return JSON.parse(localStorage.getItem('mrtictoctalk:vault-sealed:v1') || 'null')?.pendingPhotoRotation ?? null; } catch { return 'unreadable'; } })(),
                sealed: localStorage.getItem('mrtictoctalk:vault-sealed:v1') !== null
              }));
              const photos = await readPhotos(page);
              assert.equal(after.lockStillVisible, false, engName + ' ' + storeName + ' ' + subcase + ': unlock must succeed, saw ' + after.lockText);
              assert.equal(after.bootError, false, engName + ' ' + storeName + ' ' + subcase + ': no boot error');
              assert.equal(after.sealed, true, engName + ' ' + storeName + ' ' + subcase + ': sealed vault kept');
              if (subcase === 'orphan_shadow') {
                assert.equal(photos.some(p => p.id === '__rot__:rot123:w1'), false, engName + ' ' + storeName + ': orphan shadow removed');
              }
              if (subcase === 'pending_rotation') {
                assert.equal(after.pending, null, engName + ' ' + storeName + ': pending rotation finished');
                assert.equal(photos.some(p => String(p.id).startsWith('__rot__:')), false, engName + ' ' + storeName + ': shadow promoted');
                assert.equal(photos.some(p => p.id === 'w1' && p.sealed), true, engName + ' ' + storeName + ': live photo kept sealed');
              }
              if (subcase === 'leftover_plaintext_scrub') {
                const rawLeft = await page.evaluate(() => {
                  const proto = Object.getPrototypeOf(localStorage);
                  const orig = proto.getItem.__vaultLoadGuardOrig || proto.getItem;
                  // Read through the store if possible; fall back to the visible value.
                  try { return localStorage.getItem('mrtictoctalk:collection:v1'); } catch { return 'locked'; }
                });
                assert.notEqual(rawLeft, 'locked');
                if (typeof rawLeft === 'string') {
                  assert.equal(rawLeft.includes('leftover'), false, engName + ' ' + storeName + ': leftover plaintext must not be the visible collection');
                }
              }
              if (!browser.__persistent) await ctx.close();
            }

            {
              const ctx = browser.__persistent ? await browser.newContext() : await browser.newContext({ serviceWorkers: 'block' });
              const page = await ctx.newPage();
              await seedSealed(page, origin, 'wrong_passphrase');
              await page.goto(origin + '/app/', { waitUntil: 'load' });
              await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 15000 });
              await page.fill('#vault-lock-screen input[type="password"]', 'definitely wrong passphrase');
              await page.click('#vault-lock-screen button[type="submit"]');
              await page.waitForTimeout(1200);
              const stillLocked = await page.evaluate(() => Boolean(document.querySelector('#vault-lock-screen:not([hidden])')));
              assert.equal(stillLocked, true, engName + ' ' + storeName + ': wrong passphrase stays locked');
              const locked = await probeBlocked(page);
              assert.equal(locked.tries.setItem, 'blocked', engName + ' ' + storeName + ': writes blocked after wrong passphrase');
              assert.equal(locked.tries.removeSealed, 'blocked', engName + ' ' + storeName + ': sealed removal blocked after wrong passphrase');
              assert.equal(locked.tries.deleteDatabase, 'blocked', engName + ' ' + storeName + ': database deletion blocked after wrong passphrase');
              assert.equal(locked.sealedIntact, true, engName + ' ' + storeName + ': sealed intact after wrong passphrase');
              if (!browser.__persistent) await ctx.close();
            }

            {
              const ctx = browser.__persistent ? await browser.newContext() : await browser.newContext({ serviceWorkers: 'block' });
              const page = await ctx.newPage();
              await seedSealed(page, origin, 'plain_unlock');
              const broken = storeBody.replace('export async function startVaultSecurity', 'export async function startVaultSecurityBroken')
                + '\nexport async function startVaultSecurity() { throw new Error("forced partial store failure"); }\n';
              state.storeBody = broken;
              await page.goto(origin + '/app/', { waitUntil: 'load' });
              await page.waitForSelector('#vault-boot-error:not([hidden]), #vault-lock-screen:not([hidden])', { timeout: 15000 });
              await page.waitForTimeout(500);
              const locked = await probeBlocked(page);
              assert.equal(locked.tries.setItem, 'blocked', engName + ' ' + storeName + ': writes blocked when store fails partway');
              assert.equal(locked.tries.removeSealed, 'blocked', engName + ' ' + storeName + ': sealed removal blocked when store fails partway');
              assert.equal(locked.sealedIntact, true, engName + ' ' + storeName + ': sealed intact when store fails partway');
              if (!browser.__persistent) await ctx.close();
            }
          } finally {
            server.close();
          }
        }
      } finally {
        await browser.close();
      }
    });
  }
});
