'use strict';
// Regression tests for the two faults found on 6fea22a6:
// 1. vault-security-gate.js cleared the retry mark when __vaultAppBooted was undefined, not only when it was true.
//    If app.js runs before the boot script sets the flag (forced here by holding an interrupted-erase resume),
//    a locked Vault reloaded over and over.
// 2. When app.js throws at once on a locked Vault, the gate finished afterwards and removed the boot error screen,
//    leaving the lock screen over an app that never loaded.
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
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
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

async function seed(page, origin, locked) {
  await page.goto(origin + '/app/', { waitUntil: 'load' });
  await page.evaluate(async locked => {
    localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
    localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
      format: 'mrtictoctalk.collection', version: 1, revision: 'r1',
      watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }], conflicts: [], held: [], backed_up_on: ''
    }));
    if (locked) {
      const cs = await import('/app/collection-store.js');
      cs.install(localStorage);
      await cs._debug.enableEncryptionCore('correct horse battery');
      await cs.flush();
    }
  }, locked);
}

function screenState(page) {
  return page.evaluate(() => {
    const err = document.querySelector('#vault-boot-error');
    const lock = document.querySelector('#vault-lock-screen:not([hidden])');
    const visible = el => {
      if (!el) return false;
      const s = getComputedStyle(el); const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const btn = document.querySelector('#vault-boot-reload');
    let reloadReachable = false;
    if (btn && visible(btn)) {
      const r = btn.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      reloadReachable = top === btn || btn.contains(top);
    }
    const blocked = fn => { try { fn(); return false; } catch { return true; } };
    return {
      errorPresent: Boolean(err),
      errorVisible: visible(err),
      reloadReachable,
      lockVisible: visible(lock),
      retry: sessionStorage.getItem('vaultBootRetry'),
      name: window.name,
      flag: String(window.__vaultAppBooted),
      writeBlocked: blocked(() => localStorage.setItem('mrtictoctalk:collection:v1', '[]')),
      removeSealedBlocked: blocked(() => localStorage.removeItem('mrtictoctalk:vault-sealed:v1')),
      clearBlocked: blocked(() => localStorage.clear())
    };
  });
}

test('gate clears the retry mark only when the boot script reports app.js finished', () => {
  const gate = read('app/vault-security-gate.js');
  assert.match(gate, /if \(globalThis\.__vaultAppBooted === true\) clearBootRetry\(\);/, 'gate must clear the retry mark only when __vaultAppBooted === true');
  assert.equal(gate.includes('__vaultAppBooted !== false'), false, 'an undefined __vaultAppBooted must not clear the retry mark');
  const layout = read('_layouts/vault-app.html');
  const inline = /<script type="module">([\s\S]*?)<\/script>/.exec(layout)[1];
  assert.equal(inline, read('app/boot-app.js'), 'layout inline script must be byte-identical to app/boot-app.js');
});

test('browser: app.js failing before the boot script sets its flag reloads once, then shows the error screen', async t => {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  try {
    for (const locked of [true, false]) {
      const { server, setOverrides } = createServer();
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const origin = 'http://127.0.0.1:' + server.address().port;
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      try {
        await seed(page, origin, locked);
        const failing = read('app/app.js') + '\nawait new Promise(r => setTimeout(r, 250));\nthrow new Error("deterministic early app failure");\n';
        setOverrides({ '/app/app.js': failing });
        // Hold the boot script before it sets __vaultAppBooted by leaving an interrupted erase pending.
        await page.addInitScript(() => {
          if (location.pathname === '/app/') localStorage.setItem('mrtictoctalk:app-erase-pending:v1', '1');
        });
        let releases = [];
        await ctx.route('**/app/erase.js*', async route => {
          await new Promise(resolve => releases.push(resolve));
          await route.continue().catch(() => {});
        });
        let loads = 0;
        const flagsBeforeBoot = [];
        page.on('domcontentloaded', async () => {
          loads++;
          try {
            const flag = await page.evaluate(async () => {
              const before = String(window.__vaultAppBooted);
              try { await import('/app/app.js'); } catch { /* The failure is what this test forces. */ }
              return before;
            });
            flagsBeforeBoot.push(flag);
            await page.waitForTimeout(100);
            const rr = releases; releases = []; for (const f of rr) f();
          } catch { /* Navigation interrupted the early import. */ }
        });
        await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(10000);
        const label = locked ? 'locked' : 'plain';
        assert.equal(flagsBeforeBoot[0], 'undefined', label + ': the early import must run before the flag is set');
        assert.equal(loads, 2, label + ': must reload automatically exactly once (2 loads), saw ' + loads);
        const st = await screenState(page);
        assert.equal(st.errorPresent, true, label + ': error screen must be shown after the single reload');
        assert.equal(st.reloadReachable, true, label + ': Reload button must be reachable');
        assert.equal(st.retry, '1', label + ': retry mark must stay set while failing');
        if (locked) {
          assert.equal(st.writeBlocked, true, 'locked: writes must stay blocked');
          assert.equal(st.removeSealedBlocked, true, 'locked: removing the sealed key must stay blocked');
        }
      } finally {
        await ctx.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
        await ctx.close();
        server.close();
      }
    }
  } finally {
    await browser.close();
  }
});

test('browser: locked Vault whose app.js throws at once keeps the error screen above the lock screen', async t => {
  const modulePath = playwrightPath();
  const chrome = findChrome();
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome required.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  const { server, setOverrides } = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  try {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await seed(page, origin, true);
    setOverrides({ '/app/app.js': read('app/app.js') + '\nthrow new Error("immediate app.js failure");\n' });
    let loads = 0;
    page.on('domcontentloaded', () => { loads++; });
    await page.goto(origin + '/app/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(6000);
    const st = await screenState(page);
    assert.equal(loads, 2, 'must reload automatically exactly once (2 loads), saw ' + loads);
    assert.equal(st.errorPresent, true, 'error screen must still be present after the gate finishes');
    assert.equal(st.errorVisible, true, 'error screen must be visible');
    assert.equal(st.reloadReachable, true, 'Reload button must be visible above the lock screen');
    assert.equal(st.retry, '1', 'retry mark must stay set while failing');
    assert.equal(st.writeBlocked, true, 'writes must stay blocked');
    assert.equal(st.removeSealedBlocked, true, 'removing the sealed key must stay blocked');
    assert.equal(st.clearBlocked, true, 'clearing storage must stay blocked');

    // Reload from the error screen with a working app.js must bring back the lock screen and clear the mark.
    setOverrides({});
    await page.click('#vault-boot-reload');
    await page.waitForSelector('#vault-lock-screen:not([hidden])', { timeout: 10000 });
    await page.waitForTimeout(500);
    const back = await screenState(page);
    assert.equal(back.errorPresent, false, 'a good start must not leave the error screen');
    assert.equal(back.lockVisible, true, 'a good start on a locked Vault shows the lock screen');
    assert.equal(back.retry, null, 'a good start clears the retry mark');
    assert.equal(back.writeBlocked, true, 'writes stay blocked on the lock screen');

    // Wrong passphrase keeps the lock screen and blocked writes.
    await page.fill('#vault-lock-screen input[type="password"]', 'wrong passphrase');
    await page.click('#vault-lock-screen button[type="submit"]');
    await page.waitForTimeout(800);
    const wrong = await screenState(page);
    assert.equal(wrong.lockVisible, true, 'wrong passphrase keeps the lock screen');
    assert.equal(wrong.errorPresent, false, 'wrong passphrase does not show the error screen');
    assert.equal(wrong.writeBlocked, true, 'wrong passphrase keeps writes blocked');

    // Correct passphrase unlocks and shows the saved watch.
    await page.fill('#vault-lock-screen input[type="password"]', 'correct horse battery');
    await page.click('#vault-lock-screen button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#vault-lock-screen:not([hidden])'), null, { timeout: 15000 });
    // The saved watch is checked in storage: the Home tab does not list watch names.
    await page.waitForFunction(() => {
      try { return (localStorage.getItem('mrtictoctalk:collection:v1') || '').includes('Speedmaster'); } catch { return false; }
    }, null, { timeout: 15000 });
    const opened = await page.evaluate(() => {
      try { localStorage.setItem('mrtictoctalk:225d-probe', '1'); localStorage.removeItem('mrtictoctalk:225d-probe'); return true; } catch { return false; }
    });
    assert.equal(opened, true, 'after unlock the app can save again');
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
});
