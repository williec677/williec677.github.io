'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const appSource = fs.readFileSync(path.join(root, 'app/app.js'), 'utf8');

function extractSlice(startMarker, endMarker) {
  const start = appSource.indexOf(startMarker);
  assert.notEqual(start, -1, 'missing start marker: ' + startMarker);
  const end = appSource.indexOf(endMarker, start);
  assert.notEqual(end, -1, 'missing end marker: ' + endMarker);
  return appSource.slice(start, end);
}

function makeHarness({ locked = false } = {}) {
  const photoBlock = extractSlice('const collectionPhotoQueue = [];', 'function ownedCard(');
  const syncBlock = extractSlice('const collectionCards = new Map();', 'function clearPrivateVaultDom(') +
    '\n' + extractSlice('function collectionCardSignature(', 'function renderCollection(');

  function createNode(tag, cls = '') {
    const node = {
      tag,
      className: cls,
      children: [],
      parent: null,
      get isConnected() {
        let cur = this;
        while (cur.parent) cur = cur.parent;
        return cur === rootList;
      },
      get childElementCount() { return this.children.length; },
      append(...items) {
        for (const item of items) {
          if (item.parent) item.parent.children = item.parent.children.filter(c => c !== item);
          item.parent = this;
          this.children.push(item);
        }
      },
      replaceChildren(...items) {
        for (const old of this.children) old.parent = null;
        this.children = [];
        this.append(...items);
      },
      remove() {
        if (!this.parent) return;
        this.parent.children = this.parent.children.filter(c => c !== this);
        this.parent = null;
      },
      querySelector(sel) {
        if (sel === '.watch-photo') return this._photoSlot ?? null;
        return null;
      }
    };
    return node;
  }

  const rootList = createNode('ul', 'watches');
  const timers = new Map();
  let nextTimerId = 1;
  let isLockedFlag = locked;
  const photoCalls = [];

  const sandbox = {
    performance: { now: () => 0 },
    window: { addEventListener: () => {} },
    setTimeout(fn) {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    byId: id => id === 'watches' ? rootList : null,
    isLocked: () => isLockedFlag,
    selecting: false,
    selection: new Set(),
    photos: null,
    wrist: null,
    wristRevision: 0,
    state: { watches: [] },
    photoOf(watch) {
      photoCalls.push(watch.id);
      const fig = createNode('figure', 'watch-photo-hydrated');
      fig.watchId = watch.id;
      return fig;
    },
    ownedCard(entry) {
      const li = createNode('li', 'card');
      li.watchId = entry.watch.id;
      const slot = createNode('span', 'watch-photo');
      li._photoSlot = slot;
      li.append(slot);
      sandbox.queueCollectionPhoto(slot, entry.watch);
      return li;
    },
  };

  vm.runInNewContext(photoBlock + '\n' + syncBlock + '\n' +
    'this.__exports = { syncCollectionCards, pumpCollectionPhotos, kickCollectionPhotos, clearCollectionCardCache, collectionPhotoQueue, collectionCards, setShardsReady(v){ allPhotoShardsReady = v; }, setPrivateHidden(v){ privateDomCleared = v; } };',
    sandbox);

  function flushTimers(maxSteps = 50) {
    let steps = 0;
    while (timers.size && steps < maxSteps) {
      const [id, fn] = timers.entries().next().value;
      timers.delete(id);
      fn();
      steps++;
    }
  }

  return {
    rootList,
    photoCalls,
    timers,
    flushTimers,
    setLocked(v) { isLockedFlag = v; },
    setWatches(watches) { sandbox.state = { watches }; },
    ...sandbox.__exports,
  };
}

test('filtering Collection while photos are queued does not leave reattached cached cards permanently blank', () => {
  const h = makeHarness();
  const watches = [
    { id: 'w1', brand: 'Rolex', model: 'Submariner', reference: '124060' },
    { id: 'w2', brand: 'Omega', model: 'Speedmaster', reference: '310.30.42.50.01.001' },
    { id: 'w3', brand: 'Seiko', model: 'Alpinist', reference: 'SPB121' },
    { id: 'w4', brand: 'Tudor', model: 'Black Bay', reference: 'M7941A1A0NU' },
  ];
  const entries = watches.map(watch => ({ watch, cents: 100000, label: 'Owner Purchase Price' }));
  h.setWatches(watches);

  // Initial render queues all 4 photo slots before photo shards finish loading.
  h.syncCollectionCards(h.rootList, entries);
  assert.equal(h.rootList.children.length, 4);
  assert.equal(h.collectionPhotoQueue.length, 4);

  // User filters to only w1 BEFORE photo shards are ready -> w2, w3, w4 are detached but stay in collectionCards cache.
  h.syncCollectionCards(h.rootList, [entries[0]]);
  assert.equal(h.rootList.children.length, 1);

  // Photo shards finish loading and pump drains the queue: w1 hydrates, detached w2/w3/w4 are skipped.
  h.setShardsReady(true);
  h.kickCollectionPhotos();
  h.flushTimers();
  assert.deepEqual(h.photoCalls, ['w1']);
  assert.equal(h.collectionCards.get('w1').photoSlot.children.length, 1);
  assert.equal(h.collectionCards.get('w2').photoSlot.children.length, 0);

  // User clears the filter -> cached w2, w3, w4 reattach and must be re-queued & hydrated (w1 must not re-hydrate).
  h.syncCollectionCards(h.rootList, entries);
  assert.equal(h.rootList.children.length, 4);
  h.flushTimers();
  assert.deepEqual(h.photoCalls, ['w1', 'w2', 'w3', 'w4']);
  for (const w of watches) {
    const slot = h.collectionCards.get(w.id).photoSlot;
    assert.equal(slot.children.length, 1, 'card ' + w.id + ' photo must be hydrated');
    assert.equal(slot.children[0].watchId, w.id);
  }

  // Re-running syncCollectionCards again must not duplicate or re-hydrate already hydrated cards.
  h.syncCollectionCards(h.rootList, entries);
  h.flushTimers();
  assert.deepEqual(h.photoCalls, ['w1', 'w2', 'w3', 'w4']);
});

test('pumpCollectionPhotos and clearCollectionCardCache render zero photos when Vault is locked or erased', () => {
  const h = makeHarness();
  const watches = [
    { id: 'w1', brand: 'Rolex', model: 'Submariner', reference: '124060' },
    { id: 'w2', brand: 'Omega', model: 'Speedmaster', reference: '310.30.42.50.01.001' },
  ];
  const entries = watches.map(watch => ({ watch, cents: 100000, label: 'Owner Purchase Price' }));
  h.setWatches(watches);
  h.syncCollectionCards(h.rootList, entries);
  assert.equal(h.collectionPhotoQueue.length, 2);

  // Lock the Vault before shards finish loading.
  h.setLocked(true);
  h.setShardsReady(true);
  h.pumpCollectionPhotos();
  assert.equal(h.photoCalls.length, 0);
  assert.equal(h.collectionPhotoQueue.length, 0);

  // Unlock, re-queue, then clearCollectionCardCache (simulating lock/erase) cancels pending timers and empties queue.
  h.setLocked(false);
  h.syncCollectionCards(h.rootList, entries);
  assert.ok(h.timers.size > 0);
  h.clearCollectionCardCache();
  assert.equal(h.collectionPhotoQueue.length, 0);
  assert.equal(h.timers.size, 0);
  h.flushTimers();
  assert.equal(h.photoCalls.length, 0);
});
