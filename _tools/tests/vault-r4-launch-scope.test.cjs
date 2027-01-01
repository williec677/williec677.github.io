const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', '..');
const load = rel => import(pathToFileURL(path.join(ROOT, rel)).href);
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const TINY_JPEG_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
const TINY_JPEG = 'data:image/jpeg;base64,' + TINY_JPEG_B64;
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
globalThis.document = { createElement: () => ({ width: 1, height: 1, getContext: () => ({ fillStyle: '', fillRect() {}, drawImage() {} }), toBlob: cb => cb(new Blob([Uint8Array.from(atob(TINY_JPEG_B64), ch => ch.charCodeAt(0))], { type: 'image/jpeg' })) }) };
globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return { drawImage() {} }; } async convertToBlob() { return new Blob([Uint8Array.from(atob(TINY_JPEG_B64), ch => ch.charCodeAt(0))], { type: 'image/jpeg' }); } };

function makeStorage() {
  const m = new Map();
  const s = {
    m,
    failOn: null,
    get length() { return m.size; },
    key(i) { return [...m.keys()][i] ?? null; },
    getItem(k) { return m.has(String(k)) ? m.get(String(k)) : null; },
    setItem(k, v) {
      const ks = String(k);
      if (s.failOn && s.failOn(ks)) { const e = Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; }
      m.set(ks, String(v));
    },
    removeItem(k) { m.delete(String(k)); },
    clear() { m.clear(); }
  };
  return s;
}

function makePhotoStore(initial = {}) {
  const out = { ...initial };
  return {
    out,
    has: id => id in out,
    exportAll: async () => ({ ...out }),
    set: async (id, photo) => {
      if (photo?.full) {
        const bytes = new Uint8Array(await photo.full.arrayBuffer());
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        out[id] = 'data:image/jpeg;base64,' + btoa(bin);
      }
    },
    remove: async id => { delete out[id]; }
  };
}

async function makeFixture() {
  const storage = makeStorage();
  globalThis.localStorage = storage;
  globalThis.window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    confirm: () => true
  };
  delete globalThis.indexedDB;
  const colMod = await load('watch-search/collection-store.js');
  const backup = await load('app/backup.js');
  const gate = await load('app/vault-security-gate.js');
  const store = await load('app/collection-store.js');
  store._debug.reset(storage);
  backup._resetSessionBackup();
  const db = colMod.openCollection();
  const photos = makePhotoStore();
  const latestPhotos = async () => photos;
  const addWatch = async w => { const s = await db.add(w, db.load().revision); return s.watches.at(-1).id; };
  return { storage, db, photos, latestPhotos, backup, gate, store, colMod, addWatch };
}

// 1. >500 photos limit removed while keeping 2 MB per-photo and 96 MB total limit
test('splitPhotos accepts more than 500 photos while enforcing per-photo and total size limits', async () => {
  const { splitPhotos, withPhotos } = await load('assets/js/vault-photos.js');
  const photos = {};
  for (let i = 0; i < 550; i++) photos['w' + i] = TINY_JPEG;
  const raw = withPhotos(JSON.stringify({ watches: [] }), photos);
  const apart = splitPhotos(raw);
  assert.equal(apart.skipped, 0);
  assert.equal(Object.keys(apart.photos).length, 550);
  assert.doesNotMatch(read('assets/js/vault-photos.js'), /maxPhotos/);
});

// 2. Paused protection in code and UI
test('enableEncryption, disableEncryption and changePassphrase are paused with plain message', async () => {
  const { store } = await makeFixture();
  for (const fn of [() => store.enableEncryption('long passphrase'), () => store.disableEncryption('long passphrase'), () => store.changePassphrase('long passphrase', 'other passphrase')]) {
    await assert.rejects(fn, /Passphrase protection is paused while we improve it\. You can still save an encrypted backup\./);
  }
  const src = read('app/collection-store.js');
  assert.match(src, /enable\.hidden = enable\.disabled = true;/);
  assert.match(src, /disable\.hidden = disable\.disabled = true;/);
  assert.match(src, /changeBox\.hidden = true;/);
  assert.match(src, /To move to an unprotected Vault, save a Full Vault backup, use Erase All, then import that backup\./);
});

// 3. Targeted collection-store fixes (#24, #30, #31, #34, #35)
test('collection-store separates native Storage vs IDB, rejects writes while locking, and preserves lastPhotoError', () => {
  const src = read('app/collection-store.js');
  assert.match(src, /const nativePhotos = \{\};/);
  assert.match(src, /let lastPhotoError = null;/);
  assert.match(src, /if \(mode === 'locking'\) throw Error\(/);
  assert.doesNotMatch(src, /vault-exclusive-active:v1/);
  assert.match(src, /setBeforeExclusive\(\(\) => mode === 'unlocked' \? flush\(\) : Promise\.resolve\(\)\)/);
  assert.match(src, /lock\(\)\.then\(\(\) => \{ if \(mode === 'locked'\) showLock\(\); \}\)/);
});

// 4. Empty-Vault-only imports + settings-only counts as empty
test('restoreVerifiedBundle refuses non-empty Vault (watches, wishlist, photos, archive) and allows settings-only Vault', async () => {
  const fx = await makeFixture();
  const w1 = await fx.addWatch({ brand: 'Rolex', model: 'Submariner', reference: '126610LV' });
  fx.photos.out[w1] = TINY_JPEG;
  fx.storage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([{ id: 'wish1', brand: 'Omega', model: 'Speedmaster', reference: '310', target: 650000 }]));
  const bundle = await fx.backup.buildBundle({ db: fx.db, latestPhotos: fx.latestPhotos });

  await assert.rejects(
    fx.backup.restoreVerifiedBundle(bundle, bundle, { db: fx.db, latestPhotos: fx.latestPhotos }),
    /Your Vault already has items\. To restore a backup, save a Full Vault backup of what's here, use Erase All, then import\./
  );

  const fxWish = await makeFixture();
  fxWish.storage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([{ id: 'only-wish', brand: 'Tudor', model: 'BB58' }]));
  const wishBefore = await fxWish.backup.buildBundle({ db: fxWish.db, latestPhotos: fxWish.latestPhotos });
  assert.equal(fxWish.backup.vaultIsEmpty(wishBefore), false);
  await assert.rejects(fxWish.backup.restoreVerifiedBundle(bundle, wishBefore, { db: fxWish.db, latestPhotos: fxWish.latestPhotos }), /Your Vault already has items/);

  const fxArch = await makeFixture();
  fxArch.storage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ archived: { old1: { reason: 'sold', archived_on: '2026-12-01' } } }));
  const archBefore = await fxArch.backup.buildBundle({ db: fxArch.db, latestPhotos: fxArch.latestPhotos });
  assert.equal(fxArch.backup.vaultIsEmpty(archBefore), false);

  const fxEmpty = await makeFixture();
  fxEmpty.storage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ layout: 'list' }));
  const emptyBefore = await fxEmpty.backup.buildBundle({ db: fxEmpty.db, latestPhotos: fxEmpty.latestPhotos });
  assert.equal(fxEmpty.backup.vaultIsEmpty(emptyBefore), true);
  const res = await fxEmpty.backup.restoreVerifiedBundle(bundle, emptyBefore, { db: fxEmpty.db, latestPhotos: fxEmpty.latestPhotos });
  assert.equal(res.status, 'PASS');
  assert.equal(fxEmpty.db.load().watches.length, 1);
  assert.equal(fxEmpty.photos.out[w1], TINY_JPEG);
});

// 5. Failed empty-Vault imports: tampered count, storage full, own-values-only cleanup, honest message, retry works
test('failed empty-Vault import cleans up only its own writes, confirms empty, and retry succeeds', async () => {
  const srcFx = await makeFixture();
  const w1 = await srcFx.addWatch({ brand: 'Seiko', model: 'Alpinist', reference: 'SPB121' });
  srcFx.photos.out[w1] = TINY_JPEG;
  const goodBundle = await srcFx.backup.buildBundle({ db: srcFx.db, latestPhotos: srcFx.latestPhotos });

  const badBundle = structuredClone(goodBundle);
  badBundle.counts.watch_records = 99;
  const fx = await makeFixture();
  const emptyBefore = await fx.backup.buildBundle({ db: fx.db, latestPhotos: fx.latestPhotos });
  await assert.rejects(
    fx.backup.restoreVerifiedBundle(badBundle, emptyBefore, { db: fx.db, latestPhotos: fx.latestPhotos }),
    /Your Vault is still empty\./
  );
  assert.equal(fx.db.load().watches.length, 0);
  assert.equal(Object.keys(fx.photos.out).length, 0);

  fx.storage.failOn = k => k === 'mrtictoctalk:app-prefs:v1';
  await assert.rejects(
    fx.backup.restoreVerifiedBundle(goodBundle, emptyBefore, { db: fx.db, latestPhotos: fx.latestPhotos }),
    /Your Vault is still empty\./
  );
  fx.storage.failOn = null;
  assert.equal(fx.db.load().watches.length, 0);

  const retryBefore = await fx.backup.buildBundle({ db: fx.db, latestPhotos: fx.latestPhotos });
  const retryRes = await fx.backup.restoreVerifiedBundle(goodBundle, retryBefore, { db: fx.db, latestPhotos: fx.latestPhotos });
  assert.equal(retryRes.status, 'PASS');
  assert.equal(fx.db.load().watches.length, 1);
});

// 6. verifyBackupFileForErase: plain, encrypted, wrong passphrase, modified Vault, oversized file
test('verifyBackupFileForErase checks real import rules and compares every record and photo byte-for-byte', async () => {
  const { encryptBackup } = await load('app/crypto.mjs');
  const fx = await makeFixture();
  const w1 = await fx.addWatch({ brand: 'Rolex', model: 'Submariner', reference: '126610LV' });
  fx.photos.out[w1] = TINY_JPEG;
  fx.storage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([{ id: 'wish1', brand: 'Omega', model: 'Speedmaster' }]));
  const bundle = await fx.backup.buildBundle({ db: fx.db, latestPhotos: fx.latestPhotos });
  const makeFile = (text, name = 'backup.json', sizeOverride) => ({
    name,
    size: sizeOverride ?? Buffer.byteLength(text),
    text: async () => text
  });

  const plainFile = makeFile(JSON.stringify(bundle));
  const okPlain = await fx.backup.verifyBackupFileForErase(plainFile, { db: fx.db, latestPhotos: fx.latestPhotos });
  assert.equal(okPlain.ok, true);

  const encText = await encryptBackup(JSON.stringify(bundle), 'my secret pass');
  const encFile = makeFile(encText, 'backup.cvault');
  const okEnc = await fx.backup.verifyBackupFileForErase(encFile, {
    db: fx.db, latestPhotos: fx.latestPhotos, askPassphrase: async () => 'my secret pass'
  });
  assert.equal(okEnc.ok, true);
  await assert.rejects(
    fx.backup.verifyBackupFileForErase(encFile, {
      db: fx.db, latestPhotos: fx.latestPhotos, askPassphrase: async () => 'wrong pass'
    })
  );

  await assert.rejects(
    fx.backup.verifyBackupFileForErase(makeFile('{}', 'big.json', 97 * 1024 * 1024), { db: fx.db, latestPhotos: fx.latestPhotos }),
    /96 MB/
  );

  await fx.addWatch({ brand: 'Tudor', model: 'Pelagos', reference: '25600TN' });
  const changed = await fx.backup.verifyBackupFileForErase(plainFile, { db: fx.db, latestPhotos: fx.latestPhotos });
  assert.equal(changed.ok, false);
  assert.equal(changed.changed, true);
});

// 7. Backup reminder fixes (#5, #7, #9, #14, #15, #16)
test('backup reminder catches public-page edits, preserves legacy backup_needed, recovers from FAILED_RECORD, and rejects corrupt Wishlist export', async () => {
  const fx = await makeFixture();
  await fx.addWatch({ brand: 'Rolex', model: 'Explorer', reference: '124270' });
  await fx.db.markBackedUp(fx.db.load().revision);
  fx.gate.noteChange();
  const tok = fx.gate.readChangeToken();
  assert.equal(fx.gate.recordVerifiedBackup(tok, '2026-12-29'), true);
  assert.equal(fx.gate.backupNeeded(), false);

  const rawCol = JSON.parse(fx.storage.getItem('mrtictoctalk:collection:v1'));
  rawCol.watches.push({ id: 'pub1', brand: 'Casio', model: 'F91W' });
  fx.storage.setItem('mrtictoctalk:collection:v1', JSON.stringify(rawCol));
  assert.equal(fx.gate.backupNeeded(), true);

  const fxCorrupt = await makeFixture();
  await fxCorrupt.addWatch({ brand: 'Rolex', model: 'Explorer', reference: '124270' });
  fxCorrupt.storage.setItem('mrtictoctalk:app-wishlist:v1', '{broken-json');
  await assert.rejects(fxCorrupt.backup.buildBundle({ db: fxCorrupt.db, latestPhotos: fxCorrupt.latestPhotos }), /damaged and cannot be read/);

  const fxLeg = await makeFixture();
  fxLeg.storage.setItem('mrtictoctalk:app-export-status:v1', JSON.stringify({ backup_needed: true, bundle: '2026-12-20' }));
  assert.equal(fxLeg.gate.backupNeeded(), true);

  const fxRec = await makeFixture();
  fxRec.storage.setItem(fxRec.gate.CHANGE_TOKEN_KEY, '-'.repeat(50));
  assert.equal(fxRec.gate.backupNeeded(), true);
  fxRec.gate.noteChange();
  const freshTok = fxRec.gate.readChangeToken();
  assert.match(freshTok, /^[0-9a-f]{16}$/);
  assert.equal(fxRec.gate.recordVerifiedBackup(freshTok, '2026-12-29'), true);
  assert.equal(fxRec.gate.backupNeeded(), false);

  const appSrc = read('app/app.js');
  assert.match(appSrc, /\(state\.watches\.length > 0 \|\| hasWishlist\(\)\)/);
  assert.match(appSrc, /await preloadCatalogueExtras\(\);/);
});

// 8. Exclusive guard fixes (#33, #36, #37, no-SW message, setBeforeExclusive)
test('vault-exclusive skips space check for erase/recover, has distinct no-SW and combined both-pages messages', () => {
  const src = read('app/vault-exclusive.js');
  assert.match(src, /const NO_SW =/);
  assert.match(src, /const BOTH_PAGES =/);
  assert.match(src, /if \(label !== 'recover' && label !== 'erase' && !checkSpace\(\)\)/);
  assert.match(src, /export function setBeforeExclusive/);
  assert.match(src, /const deadline = Date\.now\(\) \+ timeoutMs;/);
});

test('runExclusive refuses clearly with NO_SW when no service worker is available', async () => {
  const exclusive = await import('file://' + require('node:path').resolve(__dirname, '../../app/vault-exclusive.js'));
  const origDesc = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
  let ran = false;
  try {
    await assert.rejects(
      exclusive.runExclusive('erase', async () => { ran = true; }),
      /Reload this page and try again\. Close any other Vault tabs/
    );
    assert.equal(ran, false);
  } finally {
    if (origDesc) Object.defineProperty(navigator, 'serviceWorker', origDesc);
    else delete navigator.serviceWorker;
  }
});

test('early review #1: crash mid-import persists written keys/photos in journal so recovery undoes partial import', async () => {
  const backup = await import('file://' + require('node:path').resolve(__dirname, '../../app/backup.js'));
  const origLS = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    get length() { return store.size; },
    key: i => [...store.keys()][i] ?? null,
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
  };
  try {
    // Simulate a non-bundle Wishlist import into an empty Vault that crashes mid-way before clearJournal().
    const importedWish = JSON.stringify([{ id: 'w1', brand: 'Rolex', model: 'Sub' }]);
    const journal = {
      format: 'mrtictoctalk-vault-import-journal-v3',
      emptyStart: true,
      started_at: '2026-12-29T00:00:00.000Z',
      keys: { 'mrtictoctalk:collection:v1': null, 'mrtictoctalk:app-wishlist:v1': null },
      incomingKeys: ['mrtictoctalk:app-wishlist:v1'],
      intendedKeys: { 'mrtictoctalk:app-wishlist:v1': [`${importedWish.length}:${require('node:crypto').createHash('sha256').update(importedWish, 'utf8').digest('hex')}`] },
      intendedPhotos: {},
      writtenKeys: {},
      writtenPhotos: {},
      photoIds: [],
      photoStore: 'none',
    };
    localStorage.setItem(backup.IMPORT_JOURNAL_KEY, JSON.stringify(journal));
    localStorage.setItem('mrtictoctalk:app-wishlist:v1', importedWish);
    await backup.recoverInterruptedImport();
    assert.equal(localStorage.getItem(backup.IMPORT_JOURNAL_KEY), null);
    assert.equal(localStorage.getItem('mrtictoctalk:app-wishlist:v1'), null, 'partial Wishlist import must be undone');
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('early review #2: verifyBackupFileForErase rejects if Vault changes while live bundle is being built', async () => {
  const backup = await import('file://' + require('node:path').resolve(__dirname, '../../app/backup.js'));
  const gate = await import('file://' + require('node:path').resolve(__dirname, '../../app/vault-security-gate.js'));
  const origLS = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    get length() { return store.size; },
    key: i => [...store.keys()][i] ?? null,
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
  };
  try {
    const cs = await import('file://' + require('node:path').resolve(__dirname, '../../watch-search/collection-store.js'));
    const db = cs.openCollection(localStorage);
    await db.add({ brand: 'Rolex', model: 'Submariner', reference: '126610LV' }, db.load().revision);
    const bundle = await backup.buildBundle({ db, latestPhotos: async () => ({ exportAll: async () => ({}) }) });
    gate.noteChange();
    const res = await backup.verifyBackupFileForErase(
      { size: 100, text: async () => JSON.stringify(bundle) },
      {
        db,
        latestPhotos: async () => ({
          exportAll: async () => {
            // Simulate another tab editing the Vault mid-verification.
            gate.noteChange();
            return {};
          },
        }),
      }
    );
    assert.equal(res.ok, false, 'verification must fail when change token moves during check');
    assert.equal(res.changed, true);
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('early review #5: a bare legacy backed_up_on date without bundle export status never counts as a verified Full Vault backup', async () => {
  const gate = await import('file://' + require('node:path').resolve(__dirname, '../../app/vault-security-gate.js'));
  const origLS = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    get length() { return store.size; },
    key: i => [...store.keys()][i] ?? null,
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
  };
  try {
    localStorage.setItem('mrtictoctalk:collection:v1', JSON.stringify({
      version: 1,
      watches: [{ id: 'w1', brand: 'Rolex', model: 'Sub' }],
      backed_up_on: '2026-12-28',
    }));
    // Records-only JSON export set json_on, NOT bundle_on.
    localStorage.setItem('mrtictoctalk:app-export-status:v1', JSON.stringify({ json: '2026-12-28' }));
    gate.adoptSavedDate('2026-12-28');
    assert.equal(gate.backupNeeded(), true, 'records-only date must not clear backupNeeded');
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('early review #6: recovery must not overwrite a watch edited in place (same watch id, newer notes)', async () => {
  const backup = await import('file://' + require('node:path').resolve(__dirname, '../../app/backup.js'));
  const origLS = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    get length() { return store.size; },
    key: i => [...store.keys()][i] ?? null,
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
  };
  try {
    const original = JSON.stringify({ version: 1, watches: [{ id: 'w1', brand: 'Rolex', model: 'Sub', notes: 'before' }] });
    const edited = JSON.stringify({ version: 1, watches: [{ id: 'w1', brand: 'Rolex', model: 'Sub', notes: 'edited later' }] });
    localStorage.setItem('mrtictoctalk:collection:v1', edited);
    const oldJournal = {
      format: 'mrtictoctalk-vault-import-journal-v2',
      started_at: '2026-12-28T00:00:00.000Z',
      keys: { 'mrtictoctalk:collection:v1': original },
      photoIds: [],
      photoStore: 'none',
    };
    localStorage.setItem(backup.IMPORT_JOURNAL_KEY, JSON.stringify(oldJournal));
    const restored = await backup.recoverInterruptedImport();
    assert.equal(restored, false, 'must keep newer in-place edit');
    assert.equal(JSON.parse(localStorage.getItem('mrtictoctalk:collection:v1')).watches[0].notes, 'edited later');
  } finally {
    globalThis.localStorage = origLS;
  }
});

test('early review #7: failed import never says "Your Vault is still empty." if fresh photo read fails', async () => {
  const backup = await import('file://' + require('node:path').resolve(__dirname, '../../app/backup.js'));
  const origLS = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    get length() { return store.size; },
    key: i => [...store.keys()][i] ?? null,
    getItem: k => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    clear: () => store.clear(),
  };
  try {
    let calls = 0;
    const flakyPhotos = async () => {
      calls++;
      if (calls === 1) return { exportAll: async () => ({}) };
      throw Error('IDB unavailable on re-read');
    };
    await assert.rejects(
      backup.stagedImport(flakyPhotos, async staged => {
        staged.beforeWrite();
        throw Error('Invalid file.');
      }),
      err => !/Your Vault is still empty./.test(err.message)
    );
  } finally {
    globalThis.localStorage = origLS;
  }
});
