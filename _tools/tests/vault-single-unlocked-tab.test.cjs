'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');
let seq = 0;
const loadFresh = rel => import(pathToFileURL(path.join(ROOT, rel)).href + '?v55=' + (++seq));

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const proto = {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); }
  };
  return Object.create(proto);
}

function createMockLocks() {
  const held = [];
  return {
    held,
    async query() {
      return { held: held.map(h => ({ name: h.name, mode: h.mode })), pending: [] };
    },
    async request(name, optsOrCb, maybeCb) {
      const opts = typeof optsOrCb === 'function' ? {} : (optsOrCb || {});
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
      const mode = opts.mode || 'exclusive';
      const ifAvailable = Boolean(opts.ifAvailable);
      const conflict = () => held.some(h => h.name === name && (mode === 'exclusive' || h.mode === 'exclusive'));
      if (conflict()) {
        if (ifAvailable) return await cb(null);
        throw new Error('Unexpected blocking wait in test');
      }
      const entry = { name, mode };
      held.push(entry);
      try {
        return await cb({ name, mode });
      } finally {
        const idx = held.indexOf(entry);
        if (idx >= 0) held.splice(idx, 1);
      }
    }
  };
}

function createMockSw(paths) {
  return {
    controller: {
      postMessage(msg, ports) {
        if (msg?.type === 'vault-open-windows' && paths !== null) {
          queueMicrotask(() => ports?.[0]?.postMessage({ paths }));
        }
      }
    },
    async getRegistration() { return { active: this.controller }; }
  };
}

function setNavProp(name, value) {
  const prev = Object.getOwnPropertyDescriptor(globalThis.navigator, name);
  Object.defineProperty(globalThis.navigator, name, { configurable: true, value });
  return () => {
    if (prev) Object.defineProperty(globalThis.navigator, name, prev);
    else delete globalThis.navigator[name];
  };
}

test('Item 1: only one unlocked tab at a time for a passphrase Vault; released on lock or close', async () => {
  const storage = createStorage({
    'mrtictoctalk:collection:v1': JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, revision: 'r1', watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }], conflicts: [], held: [], backed_up_on: '' })
  });
  const locks = createMockLocks();
  const restoreLocks = setNavProp('locks', locks);
  const restoreSw = setNavProp('serviceWorker', createMockSw(['/app/']));
  const origLS = globalThis.localStorage;
  globalThis.localStorage = storage;
  try {
    const cs = await loadFresh('app/collection-store.js');
    cs.install(storage);
    await cs._debug.enableEncryptionCore('Passphrase-123!');
    await cs.lock();

    // Tab 1 unlocks cleanly and holds the unlocked lock.
    await cs.unlock('Passphrase-123!');
    assert.equal(cs.status().mode, 'unlocked');
    assert.ok(locks.held.some(h => h.name === 'mrtictoctalk:vault-unlocked' && h.mode === 'exclusive'),
      'unlocked tab must hold exclusive mrtictoctalk:vault-unlocked lock');

    // Tab 1 locks (releasing the lock).
    await cs.lock();
    assert.ok(!locks.held.some(h => h.name === 'mrtictoctalk:vault-unlocked'), 'lock() must release unlocked lock');

    // Now simulate another tab holding mrtictoctalk:vault-unlocked (separate browser realm).
    const otherTabLock = { name: 'mrtictoctalk:vault-unlocked', mode: 'exclusive' };
    locks.held.push(otherTabLock);
    await assert.rejects(
      () => cs.unlock('Passphrase-123!'),
      err => err.message === 'Your Vault is open in another tab. Close it there to continue here.'
    );
    assert.equal(cs.status().mode, 'locked');

    // Other tab closes or crashes -> browser releases its lock -> this tab can now unlock!
    locks.held.splice(locks.held.indexOf(otherTabLock), 1);
    await cs.unlock('Passphrase-123!');
    assert.equal(cs.status().mode, 'unlocked');
    await cs.lock();
  } finally {
    globalThis.localStorage = origLS;
    restoreLocks();
    restoreSw();
  }
});

test('Item 1: older v52-v54 /app/ tab counts as open and blocks unlock; locked v55 tab does not', async () => {
  const storage = createStorage({
    'mrtictoctalk:collection:v1': JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, revision: 'r1', watches: [], conflicts: [], held: [], backed_up_on: '' })
  });
  const locks = createMockLocks();
  const restoreLocks = setNavProp('locks', locks);
  let swPaths = ['/app/'];
  const restoreSw = setNavProp('serviceWorker', {
    controller: {
      postMessage(msg, ports) {
        if (msg?.type === 'vault-open-windows' && swPaths !== null) {
          queueMicrotask(() => ports?.[0]?.postMessage({ paths: swPaths }));
        }
      }
    },
    async getRegistration() { return { active: this.controller }; }
  });
  const origLS = globalThis.localStorage;
  globalThis.localStorage = storage;
  try {
    const cs = await loadFresh('app/collection-store.js');
    cs.install(storage);
    await cs._debug.enableEncryptionCore('Passphrase-123!');
    await cs.lock();

    // Two /app/ windows open, but only 1 holds mrtictoctalk:vault-v55-tab -> the other is an older v52-v54 tab!
    swPaths = ['/app/', '/app/'];
    await assert.rejects(
      () => cs.unlock('Passphrase-123!'),
      err => err.message === 'Your Vault is open in another tab. Close it there to continue here.'
    );
    assert.equal(cs.status().mode, 'locked');

    // If the second /app/ tab is ALSO v55 (holds mrtictoctalk:vault-v55-tab) and is locked -> unlock succeeds!
    locks.held.push({ name: 'mrtictoctalk:vault-v55-tab', mode: 'shared' });
    await cs.unlock('Passphrase-123!');
    assert.equal(cs.status().mode, 'unlocked');
    await cs.lock();

    // Active SW that does not answer vault-open-windows (v52/v53 SW) -> counts as older tab open!
    swPaths = null;
    await assert.rejects(
      () => cs.unlock('Passphrase-123!'),
      err => err.message === 'Your Vault is open in another tab. Close it there to continue here.'
    );
  } finally {
    globalThis.localStorage = origLS;
    restoreLocks();
    restoreSw();
  }
});

test('Item 1: without browser tab locking support, passphrase Vault allows viewing and export only; plain Vault unaffected', async () => {
  const storage = createStorage({
    'mrtictoctalk:collection:v1': JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, revision: 'r1', watches: [{ id: 'w1', brand: 'Rolex', model: 'Explorer' }], conflicts: [], held: [], backed_up_on: '' })
  });
  const restoreLocks = setNavProp('locks', undefined);
  const restoreSw = setNavProp('serviceWorker', undefined);
  const origLS = globalThis.localStorage;
  const origWin = globalThis.window;
  const origDoc = globalThis.document;
  globalThis.localStorage = storage;
  globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
  globalThis.document = { readyState: 'complete', getElementById: () => null, createElement: () => ({ setAttribute() {}, append() {}, style: {} }), body: { prepend() {}, append() {} } };
  try {
    // Plain Vault without passphrase is NOT affected when navigator.locks is missing.
    const csPlain = await loadFresh('app/collection-store.js');
    csPlain.install(storage);
    assert.equal(csPlain.status().mode, 'plain');
    assert.equal(Boolean(csPlain.status().readOnly), false);
    storage.setItem('mrtictoctalk:app-prefs:v1', '{"onboarded":true}');
    assert.equal(storage.getItem('mrtictoctalk:app-prefs:v1'), '{"onboarded":true}');

    // Seed an encrypted envelope (with a mock lock), then test unlocking when navigator.locks is absent.
    const tempRestore = setNavProp('locks', createMockLocks());
    await csPlain._debug.enableEncryptionCore('Passphrase-123!');
    await csPlain.lock();
    tempRestore();
    setNavProp('locks', undefined);
    const csNoLocks = await loadFresh('app/collection-store.js');
    csNoLocks.install(storage);
    await csNoLocks.unlock('Passphrase-123!');
    assert.equal(csNoLocks.status().mode, 'unlocked');
    assert.equal(csNoLocks.status().readOnly, true);
    assert.ok(storage.getItem('mrtictoctalk:collection:v1').includes('Explorer'));
    assert.throws(() => storage.setItem('mrtictoctalk:collection:v1', '[]'), /viewing and export only/i);
    assert.ok(storage.getItem('mrtictoctalk:collection:v1').includes('Explorer'));
    await csNoLocks.lock();
    return;
    assert.equal(csPlain.status().mode, 'unlocked');
    assert.equal(csPlain.status().readOnly, true);
    // Viewing works:
    assert.ok(storage.getItem('mrtictoctalk:collection:v1').includes('Explorer'));
    // Writing is refused:
    assert.throws(
      () => storage.setItem('mrtictoctalk:collection:v1', '[]'),
      /viewing and export only/i
    );
    assert.ok(storage.getItem('mrtictoctalk:collection:v1').includes('Explorer'));
    await csPlain.lock();
  } finally {
    globalThis.localStorage = origLS;
    globalThis.window = origWin;
    globalThis.document = origDoc;
    restoreLocks();
    restoreSw();
  }
});
