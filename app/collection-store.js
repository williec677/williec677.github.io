import { JOURNAL, createInbox, decodeEntries, publish, mergeEdit } from './recovery-journal.mjs';
// App-level at-rest encryption for Collector's Vault private data.
// The shared collection store, Wishlist, Wrist Check, binders and photo store keep using localStorage and
// IndexedDB as before. When passphrase protection is on, this module sits underneath them: private values are
// kept decrypted only in memory, and every write is encrypted with AES-256-GCM and committed atomically.
import {
  AT_REST_FORMAT, ITERATIONS, deriveKey, isAtRestEnvelope, openAtRest, openText, randomBytes,
  readAtRestHeader, SALT_BYTES, sealAtRest, sealText, unlockAtRest
} from './crypto.mjs';

export const SEALED_KEY = 'mrtictoctalk:vault-sealed:v1';
export const STAGING_KEY = 'mrtictoctalk:vault-sealed-staging:v1';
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
let installed = false;
let storageRef = null;
// plain | locked | unlocked
let mode = 'plain';
let activeKey = null;
let inbox;
const changes = new Map();
function observe(event) {
  if (event.storageArea !== storageRef || !sharedStores.includes(event.key)) return;
  changes.set(event.key, event.newValue);
}
const collection = 'mrtictoctalk:collection:v1';
const wishlist = 'mrtictoctalk:app-wishlist:v1';
const sharedStores = [collection, wishlist];
const rawStorage = {
  getItem: key => raw.get(key),
  setItem: (key, value) => raw.set(key, value),
  removeItem: key => raw.remove(key)
};
const address = (envelope, keys) => keys ?
  JSON.stringify({ ...JSON.parse(envelope), recipient: keys.recipient }) : envelope;
export function usesMemory(storage) {
  return installed && storage === storageRef && mode !== 'plain';
}

let salt = null;
let iterations = ITERATIONS;
let memory = new Map();
let revision = 0;
let loadedEnvelope = null;
let pendingCommits = 0;
const changedElsewhere = 'Your Vault changed in another tab. Keep a copy of any unsaved changes, then reload this tab.';
let writes = Promise.resolve();
let lastWriteError = null;
// True while in-memory changes (records or photos) are not yet confirmed saved in encrypted storage.
let unsaved = false;
let keyChangeInProgress = false;
const photoMemory = new Map();
const pendingPhotos = new Set();
const listeners = new Set();

const raw = {
  get: key => native.getItem.call(storageRef, key),
  set: (key, value) => native.setItem.call(storageRef, key, String(value)),
  remove: key => native.removeItem.call(storageRef, key),
  keys: () => Array.from({ length: native.length.call(storageRef) }, (_, i) => native.key.call(storageRef, i))
};

const lockedError = () => Error('Your Vault is locked. Enter your passphrase to unlock it.');
const emit = () => { for (const fn of listeners) { try { fn(status()); } catch { /* listener errors never block storage */ } } };
export const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };

export function status() {
  return { mode, enabled: mode !== 'plain', locked: mode === 'locked', autoLockMinutes: readSettings().autoLockMinutes,
    pending: pendingCount(), lastWriteError };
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
  for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear']) native[name] = proto[name];
  native.length = Object.getOwnPropertyDescriptor(proto, 'length').get;
  const isLocal = target => target === storageRef;
  Object.defineProperties(proto, {
    getItem: { configurable: true, writable: true, value: function (key) {
      if (!isLocal(this) || !isPrivateKey(String(key))) return native.getItem.call(this, key);
      if (mode === 'locked') throw lockedError();
      if (mode === 'unlocked' || mode === 'locking') return memory.has(String(key)) ? memory.get(String(key)) : null;
      return native.getItem.call(this, key);
    } },
    setItem: { configurable: true, writable: true, value: function (key, value) {
      if (!isLocal(this) || !isPrivateKey(String(key))) return native.setItem.call(this, key, value);
      if (mode === 'locked') throw lockedError();
      if (mode === 'unlocked' || mode === 'locking') { memory.set(String(key), String(value)); unsaved = true; scheduleCommit(); return; }
      return native.setItem.call(this, key, value);
    } },
    removeItem: { configurable: true, writable: true, value: function (key) {
      if (!isLocal(this) || !isPrivateKey(String(key))) return native.removeItem.call(this, key);
      if (mode === 'locked') throw lockedError();
      if (mode === 'unlocked' || mode === 'locking') { if (memory.delete(String(key))) { unsaved = true; scheduleCommit(); } return; }
      return native.removeItem.call(this, key);
    } },
    clear: { configurable: true, writable: true, value: function () {
      if (!isLocal(this) || mode === 'plain') return native.clear.call(this);
      if (mode === 'locked') throw lockedError();
      memory.clear();
      unsaved = true;
      scheduleCommit();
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
      const req = native.getAll.call(tx.objectStore('photos'));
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
      native.clear.call(store);
      for (const record of records) native.put.call(store, record);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
    });
  } finally { db.close(); }
}

function queuePhotoWrite(work) {
  const task = writes.catch(() => {}).then(() => sealedLock(async () => {
    requireCurrentEnvelope();
    await work();
    await commitMemory();
  }));
  pendingPhotos.add(task);
  writes = task.catch(error => { lastWriteError = error.message; emit(); });
  task.then(() => { if (!lastWriteError && pendingPhotos.size <= 1) unsaved = false; }, () => {}).finally(() => pendingPhotos.delete(task)).catch(() => {});
  return task;
}

function installPhotos() {
  if (!globalThis.IDBObjectStore) return;
  const proto = IDBObjectStore.prototype;
  for (const name of ['getAll', 'put', 'delete', 'clear']) native[name] = proto[name];
  proto.getAll = function (...args) {
    if (!isPhotoStore(this) || mode === 'plain') return native.getAll.apply(this, args);
    if (mode === 'locked') throw lockedError();
    const request = native.getAll.apply(this, args);
    const snapshot = [...photoMemory.values()];
    return new Proxy(request, { get(target, prop) {
      if (prop === 'result') return snapshot;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  };
  proto.put = function (record, ...rest) {
    if (!isPhotoStore(this) || mode === 'plain' || record?.sealed) return native.put.call(this, record, ...rest);
    if (mode === 'locked') throw lockedError();
    photoMemory.set(record.id, record);
    unsaved = true;
    const key = activeKey;
    queuePhotoWrite(async () => {
      const sealed = await encryptPhotoRecord(record);
      if (activeKey !== key) return;
      if (pendingRotation) await finishPendingRotation(key);
      await writePhotoRecord(sealed);
    });
    return native.getAll.call(this);
  };
  proto.delete = function (id) {
    if (!isPhotoStore(this) || mode === 'plain') return native.delete.call(this, id);
    if (mode === 'locked') throw lockedError();
    photoMemory.delete(id);
    unsaved = true;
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
      await deletePhotoRecord(id);
    });
    return native.getAll.call(this);
  };
  proto.clear = function () {
    if (!isPhotoStore(this) || mode === 'plain') return native.clear.call(this);
    if (mode === 'locked') throw lockedError();
    photoMemory.clear();
    unsaved = true;
    queuePhotoWrite(async () => {
      if (pendingRotation && globalThis.indexedDB) { pendingRotation = null; }
      await replaceRawPhotos([]);
      const envelope = raw.get(SEALED_KEY);
      if (envelope !== null && pendingRotationOf(envelope)) saveEnvelope(withPendingRotation(envelope, null));
      pendingRotationPhotos = null;
    });
    return native.getAll.call(this);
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
const writePhotoRecord = record => withPhotoStore('readwrite', store => native.put.call(store, record));
const deletePhotoRecord = id => withPhotoStore('readwrite', store => native.delete.call(store, id));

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
    for (const record of puts) native.put.call(store, record);
    for (const id of deletes) native.delete.call(store, id);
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
    inbox = payload.inbox;
    memory = new Map(payload.entries);
    revision = payload.revision ?? 0;
    loadedEnvelope = envelope;
    pendingRotation = rotation;
    pendingRotationPhotos = rotation ? pendingRotationPhotosOf(envelope) : null;
    photoMemory.clear();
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
  const payload = JSON.stringify({ revision: revision + 1, entries: [...memory.entries()], inbox });
  let envelope = address(await sealAtRest(key, salt, payload, iterations), inbox);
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
  if (!pendingPhotos.size) unsaved = false;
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
  if (lastWriteError && activeKey && (mode === 'unlocked' || mode === 'locking') && !keyChangeInProgress) {
    // An earlier save failed. Retry it now from the current in-memory data (records and every photo)
    // so a temporary problem such as full storage does not block saving forever.
    const retry = writes.catch(() => {}).then(() => sealedLock(async () => {
      requireCurrentEnvelope();
      await finishPendingRotation();
      if (globalThis.indexedDB) {
        const sealed = [];
        for (const record of photoMemory.values()) sealed.push(await encryptPhotoRecord(record));
        await replaceRawPhotos(sealed);
      }
      await commitMemory();
    }));
    writes = retry.catch(error => { lastWriteError = error.message; emit(); });
    try { await retry; lastWriteError = null; unsaved = false; }
    catch (error) { lastWriteError = error.message; }
  }
  if (lastWriteError) throw Error(lastWriteError);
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

export function install(storage = globalThis.localStorage) {
  if (installed) return status();
  installStorage(storage);
  globalThis.addEventListener?.("storage", observe);
  installPhotos();
  installed = true;
  // Finish an interrupted enable: a staging copy without a committed copy is discarded, plaintext stays.
  try {
    if (raw.get(SEALED_KEY) !== null && isAtRestEnvelope(raw.get(SEALED_KEY))) mode = 'locked';
    if (mode === 'locked') {
      raw.remove(STAGING_KEY);
      // Unlock authenticates and reconciles surviving copies before cleanup.
    } else if (!isAtRestEnvelope(raw.get(STAGING_KEY))) raw.remove(STAGING_KEY);
  } catch { /* storage unavailable; the app reports it */ }
  return status();
}

export async function enableEncryption(passphrase) {
  if (!installed) install();
  return sealedLock(() => enableUnderLock(passphrase));
}

async function enableUnderLock(passphrase, attempt = 0) {
  if (mode !== 'plain' || raw.get(SEALED_KEY) !== null) throw Error('Passphrase protection is already on.');
  const staging = raw.get(STAGING_KEY);
  if (staging && isAtRestEnvelope(staging) && (await readRawPhotos()).some(row => isLivePhotoRecord(row) && row.sealed)) {
    const opened = await unlockAtRest(staging, passphrase);
    for (const row of await readRawPhotos()) if (row.sealed) await decryptPhotoRecord(opened.key, row);
    saveEnvelope(staging);
    raw.remove(STAGING_KEY);
    mode = 'locked';
    return unlockUnderLock(passphrase, false);
  }
  await deleteOrphanShadows();
  const newSalt = randomBytes(SALT_BYTES);
  const key = await deriveKey(passphrase, newSalt, ITERATIONS);
  const entries = plaintextEntries();
  const photos = await readRawPhotos();
  const previousKey = activeKey;
  activeKey = key;
  let sealedPhotos;
  try { sealedPhotos = await Promise.all(photos.filter(p => !p.sealed).map(record => encryptPhotoRecord(record))); }
  catch (error) { activeKey = previousKey; throw error; }
  const keys = await createInbox();
  const payload = JSON.stringify({ revision: 1, entries, inbox: keys });
  const envelope = address(await sealAtRest(key, newSalt, payload, ITERATIONS), keys);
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
  // Write encrypted shadows before publishing the envelope. The original
  // photos remain readable through any interruption before that commit.
  const operation = crypto.randomUUID();
  const shadows = sealedPhotos.map(row => ({ ...row, id: shadowPhotoId(operation, row.id) }));
  try {
    await applyPhotoChanges(shadows, []);
    if (_debug.simulateCrash === 'setup_shadow') throw simulatedCrash();
    if (raw.get(STAGING_KEY) !== envelope) throw Error(changedElsewhere);
    if (JSON.stringify(plaintextEntries()) !== JSON.stringify(entries)) {
      raw.remove(STAGING_KEY);
      activeKey = previousKey;
      await deleteOrphanShadows();
      if (attempt < 2) return enableUnderLock(passphrase, attempt + 1);
      throw Error('The Vault changed in another tab. Protection was not turned on.');
    }
    const expected = await Promise.all(photos.map(row => rotationPhotoDigest(operation, row.id)));
    saveEnvelope(shadows.length ? withPendingRotation(envelope, operation, expected) : envelope);
  } catch (error) {
    activeKey = previousKey;
    if (error.simulatedCrash) throw error;
    if (raw.get(SEALED_KEY) === null) {
      raw.remove(STAGING_KEY);
      await deleteOrphanShadows();
    }
    throw Error('Could not save the encrypted Vault. Your data is unchanged. ' + error.message);
  }
  if (_debug.simulateCrash === 'setup_commit') throw simulatedCrash();
  raw.remove(STAGING_KEY);
  for (const [name, text] of entries) if (raw.get(name) === text) raw.remove(name);
  try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* Storage may be unavailable. */ }
  if (_debug.simulateCrash === 'setup_promote') throw simulatedCrash();
  const live = (await readRawPhotos()).filter(isLivePhotoRecord);
  // A late writer can publish between shadow creation and commit.
  const remaining = live.filter(row => !row.sealed);
  if (remaining.length) await applyPhotoChanges(await Promise.all(remaining.map(row => encryptPhotoRecord(row, key))), []);
  if (shadows.length) await finalizePendingPhotoRotation(operation, key);
  inbox = keys;
  const recovered = await replayShared(new Map(entries), keys);
  memory = recovered.values;
  photoMemory.clear();
  for (const record of live) photoMemory.set(record.id, await decryptPhotoRecord(key, record));
  salt = newSalt;
  iterations = ITERATIONS;
  revision = 1;
  mode = 'unlocked';
  if (recovered.changed) await commitMemory();
  retireShared(recovered);
  unsaved = false;
  emit();
  return status();
}

export async function unlock(passphrase, { allowIncompletePhotoRecovery = false } = {}) {
  if (mode === 'locking') await writes.catch(() => {});
  return sealedLock(() => unlockUnderLock(passphrase, allowIncompletePhotoRecovery));
}

async function unlockUnderLock(passphrase, allowIncompletePhotoRecovery) {
  if (mode !== 'locked') throw Error('The Vault is not locked.');
  const envelope = raw.get(SEALED_KEY);
  const opened = await unlockAtRest(envelope, passphrase);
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
  if (incompleteRecovery) {
    await deleteOrphanShadows();
    const envelopeNow = raw.get(SEALED_KEY);
    if (envelopeNow !== null && pendingRotationOf(envelopeNow)) saveEnvelope(withPendingRotation(envelopeNow, null));
    pendingRotation = null;
    pendingRotationPhotos = null;
  } else await deleteOrphanShadows(pendingRotation);
  const stored = await readRawPhotos();
  const photos = incompleteRecovery ? stored.filter(isLivePhotoRecord) : await resolveLivePhotos(stored, opened.key, pendingRotation);
  const decrypted = [];
  for (const record of photos) {
    if (incompleteRecovery && !(await canDecryptPhoto(opened.key, record, record.id))) {
      try { await deletePhotoRecord(record.id); } catch { /* unreadable copy stays unused */ }
      continue;
    }
    decrypted.push(await decryptPhotoRecord(opened.key, record));
  }
  inbox = payload.inbox ?? await createInbox();
  const recovered = await replayShared(new Map(payload.entries), inbox);
  memory = recovered.values;
  photoMemory.clear();
  for (const record of decrypted) photoMemory.set(record.id, record);
  activeKey = opened.key;
  salt = opened.salt;
  iterations = opened.iterations;
  revision = payload.revision ?? 0;
  mode = 'unlocked';
  unsaved = false;
  lastWriteError = null;
  if (recovered.changed || !payload.inbox) {
    try { await commitMemory(); }
    catch (error) {
      mode = 'locked';
      memory.clear();
      activeKey = inbox = null;
      photoMemory.clear();
      throw error;
    }
  }
  if (!recovered.log && [...recovered.observed.keys()].some(store => sharedStores.includes(store))) {
    showSaveError('A separate copy was kept for recovery.');
  }
  retireShared(recovered);
  emit();
  return status();
}

const saveFailedMessage = error =>
  'Your Vault was NOT locked because your latest changes could not be saved securely: ' + (error?.message ?? error) +
  ' Your Vault is still open with your changes. Free up storage or fix the problem, then lock again.';

export async function lock() {
  if (mode !== 'unlocked') return status();
  if (keyChangeInProgress) throw Error('Wait for the passphrase change to finish before locking.');
  mode = 'locking';
  try {
    // Save first. If the encrypted save fails, keep the session and all unsaved changes in memory.
    await flush();
  } catch (error) {
    if (mode === 'locking') mode = 'unlocked';
    emit();
    throw Error(saveFailedMessage(error));
  }
  // Compact witnessed writes into the sealed snapshot when space permits.
  // The source log stays durable through a failed checkpoint.
  if (changes.size && raw.get(JOURNAL)) {
    await sealedLock(async () => {
      const saved = memory;
      const recovered = await replayShared(new Map(memory), inbox);
      if (!recovered.changed) return;
      memory = recovered.values;
      try { await commitMemory(); }
      catch (error) {
        memory = saved;
        if (!/quota/i.test(error.message)) throw error;
      }
    });
  }
  changes.clear();
  const key = activeKey;
  inbox = null;
  memory = new Map();
  photoMemory.clear();
  salt = null;
  mode = 'locked';
  await writes.catch(() => {});
  if (mode === 'locked' && activeKey === key) activeKey = null;
  emit();
  return status();
}

// Turns protection off after checking the passphrase, restoring plaintext storage.
export async function disableEncryption(passphrase) {
  if (mode === 'locked') await unlock(passphrase);
  if (mode !== 'unlocked') throw Error('Passphrase protection is not on.');
  const header = readAtRestHeader(raw.get(SEALED_KEY));
  const check = await deriveKey(passphrase, header.salt, header.iterations);
  await openAtRest(check, raw.get(SEALED_KEY));
  await flush();
  return sealedLock(disableUnderLock);
}

// An independent first write to an empty destination is a partial copy.
// Only subsequent changes to that copy can delete or replace sealed fields.
async function replayShared(values, keys) {
  const log = raw.get(JOURNAL);
  const entries = await decodeEntries(keys.secret, JSON.parse(log ?? '[]'));
  const observed = new Map(plaintextEntries());
  let changed = false;
  for (const store of sharedStores) {
    const live = observed.get(store) ?? null;
    const steps = entries.filter(entry => entry.store === store);
    if (!steps.length && live === null) continue;
    const original = values.get(store) ?? null;
    if (original === live && !steps.length) continue;
    const empty = store === collection ? { watches: [], conflicts: [], held: [] } : [];
    const parse = text => text === null ? empty : JSON.parse(text);
    try {
      let state = parse(original);
      if (!steps.length) {
        const copy = parse(live);
        state = original === null ? copy : mergeEdit(state, empty, copy);
      }
      for (let i = 0; i < steps.length; ++i) {
        const entry = steps[i];
        const seen = i + 1 < steps.length ? steps[i + 1].before : live;
        if (seen === entry.before) continue;
        if (entry.kind === 'edit') {
          state = mergeEdit(state, parse(entry.before), parse(seen));
        } else if (seen !== entry.after && seen !== null) {
          state = mergeEdit(state, parse(entry.after), parse(seen));
        }
      }
      const rows = store === collection ? state.watches : state;
      if (!Array.isArray(rows) || rows.some(row => typeof row?.id !== 'string')) throw Error('Invalid watch');
      const result = JSON.stringify(state);
      if (original !== result) { values.set(store, result); changed = true; }
    } catch {
      throw Error('A separate copy needs recovery. The saved records have been retained.');
    }
  }
  return { values, changed, log, observed };
}

function retireShared({ log, observed }) {
  if (raw.get(JOURNAL) !== log) return;
  for (const [store, text] of observed) {
    if (!log && sharedStores.includes(store) && (memory.get(store) !== text || !observed.has(collection))) continue;
    if (raw.get(store) !== text) return;
    if (sharedStores.includes(store) || memory.get(store) === text) raw.remove(store);
  }
  if (log && raw.get(JOURNAL) === log) raw.remove(JOURNAL);
}

async function disableUnderLock() {
  requireCurrentEnvelope();
  await finishPendingRotation();
  const recovered = await replayShared(new Map(memory), inbox);
  if (recovered.changed) {
    memory = recovered.values;
    await commitMemory();
  }
  const operation = crypto.randomUUID();
  const undo = [];
  const write = (store, before, after, kind) =>
    publish(rawStorage, inbox.recipient, operation, kind, store, before, after);
  try {
    for (const [store, after] of [...memory].sort(([a],[b]) => Number(sharedStores.includes(b)) - Number(sharedStores.includes(a)))) {
      const before = recovered.observed.get(store) ?? null;
      if (before === after) continue;
      undo.push({store, before, after});
      if (before !== null) await write(store, before, null, 'remove');
      await write(store, null, after, 'disable');
    }
    await replaceRawPhotos([...photoMemory.values()]);
    requireCurrentEnvelope();
    raw.remove(SEALED_KEY);
  } catch (error) {
    for (const {store, before, after} of undo.reverse()) {
      const live = raw.get(store);
      if (live !== before && (live === after || live === null)) await write(store, live, before, 'restore');
    }
    throw error;
  }
  raw.remove(JOURNAL);
  inbox = null;
  loadedEnvelope = null;
  raw.remove(STAGING_KEY);
  activeKey = null;
  memory = new Map();
  photoMemory.clear();
  mode = 'plain';
  emit();
  return status();
}

const simulatedCrash = () => Object.assign(Error('Simulated crash'), { simulatedCrash: true });

export async function changePassphrase(current, next) {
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
      const payload = JSON.stringify({ revision: revision + 1, entries: [...memory.entries()], inbox });
      newEnvelope = address(await sealAtRest(newKey, newSalt, payload, ITERATIONS), inbox);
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
  Boolean(unsaved || pendingCommits || pendingPhotos.size || lastWriteError || keyChangeInProgress);

// Test hooks (no secrets are exposed).
export const _debug = {
  hasActiveKey: () => activeKey !== null,
  memorySize: () => memory.size,
  photoCount: () => photoMemory.size,
  rawKeys: () => raw.keys(),
  rawGet: key => raw.get(key),
  // Test hook: 'phase1' stops right after the shadow photo writes, 'phase2' right after the envelope commit.
  simulateCrash: null,
  pendingRotation: () => pendingRotation,
  reset: storage => {
    if (installed && storage) {
      const proto = Object.getPrototypeOf(storage);
      for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear']) proto[name] = native[name];
    }
    if (installed && globalThis.IDBObjectStore && native.getAll) {
      for (const name of ['getAll', 'put', 'delete', 'clear']) IDBObjectStore.prototype[name] = native[name];
    }
    globalThis.removeEventListener?.("storage", observe);
    changes.clear();
    inbox = null; loadedEnvelope = null; pendingCommits = 0;
    installed = false; mode = 'plain'; pendingRotation = null; pendingRotationPhotos = null; _debug.simulateCrash = null; lastWriteError = null; unsaved = false; keyChangeInProgress = false; writes = Promise.resolve(); activeKey = null; memory = new Map(); photoMemory.clear(); }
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

function lockScreen(onUnlocked) {
  let screen = document.getElementById('vault-lock-screen');
  if (mode !== 'locked') { screen?.remove(); return; }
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
  const finishUnlock = () => { input.value = ''; screen.remove(); onUnlocked?.(); };
  anyway.addEventListener('click', async () => {
    anyway.disabled = true; button.disabled = true;
    message.textContent = 'Unlocking…';
    try { await unlock(input.value, { allowIncompletePhotoRecovery: true }); finishUnlock(); }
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
      await unlock(input.value);
      finishUnlock();
    } catch (error) {
      message.textContent = error.message;
      anyway.hidden = error?.code !== 'PHOTO_RECOVERY_INCOMPLETE';
      input.select();
    }
    finally { button.disabled = false; }
  });
  screen.append(form);
  document.body.append(screen);
  input.focus();
}

function settingsPanel() {
  const settings = document.getElementById('clear-history')?.closest('.surface');
  if (!settings || document.getElementById('vault-security')) return;
  const box = make('div', undefined, 'vault-security'); box.id = 'vault-security';
  const heading = make('h3', 'Vault lock and encryption');
  const state = make('p'); state.id = 'vault-security-state'; state.setAttribute('role', 'status');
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
  box.append(heading, state, passLabel, pass, confirmLabel, confirm, enable, lockNow, disable, changeBox, autoLabel, auto, feedback, notes);
  settings.append(box);

  const refresh = () => {
    const s = status();
    state.textContent = s.mode === 'plain' ? 'Passphrase protection is off. Your Vault is stored without encryption on this device.'
      : s.locked ? 'Your Vault is locked and encrypted.' : 'Passphrase protection is on. Your Vault is encrypted on this device.';
    enable.hidden = s.mode !== 'plain';
    confirmLabel.hidden = confirm.hidden = s.mode !== 'plain';
    passLabel.hidden = pass.hidden = s.mode === 'locked';
    disable.hidden = s.mode !== 'unlocked';
    lockNow.hidden = s.mode !== 'unlocked';
    changeBox.hidden = s.mode !== 'unlocked';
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
    try { await lock(); onLocked(); }
    catch (error) { showSaveError(error.message); armAutoLock(onLocked); }
  }, minutes * 60000);
}

// Called by app.js before the app reads storage.
export async function startVaultSecurity({ reload } = {}) {
  install();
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
    const ready = () => { settingsPanel(); if (mode === 'locked') showLock(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
    const activity = () => armAutoLock(showLock);
    for (const event of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(event, activity, { passive: true });
    // Drop the key when the page is hidden, closed or frozen.
    window.addEventListener('pagehide', () => {
      if (mode !== 'unlocked' || keyChangeInProgress) return;
      mode = 'locking';
      // Drop the key and decrypted copies only after the last encrypted save is confirmed.
      // If the save fails, keep the session and unsaved changes so a restored page loses nothing.
      const key = activeKey;
      flush().then(() => {
        if (mode !== 'locking') return;
        memory = new Map(); photoMemory.clear(); salt = null; mode = 'locked';
        if (activeKey === key) activeKey = null;
        emit();
      }, error => {
        if (mode !== 'locking') return;
        mode = 'unlocked';
        showSaveError(saveFailedMessage(error));
        emit();
      });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        // Save pending changes as soon as the page is hidden (app switch, tab switch, screen lock).
        if ((mode === 'unlocked' || mode === 'locking') && !keyChangeInProgress) {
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
  return status();
}

export const isLocked = () => mode === 'locked';
