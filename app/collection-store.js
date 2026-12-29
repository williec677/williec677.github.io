import { independentPrefix, rowIndex, vaultLock, supportLock, wishlistReceipt, compensationPrefix, DISABLE_KEY, collectionBoundary, collectionRead, witnessRollback } from './vault-security-gate.js';
export { vaultLock };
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
const SETUP_KEY = 'mrtictoctalk:vault-setup:v1';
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
let salt = null;
let iterations = ITERATIONS;
let memory = new Map();
let revision = 0;
let loadedEnvelope = null;
let pendingCommits = 0;
const changedElsewhere = 'Your Vault changed in another tab. Keep a copy of any unsaved changes, then reload this tab.';
let writes = Promise.resolve();
let lastWriteError = null, photoError = null;
// True while in-memory changes (records or photos) are not yet confirmed saved in encrypted storage.
let unsaved = false;
let keyChangeInProgress = false;
let cancelChange = false;
let committingChange = false;

// Claim the flight before any asynchronous passphrase work. A lock request
// can cancel preparation, but must never empty memory during a commit.
async function protectionChange(work) {
  if (keyChangeInProgress) throw Error('A passphrase change is already in progress.');
  keyChangeInProgress = true;
  cancelChange = false;
  try { return await work(); }
  finally { keyChangeInProgress = committingChange = cancelChange = false; }
}

function checkSession() {
  if (cancelChange || mode !== 'unlocked' || !activeKey || !loadedEnvelope) {
    throw Error('The Vault was locked. Your passphrase and data are unchanged.');
  }
  requireCurrentEnvelope();
}

async function checkSnapshot() {
  checkSession();
  const payload = JSON.parse(await openAtRest(activeKey, loadedEnvelope));
  // A photo transaction can succeed even when the subsequent envelope write fails.
  try { await verifyPhotos(); }
  catch { throw Error('The stored photos changed. Your protection settings are unchanged. Reload and try again.'); }
  requireCurrentEnvelope();
  checkSession();
  if (payload.revision !== revision || JSON.stringify(payload.entries) !== JSON.stringify([...memory]) ||
      pendingPhotos.size || unsaved || photoError || lastWriteError) throw Error(changedElsewhere);
}

const photoMemory = new Map();
const pendingPhotos = new Set();
const failedPhotos = new Set();
let clearBaseline, handledWishlist, quarantinedCollection, sealedIds, reconciled;
const retryBases = new Map();
const listeners = new Set();

const raw = {
  get: key => native.direct.getItem.call(storageRef, key),
  set: (key, value) => native.direct.setItem.call(storageRef, key, String(value)),
  remove: key => native.removeItem.call(storageRef, key),
  keys: () => Array.from({ length: native.length.call(storageRef) }, (_, i) => native.key.call(storageRef, i))
};

const lockedError = () => Error('Your Vault is locked. Enter your passphrase to unlock it.');
const emit = () => { for (const fn of listeners) { try { fn(status()); } catch { /* listener errors never block storage */ } } };
export const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };

export function status() {
  return { mode, enabled: mode !== 'plain', locked: mode === 'locked', autoLockMinutes: readSettings().autoLockMinutes,
    pending: pendingCount(), lastWriteError: photoError || lastWriteError };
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

// Remember which service lists another writer actually loaded before it
// replaced them. Never infer visibility from the number of later jobs.
const observedServices = new Set();
const visibilityKey = DISABLE_KEY + ':history';
let lateVisibility = Promise.resolve();
const serviceFingerprint = (envelope, row) =>
  rotationPhotoDigest(envelope, canonical([row.id, row.vault.services]));
function observeReplacement(name, previous) {
  if (name !== COLLECTION && name !== WISHLIST) return;
  const marker = JSON.parse(raw.get(DISABLE_KEY));
  if (!previous) {
    // A writer that starts in a vacant store cannot attest to a removal.
    if (marker?.intent?.name === name && marker.intent.vacant && !marker.intent.verified) {
      marker.intent.independent = 1;
      raw.set(DISABLE_KEY, JSON.stringify(marker));
    }
    return;
  }
  if (marker?.intent?.name === name && marker.intent.vacant && !marker.intent.verified &&
      (name === WISHLIST ? previous.startsWith(wishlistReceipt(marker.nonce)) :
        JSON.parse(previous)?.revision === marker.nonce)) {
    // Save proof outside the rows before a serializer can discard it.
    marker.intent.verified = 1;
    raw.set(DISABLE_KEY, JSON.stringify(marker));
  }
  if (!marker && name === COLLECTION && revision === 1 && memory.has(name)) {
    const prior = new Map(JSON.parse(memory.get(name)).watches.map(row => [row.id, row.vault?.services]));
    for (const row of JSON.parse(previous).watches) {
      if (prior.get(row.id)?.length && canonical(prior.get(row.id)) === canonical(row.vault?.services)) {
        observedServices.add(row.id);
      }
    }
  }
}

function observeStorageEvent(event) {
  if (event.storageArea !== storageRef) return;
  const history = event.key === COLLECTION && event.oldValue;
  const firstCopy = (event.key === WISHLIST || event.key === COLLECTION) && event.newValue &&
    (mode === 'locking' || mode === 'locked' || mode === 'unlocked') && revision === 1;
  if (firstCopy || (history && (mode === 'locking' || (mode === 'locked' && raw.get(observationWatermark))))) {
    // Events from another realm may arrive after the key has been dropped.
    // Persist only envelope-bound fingerprints, never service or watch data.
    const envelope = raw.get(SEALED_KEY);
    lateVisibility = lateVisibility.then(async () => {
      const rows = history ? JSON.parse(event.oldValue).watches : [];
      const base = await rotationPhotoDigest(visibilityKey, envelope);
      const seen = new Set(JSON.parse(raw.get(visibilityKey) ?? '[]'));
      if (firstCopy) {
        seen.add(await rotationPhotoDigest(base, event.key + event.newValue));
        if (event.oldValue == null) seen.add(await rotationPhotoDigest(base, 'vacant:' + event.key + event.newValue));
      }
      for (const row of rows) if (row.vault?.services?.length) {
        seen.add(await serviceFingerprint(base, row));
      }
      if (raw.get(SEALED_KEY) === envelope) raw.set(visibilityKey, JSON.stringify([...seen]));
    }).catch(() => { /* Without proof, preserve the protected occurrences. */ });
  }
  try { observeReplacement(event.key, event.oldValue); } catch { /* Ignore unreadable copies. */ }
}

// Round 23 placed a temporary receipt among recovery records. Keep
// native reads intact for handoff recovery, but never expose it as data.
function readableValue(key, text) {
  if (key !== COLLECTION || !text?.includes('"disableReceipt"')) return text;
  try {
    const data = JSON.parse(text);
    const held = data.held.filter(row => !(typeof row?.disableReceipt === 'string' && Object.keys(row).length === 1));
    if (held.length !== data.held.length) return JSON.stringify({ ...data, held });
  } catch { /* Preserve unreadable records. */ }
  return text;
}

function installStorage(storage) {
  storageRef = storage;
  globalThis.addEventListener?.('storage', observeStorageEvent);
  const proto = Object.getPrototypeOf(storage);
  const original = collectionBoundary(storage);
  for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear']) native[name] = proto[name];
  native.direct = original ?? native;
  native.length = Object.getOwnPropertyDescriptor(proto, 'length').get;
  const isLocal = target => target === storageRef;
  Object.defineProperties(proto, {
    getItem: { configurable: true, writable: true, value: function (key) {
      if (!isLocal(this) || !isPrivateKey(String(key))) return readableValue(key, native.getItem.call(this, key));
      if (mode === 'locked') throw lockedError();
      if (mode === 'unlocked' || mode === 'locking') {
        const text = memory.get(String(key)) ?? null;
        return readableValue(key, key === COLLECTION ? collectionRead(this, text) : text);
      }
      return readableValue(key, native.getItem.call(this, key));
    } },
    setItem: { configurable: true, writable: true, value: function (key, value) {
      // Shared storage adapters in this realm do not emit storage events.
      if (!isLocal(this) && (key === COLLECTION || key === WISHLIST)) {
        const previous = native.getItem.call(this, key);
        if (loadedEnvelope && previous === raw.get(key) && native.getItem.call(this, SEALED_KEY) === loadedEnvelope) {
          if (previous == null) {
            const result = native.setItem.call(this, key, value);
            try { observeReplacement(key, previous); } catch { /* Already written. */ }
            return result;
          }
          try { observeReplacement(key, previous); } catch { /* Keep independent storage usable. */ }
        }
      }
      if (!isLocal(this) || !isPrivateKey(String(key))) return native.setItem.call(this, key, value);
      if (committingChange || (mode === 'plain' && raw.get(SEALED_KEY))) throw Error(changedElsewhere);
      if (mode === 'locked' || mode === 'locking') throw lockedError();
      if (mode === 'unlocked') {
        if (key === COLLECTION) witnessRollback(this, memory.get(key));
        memory.set(String(key), String(value)); unsaved = true; scheduleCommit(); return;
      }
      return native.setItem.call(this, key, value);
    } },
    removeItem: { configurable: true, writable: true, value: function (key) {
      if (!isLocal(this) || !isPrivateKey(String(key))) return native.removeItem.call(this, key);
      if (committingChange || (mode === 'plain' && raw.get(SEALED_KEY))) throw Error(changedElsewhere);
      if (mode === 'locked' || mode === 'locking') throw lockedError();
      if (mode === 'unlocked') { if (memory.delete(String(key))) { unsaved = true; scheduleCommit(); } return; }
      return native.removeItem.call(this, key);
    } },
    clear: { configurable: true, writable: true, value: function () {
      if (!isLocal(this)) return native.clear.call(this);
      if (committingChange || (mode === 'plain' && raw.get(SEALED_KEY))) throw Error(changedElsewhere);
      if (mode === 'plain') return native.clear.call(this);
      if (mode === 'locked' || mode === 'locking') throw lockedError();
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
      native.clearPhotos.call(store);
      for (const record of records) native.put.call(store, record);
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
    });
  } finally { db.close(); }
}

function queuePhotoWrite(id, work) {
  let baseline;
  const task = writes.catch(() => {}).then(() => sealedLock(async () => {
    requireCurrentEnvelope();
    if (id !== null) {
      // Capture the durable row under the writer lock, before the mutation.
      // An unreadable baseline is distinct from a confirmed missing row.
      let request;
      await withPhotoStore('readonly', store => {
        request = store.get ? store.get(id) : native.getAll.call(store);
      });
      const result = request.result;
      baseline = (Array.isArray(result) ? result.find(row => row.id === id) : result) ?? null;
    }
    await work();
    await commitMemory();
  }));
  pendingPhotos.add(task);
  writes = task.catch(error => {
    if (id !== null && !failedPhotos.has(id)) retryBases.set(id, baseline);
    failedPhotos.add(id);
    photoError = error.message;
    emit();
  });
  task.then(() => { if (!lastWriteError && pendingPhotos.size <= 1) unsaved = false; }, () => {}).finally(() => pendingPhotos.delete(task)).catch(() => {});
  return task;
}

function requireFinishedRotation() {
  if (pendingRotation || pendingRotationOf(raw.get(SEALED_KEY))) {
    throw Error('Finish photo recovery before clearing photos.');
  }
}

function installPhotos() {
  if (!globalThis.IDBObjectStore) return;
  const proto = IDBObjectStore.prototype;
  native.clearPhotos = proto.clear;
  for (const name of ['getAll', 'put', 'delete']) native[name] = proto[name];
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
    if (isPhotoStore(this) && (committingChange || (mode === 'plain' && raw.get(SEALED_KEY)))) throw Error(changedElsewhere);
    if (!isPhotoStore(this) || mode === 'plain' || record?.sealed) return native.put.call(this, record, ...rest);
    if (mode === 'locked') throw lockedError();
    photoMemory.set(record.id, record);
    unsaved = true;
    const key = activeKey;
    queuePhotoWrite(record.id, async () => {
      const sealed = await encryptPhotoRecord(record);
      if (activeKey !== key) return;
      if (pendingRotation) await finishPendingRotation(key);
      await writePhotoRecord(sealed);
    });
    return native.getAll.call(this);
  };
  proto.delete = function (id) {
    if (isPhotoStore(this) && (committingChange || (mode === 'plain' && raw.get(SEALED_KEY)))) throw Error(changedElsewhere);
    if (!isPhotoStore(this) || mode === 'plain') return native.delete.call(this, id);
    if (mode === 'locked') throw lockedError();
    photoMemory.delete(id);
    unsaved = true;
    queuePhotoWrite(id, async () => {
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
    if (isPhotoStore(this) && (committingChange || (mode === 'plain' && raw.get(SEALED_KEY)))) throw Error(changedElsewhere);
    if (!isPhotoStore(this) || mode === 'plain') return native.clearPhotos.call(this);
    if (mode === 'locked') throw lockedError();
    requireFinishedRotation();
    const before = new Map(photoMemory);
    photoMemory.clear();
    unsaved = true;
    queuePhotoWrite(null, async () => {
      requireFinishedRotation();
      clearBaseline ??= before;
      await replaceRawPhotos([]);
      clearBaseline = null;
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
    // Decide and promote in one transaction. Missing live rows with an
    // outstanding shadow are deletions, never a request to recreate a photo.
    await updatePhotosIfCurrent(async records => {
      const live = new Map(records.filter(isLivePhotoRecord).map(record => [record.id, record]));
      const puts = [], deletes = [], removed = new Set();
      for (const shadow of records) {
        const parts = shadowParts(shadow.id);
        if (parts?.rotationId !== rotationId) continue;
        const id = parts.photoId;
        const current = live.get(id);
        deletes.push(shadow.id);
        if (!current) {
          removed.add(await rotationPhotoDigest(rotationId, id));
          continue;
        }
        if (await canDecryptPhoto(key, current, id)) continue;
        if (!current.sealed) puts.push(await encryptPhotoRecord(current, key));
        else if (!shadow.sourceIv || current.iv === shadow.sourceIv) {
          puts.push({ id, sealed: true, iv: shadow.iv, data: shadow.data });
        } else throw Error(changedElsewhere);
      }
      requireCurrentEnvelope();
      if (removed.size && pendingRotationPhotos) {
        const retained = pendingRotationPhotos.filter(token => !removed.has(token));
        saveEnvelope(withPendingRotation(loadedEnvelope, rotationId, retained));
        pendingRotationPhotos = retained;
      }
      return { puts, deletes };
    });
    if (_debug.simulateCrash === 'phase3_after_promote') throw simulatedCrash();

    // Verify every expected photo has a decryptable live copy under the new key before clearing the marker.
    const after = await sealedPhotoSnapshot(key);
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
const sealedLock = work => vaultLock(SEALED_KEY, work);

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
    handledWishlist = payload.handledWishlist;
    quarantinedCollection = payload.quarantinedCollection;
    sealedIds = rememberIds(payload);
    reconciled = payload.reconciled;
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
  const payload = memoryPayload();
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
  if ((lastWriteError || photoError) && activeKey && (mode === 'unlocked' || mode === 'locking') && !keyChangeInProgress) {
    // Retry only failed photo operations. A record failure must never replay
    // unrelated cached photos over another tab's live data.
    const retry = writes.catch(() => {}).then(() => sealedLock(async () => {
      requireCurrentEnvelope();
      await finishPendingRotation();
      if (photoError && globalThis.indexedDB) {
        const clear = failedPhotos.has(null);
        const ids = clear ? photoMemory.keys() : failedPhotos;
        const sealed = [], deleted = [];
        for (const id of ids) {
          if (photoMemory.has(id)) sealed.push(await encryptPhotoRecord(photoMemory.get(id)));
          else deleted.push(id);
        }
        if (clear) {
          requireFinishedRotation();
          // A sibling photo write can outlive a failed envelope commit. Check
          // each live row inside the transaction before retrying the clear.
          const applied = await updatePhotosIfCurrent(async rows => {
            for (const row of rows.filter(isLivePhotoRecord)) {
              const live = await decryptPhotoRecord(activeKey, row);
              if (!await samePhoto(live, clearBaseline?.get(row.id)) &&
                  !await samePhoto(live, photoMemory.get(row.id))) return null;
            }
            return { puts: sealed, deletes: rows.filter(row => !photoMemory.has(row.id)).map(row => row.id) };
          });
          if (!applied) {
            photoError = changedElsewhere;
            throw Error(changedElsewhere);
          }
          clearBaseline = null;
        } else {
          // The envelope can stay unchanged after a sibling commits photo bytes.
          // Retry the whole batch only if each row is original or already ours.
          const applied = await updatePhotosIfCurrent(async rows => {
            const stored = new Map(rows.map(row => [row.id, row]));
            for (const id of failedPhotos) {
              const row = stored.get(id);
              const original = retryBases.get(id);
              if (row ? matchesSealed(row, original) : original === null) continue;
              const intended = photoMemory.get(id);
              if (row ? !await samePhoto(await decryptPhotoRecord(activeKey, row), intended) : intended) return null;
            }
            return { puts: sealed, deletes: deleted };
          });
          if (!applied) {
            photoError = changedElsewhere;
            throw Error(changedElsewhere);
          }
        }
        await verifyPhotos();
        failedPhotos.clear();
        retryBases.clear();
        photoError = null;
      }
      await commitMemory();
    }));
    writes = retry.catch(error => { lastWriteError = error.message; emit(); });
    try { await retry; lastWriteError = null; unsaved = false; }
    catch (error) { lastWriteError = error.message; }
  }
  if (photoError || lastWriteError) throw Error(photoError || lastWriteError);
}
pendingCount = () => pendingPhotos.size;

// Only remove the exact plaintext that was verified in the sealed copy.
function scrubPlaintext(entries, settingUp = false) {
  for (const [key, value] of entries) {
    try { if (isPrivateKey(key) && raw.get(key) === value) raw.remove(key); }
    catch { /* Retain the verified encrypted copy even if cleanup fails. */ }
  }
  try {
    const recovery = new Map(entries).get(RECOVERY_KEY);
    if (recovery != null && sessionStorage.getItem(RECOVERY_KEY) === recovery) sessionStorage.removeItem(RECOVERY_KEY);
  } catch { /* session storage may be unavailable */ }
  if (settingUp) return;
  try {
    if (!plaintextEntries().length) return;
  } catch {
    showSaveError('Could not confirm removal of unencrypted data on this device.');
    return;
  }
  showSaveError('Another tab saved data outside the protected Vault. These changes have not been merged. The unencrypted copy was kept on this device for recovery.');
}

// Replace an exact output atomically with a valid empty store first.
// While cleanup is pending the empty bytes contain no private records.
// Physical deletion is only housekeeping after retirement.
const emptyDestination = name => name === WISHLIST ? '[]\n' : name === COLLECTION ?
  JSON.stringify({ format: 'mrtictoctalk.collection', version: 1, revision: 'vault-cleanup',
    watches: [], held: [], conflicts: [], backed_up_on: '' }) : undefined;

function retireDisable() {
  raw.remove(DISABLE_KEY);
  removeNeutralCopies();
}

function removeNeutralCopies() {
  for (const name of [COLLECTION, WISHLIST]) if (raw.get(name) === emptyDestination(name)) raw.remove(name);
}

function plaintextEntries() {
  const entries = [];
  for (const key of raw.keys()) {
    if (!isPrivateKey(key)) continue;
    const text = raw.get(key);
    if (text !== emptyDestination(key)) entries.push([key, text]);
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

export function isEncrypted() {
  if (!installed) return false;
  const value = raw.get(SEALED_KEY);
  return value !== null && isAtRestEnvelope(value);
}

export function install(storage = globalThis.localStorage) {
  if (installed) return status();
  installStorage(storage);
  installPhotos();
  installed = true;
  // Never discard an older staging envelope that may be the only key to live photos.
  try {
    if (raw.get(SEALED_KEY) !== null && isAtRestEnvelope(raw.get(SEALED_KEY))) mode = 'locked';
    if (mode === 'plain' && !raw.get(SEALED_KEY)) {
      if (raw.get(DISABLE_KEY)) raw.remove(DISABLE_KEY);
      clearDeferredStorage();
      if (globalThis.indexedDB) sealedLock(async () => {
        if (raw.get(SEALED_KEY)) return;
        const records = await readRawPhotos();
        if (!raw.get(SEALED_KEY) && records.some(row => row.id === deferredId)) await applyPhotoChanges([], [deferredId]);
      }).catch(() => { /* Retry at the next plain startup. */ });
    }
    if (mode === 'locked') raw.remove(STAGING_KEY);
    else if (raw.get(SETUP_KEY)) sealedLock(cleanAbandonedSetup).catch(() =>
      showSaveError('Photo setup cleanup will be retried when you turn protection on.'));
    else if (raw.get(STAGING_KEY)) showSaveError('Protection was interrupted. Use the same passphrase to recover your photos.');
  } catch { /* storage unavailable; the app reports it */ }
  return status();
}

export async function enableEncryption(passphrase) {
  if (!installed) install();
  return protectionChange(() => sealedLock(() => enableUnderLock(passphrase)));
}

async function cleanAbandonedSetup() {
  if (raw.get(SEALED_KEY) || !raw.get(SETUP_KEY)) return;
  await deleteOrphanShadows();
  raw.remove(STAGING_KEY);
  raw.remove(SETUP_KEY);
}

// Older versions sealed live photos before committing. Verify every sealed
// photo before restoring any of them, keeping staging intact on a wrong key.
async function recoverLegacySetup(passphrase) {
  const staged = raw.get(STAGING_KEY);
  const sealed = (await readRawPhotos()).filter(record => isLivePhotoRecord(record) && record.sealed);
  if (!sealed.length) return;
  if (!staged) throw Error('Existing protected photos need recovery before protection can be turned on.');
  const { key } = await unlockAtRest(staged, passphrase);
  const photos = await Promise.all(sealed.map(record => decryptPhotoRecord(key, record)));
  await undoPhotoSwap(photos, sealed);
}

async function enableUnderLock(passphrase) {
  if (mode !== 'plain' || raw.get(SEALED_KEY) !== null) throw Error('Passphrase protection is already on.');
  await cleanAbandonedSetup();
  await recoverLegacySetup(passphrase);
  const newSalt = randomBytes(SALT_BYTES);
  const key = await deriveKey(passphrase, newSalt, ITERATIONS);
  for (let attempt = 0; attempt < 3; attempt++) {
    const entries = plaintextEntries();
    const photos = (await readRawPhotos()).filter(isLivePhotoRecord);
    if (photos.some(photo => photo.sealed)) throw Error('Existing protected photos need recovery before protection can be turned on.');
    const setup = btoaBytes(randomBytes(16));
    const sealed = await Promise.all(photos.map(photo => encryptPhotoRecord(photo, key)));
    const payload = JSON.stringify({ revision: 1, entries, sealedIds: rememberIds({ revision: 1, entries }, true) });
    const expected = await Promise.all(photos.map(photo => rotationPhotoDigest(setup, photo.id)));
    const envelope = withPendingRotation(await sealAtRest(key, newSalt, payload, ITERATIONS), setup, expected);
    let interrupted = false;
    try {
      raw.set(SETUP_KEY, setup);
      raw.set(STAGING_KEY, envelope);
      if (await openAtRest(key, raw.get(STAGING_KEY)) !== payload) throw Error('Encryption could not be verified.');
      await applyPhotoChanges(sealed.map(photo => ({ ...photo, id: shadowPhotoId(setup, photo.id) })), []);
      if (_debug.simulateCrash === 'setup_shadow') throw simulatedCrash();
      const records = await readRawPhotos();
      const stored = new Map(records.map(record => [record.id, record]));
      let changed = records.filter(isLivePhotoRecord).length !== photos.length;
      for (const photo of photos) {
        const shadow = stored.get(shadowPhotoId(setup, photo.id));
        if (!shadow || !await samePhoto(photo, await decryptPhotoAs(key, shadow, photo.id))) throw Error('Photo encryption could not be verified.');
        if (!await samePhoto(photo, stored.get(photo.id))) changed = true;
      }
      if (changed || JSON.stringify(plaintextEntries()) !== JSON.stringify(entries)) continue;
      if (raw.get(STAGING_KEY) !== envelope) throw Error(changedElsewhere);
      // Standard writers take these same resource locks. Revalidate after
      // acquiring them, without holding a writer lock across key derivation.
      const committed = await vaultLock('mrtictoctalk:collection:v1', () =>
        vaultLock('mrtictoctalk:app-wishlist:v1', () => supportLock(() => {
          if (JSON.stringify(plaintextEntries()) !== JSON.stringify(entries)) return false;
          saveEnvelope(envelope);
          return true;
        })));
      if (!committed) continue;
      if (_debug.simulateCrash === 'setup_commit') throw simulatedCrash();
      mode = 'locked';
      return await unlockUnderLock(passphrase);
    } catch (error) {
      interrupted = error.simulatedCrash;
      if (raw.get(SEALED_KEY)) {
        mode = 'locked';
        throw Error('Protection was committed. Unlock to finish photo recovery. ' + error.message);
      }
      throw Error('Could not save the encrypted Vault. Your data is unchanged. ' + error.message);
    } finally {
      if (!interrupted && !raw.get(SEALED_KEY)) await cleanAbandonedSetup();
    }
  }
  throw Error('Your Vault changed in another tab. Passphrase protection was not turned on. Reload and try again.');
}

// Promote only after commit. A plaintext photo added or replaced during
// staging takes priority over its shadow, in the same readwrite transaction.
async function promoteSetup(setup, key) {
  await updatePhotosIfCurrent(async records => {
    const shadows = new Map(records.map(record => [record.id, record]));
    const puts = [];
    for (const live of records.filter(isLivePhotoRecord)) {
      if (live.sealed) continue;
      const shadow = shadows.get(shadowPhotoId(setup, live.id));
      if (shadow && await samePhoto(live, await decryptPhotoAs(key, shadow, live.id))) {
        puts.push({ ...shadow, id: live.id });
      } else puts.push(await encryptPhotoRecord(live, key));
    }
    return puts;
  });
  if (_debug.simulateCrash === 'setup_promote') throw simulatedCrash();
}

const COLLECTION = 'mrtictoctalk:collection:v1';
const WISHLIST = 'mrtictoctalk:app-wishlist:v1';

// Keep prior IDs inside the encrypted envelope. A replacement can be
// completely disjoint from a snapshot taken before the deletion.
const heldIdentity = row => typeof row?.record?.id === 'string' ? row.record.id :
  row?.key != null && row.index != null ? JSON.stringify([row.key, row.index]) : null;
// Damaged IDs can refer to several source slots. Keep bare IDs for
// ordinary rows and remember the slots after one duplicate is resolved.
const heldSource = row => typeof row?.record?.id === 'string' && row.key != null && row.index != null
  ? JSON.stringify([row.record.id, row.key, row.index]) : null;
function heldMatcher(history, ...groups) {
  const sources = new Map();
  const add = source => {
    if (!source) return;
    const [id] = JSON.parse(source);
    if (!sources.has(id)) sources.set(id, new Set());
    sources.get(id).add(source);
  };
  for (const source of history?.heldSources ?? []) add(source);
  for (const rows of groups) for (const row of rows ?? []) add(heldSource(row));
  return row => sources.get(row?.record?.id)?.size > 1 ? heldSource(row) ?? heldIdentity(row) : heldIdentity(row);
}
// Several independent conflicts can share a watch ID. Track the pair.
const conflictIdentity = pair => JSON.stringify(pair);

// During deferral a change to the alternative watch changes the serialized
// pair. Link it to the original only if the unchanged side is unambiguous.
// Keep the full pair as the history key, including for duplicate conflicts.
function deferredConflictMatcher(original = [], ...groups) {
  const anchors = new Map();
  // Only notes can vary in an otherwise identical alternative. Keep
  // every other distinguishing field and reject ambiguous groups.
  const anchor = ([left, { notes, ...right }]) => canonical([left, right]);
  for (const pair of original) anchors.set(anchor(pair), conflictIdentity(pair));
  for (const rows of [original, ...groups]) {
    const seen = new Set();
    for (const pair of rows ?? []) {
      const key = anchor(pair);
      if (seen.has(key)) anchors.delete(key);
      seen.add(key);
    }
  }
  return pair => anchors.get(anchor(pair)) ?? conflictIdentity(pair);
}

function rememberIds({ entries, revision, sealedIds: prior, reconciled: snapshots }, initial = false) {
  const values = new Map(entries);
  const result = { incomplete: prior ? prior.incomplete : revision !== 1 };
  if (prior?.observationGuard) result.observationGuard = true;
  const sequence = Math.max(prior?.observedThrough ?? 0, observationSequence(snapshots));
  if (sequence) result.observedThrough = sequence;
  for (const [key, field] of [[COLLECTION, 'collection'], [WISHLIST, 'wishlist']]) {
    const ids = new Set(prior?.[field]);
    try {
      const value = JSON.parse(values.get(key) ?? 'null');
      const rows = key === COLLECTION ? value?.watches : value;
      for (const row of rows ?? []) if (typeof row?.id === 'string') ids.add(row.id);
    } catch { /* Unreadable entries stay intact for recovery. */ }
    result[field] = [...ids];
  }
  for (const [field, identity] of [['held', heldIdentity], ['conflicts', conflictIdentity]]) {
    const ids = new Set(prior?.[field]);
    if (!initial && (!prior?.[field] || prior[field + 'Incomplete'])) result[field + 'Incomplete'] = true;
    try {
      const rows = JSON.parse(values.get(COLLECTION) ?? '{}')[field] ?? [];
      const identify = field === 'held' ? heldMatcher(prior, rows) : identity;
      if (field === 'held') {
        const sources = new Set(prior?.heldSources);
        for (const row of rows) if (heldSource(row)) sources.add(heldSource(row));
        if (sources.size) result.heldSources = [...sources];
      }
      for (const row of rows) {
        const id = identify(row);
        if (id != null) ids.add(id);
      }
    } catch { /* Preserve unreadable entries. */ }
    result[field] = [...ids];
  }
  return result;
}

function memoryPayload() {
  const entries = [...memory.entries()];
  for (const name of Object.keys(reconciled ?? {})) if (raw.get(name) == null) delete reconciled[name];
  sealedIds = rememberIds({ entries, revision, sealedIds, reconciled });
  // Preserve the legacy missing-guard signal as well as the explicit
  // session-only state used before the first protected edit.
  if (reserveObservationGuard()) sealedIds.observationGuard = true;
  return JSON.stringify({ revision: revision + 1, entries, handledWishlist, quarantinedCollection, sealedIds, reconciled });
}

function retainSnapshot(sealed, incoming, preferSealed, history, field) {
  const copies = new Map(incoming.map(row => [row.id, row]));
  const active = new Set(sealed.map(row => row.id));
  const known = new Set(history[field]);
  const additions = incoming.filter(row => !active.has(row.id));
  // Revision one is the initial seal. Older, subsequently rewritten
  // envelopes cannot prove whether disjoint IDs were previously deleted.
  if (additions.some(row => history.incomplete || known.has(row.id))) return true;
  // An unreserved copy containing all sealed rows unchanged can safely
  // contribute never-sealed additions even after its session was lost.
  if (additions.length && !history.observationGuard && !raw.get(observationGuard) &&
      !raw.get(observationWatermark) && sealed.every(row => canonical(row) === canonical(copies.get(row.id)))) return false;
  let complete = true;
  for (const row of sealed) {
    const copy = copies.get(row.id);
    if (!copy) { complete = false; continue; }
    if (Object.keys(copy).some(key => JSON.stringify(copy[key]) !== JSON.stringify(row[key]))) {
      if (!preferSealed) return true;
      complete = false;
    } else if (additions.length) return true;
  }
  return complete;
}

// This reserved shadow has no photo suffix and is never a live photo or
// rotation candidate. Authenticate its original base even as the store advances.
const deferredId = ROTATION_PREFIX + 'reconciliation';
const publishedDisableId = ROTATION_PREFIX + 'publishedDisable';
const rejectedDisableId = ROTATION_PREFIX + 'rejectedDisable';
// A successful setup scrub starts a new source. A tab that can only
// save its comparison in session storage revokes this even at quota.
const scrubbedKey = deferredId + ':scrubbed';
const observationGuard = deferredId + ':ready';
const observationWatermark = deferredId + ':latest';
const observationSequence = values => Math.max(0, ...Object.values(values ?? {}).map(row => row?.sequence ?? 0));

function watermark() {
  try { return JSON.parse(raw.get(observationWatermark)) ?? {}; }
  catch { return {}; }
}
function clearDeferredStorage(committed = 0) {
  // Remove encrypted shadows only after the envelope owns their sequence.
  // Keep a fixed-size reservation for the next loss signal.
  try {
    if (committed) raw.set(observationWatermark, JSON.stringify({ committed }).padEnd(32));
    else raw.remove(observationWatermark);
  } catch { /* Retry on startup. */ }
  try { raw.remove(deferredId); } catch { /* Retry on startup. */ }
  try { sessionStorage.removeItem(deferredId); } catch { /* Optional storage. */ }
  try { if (!raw.get(SEALED_KEY)) { raw.remove(observationGuard); raw.remove(scrubbedKey); } } catch { /* Retry on plain startup. */ }
}

async function saveObservation(record) {
  try {
    if (globalThis.indexedDB) {
      await applyPhotoChanges([record], []);
      return true;
    }
  } catch { /* The local store may still have room. */ }
  try { raw.set(deferredId, JSON.stringify(record)); return true; }
  catch { return false; }
}

function sessionObservation() {
  try { return JSON.parse(sessionStorage.getItem(deferredId)); } catch { return null; }
}

// An envelope revision can advance without observing either plaintext key.
function nextSequence(previous, revision) {
  return Math.max(previous?.sequence ?? 0, revision ?? 0) + 1;
}

async function observationsFor(payload, key, shadow, includeSession = true) {
  let local;
  try { local = JSON.parse(raw.get(deferredId)); } catch { /* Try the other stores. */ }
  const session = includeSession && sessionObservation();
  const latest = watermark();
  const observations = [shadow, local, latest.record, session].filter(Boolean);
  let found = false;
  const sessionOnly = includeSession && missingObservation(payload.sealedIds);
  for (const observation of observations) {
    let saved;
    try { saved = JSON.parse(await openText(key, observation.box, deferredId + observation.base)); }
    catch { continue; } // Stale protection key.
    // An older durable record cannot account for a lost session.
    const sequence = observationSequence(saved.reconciled);
    const committed = Math.max(latest.committed ?? 0, payload.sealedIds?.observedThrough ?? 0);
    if (sequence < (latest.sequence ?? 0) || (committed && sequence <= committed)) continue;
    if (!sessionOnly || observation === session || latest.sequence) found = true;
    else continue;
    for (const [name, baseline] of Object.entries(saved.reconciled ?? {})) {
      const current = payload.reconciled?.[name];
      if (baseline && (!current || (baseline.sequence ?? 0) >= (current.sequence ?? 0))) {
        payload.reconciled = { ...payload.reconciled, [name]: baseline };
      }
    }
    for (const field of ['handledWishlist', 'quarantinedCollection']) {
      if (saved[field]) payload[field] = [...new Set([payload[field] ?? [], saved[field]].flat())];
    }
  }
  return { found, present: observations.length > 0 };
}

// The optional reservation must never rearm a lost session.
// Keep an unresolved independent edit separate through a later lock.
function reserveObservationGuard() {
  if (raw.get(scrubbedKey) === '2' || sealedIds.observationGuard || raw.get(observationWatermark)) return false;
  const current = raw.get(observationGuard);
  if (current != null) return current === '1';
  try {
    // Reserve a fixed-size watermark before quota pressure. Its presence
    // makes removal of the ready flag meaningful even on revision one.
    raw.set(observationWatermark, JSON.stringify({ sequence: 0 }).padEnd(32));
    raw.set(observationGuard, '1');
    return true;
  } catch { return false; }
}

function missingObservation(history) {
  const guard = raw.get(observationGuard);
  const pending = watermark().sequence;
  if (pending && history?.observedThrough >= pending) return false;
  return guard === '0' || Boolean(pending) ||
    (!guard && (history?.observationGuard || raw.get(observationWatermark)));
}

async function deferObservation(key, { reconciled, handledWishlist, quarantinedCollection }, replacing) {
  const base = await rotationPhotoDigest(deferredId, loadedEnvelope);
  const box = await sealText(key, JSON.stringify({ reconciled, handledWishlist, quarantinedCollection }), deferredId + base);
  const record = { id: deferredId, base, box };
  const sequence = observationSequence(reconciled);
  if (await saveObservation(record)) {
    try { raw.set(observationWatermark, JSON.stringify({ sequence })); }
    catch { /* The authenticated durable observation is still readable. */ }
    if (raw.get(observationGuard) === '0') {
      try { raw.set(observationGuard, '1'); } catch { /* Retry on unlock. */ }
    }
    return;
  }
  // A stale durable observation must never stand in for a newer session.
  // Retain the encrypted replacement alongside its sequence when space
  // allows. Even at capacity the reserved sequence fits without growth.
  let previous = replacing || raw.get(deferredId);
  if (!previous) {
    try { previous = (await readRawPhotos()).some(row => row.id === deferredId); }
    catch { previous = true; } // The durable store may be temporarily unavailable.
  }
  try { raw.set(observationWatermark, JSON.stringify({ sequence, record: previous ? record : undefined })); }
  catch {
    try { raw.set(observationWatermark, JSON.stringify({ sequence })); }
    catch { raw.remove(observationGuard); }
  }
  try { raw.set(observationGuard, '0'); }
  catch { raw.remove(observationGuard); }
  raw.remove(scrubbedKey);
  try { sessionStorage.setItem(deferredId, JSON.stringify(record)); } catch { /* Keep unlock available. */ }
  // Retry transient transaction failures before returning to a tab that
  // may close without an explicit lock.
  if (await saveObservation(record)) {
    try { raw.set(observationGuard, '1'); } catch { /* The sequence still identifies the record. */ }
  }
}

// A deferred writer can edit its new rows at capacity. Require all
// previously shared records to remain unchanged before deferring again.
function onlyDeferredAdditions(name, baseline, text) {
  const before = JSON.parse(baseline.plain), copy = JSON.parse(text);
  const rows = data => name === COLLECTION ? data.watches : data;
  const current = new Map(rows(copy).map(row => [row.id, row]));
  const retained = JSON.parse(baseline.retained ?? baseline.plain);
  return current.size === rows(copy).length &&
    rows(before).every(row => canonical(current.get(row.id)) === canonical(row)) &&
    ['held', 'conflicts'].every(field => canonical(retained[field]) === canonical(copy[field]));
}

async function adoptPlaintext(payload, opened, setup, preferSealed = false, retryMetadata = false) {
  const originalRevision = payload.revision;
  const originalPayload = { ...payload };
  const replacing = Boolean(payload.sealedIds?.observedThrough || observationSequence(payload.reconciled));
  const baselines = { ...payload.reconciled };
  const history = rememberIds(payload);
  const originalValues = new Map(payload.entries);
  const values = new Map(originalValues);
  const observed = plaintextEntries();
  // The authenticated envelope already contains these exact bytes. Free
  // their space before saving any differing copy's reconciliation digest.
  const reclaim = () => {
    if (setup || raw.get(DISABLE_KEY)) return;
    requireCurrentEnvelope();
    for (const [name, text] of observed) {
      if ((name === COLLECTION || name === WISHLIST) && originalValues.get(name) === text &&
          raw.get(name) === text) raw.remove(name);
    }
  };
  reclaim();
  let changed = retryMetadata, merged = false, additive = true;
  const repeated = new Set();
  for (const key of Object.keys(baselines)) {
    if (!observed.some(([name]) => name === key)) { delete baselines[key]; changed = true; }
  }
  for (const [name, text] of observed) {
    const prior = values.get(name);
    if (prior === text) {
      // A retained copy may have caught up with the sealed store. Keep
      // the agreed comparison point for the older tab's next write.
      if (baselines[name] && baselines[name].plain !== text) {
        baselines[name] = { plain: text, sealed: prior };
        changed = true;
      }
      continue;
    }
    if (!setup && (name === COLLECTION || name === WISHLIST)) {
      // Older envelopes stored a single digest. Remember differing copies
      // even when a conflict prevents automatic reconciliation.
      const field = name === COLLECTION ? 'quarantinedCollection' : 'handledWishlist';
      const seen = [payload[field] ?? []].flat();
      const fingerprint = await rotationPhotoDigest(name, text);
      const baseline = baselines[name];
      if (baseline?.plain === text && !baseline.pending) continue;
      const replay = seen.includes(fingerprint);
      if (!replay) payload[field] = [...seen, fingerprint];
      changed = true;
      baselines[name] = { plain: text, sealed: prior };
      if (replay && !baseline) continue;
      if (baseline) {
        try {
          const { next, conflict, conflictRows } = await reconcileCopy(name, prior, text, baseline, history, false);
          if (conflict) Object.assign(baselines[name], { conflict, conflictRows });
          if (next !== prior) {
            values.set(name, next);
            merged = true;
            if (baseline.deferred === fingerprint) repeated.add(name);
            else if (!baseline.deferred || !onlyDeferredAdditions(name, baseline, text)) additive = false;
          }
          baselines[name].sealed = next;
        } catch { baselines[name] = baseline; } // Keep the last readable comparison.
        continue;
      }
    }
    let next = text;
    if (name === COLLECTION || name === WISHLIST) {
      try {
        const incoming = JSON.parse(text);
        const original = prior == null ? null : JSON.parse(prior);
        if (!setup) {
          const rows = value => name === COLLECTION ? value?.watches : value;
          const copies = new Map(rows(incoming).map(row => [row.id, row]));
          if (!rows(original)?.length || !rows(original).every(row =>
              canonical(row) === canonical(copies.get(row.id)))) additive = false;
        }
        const union = (a, b, id) => [...new Map((preferSealed ? [...b, ...a] : [...a, ...b]).map(row => [id(row), row])).values()];
        if (name === COLLECTION) {
          const { openCollection, newId } = await import('../watch-search/collection-store.js');
          const validate = value => openCollection({ getItem: () => value }).load();
          if (validate(text).error || (prior && validate(prior).error)) continue;
          if (!setup && retainSnapshot(original?.watches ?? [], incoming.watches, preferSealed, history, 'collection')) {
            // A duplicate record ID in a distinct source slot is an addition
            // even if the watch snapshot itself must stay quarantined.
            const sources = new Set(history.heldSources);
            const extra = incoming.held.filter(row => heldSource(row) && !sources.has(heldSource(row)) &&
              original?.held.some(other => heldSource(other) && other.record.id === row.record.id));
            if (!extra.length || history.incomplete || history.heldIncomplete) continue;
            next = JSON.stringify({ ...original, held: [...original.held, ...extra] });
          }
          if (!setup) {
            next = (await reconcileCopy(name, prior, next, null, history, false)).next;
            if (next === prior) continue;
          } else {
            if (original) {
              incoming.watches = union(original.watches, incoming.watches, row => row.id);
              for (const key of ['held', 'conflicts']) incoming[key] = union(original[key], incoming[key], JSON.stringify);
            }
            incoming.revision = newId();
            incoming.backed_up_on = '';
            next = JSON.stringify(incoming);
            if (validate(next).error) continue;
          }
        } else {
          const { readWishlistBackup, wishlistBackup } = await import('./wishlist.mjs');
          const rows = readWishlistBackup(wishlistBackup(incoming));
          if (!setup && retainSnapshot(original ?? [], rows, preferSealed, history, 'wishlist')) continue;
          next = JSON.stringify(union(original ?? [], rows, row => row.id));
        }
      } catch { continue; } // Leave unreadable copies visible for manual recovery.
    } else if (!setup) continue;
    if (!setup) baselines[name].sealed = next;
    values.set(name, next);
    merged = true;
    changed = true;
  }
  if (!setup) {
    const last = Math.max(originalRevision ?? 0, history.observedThrough ?? 0, observationSequence(payload.reconciled));
    for (const [name, baseline] of Object.entries(baselines)) {
      const previous = payload.reconciled?.[name];
      if (baseline && baseline !== previous) baseline.sequence = nextSequence(previous, last);
    }
    payload.reconciled = baselines;
  }
  if (changed) {
    const priorHistory = payload.sealedIds;
    payload.entries = [...values];
    // On an older, already incomplete envelope, defer adding ID history
    // until the next data write if the only change is a retained digest.
    if (merged || !history.incomplete) payload.sealedIds = rememberIds({ ...payload, sealedIds: history });
    payload.revision++;
    const text = JSON.stringify(payload);
    const envelope = await sealAtRest(opened.key, opened.salt, text, opened.iterations);
    if (await openAtRest(opened.key, envelope) !== text) throw Error('Encryption could not be verified.');
    try { saveEnvelope(envelope); }
    catch (error) {
      if (setup || !quotaError(error)) throw error;
      reclaim();
      try { saveEnvelope(envelope); }
      catch (retry) {
        if (!quotaError(retry) || (merged && !additive)) throw retry;
        if (merged) {
          // A retry of the same deferred input needs no new reservation.
          if (repeated.size && observed.every(([name]) =>
              repeated.has(name) || baselines[name] === originalPayload.reconciled?.[name])) {
            Object.assign(payload, originalPayload);
            return false;
          }
          // The shared rows matched exactly. Compare the next copy with
          // the original sealed rows, leaving additions eligible for retry.
          for (const [name, baseline] of Object.entries(baselines)) {
            const prior = originalValues.get(name);
            if (prior && values.get(name) !== prior) {
              const previous = originalPayload.reconciled?.[name];
              baselines[name] = { plain: previous?.deferred ? previous.plain : prior,
                sealed: prior, retained: baseline.plain, sequence: baseline.sequence, pending: true,
                deferred: await rotationPhotoDigest(name, baseline.plain) };
              // Only the shared watches were checked for equality. A held
              // or conflict row is shared only if it was actually present.
              if (name === COLLECTION && !previous?.deferred) {
                const shared = JSON.parse(prior), incoming = JSON.parse(baseline.plain);
                for (const field of ['held', 'conflicts']) {
                  const identity = field === 'held' ? heldMatcher(history, shared.held, incoming.held) :
                    deferredConflictMatcher(shared.conflicts, incoming.conflicts);
                  const visible = new Set((incoming[field] ?? []).map(row => identity(row) ?? canonical(row)));
                  shared[field] = (shared[field] ?? []).filter(row => visible.has(identity(row) ?? canonical(row)));
                }
                baselines[name].plain = JSON.stringify(shared);
              }
            }
          }
          for (const field of Object.keys(payload)) delete payload[field];
          Object.assign(payload, originalPayload, { reconciled: baselines });
          await deferObservation(opened.key, payload, replacing);
          return false;
        }
        // A deferred observation has not advanced the committed sequence.
        payload.sealedIds = priorHistory;
        await deferObservation(opened.key, payload, replacing);
        payload.revision = originalRevision;
        return false;
      }
    }
  }
  // Only setup scrubs a differing copy included in the verified union.
  if (setup) for (const [name, text] of observed) {
    if (values.has(name) && raw.get(name) === text &&
        (values.get(name) === text || values.get(name) !== originalValues.get(name))) raw.remove(name);
  }
}

async function finishSetup(payload, opened, setup, decrypted) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await adoptPlaintext(payload, opened, true);
    // Recheck after the scrub as well. A write already in flight in a plain
    // tab may have completed while the committed photos were being verified.
    let live = (await readRawPhotos()).filter(isLivePhotoRecord);
    if (live.some(photo => !photo.sealed)) {
      await promoteSetup(setup, opened.key);
      live = (await readRawPhotos()).filter(isLivePhotoRecord);
    }
    if (live.some(photo => !photo.sealed)) continue;
    const current = await Promise.all(live.map(photo => decryptPhotoRecord(opened.key, photo)));
    if (!plaintextEntries().length) {
      decrypted.splice(0, decrypted.length, ...current);
      raw.remove(STAGING_KEY);
      raw.remove(SETUP_KEY);
      // Only known rows can later be mistaken for missing records.
      if (payload.sealedIds?.collection?.length || payload.sealedIds?.wishlist?.length) {
        try { raw.set(scrubbedKey, '1'); } catch { /* Treat unknown origins conservatively. */ }
      }
      return;
    }
  }
  throw Error('Your Vault changed in another tab. Unlock to finish protection.');
}

// Return the verified read itself so a second read cannot introduce a
// plaintext photo between recovery and loading the in-memory collection.
async function sealedPhotoSnapshot(key) {
  for (let attempt = 0; ; attempt++) {
    const records = await readRawPhotos();
    const plain = records.filter(row => isLivePhotoRecord(row) && !row.sealed);
    if (!plain.length) return records;
    if (attempt === 3) throw Error('Your Vault changed in another tab. Unlock to finish protection.');
    const sealed = await Promise.all(plain.map(row => encryptPhotoRecord(row, key)));
    await updatePhotosIfCurrent(async rows => {
      const current = new Map(rows.map(row => [row.id, row]));
      const puts = [];
      for (const [index, photo] of plain.entries()) {
        const live = current.get(photo.id);
        if (live && !live.sealed && await samePhoto(live, photo)) puts.push(sealed[index]);
      }
      requireCurrentEnvelope();
      return puts;
    });
  }
}

async function samePhoto(a, b) {
  if (!b || a.id !== b.id || a.width !== b.width || a.height !== b.height || (a.added ?? '') !== (b.added ?? '')) return false;
  for (const field of ['full', 'thumb']) {
    if (a[field].size !== b[field]?.size) return false;
    const left = new Uint8Array(await a[field].arrayBuffer());
    const right = new Uint8Array(await b[field].arrayBuffer());
    if (!left.every((byte, i) => byte === right[i])) return false;
  }
  return true;
}

const matchesSealed = (a, b) => b?.sealed && a.id === b.id && a.iv === b.iv && a.data === b.data;
// Recheck the blobs inside the write transaction. Keep the transaction active
// while reading blob bytes, then apply the conditional writes in a request callback.
async function updatePhotosIfCurrent(plan) {
  if (!globalThis.indexedDB) return true;
  const db = await openPhotoDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite');
      const store = tx.objectStore('photos');
      const read = native.getAll.call(store);
      let changes;
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
      tx.oncomplete = () => resolve(Boolean(changes));
      read.onsuccess = () => {
        plan(read.result).then(result => { changes = result; }, error => { reject(error); changes = null; tx.abort?.(); });
        const apply = () => {
          if (changes === undefined) store.count().onsuccess = apply;
          else if (changes) {
            for (const photo of changes.puts ?? changes) native.put.call(store, photo);
            for (const id of changes.deletes ?? []) native.delete.call(store, id);
          }
        };
        apply();
      };
    });
  } finally { db.close(); }
}

// The import journal stores data URLs. Compare bytes inside the same
// readwrite transaction that changes the row, even for an unlocked Vault.
export async function conditionalPhotoWrite(id, expected, record) {
  if (!installed || !globalThis.indexedDB || !native.getAll || !globalThis.IDBObjectStore) return null;
  await flush();
  return sealedLock(async () => {
    requireCurrentEnvelope();
    if (mode !== 'plain' && mode !== 'unlocked') throw lockedError();
    const key = activeKey;
    const next = record && { ...record, id, added: new Date().toISOString().slice(0, 10) };
    const saved = next && (key ? await encryptPhotoRecord(next, key) : next);
    const written = await updatePhotosIfCurrent(async rows => {
      const row = rows.find(item => item.id === id);
      const live = row && await decryptPhotoRecord(key, row);
      const data = live && 'data:image/jpeg;base64,' + btoaBytes(new Uint8Array(await live.full.arrayBuffer()));
      requireCurrentEnvelope();
      if (data !== expected || activeKey !== key) return null;
      return saved ? [saved] : { puts: [], deletes: [id] };
    });
    if (written && key) {
      if (next) photoMemory.set(id, next);
      else photoMemory.delete(id);
      await commitMemory();
    }
    return written;
  });
}

async function undoPhotoSwap(photos, sealed) {
  await updatePhotosIfCurrent(async live => {
    const byId = new Map(live.map(record => [record.id, record]));
    return photos.filter((photo, i) => matchesSealed(sealed[i], byId.get(photo.id)));
  });
}

export async function unlock(passphrase, { allowIncompletePhotoRecovery = false } = {}) {
  if (mode === 'locking') await writes.catch(() => {});
  return sealedLock(() => unlockUnderLock(passphrase, allowIncompletePhotoRecovery));
}

// Compare JSON objects by content, preserving array order.
function canonical(value) {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

// Before the first reservation a lost session has no durable signal.
// A missing shared row is just as ambiguous as a changed one.
function checkUnreservedCopies(entries, history, baselines, observed, opening) {
  if (!history || history.observationGuard || raw.get(observationGuard) || raw.get(observationWatermark)) return;
  let changed = false;
  for (const [name, text] of observed) {
    if ((name !== COLLECTION && name !== WISHLIST) || baselines?.[name] || !entries.has(name)) continue;
    const rows = value => name === COLLECTION ? value.watches : value;
    let prior, incoming;
    try {
      prior = rows(JSON.parse(entries.get(name)));
      incoming = rows(JSON.parse(text));
    } catch { continue; }
    if (!Array.isArray(prior) || !Array.isArray(incoming)) continue;
    const known = new Set(history[name === COLLECTION ? 'collection' : 'wishlist']);
    const scrubbed = Boolean(raw.get(scrubbedKey));
    if (scrubbed && incoming.length && incoming.every(row => row?.id && !known.has(row.id))) continue;
    const copies = new Map(incoming.map(row => [row?.id, row]));
    if (prior.some(row => !copies.has(row?.id) || canonical(row) !== canonical(copies.get(row?.id)))) {
      // Open the protected data without adopting an independent edit.
      // A lost comparison still requires explicit recovery.
      if (opening && scrubbed && prior.every(row => copies.has(row?.id))) {
        raw.set(scrubbedKey, '2');
        changed = true;
        (opening.reconciled ??= {})[name] = {
          plain: text, sealed: entries.get(name), independent: true,
          sequence: nextSequence(null, opening.revision)
        };
        continue;
      }
      throw unsafeCopy();
    }
  }
  return changed;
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
  const setup = raw.get(SETUP_KEY);
  const disabling = raw.get(DISABLE_KEY);
  // All live photos, including interrupted disable copies, go through
  // the conditional readwrite transaction in sealedPhotoSnapshot below.
  if (setup) await promoteSetup(setup, opened.key);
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
  const stored = setup ? await readRawPhotos() : await sealedPhotoSnapshot(opened.key);
  const photos = incompleteRecovery ? stored.filter(isLivePhotoRecord) : await resolveLivePhotos(stored, opened.key, pendingRotation);
  const decrypted = [];
  for (const record of photos) {
    if (incompleteRecovery && !(await canDecryptPhoto(opened.key, record, record.id))) {
      try { await deletePhotoRecord(record.id); } catch { /* unreadable copy stays unused */ }
      continue;
    }
    decrypted.push(await decryptPhotoRecord(opened.key, record));
  }
  let deferred = false;
  const shadow = stored.find(row => row.id === deferredId);
  const { found: retryMetadata, present } = setup ? {} : await observationsFor(payload, opened.key, shadow);
  await lateVisibility;
  const sparse = payload.reconciled?.[COLLECTION];
  // A shorter history may have been quarantined at lock because the
  // event proving visibility was still queued. Reconstruct the sparse
  // comparison only for that first envelope and a witnessed removal.
  const initial = !sparse && !setup && !disabling && payload.revision === 1 &&
    raw.get(scrubbedKey) === '1' && new Map(payload.entries).get(COLLECTION);
  if ((initial || (sparse?.pending && sparse.sparse)) && raw.get(visibilityKey)) {
    const base = await rotationPhotoDigest(visibilityKey, envelope);
    const seen = new Set(JSON.parse(raw.get(visibilityKey)));
    const visible = new Set(sparse?.visibleServices);
    const original = JSON.parse(initial || sparse.sealed).watches;
    for (const row of original) {
      if (row.vault?.services?.length && seen.has(await serviceFingerprint(base, row))) visible.add(row.id);
    }
    if (sparse) sparse.visibleServices = [...visible];
    else if (visible.size) {
      try {
        const copies = new Map(JSON.parse(raw.get(COLLECTION)).watches.map(row => [row.id, row]));
        if (original.every(row => copies.has(row.id)) && original.some(row => visible.has(row.id) &&
            row.vault.services.length > (copies.get(row.id).vault?.services?.length ?? 0))) {
          (payload.reconciled ??= {})[COLLECTION] = { plain: initial, sealed: initial,
            pending: true, sparse: true, visibleServices: [...visible] };
        }
      } catch { /* Without a readable copy, keep the protected history. */ }
    }
  }
  // First-lock events can arrive after the observation for the other
  // store. Bind the exact incoming bytes to this envelope before using
  // its original rows as a sparse comparison point.
  if (!setup && !disabling && payload.revision === 1 && raw.get(scrubbedKey) === '1' && raw.get(visibilityKey)) {
    const base = await rotationPhotoDigest(visibilityKey, envelope);
    for (const name of [COLLECTION, WISHLIST]) {
      const prior = new Map(payload.entries).get(name), text = raw.get(name);
      if (payload.reconciled?.[name] || !prior || !text || prior === text) continue;
      const digest = await rotationPhotoDigest(base, name + text);
      const seen = new Set(JSON.parse(raw.get(visibilityKey) ?? '[]'));
      if (!seen.has(digest) || raw.get(name) !== text) continue;
      const vacant = seen.has(await rotationPhotoDigest(base, 'vacant:' + name + text));
      (payload.reconciled ??= {})[name] = { plain: prior, sealed: prior, pending: true, sparse: true,
        unpublished: true, independentStart: vacant };
    }
  }
  const independent = !setup && !disabling && !retryMetadata &&
    checkUnreservedCopies(new Map(payload.entries), payload.sealedIds, payload.reconciled, plaintextEntries(), payload);
  if (disabling) payload.reconciled = await discardDisableCopies(disabling, new Map(payload.entries), payload.reconciled, opened.key);
  const lost = !setup && !retryMetadata && missingObservation(payload.sealedIds) &&
    plaintextEntries().some(([key, text]) =>
      (key === COLLECTION || key === WISHLIST) && new Map(payload.entries).get(key) !== text);
  if (setup) await finishSetup(payload, opened, setup, decrypted);
  else if (!pendingRotation && !lost && (plaintextEntries().length || payload.reconciled)) {
    deferred = await adoptPlaintext(payload, opened, false, Boolean(disabling), retryMetadata || independent) === false;
  }
  if (!lost && !deferred && !pendingRotation) {
    if (missingObservation(payload.sealedIds) || raw.get(observationGuard) === '0') {
      try { raw.set(observationGuard, '1'); } catch { /* The committed baseline is still available. */ }
    }
    if (present || watermark().sequence) {
      if (shadow) try { await applyPhotoChanges([], [deferredId]); } catch { /* Retry on next unlock. */ }
      clearDeferredStorage(payload.sealedIds?.observedThrough);
    }
  }
  if (!lost && !deferred && !pendingRotation) {
    if (raw.get(visibilityKey)) raw.remove(visibilityKey);
    if (disabling) retireDisable();
  }
  memory = new Map(payload.entries);
  handledWishlist = payload.handledWishlist;
  quarantinedCollection = payload.quarantinedCollection;
  sealedIds = rememberIds(deferred ? { ...payload, reconciled: undefined } : payload);
  reconciled = payload.reconciled;
  photoMemory.clear();
  for (const record of decrypted) photoMemory.set(record.id, record);
  observedServices.clear();
  activeKey = opened.key;
  salt = opened.salt;
  iterations = opened.iterations;
  revision = payload.revision ?? 0;
  mode = 'unlocked';
  unsaved = false;
  lastWriteError = null;
  scrubPlaintext(payload.entries);
  emit();
  return status();
}

const saveFailedMessage = error =>
  'Your Vault was NOT locked because your latest changes could not be saved securely: ' + (error?.message ?? error) +
  ' Your Vault is still open with your changes. Free up storage or fix the problem, then lock again.';

async function persistSessionObservation(observation) {
  if (raw.get(SEALED_KEY) !== loadedEnvelope) return;
  let saved;
  try { saved = JSON.parse(await openText(activeKey, observation.box, deferredId + observation.base)); }
  catch { return; }
  const sequence = observationSequence(saved.reconciled);
  const latest = watermark();
  if (sequence < (latest.sequence ?? 0) ||
      sequence <= Math.max(latest.committed ?? 0, sealedIds.observedThrough ?? 0)) return;
  const durable = {};
  let shadow;
  try { shadow = (await readRawPhotos()).find(row => row.id === deferredId); }
  catch { return; } // Without a comparison, leave the durable record alone.
  await observationsFor(durable, activeKey, shadow, false);
  if (sequence <= observationSequence(durable.reconciled)) return;
  if (await saveObservation(observation)) {
    // Never let an older tab re-arm the guard after a newer loss.
    if (sequence < (watermark().sequence ?? 0)) return;
    try { raw.set(observationGuard, '1'); } catch { /* Keep the watermark. */ }
  }
}

// Only the first explicit lock can still use the original setup snapshot
// as the comparison point for an older writer. A partial restore does not
// establish deletion of the rows it never contained.
async function observeBeforeFirstLock() {
  if (revision !== 1 || raw.get(scrubbedKey) !== '1' || raw.get(observationGuard) ||
      raw.get(observationWatermark) || raw.get(DISABLE_KEY) || sessionObservation()) return;
  const baselines = { ...reconciled };
  let changed = false;
  for (const name of [COLLECTION, WISHLIST]) {
    const prior = memory.get(name), text = raw.get(name);
    if (!prior || !text || prior === text || baselines[name]) continue;
    const rows = data => name === COLLECTION ? data.watches : data;
    try {
      const original = rows(JSON.parse(prior));
      const incoming = new Map(rows(JSON.parse(text)).map(row => [row.id, row]));
      if (!original.length || !original.every(row => incoming.has(row.id)) ||
          !original.some(row => canonical(row) !== canonical(incoming.get(row.id)))) continue;
      // Leave shorter partial backups quarantined. For equal or longer
      // lists the sparse merge keeps each unmatched protected occurrence.
      if (original.some(row => !observedServices.has(row.id) && (row.vault?.services?.length ?? 0) >
          (incoming.get(row.id).vault?.services?.length ?? 0))) continue;
      baselines[name] = { plain: prior, sealed: prior, pending: true, sparse: true, visibleServices: [...observedServices], sequence: nextSequence(null, revision) };
      changed = true;
    } catch { /* Retain unreadable copies for recovery. */ }
  }
  if (changed) await sealedLock(async () => {
    requireCurrentEnvelope();
    await deferObservation(activeKey, { reconciled: baselines }, false);
  });
}

export async function lock() {
  if (mode !== 'unlocked') return status();
  if (committingChange) throw Error('Wait for the passphrase change to finish before locking.');
  if (keyChangeInProgress) cancelChange = true;
  mode = 'locking';
  try {
    // Save first. If the encrypted save fails, keep the session and all unsaved changes in memory.
    await flush();
    await observeBeforeFirstLock();
    // Reserve the guard before the first protected edit, outside setup.
    reserveObservationGuard();
    const observation = sessionObservation();
    if (observation) await sealedLock(() => persistSessionObservation(observation));
    // Events can queue further fingerprints while a digest is pending.
    let pending;
    do { pending = lateVisibility; await pending; } while (pending !== lateVisibility);
  } catch (error) {
    if (mode === 'locking') mode = 'unlocked';
    emit();
    throw Error(saveFailedMessage(error));
  }
  const key = activeKey;
  memory = new Map();
  observedServices.clear();
  reconciled = sealedIds = undefined;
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
  return protectionChange(async () => {
    if (mode === 'locked') await unlock(passphrase);
    checkSession();
    const header = readAtRestHeader(loadedEnvelope);
    const check = await deriveKey(passphrase, header.salt, header.iterations);
    checkSession();
    await openAtRest(check, loadedEnvelope);
    await flush();
    return sealedLock(disableUnderLock);
  });
}

// A staged rotation may have stopped on either side of the envelope commit.
async function disableOutput(marker, key) {
  for (const box of [marker.output, marker.previousOutput]) {
    if (!box) continue;
    try { return await openText(key, box, DISABLE_KEY + marker.nonce); }
    catch { /* An older marker may still use the previous passphrase. */ }
  }
}

// Recognize the temporary collection metadata written by older versions.
function stagedCollection(value, nonce) {
  try {
    const data = JSON.parse(value);
    if (!Array.isArray(data?.conflicts) || !Array.isArray(data.watches)) return value;
    data.vault_extras = { ...data.vault_extras, disableReceipt: nonce };
    return JSON.stringify(data);
  } catch { return value; }
}

function publicationValue(name, value, nonce) {
  if (name === WISHLIST) return wishlistReceipt(nonce) + value;
  if (name !== COLLECTION) return value;
  let data;
  try { data = JSON.parse(value); }
  catch { return value; } // Preserve unreadable legacy bytes.
  if (!Array.isArray(data?.watches) || !data.revision) return value;
  // Revision is opaque and excluded from exports. Never add a held record.
  data.revision = nonce;
  return JSON.stringify(data);
}

async function discardDisableCopies(disabling, values, baselines, key = activeKey) {
  return vaultLock(COLLECTION, () => vaultLock(WISHLIST, () => {
    const live = raw.get(DISABLE_KEY);
    if (!live || JSON.parse(live).nonce !== JSON.parse(disabling).nonce) throw Error(changedElsewhere);
    return discardLockedCopies(live, values, baselines, key);
  }));
}

async function discardLockedCopies(disabling, values, baselines, key) {
  // Only discard exact copies written by the interrupted disable.
  const marker = JSON.parse(disabling);
  const { nonce, copies, written, intent } = marker;
  // Only a verified readback can turn a pending intent into a receipt.
  const receipts = intent?.committing ? (await readRawPhotos()).filter(record =>
    record.nonce === nonce && record.name === intent.name) : [];
  const rejected = receipts.some(record => record.id === rejectedDisableId);
  const witnessed = !rejected && receipts.some(record => record.id === publishedDisableId);

  let saved = new Map();
  try { saved = new Map(JSON.parse(await disableOutput(marker, key) ?? '[]')); }
  catch { /* Fall back to digest-verified sources. Never block a valid unlock. */ }
  const result = { ...baselines };
  const bit = name => name === COLLECTION ? 1 : name === WISHLIST ? 2 : 0;
  function cleanup(name, text) {
    if (raw.get(name) !== text) throw Error(changedElsewhere);
    if (!bit(name)) { raw.remove(name); return; }
    marker.cleaning |= bit(name);
    raw.set(DISABLE_KEY, JSON.stringify(marker));
    if (raw.get(name) !== text) throw Error(changedElsewhere);
    raw.set(name, emptyDestination(name));
    marker.cleaned |= bit(name);
    raw.set(DISABLE_KEY, JSON.stringify(marker));
    delete result[name];
  }
  for (const name of [COLLECTION, WISHLIST]) {
    const before = saved.get('before:' + name);
    if ((marker.undo & bit(name)) && before != null &&
        raw.get(name) === compensationPrefix(nonce) + before) {
      // A stop after the tagged restore but before its acknowledgement.
      marker.undone |= bit(name);
      raw.set(DISABLE_KEY, JSON.stringify(marker));
      if (raw.get(name) === compensationPrefix(nonce) + before) raw.set(name, before);
    }
    if (marker.undone & bit(name)) continue;
    // The restore may have landed just before its acknowledgement.
    if ((marker.undo & bit(name)) && raw.get(name) == null && !saved.has('before:' + name)) continue;
    if (marker.cleaned & bit(name) || raw.get(name) === emptyDestination(name)) {
      delete result[name];
      continue;
    }
    if (!saved.has(name) || raw.get(name) != null) continue;
    const acknowledged = intent?.name === name && (intent.published || intent.verified || witnessed);
    if ((written & bit(name)) || acknowledged) {
      // Cleanup has not replaced the destination. A missing key at
      // this point is an explicit deletion, not our neutral placeholder.
      if (marker.cleaning & bit(name)) {
        marker.cleaning &= ~bit(name);
        raw.set(DISABLE_KEY, JSON.stringify(marker));
      }
      raw.set(name, name === WISHLIST ? '[]' : JSON.stringify({
        ...JSON.parse(saved.get(name)), watches: [], held: [], conflicts: []
      }));
    }
  }
  if (intent?.vacant === 1 && saved.has(intent.name)) {
    const name = intent.name, current = raw.get(name);
    const output = saved.get(name);
    let clean = current;
    if (current != null) {
      if (current === publicationValue(name, output, nonce)) clean = output;
      else if (name === WISHLIST && current.startsWith(wishlistReceipt(nonce))) clean = current.trimStart();
      else if (name === COLLECTION) {
        try {
          const data = JSON.parse(current);
          const index = data.held.findIndex(row => row?.disableReceipt === nonce && Object.keys(row).length === 1);
          if (index >= 0) {
            data.held.splice(index, 1);
            clean = JSON.stringify(data);
          }
        } catch { /* Preserve unreadable input for manual recovery. */ }
      }
      if (clean !== current) {
        // Transfer the evidence before stripping it from the destination.
        intent.verified = 1;
        raw.set(DISABLE_KEY, JSON.stringify(marker));
        if (raw.get(name) !== current) throw Error(changedElsewhere);
        raw.set(name, clean);
      }
    }
  }
  if (intent?.vacant != null && !(marker.cleaned & bit(intent.name)) && !intent.published && !intent.verified && !witnessed &&
      saved.has('before:' + intent.name) && raw.get(intent.name) == null) {
    // A stop during handoff left the destination empty. Restore the
    // encrypted input, never interpreting its absence as a deletion.
    const input = saved.get('before:' + intent.name);
    if (await rotationPhotoDigest(nonce, input) !== intent.before) throw unsafeCopy();
    if (raw.get(intent.name) == null) {
      intent.committing = 0;
      intent.vacant = 0;
      raw.set(DISABLE_KEY, JSON.stringify(marker));
      raw.set(intent.name, input);
    }
  }
  // All rebuilt destinations use the same evidence. The former input
  // is a comparison source, never proof that a new writer saw its rows.
  function rebuilding(name, sealed, plain, independentStart) {
    result[name] = { plain: plain ?? emptyDestination(name), sealed, pending: true,
      unpublished: true, independentStart, nonce, seen: marker.seen?.[bit(name)],
      sequence: baselines?.[name]?.sequence };
  }
  for (const [name, text] of plaintextEntries()) {
    const seen = marker.seen?.[bit(name)];
    if (marker.undone & bit(name)) {
      if (seen && saved.has(name)) rebuilding(name, saved.get(name), saved.get('before:' + name), true);
      continue;
    }
    if ((marker.cleaned & bit(name)) ||
        ((marker.cleaning & bit(name)) && text !== saved.get(name))) {
      rebuilding(name, saved.get(name), null, Boolean(seen));
      continue;
    }
    if (copies.includes(await rotationPhotoDigest(nonce, JSON.stringify([name, text]))) &&
        raw.get(name) === text) cleanup(name, text);
    else if ((written & (name === COLLECTION ? 1 : name === WISHLIST ? 2 : 0)) ||
        (intent?.name === name && (intent.vacant === 1 || intent.published === 1 || intent.before !== await rotationPhotoDigest(nonce, text)))) {
      const sealed = values.get(name);
      const source = saved.get(name) ?? (baselines?.[name]?.attempt === nonce ? baselines[name].plain : sealed);
      if (source != null && copies.includes(await rotationPhotoDigest(nonce, JSON.stringify([name, source])))) {
        if (name === COLLECTION && intent?.published == null && text === stagedCollection(source, nonce) && raw.get(name) === text) {
          cleanup(name, text);
          continue;
        }
        // An intent alone does not prove publication. An older tab may
        // have edited the partial input while the write was interrupted.
        const input = saved.get('before:' + name);
        let plain = source;
        if (intent?.name === name && !(written & (name === COLLECTION ? 1 : 2))) {
          // Older markers may still have an in-payload receipt.
          let published = intent.published === 1 || intent.verified === 1 || witnessed;
          // Older bare-array writers stripped the receipt without touching
          // the marker. Current writers record an empty starting point.
          if (!published && name === WISHLIST && intent.committing && !rejected &&
              !intent.independent && text === JSON.stringify(JSON.parse(text))) published = true;
          if (!published && intent.verified === 0) {
            // A separate writer may have merged a partial backup into
            // the vacant store. Shared IDs cannot prove publication.
            rebuilding(name, source, input, intent.independent === 1 || text.startsWith(independentPrefix(nonce)));
            continue;
          }
          if (!published && intent.vacant === 1) {
            // A writer starting from an empty destination can create a
            // disjoint set of new rows. Those are additions, not deletions.
            const rows = value => name === COLLECTION ? value.watches : value;
            try {
              const outputIds = new Set(rows(JSON.parse(source)).map(row => row.id));
              const current = rows(JSON.parse(text));
              published = current.some(row => outputIds.has(row.id));
              // Absence from an independently populated destination says
              // nothing about either the saved input or the sealed rows.
              if (!published) {
                delete result[name];
                continue;
              }
            } catch { /* Unreadable copies stay available for recovery. */ }
          }
          if (intent.published == null && name === COLLECTION) {
            try { published = JSON.parse(text).vault_extras?.disableReceipt === nonce; }
            catch { /* Leave unreadable copies for recovery. */ }
          }
          if (!published) {
            if (input == null) { delete result[name]; continue; }
            plain = input;
          }
        }
        result[name] = { plain, sealed: source, pending: true, sequence: baselines?.[name]?.sequence };
      }
    }
  }
  return result;
}

// A retained copy may contain both stale rows and never-sealed additions.
// Prepare the entire plaintext result before writing the disable marker.
const unsafeCopy = () => Error('A separate unprotected copy needs recovery. Protection is still on. Keep both copies and review them before trying again.');
const quotaError = error => /QuotaExceededError/i.test(error.name + ' ' + error.message);

// Compare both sides with their own state at the last reconciliation.
// A row absent from the retained snapshot says nothing about sealed-only data.
async function reconcileCopy(name, prior, text, baseline, history, removing) {
  const collection = name === COLLECTION;
  const sealed = JSON.parse(prior ?? (collection ? '{}' : '[]'));
  const incoming = JSON.parse(text);
  const before = baseline && JSON.parse(baseline.plain);
  const protectedBefore = baseline && JSON.parse(baseline.sealed ?? (collection ? '{}' : '[]'));
  // Legacy conflicts lack row keys, so conservatively protect the whole
  // copy. New conflicts must not prevent unrelated, agreed deletions.
  const legacyConflict = baseline?.conflict && !baseline.conflictRows;
  const blocked = new Set(baseline?.conflictRows);
  const equal = (a, b) => canonical(a) === canonical(b);
  // Compare service occurrences, including repeated identical services.
  // Match continuations first. Only an agreed, still unchanged protected
  // occurrence can be removed by an explicit edit of the retained list.
  function services(old, previous, copy, row, watchId) {
    const label = item => item.description?.trim();
    const identity = item => JSON.stringify([item.date, label(item), item.cost, item.nextDate ?? '']);
    // Reserve unchanged occurrences first. An edit can become identical
    // to another protected service without consuming that service.
    const remaining = new Set(copy.keys()), protectedRows = new Set(row.keys());
    const take = (indices, match) => {
      for (const i of indices) if (match(i)) {
        indices.delete(i);
        return i;
      }
    };
    const agreed = new Set(previous.keys());
    const pairs = old.map(item => ({
      item, target: take(agreed, i => identity(previous[i]) === identity(item)) === undefined ?
        undefined : take(protectedRows, i => identity(row[i]) === identity(item)),
      incoming: take(remaining, i => identity(copy[i]) === identity(item))
    }));
    const result = [...row];
    // Reserve stronger matches across the entire list before allowing
    // cost alone to claim a renamed service. Dates can also be edited.
    const unmatched = pairs.filter(pair => pair.incoming === undefined && pair.target !== undefined);
    const preferences = [
      (a, b) => label(a) === label(b) && a.date === b.date && a.cost === b.cost,
      (a, b) => a.nextDate && a.nextDate === b.nextDate && (a.date === b.date || a.cost === b.cost) &&
        label(a) === label(b),
      (a, b) => a.nextDate && a.nextDate === b.nextDate && a.date === b.date && a.cost === b.cost &&
        !unmatched.some(other => other.incoming === undefined && label(other.item) === label(b)),
      (a, b) => label(a) === label(b) && (a.date === b.date || a.cost === b.cost),
      (a, b) => a.date === b.date && a.cost === b.cost
    ];
    // Assign each occurrence once. An augmenting path lets a constrained
    // rename reclaim its only match when a correction has another option.
    const candidates = new Map(), owners = new Map();
    for (const pair of unmatched) {
      const options = [...remaining].map(i => [i, preferences.findIndex(matches => matches(pair.item, copy[i]))])
        .filter(([, rank]) => rank >= 0).sort((a, b) => a[1] - b[1]);
      candidates.set(pair, options);
    }
    // A correction can coincide with an unseen protected occurrence.
    // Prefer that continuation so a distinct addition is not consumed.
    const repeats = new Set([...protectedRows].map(i => identity(row[i])));
    function assign(pair, visited) {
      // Prefer an equally strong free continuation over displacing a
      // correction and forcing it onto a cost-only match.
      const options = candidates.get(pair).slice().sort(([i,a],[j,b]) =>
        a - b || Number(owners.has(i)) - Number(owners.has(j)) ||
        Number(repeats.has(identity(copy[j]))) - Number(repeats.has(identity(copy[i]))) ||
        Number(copy[j].date === pair.item.date) - Number(copy[i].date === pair.item.date));
      for (const [i] of options) {
        if (visited.has(i)) continue;
        visited.add(i);
        if (!owners.has(i) || assign(owners.get(i), visited)) {
          owners.set(i, pair);
          pair.incoming = i;
          return true;
        }
      }
      return false;
    }
    unmatched.sort((a, b) => (candidates.get(b)[0]?.[1] ?? Infinity) - (candidates.get(a)[0]?.[1] ?? Infinity));
    for (const pair of unmatched) assign(pair, new Set());
    for (const [i, pair] of owners) {
      remaining.delete(i);
      result[pair.target] = copy[i];
    }
    // A setup snapshot can include jobs the sparse writer never saw.
    const removed = new Set(unmatched.filter(pair => (!baseline?.sparse || baseline.visibleServices?.includes(watchId)) && pair.incoming === undefined).map(pair => pair.target));
    if (equal(previous.map(identity), row.map(identity))) for (const index of remaining) {
      if (take(protectedRows, i => identity(row[i]) === identity(copy[index])) === undefined) result.push(copy[index]);
    }
    return result.filter((_, index) => !removed.has(index));
  }
  const witnessed = new Set(baseline?.seen);
  const visible = new Set();
  function edit(old, previous, copy, row, field, observed, watchId) {
    if ((field === 'services' || field === 'vault') && copy === undefined) return row;
    if (equal(old, copy) || equal(copy, row)) return row;
    const empty = value => value == null || value === '' || value === 0 || (Array.isArray(value) && !value.length);
    const sparse = baseline?.sparse && !(field === 'services' && baseline.visibleServices?.includes(watchId));
    if (baseline?.unpublished && !visible.has(watchId) && empty(copy)) return row;
    if (collection && empty(copy) && (sparse || (baseline?.independent && empty(observed)))) return row;

    if (field === 'services' && Array.isArray(copy) && (row == null || Array.isArray(row))) {
      if (baseline?.unpublished && !visible.has(watchId)) old = [];
      if (baseline?.independent) {
        // Compare only occurrences the two snapshots shared. Unmatched
        // sibling jobs are additions, even on a subsequent notes edit.
        const available = [...(previous ?? [])];
        old = (observed ?? []).filter(item => {
          const index = available.findIndex(other => equal(item, other));
          if (index < 0) return false;
          available.splice(index, 1);
          return true;
        });
      }
      return services(old ?? [], previous ?? [], copy, row ?? [], watchId);
    }
    // Vault edits materialize empty defaults on older sparse records.
    if (field === 'legacyExpenses' && ((old == null && copy === 0) ||
        (copy == null && (old == null || old === 0)))) return row;
    if (old === undefined && (copy == null || copy === '' || (Array.isArray(copy) && !copy.length))) return row;
    const object = value => value && typeof value === 'object' && !Array.isArray(value);
    if (field === 'vault' && object(copy) && row == null && previous == null) row = { id: copy.id };
    if (object(copy) && object(row) && (old == null || object(old)) && (previous == null || object(previous))) {
      const result = { ...row };
      for (const key of new Set([...Object.keys(old ?? {}), ...Object.keys(copy)])) {
        // A stale merge may be followed by a genuine edit to a different
        // field. Only apply transitions from a witnessed protected value.
        const independent = field === undefined && baseline?.independentStart && !visible.has(watchId);
        const agreed = independent && witnessed.has(rowIndex(baseline.nonce, [watchId, key, previous?.[key]]));
        if (independent && !agreed && !(baseline.sparse && empty(previous?.[key]))) continue;
        const value = agreed && equal(previous?.[key], row[key]) ? copy[key] :
          edit(old?.[key], previous?.[key], copy[key], row[key], key, observed?.[key], watchId);
        if (value === undefined) delete result[key];
        else Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
      }
      return result;
    }
    if (equal(previous, row)) return copy;
    return row;
  }
  function merge(field, identity, property) {
    const rows = value => (property ? value?.[property] : value) ?? [];
    const old = new Map(rows(before).map(row => [identity(row), row]));
    const previous = new Map(rows(protectedBefore).map(row => [identity(row), row]));
    const copies = new Map(rows(incoming).map(row => [identity(row), row]));
    const known = new Set(history[field]);
    if (field === 'held') for (const source of history.heldSources ?? []) known.add(source);
    const active = new Set(rows(sealed).map(identity));
    for (const id of active) known.add(id);
    const result = [];
    for (const row of rows(sealed)) {
      const id = identity(row);
      const copy = copies.get(id);
      // A writer rebuilding a vacant store can restore and edit a known
      // watch. Compare that row to its saved original without inferring
      // deletion of any other watch it never saw.
      if (baseline?.unpublished && previous.has(id) && (field === 'collection' || field === 'wishlist')) {
        const original = previous.get(id);
        if (witnessed.has(rowIndex(baseline.nonce, original))) visible.add(id);
        if (copy || visible.has(id)) old.set(id, original);
      }
      if (id != null && old.has(id) && (baseline?.independent || !equal(old.get(id), copy))) {
        const sealedBase = previous.get(id);
        const plainBase = baseline?.independent ? sealedBase : old.get(id);
        const source = field === 'held' && heldSource(row);
        const token = JSON.stringify([field, source || id]);
        // Older conflicts used the bare damaged ID before a duplicate appeared.
        const disputed = legacyConflict || blocked.has(token) ||
          (source && blocked.has(JSON.stringify([field, heldIdentity(row)])));
        if (!copy) {
          if (baseline?.sparse && (field === 'held' || field === 'conflicts')) {
            result.push(row);
            continue;
          }
          if ((!baseline?.unpublished || visible.has(id)) && !disputed && (baseline?.independent || equal(plainBase, sealedBase)) && equal(sealedBase, row)) continue;
        } else if (sealedBase && !disputed) {
          // Keep a recovery copy when both sides edited the same row.
          if (baseline?.deferred && (field === 'collection' || field === 'wishlist') &&
              !equal(plainBase, sealedBase) && !equal(copy, row)) {
            blocked.add(token);
            result.push(row);
            continue;
          }
          if (!equal(sealedBase, row) && !equal(copy, row)) blocked.add(token);
          result.push(edit(plainBase, sealedBase, copy, row, undefined, old.get(id), id));
          continue;
        } else if (!equal(copy, row)) blocked.add(token);
      }
      result.push(row);
    }
    for (const row of rows(incoming)) {
      const id = identity(row);
      if (id == null) {
        if (!result.some(item => equal(item, row))) result.push(row);
      } else if (!known.has(id)) {
        if (history.incomplete || history[field + 'Incomplete']) {
          if (removing) throw unsafeCopy();
        } else if (removing || !old.has(id) || !equal(old.get(id), row)) result.push(row);
      } else if (old.has(id) && !equal(old.get(id), row) && !active.has(id)) {
        blocked.add(JSON.stringify([field, field === 'held' ? heldSource(row) ?? id : id]));
      }
    }
    return result;
  }
  let next = prior;
  if (collection) {
    const { openCollection, newId } = await import('../watch-search/collection-store.js');
    const validate = value => {
      if (openCollection({ getItem: key => key === COLLECTION ? value : null, length: 0 }).load().error) throw unsafeCopy();
    };
    validate(text);
    if (prior) {
      try { validate(prior); }
      catch (error) {
        // The shared schema rejects serial on a vault record. Only allow
        // repair by deleting an agreed legacy value. Validate the entire
        // remaining source, the incoming copy and the final result.
        const clean = JSON.parse(prior);
        if (!before || !Array.isArray(clean.watches)) throw error;
        for (const row of clean.watches) {
          if (typeof row?.vault?.serial !== 'string') continue;
          const vault = data => data?.watches?.find(item => item.id === row.id)?.vault;
          const copy = vault(incoming);
          if (copy && !Object.hasOwn(copy, 'serial') && vault(before)?.serial === row.vault.serial &&
              vault(protectedBefore)?.serial === row.vault.serial) delete row.vault.serial;
        }
        validate(JSON.stringify(clean));
      }
    }
    const watches = merge('collection', row => row.id, 'watches');
    const active = new Set(watches.map(row => row.id));
    const held = merge('held', heldMatcher(history, before?.held, protectedBefore?.held, sealed.held, incoming.held), 'held');
    // Independent alternatives are distinct until a later edit to the
    // retained alternative establishes a continuation.
    const retained = baseline?.retained && JSON.parse(baseline.retained);
    if (baseline?.deferred && retained) {
      // Match each retained alternative independently. An unchanged
      // alternative cannot be an edit of a different protected pair.
      // Only an actual edit or removal can use a unique notes anchor.
      const retainedPairs = retained.conflicts ?? [];
      const current = new Set((incoming.conflicts ?? []).map(conflictIdentity));
      const visible = new Set(retainedPairs.map(conflictIdentity));
      const edited = retainedPairs.filter(pair => !current.has(conflictIdentity(pair)));
      const match = deferredConflictMatcher(edited, retainedPairs, before.conflicts, incoming.conflicts);
      const changed = new Set(edited.map(conflictIdentity));
      before.conflicts = (before.conflicts ?? []).filter(pair =>
        visible.has(conflictIdentity(pair)) || changed.has(match(pair)));
    }
    const identifyConflict = baseline?.deferred && !equal(retained?.conflicts, incoming.conflicts) ?
      deferredConflictMatcher(before.conflicts, protectedBefore.conflicts, sealed.conflicts, incoming.conflicts) : conflictIdentity;
    const conflicts = merge('conflicts', identifyConflict, 'conflicts')
      .filter(pair => active.has(pair[0].id) || sealed.conflicts?.includes(pair));
    if (!prior || !equal(watches, sealed.watches) || !equal(held, sealed.held) || !equal(conflicts, sealed.conflicts)) {
      next = JSON.stringify({ ...(prior ? sealed : incoming), watches, held, conflicts, backed_up_on: '', revision: newId() });
      validate(next);
    }
  } else {
    const { readWishlistBackup, wishlistBackup } = await import('./wishlist.mjs');
    readWishlistBackup(wishlistBackup(incoming));
    const rows = merge('wishlist', row => row.id);
    readWishlistBackup(wishlistBackup(rows));
    if (!prior || !equal(rows, sealed)) next = JSON.stringify(rows);
  }
  const conflict = legacyConflict || blocked.size > 0;
  if (conflict && removing) throw unsafeCopy();
  return { next, conflict, conflictRows: legacyConflict ? undefined : [...blocked] };
}

async function disableEntries(observed, baselines) {
  const result = new Map(memory);
  for (const [name, text] of observed) {
    const prior = memory.get(name);
    if (prior === text) continue;
    if (name !== COLLECTION && name !== WISHLIST) {
      if (prior != null) throw unsafeCopy();
      continue;
    }
    if (baselines?.[name]?.independent && baselines[name].plain === text) throw unsafeCopy();
    try {
      const { next } = await reconcileCopy(name, prior, text, baselines?.[name], sealedIds, true);
      result.set(name, next);
    } catch { throw unsafeCopy(); }
  }
  return [...result].map(([name, text]) => [name, readableValue(name, text)]);
}

async function disableUnderLock() {
  checkSession();
  await finishPendingRotation();
  if (pendingRotation) throw Error('Finish photo recovery before turning protection off.');
  await checkSnapshot();
  committingChange = true;
  const photos = [...photoMemory.values()];
  const previous = raw.get(DISABLE_KEY);
  const payload = { reconciled, sealedIds };
  const { found } = await observationsFor(payload, activeKey, (await readRawPhotos()).find(row => row.id === deferredId));
  const baselines = previous ? await discardDisableCopies(previous, memory, payload.reconciled) : payload.reconciled;
  if (!previous) removeNeutralCopies(); // A prior retirement may have stopped before housekeeping.
  const observed = plaintextEntries();
  if (!previous && !found) checkUnreservedCopies(memory, sealedIds, baselines, observed);
  if (!found && missingObservation(sealedIds) &&
      observed.some(([name, text]) => (name === COLLECTION || name === WISHLIST) &&
        memory.get(name) !== text)) throw unsafeCopy();
  const entries = await disableEntries(observed, baselines);
  const nonce = crypto.randomUUID();
  const baseline = new Map(observed);
  const copies = await Promise.all(entries.map(entry => rotationPhotoDigest(nonce, JSON.stringify(entry))));
  // The live envelope may advance independently after an interrupted write.
  const stores = entries.filter(([key]) => key === COLLECTION || key === WISHLIST);
  const intents = new Map(await Promise.all(stores.map(async ([name]) =>
    [name, { name, vacant: 0, independent: 0, committing: 0, verified: 0, published: 0, before: baseline.has(name) ? await rotationPhotoDigest(nonce, baseline.get(name)) : null }])));
  for (const name of intents.keys()) {
    if (baseline.has(name)) stores.push(['before:' + name, baseline.get(name)]);
  }
  const storedCopies = JSON.stringify(stores);
  const output = await sealText(activeKey, storedCopies, DISABLE_KEY + nonce);
  if (await openText(activeKey, output, DISABLE_KEY + nonce) !== storedCopies) throw unsafeCopy();
  const marker = { nonce, copies, undo: 0, undone: 0, written: 0, cleaning: 0, cleaned: 0, output };
  // Seal any actual merges first. Thus every disable output has an exact
  // encrypted comparison source, even when only some plaintext writes fit.
  const changed = entries.filter(([name, value]) => memory.get(name) !== value);
  if (changed.length) {
    const next = new Map(entries);
    const snapshots = { ...baselines };
    for (const [name, value] of changed) snapshots[name] = {
      plain: baseline.get(name), sealed: value, sequence: nextSequence(baselines?.[name], revision)
    };
    const history = rememberIds({ entries, revision, sealedIds, reconciled: snapshots });
    const text = JSON.stringify({ revision: revision + 1, entries, handledWishlist, quarantinedCollection,
      sealedIds: history, reconciled: snapshots });
    const envelope = await sealAtRest(activeKey, salt, text, iterations);
    if (await openAtRest(activeKey, envelope) !== text) throw Error('Encryption could not be verified.');
    checkSession();
    if (JSON.stringify(plaintextEntries()) !== JSON.stringify(observed)) throw Error(changedElsewhere);
    saveEnvelope(envelope);
    revision++;
    memory = next;
    sealedIds = history;
    reconciled = snapshots;
  }
  checkSession();
  if (JSON.stringify(plaintextEntries()) !== JSON.stringify(observed)) throw Error(changedElsewhere);
  if (previous) retireDisable();
  const mark = () => {
    const text = JSON.stringify(marker);
    raw.set(DISABLE_KEY, text);
    if (raw.get(DISABLE_KEY) !== text) throw unsafeCopy();
  };
  const priorReconciled = reconciled;
  const exposed = [];
  try {
    mark();
    for (const [key, value] of entries) {
      if (raw.get(key) !== (baseline.get(key) ?? null)) throw Error(changedElsewhere);
      // Publish intent first. A crash before the write leaves the old
      // digest intact, while a later edit of the output still has a baseline.
      if (intents.has(key)) {
        marker.intent = intents.get(key);
        mark();
        // The exact input is now in a verified encrypted marker. Establish
        // an empty destination before publication, so even a later edit
        // back to the input bytes is distinguishable from untouched input.
        if (raw.get(key) !== (baseline.get(key) ?? null)) throw Error(changedElsewhere);
        if (baseline.has(key)) raw.remove(key);
        if (raw.get(key) != null) throw Error(changedElsewhere);
        marker.intent.vacant = 1;
        mark();
        if (raw.get(key) != null) throw Error(changedElsewhere);
        marker.intent.committing = 1;
        mark();
        if (raw.get(key) != null) throw Error(changedElsewhere);
      }
      // Normal writers rebuild their JSON. Record a verified write in
      // the marker before acknowledging it, even if set threw after storing.
      const publication = publicationValue(key, value, nonce);
      try { raw.set(key, publication); }
      finally {
        if (raw.get(key) === publication) {
          exposed.push({ key, value, publication, before: baseline.get(key) });
          if (marker.intent?.name === key) {
            // Save the verified readback while the destination is locked.
            // Older readers still use the publication acknowledgement.
            marker.intent.verified = 1;
            mark();
            if (publication !== value) {
              if (raw.get(key) !== publication) throw Error(changedElsewhere);
              raw.set(key, value);
            }
            marker.intent.published = 1;
            mark();
          }
        }
      }
      if (key === COLLECTION || key === WISHLIST) {
        reconciled = { ...reconciled, [key]: { plain: value, sealed: value, attempt: nonce } };
        marker.written |= key === COLLECTION ? 1 : 2;
        delete marker.intent;
        mark();
      }
    }
  } catch (error) {
    const pending = marker.intent?.name;
    if (pending && marker.intent.verified) {
      // A failing storage operation can land before its acknowledgement.
      // Keep independent evidence even if the marker store rolls back.
      try { await writePhotoRecord({ id: publishedDisableId, nonce, name: pending }); }
      catch { /* The verified local marker is also sufficient. */ }
    }
    if (pending && raw.get(pending) == null) {
      // Keep rejection independent of the store that refused the write.
      const cancelled = marker.intent.committing;
      marker.intent.committing = 0;
      marker.intent.vacant = 0;
      try { mark(); }
      catch { /* Still restore the input and run the quota cleanup below. */ }
      if (cancelled) {
        try { await writePhotoRecord({ id: rejectedDisableId, nonce, name: pending }); }
        catch { /* The local marker has reserved space for cancellation. */ }
      }
      try {
        if (baseline.has(pending) && raw.get(pending) == null) raw.set(pending, baseline.get(pending));
      } catch { throw error; }
    }
    const durable = JSON.parse(raw.get(DISABLE_KEY) ?? 'null');
    if (quotaError(error) && durable?.nonce === nonce) {
      // Undo only our own bytes, newest first. Keep the marker until
      // compensation has finished and preserve any intervening edits.
      let changed = false;
      reconciled = priorReconciled;
      for (const { key, value, publication, before } of exposed.reverse()) {
        const current = raw.get(key);
        if (current !== value && current !== publication) { changed = true; continue; }
        if (key === COLLECTION || key === WISHLIST) {
          // Reserve this bit at marker creation so compensation can be
          // journaled even when the failing write exhausted the quota.
          durable.undo |= key === COLLECTION ? 1 : 2;
          raw.set(DISABLE_KEY, JSON.stringify(durable));
          if (raw.get(key) !== current) { changed = true; continue; }
        }
        const store = key === COLLECTION || key === WISHLIST;
        const restored = store && before != null && before !== current ?
          compensationPrefix(nonce) + before : before;
        if (restored !== current) {
          if (restored == null) raw.remove(key);
          else raw.set(key, restored);
        }
        if (store) {
          if (raw.get(key) !== (restored ?? null)) { changed = true; continue; }
          durable.undone |= key === COLLECTION ? 1 : 2;
          raw.set(DISABLE_KEY, JSON.stringify(durable));
          if (restored !== before && raw.get(key) === restored) raw.set(key, before);
        }
      }
      if (!changed) raw.remove(DISABLE_KEY);
    }
    throw error;
  }
  // The photo replacement clears its store. Carry the recovery record
  // through that transaction until the plaintext writes are verified.
  const shadow = (await readRawPhotos()).find(row => row.id === deferredId);
  await replaceRawPhotos(shadow ? [...photos, shadow] : photos);
  requireCurrentEnvelope();
  if (entries.some(([key, value]) => raw.get(key) !== value)) throw Error(changedElsewhere);
  raw.remove(SEALED_KEY);
  clearDeferredStorage();
  if (shadow) try { await applyPhotoChanges([], [deferredId]); } catch { /* Plain startup retries cleanup. */ }
  try { raw.remove(DISABLE_KEY); } catch { /* Plain startup retries cleanup. */ }
  loadedEnvelope = null;
  raw.remove(STAGING_KEY);
  activeKey = null;
  memory = new Map();
  observedServices.clear();
  reconciled = sealedIds = undefined;
  photoMemory.clear();
  mode = 'plain';
  emit();
  return status();
}

const simulatedCrash = () => Object.assign(Error('Simulated crash'), { simulatedCrash: true });

export async function changePassphrase(current, next) {
  if (mode !== 'unlocked') throw Error('Unlock the Vault first.');
  return protectionChange(async () => {
    checkSession();
    const header = readAtRestHeader(loadedEnvelope);
    const key = await deriveKey(current, header.salt, header.iterations);
    checkSession();
    await openAtRest(key, loadedEnvelope);
    await flush();
    return sealedLock(rotateUnderLock);
  });

  async function rotateUnderLock() {
    checkSession();
    // Finish any earlier rotation that was committed but not yet promoted.
    await finishPendingRotation();
    if (pendingRotation) throw Error('Could not change the passphrase because an earlier passphrase change is still finishing. Your current passphrase and all of your data are unchanged.');
    await deleteOrphanShadows();
    const oldEnvelope = raw.get(SEALED_KEY);
    const newSalt = randomBytes(SALT_BYTES);
    const newKey = await deriveKey(next, newSalt, ITERATIONS);
    await checkSnapshot();
    const unchanged = ' Your current passphrase and all of your data are unchanged.';

    // Prepare the new-key collection envelope and every new-key photo in memory, and verify each one.
    const disabling = raw.get(DISABLE_KEY);
    let newEnvelope, newPhotos, rotatedMarker, rotated;
    try {
      if (disabling) {
        const marker = JSON.parse(disabling);
        if (marker.output) {
          const text = await disableOutput(marker, activeKey);
          if (!text) throw unsafeCopy();
          const output = await sealText(newKey, text, DISABLE_KEY + marker.nonce);
          if (await openText(newKey, output, DISABLE_KEY + marker.nonce) !== text) throw unsafeCopy();
          rotatedMarker = { ...marker, output, previousOutput: marker.output };
        }
      }
      // Commit the newest old-key observations in the verified new
      // envelope. Until that atomic write, the old records remain usable.
      rotated = JSON.parse(memoryPayload());
      const shadow = (await readRawPhotos()).find(row => row.id === deferredId);
      const { found } = await observationsFor(rotated, activeKey, shadow);
      if (!found && missingObservation(sealedIds)) throw unsafeCopy();
      const payload = JSON.stringify(rotated);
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
    const sources = new Map((await readRawPhotos()).map(row => [row.id, row.iv]));
    const shadows = newPhotos.map(record => ({ sourceIv: sources.get(record.id), id: shadowPhotoId(rotationId, record.id), sealed: true, iv: record.iv, data: record.data }));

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
      await checkSnapshot();
      committingChange = true;
      if (raw.get(DISABLE_KEY) !== disabling) throw Error(changedElsewhere);
      if (rotatedMarker) raw.set(DISABLE_KEY, JSON.stringify(rotatedMarker));
      saveEnvelope(committedEnvelope);
      if (raw.get(SEALED_KEY) !== committedEnvelope) throw Error('The saved Vault did not match after saving.');
    } catch (error) {
      let restored = true;
      try { if (raw.get(SEALED_KEY) === committedEnvelope) saveEnvelope(oldEnvelope); } catch { restored = false; }
      if (rotatedMarker && raw.get(DISABLE_KEY) === JSON.stringify(rotatedMarker)) {
        try { raw.set(DISABLE_KEY, disabling); } catch { /* Both keys can read the staged marker. */ }
      }
      try { raw.remove(STAGING_KEY); } catch { /* ignore */ }
      try { await applyPhotoChanges([], shadows.map(shadow => shadow.id)); } catch { /* orphans are removed on the next start */ }
      throw Error('Could not change the passphrase because the encrypted Vault could not be saved.' +
        (restored ? unchanged : ' Your data could not be restored automatically. Do not clear browser data; restore from a Full Vault bundle.') + ' ' + error.message);
    }
    if (rotatedMarker) {
      delete rotatedMarker.previousOutput;
      try { raw.set(DISABLE_KEY, JSON.stringify(rotatedMarker)); } catch { /* Staged output remains readable. */ }
    }
    activeKey = newKey; salt = newSalt; iterations = ITERATIONS;
    if (watermark().sequence && observationSequence(rotated.reconciled) >= watermark().sequence) {
      try { raw.set(observationGuard, '1'); raw.remove(observationWatermark); } catch { /* Retry on unlock. */ }
    }
    reconciled = rotated.reconciled;
    handledWishlist = rotated.handledWishlist;
    quarantinedCollection = rotated.quarantinedCollection;
    revision += 1;
    if (shadows.length) { pendingRotation = rotationId; pendingRotationPhotos = rotatedDigests; }
    if (_debug.simulateCrash === 'phase2') throw simulatedCrash();

    // Phase 3: promote the shadow copies. If this fails, the new passphrase is already active and
    // startup recovery (or the next save) finishes the promotion, so this is not reported as a failure.
    if (shadows.length) {
      await finishPendingRotation(newKey);
      if (!pendingRotation) {
        const live = (await readRawPhotos()).filter(isLivePhotoRecord);
        const decrypted = await Promise.all(live.map(record => decryptPhotoRecord(newKey, record)));
        photoMemory.clear();
        for (const record of decrypted) photoMemory.set(record.id, record);
      }
    }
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
  await verifyPersistedRecords();
  await verifyPhotos();
  return true;
}

export async function verifyPersistedRecords() {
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
  if (raw.get(SEALED_KEY) !== envelope) throw Error(changedElsewhere);
  return true;
}

// Recovery cannot use the intercepted getAll cache. The journal and a
// sibling's photo transaction may have committed under the same envelope.
export async function persistedPhotos() {
  if (mode === 'plain' || (!native.getAll && !globalThis.indexedDB)) return null;
  if (mode !== 'unlocked' || !globalThis.indexedDB) throw lockedError();
  await flush();
  return sealedLock(async () => {
    requireCurrentEnvelope();
    requireFinishedRotation();
    const photos = Object.create(null);
    for (const row of (await readRawPhotos()).filter(isLivePhotoRecord)) {
      const live = await decryptPhotoRecord(activeKey, row);
      photos[row.id] = 'data:image/jpeg;base64,' + btoaBytes(new Uint8Array(await live.full.arrayBuffer()));
    }
    requireCurrentEnvelope();
    return photos;
  });
}

export async function verifyExportPhotos(snapshot) {
  if (mode === 'plain') return;
  if (mode !== 'unlocked') throw lockedError();
  if (!globalThis.indexedDB && (native.getAll || photoMemory.size || Object.keys(snapshot).length)) {
    throw Error('Photo storage unavailable.');
  }
  await verifyPhotos(snapshot);
}

async function verifyPhotos(snapshot) {
  if (globalThis.indexedDB) {
    const photos = await resolveLivePhotos(await readRawPhotos(), activeKey, pendingRotation);
    if (photos.length !== photoMemory.size || (snapshot && Object.keys(snapshot).length !== photos.length)) throw Error('The saved photos do not match your current photos.');
    for (const record of photos) {
      if (!photoMemory.has(record.id)) throw Error('The saved photos do not match your current photos.');
      if (!record.sealed) throw Error('A saved photo is not encrypted.');
      const live = await decryptPhotoRecord(activeKey, record);
      if (!await samePhoto(photoMemory.get(record.id), live) ||
          (snapshot && snapshot[record.id] !== 'data:image/jpeg;base64,' + btoaBytes(new Uint8Array(await live.full.arrayBuffer())))) {
        throw Error('The saved photos do not match your current photos.');
      }
    }
  }
  return true;
}

export const hasUnsavedChanges = () => mode !== 'plain' && mode !== 'locked' &&
  Boolean(unsaved || pendingCommits || pendingPhotos.size || photoError || lastWriteError || keyChangeInProgress);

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
    globalThis.removeEventListener?.('storage', observeStorageEvent);
    observedServices.clear();
    if (installed && storage) {
      const proto = Object.getPrototypeOf(storage);
      for (const name of ['getItem', 'setItem', 'removeItem', 'key', 'clear']) proto[name] = native[name];
    }
    if (installed && globalThis.IDBObjectStore && native.getAll) {
      IDBObjectStore.prototype.clear = native.clearPhotos;
      for (const name of ['getAll', 'put', 'delete']) IDBObjectStore.prototype[name] = native[name];
    }
    delete native.getAll;
    loadedEnvelope = null; pendingCommits = 0;
    installed = false; mode = 'plain'; pendingRotation = null; pendingRotationPhotos = null; _debug.simulateCrash = null; failedPhotos.clear(); retryBases.clear(); handledWishlist = quarantinedCollection = reconciled = sealedIds = undefined; clearBaseline = null; photoError = null; lastWriteError = null; unsaved = false; keyChangeInProgress = committingChange = cancelChange = false; writes = Promise.resolve(); activeKey = null; memory = new Map(); photoMemory.clear(); }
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
      if (mode !== 'unlocked' || committingChange) return;
      if (keyChangeInProgress) cancelChange = true;
      mode = 'locking';
      // Drop the key and decrypted copies only after the last encrypted save is confirmed.
      // If the save fails, keep the session and unsaved changes so a restored page loses nothing.
      const key = activeKey;
      flush().then(() => {
        if (mode !== 'locking') return;
        memory = new Map(); observedServices.clear(); reconciled = sealedIds = undefined; photoMemory.clear(); salt = null; mode = 'locked';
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
