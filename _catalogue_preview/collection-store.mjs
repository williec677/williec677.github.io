// My Collection lives only in this browser. Nothing here makes a network request.
export const KEY = 'mrtictoctalk:my-collection';
export const FORMAT = 'mrtictoctalk.my-collection';
export const VERSION = 1;
const VAULT_KEY = 'mrtictoctalk:/collector-vault/:v2';
const VAULT_FORMAT = 'mrtictoctalk.collector-vault';
export const ERAS = ['modern', 'vintage', 'unknown'];
export const UNIDENTIFIED = 'Unidentified watch';
const TEXT = { brand: 120, model: 160, reference: 120, condition: 60, box_papers: 60, notes: 2000 };
const DATES = ['purchase_date', 'next_service'];
const MONEY = ['purchase', 'estimate'];
const FIELDS = ['id', 'catalogue_id', 'brand', 'model', 'reference', 'era', 'source', 'added_on',
  ...DATES, ...MONEY, 'condition', 'box_papers', 'notes', 'vault'];

const fail = message => { throw new Error(message); };
const clean = (value, max, field) => {
  if (value == null) return '';
  if (typeof value !== 'string') fail('Use plain text for ' + field + '.');
  const text = value.replace(/[\u0000-\u001F\u007F]+/g, field === 'notes' ? '\n' : ' ').trim();
  return text.length > max ? fail('Keep ' + field + ' under ' + max + ' characters.') : text;
};
const day = (value, field) => {
  if (!value) return '';
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value);
  return ok ? value : fail('Enter a real date for ' + field + '.');
};
const cents = (value, field) => value == null || value === ''
  ? null : Number.isSafeInteger(value) && value >= 0 ? value : fail('Enter a plain amount for ' + field + '.');
export const dollarsToCents = text => {
  const value = String(text ?? '').replace(/[$,\s]/g, '');
  if (!value) return null;
  return /^\d{1,9}(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : fail('Enter an amount like 1200 or 1200.50.');
};
export const newId = () => globalThis.crypto?.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
export const today = (now = new Date()) => now.toISOString().slice(0, 10);

export function watch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('A saved watch could not be read.');
  const extra = Object.keys(value).find(key => !FIELDS.includes(key));
  if (extra) fail('A saved watch has an unknown field: ' + extra + '.');
  const id = value.id || newId();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) fail('A saved watch has an unreadable ID.');
  let brand = clean(value.brand, TEXT.brand, 'brand');
  if (/^not sure$/i.test(brand)) brand = '';
  let model = clean(value.model, TEXT.model, 'model');
  if (/^not sure$/i.test(model)) model = '';
  const out = {
    id, catalogue_id: clean(value.catalogue_id, 200, 'catalogue ID') || null, brand, model: model || (brand ? '' : UNIDENTIFIED),
    reference: clean(value.reference, TEXT.reference, 'reference').replace(/^not sure$/i, ''),
    era: ERAS.includes(value.era) ? value.era : 'unknown', source: value.source === 'catalogue' ? 'catalogue' : 'manual',
    added_on: day(value.added_on, 'date added') || today()
  };
  for (const field of DATES) out[field] = day(value[field], field.replace('_', ' '));
  for (const field of MONEY) out[field] = cents(value[field], field);
  for (const field of ['condition', 'box_papers', 'notes']) out[field] = clean(value[field], TEXT[field], field.replace('_', ' '));
  if (value.vault !== undefined) out.vault = value.vault;
  return out;
}

export const titleOf = item => [item.brand, item.model, item.reference].filter(Boolean).join(' ') || UNIDENTIFIED;

// A record from the site's Collector Vault keeps every original field under `vault`.
export function fromVault(record) {
  if (!record || typeof record !== 'object' || typeof record.id !== 'string') fail('A Collector Vault watch could not be read.');
  return watch({
    id: /^[A-Za-z0-9_-]{1,128}$/.test(record.id) ? record.id : undefined, brand: record.brand ?? '',
    model: record.model ?? record.legacyName ?? '', reference: record.reference ?? '', source: 'manual',
    purchase_date: record.purchaseDate ?? '', purchase: record.purchase ?? null, estimate: record.valuation ?? null,
    condition: record.condition ?? '', box_papers: record.boxPapers ?? '', next_service: record.nextService ?? '',
    notes: record.notes ?? '', added_on: today(), vault: record
  });
}

function uniqueWatches(list) {
  const ids = new Set();
  return list.map(item => {
    const next = watch(item);
    if (ids.has(next.id)) fail('Two saved watches share one ID.');
    ids.add(next.id);
    return next;
  });
}

// Reads any supported saved shape. Unknown or newer data is refused so it is never overwritten.
export function migrate(data) {
  if (!data || typeof data !== 'object') fail('Saved collection data could not be read.');
  if (Array.isArray(data)) return { version: VERSION, revision: '', backed_up_on: '', watches: uniqueWatches(data.map(fromVaultOrWatch)) };
  if (data.format === VAULT_FORMAT || (data.version === 2 && !data.format)) {
    if (!Array.isArray(data.watches)) fail('Saved collection data could not be read.');
    return { version: VERSION, revision: '', backed_up_on: '', watches: uniqueWatches(data.watches.map(fromVault)) };
  }
  if (data.format !== FORMAT || !Array.isArray(data.watches)) fail('Saved collection data could not be read.');
  if (data.version > VERSION) fail('This collection was saved by a newer version of the page. Nothing was changed.');
  if (data.version !== VERSION) fail('Saved collection data could not be read.');
  return { version: VERSION, revision: String(data.revision ?? ''), backed_up_on: day(data.backed_up_on, 'backup date'),
    watches: uniqueWatches(data.watches) };
}
const fromVaultOrWatch = item => item && ('legacyName' in item || 'purchaseDate' in item || 'valuation' in item) ? fromVault(item) : item;

export function openCollection(storage = globalThis.localStorage) {
  function read() {
    let raw, vault;
    try { raw = storage.getItem(KEY); vault = raw === null ? storage.getItem(VAULT_KEY) : null; }
    catch { fail('This browser is not letting the page save. Check that site storage is allowed.'); }
    try {
      if (raw !== null) return migrate(JSON.parse(raw));
      // Watches already kept in the Collector Vault appear here. The Vault copy is never changed.
      return vault ? migrate(JSON.parse(vault)) : { version: VERSION, revision: '', backed_up_on: '', watches: [] };
    } catch (error) {
      fail(error.message.includes('newer') ? error.message
        : 'Some saved collection data could not be read. It has been left exactly as it was.');
    }
  }
  function write(change) {
    const state = read();
    const next = change(state);
    const payload = JSON.stringify({ format: FORMAT, version: VERSION, revision: newId(), backed_up_on: next.backed_up_on ?? state.backed_up_on,
      watches: uniqueWatches(next.watches ?? state.watches) });
    // Keep one earlier copy when space allows. The single write of KEY is the commit point.
    try { const old = storage.getItem(KEY); if (old !== null) storage.setItem(KEY + ':previous', old); } catch {}
    try { storage.setItem(KEY, payload); } catch { fail('Your browser storage is full or blocked, so this change was not saved. Nothing was lost.'); }
    return read();
  }
  return {
    load: read,
    add: item => write(state => ({ watches: [...state.watches, watch({ ...item, id: undefined })] })),
    update: item => write(state => {
      if (!state.watches.some(w => w.id === item.id)) fail('That watch is no longer in your collection.');
      return { watches: state.watches.map(w => w.id === item.id ? watch({ ...w, ...item }) : w) };
    }),
    remove: id => write(state => ({ watches: state.watches.filter(w => w.id !== id) })),
    markBackedUp: (on = today()) => write(() => ({ backed_up_on: on })),
    // Restore only adds. Watches already here are kept as they are.
    restore(text) {
      let incoming;
      try { incoming = migrate(JSON.parse(text)).watches; } catch (error) {
        fail(error instanceof SyntaxError ? 'That file is not a My Collection backup.' : error.message);
      }
      let added = 0;
      const state = write(current => {
        const ids = new Set(current.watches.map(w => w.id));
        const fresh = incoming.filter(w => !ids.has(w.id));
        added = fresh.length;
        return { watches: [...current.watches, ...fresh] };
      });
      return { state, added, kept: incoming.length - added };
    }
  };
}

export function backupText(state) {
  return JSON.stringify({ format: FORMAT, version: VERSION, exported_on: today(), backed_up_on: state.backed_up_on,
    watches: uniqueWatches(state.watches) }, null, 2) + '\n';
}

export const needsBackup = (state, now = today()) => state.watches.length > 0 &&
  (!state.backed_up_on || (Date.parse(now) - Date.parse(state.backed_up_on)) / 864e5 > 30);
