// vault-app-file-version:56
// App-level at-rest encryption for Collector's Vault private data.
// The shared collection store, Wishlist, Wrist Check, binders and photo store keep using localStorage and
// IndexedDB as before. When passphrase protection is on, this module sits underneath them: private values are
// kept decrypted only in memory, and every write is encrypted with AES-256-GCM and committed atomically.
import {
  AT_REST_FORMAT, ITERATIONS, deriveKey, isAtRestEnvelope, openAtRest, openText, randomBytes,
  readAtRestHeader, SALT_BYTES, sealAtRest, sealText, unlockAtRest
} from './crypto.mjs';
import { beginChange, endChange, noteChange, reserveBackupTracking } from './vault-backup-token.js';
import { VAULT_OPEN_IN_OTHER_TAB, acquireUnlockedTabLock, ensureV55TabLock, isVaultOpenInAnotherTab, noteDeferredLock, releaseUnlockedTabLock, setBeforeExclusive } from './vault-exclusive.js';

export const FAIL_CLOSED_GUARD_SUPPORT = 2;
export const SEALED_KEY = 'mrtictoctalk:vault-sealed:v1';
export const STAGING_KEY = 'mrtictoctalk:vault-sealed-staging:v1';
export const DAMAGED_SEALED_KEY = 'mrtictoctalk:vault-sealed-damaged:v1';
export const SETTINGS_KEY = 'mrtictoctalk:vault-lock-settings:v1';
export const ANALYTICS_OPTOUT_KEY = 'mrtictoctalk:vault-analytics-optout';
export const PHOTO_DB = 'mrtictoctalk-vault-photos';
export const RECOVERY_KEY = 'mrtictoctalk:app-before-replace:v1';
const PHOTO_AAD = 'vault-photo:';

// Every private key. The analytics opt-out is deliberately not private and is preserved.
export const PRIVATE_KEYS = [
  'mrtictoctalk:collection:v1', 'mrtictoctalk:collection:v1:legacy-backup',
  'mrtictoctalk:/collector-vault/:v2', 'mrtictoctalk:my-collection',
  RECOVERY_KEY, 'mrtictoctalk:app-wishlist:v1', 'mrtictoctalk:app-prefs:v1',
  'mrtictoctalk:app-value-history:v1', 'mrtictoctalk:app-binders:v1',
  'mrtictoctalk:vault-extras:v1', 'mrtictoctalk:app-dismissed-ownership:v1',
  'mrtictoctalk:app-import-journal:v1'
];
const LEGACY_PREFIX = 'mrtictoctalk:/collector-vault/:v1:';
export const isPrivateKey = key => typeof key === 'string' &&
  (PRIVATE_KEYS.includes(key) || key.startsWith(LEGACY_PREFIX));

const native = {};
const rawNative = {};
const nativePhotos = {};
let installed = false;
let storageRef = null;
// plain | locked | unlocked
let mode = 'plain';
let activeKey = null;
let salt = null;
let iterations = ITERATIONS;
let memory = new Map();
let revision = 0;
let loadedEnvelope = null;
let pendingCommits = 0;
const changedElsewhere = 'Your Vault changed in another tab. Keep a copy of any unsaved changes, then reload this tab.';
let writes = Promise.resolve();
let lastWriteError = null;
let lastPhotoError = null;
// True while in-memory changes (records or photos) are not yet confirmed saved in encrypted storage.
let unsaved = false;
let dirtyData = false;
let keyChangeInProgress = false;
let unlockInProgress = false;
let lockRequestedDuringUnlock = false;
let disableInProgress = false;
let readOnlyNoLocks = false;
const photoMemory = new Map();
const unsealedPhotos = new Map();
const pendingPhotos = new Set();
const listeners = new Set();

const raw = {
  get: key => rawNative.getItem.call(storageRef, key),
  set: (key, value) => rawNative.setItem.call(storageRef, key, String(value)),
  remove: key => rawNative.removeItem.call(storageRef, key),
  keys: () => Array.from({ length: rawNative.length.call(storageRef) }, (_, i) => rawNative.key.call(storageRef, i))
};

const lockedError = () => Error('Your Vault is locked. Enter your passphrase to unlock it.');
const disablingError = () => Error('Wait for protection turn off to finish before making changes.');
const READ_ONLY_NO_LOCKS_MESSAGE = 'This browser cannot lock Vault tabs safely, so this Vault is open for viewing and export only.';
const readOnlyError = () => Object.assign(Error(READ_ONLY_NO_LOCKS_MESSAGE), { readOnlyNoLocks: true });

function isReceiptOnlyWrite(key, prev, next) {
  if (key === 'mrtictoctalk:collection:v1:legacy-backup' || key === 'mrtictoctalk:app-import-journal:v1' ||
      key === 'mrtictoctalk:app-value-history:v1') return true;
  if (key !== 'mrtictoctalk:collection:v1' || prev == null) return false;
  try {
    const a = JSON.parse(prev), b = JSON.parse(next);
    return JSON.stringify([a.watches, a.conflicts, a.held]) === JSON.stringify([b.watches, b.conflicts, b.held]);
  } catch { return false; }
}
const emit = () => { for (const fn of listeners) { try { fn(status()); } catch { /* listener errors never block storage */ } } };
export const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };

export function status() {
  return { readOnly: readOnlyNoLocks, mode, enabled: mode !== 'plain', locked: mode === 'locked', autoLockMinutes: readSettings().autoLockMinutes,
    pending: pendingCount(), lastWriteError: lastWriteError || lastPhotoError, needsResealing };
}
let pendingCount = () => 0;

function readSettings() {
  try {
    const value = JSON.parse(raw.get(SETTINGS_KEY) ?? '{}');
    const minutes = Number.isInteger(value.autoLockMinutes) && value.autoLockMinutes >= 0 && value.autoLockMinutes <= 240
      ? value.autoLockMinutes : 5;
    return { autoLockMinutes: minutes };
  } catch { return { autoLockMinutes: 5 }; }
}

export function setAutoLockMinutes(minutes) {
  const value = Number(minutes);
  if (!Number.isInteger(value) || value < 0 || value > 240) throw Error('Choose an auto-lock time between 0 and 240 minutes.');
  raw.set(SETTINGS_KEY, JSON.stringify({ autoLockMinutes: value }));
  emit();
}

function installStorage(storage) {
  storageRef = storage;
  const proto = Object.getPrototypeOf(storage);
  // If the load guard is already wrapped around these methods, keep the real originals so
  // encrypted saves after unlock are not sent back through the guard.
  const underneath = fn => (typeof fn === 'function' && fn.__vaultLoadGuard && fn.__vaultLoadGuardOrig)
    ? underneath(fn.__vaultLoadGuardOrig) : fn;
  const unwrapAll = fn => {
    let cur = fn;
    while (typeof cur === 'function') {
      if (cur.__vaultLoadGuard && cur.__vaultLoadGuardOrig) cur = cur.__vaultLoadGuardOrig;
      else if (cur.__vaultChangeTrackingOrig) cur = cur.__vaultChangeTrackingOrig;
      else break;
    }
    return cur;
  };
  for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear']) {
    native[name] = underneath(proto[name]);
    rawNative[name] = unwrapAll(proto[name]);
  }
  native.length = Object.getOwnPropertyDescriptor(proto, 'length').get;
  rawNative.length = native.length;
  const isLocal = target => target === storageRef;
  Object.defineProperties(proto, {
    getItem: { configurable: true, writable: true, value: function (key) {
      if (!isLocal(this) || !isPrivateKey(String(key))) return native.getItem.call(this, key);
      if (mode === 'locked') throw lockedError();
      if (mode === 'unlocked' || mode === 'locking') return memory.has(String(key)) ? memory.get(String(key)) : null;
      return native.getItem.call(this, key);
    } },
    setItem: { configurable: true, writable: true, value: function (key, value) {
      const k = String(key);
      if (!isLocal(this) || !isPrivateKey(k)) return native.setItem.call(this, key, value);
      if (mode === 'locked') throw lockedError();
      if (mode === 'locking') throw Error('The Vault is locking. Wait a moment and unlock to make changes.');
      if (mode !== 'plain' && disableInProgress) throw disablingError();
      if (mode === 'unlocked' && readOnlyNoLocks) throw readOnlyError();
      const v = String(value);
      const prev = mode === 'plain' ? native.getItem.call(this, key) : (memory.has(k) ? memory.get(k) : null);
      const track = !isReceiptOnlyWrite(k, prev, v);
      if (track) beginChange();
      try {
        if (mode === 'unlocked' || mode === 'locking') { memory.set(k, v); unsaved = true; scheduleCommit(); }
        else native.setItem.call(this, key, value);
      } finally { if (track) endChange(); }
    } },
    removeItem: { configurable: true, writable: true, value: function (key) {
      const k = String(key);
      if (!isLocal(this) || !isPrivateKey(k)) return native.removeItem.call(this, key);
      if (mode === 'locked') throw lockedError();
      if (mode === 'locking') throw Error('The Vault is locking. Wait a moment and unlock to make changes.');
      if (mode !== 'plain' && disableInProgress) throw disablingError();
      if (mode === 'unlocked' && readOnlyNoLocks) throw readOnlyError();
      const track = !isReceiptOnlyWrite(k, null, null);
      if (track) beginChange();
      try {
        if (mode === 'unlocked' || mode === 'locking') { const changed = memory.delete(k); if (changed) { unsaved = true; if (track) dirtyData = true; scheduleCommit(); } }
        else native.removeItem.call(this, key);
      } finally { if (track) endChange(); }
    } },
    clear: { configurable: true, writable: true, value: function () {
      if (!isLocal(this) || mode === 'plain') { const r = native.clear.call(this); if (isLocal(this)) noteChange(); return r; }
      if (mode === 'locked') throw lockedError();
      if (mode === 'locking') throw Error('The Vault is locking. Wait a moment and unlock to make changes.');
      if (disableInProgress) throw disablingError();
      if (mode === 'unlocked' && readOnlyNoLocks) throw readOnlyError();
      memory.clear();
      unsaved = true;
      dirtyData = true;
      scheduleCommit();
      noteChange();
    } }
  });
}

// ---------- photo IndexedDB encryption ----------
const isPhotoStore = store => {
  try { return store?.name === 'photos' && store.transaction?.db?.name === PHOTO_DB; } catch { return false; }
};

async function encryptPhotoRecord(record, key = activeKey) {
  const full = new Uint8Array(await record.full.arrayBuffer());
  const thumb = new Uint8Array(await record.thumb.arrayBuffer());
  const payload = JSON.stringify({ full: btoaBytes(full), thumb: btoaBytes(thumb), width: record.width,
    height: record.height, added: record.added ?? '' });
  const box = await sealText(key, payload, PHOTO_AAD + record.id);
  return { id: record.id, sealed: true, iv: box.iv, data: box.data };
}

function btoaBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function atobBytes(text) {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function decryptPhotoRecord(key, record) {
  if (!record?.sealed) return record;
  const payload = JSON.parse(await openText(key, record, PHOTO_AAD + record.id));
  return { id: record.id, full: new Blob([atobBytes(payload.full)], { type: 'image/jpeg' }),
    thumb: new Blob([atobBytes(payload.thumb)], { type: 'image/jpeg' }),
    width: payload.width, height: payload.height, added: payload.added };
}

function openPhotoDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(PHOTO_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('photos', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? Error('Photo storage unavailable.'));
  });
}

async function readRawPhotos() {
  if (!globalThis.indexedDB) return [];
  const db = await openPhotoDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readonly');
      const req = (nativePhotos.getAll ?? tx.objectStore('photos').getAll).call(tx.objectStore('photos'));
      tx.oncomplete = () => resolve(req.result ?? []);
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
    });
  } finally { db.close(); }
}

// Replaces every stored photo record in one IndexedDB transaction (atomic).
async function replaceRawPhotos(records) {
  if (!globalThis.indexedDB) return;
  const db = await openPhotoDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite');
      const store = tx.objectStore('photos');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
      try {
        nativePhotos.clear.call(store);
        for (const record of records) nativePhotos.put.call(store, record);
      } catch (error) {
        // A failed write after the clear must abort, or the cleared photos would be committed as lost.
        try { tx.abort(); } catch { /* Already finished. */ }
        reject(error);
      }
    });
  } finally { db.close(); }
}

function afterTransaction(store, done) {
  try { store.transaction.addEventListener('complete', done, { once: true }); store.transaction.addEventListener('abort', done, { once: true }); }
  catch { done(); }
}

function queuePhotoWrite(work) {
  const task = writes.catch(() => {}).then(() => sealedLock(async () => {
    requireCurrentEnvelope();
    await work();
    await commitMemory();
  }));
  task.then(endChange, endChange);
  pendingPhotos.add(task);
  writes = task.catch(error => { lastPhotoError = error.message; emit(); });
  task.then(() => { if (pendingPhotos.size <= 1 && !needsResealing && !unsealedPhotos.size) { lastPhotoError = null; if (!lastWriteError) unsaved = false; } }, () => {}).finally(() => pendingPhotos.delete(task)).catch(() => {});
  return task;
}

function installPhotos() {
  if (!globalThis.IDBObjectStore) return;
  const proto = IDBObjectStore.prototype;
  const underneath = fn => (typeof fn === 'function' && fn.__vaultLoadGuard && fn.__vaultLoadGuardOrig)
    ? underneath(fn.__vaultLoadGuardOrig) : fn;
  for (const name of ['getAll', 'put', 'delete', 'clear']) nativePhotos[name] = underneath(proto[name]);
  proto.getAll = function (...args) {
    if (!isPhotoStore(this) || mode === 'plain') return nativePhotos.getAll.apply(this, args);
    if (mode === 'locked') throw lockedError();
    const request = nativePhotos.getAll.apply(this, args);
    const snapshot = [...photoMemory.values()];
    return new Proxy(request, { get(target, prop) {
      if (prop === 'result') return snapshot;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  };
  proto.put = function (record, ...rest) {
    if (!isPhotoStore(this) || record?.sealed) return nativePhotos.put.call(this, record, ...rest);
    if (mode === 'plain') { beginChange(); try { const req = nativePhotos.put.call(this, record, ...rest); afterTransaction(this, endChange); return req; } catch (error) { endChange(); throw error; } }
    if (mode === 'locked') throw lockedError();
    if (mode === 'locking') throw Error('The Vault is locking. Wait a moment and unlock to make changes.');
    if (disableInProgress) throw disablingError();
    if (mode === 'unlocked' && readOnlyNoLocks) throw readOnlyError();
    photoMemory.set(record.id, record);
    unsealedPhotos.delete(record.id);
    unsaved = true;
    dirtyData = true;
    beginChange();
    const key = activeKey;
    queuePhotoWrite(async () => {
      const sealed = await encryptPhotoRecord(record);
      if (activeKey !== key) return;
      if (pendingRotation) await finishPendingRotation(key);
      await writePhotoRecord(sealed);
    });
    return nativePhotos.getAll.call(this);
  };
  proto.delete = function (id) {
    if (!isPhotoStore(this)) return nativePhotos.delete.call(this, id);
    if (mode === 'plain') { beginChange(); try { const req = nativePhotos.delete.call(this, id); afterTransaction(this, endChange); return req; } catch (error) { endChange(); throw error; } }
    if (mode === 'locked') throw lockedError();
    if (mode === 'locking') throw Error('The Vault is locking. Wait a moment and unlock to make changes.');
    if (disableInProgress) throw disablingError();
    if (mode === 'unlocked' && readOnlyNoLocks) throw readOnlyError();
    const prevPhoto = photoMemory.has(id) ? photoMemory.get(id) : undefined;
    photoMemory.delete(id);
    unsealedPhotos.delete(id);
    unsaved = true;
    dirtyData = true;
    beginChange();
    queuePhotoWrite(async () => {
      // A pending shadow copy must not bring a deleted photo back during promotion.
      if (pendingRotation && globalThis.indexedDB) {
        await applyPhotoChanges([], [shadowPhotoId(pendingRotation, id)]);
        if (pendingRotationPhotos) {
          const digest = await rotationPhotoDigest(pendingRotation, id);
          if (pendingRotationPhotos.includes(digest)) {
            pendingRotationPhotos = pendingRotationPhotos.filter(value => value !== digest);
            const envelope = raw.get(SEALED_KEY);
            if (envelope !== null && pendingRotationOf(envelope) === pendingRotation) {
              saveEnvelope(withPendingRotation(envelope, pendingRotation, pendingRotationPhotos));
            }
          }
        }
        await finishPendingRotation();
      }
      try {
        await deletePhotoRecord(id);
      } catch (error) {
        if (prevPhoto !== undefined) photoMemory.set(id, prevPhoto);
        throw error;
      }
    });
    return nativePhotos.getAll.call(this);
  };
  proto.clear = function () {
    if (!isPhotoStore(this)) return nativePhotos.clear.call(this);
    if (mode === 'plain') { beginChange(); try { const req = nativePhotos.clear.call(this); afterTransaction(this, endChange); return req; } catch (error) { endChange(); throw error; } }
    if (mode === 'locked') throw lockedError();
    if (mode === 'locking') throw Error('The Vault is locking. Wait a moment and unlock to make changes.');
    if (disableInProgress) throw disablingError();
    if (mode === 'unlocked' && readOnlyNoLocks) throw readOnlyError();
    photoMemory.clear();
    unsealedPhotos.clear();
    unsaved = true;
    dirtyData = true;
    beginChange();
    queuePhotoWrite(async () => {
      if (pendingRotation && globalThis.indexedDB) { pendingRotation = null; }
      await replaceRawPhotos([]);
      const envelope = raw.get(SEALED_KEY);
      if (envelope !== null && pendingRotationOf(envelope)) saveEnvelope(withPendingRotation(envelope, null));
      pendingRotationPhotos = null;
    });
    return nativePhotos.getAll.call(this);
  };
}

async function withPhotoStore(modeName, work) {
  const db = await openPhotoDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', modeName);
      work(tx.objectStore('photos'));
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
    });
  } finally { db.close(); }
}
const writePhotoRecord = record => withPhotoStore('readwrite', store => nativePhotos.put.call(store, record));
const deletePhotoRecord = id => withPhotoStore('readwrite', store => nativePhotos.delete.call(store, id));

// All or nothing resealing. A legacy plain photo is sealed, then read back and decrypted to prove the
// sealed copy is on disk. While any plain photo is still owed a reseal, the Vault needs resealing:
// the failure flag stays set and lock cannot report success.
const RESEAL_MESSAGE = 'A watch photo could not be sealed yet. Keep this tab open and save again.';
let needsResealing = false;
async function readPhotoRecord(id) {
  const db = await openPhotoDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readonly');
      const req = tx.objectStore('photos').get(id);
      tx.oncomplete = () => resolve(req.result ?? null);
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
    });
  } finally { db.close(); }
}
async function sealAndVerifyPhoto(plainPhoto, key) {
  const sealedPhoto = await encryptPhotoRecord(plainPhoto, key);
  await writePhotoRecord(sealedPhoto);
  const back = await readPhotoRecord(plainPhoto.id);
  if (!back?.sealed) throw Error(RESEAL_MESSAGE);
  await decryptPhotoRecord(key, back);
  return sealedPhoto;
}
async function plainPhotosOnDisk() {
  if (!globalThis.indexedDB) return [];
  const stored = await readRawPhotos();
  return stored.filter(record => isLivePhotoRecord(record) && !record.sealed);
}
function markNeedsResealing() {
  needsResealing = true;
  unsaved = true;
  lastPhotoError = RESEAL_MESSAGE;
}
function clearResealingIfDone() {
  if (unsealedPhotos.size) { markNeedsResealing(); return false; }
  needsResealing = false;
  if (lastPhotoError === RESEAL_MESSAGE) lastPhotoError = null;
  return true;
}
// Seals every plain photo still on disk or remembered from a failed reseal. Returns true only when none remain.
async function resealAllPlainPhotos(key = activeKey) {
  if (!key || !globalThis.indexedDB) return !needsResealing && !unsealedPhotos.size;
  const todo = new Map(unsealedPhotos);
  try {
    for (const record of await plainPhotosOnDisk()) {
      if (!todo.has(record.id)) todo.set(record.id, await decryptPhotoRecord(key, record));
    }
  } catch { markNeedsResealing(); return false; }
  for (const [id, plainPhoto] of [...todo.entries()]) {
    try {
      await sealAndVerifyPhoto(plainPhoto, key);
      unsealedPhotos.delete(id);
    } catch {
      unsealedPhotos.set(id, plainPhoto);
    }
  }
  let left = unsealedPhotos.size;
  try { left += (await plainPhotosOnDisk()).length; } catch { left += 1; }
  if (left) { markNeedsResealing(); return false; }
  return clearResealingIfDone();
}

// ---------- crash-safe photo key rotation (shadow keys + startup recovery) ----------
// Changing the passphrase never overwrites live photo records before the new envelope is committed.
// Phase 1 writes new-key copies under "__rot__:<rotationId>:<photoId>" shadow keys, leaving every live
// record untouched under the old key. Phase 2 commits the new-key envelope, carrying
// pendingPhotoRotation: <rotationId>, in one localStorage write; that write is the commit point.
// Phase 3 promotes the shadow copies onto the live keys and clears the marker. If the browser stops at
// any point, startup recovery either removes orphaned shadows (old envelope still active) or finishes
// the promotion (new envelope active), so the collection and photos always open with one passphrase.
export const ROTATION_PREFIX = '__rot__:';
export const isShadowPhotoId = id => typeof id === 'string' && id.startsWith(ROTATION_PREFIX);
const shadowPhotoId = (rotationId, photoId) => ROTATION_PREFIX + rotationId + ':' + photoId;
function shadowParts(id) {
  if (!isShadowPhotoId(id)) return null;
  const rest = id.slice(ROTATION_PREFIX.length);
  const split = rest.indexOf(':');
  return split < 0 ? null : { rotationId: rest.slice(0, split), photoId: rest.slice(split + 1) };
}
const isLivePhotoRecord = record => !isShadowPhotoId(record?.id);

function pendingRotationOf(envelopeText) {
  try {
    const value = JSON.parse(envelopeText)?.pendingPhotoRotation;
    return typeof value === 'string' && value ? value : null;
  } catch { return null; }
}
function withPendingRotation(envelopeText, rotationId, photoIds = pendingRotationPhotos) {
  const box = JSON.parse(envelopeText);
  if (rotationId) {
    box.pendingPhotoRotation = rotationId;
    if (Array.isArray(photoIds)) box.pendingPhotoRotationPhotos = [...photoIds];
  } else {
    delete box.pendingPhotoRotation;
    delete box.pendingPhotoRotationPhotos;
  }
  return JSON.stringify(box);
}
// The owner photo ids that were rotated, kept as a keyed digest (never the plain ids) in the envelope so
// recovery can tell whether every expected photo is still present after the shadow copies are gone.
async function rotationPhotoDigest(rotationId, photoId) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(rotationId + ':' + photoId));
  return Array.from(new Uint8Array(digest).slice(0, 12), b => b.toString(16).padStart(2, '0')).join('');
}
function pendingRotationPhotosOf(envelopeText) {
  try {
    const value = JSON.parse(envelopeText)?.pendingPhotoRotationPhotos;
    return Array.isArray(value) ? value.filter(v => typeof v === 'string') : null;
  } catch { return null; }
}
// The rotation whose new-key envelope is committed but whose photos may not be promoted yet.
let pendingRotation = null;
let pendingRotationPhotos = null;

async function decryptPhotoAs(key, record, photoId) {
  const payload = JSON.parse(await openText(key, record, PHOTO_AAD + photoId));
  return { id: photoId, full: new Blob([atobBytes(payload.full)], { type: 'image/jpeg' }),
    thumb: new Blob([atobBytes(payload.thumb)], { type: 'image/jpeg' }),
    width: payload.width, height: payload.height, added: payload.added };
}
async function canDecryptPhoto(key, record, photoId) {
  if (!record?.sealed) return false;
  try { await decryptPhotoAs(key, record, photoId); return true; } catch { return false; }
}

// Given every stored record, returns the live owner photos, filling in from shadow copies of a
// committed rotation when a live record is missing or still encrypted under the old key.
async function resolveLivePhotos(records, key, rotationId) {
  const live = new Map(records.filter(isLivePhotoRecord).map(record => [record.id, record]));
  if (rotationId) {
    for (const record of records) {
      const parts = shadowParts(record.id);
      if (!parts || parts.rotationId !== rotationId) continue;
      const current = live.get(parts.photoId);
      if (!current || !(await canDecryptPhoto(key, current, parts.photoId))) {
        live.set(parts.photoId, { id: parts.photoId, sealed: true, iv: record.iv, data: record.data });
      }
    }
  }
  return [...live.values()];
}

async function applyPhotoChanges(puts, deletes) {
  if (!puts.length && !deletes.length) return;
  await withPhotoStore('readwrite', store => {
    for (const record of puts) nativePhotos.put.call(store, record);
    for (const id of deletes) nativePhotos.delete.call(store, id);
  });
}

// Removes shadow copies that belong to no committed rotation (or to rotations other than keep).
async function deleteOrphanShadows(keep = null) {
  if (!globalThis.indexedDB) return;
  const records = await readRawPhotos();
  const orphans = records.filter(record => {
    const parts = shadowParts(record.id);
    return parts && parts.rotationId !== keep;
  }).map(record => record.id);
  await applyPhotoChanges([], orphans);
}

// Phase 3, idempotent. Promotes every "__rot__:<rotationId>:*" shadow copy to its live key in one
// atomic IndexedDB transaction (keeping a live record that already decrypts with the new key, such as a
// photo saved after the commit), deletes the shadow copies, verifies that every expected owner photo now
// has a live copy that decrypts under the new key, and only then clears pendingPhotoRotation. If any
// expected photo is missing or cannot be decrypted, the marker stays set so recovery remains armed.
export async function finalizePendingPhotoRotation(rotationId, key = activeKey) {
  if (!rotationId) return;
  if (!key) throw Error('The photo passphrase change cannot be finished while the Vault is locked.');
  if (globalThis.indexedDB) {
    const records = await readRawPhotos();
    const live = new Map(records.filter(isLivePhotoRecord).map(record => [record.id, record]));
    const puts = [];
    const deletes = [];
    for (const record of records) {
      const parts = shadowParts(record.id);
      if (!parts || parts.rotationId !== rotationId) continue;
      deletes.push(record.id);
      const current = live.get(parts.photoId);
      if (current && (await canDecryptPhoto(key, current, parts.photoId))) continue;
      puts.push({ id: parts.photoId, sealed: true, iv: record.iv, data: record.data });
    }
    await applyPhotoChanges(puts, deletes);
    if (_debug.simulateCrash === 'phase3_after_promote') throw simulatedCrash();

    // Verify every expected photo has a decryptable live copy under the new key before clearing the marker.
    const after = await readRawPhotos();
    const liveAfter = new Map(after.filter(isLivePhotoRecord).map(record => [record.id, record]));
    const problems = [];
    for (const [id, record] of liveAfter) {
      if (!(await canDecryptPhoto(key, record, id))) problems.push(id);
    }
    const envelopeNow = raw.get(SEALED_KEY);
    const expected = pendingRotationPhotos ?? pendingRotationPhotosOf(envelopeNow);
    if (expected) {
      const present = new Set();
      for (const id of liveAfter.keys()) present.add(await rotationPhotoDigest(rotationId, id));
      for (const digest of expected) if (!present.has(digest)) problems.push(digest);
    } else {
      // Rotation committed by an earlier version without the expected list: every remaining shadow copy
      // of this rotation must have become a live copy.
      for (const record of after) {
        const parts = shadowParts(record.id);
        if (parts && parts.rotationId === rotationId && !liveAfter.has(parts.photoId)) problems.push(parts.photoId);
      }
    }
    if (problems.length) {
      throw Object.assign(Error('The photo passphrase change is not finished: ' + problems.length +
        ' owner photo' + (problems.length === 1 ? ' is' : 's are') + ' missing or cannot be decrypted. It will be retried.'), { photoRotationIncomplete: true });
    }
  }
  const envelope = raw.get(SEALED_KEY);
  if (envelope !== null && pendingRotationOf(envelope) === rotationId) saveEnvelope(withPendingRotation(envelope, null));
  if (pendingRotation === rotationId) { pendingRotation = null; pendingRotationPhotos = null; }
}

// Finishes a committed rotation that is still pending. Failures are left for the next start.
async function finishPendingRotation(key = activeKey, { strict = false } = {}) {
  const rotationId = pendingRotation ?? pendingRotationOf(raw.get(SEALED_KEY));
  if (!rotationId) return;
  pendingRotation = rotationId;
  try { await finalizePendingPhotoRotation(rotationId, key); }
  catch (error) {
    if (error?.simulatedCrash || (strict && error?.photoRotationIncomplete)) throw error;
    /* otherwise retried on the next save or start; reads fall back to the shadow copies */
  }
}

// Serialize the entire encrypted transaction, including verification and photo rotation.
function sealedLock(work) {
  if (globalThis.navigator?.locks) return navigator.locks.request(SEALED_KEY, work);
  if (typeof indexedDB === 'undefined') return Promise.resolve().then(work);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(SEALED_KEY + ':lock', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('gate');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('gate', 'readwrite');
      const gate = tx.objectStore('gate');
      db.close();
      let done = false;
      tx.onabort = () => reject(tx.error ?? Error('Vault storage is unavailable.'));
      // Keep this readwrite transaction alive across asynchronous crypto operations.
      const hold = () => { if (!done) gate.get('write').onsuccess = hold; };
      gate.get('write').onsuccess = () => {
        hold();
        Promise.resolve().then(work).then(resolve, reject).finally(() => { done = true; });
      };
    };
  });
}

function requireCurrentEnvelope() {
  if (raw.get(SEALED_KEY) !== loadedEnvelope) throw Error(changedElsewhere);
}

function saveEnvelope(envelope) {
  requireCurrentEnvelope();
  raw.set(SEALED_KEY, envelope);
  loadedEnvelope = envelope;
}

// A clean tab can adopt a newer snapshot. Never replace edits made while decrypting.
export async function refreshEncrypted() {
  if (mode !== 'unlocked' || raw.get(SEALED_KEY) === loadedEnvelope) return false;
  return sealedLock(async () => {
    const envelope = raw.get(SEALED_KEY);
    if (mode !== 'unlocked' || envelope === loadedEnvelope) return false;
    if (hasUnsavedChanges() || !envelope) throw Error(changedElsewhere);
    const key = activeKey;
    const rotation = pendingRotationOf(envelope);
    let payload, photos;
    try {
      payload = JSON.parse(await openAtRest(key, envelope));
      const live = await resolveLivePhotos(await readRawPhotos(), key, rotation);
      photos = await Promise.all(live.map(record => decryptPhotoRecord(key, record)));
    } catch { throw Error(changedElsewhere); }
    if (mode !== 'unlocked' || key !== activeKey || hasUnsavedChanges() ||
        raw.get(SEALED_KEY) !== envelope) throw Error(changedElsewhere);
    memory = new Map(payload.entries);
    revision = payload.revision ?? 0;
    loadedEnvelope = envelope;
    pendingRotation = rotation;
    pendingRotationPhotos = rotation ? pendingRotationPhotosOf(envelope) : null;
    photoMemory.clear();
    unsealedPhotos.clear();
    for (const photo of photos) photoMemory.set(photo.id, photo);
    emit();
    return true;
  });
}

// ---------- encrypted commit ----------
async function commitMemory() {
  if (!activeKey || !(mode === 'unlocked' || mode === 'locking')) return;
  requireCurrentEnvelope();
  const key = activeKey;
  const payload = JSON.stringify({ revision: revision + 1, entries: [...memory.entries()] });
  let envelope = await sealAtRest(key, salt, payload, iterations);
  // Verify the round trip before touching the committed copy.
  const check = JSON.parse(await openAtRest(key, envelope));
  if (JSON.stringify(check) !== payload) throw Error('The encrypted save could not be verified.');
  if (pendingRotation) envelope = withPendingRotation(envelope, pendingRotation);
  raw.set(STAGING_KEY, envelope);
  const staged = raw.get(STAGING_KEY);
  if (staged !== envelope) throw Error(changedElsewhere);
  JSON.parse(await openAtRest(key, staged));
  saveEnvelope(staged);
  raw.remove(STAGING_KEY);
  revision += 1;
  lastWriteError = null;
  if (dirtyData) { dirtyData = false; noteChange(); }
  if (!pendingPhotos.size && !lastPhotoError) unsaved = false;
  // The encrypted collection is already saved. A reseal failure is reported, but it must not
  // undo that save or leave later watch and Wishlist edits only in memory.
  if ((unsealedPhotos.size || needsResealing) && globalThis.indexedDB && (mode === 'unlocked' || mode === 'locking') && activeKey) {
    if (!(await resealAllPlainPhotos(activeKey))) {
      markNeedsResealing();
      showSaveError(RESEAL_MESSAGE);
    }
  }
}

function scheduleCommit() {
  pendingCommits++;
  writes = writes.catch(() => {}).then(() => sealedLock(commitMemory))
    .catch(error => {
      lastWriteError = error.message;
      if (lastWriteError === changedElsewhere) showSaveError(lastWriteError);
      emit();
    })
    .finally(() => { pendingCommits--; });
  return writes;
}

export async function flush() {
  if (pendingRotation && activeKey && (mode === 'unlocked' || mode === 'locking') && !keyChangeInProgress) {
    const finish = writes.catch(() => {}).then(() => sealedLock(async () => { requireCurrentEnvelope(); await finishPendingRotation(); }));
    writes = finish.catch(() => {});
    await finish;
  }
  let previous;
  do { previous = writes; await previous.catch(() => {}); } while (previous !== writes);
  if ((lastWriteError || lastPhotoError) && activeKey && (mode === 'unlocked' || mode === 'locking') && !keyChangeInProgress) {
    // An earlier save failed. Retry it now from the current in-memory data (records and every photo)
    // so a temporary problem such as full storage does not block saving forever.
    const retry = writes.catch(() => {}).then(() => sealedLock(async () => {
      requireCurrentEnvelope();
      await finishPendingRotation();
      let photoRewriteError = null;
      if (globalThis.indexedDB) {
        try {
          const sealed = [];
          for (const record of photoMemory.values()) sealed.push(await encryptPhotoRecord(record));
          await replaceRawPhotos(sealed);
        } catch (error) {
          // Keep going so the encrypted collection is still saved. The photo failure is reported after.
          photoRewriteError = error;
        }
      }
      await commitMemory();
      if (photoRewriteError) {
        if (needsResealing || unsealedPhotos.size) throw Error(RESEAL_MESSAGE);
        throw photoRewriteError;
      }
    }));
    writes = retry.catch(error => { lastWriteError = error.message; emit(); });
    try { await retry; lastWriteError = null; if (!needsResealing && !unsealedPhotos.size) { lastPhotoError = null; unsaved = false; } }
    catch (error) { lastWriteError = error.message; }
  }
  const err = lastWriteError || lastPhotoError;
  if (err) throw Error(err);
}
pendingCount = () => pendingPhotos.size;

function scrubPlaintext() {
  for (const key of raw.keys()) {
    if (isPrivateKey(key)) raw.remove(key);
  }
  try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* session storage may be unavailable */ }
}

function plaintextEntries() {
  const entries = [];
  for (const key of raw.keys()) {
    if (isPrivateKey(key)) entries.push([key, raw.get(key)]);
  }
  return entries;
}

export function isEncrypted() {
  if (!installed) return false;
  const value = raw.get(SEALED_KEY);
  return value !== null && isAtRestEnvelope(value);
}


let stagingRecovery = null;
let photosLockedPending = false;

export function photosLockedByInterruptedSetup() {
  if (!photosLockedPending) return false;
  try {
    const sealed = raw.get(SEALED_KEY);
    const staging = raw.get(STAGING_KEY);
    return sealed === null && staging !== null && isAtRestEnvelope(staging);
  } catch { return true; }
}

async function stagingChangeRunningElsewhere() {
  const api = globalThis.navigator?.locks;
  if (!api?.query) return false;
  try {
    const q = await api.query();
    const held = q.held || [];
    if (held.some(item => item?.name === SEALED_KEY)) return true;
    const tabs = held.filter(item => item?.name === 'mrtictoctalk:vault-open' || item?.name === 'mrtictoctalk:vault-v55-tab');
    // This one page holds both mrtictoctalk:vault-open and mrtictoctalk:vault-v55-tab, so count pages, not lock entries.
    if (tabs.length && tabs.every(item => typeof item.clientId === 'string' && item.clientId)) {
      return new Set(tabs.map(item => item.clientId)).size > 1;
    }
    return tabs.length > 1;
  } catch { return true; }
}

export async function settleStagingRecovery() {
  if (stagingRecovery !== 'photos') return;
  if (await stagingChangeRunningElsewhere()) { photosLockedPending = true; return; }
  let records;
  try { records = await readRawPhotos(); }
  catch { photosLockedPending = true; return; }
  if (records.some(record => record?.sealed)) {
    photosLockedPending = true;
    showInterruptedPhotoNotice();
    return;
  }
  try { raw.remove(STAGING_KEY); } catch { photosLockedPending = true; return; }
  stagingRecovery = null;
  photosLockedPending = false;
}

function showInterruptedPhotoNotice() {
  if (typeof document === 'undefined' || !document.body) return;
  if (document.getElementById('vault-photo-restore')) return;
  const box = make('div', undefined, 'vault-photo-restore surface');
  box.id = 'vault-photo-restore';
  box.setAttribute('role', 'status');
  const text = make('p', 'Your photos are locked from an interrupted passphrase setup. Enter that passphrase to restore them.');
  const input = make('input');
  input.type = 'password';
  input.id = 'vault-photo-restore-passphrase';
  input.autocomplete = 'current-password';
  const button = make('button', 'Restore photos', 'primary');
  button.type = 'button';
  const message = make('p', '', 'vault-lock-message');
  message.setAttribute('role', 'alert');
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await restoreInterruptedPhotos(input.value);
      box.remove();
    } catch (error) {
      message.textContent = error?.message ?? String(error);
    } finally { button.disabled = false; }
  });
  box.append(text, input, button, message);
  document.body.prepend(box);
}

async function updateRestoredPhotos(restored) {
  const sameSealed = (now, before) => Boolean(now && now.sealed && now.iv === before.iv && now.data === before.data);
  const matching = current => {
    const byId = new Map(current.map(record => [record.id, record]));
    return restored.filter(({ before }) => sameSealed(byId.get(before.id), before)).map(({ after }) => after);
  };
  let appliedInTransaction = false;
  const db = await openPhotoDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite');
      const store = tx.objectStore('photos');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
      const request = nativePhotos.getAll.call(store);
      // Runs inside the same readwrite transaction, so no other write can land between the check and the update.
      request.onsuccess = () => {
        appliedInTransaction = true;
        for (const after of matching(request.result || [])) nativePhotos.put.call(store, after);
      };
    });
  } finally { db.close(); }
  if (!appliedInTransaction) {
    // Stores whose read request does not report success separately: recheck, then update only matching sealed photos.
    for (const after of matching(await readRawPhotos())) await writePhotoRecord(after);
  }
}

export async function restoreInterruptedPhotos(passphrase) {
  // Same lock as the other encrypted writes, so a restore cannot interleave with them.
  return sealedLock(() => restoreInterruptedPhotosUnderLock(passphrase));
}

async function restoreInterruptedPhotosUnderLock(passphrase) {
  const staging = raw.get(STAGING_KEY);
  if (raw.get(SEALED_KEY) !== null || staging === null || !isAtRestEnvelope(staging)) {
    throw Error('There are no locked photos to restore.');
  }
  let opened;
  try { opened = await unlockAtRest(staging, passphrase); }
  catch (error) { throw error; }
  const snapshot = (await readRawPhotos()).filter(record => record?.sealed);
  const restored = [];
  for (const record of snapshot) restored.push({ before: record, after: await decryptPhotoRecord(opened.key, record) });
  // Update only the sealed photos that are still exactly as they were read. A photo added meanwhile stays,
  // and a photo deleted meanwhile is not brought back.
  if (globalThis.indexedDB && restored.length) await updateRestoredPhotos(restored);
  raw.remove(STAGING_KEY);
  stagingRecovery = null;
  photosLockedPending = false;
  return status();
}

function keepDamagedSealedCopy(sealed) {
  // Never overwrite a damaged copy saved by an earlier recovery. Keep each distinct copy.
  const existing = [];
  for (const key of raw.keys()) {
    if (key === DAMAGED_SEALED_KEY || key.startsWith(DAMAGED_SEALED_KEY + ':')) existing.push(key);
  }
  if (existing.some(key => raw.get(key) === sealed)) return;
  if (!existing.includes(DAMAGED_SEALED_KEY)) { raw.set(DAMAGED_SEALED_KEY, sealed); return; }
  let n = 2;
  while (existing.includes(DAMAGED_SEALED_KEY + ':' + n)) n++;
  raw.set(DAMAGED_SEALED_KEY + ':' + n, sealed);
}

async function openSealedOrStaging(passphrase) {
  const sealed = raw.get(SEALED_KEY);
  const staging = raw.get(STAGING_KEY);
  const stagingValid = staging !== null && isAtRestEnvelope(staging);
  let sealedError = null;
  if (sealed !== null && isAtRestEnvelope(sealed)) {
    try {
      const opened = await unlockAtRest(sealed, passphrase);
      return { envelope: sealed, opened, recovered: false };
    } catch (error) { sealedError = error; }
  }
  // Staging is used only when the sealed key is missing, or present but damaged or unreadable as an envelope.
  // If the sealed key is a readable envelope that failed to open, that is a wrong passphrase or changed data,
  // and an older staging copy must never replace it.
  let sealedUnreadable = sealed !== null && !isAtRestEnvelope(sealed);
  if (sealed !== null && !sealedUnreadable) {
    try { readAtRestHeader(sealed); } catch { sealedUnreadable = true; }
  }
  if (sealed !== null && !sealedUnreadable && sealedError) throw sealedError;
  if (stagingValid && (sealed === null || sealedUnreadable)) {
    try {
      const opened = await unlockAtRest(staging, passphrase);
      if (sealed !== null) keepDamagedSealedCopy(sealed);
      raw.set(SEALED_KEY, staging);
      if (raw.get(SEALED_KEY) !== staging) throw Error('The saved Vault did not match after saving.');
      // Keep the staging copy until a later startup proves the saved sealed key itself opens.
      return { envelope: staging, opened, recovered: true };
    } catch (error) {
      if (sealedError) throw sealedError;
      throw error;
    }
  }
  if (sealedError) throw sealedError;
  throw Error('Your Vault could not be opened. Both saved copies were kept.');
}

export function install(storage = globalThis.localStorage) {
  if (installed) return status();
  installStorage(storage);
  installPhotos();
  // installStorage and installPhotos replace prototype methods, so put the load guard back on top
  // before anything else can run. The guard stays active until a successful unlock or a plain Vault.
  globalThis.__vaultWriteGuard?.reapply?.();
  globalThis.__vaultLoadGuard?.reapply?.();
  installed = true;
  // Keep a valid staging copy until it is proven unnecessary. A sealed key that only looks valid is not proof.
  try {
    if (raw.get(SEALED_KEY) !== null && isAtRestEnvelope(raw.get(SEALED_KEY))) mode = 'locked';
    const sealed = raw.get(SEALED_KEY);
    const staging = raw.get(STAGING_KEY);
    const sealedLooksValid = mode === 'locked' && sealed !== null && isAtRestEnvelope(sealed);
    const stagingValid = staging !== null && isAtRestEnvelope(staging);
    stagingRecovery = null;
    photosLockedPending = false;
    if (sealedLooksValid) {
      mode = 'locked';
      if (staging !== null && !stagingValid) raw.remove(STAGING_KEY);
      // If plaintext survived a crash between commit and scrub, finish the scrub now.
      scrubPlaintext();
    } else if (sealed !== null) {
      if (stagingValid) {
        mode = 'locked';
        stagingRecovery = 'damaged';
      } else if (staging !== null && !stagingValid) {
        raw.remove(STAGING_KEY);
      }
    } else if (staging !== null && !stagingValid) {
      raw.remove(STAGING_KEY);
    } else if (stagingValid) {
      stagingRecovery = 'photos';
      photosLockedPending = true;
    }
  } catch (err) {
    // A failed sealed-key read must not leave mode 'plain' and lift the write block.
    mode = 'locked';
    throw err;
  }
  if (mode === 'locked') ensureV55TabLock().catch(() => {});
  setBeforeExclusive(() => mode === 'unlocked' ? flush() : Promise.resolve());
  return status();
}

async function enableEncryptionCore(passphrase) {
  if (!installed) install();
  return sealedLock(() => enableUnderLock(passphrase));
}

async function enableUnderLock(passphrase) {
  if (mode !== 'plain' || raw.get(SEALED_KEY) !== null) throw Error('Passphrase protection is already on.');
  // Case B: an interrupted setup left sealed photos and the only staging key that can open them.
  const stagingNow = raw.get(STAGING_KEY);
  if (stagingNow !== null && isAtRestEnvelope(stagingNow)) {
    throw Error('Your photos are locked from an interrupted passphrase setup. Restore photos first. Nothing was changed.');
  }
  // Take the one tab lock before anything is encrypted or written, so a refusal changes nothing.
  const tabLock = await acquireUnlockedTabLock();
  if (!tabLock.ok) throw Object.assign(Error(tabLock.message || VAULT_OPEN_IN_OTHER_TAB), { code: 'VAULT_OPEN_IN_OTHER_TAB' });
  try {
    const newSalt = randomBytes(SALT_BYTES);
    const key = await deriveKey(passphrase, newSalt, ITERATIONS);
    const entries = plaintextEntries();
    const photos = await readRawPhotos();
    const previousKey = activeKey;
    activeKey = key;
    let sealedPhotos;
    try { sealedPhotos = await Promise.all(photos.filter(p => !p.sealed).map(record => encryptPhotoRecord(record))); }
    catch (error) { activeKey = previousKey; throw error; }
    const payload = JSON.stringify({ revision: 1, entries });
    const envelope = await sealAtRest(key, newSalt, payload, ITERATIONS);
    // Verify: decrypt and compare with the originals before anything is replaced.
    const decoded = JSON.parse(await openAtRest(key, envelope));
    if (JSON.stringify(decoded.entries) !== JSON.stringify(entries)) { activeKey = previousKey; throw Error('Encryption could not be verified. Nothing was changed.'); }
    for (let i = 0; i < sealedPhotos.length; i++) {
      const back = await decryptPhotoRecord(key, sealedPhotos[i]);
      const original = photos.filter(p => !p.sealed)[i];
      if (back.full.size !== original.full.size || back.thumb.size !== original.thumb.size) {
        activeKey = previousKey; throw Error('Photo encryption could not be verified. Nothing was changed.');
      }
    }
    try {
      raw.set(STAGING_KEY, envelope);
      JSON.parse(await openAtRest(key, raw.get(STAGING_KEY)));
    } catch (error) {
      activeKey = previousKey;
      try { raw.remove(STAGING_KEY); } catch { /* ignore */ }
      throw Error('Could not save the encrypted Vault. Your data is unchanged. ' + error.message);
    }
    // Swap photos first; if this fails the committed plaintext is untouched and staging is removed.
    const plainPhotos = photos;
    try { if (sealedPhotos.length || photos.length) await replaceRawPhotos(sealedPhotos); }
    catch (error) {
      activeKey = previousKey;
      try { raw.remove(STAGING_KEY); } catch { /* ignore */ }
      throw Error('Could not encrypt your photos. Your data is unchanged. ' + error.message);
    }
    try {
      if (raw.get(STAGING_KEY) !== envelope) throw Error(changedElsewhere);
      saveEnvelope(envelope);
    } catch (error) {
      activeKey = previousKey;
      try { await replaceRawPhotos(plainPhotos); raw.remove(STAGING_KEY); } catch { /* ignore */ }
      throw Error('Could not save the encrypted Vault. Your data is unchanged. ' + error.message);
    }
    raw.remove(STAGING_KEY);
    scrubPlaintext();
    memory = new Map(entries);
    photoMemory.clear();
    unsealedPhotos.clear();
    for (const record of photos) photoMemory.set(record.id, record);
    salt = newSalt;
    iterations = ITERATIONS;
    revision = 1;
    readOnlyNoLocks = !tabLock.supported && typeof window !== 'undefined' && typeof document !== 'undefined';
    mode = 'unlocked';
    unsaved = false;
    emit();
    return status();
  } catch (error) {
    // Nothing was enabled, so do not keep the one tab lock held.
    if (mode === 'plain') releaseUnlockedTabLock();
    throw error;
  }
}

export async function unlock(passphrase, { allowIncompletePhotoRecovery = false } = {}) {
  if (mode === 'locking') await writes.catch(() => {});
  return sealedLock(() => unlockUnderLock(passphrase, allowIncompletePhotoRecovery));
}

async function unlockUnderLock(passphrase, allowIncompletePhotoRecovery) {
  unlockInProgress = true;
  lockRequestedDuringUnlock = false;
  try {
  if (mode !== 'locked') throw Error('The Vault is not locked.');
  const tabLock = await acquireUnlockedTabLock();
  if (!tabLock.ok) throw Object.assign(Error(tabLock.message || VAULT_OPEN_IN_OTHER_TAB), { code: 'VAULT_OPEN_IN_OTHER_TAB' });
  const isReadOnly = !tabLock.supported && typeof window !== 'undefined' && typeof document !== 'undefined';
  try {
  const chosen = await openSealedOrStaging(passphrase);
  const envelope = chosen.envelope;
  const opened = chosen.opened;
  const payload = JSON.parse(opened.text);
  loadedEnvelope = envelope;
  // Startup recovery. A committed rotation named by the envelope is finished now; shadow copies that no
  // committed envelope refers to are orphans from a rotation that stopped before its commit and are removed.
  const rotationId = pendingRotationOf(envelope);
  let incompleteRecovery = false;
  pendingRotation = rotationId;
  pendingRotationPhotos = rotationId ? pendingRotationPhotosOf(envelope) : null;
  // A missing or undecryptable expected photo fails the unlock: the Vault stays locked and the marker stays armed.
  if (rotationId) {
    try { await finishPendingRotation(opened.key, { strict: true }); }
    catch (error) {
      if (!error?.photoRotationIncomplete || !allowIncompletePhotoRecovery) {
        pendingRotation = null;
        pendingRotationPhotos = null;
        memory = new Map();
        photoMemory.clear();
        unsealedPhotos.clear();
        if (error?.photoRotationIncomplete) {
          throw Object.assign(Error('One or more of your owner photos is missing or cannot be decrypted after a passphrase change, ' +
            'for example because the browser cleared stored photos. Your watches are safe. You can try again, or choose Unlock anyway to open your watches and keep every photo that can still be read.'), {
            code: 'PHOTO_RECOVERY_INCOMPLETE', cause: error });
        }
        throw error;
      }
      // Explicit opt-in only: open the watches, drop the unfinished photo check and every shadow copy,
      // and keep only the photos that decrypt with the current key.
      incompleteRecovery = true;
    }
  }
  if (!isReadOnly) {
    if (incompleteRecovery) {
      await deleteOrphanShadows();
      const envelopeNow = raw.get(SEALED_KEY);
      if (envelopeNow !== null && pendingRotationOf(envelopeNow)) saveEnvelope(withPendingRotation(envelopeNow, null));
      pendingRotation = null;
      pendingRotationPhotos = null;
    } else await deleteOrphanShadows(pendingRotation);
  }
  const stored = await readRawPhotos();
  const photos = incompleteRecovery ? stored.filter(isLivePhotoRecord) : await resolveLivePhotos(stored, opened.key, pendingRotation);
  unsealedPhotos.clear();
  const decrypted = [];
  for (const record of photos) {
    if (incompleteRecovery && !(await canDecryptPhoto(opened.key, record, record.id))) {
      try { await deletePhotoRecord(record.id); } catch { /* unreadable copy stays unused */ }
      continue;
    }
    const plainPhoto = await decryptPhotoRecord(opened.key, record);
    decrypted.push(plainPhoto);
    if (!isReadOnly && !chosen.recovered && !record.sealed && globalThis.indexedDB) {
      try {
        await sealAndVerifyPhoto(plainPhoto, opened.key);
      } catch {
        unsealedPhotos.set(plainPhoto.id, plainPhoto);
      }
    }
  }
  if (lockRequestedDuringUnlock || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
    memory = new Map();
    photoMemory.clear();
    activeKey = null;
    salt = null;
    mode = 'locked';
    unsaved = false;
    dirtyData = false;
    readOnlyNoLocks = false;
    releaseUnlockedTabLock();
    emit();
    return status();
  }
  memory = new Map(payload.entries);
  photoMemory.clear();
  for (const record of decrypted) photoMemory.set(record.id, record);
  activeKey = opened.key;
  salt = opened.salt;
  iterations = opened.iterations;
  revision = payload.revision ?? 0;
  readOnlyNoLocks = isReadOnly;
  mode = 'unlocked';
  needsResealing = !isReadOnly && unsealedPhotos.size > 0;
  unsaved = !isReadOnly && unsealedPhotos.size > 0;
  dirtyData = false;
  lastWriteError = null;
  lastPhotoError = (!isReadOnly && unsealedPhotos.size) ? RESEAL_MESSAGE : null;
  if (needsResealing) showSaveError(RESEAL_MESSAGE);
  if (!isReadOnly) {
    scrubPlaintext();
    reserveBackupTracking();
  }
  try {
    const stagingLeft = raw.get(STAGING_KEY);
    if (!chosen.recovered && stagingLeft !== null && raw.get(SEALED_KEY) === envelope) raw.remove(STAGING_KEY);
  } catch { /* Keep staging if it cannot be removed safely. */ }
  globalThis.__vaultLoadGuard?.release?.();
  emit();
  return status();
  } catch (error) {
    releaseUnlockedTabLock();
    readOnlyNoLocks = false;
    throw error;
  }
  } finally {
    unlockInProgress = false;
    lockRequestedDuringUnlock = false;
  }
}

const saveFailedMessage = error =>
  'Your Vault was NOT locked because your latest changes could not be saved securely: ' + (error?.message ?? error) +
  ' Your Vault is still open with your changes. Free up storage or fix the problem, then lock again.';

export async function lock() {
  if (mode !== 'unlocked') return status();
  if (noteDeferredLock()) return status();
  if (keyChangeInProgress) throw Error('Wait for the passphrase change to finish before locking.');
  if (disableInProgress) throw Error('Wait for protection turn off to finish before locking.');
  mode = 'locking';
  try {
    // Save first. If the encrypted save fails, keep the session and all unsaved changes in memory.
    await flush();
    if (activeKey && globalThis.indexedDB && !(await resealAllPlainPhotos(activeKey))) throw Error(RESEAL_MESSAGE);
    if (needsResealing || unsealedPhotos.size) throw Error(RESEAL_MESSAGE);
  } catch (error) {
    if (mode === 'locking') mode = 'unlocked';
    emit();
    throw Error(saveFailedMessage(error));
  }
  const key = activeKey;
  memory = new Map();
  photoMemory.clear();
  unsealedPhotos.clear();
  salt = null;
  mode = 'locked';
  await writes.catch(() => {});
  if (mode === 'locked' && activeKey === key) activeKey = null;
  if (mode === 'locked') globalThis.__vaultLoadGuard?.hold?.();
  readOnlyNoLocks = false;
  releaseUnlockedTabLock();
  emit();
  return status();
}

// Turns protection off after checking the passphrase, restoring plaintext storage.
async function disableEncryptionCore(passphrase) {
  if (disableInProgress) throw Error('Protection is already being turned off.');
  if (mode === 'locked') await unlock(passphrase);
  if (mode !== 'unlocked') throw Error('Passphrase protection is not on.');
  const header = readAtRestHeader(raw.get(SEALED_KEY));
  const check = await deriveKey(passphrase, header.salt, header.iterations);
  await openAtRest(check, raw.get(SEALED_KEY));
  await flush();
  return sealedLock(disableUnderLock);
}

async function disableUnderLock() {
  requireCurrentEnvelope();
  await finishPendingRotation();
  // Lock Vault, including auto lock, can run while this request waits for the lock.
  // Locking clears the in memory records, so turning protection off now would save an empty
  // Vault over the stored copy. Stop before anything is written and keep protection on.
  if (mode !== 'unlocked' || !activeKey) {
    throw Error('Passphrase protection is still on because the Vault was locked before it could be turned off. Unlock the Vault and try again.');
  }
  disableInProgress = true;
  // Plaintext copies written by this run. Cleanup after a failure removes a copy only while it is still
  // exactly what this run wrote, so a save confirmed by another tab in the meantime survives.
  const written = new Map();
  const removeOwnCopies = () => {
    for (const [key, value] of written) {
      try { if (raw.get(key) === value) raw.remove(key); } catch { /* Left for the next startup scrub. */ }
    }
  };
  try {
    const entries = [...memory.entries()];
    const photos = [...photoMemory.values()];
    try {
      for (const [key, value] of entries) {
        raw.set(key, value);
        written.set(key, String(value));
      }
      await replaceRawPhotos(photos);
      requireCurrentEnvelope();
    } catch (error) {
      removeOwnCopies();
      throw error;
    }
    // Another tab may have opened the app and scrubbed the plaintext copies, or saved over them, while the
    // photo step was pending. Removing the envelope then would lose data, so keep it and report failure.
    let photosIntact = true;
    if (globalThis.indexedDB) {
      const stored = await readRawPhotos();
      const live = stored.filter(record => !record?.sealed);
      photosIntact = live.length === photos.length && photos.every(record => live.some(item => item.id === record.id));
    }
    // Key check is synchronous and runs last, right before the envelope is removed.
    const intact = entries.every(([key, value]) => raw.get(key) === String(value));
    if (!intact || !photosIntact || mode !== 'unlocked' || !activeKey) {
      removeOwnCopies();
      throw Error('Passphrase protection is still on because the Vault changed while it was being turned off. Your data is unchanged. Reload and try again.');
    }
    raw.remove(SEALED_KEY);
    loadedEnvelope = null;
    raw.remove(STAGING_KEY);
    activeKey = null;
    memory = new Map();
    photoMemory.clear();
    unsealedPhotos.clear();
    mode = 'plain';
    readOnlyNoLocks = false;
    releaseUnlockedTabLock();
    emit();
    return status();
  } finally {
    disableInProgress = false;
  }
}

const simulatedCrash = () => Object.assign(Error('Simulated crash'), { simulatedCrash: true });

async function changePassphraseCore(current, next) {
  if (mode !== 'unlocked') throw Error('Unlock the Vault first.');
  if (keyChangeInProgress) throw Error('A passphrase change is already in progress.');
  const header = readAtRestHeader(raw.get(SEALED_KEY));
  await openAtRest(await deriveKey(current, header.salt, header.iterations), raw.get(SEALED_KEY));
  keyChangeInProgress = true;
  try {
    await flush();
    return await sealedLock(rotateUnderLock);
  } finally {
    keyChangeInProgress = false;
  }

  async function rotateUnderLock() {
    requireCurrentEnvelope();
    // Finish any earlier rotation that was committed but not yet promoted.
    await finishPendingRotation();
    if (pendingRotation) throw Error('Could not change the passphrase because an earlier passphrase change is still finishing. Your current passphrase and all of your data are unchanged.');
    await deleteOrphanShadows();
    const oldEnvelope = raw.get(SEALED_KEY);
    const newSalt = randomBytes(SALT_BYTES);
    const newKey = await deriveKey(next, newSalt, ITERATIONS);
    const unchanged = ' Your current passphrase and all of your data are unchanged.';

    // Prepare the new-key collection envelope and every new-key photo in memory, and verify each one.
    let newEnvelope, newPhotos;
    try {
      const payload = JSON.stringify({ revision: revision + 1, entries: [...memory.entries()] });
      newEnvelope = await sealAtRest(newKey, newSalt, payload, ITERATIONS);
      const check = JSON.parse(await openAtRest(newKey, newEnvelope));
      if (check.revision !== revision + 1 || JSON.stringify(check.entries) !== JSON.stringify([...memory.entries()])) {
        throw Error('The re-encrypted Vault could not be verified.');
      }
      newPhotos = [];
      for (const record of photoMemory.values()) {
        if (isShadowPhotoId(record.id)) continue;
        const sealed = await encryptPhotoRecord(record, newKey);
        const back = await decryptPhotoRecord(newKey, sealed);
        if (back.full.size !== record.full.size || back.thumb.size !== record.thumb.size) throw Error('A re-encrypted photo could not be verified.');
        newPhotos.push(sealed);
      }
    } catch (error) {
      throw Error('Could not change the passphrase.' + unchanged + ' ' + error.message);
    }

    const rotationId = Array.from(randomBytes(12), b => b.toString(16).padStart(2, '0')).join('');
    const shadows = newPhotos.map(record => ({ id: shadowPhotoId(rotationId, record.id), sealed: true, iv: record.iv, data: record.data }));

    // Phase 1: stage the new-key photos under rotation-scoped shadow keys. Live records are not touched.
    if (globalThis.indexedDB && shadows.length) {
      try {
        await applyPhotoChanges(shadows, []);
        if (_debug.simulateCrash === 'phase1') throw simulatedCrash();
        const stored = new Map((await readRawPhotos()).map(record => [record.id, record]));
        for (const shadow of shadows) {
          const saved = stored.get(shadow.id);
          if (!saved || saved.iv !== shadow.iv || saved.data !== shadow.data) throw Error('A staged photo could not be verified after saving.');
          await decryptPhotoAs(newKey, saved, shadowParts(shadow.id).photoId);
        }
      } catch (error) {
        if (error?.simulatedCrash) throw error;
        try { await applyPhotoChanges([], shadows.map(shadow => shadow.id)); } catch { /* orphans are removed on the next start */ }
        throw Error('Could not change the passphrase because your photos could not be re-encrypted.' + unchanged + ' ' + error.message);
      }
    }

    // Phase 2: the single atomic commit point. One localStorage write stores the new-key envelope with
    // pendingPhotoRotation. Once it lands, the new passphrase is the active passphrase.
    const rotatedDigests = [];
    for (const record of newPhotos) rotatedDigests.push(await rotationPhotoDigest(rotationId, record.id));
    const committedEnvelope = shadows.length ? withPendingRotation(newEnvelope, rotationId, rotatedDigests) : newEnvelope;
    try {
      JSON.parse(await openAtRest(newKey, committedEnvelope));
      saveEnvelope(committedEnvelope);
      if (raw.get(SEALED_KEY) !== committedEnvelope) throw Error('The saved Vault did not match after saving.');
      // An older staging copy belongs to the previous passphrase. Remove it so that passphrase cannot bring back an old Vault.
      try { raw.remove(STAGING_KEY); } catch { /* Checked again below. */ }
    } catch (error) {
      let restored = true;
      try { if (raw.get(SEALED_KEY) === committedEnvelope) saveEnvelope(oldEnvelope); } catch { restored = false; }
      try { raw.remove(STAGING_KEY); } catch { /* ignore */ }
      try { await applyPhotoChanges([], shadows.map(shadow => shadow.id)); } catch { /* orphans are removed on the next start */ }
      throw Error('Could not change the passphrase because the encrypted Vault could not be saved.' +
        (restored ? unchanged : ' Your data could not be restored automatically. Do not clear browser data; restore from a Full Vault bundle.') + ' ' + error.message);
    }
    activeKey = newKey; salt = newSalt; iterations = ITERATIONS;
    revision += 1;
    if (shadows.length) { pendingRotation = rotationId; pendingRotationPhotos = rotatedDigests; }
    if (_debug.simulateCrash === 'phase2') throw simulatedCrash();

    // Phase 3: promote the shadow copies. If this fails, the new passphrase is already active and
    // startup recovery (or the next save) finishes the promotion, so this is not reported as a failure.
    if (shadows.length) await finishPendingRotation(newKey);
    try { raw.remove(STAGING_KEY); } catch { /* ignore */ }
    unsaved = false;
    emit();
    return status();
  }
}

// Reads the committed encrypted envelope (and stored photos) back and confirms they decrypt with the
// current key and match what is in memory. Throws if anything is missing, unreadable or different.
export async function verifyPersisted() {
  if (mode === 'plain') return true;
  if (mode !== 'unlocked') throw Error('Unlock the Vault first.');
  await flush();
  const envelope = raw.get(SEALED_KEY);
  if (!envelope || !isAtRestEnvelope(envelope)) throw Error('The encrypted Vault could not be read back from storage.');
  let payload;
  try { payload = JSON.parse(await openAtRest(activeKey, envelope)); }
  catch { throw Error('The encrypted Vault in storage could not be decrypted.'); }
  const stored = new Map(payload.entries);
  if (stored.size !== memory.size) throw Error('The saved Vault does not match your current data.');
  for (const [key, value] of memory) {
    if (stored.get(key) !== value) throw Error('The saved Vault does not match your current data.');
  }
  if (globalThis.indexedDB) {
    const photos = await resolveLivePhotos(await readRawPhotos(), activeKey, pendingRotation);
    if (photos.length !== photoMemory.size) throw Error('The saved photos do not match your current photos.');
    for (const record of photos) {
      if (!photoMemory.has(record.id)) throw Error('The saved photos do not match your current photos.');
      if (!record.sealed) throw Error('A saved photo is not encrypted.');
      await decryptPhotoRecord(activeKey, record);
    }
  }
  return true;
}

export const hasUnsavedChanges = () => mode !== 'plain' && mode !== 'locked' &&
  Boolean(unsaved || pendingCommits || pendingPhotos.size || lastWriteError || lastPhotoError || keyChangeInProgress || disableInProgress);

// Test hooks (no secrets are exposed).
export const _debug = {
  hasActiveKey: () => activeKey !== null,
  memorySize: () => memory.size,
  photoCount: () => photoMemory.size,
  rawKeys: () => raw.keys(),
  enableEncryptionCore,
  changePassphraseCore,
  rawGet: key => raw.get(key),
  // Test hook: 'phase1' stops right after the shadow photo writes, 'phase2' right after the envelope commit.
  simulateCrash: null,
  pendingRotation: () => pendingRotation,
  reset: storage => {
    if (installed && storage) {
      const proto = Object.getPrototypeOf(storage);
      for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear']) proto[name] = native[name];
    }
    if (installed && globalThis.IDBObjectStore && nativePhotos.getAll) {
      for (const name of ['getAll', 'put', 'delete', 'clear']) IDBObjectStore.prototype[name] = nativePhotos[name];
    }
    loadedEnvelope = null; pendingCommits = 0;
    installed = false; mode = 'plain'; pendingRotation = null; pendingRotationPhotos = null; _debug.simulateCrash = null; lastWriteError = null; lastPhotoError = null; unsaved = false; keyChangeInProgress = false; disableInProgress = false; writes = Promise.resolve(); activeKey = null; memory = new Map(); photoMemory.clear(); unsealedPhotos.clear(); }
};
export { AT_REST_FORMAT };

function showSaveError(text) {
  if (typeof document === 'undefined') return;
  let node = document.getElementById('vault-save-error');
  if (!node) {
    node = make('p', '', 'vault-save-error');
    node.id = 'vault-save-error';
    node.setAttribute('role', 'alert');
    (document.getElementById('vault-security') ?? document.body).append(node);
  }
  node.textContent = text;
}

// ---------- lock screen and settings UI (safe DOM APIs only) ----------
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};

export const DISCLOSURES = [
  'If you forget your passphrase it cannot be recovered. Your Vault stays only on this device and there is no server copy. Keep a Full Vault bundle or encrypted backup somewhere safe.',
  'Encryption protects your saved data while the Vault is locked. It cannot protect an unlocked Vault from harmful scripts running on the same trusted site.',
  'The app deletes its own stored copies, but the browser and device control low level storage, so erased data may remain in browser or device storage until it is overwritten.'
];

// While the lock screen is shown, the rest of the page cannot be reached by keyboard, clicks or screen readers.
const inertBehindLock = new Set();
let lockScreenWatcher = null;
function syncInertBehindLock() {
  if (typeof document === 'undefined' || !document.body) return;
  const screen = document.getElementById('vault-lock-screen');
  if (screen) {
    for (const el of document.body.children) {
      if (el === screen) continue;
      // The boot error screen must stay usable above the lock screen, so Reload can be reached.
      if (el.id === 'vault-boot-error' || el.hasAttribute('data-vault-boot-error')) {
        if (inertBehindLock.has(el)) { el.inert = false; inertBehindLock.delete(el); }
        continue;
      }
      // Only elements this code made inert are restored later. Reapply if something cleared it.
      if (inertBehindLock.has(el)) { if (!el.inert) el.inert = true; continue; }
      if (el.inert) continue;
      el.inert = true;
      inertBehindLock.add(el);
    }
    return;
  }
  for (const el of inertBehindLock) el.inert = false;
  inertBehindLock.clear();
}
function watchLockScreen() {
  if (lockScreenWatcher || typeof MutationObserver === 'undefined' || !document.body) return;
  lockScreenWatcher = new MutationObserver(() => syncInertBehindLock());
  lockScreenWatcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] });
}

function lockScreen(onUnlocked) {
  let screen = document.getElementById('vault-lock-screen');
  if (mode !== 'locked') { screen?.remove(); syncInertBehindLock(); return; }
  if (screen) return;
  screen = make('div', undefined, 'vault-lock-screen surface');
  screen.id = 'vault-lock-screen';
  screen.setAttribute('role', 'dialog');
  screen.setAttribute('aria-modal', 'true');
  screen.setAttribute('aria-labelledby', 'vault-lock-title');
  const form = make('form');
  const title = make('h2', 'Your Vault is locked'); title.id = 'vault-lock-title';
  const label = make('label', 'Passphrase'); label.htmlFor = 'vault-unlock-passphrase';
  const input = make('input'); input.type = 'password'; input.id = 'vault-unlock-passphrase';
  input.autocomplete = 'current-password'; input.required = true;
  const button = make('button', 'Unlock', 'primary'); button.type = 'submit';
  const message = make('p', '', 'vault-lock-message'); message.setAttribute('role', 'alert');
  const anyway = make('button', 'Unlock anyway (keep watches, clear unfinished photo check)', 'secondary');
  anyway.type = 'button'; anyway.id = 'vault-unlock-anyway'; anyway.hidden = true;
  form.append(title, make('p', 'Enter your passphrase to open your collection on this device.'), label, input, button, message, anyway,
    make('p', DISCLOSURES[0]));
  const finishUnlock = result => {
    input.value = '';
    if (result?.locked || mode !== 'unlocked') {
      message.textContent = 'Locked because this page was hidden while unlocking. Enter your passphrase to unlock.';
      return;
    }
    screen.remove();
    syncInertBehindLock();
    onUnlocked?.();
  };
  anyway.addEventListener('click', async () => {
    anyway.disabled = true; button.disabled = true;
    message.textContent = 'Unlocking…';
    try { const res = await unlock(input.value, { allowIncompletePhotoRecovery: true }); finishUnlock(res); }
    catch (error) {
      message.textContent = error.message;
      if (error?.code !== 'PHOTO_RECOVERY_INCOMPLETE') anyway.hidden = true;
      input.select();
    } finally { anyway.disabled = false; button.disabled = false; }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    button.disabled = true;
    message.textContent = 'Unlocking…';
    try {
      const res = await unlock(input.value);
      finishUnlock(res);
    } catch (error) {
      message.textContent = error.message;
      anyway.hidden = error?.code !== 'PHOTO_RECOVERY_INCOMPLETE';
      input.select();
    }
    finally { button.disabled = false; }
  });
  screen.append(form);
  document.body.append(screen);
  watchLockScreen();
  syncInertBehindLock();
  input.focus();
  isVaultOpenInAnotherTab().then(open => {
    if (open && screen.isConnected && !message.textContent) message.textContent = VAULT_OPEN_IN_OTHER_TAB;
  }).catch(() => {});
}

function settingsPanel() {
  const settings = document.getElementById('clear-history')?.closest('.surface');
  if (!settings || document.getElementById('vault-security')) return;
  const box = make('div', undefined, 'vault-security'); box.id = 'vault-security';
  const heading = make('h3', 'Vault lock and encryption');
  const state = make('p'); state.id = 'vault-security-state'; state.setAttribute('role', 'status');
  const pausedNote = make('p', PAUSED_PROTECTION_MESSAGE); pausedNote.id = 'vault-security-paused';
  const exitNote = make('p', 'To move to an unprotected Vault, save a Full Vault backup, use Erase All, then import that backup.'); exitNote.id = 'vault-security-exit-note';
  const field = (id, text) => {
    const label = make('label', text); label.htmlFor = id;
    const input = make('input'); input.type = 'password'; input.id = id; input.autocomplete = 'new-password';
    return [label, input];
  };
  const [passLabel, pass] = field('vault-passphrase', 'Passphrase (at least 8 characters)');
  const [confirmLabel, confirm] = field('vault-passphrase-confirm', 'Repeat passphrase');
  const enable = make('button', 'Turn on passphrase protection', 'primary'); enable.type = 'button';
  const disable = make('button', 'Turn off passphrase protection', 'secondary'); disable.type = 'button';
  const lockNow = make('button', 'Lock Vault', 'secondary'); lockNow.type = 'button';
  // Phase 2: change passphrase without turning protection off.
  const changeBox = make('details', undefined, 'vault-change-passphrase'); changeBox.id = 'vault-change-passphrase';
  const changeSummary = make('summary', 'Change passphrase');
  const changeForm = make('form'); changeForm.id = 'vault-change-passphrase-form'; changeForm.autocomplete = 'off';
  const changeField = (id, text, autocomplete) => {
    const label = make('label', text); label.htmlFor = id;
    const input = make('input'); input.type = 'password'; input.id = id; input.autocomplete = autocomplete;
    return [label, input];
  };
  const [curLabel, curPass] = changeField('vault-current-passphrase', 'Current passphrase', 'current-password');
  const [newLabel, newPass] = changeField('vault-new-passphrase', 'New passphrase (at least 8 characters)', 'new-password');
  const [againLabel, againPass] = changeField('vault-new-passphrase-confirm', 'Repeat new passphrase', 'new-password');
  const changeButton = make('button', 'Change passphrase', 'secondary'); changeButton.type = 'submit';
  const changeNote = make('p', 'Your Vault, photos and records are re-encrypted with the new passphrase. If anything fails, your current passphrase and all of your data stay unchanged. A lost passphrase cannot be recovered.');
  changeNote.id = 'vault-change-passphrase-note';
  changeForm.append(changeNote, curLabel, curPass, newLabel, newPass, againLabel, againPass, changeButton);
  changeBox.append(changeSummary, changeForm);
  const autoLabel = make('label', 'Auto-lock after inactivity'); autoLabel.htmlFor = 'vault-autolock';
  const auto = make('select'); auto.id = 'vault-autolock';
  for (const [value, text] of [[1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [0, 'Never (lock only manually)']]) {
    const option = make('option', text); option.value = String(value); auto.append(option);
  }
  const feedback = make('p'); feedback.setAttribute('role', 'status');
  const notes = make('ul');
  for (const text of DISCLOSURES) notes.append(make('li', text));
  box.append(heading, state, pausedNote, exitNote, passLabel, pass, confirmLabel, confirm, enable, lockNow, disable, changeBox, autoLabel, auto, feedback, notes);
  settings.append(box);

  const refresh = () => {
    const s = status();
    state.textContent = s.mode === 'plain' ? 'Passphrase protection is off. Your Vault is stored without encryption on this device.'
      : s.locked ? 'Your Vault is locked and encrypted.' : 'Passphrase protection is on. Your Vault is encrypted on this device.';
    enable.hidden = enable.disabled = true;
    confirmLabel.hidden = confirm.hidden = true;
    passLabel.hidden = pass.hidden = true;
    disable.hidden = disable.disabled = true;
    changeBox.hidden = true;
    exitNote.hidden = s.mode === 'plain';
    lockNow.hidden = s.mode !== 'unlocked';
    autoLabel.hidden = auto.hidden = s.mode === 'plain';
    auto.disabled = s.mode === 'plain';
    auto.value = String(s.autoLockMinutes);
    if (s.lastWriteError) feedback.textContent = 'A recent encrypted save failed: ' + s.lastWriteError;
  };
  subscribe(refresh);
  refresh();

  const run = async task => {
    try { feedback.textContent = await task() ?? ''; }
    catch (error) { feedback.textContent = error.message; }
    finally { pass.value = ''; confirm.value = ''; refresh(); }
  };
  enable.addEventListener('click', () => run(async () => {
    if (pass.value !== confirm.value) throw Error('The passphrases did not match. Nothing was changed.');
    if (!window.confirm('Turn on passphrase protection? Your saved Vault data will be encrypted on this device and older unencrypted copies will be removed. If you forget the passphrase it cannot be recovered.')) return 'Cancelled. Nothing was changed.';
    feedback.textContent = 'Encrypting your Vault…';
    await enableEncryption(pass.value);
    return 'Passphrase protection is on. Your Vault is encrypted and older unencrypted copies were removed.';
  }));
  disable.addEventListener('click', () => run(async () => {
    if (!window.confirm('Turn off passphrase protection? Your Vault will be stored without encryption on this device.')) return 'Cancelled.';
    await disableEncryption(pass.value);
    return 'Passphrase protection is off.';
  }));
  changeForm.addEventListener('submit', event => {
    event.preventDefault();
    run(async () => {
      try {
        if (!curPass.value) throw Error('Enter your current passphrase. Nothing was changed.');
        if (newPass.value.length < 8) throw Error('Use a new passphrase of at least 8 characters. Nothing was changed.');
        if (newPass.value !== againPass.value) throw Error('The new passphrases did not match. Nothing was changed.');
        if (newPass.value === curPass.value) throw Error('Choose a new passphrase that is different from your current one. Nothing was changed.');
        feedback.textContent = 'Changing your passphrase and re-encrypting your Vault…';
        changeButton.disabled = true;
        try { await changePassphrase(curPass.value, newPass.value); }
        catch (error) {
          if (/Wrong passphrase/.test(error?.message ?? '')) throw Error('Your current passphrase is not correct. Nothing was changed.');
          throw error;
        } finally { changeButton.disabled = false; }
        changeBox.open = false;
        return 'Your passphrase was changed. Your Vault and photos are now encrypted with the new passphrase, and all of your data is unchanged. Use the new passphrase from now on, including for unlocking.';
      } finally {
        curPass.value = ''; newPass.value = ''; againPass.value = '';
      }
    });
  });
  lockNow.addEventListener('click', () => run(async () => {
    await lock();
    lockScreen(() => window.dispatchEvent(new CustomEvent('vault-unlocked')));
    return '';
  }));
  auto.addEventListener('change', () => run(async () => { setAutoLockMinutes(Number(auto.value)); return 'Auto-lock setting saved.'; }));
}

let timer = null;
function armAutoLock(onLocked) {
  clearTimeout(timer);
  if (mode !== 'unlocked') return;
  const minutes = readSettings().autoLockMinutes;
  if (!minutes) return;
  timer = setTimeout(async () => {
    if (noteDeferredLock()) return;
    try { await lock(); onLocked(); }
    catch (error) { showSaveError(error.message); armAutoLock(onLocked); }
  }, minutes * 60000);
}

// Called by app.js before the app reads storage.
export async function startVaultSecurity({ reload } = {}) {
  await install();
  const showLock = () => lockScreen(() => {
    window.dispatchEvent(new CustomEvent('vault-unlocked'));
    reload?.();
  });
  if (typeof document !== 'undefined') {
    window.addEventListener('storage', event => {
      if (event.key !== SEALED_KEY || mode !== 'unlocked') return;
      refreshEncrypted().then(changed => { if (changed) reload?.(); }).catch(error => {
        lastWriteError = error.message;
        showSaveError(error.message);
        emit();
      });
    });
    const syncReadOnlyNotice = () => {
      if (typeof document === 'undefined') return;
      let banner = document.getElementById('vault-readonly-notice');
      if (mode === 'unlocked' && readOnlyNoLocks) {
        if (!banner) {
          banner = make('p', 'This browser cannot lock Vault tabs safely. Your Vault is open for viewing and export only.', 'notice');
          banner.id = 'vault-readonly-notice';
          banner.setAttribute('role', 'status');
          document.body?.prepend(banner);
        }
        banner.hidden = false;
      } else if (banner) {
        banner.hidden = true;
      }
    };
    subscribe(syncReadOnlyNotice);
    const ready = async () => { await settingsPanel(); syncReadOnlyNotice(); if (mode === 'locked') await showLock(); };
    if (document.readyState === 'loading') {
      await new Promise((resolve, reject) => document.addEventListener('DOMContentLoaded', () => { Promise.resolve().then(() => ready()).then(resolve, reject); }, { once: true }));
    } else await ready();
    const activity = () => armAutoLock(showLock);
    for (const event of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(event, activity, { passive: true });
    // Drop the key when the page is hidden, closed or frozen.
    window.addEventListener('vault-exclusive-ended', () => {
      if (mode === 'unlocked') lock().then(() => { if (mode === 'locked') showLock(); }).catch(error => showSaveError(error.message));
    });
    window.addEventListener('pagehide', () => {
      if (noteDeferredLock()) return;
      if (unlockInProgress) { lockRequestedDuringUnlock = true; return; }
      if (mode !== 'unlocked' || keyChangeInProgress || disableInProgress) return;
      mode = 'locking';
      // Drop the key and decrypted copies only after the last encrypted save is confirmed.
      // If the save fails, keep the session and unsaved changes so a restored page loses nothing.
      const key = activeKey;
      flush().then(async () => {
        if (mode !== 'locking') return;
        // Never finish locking while a plain photo is still on disk.
        if (activeKey && globalThis.indexedDB && !(await resealAllPlainPhotos(activeKey))) throw Error(RESEAL_MESSAGE);
        if (needsResealing || unsealedPhotos.size) throw Error(RESEAL_MESSAGE);
        if (mode !== 'locking') return;
        memory = new Map(); photoMemory.clear(); salt = null; mode = 'locked';
        unsealedPhotos.clear();
        if (activeKey === key) activeKey = null;
        globalThis.__vaultLoadGuard?.hold?.();
        readOnlyNoLocks = false;
        releaseUnlockedTabLock();
        emit();
      }).catch(error => {
        if (mode !== 'locking') return;
        mode = 'unlocked';
        showSaveError(saveFailedMessage(error));
        emit();
      });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        if (unlockInProgress) lockRequestedDuringUnlock = true;
        // Save pending changes as soon as the page is hidden (app switch, tab switch, screen lock).
        if ((mode === 'unlocked' || mode === 'locking') && !keyChangeInProgress && !disableInProgress) {
          flush().catch(error => showSaveError('Your latest Vault changes could not be saved securely: ' + error.message));
        }
        return;
      }
      if (!document.hidden && mode === 'locked') showLock();
    });
    window.addEventListener('beforeunload', event => {
      if (mode === 'plain' || mode === 'locked') return;
      if (!hasUnsavedChanges()) return;
      // Warn before leaving while an encrypted save is pending or failed.
      event.preventDefault();
      event.returnValue = '';
    });
    armAutoLock(showLock);
  }
  await settleStagingRecovery();
  if (mode === 'plain') {
    let sealedValue;
    try { sealedValue = raw.get(SEALED_KEY); } catch {
      throw Error('Your Vault could not finish opening. Reload to try again.');
    }
    if (sealedValue !== null) throw Error('Your Vault could not finish opening. Reload to try again.');
    globalThis.__vaultLoadGuard?.release?.();
  }
  return status();
}

export const isLocked = () => mode === 'locked';

export const PAUSED_PROTECTION_MESSAGE = 'Passphrase protection is paused while we improve it. You can still save an encrypted backup.';
export async function enableEncryption() { throw Error(PAUSED_PROTECTION_MESSAGE); }
export async function disableEncryption() { throw Error(PAUSED_PROTECTION_MESSAGE); }
export async function changePassphrase() { throw Error(PAUSED_PROTECTION_MESSAGE); }
