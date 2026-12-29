'use strict';
const {setTimeout} = require('node:timers');
// Minimal in-memory IndexedDB for the Vault photo store. One shared class, like a real browser, and each
// opened database carries its own records so prototype patches stay consistent across tests.
class FakePhotoStore {
  constructor(db, tx) { this.name = 'photos'; this.transaction = tx; this.db = db; }
  getAll() {
    const request = {};
    this.transaction.ops.push(() => { request.result = [...this.db.records.values()]; request.onsuccess?.(); });
    this.transaction.schedule();
    return request;
  }
  count() {
    const request = {};
    this.transaction.ops.push(() => request.onsuccess?.());
    return request;
  }
  put(record) { const db = this.db; this.transaction.ops.push(() => { db.records.set(record.id, record); }); this.transaction.schedule(); return {}; }
  delete(id) { const db = this.db; this.transaction.ops.push(() => { db.records.delete(id); }); this.transaction.schedule(); return {}; }
  clear() { const db = this.db; this.transaction.ops.push(() => { db.records.clear(); }); this.transaction.schedule(); return {}; }
}
class FakePhotoTx {
  constructor(db, mode) { this.db = db; this.mode = mode; this.ops = []; this.scheduled = false; }
  objectStore() { return new FakePhotoStore(this.db, this); }
  schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      const records = this.db.records;
      const snapshot = new Map(records);
      try {
        if (this.mode === 'readwrite') {
          this.db.state.writeCount++;
          if (this.db.state.failWrites > 0) { this.db.state.failWrites--; this.error = new Error('QuotaExceededError'); throw this.error; }
        }
        const run = () => {
          for (const op of this.ops.splice(0)) op();
          if (this.ops.length) setTimeout(run, 0);
          else this.oncomplete?.();
        };
        run();
      } catch (error) {
        records.clear(); for (const [k, v] of snapshot) records.set(k, v);
        this.error = error;
        this.onerror?.();
        this.onabort?.();
      }
    }, 0);
  }
}
function installFakeIndexedDB({ photos = [] } = {}) {
  const records = new Map(photos.map(p => [p.id, p]));
  const state = { failWrites: 0, writeCount: 0 };
  const db = { name: 'mrtictoctalk-vault-photos', records, state,
    transaction: (store, mode) => new FakePhotoTx(db, mode), close() {},
    createObjectStore() { return new FakePhotoStore(db, new FakePhotoTx(db, 'readwrite')); } };
  globalThis.IDBObjectStore = FakePhotoStore;
  globalThis.indexedDB = {
    open() {
      const request = { result: db };
      setTimeout(() => { request.onupgradeneeded?.(); request.onsuccess?.(); }, 0);
      return request;
    }
  };
  return { records, state };
}

const photo = id => ({ id, full: new Blob(['full-' + id]), thumb: new Blob(['thumb-' + id]), width: 4, height: 3, added: '2026-12-01' });

module.exports = {installFakeIndexedDB, photo};
