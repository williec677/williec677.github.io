'use strict';
// Priority Zero Vault Security & Recovery regression suite (Dec 26, 2026 Audit 2):
// - Section 5: Archived Watch Restoration (all 8 required tests + individual record verification failure)
// - P0.02: Encrypted Full Vault Backup button physically ABOVE all unencrypted export options
// - Section 6 (App side): Rolex "Coke" nickname (16760 & 16710, no 1675) + all 19 additional nicknames
// - Section 18: Interrupted import rollback with archives, SW v53 upgrade cache cleanup, multi-tab sync, permanent deletion
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL, fileURLToPath } = require('node:url');

const root = path.join(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const json = file => JSON.parse(read(file));
const load = file => import(pathToFileURL(path.join(root, file)).href);

class MemoryStorage {
  constructor() { this.m = new Map(); this.failOn = null; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(String(k)) ? this.m.get(String(k)) : null; }
  setItem(k, v) {
    if (this.failOn && this.failOn(String(k), String(v))) throw new Error('QuotaExceededError');
    this.m.set(String(k), String(v));
  }
  removeItem(k) { this.m.delete(String(k)); }
  clear() { this.m.clear(); }
}

globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const JPEG_DATA_URL = 'data:image/jpeg;base64,' + Buffer.from(JPEG_BYTES).toString('base64');

function installMockCanvasDocument() {
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toBlob: cb => cb(new Blob([JPEG_BYTES], { type: 'image/jpeg' }))
    })
  };
}
installMockCanvasDocument();

const PREFS = 'mrtictoctalk:app-prefs:v1';
const PASS = 'correct horse battery staple';

function installJournalIndexedDB() {
  const databases = new Map();
  globalThis.indexedDB = {
    open(name) {
      const request = {};
      setTimeout(() => {
        let db = databases.get(name);
        const fresh = !db;
        if (!db) { db = { stores: new Map() }; databases.set(name, db); }
        request.result = {
          objectStoreNames: { contains: n => db.stores.has(n) },
          createObjectStore(n) { db.stores.set(n, new Map()); },
          close() {},
          transaction(n) {
            const map = db.stores.get(n);
            const tx = {};
            tx.objectStore = () => ({
              put(value, key) { map.set(key, value); },
              get(key) { return { result: map.get(key) }; },
              delete(key) { map.delete(key); }
            });
            setTimeout(() => tx.oncomplete?.(), 1);
            return tx;
          }
        };
        if (fresh) request.onupgradeneeded?.();
        request.onsuccess?.();
      }, 0);
      return request;
    },
    deleteDatabase(name) {
      const req = {};
      setTimeout(() => { databases.delete(name); req.onsuccess?.(); }, 0);
      return req;
    }
  };
  return databases;
}

async function fixture() {
  installMockCanvasDocument();
  installJournalIndexedDB();
  const storage = new MemoryStorage();
  globalThis.localStorage = storage;
  const shared = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const organize = await load('app/vault-organize.mjs');
  const cryptoMod = await load('app/crypto.mjs');
  const db = shared.openCollection(storage);
  const photos = { out: {} };
  const latestPhotos = async () => ({
    exportAll: async () => ({ ...photos.out }),
    set: async (id, rec) => {
      if (rec?.full && typeof rec.full.arrayBuffer === 'function') {
        const bytes = new Uint8Array(await rec.full.arrayBuffer());
        photos.out[id] = 'data:image/jpeg;base64,' + Buffer.from(bytes).toString('base64');
      } else {
        photos.out[id] = JPEG_DATA_URL;
      }
    },
    remove: async id => { delete photos.out[id]; }
  });
  return { storage, db, backup, organize, cryptoMod, shared, latestPhotos, photos };
}

async function addWatch(ctx, item, vault) {
  let state = await ctx.db.add(item, ctx.db.load().revision);
  const watch = state.watches[state.watches.length - 1];
  if (vault) state = await ctx.db.update(ctx.shared.vaultEdit(vault, watch), state.revision);
  return ctx.db.load().watches.find(w => w.id === watch.id);
}

function setArchive(ctx, map) {
  const cur = JSON.parse(ctx.storage.getItem(PREFS) || '{}');
  cur.archived = map;
  ctx.storage.setItem(PREFS, JSON.stringify(cur));
}

function getArchive(ctx) {
  return ctx.organize.readArchive(JSON.parse(ctx.storage.getItem(PREFS) || '{}'));
}

async function runVerifiedImport(ctx, bundle) {
  const before = await ctx.backup.buildBundle({ db: ctx.db, latestPhotos: ctx.latestPhotos });
  const mode = ctx.backup.vaultIsEmpty(before) ? 'empty' : 'merge';
  let verified = null;
  await ctx.backup.stagedImport(
    ctx.latestPhotos,
    () => ctx.backup.importBundle(bundle, { db: ctx.db, latestPhotos: ctx.latestPhotos }),
    async restoredCounts => {
      const after = await ctx.backup.buildBundle({ db: ctx.db, latestPhotos: ctx.latestPhotos });
      const expected = mode === 'merge' ? ctx.backup.expectedMergedCounts(before, bundle) : (bundle.counts ?? ctx.backup.countBundle(bundle));
      const counts = ctx.backup.compareCounts(expected, restoredCounts);
      const records = ctx.backup.verifyRecords({ bundle, before, after, mode });
      verified = {
        ...counts,
        mode,
        records,
        archiveSummary: records.archiveSummary,
        status: counts.status === 'PASS' && records.status === 'PASS' ? 'PASS' : 'MISMATCH'
      };
      return verified;
    }
  );
  return { before, verified, after: await ctx.backup.buildBundle({ db: ctx.db, latestPhotos: ctx.latestPhotos }) };
}

// =========================================================================
// SECTION 5: ARCHIVED WATCH RESTORATION (ALL 8 REQUIRED TESTS + TAMPER CHECK)
// =========================================================================

test('Section 5 (1/8): import archived watch into an empty Vault preserves archive reason and date', async () => {
  const src = await fixture();
  const w1 = await addWatch(src, { brand: 'Rolex', model: 'GMT-Master II', reference: '16710', purchase: 1100000, estimate: 1350000 });
  setArchive(src, { [w1.id]: { reason: 'sold', archived_on: '2026-06-15' } });
  const bundle = await src.backup.buildBundle({ db: src.db, latestPhotos: src.latestPhotos });

  const dst = await fixture();
  const { verified } = await runVerifiedImport(dst, bundle);
  assert.equal(verified.status, 'PASS');
  assert.equal(verified.mode, 'empty');
  assert.deepEqual(getArchive(dst), { [w1.id]: { reason: 'sold', archived_on: '2026-06-15' } });
  assert.equal(verified.archiveSummary.archivedImported, 1);
  assert.equal(verified.archiveSummary.archivedPreserved, 0);
  assert.equal(verified.archiveSummary.archivedTotal, 1);
  assert.equal(verified.archiveSummary.archiveConflicts.length, 0);
});

test('Section 5 (2/8): import archived watch into a Vault with active watches keeps active watches active and incoming watch archived', async () => {
  const src = await fixture();
  const archivedIncoming = await addWatch(src, { brand: 'Omega', model: 'Speedmaster', reference: '310.30.42.50.01.001', purchase: 600000, estimate: 650000 });
  setArchive(src, { [archivedIncoming.id]: { reason: 'traded', archived_on: '2026-08-01' } });
  const bundle = await src.backup.buildBundle({ db: src.db, latestPhotos: src.latestPhotos });

  const dst = await fixture();
  const activeExisting = await addWatch(dst, { brand: 'Rolex', model: 'Sea-Dweller', reference: '126600', purchase: 1300000, estimate: 1450000 });

  const { verified, after } = await runVerifiedImport(dst, bundle);
  assert.equal(verified.status, 'PASS');
  assert.equal(verified.mode, 'merge');
  assert.deepEqual(getArchive(dst), { [archivedIncoming.id]: { reason: 'traded', archived_on: '2026-08-01' } });
  assert.equal(after.counts.watch_records, 2);
  assert.equal(after.counts.active_watches, 1);
  assert.equal(after.counts.archived_watches, 1);
  assert.equal(after.collection.watches.some(w => w.id === activeExisting.id), true);
});

test('Section 5 (3/8): import archived watch into a Vault that already has OTHER archived watches preserves BOTH archive records', async () => {
  const src = await fixture();
  const incomingArchived = await addWatch(src, { brand: 'Tudor', model: 'Black Bay 58', reference: 'M79030N-0001', purchase: 380000, estimate: 360000 });
  setArchive(src, { [incomingArchived.id]: { reason: 'gifted', archived_on: '2026-09-10' } });
  const bundle = await src.backup.buildBundle({ db: src.db, latestPhotos: src.latestPhotos });

  const dst = await fixture();
  const existingArchived = await addWatch(dst, { brand: 'Grand Seiko', model: 'Elegance GMT', reference: 'SBGM221', purchase: 460000, estimate: 430000 });
  setArchive(dst, { [existingArchived.id]: { reason: 'sold', archived_on: '2026-05-20' } });

  const { verified, after } = await runVerifiedImport(dst, bundle);
  assert.equal(verified.status, 'PASS');
  assert.deepEqual(getArchive(dst), {
    [existingArchived.id]: { reason: 'sold', archived_on: '2026-05-20' },
    [incomingArchived.id]: { reason: 'gifted', archived_on: '2026-09-10' }
  });
  assert.equal(verified.archiveSummary.archivedImported, 1);
  assert.equal(verified.archiveSummary.archivedPreserved, 1);
  assert.equal(verified.archiveSummary.archivedTotal, 2);
  assert.equal(verified.archiveSummary.archiveConflicts.length, 0);
  assert.equal(after.counts.archived_watches, 2);
  assert.equal(after.counts.active_watches, 0);
});

test('Section 5 (4/8): conflicting archive classifications resolve deterministically by newer date and record conflict in migration report', async () => {
  const src = await fixture();
  const sharedWatch = await addWatch(src, { brand: 'Rolex', model: 'Submariner', reference: '124060', purchase: 910000, estimate: 1050000 });
  setArchive(src, { [sharedWatch.id]: { reason: 'traded', archived_on: '2026-10-15' } });
  const bundle = await src.backup.buildBundle({ db: src.db, latestPhotos: src.latestPhotos });

  // Seed destination with the SAME watch ID archived earlier with a different reason
  const dst = await fixture();
  await dst.backup.importBundle({
    ...bundle,
    prefs: { archived: { [sharedWatch.id]: { reason: 'sold', archived_on: '2026-03-01' } } }
  }, { db: dst.db, latestPhotos: dst.latestPhotos });

  const { verified } = await runVerifiedImport(dst, bundle);
  assert.equal(verified.status, 'PASS');
  // Incoming 2026-10-15 is newer than existing 2026-03-01 -> incoming wins and conflict is recorded
  assert.deepEqual(getArchive(dst), { [sharedWatch.id]: { reason: 'traded', archived_on: '2026-10-15' } });
  assert.equal(verified.archiveSummary.archiveConflicts.length, 1);
  const conflict = verified.archiveSummary.archiveConflicts[0];
  assert.equal(conflict.id, sharedWatch.id);
  assert.equal(conflict.resolution, 'incoming');
  assert.match(read('app/backup.js'), /When both decisions have timestamps, the newer decision wins\./);
  assert.deepEqual(conflict.existing, { reason: 'sold', archived_on: '2026-03-01' });
  assert.deepEqual(conflict.incoming, { reason: 'traded', archived_on: '2026-10-15' });
});

test('Section 5 (5/8): encrypted Full Vault bundle (.cvault) restore preserves existing and incoming archived watches', async () => {
  const src = await fixture();
  const wEnc = await addWatch(src, { brand: 'TAG Heuer', model: 'Carrera', reference: 'CBN2011', purchase: 520000, estimate: 490000 });
  setArchive(src, { [wEnc.id]: { reason: 'sold', archived_on: '2026-11-02' } });
  const rawBundle = await src.backup.buildBundle({ db: src.db, latestPhotos: src.latestPhotos });
  const encrypted = await src.cryptoMod.encryptBackup(JSON.stringify(rawBundle), PASS);

  const dst = await fixture();
  const wExisting = await addWatch(dst, { brand: 'Hamilton', model: 'Khaki Field', reference: 'H69439931', purchase: 55000, estimate: 45000 });
  setArchive(dst, { [wExisting.id]: { reason: 'gifted', archived_on: '2026-04-12' } });

  const decrypted = dst.backup.readBundle(await dst.cryptoMod.decryptBackup(encrypted, PASS));
  const { verified } = await runVerifiedImport(dst, decrypted);
  assert.equal(verified.status, 'PASS');
  assert.deepEqual(getArchive(dst), {
    [wExisting.id]: { reason: 'gifted', archived_on: '2026-04-12' },
    [wEnc.id]: { reason: 'sold', archived_on: '2026-11-02' }
  });
});

test('Section 5 (6/8): repeating the exact same import twice is idempotent with zero duplicates or conflicts', async () => {
  const src = await fixture();
  const w1 = await addWatch(src, { brand: 'Rolex', model: 'Datejust 36', reference: '126234', purchase: 880000, estimate: 950000 });
  const w2 = await addWatch(src, { brand: 'Rolex', model: 'Oyster Perpetual 41', reference: '124300', purchase: 640000, estimate: 700000 });
  setArchive(src, { [w1.id]: { reason: 'sold', archived_on: '2026-07-07' } });
  const bundle = await src.backup.buildBundle({ db: src.db, latestPhotos: src.latestPhotos });

  const dst = await fixture();
  const first = await runVerifiedImport(dst, bundle);
  const second = await runVerifiedImport(dst, bundle);
  assert.equal(first.verified.status, 'PASS');
  assert.equal(second.verified.status, 'PASS');
  assert.equal(second.after.counts.watch_records, 2);
  assert.equal(second.after.counts.active_watches, 1);
  assert.equal(second.after.counts.archived_watches, 1);
  assert.equal(second.verified.archiveSummary.archiveConflicts.length, 0);
  assert.deepEqual(getArchive(dst), { [w1.id]: { reason: 'sold', archived_on: '2026-07-07' } });
  assert.equal(second.after.collection.watches.some(w => w.id === w2.id), true);
});

test('Section 5 (7/8): owner photos and service history remain attached to archived watches after import/restore', async () => {
  const src = await fixture();
  const wArch = await addWatch(
    src,
    { brand: 'Rolex', model: 'GMT-Master II', reference: '16760', purchase: 1200000, estimate: 1400000 },
    { services: [{ date: '2025-11-01', description: 'Rolex Service Center full overhaul and gaskets', cost: 85000 }] }
  );
  src.photos.out[wArch.id] = JPEG_DATA_URL;
  setArchive(src, { [wArch.id]: { reason: 'traded', archived_on: '2026-12-01' } });
  const bundle = await src.backup.buildBundle({ db: src.db, latestPhotos: src.latestPhotos });

  const dst = await fixture();
  const { verified, after } = await runVerifiedImport(dst, bundle);
  assert.equal(verified.status, 'PASS');
  const restoredWatch = after.collection.watches.find(w => w.id === wArch.id);
  assert.ok(restoredWatch, 'archived watch restored');
  assert.equal(restoredWatch.vault.services.length, 1);
  assert.equal(restoredWatch.vault.services[0].description, 'Rolex Service Center full overhaul and gaskets');
  assert.equal(after.collection.vault_photos.photos[wArch.id], JPEG_DATA_URL);
  assert.deepEqual(getArchive(dst)[wArch.id], { reason: 'traded', archived_on: '2026-12-01' });
});

test('Section 5 (8/8): archived watches are excluded from active collection totals and wiped archive fails verification', async () => {
  const src = await fixture();
  const wActive = await addWatch(src, { brand: 'Rolex', model: 'Yacht-Master 40', reference: '126621', purchase: 1500000, estimate: 1600000 });
  const wArchived = await addWatch(src, { brand: 'Rolex', model: 'GMT-Master II', reference: '16710', purchase: 1000000, estimate: 1300000 });
  setArchive(src, { [wArchived.id]: { reason: 'sold', archived_on: '2026-09-01' } });
  const bundle = await src.backup.buildBundle({ db: src.db, latestPhotos: src.latestPhotos });

  const dst = await fixture();
  const { before, verified, after } = await runVerifiedImport(dst, bundle);
  assert.equal(verified.status, 'PASS');
  assert.equal(after.counts.watch_records, 2);
  assert.equal(after.counts.active_watches, 1);
  assert.equal(after.counts.archived_watches, 1);
  // Active totals MUST exclude the archived 16710 (purchase 1,000,000, estimate 1,300,000)
  assert.equal(after.counts.active_purchase_total_cents, 1500000);
  assert.equal(after.counts.active_valuation_total_cents, 1600000);
  assert.equal(after.collection.watches.some(w => w.id === wActive.id), true);

  // Tamper check: wiping the archived record MUST cause verifyRecords to FAIL (never silently PASS!)
  const tampered = structuredClone(after);
  tampered.prefs.archived = {};
  const check = dst.backup.verifyRecords({ bundle, before, after: tampered, mode: 'empty' });
  assert.equal(check.status, 'MISMATCH');
  const archRow = check.rows.find(r => r.key === 'archived_records');
  assert.equal(archRow.status, 'MISMATCH');
  assert.ok(archRow.issues >= 1);
});

// =========================================================================
// P0.02: ENCRYPTED FULL VAULT BACKUP BUTTON PHYSICALLY ABOVE UNENCRYPTED EXPORTS
// =========================================================================

test('P0.02: recommended encrypted Full Vault backup button is physically above all unencrypted export options in DOM order', async () => {
  const html = read('app/index.html');
  const anchorPos = html.indexOf('id="recommended-backup-anchor"');
  assert.ok(anchorPos > 0, 'recommended-backup-anchor exists in app/index.html');
  for (const unencryptedId of ['unencrypted-export-warning', 'export-json', 'export-csv', 'export-wishlist', 'recovery']) {
    const pos = html.indexOf('id="' + unencryptedId + '"');
    assert.ok(pos > anchorPos, 'recommended-backup-anchor appears before #' + unencryptedId);
  }

  // Build a lightweight DOM tree to verify live DOM order after setupBundleTools() mounts
  class El {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.id = '';
      this.className = '';
      this.textContent = '';
      this.children = [];
      this.parent = null;
      this.attrs = {};
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    append(...nodes) {
      for (const n of nodes) {
        if (n instanceof El) { n.parent = this; this.children.push(n); }
      }
    }
    replaceWith(node) {
      const idx = this.parent.children.indexOf(this);
      node.parent = this.parent;
      this.parent.children.splice(idx, 1, node);
      this.parent = null;
    }
    before(node) {
      const idx = this.parent.children.indexOf(this);
      node.parent = this.parent;
      this.parent.children.splice(idx, 0, node);
    }
    after(node) {
      const idx = this.parent.children.indexOf(this);
      node.parent = this.parent;
      this.parent.children.splice(idx + 1, 0, node);
    }
    addEventListener() {}
  }
  const surface = new El('div');
  const ids = ['recommended-backup-anchor', 'unencrypted-export-warning', 'export-json', 'export-csv', 'export-wishlist', 'recovery', 'backup-feedback'];
  for (const id of ids) {
    const el = new El(id.startsWith('export-') || id === 'recovery' ? 'button' : 'div');
    el.id = id;
    surface.append(el);
  }
  const flatten = node => [node, ...node.children.flatMap(flatten)];
  globalThis.document = {
    createElement: tag => new El(tag),
    getElementById: id => flatten(surface).find(el => el.id === id) ?? null
  };
  const backup = await load('app/backup.js');
  backup.setupBundleTools({ db: null, latestPhotos: null, reload: () => {}, reloadWishlist: () => {} });

  const order = flatten(surface).filter(el => el.id).map(el => el.id);
  const encIdx = order.indexOf('export-encrypted');
  assert.ok(encIdx >= 0, '#export-encrypted mounted');
  for (const unencryptedId of ['export-bundle', 'export-json', 'export-csv', 'export-wishlist', 'recovery']) {
    const uIdx = order.indexOf(unencryptedId);
    assert.ok(uIdx > encIdx, '#export-encrypted (idx ' + encIdx + ') must precede #' + unencryptedId + ' (idx ' + uIdx + ')');
  }
  installMockCanvasDocument();
});

// =========================================================================
// SECTION 6 (APP SIDE): ROLEX "COKE" & ALL 19 ADDITIONAL NICKNAMES
// =========================================================================

test('Section 6: Rolex "Coke" confirms 16760 and relates generic 16710 (never 1675), with dynamic availability and all 19 additional nicknames verified', async () => {
  const { createFastLookup, createSplitSearch, decodeSearchShard } = await load('app/split-search.mjs');
  const rolexShard = json('watch-search/data/search-shards/rolex.json');
  const rolexRecords = decodeSearchShard(rolexShard, rolexShard.brand).records;
  const rawNicknames = json('watch-search/lookup/nicknames.json');
  const lookup = createFastLookup(rolexRecords, rawNicknames);

  // 1. Coke: MUST match 16760 (original Coke) and ONLY red/black bezel 16710 configs; NEVER 1675, Pepsi, all-black or unspecified 16710
  const coke = lookup.query('Coke');
  assert.ok(coke.nickname, 'Coke resolves as nickname');
  assert.equal(coke.nickname.available, true);
  assert.ok(!coke.nickname.references.includes('1675'), '1675 is GMT-Master, never GMT-Master II Coke');
  assert.deepEqual(coke.nickname.references, ['16760', '16710']);
  const cokeRefs = new Set(coke.watches.map(w => w.reference));
  assert.equal(cokeRefs.has('16760'), true, 'Coke matches 16760');
  assert.equal(cokeRefs.has('16710'), false, 'Coke does not falsely match generic 16710 without red/black bezel');
  assert.equal(cokeRefs.has('1675'), false, 'Coke does not match 1675');
  assert.deepEqual(coke.related.map(w => w.id), ['rolex-16710']);
  assert.match(coke.nickname.statusText, /Confirm the bezel/);

  // Explicit bezel discrimination for 16710 & 16760
  const syntheticGmt = [
    { id: 'r-16760', maker: 'Rolex', collection: 'GMT-Master II', model: 'GMT-Master II', reference: '16760', dial: 'Black', bezel: 'Bezel rotatable, 24-hour', bracelet: 'Oyster', metal: 'Oystersteel' },
    { id: 'r-16710-coke', maker: 'Rolex', collection: 'GMT-Master II', model: 'GMT-Master II', reference: '16710', dial: 'Black', bezel: 'Two-colour red and black aluminium insert', bracelet: 'Oyster', metal: 'Oystersteel' },
    { id: 'r-16710-pepsi', maker: 'Rolex', collection: 'GMT-Master II', model: 'GMT-Master II', reference: '16710', dial: 'Black', bezel: 'Two-colour blue and red Pepsi aluminium insert', bracelet: 'Oyster', metal: 'Oystersteel' },
    { id: 'r-16710-black', maker: 'Rolex', collection: 'GMT-Master II', model: 'GMT-Master II', reference: '16710', dial: 'Black', bezel: 'Black anodized aluminium 24-hour insert', bracelet: 'Oyster', metal: 'Oystersteel' },
    { id: 'r-1675', maker: 'Rolex', collection: 'GMT-Master', model: 'GMT-Master', reference: '1675', dial: 'Black', bezel: 'Blue and red 24-hour insert', bracelet: 'Oyster', metal: 'Oystersteel' }
  ];
  const syntheticLookup = createFastLookup(syntheticGmt, rawNicknames);
  const cokeFiltered = syntheticLookup.query('Coke');
  assert.deepEqual(cokeFiltered.related, []);
  assert.deepEqual(cokeFiltered.watches.map(w => w.id).sort(), ['r-16710-coke', 'r-16760']);

  // 2. All 19 additional nicknames resolve cleanly with dynamic availability
  const expectedAvailable = [
    ['Batman', ['126710BLNR']],
    ['Batgirl', ['126710BLNR']],
    ['Sprite', ['126720VTNR']],
    ['Bruce Wayne', ['126710GRNR']],
    ['Root Beer', ['126711CHNR']],
    ['Kermit', ['16610LV']],
    ['Starbucks', ['126610LV']],
    ['Hulk', ['116610LV']],
    ['Panda', ['126500LN']],
    ['Wimbledon', ['126334']],
    ['James Cameron', ['136660']],
    ['Polar', ['226570']],
    ['Fat Lady', ['16760']],
    ['Sophia Loren', ['16760']]
  ];
  for (const [name, mustIncludeRefs] of expectedAvailable) {
    const res = lookup.query(name);
    assert.ok(res.nickname, name + ' resolves as nickname');
    assert.equal(res.nickname.available, true, name + ' available in live Rolex catalogue');
    assert.ok(res.watches.length > 0, name + ' returns matches');
    for (const ref of mustIncludeRefs) {
      assert.ok(res.watches.some(w => w.reference === ref), name + ' includes ref ' + ref);
    }
    assert.match(res.nickname.statusText, /matching version/i, name + ' has dynamic available status');
  }

  // Batgirl specifically filters to Jubilee bracelet (Oyster 126710BLNR must NOT match Batgirl)
  const batgirl = lookup.query('Batgirl');
  assert.equal(batgirl.watches.length, 1, 'Batgirl matches only the Jubilee 126710BLNR');
  assert.ok(batgirl.watches.every(w => w.reference === '126710BLNR' && /jubilee/i.test(w.bracelet || '')), 'Batgirl matches Jubilee only');
  assert.ok(batgirl.watches.every(w => !/oyster/i.test(w.bracelet || '')), 'Oyster 126710BLNR does not match Batgirl');

  // John Mayer is the discontinued Daytona 116508 green dial, which nicknames.json marks listed: false.
  const expectedUnavailable = ['Pepsi', 'Cookie Monster', 'Smurf', 'Paul Newman', 'John Mayer'];
  const johnMayer = lookup.query('John Mayer');
  assert.deepEqual(johnMayer.nickname.references, ['116508'], 'John Mayer maps to the discontinued 116508 only');
  assert.equal(johnMayer.nickname.listed, false, 'John Mayer is listed: false in nicknames.json');
  for (const name of expectedUnavailable) {
    const res = lookup.query(name);
    assert.ok(res.nickname, name + ' resolves as nickname');
    assert.equal(res.nickname.available, false, name + ' dynamically unavailable when refs absent');
    assert.equal(res.watches.length, 0, name + ' returns 0 watches when absent');
    assert.match(res.nickname.statusText, /not currently listed/i, name + ' dynamic unavailable status');
  }

  // 3. Split search also routes Coke to Rolex shard and returns 16760 & 16710
  const base = pathToFileURL(path.join(root, 'app/split-search.mjs')).href;
  const localFetcher = async url => {
    const filePath = url.startsWith('file://') ? fileURLToPath(url) : path.join(root, new URL(url).pathname.replace(/^\//, ''));
    return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(filePath, 'utf8')) };
  };
  const split = createSplitSearch({ base, fetcher: localFetcher, nicknamesPromise: Promise.resolve(rawNicknames) });
  await new Promise(r => setTimeout(r, 10));
  const splitCoke = await split.search('Coke');
  assert.ok(splitCoke.match, 'split search answers Coke directly from Rolex shard');
  assert.deepEqual(splitCoke.match.watches.map(w => w.reference).sort(), ['16760']);
  assert.deepEqual(splitCoke.match.related.map(w => w.reference), ['16710']);
});

// =========================================================================
// SECTION 18: INTERRUPTED IMPORT ROLLBACK, SW v53 UPGRADE, MULTI-TAB, ERASE
// =========================================================================

test('Section 18: interrupted import rollback restores pre-import watches, photos and existing archive records intact', async () => {
  const ctx = await fixture();
  const w1 = await addWatch(ctx, { brand: 'Rolex', model: 'Explorer II', reference: '226570', purchase: 965000, estimate: 1050000 });
  ctx.photos.out[w1.id] = JPEG_DATA_URL;
  setArchive(ctx, { [w1.id]: { reason: 'sold', archived_on: '2026-08-20' } });

  await assert.rejects(
    ctx.backup.stagedImport(ctx.latestPhotos, async journal => {
      // Simulate the writes and their persisted ownership before failure.
      setArchive(ctx, {});
      delete ctx.photos.out[w1.id];
      journal.entries.push(
        { sequence: 1, kind: 'import', store: PREFS, operation: journal.operation,
          before: journal.keys[PREFS], after: ctx.storage.getItem(PREFS) },
        { sequence: 2, kind: 'photo', store: w1.id, operation: journal.operation,
          before: JPEG_DATA_URL, after: null });
      ctx.storage.setItem(ctx.backup.IMPORT_JOURNAL_KEY, JSON.stringify(journal));
      throw Error('Simulated mid-import storage error');
    }),
    /restored unchanged/i
  );

  assert.deepEqual(getArchive(ctx), { [w1.id]: { reason: 'sold', archived_on: '2026-08-20' } });
  assert.equal(ctx.photos.out[w1.id], JPEG_DATA_URL);
  assert.equal(ctx.db.load().watches.length, 1);
});

test('Section 18: SW v53 activate deletes v50, v51 and v52 shell and photo caches while keeping v53 caches', async () => {
  const swSource = read('app/sw.js');
  assert.match(swSource, /const VERSION = 53;/);
  const cacheNames = new Set([
    'mrtictoctalk-vault-app-shell-48',
    'mrtictoctalk-vault-app-shell-49',
    'mrtictoctalk-vault-app-shell-51',
    'mrtictoctalk-vault-app-shell-52',
    'mrtictoctalk-vault-app-photos-48',
    'mrtictoctalk-vault-app-photos-49',
    'mrtictoctalk-vault-app-photos-51',
    'mrtictoctalk-vault-app-photos-52',
    'mrtictoctalk-vault-app-shell-50',
    'mrtictoctalk-vault-app-photos-50',
    'mrtictoctalk-vault-app-shell-53',
    'mrtictoctalk-vault-app-photos-53',
    'unrelated-cache-1'
  ]);
  const listeners = {};
  const sandbox = {
    self: {
      location: { origin: 'https://mrtictoctalk.com' },
      addEventListener: (type, fn) => { listeners[type] = fn; },
      skipWaiting: async () => {},
      clients: { claim: async () => {} }
    },
    caches: {
      keys: async () => [...cacheNames],
      delete: async name => cacheNames.delete(name),
      open: async () => ({ addAll: async () => {}, match: async () => null, put: async () => {} })
    },
    URL,
    Response,
    Headers
  };
  vm.runInNewContext(swSource, sandbox);
  let waitPromise;
  listeners.activate({ waitUntil: p => { waitPromise = p; } });
  await waitPromise;
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-shell-48'), false, 'v48 shell deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-shell-49'), false, 'v49 shell deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-shell-51'), false, 'v51 shell deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-shell-52'), false, 'v52 shell deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-photos-48'), false, 'v48 photos deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-photos-49'), false, 'v49 photos deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-photos-51'), false, 'v51 photos deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-photos-52'), false, 'v52 photos deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-shell-50'), false, 'v50 shell deleted so cached v50 split-search.mjs is refreshed');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-photos-50'), false, 'v50 photos deleted');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-shell-53'), true, 'v53 shell preserved');
  assert.equal(cacheNames.has('mrtictoctalk-vault-app-photos-53'), true, 'v53 photos preserved');
  assert.equal(cacheNames.has('unrelated-cache-1'), true, 'unrelated cache untouched');
});

test('Section 18: multi-tab storage sync and permanent erase clear active watches, archives and recovery copies', async () => {
  const ctx = await fixture();
  const w1 = await addWatch(ctx, { brand: 'Rolex', model: 'Submariner', reference: '126610LV' });
  setArchive(ctx, { [w1.id]: { reason: 'sold', archived_on: '2026-10-01' } });
  assert.equal(Object.keys(getArchive(ctx)).length, 1);

  // Confirm app.js wires cross-tab storage event + BroadcastChannel sync
  const appSource = read('app/app.js');
  assert.match(appSource, /addEventListener\('storage'/);

  // Permanent erase clears both active watches and archived preferences
  const erase = await load('app/erase.js');
  const res = await erase.permanentlyEraseAllData({ localStorage: ctx.storage, caches: { keys: async () => [], delete: async () => true }, indexedDB: null });
  assert.equal(res.ok, true);
  assert.equal(ctx.db.load().watches.length, 0);
  assert.deepEqual(getArchive(ctx), {});
});

test('Mixed precision keeps local decisions across repeated merges regardless of the calendar date', async () => {
  const { mergePreferences } = await load('app/vault-organize.mjs');
  const active = { status: 'active', at: '2026-12-02T12:00:00.000Z' };
  const explicit = { archived: {}, archive_status_history: { watch: [active] } };
  for (const archived_on of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    const legacy = { archived: { watch: { reason: 'sold', archived_on } } };
    for (const [local, incoming, result] of [[explicit, legacy, 'active'], [legacy, explicit, 'archived']]) {
      let current = local;
      for (let pass = 0; pass < 3; pass++) {
        const { prefs, archive } = mergePreferences(current, incoming);
        assert.deepEqual(prefs.archived, local.archived);
        assert.deepEqual(prefs.archive_status_history, explicit.archive_status_history);
        assert.deepEqual(archive.classificationChanges, [{ id: 'watch', before: result,
          incoming: result === 'active' ? 'archived' : 'active', result, decidedBy: 'current' }]);
        assert.equal(archive.archiveConflicts.length, 1);
        assert.equal(archive.archiveConflicts[0].mixedPrecision, true);
        assert.equal(archive.archiveConflicts[0].resolution, 'existing');
        if (pass) assert.deepEqual(prefs, current);
        current = structuredClone(prefs);
      }
    }
  }
});

test('Explicit decisions override stale calendar dates and exact timestamp ties stay local', async () => {
  const { mergePreferences } = await load('app/vault-organize.mjs');
  const at = '2026-12-02T12:00:00.000Z';
  const entry = { reason: 'traded', archived_on: '2027-01-01' };
  const local = { archived: { watch: entry }, archive_status_history: { watch: [{ status: 'active', at }] } };
  const remote = { archived: { watch: entry }, archive_status_history: { watch: [{ status: 'archived', at, ...entry }] } };
  assert.deepEqual(mergePreferences(local, remote).prefs.archived, {});
  assert.deepEqual(mergePreferences(remote, local).prefs.archived, remote.archived);
  remote.archive_status_history.watch[0].at = '2026-12-02T12:00:01.000Z';
  assert.deepEqual(mergePreferences(local, remote).prefs.archived, remote.archived);
});

test('Two legacy dates still compare by day and a fresh explicit action supersedes a retained conflict', async () => {
  const { mergePreferences, recordArchiveEvent } = await load('app/vault-organize.mjs');
  const older = { archived: { watch: { reason: 'traded', archived_on: '2026-12-01' } } };
  const newer = { archived: { watch: { reason: 'sold', archived_on: '2026-12-03' } } };
  for (const [a, b] of [[older, newer], [newer, older]]) {
    assert.deepEqual(mergePreferences(a, b).prefs.archived, newer.archived);
  }
  const activation = { status: 'active', at: '2026-12-02T12:00:00.000Z' };
  const active = { archived: {}, archive_status_history: { watch: [activation] } };
  const { prefs } = mergePreferences(older, active);
  assert.equal(prefs.archive_legacy_kept.watch, activation.at);
  prefs.archive_status_history = recordArchiveEvent(prefs.archive_status_history, 'watch', {
    status: 'active', at: '2026-12-04T12:00:00.000Z'
  });
  const next = mergePreferences(prefs, newer);
  assert.deepEqual(next.prefs.archived, {});
  assert.equal(next.prefs.archive_legacy_kept, undefined);
});
