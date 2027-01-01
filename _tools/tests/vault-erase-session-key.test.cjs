const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = path.resolve(__dirname, '..', '..');
const load = rel => import(pathToFileURL(path.join(ROOT, rel)).href);

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get length() { return data.size; },
    key(i) { return [...data.keys()][i] ?? null; },
    getItem(k) { return data.has(String(k)) ? data.get(String(k)) : null; },
    setItem(k, v) { data.set(String(k), String(v)); },
    removeItem(k) { data.delete(String(k)); },
    clear() { data.clear(); },
  };
}

test('Erase All removes every session key even when sessionStorage.clear throws after the storage module loads', async () => {
  const session = memoryStorage({ 'mtt:calculator:collector-vault': 'price', other: 'x' });
  // Simulate the browser state after app/collection-store.js has loaded and sessionStorage.clear() throws.
  session.clear = () => { throw new TypeError('Illegal invocation'); };
  const env = {
    localStorage: memoryStorage({ 'mrtictoctalk:collection:v1': '{}' }),
    sessionStorage: session,
    indexedDB: { databases: async () => [], deleteDatabase() { const r = {}; queueMicrotask(() => r.onsuccess?.()); return r; } },
    caches: { keys: async () => [], delete: async () => true },
    navigator: {},
  };
  const { permanentlyEraseAllData } = await load('app/erase.js');
  const report = await permanentlyEraseAllData(env);
  assert.equal(session.length, 0, 'no session key remains');
  assert.deepEqual(report.sessionStorage, [], JSON.stringify(report));
  assert.ok(!report.remaining.some(k => String(k).startsWith('sessionStorage')), JSON.stringify(report.remaining));
});
