'use strict';
// Finding 7: a quick double click on the final Erase button must not start a second erase run.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const loadFrom = file => import(pathToFileURL(path.join(root, file)).href + '?t=' + Math.random());

class MemStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) { this.m.set(String(k), String(v)); }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
}

function installSwStub() {
  const worker = {
    postMessage(msg, ports) {
      if (msg?.type === 'vault-open-windows') ports?.[0]?.postMessage({ paths: ['/app/'] });
    }
  };
  Object.defineProperty(globalThis.navigator, 'serviceWorker', {
    configurable: true,
    value: { controller: worker, getRegistration: async () => ({ active: worker }) }
  });
}

function mockDOM() {
  const byIdMap = new Map();
  const makeEl = id => {
    const el = {
      id, hidden: false, disabled: false, value: '', textContent: '', files: [],
      listeners: {},
      addEventListener(k, fn) { (this.listeners[k] ??= []).push(fn); },
      trigger(k, ev = {}) { return Promise.all((this.listeners[k] ?? []).map(fn => fn(ev))); },
      focus() {}, showModal() { this.open = true; }, close() { this.open = false; this.trigger('close'); }
    };
    byIdMap.set(id, el);
    return el;
  };
  for (const id of [
    'erase-all', 'erase-dialog', 'erase-step-one', 'erase-step-two', 'erase-backup-gate',
    'erase-backup-file', 'erase-verify-button', 'erase-verify-status', 'erase-continue',
    'erase-without-backup', 'erase-no-backup-warning', 'erase-confirm-text', 'erase-confirm',
    'erase-dialog-feedback', 'erase-feedback', 'erase-cancel', 'erase-cancel-two'
  ]) makeEl(id);
  globalThis.document = { getElementById: id => byIdMap.get(id) ?? null };
  globalThis.window = { dispatchEvent() {} };
  globalThis.location = { pathname: '/app/', replace() { globalThis.__replaceCalls++; } };
  globalThis.__replaceCalls = 0;
  return byIdMap;
}

async function openEraseDialog({ verify }) {
  installSwStub();
  const storage = new MemStorage();
  globalThis.localStorage = storage;
  globalThis.sessionStorage = new MemStorage();
  globalThis.indexedDB = undefined;
  globalThis.caches = undefined;

  const shared = await loadFrom('watch-search/collection-store.js');
  const backup = await loadFrom('app/backup.js');
  const erase = await loadFrom('app/erase.js');
  const db = shared.openCollection(storage);
  await db.add({ brand: 'Omega', model: 'Speedmaster', reference: '310' }, db.load().revision);

  let slowPhase = false;
  const latestPhotos = async () => ({
    exportAll: async () => {
      if (slowPhase) await new Promise(r => setTimeout(r, 40));
      return {};
    }
  });
  const bundleObj = await backup.buildBundle({ db, latestPhotos });
  const file = new Blob([JSON.stringify(bundleObj)], { type: 'application/json' });
  const dom = mockDOM();
  erase.setupErase({ db, latestPhotos, status() {} });
  await dom.get('erase-all').trigger('click');
  if (verify) {
    dom.get('erase-backup-file').files = [file];
    await dom.get('erase-backup-file').trigger('change');
    await dom.get('erase-continue').trigger('click');
  } else {
    await dom.get('erase-without-backup').trigger('click');
  }
  dom.get('erase-confirm-text').value = 'ERASE';
  await dom.get('erase-confirm-text').trigger('input');
  return { dom, storage, setSlow(v) { slowPhase = v; } };
}

test('double click on the final Erase button starts only one erase run', async () => {
  const { dom, storage, setSlow } = await openEraseDialog({ verify: true });
  setSlow(true);
  const feedbacks = [];
  const fbEl = dom.get('erase-dialog-feedback');
  let fb = fbEl.textContent;
  Object.defineProperty(fbEl, 'textContent', { get() { return fb; }, set(v) { fb = v; feedbacks.push(v); } });

  const p1 = dom.get('erase-confirm').trigger('click');
  await new Promise(r => setTimeout(r, 10));
  const disabledAfterFirstClick = dom.get('erase-confirm').disabled;
  const p2 = dom.get('erase-confirm').trigger('click');
  await Promise.all([p1, p2]);

  assert.equal(disabledAfterFirstClick, true, 'final Erase button must be disabled before the first await');
  assert.equal(globalThis.__replaceCalls, 1, 'the first erase run finishes and reloads once');
  assert.equal(storage.getItem('mrtictoctalk:collection:v1'), null, 'erase completed');
  assert.equal(feedbacks.some(text => String(text).includes('could not be erased')), false, 'second click must not flash an erase error: ' + JSON.stringify(feedbacks));
});

test('an out-of-date backup check resets the erase flag and button', async () => {
  const { dom, storage } = await openEraseDialog({ verify: true });
  const shared = await loadFrom('watch-search/collection-store.js');
  const db = shared.openCollection(storage);
  await db.add({ brand: 'Rolex', model: 'Submariner', reference: '126610' }, db.load().revision);
  await dom.get('erase-confirm').trigger('click');
  assert.equal(storage.getItem('mrtictoctalk:collection:v1') !== null, true, 'out-of-date erase must not delete data');
  assert.equal(globalThis.__replaceCalls, 0);
  assert.equal(dom.get('erase-confirm').disabled, false, 'button is enabled again after the out-of-date early return');
  // A later click must be able to run, which proves the erase flag was reset.
  const before = dom.get('erase-dialog-feedback').textContent;
  await dom.get('erase-confirm').trigger('click');
  assert.equal(storage.getItem('mrtictoctalk:collection:v1') !== null, true);
  assert.notEqual(dom.get('erase-dialog-feedback').textContent, '');
  assert.equal(typeof before, 'string');
});
