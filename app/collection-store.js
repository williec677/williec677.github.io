import { JOURNAL, inspectLog, appendEntry, equal, createInbox, encodeEntry, decodeEntries, publish, mergeEdit } from './recovery-journal.mjs';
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
let observations = [];
const changes = new Map();
const external = [];
// Storage events from a pre-upgrade page can arrive after the explicit
// lock has discarded its decryption key. Queue each observed transition
// under the envelope lock ahead of the next unlock. Never overwrite a
// writer's own journal or apply an event to a different envelope.
const delayed = new WeakMap();
function recordDelayed(storage, edit) {
  const batch = delayed.get(storage);
  if (batch) { batch.push(edit); return; }
  const pending = [edit];
  delayed.set(storage, pending);
  const envelope = raw.get(SEALED_KEY);
  sealedLock(async () => {
    delayed.delete(storage);
    if (storage !== storageRef || !envelope || raw.get(SEALED_KEY) !== envelope || raw.get(JOURNAL)) return;
    const recipient = JSON.parse(envelope).recipient;
    if (!recipient) return;
    const last = new Map();
    const entries = [];
    const operation = crypto.randomUUID();
    for (const {store,before,after} of pending) {
      if (last.has(store) && last.get(store) !== before) return;
      last.set(store,after);
      appendEntry(entries, operation, 'observe', store, before, after);
    }
    const log = await Promise.all(entries.map(entry => encodeEntry(recipient,entry)));
    if (storage !== storageRef || raw.get(SEALED_KEY) !== envelope || raw.get(JOURNAL)) return;
    for (const [store,value] of last) if (raw.get(store) !== value) return;
    raw.set(JOURNAL,JSON.stringify(log));
  }).catch(() => {
    delayed.delete(storage);
    showSaveError('A separate copy could not be saved for recovery.');
  });
}

function observe(event) {
  if (event.storageArea !== storageRef || !sharedStores.includes(event.key)) return;
  changes.set(event.key, event.newValue);
  if (event.oldValue === undefined || raw.get(JOURNAL)) return;
  const edit = { store: event.key, before: event.oldValue, after: event.newValue, kind: 'edit' };
  if (mode === 'locked') recordDelayed(storageRef, edit);
  else if (mode === 'unlocked' || mode === 'locking') external.push(edit);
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
const failedPhotos = [];
let deriving = false;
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
  native.clearStorage = proto.clear;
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
      if (!isLocal(this) && sharedStores.includes(key) && mode === 'unlocked' &&
          native.getItem.call(this, SEALED_KEY) === loadedEnvelope && !raw.get(JOURNAL)) {
        const oldValue = native.getItem.call(this, key);
        const result = native.setItem.call(this, key, value);
        if (raw.get(key) === String(value)) observe({ storageArea: storageRef, key, oldValue, newValue: String(value) });
        return result;
      }
      if (!isLocal(this) || !isPrivateKey(String(key))) return native.setItem.call(this, key, value);
      if (mode === 'locked' || mode === 'locking' || (mode === 'plain' && raw.get(SEALED_KEY))) throw lockedError();
      if (mode === 'unlocked') {
        const store = String(key), before = memory.get(store) ?? null;
        if (sharedStores.includes(store) && before !== String(value) &&
            !observations.some(entry => entry.store === store)) {
          // Keep the predecessor of a protected edit in the same encrypted
          // commit. A late copy of that predecessor cannot undo the edit.
          appendEntry(observations, crypto.randomUUID(), 'protected', store, before, String(value));
        } else if (sharedStores.includes(store) && before && before !== String(value)) {
          try {
            const rows = text => store === collection ? JSON.parse(text).watches : JSON.parse(text);
            const ids = new Set(rows(String(value)).map(row => row.id));
            if (rows(before).some(row => !ids.has(row.id))) {
              appendEntry(observations, crypto.randomUUID(), 'delete', store, before, String(value));
            }
          } catch { /* A malformed predecessor must not block a repair. */ }
        }
        memory.set(store, String(value));
        unsaved = true;
        scheduleCommit();
        return;
      }
      return native.setItem.call(this, key, value);
    } },
    removeItem: { configurable: true, writable: true, value: function (key) {
      if (!isLocal(this) || !isPrivateKey(String(key))) return native.removeItem.call(this, key);
      if (mode === 'locked') throw lockedError();
      if (mode === 'unlocked' || mode === 'locking') { if (memory.delete(String(key))) { unsaved = true; scheduleCommit(); } return; }
      return native.removeItem.call(this, key);
    } },
    clear: { configurable: true, writable: true, value: function () {
      if (!isLocal(this) || mode === 'plain') return native.clearStorage.call(this);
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

// Version 1 of the shared database has a single object store. Its photo
// ids are strings, so compound keys form a disjoint journal namespace.
// A visible entry proves the entire transaction committed. An aborted
// transaction leaves neither the entry nor the image behind.
const isPhotoEntry = row => Array.isArray(row?.id) && row.id[0] === JOURNAL;
function mutatePhotos(store, puts, deletes, replace = false, reconcile) {
  const operation = crypto.randomUUID();
  const id = [JOURNAL, operation];
  const read = native.getAll.call(store);
  read.onsuccess = () => {
    const existing = read.result.filter(row => !isPhotoEntry(row));
    if (reconcile) puts = reconcile(existing, puts);
    const changed = new Set([...deletes, ...puts.map(row => row.id)]);
    const before = replace ? existing : existing.filter(row => changed.has(row.id));
    if (replace) native.clear.call(store);
    for (const key of deletes) native.delete.call(store, key);
    for (const row of puts) native.put.call(store, row);
    native.put.call(store, { id, sequence: 1, operation, store: 'photos', kind: 'photo', before, after: puts });
  };
  return id;
}

async function retirePhotos(ids) {
  if (!ids.length) return;
  await withPhotoStore('readwrite', store => {
    for (const id of ids) native.delete.call(store, id);
  });
}

async function readRawPhotos() {
  if (!globalThis.indexedDB) return [];
  const db = await openPhotoDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('photos', 'readonly');
      const req = native.getAll.call(tx.objectStore('photos'));
      tx.oncomplete = () => {
        const rows = req.result ?? [];
        const committed = rows.filter(row => isPhotoEntry(row) && row.kind === 'photo').map(row => row.id);
        retirePhotos(committed).then(() => resolve(rows.filter(row => !isPhotoEntry(row))), reject);
      };
      tx.onerror = tx.onabort = () => reject(tx.error ?? Error('Photo storage unavailable.'));
    });
  } finally { db.close(); }
}

// Replaces every stored photo record in one IndexedDB transaction (atomic).
async function replaceRawPhotos(records) {
  if (!globalThis.indexedDB) return;
  await applyPhotoChanges(records, [], true);
}

async function retryPhotoWrites() {
  while (failedPhotos.length) {
    const { baseline, work } = failedPhotos[0];
    if (!equal(baseline, await readRawPhotos())) throw Error(changedElsewhere);
    await work();
    failedPhotos.shift();
  }
}

function queuePhotoWrite(work) {
  const task = writes.catch(() => {}).then(() => sealedLock(async () => {
    requireCurrentEnvelope();
    const baseline = await readRawPhotos();
    try { await work(); }
    catch (error) {
      failedPhotos.push({ baseline, work });
      throw error;
    }
    await commitMemory();
  }));
  pendingPhotos.add(task);
  writes = task.catch(error => { lastWriteError = error.message; emit(); });
  task.then(() => { if (!lastWriteError && pendingPhotos.size <= 1) unsaved = false; }, () => {}).finally(() => pendingPhotos.delete(task)).catch(() => {});
  return task;
}

function plainMutation(store, puts, deletes, replace = false) {
  const id = mutatePhotos(store, puts, deletes, replace);
  // The owner adapter reads request.result on transaction completion.
  store.transaction.addEventListener?.('complete', () => {
    retirePhotos([id]).catch(() => showSaveError('A photo recovery entry was kept for the next startup.'));
  }, { once: true });
  return { result: puts[0]?.id };
}

function installPhotos() {
  if (!globalThis.IDBObjectStore) return;
  const proto = IDBObjectStore.prototype;
  for (const name of ['getAll', 'put', 'delete', 'clear']) native[name] = proto[name];
  proto.getAll = function (...args) {
    if (!isPhotoStore(this)) return native.getAll.apply(this, args);
    if (mode === 'plain') {
      const request = native.getAll.apply(this, args);
      return new Proxy(request, { get(target, property) {
        if (property === 'result') return target.result?.filter(row => !isPhotoEntry(row));
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      } });
    }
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
    if (!isPhotoStore(this) || record?.sealed) return native.put.call(this, record, ...rest);
    if (mode === 'plain') return plainMutation(this, [record], []);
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
    if (!isPhotoStore(this)) return native.delete.call(this, id);
    if (mode === 'plain') return plainMutation(this, [], [id]);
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
    if (!isPhotoStore(this)) return native.clear.call(this);
    if (mode === 'plain') return plainMutation(this, [], [], true);
    if (mode === 'locked') throw lockedError();
    if (pendingRotation) throw Error('Finish photo recovery before clearing photos.');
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
const writePhotoRecord = record => applyPhotoChanges([record], []);
const deletePhotoRecord = id => applyPhotoChanges([], [id]);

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

async function applyPhotoChanges(puts, deletes, replace = false, reconcile) {
  if (!replace && !puts.length && !deletes.length) return;
  let id;
  await withPhotoStore('readwrite', store => { id = mutatePhotos(store, puts, deletes, replace, reconcile); });
  await retirePhotos([id]);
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
    const removed = [];
    // Compare the live keys again inside the promoting transaction. A
    // replacement or deletion after our read belongs to the sibling.
    await applyPhotoChanges(puts, deletes, false, (existing, proposed) => {
      const current = new Map(existing.filter(isLivePhotoRecord).map(row => [row.id,row]));
      for (const id of live.keys()) if (!current.has(id)) removed.push(id);
      return proposed.filter(row => equal(live.get(row.id), current.get(row.id)));
    });
    const late = (await readRawPhotos()).filter(row => isLivePhotoRecord(row) && !row.sealed);
    if (late.length) {
      const encrypted = await Promise.all(late.map(row => encryptPhotoRecord(row, key)));
      await applyPhotoChanges(encrypted, [], false, (existing, proposed) =>
        proposed.filter((row, index) => equal(existing.find(item => item.id === row.id), late[index])));
    }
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
      const deleted = await Promise.all(removed.map(id => rotationPhotoDigest(rotationId, id)));
      for (const digest of expected) if (!present.has(digest) && !deleted.includes(digest)) problems.push(digest);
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

// The recovery bytes for the protection boundary are themselves sealed
// envelopes. Keep them under the existing staging key so a pre-upgrade
// tab still refuses writes during setup. No private key is stored here.
function stageEnvelope(kind, operation, after) {
  requireCurrentEnvelope();
  const entries = [];
  appendEntry(entries, operation, kind, SEALED_KEY, loadedEnvelope, after);
  const text = JSON.stringify(entries);
  raw.set(STAGING_KEY, text);
  if (raw.get(STAGING_KEY) !== text) throw Error(changedElsewhere);
  return text;
}

function saveEnvelope(envelope) {
  requireCurrentEnvelope();
  try { raw.set(SEALED_KEY, envelope); }
  catch (error) {
    // A synchronous exception can follow a successful storage mutation.
    if (raw.get(SEALED_KEY) !== envelope) throw error;
  }
  if (raw.get(SEALED_KEY) !== envelope) throw Error(changedElsewhere);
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
    observations = payload.observations ?? [];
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
  const payload = JSON.stringify({ revision: revision + 1, entries: [...memory.entries()], inbox, observations });
  let envelope = address(await sealAtRest(key, salt, payload, iterations), inbox);
  // Verify the round trip before touching the committed copy.
  const check = JSON.parse(await openAtRest(key, envelope));
  if (JSON.stringify(check) !== payload) throw Error('The encrypted save could not be verified.');
  if (pendingRotation) envelope = withPendingRotation(envelope, pendingRotation);
  const staged = stageEnvelope('save', crypto.randomUUID(), envelope);
  JSON.parse(await openAtRest(key, JSON.parse(staged)[0].after));
  if (raw.get(STAGING_KEY) !== staged) throw Error(changedElsewhere);
  saveEnvelope(envelope);
  raw.remove(STAGING_KEY);
  revision += 1;
  if (!failedPhotos.length) lastWriteError = null;
  if (!pendingPhotos.size && !failedPhotos.length) unsaved = false;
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
      await retryPhotoWrites();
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

async function retirePlainCheckpoints(storage) {
  if (storage !== storageRef || mode !== 'plain' || raw.get(SEALED_KEY) !== null) return;
  for (const destination of [rawStorage, sessionJournal()]) {
    if (!destination) continue;
    const rows = inspectLog(destination.getItem(JOURNAL));
    if (rows?.length && rows.every(row => row.kind === 'observe' && row.store === JOURNAL)) {
      destination.removeItem(JOURNAL);
    }
  }
  if (!globalThis.indexedDB) return;
  await withPhotoStore('readwrite', store => {
    const read = native.getAll.call(store);
    read.onsuccess = () => {
      if (storage !== storageRef || mode !== 'plain' || raw.get(SEALED_KEY) !== null) return;
      for (const row of read.result) {
        if (isPhotoEntry(row) && row.kind === 'observe') native.delete.call(store, row.id);
      }
    };
  });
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
    if (mode === 'plain' && !raw.get(STAGING_KEY) && (raw.get(JOURNAL) || sessionJournal()?.getItem(JOURNAL))) {
      sealedLock(() => retirePlainCheckpoints(storage)).catch(() => {});
    }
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
  const operation = crypto.randomUUID();
  const expected = await Promise.all(photos.map(row => rotationPhotoDigest(operation, row.id)));
  const committed = sealedPhotos.length ? withPendingRotation(envelope, operation, expected) : envelope;
  let staged;
  try {
    staged = stageEnvelope('enable', operation, committed);
    JSON.parse(await openAtRest(key, JSON.parse(staged)[0].after));
  } catch (error) {
    activeKey = previousKey;
    try { raw.remove(STAGING_KEY); } catch { /* ignore */ }
    throw Error('Could not save the encrypted Vault. Your data is unchanged. ' + error.message);
  }
  // Write encrypted shadows before publishing the envelope. The original
  // photos remain readable through any interruption before that commit.
  const shadows = sealedPhotos.map(row => ({ ...row, id: shadowPhotoId(operation, row.id) }));
  try {
    await applyPhotoChanges(shadows, []);
    if (_debug.simulateCrash === 'setup_shadow') throw simulatedCrash();
    if (raw.get(STAGING_KEY) !== staged) throw Error(changedElsewhere);
    if (JSON.stringify(plaintextEntries()) !== JSON.stringify(entries)) {
      raw.remove(STAGING_KEY);
      activeKey = previousKey;
      await deleteOrphanShadows();
      if (attempt < 2) return enableUnderLock(passphrase, attempt + 1);
      throw Error('The Vault changed in another tab. Protection was not turned on.');
    }
    saveEnvelope(committed);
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
  for (const record of (await readRawPhotos()).filter(isLivePhotoRecord)) photoMemory.set(record.id, await decryptPhotoRecord(key, record));
  salt = newSalt;
  iterations = ITERATIONS;
  revision = 1;
  mode = 'unlocked';
  if (recovered.changed) await commitMemory();
  await retireShared(recovered, true);
  unsaved = false;
  emit();
  return status();
}

// If localStorage is full, keep the encrypted reconciliation in the same
// journal namespace in IndexedDB. Its revision ties it to the precise
// envelope read on unlock. A newer envelope supersedes this checkpoint.
function sessionJournal() {
  try { return globalThis.sessionStorage; } catch { return null; }
}

async function deferReplay(payload, recovered) {
  const operation = crypto.randomUUID();
  const entries = [];
  for (const [store, after] of recovered.values) {
    if (!sharedStores.includes(store)) continue;
    const before = new Map(payload.entries).get(store) ?? null;
    appendEntry(entries, operation, 'restore', store, before, after);
  }
  // The inbox is inside the passphrase envelope and survives key rotation.
  // Thus a crash after the envelope swap cannot strand a checkpoint.
  const checkpoint = { operation, store:JOURNAL, kind:'observe', sequence:1,
    before:null, after:JSON.stringify({ revision, entries, observations:recovered.retained }) };
  const entry = await encodeEntry(inbox.recipient, checkpoint);
  if (globalThis.indexedDB) {
    try {
      await withPhotoStore('readwrite', store => {
        native.put.call(store, {id:[JOURNAL, operation], operation, kind:'observe', entry});
      });
      return;
    } catch { /* Try the same encrypted journal in Web Storage. */ }
  }
  for (const storage of [rawStorage, sessionJournal()]) {
    if (!storage) continue;
    try {
      const original = storage.getItem(JOURNAL);
      const log = inspectLog(original);
      if (!log) continue;
      const next = log.length ? await encodeEntry(inbox.recipient, { ...checkpoint, sequence:log.length+1 }) : entry;
      if (storage.getItem(JOURNAL) !== original) continue;
      const bytes = JSON.stringify([...log, next]);
      storage.setItem(JOURNAL, bytes);
      if (storage.getItem(JOURNAL) === bytes) return;
    } catch { /* Keep both original copies if every destination is full. */ }
  }
  throw Error('Storage is full. Recovery could not be recorded.');
}

export async function appendDeferredEdit(entry) {
  let recorded = false;
  await withPhotoStore('readwrite', store => {
    const request = (native.getAll ?? store.getAll).call(store);
    request.onsuccess = () => {
      const rows = request.result.filter(isPhotoEntry);
      if (!rows.some(row => row.kind === 'observe')) return;
      // One outstanding transition per store. An ambiguous second
      // change must wait for the earlier checkpoint to be reconciled.
      if (rows.some(row => row.kind === 'edit' && row.entry.store === entry.store)) return;
      (native.put ?? store.put).call(store, {id:[JOURNAL, entry.operation], kind:'edit', entry});
      recorded = true;
    };
  });
  return recorded;
}

async function resumeReplay(payload, key, rotating = false) {
  let request = { result:[] };
  if (globalThis.indexedDB) await withPhotoStore('readonly', store => { request = native.getAll.call(store); });
  const rows = request.result.filter(row => isPhotoEntry(row) && row.kind === 'observe');
  for (const storage of [rawStorage, sessionJournal()]) {
    if (!storage) continue;
    const bytes = storage.getItem(JOURNAL);
    const log = inspectLog(bytes);
    if (!log?.some(entry => entry.store === JOURNAL && entry.kind === 'observe')) continue;
    const entries = await decodeEntries(payload.inbox.secret, log);
    for (const entry of entries) {
      if (entry.store === JOURNAL && entry.kind === 'observe') rows.push({ checkpoint:entry.after, storage, bytes });
    }
  }
  const opened = [];
  for (const row of rows) {
    let saved;
    try {
      const bytes = row.checkpoint ?? (row.entry
        ? (await decodeEntries(payload.inbox.secret, [row.entry]))[0].after
        : await openText(key, row.body, JOURNAL + row.operation));
      saved = JSON.parse(bytes);
    }
    catch {
      if (rotating) throw Error('Finish recovery before changing the passphrase.');
      showSaveError('An earlier recovery entry could not be opened. Its data has been kept.');
      continue;
    }
    if (row.id) opened.push(row.id);
    else if (row.storage !== rawStorage) opened.session = row.bytes;
    // A sibling may have advanced the envelope for a different store.
    // Match each input independently instead of rejecting the entire row.
    const current = new Map(payload.entries);
    for (const entry of saved.entries) {
      const actual = current.get(entry.store) ?? null;
      if (actual === entry.before) current.set(entry.store, entry.after);
      else if (actual && entry.before && entry.after && actual !== entry.after && entry.before !== entry.after) {
        const merged = mergeEdit(JSON.parse(actual), JSON.parse(entry.before), JSON.parse(entry.after));
        current.set(entry.store, JSON.stringify(merged));
      }
    }
    payload.entries = [...current];
    for (const observation of saved.observations ?? []) {
      const source = saved.entries.find(item => item.store === observation.store);
      if (!source) continue;
      if (current.get(source.store) !== source.after && source.before === source.after) continue;
      payload.observations = [...(payload.observations ?? []).filter(item => item.store !== source.store), observation];
    }
  }
  // The before bytes in an independent entry remain available even if
  // its acknowledgement failed. Feed them into the same field merge.
  if (payload.inbox && opened.length) {
    for (const row of request.result.filter(row => isPhotoEntry(row) && row.kind === 'edit')) {
      const log = inspectLog(raw.get(JOURNAL)) ?? [];
      const prefix = log.slice(0, row.entry.sequence - 1);
      if (prefix.length !== row.entry.sequence - 1) continue;
      const entry = (await decodeEntries(payload.inbox.secret, [...prefix,row.entry])).at(-1);
      const checkpoint = payload.observations?.find(item => item.store === entry.store);
      if (!checkpoint || checkpoint.before !== entry.before) continue;
      opened.push(row.id);
    }
  }
  return opened;
}

async function retireReplay(opened) {
  await retirePhotos(opened);
  if (opened.session && globalThis.sessionStorage?.getItem(JOURNAL) === opened.session) {
    globalThis.sessionStorage.removeItem(JOURNAL);
  }
}

// Compare the actual blobs, including replacements of identical size.
// Keep the transaction active while Blob.arrayBuffer resolves. Only the
// request callback may enqueue the atomic photo and journal writes.
async function sealCurrentPhotos(snapshot, key) {
  const plain = snapshot.filter(row => isLivePhotoRecord(row) && !row.sealed);
  const encrypted = await Promise.all(plain.map(row => encryptPhotoRecord(row, key)));
  let id, failure;
  await withPhotoStore('readwrite', store => {
    const read = native.getAll.call(store);
    read.onsuccess = () => {
      const live = read.result.filter(row => !isPhotoEntry(row) && isLivePhotoRecord(row) && !row.sealed);
      if (live.length !== plain.length) return;
      let matches;
      Promise.all(live.map(async row => {
        const original = plain.find(item => item.id === row.id);
        if (!original || !equal(original, row)) return false;
        for (const field of ['full','thumb']) {
          const a = new Uint8Array(await original[field].arrayBuffer());
          const b = new Uint8Array(await row[field].arrayBuffer());
          if (a.length !== b.length || a.some((value,index) => value !== b[index])) return false;
        }
        return true;
      })).then(results => { matches = results.every(Boolean); }, error => { failure = error; });
      const check = () => {
        if (failure || matches === false) return;
        if (matches) id = mutatePhotos(store, encrypted, []);
        else native.getAll.call(store).onsuccess = check;
      };
      check();
    };
  });
  if (failure) throw failure;
  if (id) await retirePhotos([id]);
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
  let stored = await readRawPhotos();
  for (let attempt = 0; stored.some(row => isLivePhotoRecord(row) && !row.sealed); attempt++) {
    if (attempt === 3) throw Error('Photos changed in another tab. Unlock to finish protection.');
    await sealCurrentPhotos(stored, opened.key);
    stored = await readRawPhotos();
  }
  const photos = incompleteRecovery ? stored.filter(isLivePhotoRecord) : await resolveLivePhotos(stored, opened.key, pendingRotation);
  const decrypted = [];
  for (const record of photos) {
    if (incompleteRecovery && !(await canDecryptPhoto(opened.key, record, record.id))) {
      try { await deletePhotoRecord(record.id); } catch { /* unreadable copy stays unused */ }
      continue;
    }
    decrypted.push(await decryptPhotoRecord(opened.key, record));
  }
  const committed = new Map(payload.entries);
  const committedObservations = payload.observations ?? [];
  // Reading deferred rows yields to sibling tabs. Capture both sides
  // of that interval so an edit during unlock has a known predecessor.
  const atOpen = new Map(plaintextEntries());
  const atOpenLog = raw.get(JOURNAL);
  const deferred = await resumeReplay(payload, opened.key);
  observations = payload.observations ?? [];
  if (!payload.inbox && !observations.length) {
    // Pre-journal envelopes cannot attest which retained rows were
    // deleted. Preserve both copies until there is an explicit decision.
    const sealed = new Map(payload.entries);
    for (const store of sharedStores) {
      const live = raw.get(store);
      if (live !== null && sealed.has(store) && live !== sealed.get(store)) {
        appendEntry(observations,crypto.randomUUID(),'quarantine',store,live,sealed.get(store));
      }
    }
  }
  inbox = payload.inbox ?? await createInbox();
  const recovered = await replayShared(new Map(payload.entries), inbox, 0, atOpenLog === raw.get(JOURNAL) ? atOpen : null);
  observations = recovered.retained;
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
  if (recovered.changed || !payload.inbox || deferred.length) {
    try {
      try { await commitMemory(); }
      catch (error) {
        if (payload.inbox || !/quota/i.test(error.name + error.message)) throw error;
        // A legacy Vault has no durable inbox yet. Reclaim only exact
        // redundant copies backed by the authenticated original envelope.
        requireCurrentEnvelope();
        const stage = raw.get(STAGING_KEY);
        if (stage && JSON.parse(stage)?.[0]?.before === envelope) raw.remove(STAGING_KEY);
        if (raw.get(JOURNAL) === null) {
          for (const store of sharedStores) {
            const text = committed.get(store);
            if (!text || text !== raw.get(store)) continue;
            if (raw.get(JOURNAL) !== null) break;
            const cleanup = await publish(rawStorage, inbox.recipient, crypto.randomUUID(), 'cleanup', store, text, null);
            if (raw.get(store) === null && raw.get(JOURNAL) === cleanup) raw.remove(JOURNAL);
          }
        }
        await commitMemory();
      }
    }
    catch (error) {
      if (/quota/i.test(error.message) || error.name === 'QuotaExceededError') {
        // Do not reclaim a single source byte until the Vault is durable.
        if (payload.inbox && (!deferred.length || recovered.changed)) {
          try { await deferReplay(payload, recovered); }
          catch { /* The original envelope and the shared copy still exist. */ }
        }
        // Keep edits to the sealed copy independent of the pending
        // merge. A later save must not certify an uncommitted addition.
        memory = committed;
        observations = committedObservations;
        showSaveError('Storage is full. The separate copy was kept for recovery. Free space before continuing.');
        emit();
        return status();
      }
      mode = 'locked';
      memory.clear();
      activeKey = inbox = null;
      photoMemory.clear();
      throw error;
    }
  }
  await retireReplay(deferred);
  if (recovered.log && recovered.retained.some(entry => entry.store === JOURNAL && entry.before === recovered.log) &&
      raw.get(JOURNAL) === recovered.log) raw.remove(JOURNAL);
  if (!recovered.log && [...recovered.observed.keys()].some(store => sharedStores.includes(store))) {
    showSaveError('A separate copy was kept for recovery.');
  }
  await retireShared(recovered);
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
  if (changes.size || raw.get(JOURNAL) || sharedStores.some(store => raw.get(store) !== null)) {
    try {
      await sealedLock(async () => {
        // Include writes made while the last photo transaction was draining.
        if (globalThis.indexedDB) await readRawPhotos();
        const saved = memory, previous = observations;
        const pending = { entries:[...memory], revision, inbox, observations };
        const resumed = await resumeReplay(pending, activeKey);
        observations = pending.observations;
        const recovered = await replayShared(new Map(pending.entries), inbox);
        // Durable IndexedDB rows already survive the lock. Avoid a redundant
        // envelope revision that would invalidate a sibling's rotation.
        if (!recovered.changed && !resumed.session) return;
        memory = recovered.values;
        observations = recovered.retained;
        try { await commitMemory(); }
        catch (error) {
          memory = saved;
          observations = previous;
          if (!/quota/i.test(error.message)) throw error;
        }
      });
    } catch (error) {
      mode = 'unlocked';
      emit();
      throw Error(saveFailedMessage(error));
    }
  }
  external.length = 0;
  changes.clear();
  const key = activeKey;
  observations = [];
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
  if (mode !== "unlocked") throw lockedError();
  await flush();
  return sealedLock(disableUnderLock);
}

// An independent first write to an empty destination is a partial copy.
// Only subsequent changes to that copy can delete or replace sealed fields.
// Old collection writers materialize defaults on unrelated saves.
// Compare their two inputs using the same representation, without
// replacing the protected history with an unverified first copy.
function normalizeRetained(prior, copy, protectedRows, firstRead) {
  const previous = new Map(prior.watches.map(row => [row.id,row]));
  const protectedById = new Map(protectedRows.map(row => [row.id,row]));
  for (const row of copy.watches) {
    const before = previous.get(row.id);
    const sealed = protectedById.get(row.id);
    if (!before || !sealed) continue;
    if (!row.vault && before.vault) row.vault = { ...before.vault };
    if (!row.vault) continue;
    if (firstRead && !before.vault) {
      // No historical baseline for this nested object. The raw copy
      // itself is retained as the predecessor for subsequent edits.
      before.vault = row.vault;
      continue;
    }
    if (!before.vault) continue;
    for (const vault of [before.vault, row.vault]) {
      vault.legacyExpenses ??= 0;
      if (Array.isArray(vault.services)) for (const service of vault.services) {
        service.nextDate ??= '';
        if (typeof service.description === 'string') service.description = service.description.trim();
      }
    }
    if (!Object.hasOwn(row.vault, 'services')) row.vault.services = before.vault.services;
  }
}

async function replayShared(values, keys, attempt = 0, initialRead = null) {
  const log = raw.get(JOURNAL);
  const start = initialRead ?? new Map(plaintextEntries());
  let entries;
  try {
    const encoded = inspectLog(log);
    if (!encoded) throw Error('Invalid journal');
    entries = await decodeEntries(keys.secret, encoded);
  } catch {
    // Quarantine the exact bytes inside the encrypted envelope. Do not
    // touch any plaintext destination whose ancestry cannot be verified.
    const retained = [...observations];
    appendEntry(retained, crypto.randomUUID(), 'quarantine', JOURNAL, log, null);
    return { values, log, observed:start, changed:true, retained, unresolved:new Set([JOURNAL]) };
  }
  if (raw.get(JOURNAL) !== log) {
    // A newer sibling entry supersedes the read made before decryption.
    if (attempt < 3) return replayShared(values, keys, attempt + 1);
    throw Error(changedElsewhere);
  }
  if (!log) entries.push(...external);
  const observed = new Map(plaintextEntries());
  const interrupted = [];
  const witnessedOnly = entries.length > 0 && entries.every(entry => entry.kind === 'observe');
  const retained = observations.filter(entry => entry.store === JOURNAL);
  const unresolved = new Set(retained.length ? [JOURNAL] : []);
  if (entries.some(entry => entry.kind === 'quarantine')) unresolved.add(JOURNAL);
  if (!log && [...observed].some(([store,text]) => !sharedStores.includes(store) &&
      values.has(store) && values.get(store) !== text)) {
    unresolved.add(JOURNAL);
    return { values, changed:false, log, observed, retained:observations, unresolved, witnessedOnly, interrupted };
  }
  let missingBase = false;
  let changed = false;
  for (const store of sharedStores) {
    const live = observed.get(store) ?? null;
    const steps = entries.filter(entry => entry.store === store);
    const removal = steps.at(-2);
    const publication = steps.at(-1);
    if (live === null && publication?.kind === 'disable' && removal?.kind === 'remove' &&
        removal.operation === publication.operation && removal.after === publication.before) {
      interrupted.push(removal);
    }
    // Checkpoint the input and the resulting sealed bytes together. A
    // restarted tab can replay only the suffix written since that commit.
    const checkpoint = observations.findLast(entry => entry.store === store && entry.kind === 'checkpoint');
    const offset = checkpoint && steps.findIndex(entry => entry.operation === checkpoint.operation &&
      entry.sequence === checkpoint.sequence);
    if (checkpoint && offset >= 0) {
      steps.splice(0, offset + 1);
      const current = steps.length ? steps[0].before : live;
      steps.unshift({kind:'edit', before:checkpoint.before, after:current});
    }
    const initial = start.get(store) ?? null;
    if (initial !== live) steps.push({kind:'edit', before:initial, after:live});
    if (!steps.length && live === null) {
      const predecessor = observations.findLast(entry => entry.store === store && entry.kind === 'protected');
      if (predecessor) retained.push(predecessor);
      continue;
    }
    const original = values.get(store) ?? null;
    const history = observations.filter(entry => entry.store === store);
    const baseline = history.findLast(entry => entry.kind !== 'delete');
    // Late storage events can supply the complete history that was
    // missing at lock. Only accept an authenticated, contiguous chain
    // ending at the quarantined bytes.
    const witnessed = steps.length && steps.at(-1).after === live &&
      steps.every((step,i) => step.kind === 'observe' && (!i || step.before === steps[i-1].after));
    if (live !== null && baseline?.kind === 'quarantine' && !witnessed) {
      unresolved.add(store);
      retained.push(...history);
      continue;
    }
    if (!steps.length && live !== null && (baseline?.kind === 'observe' && baseline.before === live ||
        history.some(entry => entry.kind === 'delete') &&
        history.some(entry => entry.kind === 'observe' && entry.before === live))) {
      retained.push(...history);
      continue;
    }
    if (!log) retained.push(...history.filter(entry => entry !== baseline || entry.kind === 'observe'));
    if (original === live && !steps.length && !baseline && !live) continue;
    const empty = store === collection ? { watches: [], conflicts: [], held: [] } : [];
    const parse = text => text === null ? empty : JSON.parse(text);
    try {
      let state = parse(original);
      // A legacy writer may be finishing a read that preceded protection.
      // Until the first protected change the setup snapshot is its base.
      // Restrict it to shared ids: missing rows in a partial store are
      // not a deletion. A journaled writer supplies its own exact base.
      if (!log && !baseline && external.length && revision === 1 && mode === 'locking' && original && live &&
          (!steps.length || steps[0].before === null)) {
        const incoming = parse(steps[0]?.after ?? live);
        const rows = store === collection ? incoming.watches : incoming;
        const source = store === collection ? state.watches : state;
        const prior = new Map(source.map(row => [row.id,row]));
        const visible = rows.filter(row => prior.has(row.id)).map(row => {
          const original = prior.get(row.id);
          if (store !== collection || !original.vault || row.vault) return original;
          const { vault, ...shared } = original;
          return shared;
        });
        const before = JSON.stringify(store === collection ? { ...incoming, watches:visible } : visible);
        if (steps.length) steps[0] = { ...steps[0], before };
        else steps.push({ kind:'edit', before, after:live });
      }
      if (!steps.length) {
        const copy = parse(live);
        for (const entry of history.filter(entry => entry.kind === 'delete')) {
          const list = data => store === collection ? data.watches : data;
          const surviving = new Set(list(parse(entry.after)).map(row => row.id));
          const deleted = new Set(list(parse(entry.before)).filter(row => !surviving.has(row.id)).map(row => row.id));
          const rows = list(copy);
          for (let i=rows.length-1; i>=0; i--) if (deleted.has(rows[i].id)) rows.splice(i,1);
        }
        if (baseline) {
          const prior = parse(baseline.before);
          if (baseline.kind === 'protected') {
            // An older copy may contain only a subset. Missing records
            // alone cannot prove removal from the protected store.
            const ids = new Set((store===collection ? copy.watches : copy).map(row=>row.id));
            if (store === collection) prior.watches = prior.watches.filter(row=>ids.has(row.id));
            else prior.splice(0,prior.length,...prior.filter(row=>ids.has(row.id)));
          }
          if (store === collection) normalizeRetained(prior, copy, state.watches, baseline.kind === 'protected');
          const sealed = parse(baseline.after);
          const rows = value => store === collection ? [...value.watches, ...(value.held ?? []).map(item => item.record).filter(Boolean)] : value;
          const previous = new Map(rows(prior).map(row => [row.id, row]));
          const current = new Map(rows(copy).map(row => [row.id, row]));
          const base = new Map(rows(sealed).map(row => [row.id, row]));
          for (const row of rows(state)) {
            if (!previous.has(row.id) || equal(previous.get(row.id), current.get(row.id))) continue;
            // A divergent copy carrying the very same revision as the
            // protected predecessor has no trustworthy intervening read.
            if (baseline.kind === 'protected' && store === collection &&
                prior.revision === copy.revision && !equal(previous.get(row.id), row)) unresolved.add(store);
            if (!equal(base.get(row.id), row)) unresolved.add(store);
            const old = previous.get(row.id), incoming = current.get(row.id);
            const checkpoint = base.get(row.id);
            if (incoming && checkpoint && Object.keys(incoming).some(field =>
                !equal(incoming[field],old[field]) && !equal(row[field],old[field]) &&
                !equal(incoming[field],row[field]) && !equal(checkpoint[field],old[field]) &&
                field !== 'vault' && baseline.kind !== 'protected' && state.watches?.includes(row))) unresolved.add(store);
          }
          if (!unresolved.has(store)) state = mergeEdit(state, prior, copy);
          else if (store === collection && Array.isArray(state.held)) {
            // A conflict at one source slot cannot hide a different
            // slot, even if both legacy records reused a watch ID.
            for (const item of copy.held ?? []) {
              if (!item?.key || !Number.isInteger(item.index)) continue;
              const sameSlot = old => old?.key === item.key && old.index === item.index;
              if (!state.held.some(sameSlot) && !prior.held?.some(sameSlot)) state.held.push(item);
            }
          }
        } else {
          // Without a predecessor there is no proof which version of
          // an existing note or target was edited last. Keep both stores
          // accessible instead of publishing over the independent copy.
          const existing = new Map((store === collection ? state.watches : state).map(row => [row.id,row]));
          // With no retained predecessor, a replacement revision with
          // no shared IDs cannot distinguish deletion from partial input.
          if (store === collection && existing.size && (state.revision !== copy.revision || !copy.watches.length) &&
              !copy.watches.some(row => existing.has(row.id))) {
            missingBase = true;
            continue;
          }
          const field = store === collection ? 'notes' : 'target';
          const divergent = (store === collection ? copy.watches : copy).some(row =>
            existing.has(row.id) && row[field] != null && row[field] !== existing.get(row.id)[field]);
          const unknownHistory = store === collection && copy.watches.some(row => {
            const previous = existing.get(row.id);
            if (!previous || !row.vault?.services?.length) return false;
            const known = [...(previous.vault?.services ?? [])];
            return row.vault.services.some(service => {
              const slot = known.findIndex(item => equal(item,service));
              if (slot < 0) return true;
              known.splice(slot,1);
              return false;
            });
          });
          if (divergent || unknownHistory) {
            unresolved.add(store);
            appendEntry(retained,crypto.randomUUID(),'quarantine',store,live,original);
            continue;
          }
          const heldCollision = store === collection && state.held?.some(old =>
            copy.held?.some(item => item?.record?.id && item?.key && item.key === old?.key &&
              item.index === old.index && !equal(old,item)));
          if (heldCollision && !copy.watches.some(row => !state.watches.some(item => item.id === row.id))) {
            unresolved.add(store);
          } else {
            // On the same revision, edits to a unique conflict alternative
            // replace its prior value. Other revisions can carry independent
            // alternatives for the same watch, so retain those separately.
            if (store === collection && state.revision && state.revision === copy.revision &&
                Array.isArray(state.conflicts) && Array.isArray(copy.conflicts)) {
              const samePair = (a,b) => Array.isArray(a) && Array.isArray(b) && equal(a[0],b[0]) &&
                a[1]?.id && a[1].id === b[1]?.id && equal({...a[1],notes:null},{...b[1],notes:null});
              const matched = state.conflicts.filter(pair =>
                state.conflicts.filter(row => samePair(pair,row)).length === 1 &&
                copy.conflicts.filter(row => samePair(pair,row)).length === 1);
              for (const pair of matched) {
                const slot = state.conflicts.indexOf(pair);
                state.conflicts[slot] = copy.conflicts.find(row => samePair(pair,row));
              }
            }
            state = original === null ? copy : mergeEdit(state, empty, copy);
            if (store === collection && original !== null) state.revision = parse(original).revision;
          }
        }
      }
      for (let i = 0; i < steps.length; ++i) {
        const entry = steps[i];
        const seen = i + 1 < steps.length ? steps[i + 1].before : live;
        if (seen === entry.before) continue;
        if (entry.kind === 'edit' || entry.kind === 'observe') {
          const before = parse(entry.before), after = parse(seen);
          if (store === collection && entry.before && seen) {
            const prior = new Map(before.watches.map(row => [row.id,row]));
            const next = new Map(after.watches.map(row => [row.id,row]));
            // Retain conflicting owner notes when a delayed writer saw
            // neither the current protected note nor its replacement.
            if (state.watches.some(row => {
              const old = prior.get(row.id), edit = next.get(row.id);
              return old && edit && row.notes !== old.notes && edit.notes !== old.notes && row.notes !== edit.notes;
            })) {
              unresolved.add(store);
              continue;
            }
          }
          state = mergeEdit(state, before, after);
        } else if (seen !== entry.after && seen !== null) {
          const base = entry.kind === 'remove' ? entry.before : entry.after;
          state = mergeEdit(state, parse(base), parse(seen));
        }
      }
      const rows = store === collection ? state.watches : state;
      if (!Array.isArray(rows) || rows.some(row => typeof row?.id !== 'string')) throw Error('Invalid watch');
      const result = JSON.stringify(state);
      if (original !== result) { values.set(store, result); changed = true; }
      if (log && !unresolved.has(store)) {
        const last = entries.findLast(entry => entry.store === store);
        if (last) retained.push({kind:'checkpoint', operation:last.operation, sequence:last.sequence,
          store, before:live, after:result});
      }
      if (!log && live !== null && !unresolved.has(store)) {
        if (baseline?.before === live && baseline.kind !== 'protected') retained.push(baseline);
        else {
          appendEntry(retained, crypto.randomUUID(), 'observe', store, live, result);
          changed = true;
        }
      }
    } catch {
      unresolved.add(store);
    }
    if (unresolved.has(store) && baseline && !retained.includes(baseline)) retained.push(baseline);
  }
  if (missingBase) throw Error('Collection recovery needs a matching copy. Both versions have been kept.');
  if (retained.length !== observations.length) changed = true;
  return { values, changed, log, observed, retained, unresolved, witnessedOnly, interrupted };
}

async function retireShared({ log, observed, unresolved, witnessedOnly, interrupted }, setup = false) {
  if (unresolved.size) {
    showSaveError('A separate copy was kept for recovery. Review it before turning off protection.');
    return;
  }
  if (raw.get(JOURNAL) !== log) return;
  // A legacy page still owns its destination. Retire only the event
  // observations once the protected checkpoint is durable.
  if (witnessedOnly) { raw.remove(JOURNAL); return; }
  for (const [store, text] of observed) {
    if (!setup && !log && sharedStores.includes(store) && (observations.some(entry => entry.store === store) || memory.get(store) !== text || !observed.has(collection))) continue;
    if (raw.get(store) !== text) return;
    if (!sharedStores.includes(store) && memory.get(store) !== text) continue;
    if (raw.get(JOURNAL) !== log) return;
    try {
      log = await publish(rawStorage, inbox.recipient, crypto.randomUUID(), 'cleanup', store, text, null);
    } catch (error) {
      if (error.message !== 'The Vault changed in another tab. Try again.') throw error;
      // The newer write owns its own durable entry. Leave the prefix intact.
      return;
    }
  }
  // An interrupted replacement left the prior shared input vacant.
  // Restore exactly the bytes removed, only while that input is absent.
  for (const entry of interrupted) {
    if (raw.get(JOURNAL) !== log || raw.get(entry.store) !== null) return;
    log = await publish(rawStorage, inbox.recipient, entry.operation, 'restore', entry.store, null, entry.before);
  }
  if (log && raw.get(JOURNAL) === log) raw.remove(JOURNAL);
}

async function disableUnderLock() {
  requireCurrentEnvelope();
  await finishPendingRotation();
  await verifyPhotoSnapshot();
  const pending = { entries:[...memory], revision, inbox, observations };
  const resumed = await resumeReplay(pending, activeKey);
  observations = pending.observations;
  const recovered = await replayShared(new Map(pending.entries), inbox);
  if (resumed.length || resumed.session) recovered.changed = true;
  if (recovered.unresolved.size) throw Error('A separate copy needs recovery before protection can be turned off.');
  observations = recovered.retained;
  if (recovered.changed) {
    const saved = memory;
    memory = recovered.values;
    try { await commitMemory(); }
    catch (error) {
      memory = saved;
      throw error;
    }
  }
  const operation = crypto.randomUUID();
  const priorLog = raw.get(JOURNAL);
  const undo = [];
  let plaintextPhotos = false;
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
    stageEnvelope('disable', operation, null);
    await replaceRawPhotos([...photoMemory.values()]);
    plaintextPhotos = true;
    requireCurrentEnvelope();
    for (const [store, value] of memory) {
      if (raw.get(store) !== value) throw Error(changedElsewhere);
    }
    raw.remove(SEALED_KEY);
  } catch (error) {
    raw.remove(STAGING_KEY);
    if (plaintextPhotos) {
      const current = (await readRawPhotos()).filter(row => isLivePhotoRecord(row) && !row.sealed);
      const sealed = await Promise.all(current.map(row => encryptPhotoRecord(row, activeKey)));
      await applyPhotoChanges(sealed, [], false, (existing, proposed) =>
        proposed.filter((row, i) => equal(existing.find(item => item.id === row.id), current[i])));
    }
    // Free newly created outputs before restoring a removed input.
    // Its previous space may otherwise be occupied by a sibling store.
    let reusedInverse = false;
    for (const {store, before, after} of undo.reverse().sort((a,b) => Number(a.before !== null) - Number(b.before !== null))) {
      const live = raw.get(store);
      if (live === before || (live !== after && live !== null)) continue;
      const priorIntent = raw.get(JOURNAL);
      try { await write(store, live, before, 'restore'); }
      catch (failure) {
        // A rejected append may still have landed. Leave that intent
        // intact for replay rather than applying compensation twice.
        if (raw.get(JOURNAL) !== priorIntent) throw failure;
        // A full store may not fit a second copy of the undo bytes.
        // The original write-ahead entry already has the exact inverse.
        // Only replay it while we still own the last journal entry.
        const log = inspectLog(raw.get(JOURNAL));
        if (raw.get(store) !== live || !/quota/i.test(error.name + error.message) || log?.at(-1)?.operation !== operation ||
            !log.some(row => row.operation === operation && row.store === store)) throw failure;
        reusedInverse = true;
        if (before === null) raw.remove(store);
        else raw.set(store, before);
        if (raw.get(store) !== before) throw failure;
      }
    }
    if (reusedInverse && undo.every(({store,before}) => raw.get(store) === before)) {
      // All destinations are back at their locked inputs. Retire only
      // this suffix, never another writer's entries.
      const log = inspectLog(raw.get(JOURNAL));
      const prefix = inspectLog(priorLog);
      if (prefix && log && equal(log.slice(0,prefix.length),prefix) &&
          log.slice(prefix.length).every(row => row.operation === operation)) {
        if (priorLog === null) raw.remove(JOURNAL);
        else raw.set(JOURNAL, priorLog);
      }
    }
    throw error;
  }
  raw.remove(JOURNAL);
  try { sessionJournal()?.removeItem(JOURNAL); } catch { /* Retry on plain startup. */ }
  observations = [];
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
  if (keyChangeInProgress || deriving) throw Error('A passphrase change is already in progress.');
  deriving = true;
  try {
    const header = readAtRestHeader(raw.get(SEALED_KEY));
    await openAtRest(await deriveKey(current, header.salt, header.iterations), raw.get(SEALED_KEY));
  } finally { deriving = false; }
  if (mode !== 'unlocked') throw lockedError();
  if (keyChangeInProgress) throw Error('A passphrase change is already in progress.');
  keyChangeInProgress = true;
  try {
    await flush();
    return await sealedLock(rotateUnderLock);
  } finally {
    keyChangeInProgress = false;
  }

  async function rotateUnderLock() {
    requireCurrentEnvelope();
    await verifyPhotoSnapshot();
    // Finish any earlier rotation that was committed but not yet promoted.
    await finishPendingRotation();
    if (pendingRotation) throw Error('Could not change the passphrase because an earlier passphrase change is still finishing. Your current passphrase and all of your data are unchanged.');
    await deleteOrphanShadows();
    const reconciled = { revision, entries:[...memory], inbox, observations };
    const deferred = await resumeReplay(reconciled, activeKey, true);
    const oldEnvelope = raw.get(SEALED_KEY);
    const newSalt = randomBytes(SALT_BYTES);
    const newKey = await deriveKey(next, newSalt, ITERATIONS);
    const unchanged = ' Your current passphrase and all of your data are unchanged.';

    // Prepare the new-key collection envelope and every new-key photo in memory, and verify each one.
    let newEnvelope, newPhotos;
    try {
      const payload = JSON.stringify({ ...reconciled, revision: revision + 1 });
      newEnvelope = address(await sealAtRest(newKey, newSalt, payload, ITERATIONS), inbox);
      const check = JSON.parse(await openAtRest(newKey, newEnvelope));
      if (check.revision !== revision + 1 || JSON.stringify(check.entries) !== JSON.stringify(reconciled.entries)) {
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
      stageEnvelope('rotate', rotationId, committedEnvelope);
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
    memory = new Map(reconciled.entries);
    observations = reconciled.observations;
    revision += 1;
    if (shadows.length) { pendingRotation = rotationId; pendingRotationPhotos = rotatedDigests; }
    if (_debug.simulateCrash === 'phase2') throw simulatedCrash();
    try { await retireReplay(deferred); }
    catch { showSaveError('Recovery cleanup will retry on unlock.'); }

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
async function photoBytes(record) {
  return 'data:image/jpeg;base64,' + btoaBytes(new Uint8Array(await record.full.arrayBuffer()));
}

async function persistedPhotos() {
  const rows = await resolveLivePhotos(await readRawPhotos(), activeKey, pendingRotation);
  const result = new Map();
  for (const row of rows) result.set(row.id, await decryptPhotoRecord(activeKey, row));
  return result;
}

async function verifyPhotoSnapshot() {
  if (!globalThis.indexedDB) return;
  const disk = await persistedPhotos();
  const stale = Error('Your photos changed in another tab. Protection is unchanged. Reload before continuing.');
  if (disk.size !== photoMemory.size) throw stale;
  for (const [id, row] of disk) {
    if (!photoMemory.has(id) || await photoBytes(row) !== await photoBytes(photoMemory.get(id))) throw stale;
  }
}

export async function verifyExportPhotos(photos) {
  if (mode === 'plain' || !globalThis.indexedDB) return;
  if (mode !== 'unlocked') throw lockedError();
  const disk = await persistedPhotos();
  const mismatch = Error('The exported photos do not match the photos saved on this device.');
  if (Object.keys(photos).length !== disk.size) throw mismatch;
  for (const [id, row] of disk) if (photos[id] !== await photoBytes(row)) throw mismatch;
}

export async function conditionalPhotoWrite(id, expected, replacement) {
  return sealedLock(async () => {
    if (mode !== 'unlocked') throw lockedError();
    requireCurrentEnvelope();
    const previous = (await persistedPhotos()).get(id);
    if ((previous && await photoBytes(previous)) !== expected) return false;
    if (replacement) {
      const row = { ...replacement, id };
      await writePhotoRecord(await encryptPhotoRecord(row));
      photoMemory.set(id, row);
    } else {
      await deletePhotoRecord(id);
      photoMemory.delete(id);
    }
    await commitMemory();
    return true;
  });
}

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
      const row = await decryptPhotoRecord(activeKey, record);
      if (await photoBytes(row) !== await photoBytes(photoMemory.get(row.id))) {
        throw Error('The saved photos do not match your current photos.');
      }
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
      for (const name of ['getItem', 'setItem', 'removeItem', 'key']) proto[name] = native[name];
      proto.clear = native.clearStorage;
    }
    if (installed && globalThis.IDBObjectStore && native.getAll) {
      for (const name of ['getAll', 'put', 'delete', 'clear']) IDBObjectStore.prototype[name] = native[name];
    }
    globalThis.removeEventListener?.("storage", observe);
    external.length = 0;
    changes.clear();
    observations = [];
    deriving = false; failedPhotos.length = 0;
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
