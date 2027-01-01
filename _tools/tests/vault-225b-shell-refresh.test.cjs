'use strict';
// Finding 4: shell refresh must not reload onto a mixed cache, must finish writes before returning,
// and must restore earlier files if a cache write fails partway.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const sha256 = str => crypto.createHash('sha256').update(str).digest('hex');

function makeDoc() {
  return {
    readyState: 'complete',
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    documentElement: { getAttribute: () => '54' },
    createElement: () => ({ setAttribute() {}, addEventListener() {}, append() {}, dataset: {} }),
    body: { append() {} }
  };
}

function loadRefresh(file, timeoutMs) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  const cut = src.indexOf('function tryAutoReloadOnce');
  const start = src.indexOf('const SHELL_REFRESH_TIMEOUT_MS');
  let head = src.slice(start, cut);
  if (timeoutMs) head = head.replace('const SHELL_REFRESH_TIMEOUT_MS = 6000;', 'const SHELL_REFRESH_TIMEOUT_MS = ' + timeoutMs + ';');
  return head;
}

function swText(version, files) {
  const lines = Object.entries(files).map(([file, body]) => "  '" + file + "': '" + sha256(body) + "'");
  return 'const VERSION = ' + version + ';\nconst PRECACHE_HASHES = {\n' + lines.join(',\n') + '\n};\n';
}

async function runRefresh(file, { cache, network, putDelay = {}, putFailOn = null, putFailAlways = false, timeoutMs = 6000, fetchDelay = 0 }) {
  const cacheMap = new Map(Object.entries(cache));
  const puts = [];
  let reloaded = false;
  let failedOnce = false;
  let snapshotAtReload = null;
  const sandbox = {
    console, setTimeout, clearTimeout, Promise, Response, AbortController, Uint8Array, Array, TextEncoder,
    crypto: globalThis.crypto,
    navigator: { onLine: true },
    localStorage: { getItem: () => null, length: 0, key: () => null },
    sessionStorage: { m: new Map(), getItem(k) { return this.m.get(k) ?? null; }, setItem(k, v) { this.m.set(k, v); }, removeItem(k) { this.m.delete(k); } },
    location: { reload() { reloaded = true; snapshotAtReload = new Map(cacheMap); } },
    caches: {
      async keys() { return ['mrtictoctalk-vault-app-shell-54']; },
      async delete(name) { if (name === 'mrtictoctalk-vault-app-shell-54') cacheMap.clear(); return true; },
      async open() {
        return {
          async match(k) {
            if (!cacheMap.has(k)) return undefined;
            return new Response(cacheMap.get(k), { status: 200, headers: { 'content-type': 'text/plain' } });
          },
          async delete(k) { return cacheMap.delete(k); },
          async put(k, res) {
            const txt = await res.text();
            if (putDelay[k]) await new Promise(r => setTimeout(r, putDelay[k]));
            if (putFailOn && k === putFailOn && (putFailAlways || !failedOnce)) { failedOnce = true; throw new Error('forced cache write failure'); }
            puts.push(k);
            cacheMap.set(k, txt);
          }
        };
      }
    },
    fetch: async url => {
      if (fetchDelay) await new Promise(r => setTimeout(r, fetchDelay));
      const u = String(url);
      if (u === '/app/sw.js' || u.startsWith('/app/sw.js?')) return new Response(network.sw, { status: 200 });
      const clean = u.split('?')[0];
      if (clean === '/app/' || clean === '/app') return new Response(network.home, { status: 200 });
      if (clean === '/app/observations.json') return new Response(network.obs, { status: 200 });
      if (network.files[clean] !== undefined) return new Response(network.files[clean], { status: 200, headers: { 'content-type': 'text/javascript' } });
      return new Response('', { status: 404 });
    },
    document: makeDoc(),
    globalThis: null
  };
  sandbox.globalThis = sandbox;
  const head = loadRefresh(file, timeoutMs);
  vm.runInNewContext(head + '\nglobalThis.__refresh = refreshShellFromNetwork;\nglobalThis.__tryReload = typeof tryAutoReloadOnce === "function" ? tryAutoReloadOnce : null;', sandbox);
  await sandbox.__refresh();
  return { cacheMap, puts, reloaded, snapshotAtReload };
}

for (const file of ['app/boot-app.js', 'app/vault-security-gate.js']) {
  test(file + ': timeout during a slow cache write does not leave a mixed set, and writes finish before return', async () => {
    const oldA = 'OLD_A', oldB = 'OLD_B';
    const newA = 'NEW_A', newB = 'NEW_B';
    const result = await runRefresh(file, {
      timeoutMs: 40,
      putDelay: { '/app/b.js': 90 },
      cache: {
        '/app/a.js': 'BROKEN_A',
        '/app/b.js': oldB,
        '/app/': '<html data-vault-shell="54">OLD</html>',
        '/app/observations.json': '{"old":true}'
      },
      network: {
        sw: swText(54, { '/app/a.js': newA, '/app/b.js': newB }),
        files: { '/app/a.js': newA, '/app/b.js': newB },
        home: '<html data-vault-shell="54">NEW</html>',
        obs: '{"new":true}'
      }
    });
    assert.equal(result.cacheMap.get('/app/a.js'), newA, 'first file written');
    assert.equal(result.cacheMap.get('/app/b.js'), newB, 'slow second write must finish before refresh returns');
  });

  test(file + ': a timeout before cache writes changes nothing', async () => {
    const oldA = 'OLD_A';
    const result = await runRefresh(file, {
      timeoutMs: 30,
      fetchDelay: 80,
      cache: {
        '/app/a.js': oldA,
        '/app/': '<html data-vault-shell="54">OLD</html>',
        '/app/observations.json': '{"old":true}'
      },
      network: {
        sw: swText(54, { '/app/a.js': 'NEW_A' }),
        files: { '/app/a.js': 'NEW_A' },
        home: '<html data-vault-shell="54">NEW</html>',
        obs: '{"new":true}'
      }
    });
    assert.equal(result.cacheMap.get('/app/a.js'), oldA, 'timeout before writes must leave the saved copy');
    assert.equal(result.puts.length, 0, 'timeout before writes must not write');
  });

  test(file + ': failed cache write partway restores the earlier files', async () => {
    const oldA = 'OLD_A', oldB = 'OLD_B';
    const newA = 'NEW_A', newB = 'NEW_B';
    const result = await runRefresh(file, {
      putFailOn: '/app/b.js',
      cache: {
        '/app/a.js': 'BROKEN_A',
        '/app/b.js': oldB,
        '/app/': '<html data-vault-shell="54">OLD</html>',
        '/app/observations.json': '{"old":true}'
      },
      network: {
        sw: swText(54, { '/app/a.js': newA, '/app/b.js': newB }),
        files: { '/app/a.js': newA, '/app/b.js': newB },
        home: '<html data-vault-shell="54">NEW</html>',
        obs: '{"new":true}'
      }
    });
    assert.equal(result.cacheMap.get('/app/a.js'), 'BROKEN_A', 'earlier copy of the first file is restored');
    assert.equal(result.cacheMap.get('/app/b.js'), oldB, 'second file stays as it was');
    assert.equal(result.cacheMap.get('/app/'), '<html data-vault-shell="54">OLD</html>');
  });

  test(file + ': if restoring a failed cache write also fails, the mixed shell is dropped', async () => {
    const oldA = 'OLD_A', oldB = 'OLD_B';
    const result = await runRefresh(file, {
      putFailOn: '/app/b.js',
      putFailAlways: true,
      cache: {
        '/app/a.js': 'BROKEN_A',
        '/app/b.js': oldB,
        '/app/': '<html data-vault-shell="54">OLD</html>',
        '/app/observations.json': '{"old":true}'
      },
      network: {
        sw: swText(54, { '/app/a.js': 'NEW_A', '/app/b.js': 'NEW_B' }),
        files: { '/app/a.js': 'NEW_A', '/app/b.js': 'NEW_B' },
        home: '<html data-vault-shell="54">NEW</html>',
        obs: '{"new":true}'
      }
    });
    const a = result.cacheMap.get('/app/a.js');
    const b = result.cacheMap.get('/app/b.js');
    const mixed = a === 'NEW_A' && b !== 'NEW_B';
    assert.equal(mixed, false, 'a mixed set must not remain');
    assert.equal(result.cacheMap.size === 0 || (a === 'BROKEN_A' && b === oldB), true, 'either restored or dropped, got ' + a + ' / ' + b);
  });

  test(file + ': a broken cached file is still replaced by verified fresh files', async () => {
    const good = 'GOOD_APP';
    const result = await runRefresh(file, {
      cache: {
        '/app/app.js': 'BROKEN',
        '/app/': '<html data-vault-shell="54">OLD</html>',
        '/app/observations.json': '{"v":1}'
      },
      network: {
        sw: swText(54, { '/app/app.js': good }),
        files: { '/app/app.js': good },
        home: '<html data-vault-shell="54">NEW</html>',
        obs: '{"v":1}'
      }
    });
    assert.equal(result.cacheMap.get('/app/app.js'), good, 'broken cached file must be replaced');
  });
}
