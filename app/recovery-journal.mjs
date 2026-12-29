// The caller holds the destination lock. Entries contain opaque storage
// strings, including whitespace. Null means absent, never an empty value.
const bytes = value => value === null || typeof value === 'string';

export function appendEntry(entries, operation, kind, store, before, after) {
  if (!operation || !store || !bytes(before) || !bytes(after)) {
    throw Error('The recovery entry is incomplete.');
  }
  const entry = { sequence: entries.length + 1, operation, kind, store, before, after };
  entries.push(entry);
  return entry;
}

// The next writer's locked read is the end of the preceding write's
// lifetime. Never compare an old intent directly to a later owner's save.
export function replayStore(entries, store, current, merge) {
  let value = current;
  const writes = entries.filter(entry => entry.store === store && entry.kind !== 'photo');
  for (let i = writes.length - 1; i >= 0; --i) {
    const entry = writes[i];
    const observed = i + 1 < writes.length ? writes[i + 1].before : current;
    if (entry.kind === 'restore') {
      // Never subtract a failed import a second time from a later edit.
      // Retry the restore only if its locked input was never replaced.
      if (observed !== entry.before) break;
      continue;
    }
    if (entry.kind !== 'import' || observed === entry.before) continue;
    if (value === entry.after) value = entry.before;
    else if (value !== entry.before) {
      const subsequent = writes.slice(i + 1).map(write => write.before);
      value = merge(entry.before, entry.after, value, subsequent) ?? value;
    }
  }
  return value;
}

export function validEntries(entries) {
  return Array.isArray(entries) && entries.every((entry, index) =>
    entry?.sequence === index + 1 && typeof entry.operation === 'string' && entry.operation &&
    typeof entry.store === 'string' && entry.store && bytes(entry.before) && bytes(entry.after) &&
    ['import', 'edit', 'restore', 'receipt', 'photo'].includes(entry.kind));
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
}

// Reserve exact occurrences first, then match stable ids. Older service
// rows have no id. Track each occurrence through successive single edits,
// before a later insertion can make its identity ambiguous.
function sameSource(a, b) {
  if (!record(a?.record) || !record(b?.record) || !a.key || a.key !== b.key) return false;
  if (a.index !== undefined || b.index !== undefined) return a.index === b.index;
  return a.record.id != null && a.record.id === b.record.id;
}

const service = row => record(row) && !row.id && 'date' in row && 'cost' in row;
function occurrences(source, destination) {
  const available = new Set(destination.keys());
  const pairs = new Map();
  function match(predicate) {
    source.forEach((row, index) => {
      if (pairs.has(index)) return;
      for (const slot of available) {
        if (!predicate(row, destination[slot])) continue;
        pairs.set(index, slot);
        available.delete(slot);
        break;
      }
    });
  }
  match(equal);
  match((a,b) => a?.id != null && a.id === b?.id);
  match(sameSource);
  match((a,b) => a?.date && a.date === b?.date && 'total_cents' in a && 'total_cents' in b);
  if (source.every(service) && destination.every(service)) {
    const fields = ['date', 'nextDate', 'cost', 'description'];
    match((a,b) => fields.filter(key => a[key] === b[key]).length === 3);
    // A revision may change both price and next appointment. Resolve
    // equivalent groups by occurrence, after reserving exact matches.
    if (source.length === destination.length) {
      match((a,b) => a.date === b.date && a.description === b.description);
    }
    if (available.size === 1 && source.length - pairs.size === 1) {
      match((a,b) => a.cost === b.cost && a.date === b.date);
    }
  }
  return { pairs, available };
}

// Apply only changes the independent writer made relative to what it read.
// This also handles a rollback by choosing the pre-import state as target.
export function mergeEdit(target, before, after) {
  if (equal(before, after)) return target;
  if (equal(target, before)) return after;
  if (target === undefined && record(before) && record(after) &&
      Array.isArray(before.services) && Array.isArray(after.services)) {
    target = { id:after.id, services:[] };
  }
  if (before === undefined && record(target) && record(after) && after.id === target.id) {
    // Older writers materialize empty Vault defaults while editing one field.
    before = { id: target.id, legacyExpenses: 0, legacyName: '', services: [], warrantyDate: '', estimateDate: '' };
  }
  if (record(before) && record(after) && record(target)) {
    const result = { ...target };
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!Object.hasOwn(after, key)) delete result[key];
      else {
        const value = mergeEdit(Object.hasOwn(target, key) ? target[key] : undefined,
          Object.hasOwn(before, key) ? before[key] : undefined, after[key]);
        if (value !== undefined) Object.defineProperty(result, key,
          { value, enumerable: true, configurable: true, writable: true });
      }
    }
    // A new archive decision can repeat the previous date and reason.
    // Its history event and current status describe one owner action.
    if (record(after.archive_status_history)) {
      for (const [id, events] of Object.entries(after.archive_status_history)) {
        const previous = before.archive_status_history?.[id];
        if (!Array.isArray(events) || !events.length || equal(Array.isArray(previous) ? previous.at(-1) : undefined, events.at(-1))) continue;
        if (Object.hasOwn(after.archived ?? {}, id)) {
          result.archived = { ...result.archived, [id]: after.archived[id] };
        }
      }
    }
    // A later assignment makes its binder part of the independent edit.
    if (Array.isArray(result.binders) && Array.isArray(after.binders) && record(result.assign)) {
      const required = new Set(Object.values(result.assign));
      for (const binder of after.binders) {
        if (required.has(binder?.id) && !result.binders.some(row => row?.id === binder.id)) {
          result.binders = [...result.binders, binder];
        }
      }
    }
    return result;
  }
  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(target)) {
    const result = new Map(target.entries());
    const prior = occurrences(before, target);
    const next = occurrences(before, after);
    for (const [index, slot] of prior.pairs) {
      if (!next.pairs.has(index)) result.delete(slot);
      else result.set(slot, mergeEdit(target[slot], before[index], after[next.pairs.get(index)]));
    }
    for (const [index, slot] of next.pairs) {
      if (!prior.pairs.has(index) && !equal(before[index], after[slot])) result.set(target.length + slot, after[slot]);
    }
    for (const slot of next.available) {
      const row = after[slot];
      if (row?.id != null && target.some(item => item?.id === row.id)) continue;
      if (target.some(item => sameSource(row,item))) continue;
      if (Array.isArray(row) && target.some(item => equal(item,row))) continue;
      result.set(target.length + slot, row);
    }
    // When the original occurrences are identical, preserve the order
    // in which their independent corrections were saved. Do not use an
    // exact match as an anchor to move a corrected duplicate past it.
    if (target.length > 1 && target.every(row => service(row) && equal(row,target[0])) &&
        before.length === target.length && prior.pairs.size === before.length &&
        next.pairs.size === before.length && after.length === before.length) {
      return [...next.pairs].sort((a,b) => a[1]-b[1]).map(([index]) => result.get(prior.pairs.get(index)));
    }
    // An insertion before a known occurrence retains that position even
    // when the sealed copy has additional predecessors.
    const ordered = [...result.keys()];
    for (const slot of next.available) {
      const id = target.length + slot;
      if (!result.has(id)) continue;
      const successor = [...next.pairs].find(([index, position]) => position > slot && prior.pairs.has(index));
      if (!successor) continue;
      ordered.splice(ordered.indexOf(id), 1);
      ordered.splice(ordered.indexOf(prior.pairs.get(successor[0])), 0, id);
    }
    return ordered.map(id => result.get(id));
  }
  return after;
}

import { sealText, openText, fromBase64, toBase64 } from './crypto.mjs';

export const JOURNAL = 'mrtictoctalk:vault-recovery:v1';
const sealed = 'mrtictoctalk:vault-sealed:v1';
const wrap = { name: 'RSA-OAEP', hash: 'SHA-256' };
const aes = { name: 'AES-GCM', length: 256 };

// A writer in a tab that predates protection cannot open the Vault.
// It needs only the public wrapping key to leave a confidential entry.
export async function createInbox() {
  const pair = await crypto.subtle.generateKey({ ...wrap, modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]) }, true, ['wrapKey', 'unwrapKey']);
  return {
    recipient: await crypto.subtle.exportKey('jwk', pair.publicKey),
    secret: await crypto.subtle.exportKey('jwk', pair.privateKey)
  };
}

export function recipient(storage) {
  try {
    const raw = storage.getItem(sealed);
    return raw && JSON.parse(raw).recipient;
  } catch { return null; }
}

export async function encodeEntry(recipient, entry) {
  const pub = await crypto.subtle.importKey('jwk', recipient, wrap, false, ['wrapKey']);
  const key = await crypto.subtle.generateKey(aes, true, ['encrypt']);
  const wrapped = toBase64(await crypto.subtle.wrapKey('raw', key, pub, wrap));
  const { operation, store, kind, sequence } = entry;
  const header = { sequence, operation, store, kind };
  const body = await sealText(key, JSON.stringify([entry.before, entry.after]), JSON.stringify(header));
  return { ...header, wrapped, body };
}

export async function decodeEntries(secret, log) {
  if (!log?.length) return [];
  const priv = await crypto.subtle.importKey('jwk', secret, wrap, false, ['unwrapKey']);
  return Promise.all(log.map(async ({ sequence, operation, store, kind, wrapped, body }, i) => {
    if (sequence !== i + 1) throw Error('Recovery entries are out of order.');
    const key = await crypto.subtle.unwrapKey('raw', fromBase64(wrapped), priv, wrap, aes, false, ['decrypt']);
    const header = { sequence, operation, store, kind };
    const [before, after] = JSON.parse(await openText(key, body, JSON.stringify(header)));
    if (!bytes(before) || !bytes(after)) throw Error('The recovery entry is damaged.');
    return { ...header, before, after };
  }));
}

export function inspectLog(text) {
  if (text === null) return [];
  try {
    const entries = JSON.parse(text);
    if (Array.isArray(entries) && entries.every((entry, i) =>
      entry?.sequence === i + 1 && typeof entry.operation === 'string' && entry.operation &&
      typeof entry.store === 'string' && entry.store &&
      ['edit', 'remove', 'disable', 'restore', 'cleanup', 'quarantine', 'observe'].includes(entry.kind) &&
      typeof entry.wrapped === 'string' && typeof entry.body?.iv === 'string' &&
      typeof entry.body?.data === 'string')) return entries;
  } catch { /* Retain the original bytes for repair. */ }
  return null;
}

export async function publish(storage, key, operation, kind, store, before, after) {
  const original = storage.getItem(JOURNAL);
  let log = inspectLog(original);
  if (!log) {
    log = [await encodeEntry(key, { operation:crypto.randomUUID(), kind:'quarantine',
      sequence:1, store:JOURNAL, before:original, after:null })];
    console.warn('A damaged Vault journal was preserved for recovery.');
  }
  const entry = await encodeEntry(key, { operation, store, kind, before, after, sequence: log.length + 1 });
  if (storage.getItem(JOURNAL) !== original || storage.getItem(store) !== before) {
    throw Error('The Vault changed in another tab. Try again.');
  }
  const updated = JSON.stringify([...log, entry]);
  let expected = updated;
  try { storage.setItem(JOURNAL, updated); }
  catch (error) {
    // At capacity a shorter edit can still fit. Keep its encrypted
    // write-ahead record beside the current IndexedDB checkpoint.
    if (kind !== 'edit' || !globalThis.indexedDB ||
        !/quota/i.test(error.name + error.message) || storage.getItem(JOURNAL) !== original) throw error;
    const { appendDeferredEdit } = await import('./collection-store.js');
    if (!await appendDeferredEdit(entry)) throw error;
    expected = original;
  }
  if (storage.getItem(JOURNAL) !== expected || storage.getItem(store) !== before) {
    throw Error('The Vault changed in another tab. Try again.');
  }
  if (after === null) storage.removeItem(store);
  else storage.setItem(store, after);
  if (storage.getItem(store) !== after) throw Error('The saved change could not be verified.');
  return updated;
}

// Session storage keeps only journal operation IDs. A reload loses the
// in-memory request text, so an ambiguous retry must wait for unlock.
// Other tabs and stores have independent operation lists.
const pending = new WeakMap();
function pendingOperations(store, log) {
  const key = JOURNAL + ':operations:' + store;
  const session = globalThis.sessionStorage;
  const ids = JSON.parse(session?.getItem(key) ?? '[]');
  if (!Array.isArray(ids)) throw Error('Unlock the Vault to recover pending additions.');
  const live = new Set(log.filter(entry => entry.store === store).map(entry => entry.operation));
  const operations = new Set(ids.filter(id => live.has(id)));
  const save = () => {
    if (!session) return;
    if (operations.size) {
      const bytes = JSON.stringify([...operations]);
      session.setItem(key, bytes);
      if (session.getItem(key) !== bytes) throw Error('The addition could not be recorded.');
    } else session.removeItem(key);
  };
  return { operations, save };
}

export async function independentWrite(storage, store, before, after, request) {
  const key = recipient(storage);
  if (!key) return after === null ? storage.removeItem(store) : storage.setItem(store, after);
  let retries = pending.get(storage);
  if (!retries) pending.set(storage, retries = new Map());
  const signature = request && JSON.stringify([store, request]);
  const operation = retries.get(signature) ?? crypto.randomUUID();
  let durable;
  if (signature) {
    const log = inspectLog(storage.getItem(JOURNAL)) ?? [];
    durable = pendingOperations(store, log);
    const known = new Set(retries.values());
    if ([...durable.operations].some(id => !known.has(id)) ||
        log.some(entry => entry.operation === operation && entry.store === store)) {
      throw Error('This addition is awaiting recovery.');
    }
    durable.operations.add(operation);
    durable.save();
    retries.set(signature, operation);
  }
  try { await publish(storage, key, operation, 'edit', store, before, after); }
  catch (cause) { throw Error('The change could not be confirmed in storage. ' + cause.message, { cause }); }
  if (signature) {
    durable.operations.delete(operation);
    durable.save();
    retries.delete(signature);
  }
}
