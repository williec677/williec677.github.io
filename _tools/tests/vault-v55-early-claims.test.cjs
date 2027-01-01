'use strict';
// Permanent regression tests for v55 early review fixes:
// Claims 1 (view-only photo delete), 3a (rejected v55 tab lock in only tab),
// 5 (enableUnderLock tab lock before state mutation), 6 (conflict-pair photo filter),
// 8 (unlock finishing while page hidden stays locked and releases one-tab lock,
// and keeps the #242 load guard held when present), and lock screen inertness.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '../..');
let seq = 0;
const loadFresh = rel => import(pathToFileURL(path.join(ROOT, rel)).href + '?v55early=' + (++seq));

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

function createMockLocks({ rejectNames = [] } = {}) {
  const held = [];
  return {
    held,
    async query() { return { held: held.map(h => ({ name: h.name, mode: h.mode })), pending: [] }; },
    async request(name, optsOrCb, maybeCb) {
      const opts = typeof optsOrCb === 'function' ? {} : (optsOrCb || {});
      const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
      const mode = opts.mode || 'exclusive';
      if (rejectNames.includes(name)) throw new Error('lock request rejected');
      const conflict = () => held.some(h => h.name === name && (mode === 'exclusive' || h.mode === 'exclusive'));
      if (conflict() && opts.ifAvailable) return await cb(null);
      const entry = { name, mode };
      held.push(entry);
      try { return await cb({ name, mode }); } finally { const i = held.indexOf(entry); if (i >= 0) held.splice(i, 1); }
    }
  };
}

function swAnswering(paths) {
  return {
    controller: { postMessage(msg, ports) { if (msg?.type === 'vault-open-windows') queueMicrotask(() => ports?.[0]?.postMessage({ paths })); } },
    async getRegistration() { return { active: this.controller }; }
  };
}

function setProp(obj, name, value) {
  const had = Object.prototype.hasOwnProperty.call(obj, name);
  const prev = Object.getOwnPropertyDescriptor(obj, name);
  Object.defineProperty(obj, name, { configurable: true, writable: true, value });
  return () => {
    if (had && prev) Object.defineProperty(obj, name, prev);
    else delete obj[name];
  };
}

const COL = JSON.stringify({
  format: 'mrtictoctalk.collection', version: 1, revision: 'r1',
  watches: [{ id: 'w1', brand: 'Omega', model: 'Speedmaster' }],
  conflicts: [], held: [], backed_up_on: ''
});

test('Claim 1: view-only mode blocks photo deletion through IDBObjectStore.prototype.delete', async () => {
  const storage = createStorage({ 'mrtictoctalk:collection:v1': COL });
  const rLocks = setProp(globalThis.navigator, 'locks', undefined);
  const rLS = setProp(globalThis, 'localStorage', storage);
  function FakeStore() { this.name = 'photos'; this.transaction = { db: { name: 'mrtictoctalk-vault-photos' } }; }
  let deleted = false;
  FakeStore.prototype.getAll = function () { return {}; };
  FakeStore.prototype.put = function () { return {}; };
  FakeStore.prototype.delete = function () { deleted = true; return {}; };
  FakeStore.prototype.clear = function () { return {}; };
  const rIDB = setProp(globalThis, 'IDBObjectStore', FakeStore);
  const rWin = setProp(globalThis, 'window', {});
  const rDoc = setProp(globalThis, 'document', { visibilityState: 'visible' });
  try {
    const cs = await loadFresh('app/collection-store.js');
    cs.install(storage);
    await cs._debug.enableEncryptionCore('Passphrase-123!');
    await cs.lock();
    await cs.unlock('Passphrase-123!');
    assert.equal(cs.status().readOnly, true);
    const store = new FakeStore();
    assert.throws(() => store.delete('w1'), err => err && err.readOnlyNoLocks === true && /viewing and export only/i.test(err.message));
    assert.equal(deleted, false);
  } finally { rDoc(); rWin(); rIDB(); rLS(); rLocks(); }
});

test('Claim 3a: a rejected v55 tab lock request in the only open tab still allows unlock', async () => {
  const storage = createStorage({ 'mrtictoctalk:collection:v1': COL });
  let rLocks = setProp(globalThis.navigator, 'locks', createMockLocks());
  const rSW = setProp(globalThis.navigator, 'serviceWorker', swAnswering(['/app/']));
  const rLS = setProp(globalThis, 'localStorage', storage);
  try {
    const cs1 = await loadFresh('app/collection-store.js');
    cs1.install(storage);
    await cs1._debug.enableEncryptionCore('Passphrase-123!');
    await cs1.lock();
    rLocks();
    rLocks = setProp(globalThis.navigator, 'locks', createMockLocks({ rejectNames: ['mrtictoctalk:vault-v55-tab'] }));
    const cs2 = await loadFresh('app/collection-store.js');
    cs2.install(storage);
    assert.equal(cs2.status().mode, 'locked');
    await cs2.unlock('Passphrase-123!');
    assert.equal(cs2.status().mode, 'unlocked');
    await cs2.lock();
  } finally { rLS(); rSW(); rLocks(); }
});

test('Claim 5: enableUnderLock refused by tab lock mutates nothing and leaves plain Vault writable', async () => {
  const storage = createStorage({ 'mrtictoctalk:collection:v1': COL });
  const locks = createMockLocks();
  const rLocks = setProp(globalThis.navigator, 'locks', locks);
  const rSW = setProp(globalThis.navigator, 'serviceWorker', swAnswering(['/app/']));
  const rLS = setProp(globalThis, 'localStorage', storage);
  try {
    const cs = await loadFresh('app/collection-store.js');
    cs.install(storage);
    locks.held.push({ name: 'mrtictoctalk:vault-unlocked', mode: 'exclusive' });
    await assert.rejects(() => cs._debug.enableEncryptionCore('Passphrase-123!'), /open in another tab/);
    assert.equal(cs.status().mode, 'plain');
    assert.equal(storage.getItem('mrtictoctalk:vault-sealed:v1'), null);
    storage.setItem('mrtictoctalk:app-prefs:v1', '{"onboarded":true}');
    assert.equal(storage.getItem('mrtictoctalk:app-prefs:v1'), '{"onboarded":true}');
  } finally { rLS(); rSW(); rLocks(); }
});

test('Claim 6: orphan photo filter keeps photos of conflict pairs, held watches, and archived watches', async () => {
  const backup = await loadFresh('app/backup.js');
  const photo = 'data:image/jpeg;base64,/9j/4AAQ';
  const left = { id: 'w-conf', brand: 'Omega', model: 'Seamaster' };
  const bundle = {
    format: 'mrtictoctalk.full_vault_bundle', version: 1,
    collection: {
      watches: [{ id: 'w-arch', brand: 'Rolex', model: 'Submariner' }],
      conflicts: [[left, { ...left, model: 'Seamaster 300' }]],
      held: [{ id: 'w-held', brand: 'Tudor', model: 'Black Bay' }],
      vault_photos: { photos: { 'w-arch': photo, 'w-conf': photo, 'w-held': photo, orphan: photo } }
    },
    wishlist: [],
    prefs: { archived: { 'w-arch': { reason: 'sold', archived_on: '2026-12-01' } } }
  };
  assert.equal(backup.countBundle(bundle).owner_photos, 3);
  assert.equal(backup.vaultIsEmpty({ ...bundle, collection: { watches: [], conflicts: [[left, left]], held: [], vault_photos: { photos: { 'w-conf': photo } } } }), false);
});

test('Claim 8: unlock finishing while hidden stays locked, releases one-tab lock, and keeps load guard held', async () => {
  const storage = createStorage({ 'mrtictoctalk:collection:v1': COL });
  const locks = createMockLocks();
  const rLocks = setProp(globalThis.navigator, 'locks', locks);
  const rSW = setProp(globalThis.navigator, 'serviceWorker', swAnswering(['/app/']));
  const rLS = setProp(globalThis, 'localStorage', storage);
  let released = 0;
  const rGuard = setProp(globalThis, '__vaultLoadGuard', { hold() {}, release() { released += 1; }, reapply() {} });
  let vis = 'visible';
  const rDoc = setProp(globalThis, 'document', { get visibilityState() { return vis; } });
  try {
    const cs = await loadFresh('app/collection-store.js');
    cs.install(storage);
    await cs._debug.enableEncryptionCore('Passphrase-123!');
    await cs.lock();
    vis = 'hidden';
    const st = await cs.unlock('Passphrase-123!');
    assert.equal(st.mode, 'locked');
    assert.equal(cs.status().mode, 'locked');
    assert.equal(locks.held.some(h => h.name === 'mrtictoctalk:vault-unlocked'), false, 'one-tab lock must be released');
    assert.equal(released, 0, 'fail-closed #242 load guard must NOT be released when unlock ends locked');
  } finally { rDoc(); rGuard(); rLS(); rSW(); rLocks(); }
});

test('Lock screen inertness: collection-store marks siblings behind the lock screen inert and clears inert on unlock', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app/collection-store.js'), 'utf8');
  assert.match(src, /function syncInertBehindLock\(/);
  assert.match(src, /el\.inert = true/);
  assert.match(src, /el\.inert = false/);
  assert.match(src, /screen\.remove\(\);\s*syncInertBehindLock\(\)/);
});
