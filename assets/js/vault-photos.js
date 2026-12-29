/* Owner photos. Each watch can have one photo of the owner's own watch, kept in this browser (IndexedDB).
   Photos are compressed on the phone and never uploaded. */
export const PHOTO_FIELD = 'vault_photos';
export const PHOTO_VERSION = 1;
export const MAX_EDGE = 1200;
export const THUMB_EDGE = 320;
export const JPEG_QUALITY = 0.8;
export const MAX_INPUT_BYTES = 40 * 1024 * 1024;
export const LARGE_BACKUP_BYTES = 10 * 1024 * 1024;
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const dataPrefix = 'data:image/jpeg;base64,';
const base64 = /^[A-Za-z0-9+/]+={0,2}$/;
const maxPhotoBytes = 2 * 1024 * 1024;
const maxPhotos = 500;
const unreadable = 'This backup has photos that could not be read, so nothing was imported.';
const unavailable = 'Photos cannot be saved in this browser. Private browsing can block it. Your other records are fine.';

// Scales to fit inside a square of max pixels, never enlarging.
export function fitSize(width, height, max = MAX_EDGE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export const megabytes = bytes => (bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MB';

async function toDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return dataPrefix + btoa(binary);
}

// Returns a JPEG Blob for a valid data URL, or null when it is not a small JPEG.
export function jpegFromDataUrl(value) {
  if (typeof value !== 'string' || !value.startsWith(dataPrefix)) return null;
  const text = value.slice(dataPrefix.length);
  if (!text || text.length > Math.ceil(maxPhotoBytes * 4 / 3) + 4 || !base64.test(text)) return null;
  let binary;
  try { binary = atob(text); } catch { return null; }
  if (binary.length < 4 || binary.charCodeAt(0) !== 0xFF || binary.charCodeAt(1) !== 0xD8 || binary.charCodeAt(2) !== 0xFF) return null;
  return new Blob([Uint8Array.from(binary, char => char.charCodeAt(0))], { type: 'image/jpeg' });
}

// Adds the photos to the main Vault backup text. Backups with no photos stay exactly as before.
export function withPhotos(backupJson, photos) {
  if (!photos || !Object.keys(photos).length) return backupJson;
  const data = JSON.parse(backupJson);
  data[PHOTO_FIELD] = { version: PHOTO_VERSION, photos };
  return JSON.stringify(data, null, 2) + '\n';
}

// Splits the photos out of a backup file. Older backups return photos: null and the text unchanged.
export function splitPhotos(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { return { rest: raw, photos: null, skipped: 0 }; }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !(PHOTO_FIELD in data)) return { rest: raw, photos: null, skipped: 0 };
  const { [PHOTO_FIELD]: part, ...rest } = data;
  if (!part || typeof part !== 'object' || Array.isArray(part) || part.version !== PHOTO_VERSION ||
      !part.photos || typeof part.photos !== 'object' || Array.isArray(part.photos)) throw Error(unreadable);
  const photos = {};
  let skipped = 0;
  for (const [id, value] of Object.entries(part.photos)) {
    if (Object.keys(photos).length >= maxPhotos) { skipped += 1; continue; }
    if (idPattern.test(id) && jpegFromDataUrl(value)) photos[id] = value; else skipped += 1;
  }
  return { rest: JSON.stringify(rest), photos, skipped };
}

// The store works on an adapter with getAll, put, delete and clear, so it runs on IndexedDB in the browser and on a Map in tests.
export function createPhotoStore(adapter) {
  const cache = new Map();
  const listeners = new Set();
  const notify = () => listeners.forEach(fn => { try { fn(); } catch { /* A listener never blocks a save. */ } });
  const forget = id => {
    const old = cache.get(id);
    if (old) { URL.revokeObjectURL(old.thumbUrl); URL.revokeObjectURL(old.fullUrl); cache.delete(id); }
  };
  const remember = record => {
    forget(record.id);
    cache.set(record.id, { thumbUrl: URL.createObjectURL(record.thumb), fullUrl: URL.createObjectURL(record.full), width: record.width, height: record.height,
      bytes: record.full.size + record.thumb.size, fullBytes: record.full.size, full: record.full });
  };
  const guard = async task => { try { return await task(); } catch (error) { if (error?.protectedVault) throw error; throw Error(error?.message?.startsWith('Photos') ? error.message : unavailable); } };
  return {
    async init() {
      const records = await guard(() => adapter.getAll());
      for (const record of records) if (idPattern.test(record.id) && record.full && record.thumb) remember(record);
      notify();
    },
    has: id => cache.has(id),
    thumb: id => cache.get(id)?.thumbUrl ?? null,
    full: id => cache.get(id)?.fullUrl ?? null,
    size: id => cache.get(id) ?? null,
    count: () => cache.size,
    // What a backup adds: the full size photos only, as text.
    backupBytes: () => Math.ceil([...cache.values()].reduce((sum, entry) => sum + entry.fullBytes, 0) * 4 / 3),
    storedBytes: () => [...cache.values()].reduce((sum, entry) => sum + entry.bytes, 0),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async set(id, { full, thumb, width, height }) {
      if (!idPattern.test(id)) throw Error('That watch could not be read.');
      const record = { id, full, thumb, width, height, added: new Date().toISOString().slice(0, 10) };
      await guard(() => adapter.put(record));
      remember(record);
      notify();
    },
    async remove(id) {
      if (!cache.has(id)) return;
      await guard(() => adapter.delete(id));
      forget(id);
      notify();
    },
    async clear() {
      await guard(() => adapter.clear());
      for (const id of [...cache.keys()]) forget(id);
      notify();
    },
    async exportAll() {
      const out = {};
      for (const [id, entry] of cache) out[id] = await toDataUrl(entry.full);
      return out;
    },
    // makeThumb(blob) returns { thumb, width, height }. Merge keeps photos already here. Replace swaps them all.
    async importAll(photos, mode, validIds, makeThumb) {
      if (!photos) return { added: 0, skipped: 0 };
      if (mode === 'replace') await this.clear();
      let added = 0, skipped = 0;
      for (const [id, value] of Object.entries(photos)) {
        if (!validIds.has(id) || (mode !== 'replace' && cache.has(id))) { skipped += 1; continue; }
        const blob = jpegFromDataUrl(value);
        if (!blob) { skipped += 1; continue; }
        const made = await makeThumb(blob);
        await this.set(id, { full: blob, thumb: made.thumb, width: made.width, height: made.height });
        added += 1;
      }
      return { added, skipped };
    }
  };
}

// Every photo database connection this tab holds, so erase can close them before deleting the database.
const openPhotoConnections = new Set();

// Closes this tab's owner photo database connections. The next photo read or write reopens it.
export function closePhotoDatabase() {
  for (const db of openPhotoConnections) { try { db.close(); } catch { /* Already closed. */ } }
  openPhotoConnections.clear();
}

function idbAdapter(beforeWrite) {
  const open = () => new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(Error(unavailable)); return; }
    const request = indexedDB.open('mrtictoctalk-vault-photos', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('photos', { keyPath: 'id' });
    request.onsuccess = () => {
      const db = request.result;
      openPhotoConnections.add(db);
      // Close when another context (such as Permanently Erase All Data) needs to delete or upgrade it.
      db.onversionchange = () => { db.close(); openPhotoConnections.delete(db); opened = undefined; };
      db.onclose = () => { openPhotoConnections.delete(db); opened = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error || Error(unavailable));
    request.onblocked = () => reject(Error(unavailable));
  });
  let opened;
  const run = async (mode, work) => {
    opened ??= open().catch(error => { opened = undefined; throw error; });
    const db = await opened;
    if (mode === 'readwrite') beforeWrite?.();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('photos', mode);
      const result = work(tx.objectStore('photos'));
      tx.oncomplete = () => resolve(result.result);
      tx.onerror = tx.onabort = () => reject(tx.error || Error(unavailable));
    });
  };
  return {
    getAll: () => run('readonly', store => store.getAll()),
    put: record => run('readwrite', store => store.put(record)),
    delete: id => run('readwrite', store => store.delete(id)),
    clear: () => run('readwrite', store => store.clear())
  };
}

export const openPhotoStore = beforeWrite => createPhotoStore(idbAdapter(beforeWrite));

async function decode(blob) {
  if (globalThis.createImageBitmap) {
    try { const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' }); return { source: bitmap, width: bitmap.width, height: bitmap.height }; }
    catch { /* Fall back to an image element. */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => { const node = new Image(); node.onload = () => resolve(node); node.onerror = () => reject(Error('That file is not a photo this browser can open.')); node.src = url; });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight };
  } finally { URL.revokeObjectURL(url); }
}

function encode(source, width, height, edge) {
  const size = fitSize(width, height, edge);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(source, 0, 0, size.width, size.height);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve({ blob, ...size }) : reject(Error('That photo could not be prepared.')), 'image/jpeg', JPEG_QUALITY));
}

// A phone photo in, a 1200 pixel JPEG and a small thumbnail out. Nothing leaves the device.
export async function preparePhoto(file) {
  if (!file || !/^image\//.test(file.type || 'image/jpeg')) throw Error('Choose a photo.');
  if (file.size > MAX_INPUT_BYTES) throw Error('That photo is too large. Choose one under 40 MB.');
  const { source, width, height } = await decode(file);
  if (!width || !height) throw Error('That file is not a photo this browser can open.');
  const full = await encode(source, width, height, MAX_EDGE);
  const thumb = await encode(source, width, height, THUMB_EDGE);
  source.close?.();
  return { full: full.blob, thumb: thumb.blob, width: full.width, height: full.height };
}

// Rebuilds the thumbnail for a photo that came from a backup.
export async function thumbFromBlob(blob) {
  const { source, width, height } = await decode(blob);
  const thumb = await encode(source, width, height, THUMB_EDGE);
  source.close?.();
  return { thumb: thumb.blob, width, height };
}
