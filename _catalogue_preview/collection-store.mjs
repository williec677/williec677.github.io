// My Collection lives only in this browser. Nothing here makes a network request.
export const KEY = 'mrtictoctalk:my-collection';
export const VAULT_KEY = 'mrtictoctalk:/collector-vault/:v2';
export const FORMAT = 'mrtictoctalk.my-collection';
export const VERSION = 1;
export const MAX_FILE = 16 * 1024 * 1024;
const VAULT_FORMAT = 'mrtictoctalk.collector-vault';
const VAULT_FIELDS = ['id', 'brand', 'model', 'reference', 'purchaseDate', 'purchase', 'valuation', 'estimateDate', 'condition',
  'boxPapers', 'warrantyDate', 'lastService', 'nextService', 'notes', 'services', 'legacyName', 'legacyExpenses'];
const MAX_VAULT = 256 * 1024;
export const ERAS = ['modern', 'vintage', 'unknown'];
export const UNIDENTIFIED = 'Unidentified watch';
// Text limits match the site's Collector Vault so every Vault record fits.
const TEXT = { brand: 120, model: 160, reference: 120, condition: 120, box_papers: 120, notes: 5000 };
const DATES = ['purchase_date', 'last_service', 'next_service'];
const MONEY = ['purchase', 'estimate'];
const FIELDS = ['id', 'catalogue_id', 'brand', 'model', 'reference', 'era', 'source', 'added_on',
  ...DATES, ...MONEY, 'condition', 'box_papers', 'notes', 'vault'];
const NOT_BACKUP = 'That file is not a My Collection backup, or none of its watches could be read. Nothing was changed.';

const fail = message => { throw new Error(message); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const clean = (value, max, field) => {
  if (value == null) return '';
  if (typeof value !== 'string') fail('Use plain text for ' + field + '.');
  const text = value.replace(/[\u0000-\u001F\u007F]+/g, field === 'notes' ? '\n' : ' ').trim();
  return text.length > max ? fail('Keep ' + field + ' under ' + max + ' characters.') : text;
};
// A date from a date picker is a calendar day, read as year, month and day. It never goes through a time zone.
const parts = value => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').map(Number) : null;
const real = value => { const p = typeof value === 'string' && parts(value); const d = p && new Date(p[0], p[1] - 1, p[2]); return !!d && d.getFullYear() === p[0] && d.getMonth() === p[1] - 1 && d.getDate() === p[2]; };
const dayNumber = value => { const [y, m, d] = parts(value); return Math.round((new Date(y, m - 1, d, 12) - new Date(1970, 0, 1, 12)) / 864e5); };
const day = (value, field) => !value ? '' : real(value) ? value : fail('Enter a real date for ' + field + '.');
const cents = (value, field) => value == null || value === ''
  ? null : Number.isSafeInteger(value) && value >= 0 ? value : fail('Enter a plain amount for ' + field + '.');
export const dollarsToCents = text => {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  // Commas are only proper thousands separators, as in 1,200 or 1,200.50.
  const value = raw.replace(/[$\s]/g, '');
  return /^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/.test(value) ? Math.round(Number(value.replace(/,/g, '')) * 100) : fail('Enter an amount like 1200 or 1200.50.');
};
export const newId = () => globalThis.crypto?.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
// Today is the local calendar day, never the UTC day.
export const today = (now = new Date()) => [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  .map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');

function vaultCopy(value) {
  if (!plain(value) || Object.keys(value).some(key => !VAULT_FIELDS.includes(key))) fail('The saved Collector Vault copy is not in the expected shape.');
  if (JSON.stringify(value).length > MAX_VAULT) fail('The saved Collector Vault copy is too large.');
  return value;
}

export function watch(value) {
  if (!plain(value)) fail('A saved watch could not be read.');
  const extra = Object.keys(value).find(key => !FIELDS.includes(key));
  if (extra) fail('A saved watch has an unknown field: ' + extra + '.');
  const id = value.id || newId();
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) fail('A saved watch has an unreadable ID.');
  const brand = clean(value.brand, TEXT.brand, 'brand').replace(/^not sure$/i, '');
  const model = clean(value.model, TEXT.model, 'model').replace(/^not sure$/i, '');
  const out = {
    id, catalogue_id: clean(value.catalogue_id, 200, 'catalogue ID') || null, brand, model: model || (brand ? '' : UNIDENTIFIED),
    reference: clean(value.reference, TEXT.reference, 'reference').replace(/^not sure$/i, ''),
    era: ERAS.includes(value.era) ? value.era : 'unknown', source: value.source === 'catalogue' ? 'catalogue' : 'manual',
    added_on: day(value.added_on, 'date added') || today()
  };
  for (const field of DATES) out[field] = day(value[field], field.replace('_', ' '));
  for (const field of MONEY) out[field] = cents(value[field], field);
  for (const field of ['condition', 'box_papers', 'notes']) out[field] = clean(value[field], TEXT[field], field.replace('_', ' '));
  if (value.vault !== undefined) out.vault = vaultCopy(value.vault);
  return out;
}

export const titleOf = item => [item.brand, item.model, item.reference].filter(Boolean).join(' ') || UNIDENTIFIED;
const nameOf = value => plain(value) && [value.brand, value.model || value.legacyName].filter(v => typeof v === 'string' && v).join(' ').slice(0, 80);

// A record from the site's Collector Vault keeps every original field under `vault`.
export function fromVault(record) {
  if (!plain(record) || typeof record.id !== 'string' || !record.id) fail('A Collector Vault watch could not be read.');
  const id = /^[A-Za-z0-9_-]{1,128}$/.test(record.id) ? record.id : 'v-' + record.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return watch({
    id, brand: record.brand ?? '', model: record.model || record.legacyName || '', reference: record.reference ?? '',
    source: 'manual', purchase_date: record.purchaseDate ?? '', purchase: record.purchase ?? null, estimate: record.valuation ?? null,
    condition: record.condition ?? '', box_papers: record.boxPapers ?? '', last_service: record.lastService ?? '', next_service: record.nextService ?? '',
    notes: record.notes ?? '', added_on: today(), vault: vaultCopy(record)
  });
}
const isVault = item => plain(item) && ('legacyName' in item || 'purchaseDate' in item || 'valuation' in item || 'boxPapers' in item);

// Reads every record on its own. One bad record is set aside and reported; it never blocks the rest.
function each(list, read) {
  const ids = new Set();
  const watches = [];
  const skipped = [];
  for (const raw of list) {
    try {
      const next = read(raw);
      if (ids.has(next.id)) fail('Two watches share one ID.');
      ids.add(next.id);
      watches.push(next);
    } catch (error) {
      skipped.push({ raw, name: nameOf(raw) || 'A watch', reason: error.message });
    }
  }
  return { watches, skipped };
}

// Reads any supported saved shape. Unknown or newer data is refused so it is never overwritten.
export function migrate(data) {
  const empty = { version: VERSION, revision: '', backed_up_on: '', held: [] };
  if (Array.isArray(data)) return { ...empty, from: 'list', ...each(data, item => isVault(item) ? fromVault(item) : watch(item)) };
  if (!plain(data)) fail(NOT_BACKUP);
  if (data.format === VAULT_FORMAT || (data.version === 2 && !data.format)) {
    if (!Array.isArray(data.watches)) fail(NOT_BACKUP);
    return { ...empty, from: 'vault', ...each(data.watches, fromVault) };
  }
  if (data.format !== FORMAT || !Array.isArray(data.watches)) fail(NOT_BACKUP);
  if (data.version > VERSION) fail('This collection was saved by a newer version of the page. Nothing was changed.');
  if (data.version !== VERSION) fail(NOT_BACKUP);
  const read = each(data.watches, watch);
  let backed = '';
  try { backed = day(data.backed_up_on, 'backup date'); } catch {}
  return { version: VERSION, revision: String(data.revision ?? ''), backed_up_on: backed, from: 'mine',
    held: Array.isArray(data.held) ? data.held : [], ...read };
}

export function openCollection(storage = globalThis.localStorage) {
  function read() {
    let raw, vault;
    try { raw = storage.getItem(KEY); vault = raw === null ? storage.getItem(VAULT_KEY) : null; }
    catch { fail('This browser is not letting the page save. Check that site storage is allowed.'); }
    let data;
    try { data = JSON.parse(raw ?? vault ?? 'null'); } catch {
      fail('Some saved collection data could not be read. It has been left exactly as it was.');
    }
    if (data === null) return { version: VERSION, revision: '', backed_up_on: '', held: [], watches: [], skipped: [] };
    return migrate(data);
  }
  function write(change) {
    const state = read();
    const next = change(state);
    // Unreadable records from this store are carried forward untouched, never dropped.
    // Unreadable Vault records are kept too, so the note about them never disappears. The Vault itself is untouched.
    const held = [...state.held, ...state.skipped.map(item => item.raw), ...(next.held ?? [])]
      .filter((raw, i, all) => all.findIndex(other => JSON.stringify(other) === JSON.stringify(raw)) === i);
    const watches = next.watches ?? state.watches;
    const payload = JSON.stringify({ format: FORMAT, version: VERSION, revision: newId(),
      backed_up_on: next.backed_up_on ?? state.backed_up_on, watches, ...(held.length ? { held } : {}) });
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
      if (typeof text !== 'string' || text.length > MAX_FILE) fail('Choose a backup file of 16 MB or less.');
      let incoming;
      try { incoming = migrate(JSON.parse(text)); } catch (error) {
        fail(error instanceof SyntaxError ? NOT_BACKUP : error.message);
      }
      if (!incoming.watches.length && incoming.skipped.length) fail(NOT_BACKUP);
      let added = 0;
      const state = write(current => {
        const ids = new Set(current.watches.map(w => w.id));
        const fresh = incoming.watches.filter(w => !ids.has(w.id));
        added = fresh.length;
        // Anything in the file that cannot be read is kept aside here, never dropped.
        return { watches: [...current.watches, ...fresh], held: [...incoming.held, ...incoming.skipped.map(item => item.raw)] };
      });
      return { state, added, kept: incoming.watches.length - added, skipped: incoming.skipped, aside: incoming.held.length + incoming.skipped.length };
    }
  };
}

export function backupText(state) {
  return JSON.stringify({ format: FORMAT, version: VERSION, exported_on: today(), backed_up_on: state.backed_up_on,
    watches: state.watches, ...(state.held?.length ? { held: state.held } : {}) }, null, 2) + '\n';
}

export const has = (state, id) => !!id && state.watches.some(w => w.catalogue_id === id);

export function skippedNote(state) {
  const list = [...(state.from === 'mine' ? state.held ?? [] : []).map(raw => nameOf(raw) || 'A watch'), ...(state.skipped ?? []).map(item => item.name)];
  const count = list.length;
  if (!count) return '';
  const names = list.slice(0, 3).join(', ');
  const one = count === 1;
  return (one ? '1 saved watch could not be read' : count + ' saved watches could not be read') + (names ? ' (' + names + ')' : '') +
    (state.from === 'vault' ? '. ' + (one ? 'It is' : 'They are') + ' still safe in the Collector Vault, and everything else was copied.'
      : '. ' + (one ? 'It is' : 'They are') + ' kept aside unchanged and included in your backups. Everything else works as normal.');
}

export const needsBackup = (state, now = today()) => state.watches.length > 0 &&
  (!state.backed_up_on || (dayNumber(now) - dayNumber(state.backed_up_on)) > 30);

// Dashboard numbers come only from what the owner typed. Nothing is looked up or guessed.
export const SOON = 90;
export function summary(state, now = today()) {
  const total = field => {
    const typed = state.watches.filter(w => w[field] != null);
    return { cents: typed.length ? typed.reduce((sum, w) => sum + w[field], 0) : null, of: typed.length };
  };
  const due = state.watches.filter(w => w.next_service && dayNumber(w.next_service) - dayNumber(now) <= SOON)
    .map(item => ({ item, date: item.next_service, late: item.next_service < now }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { count: state.watches.length, paid: total('purchase'), estimate: total('estimate'), due };
}
export const dollars = cents => cents == null ? 'Not entered' : new Intl.NumberFormat('en-US',
  { style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
export const longDate = value => real(value) ? new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric' })
  .format(new Date(...parts(value).map((n, i) => i === 1 ? n - 1 : n))) : '';
