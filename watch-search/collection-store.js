import * as vaultModule from '../assets/js/vault-store.js';
const Vault = vaultModule.default ?? globalThis.VaultStore;

// My Collection lives only in this browser. Nothing here makes a network request.
export const KEY = 'mrtictoctalk:collection:v1';
export const FIND_KEY = 'mrtictoctalk:my-collection';
export const VAULT_KEY = 'mrtictoctalk:/collector-vault/:v2';
export const FORMAT = 'mrtictoctalk.my-collection';
export const VERSION = 1;
export const MAX_FILE = 16 * 1024 * 1024;
const UNIFIED_FORMAT = 'mrtictoctalk.collection';
const VAULT_FORMAT = 'mrtictoctalk.collector-vault';
const VAULT_FIELDS = ['id', 'brand', 'model', 'reference', 'purchaseDate', 'purchase', 'valuation', 'estimateDate', 'condition',
  'boxPapers', 'warrantyDate', 'lastService', 'nextService', 'notes', 'services', 'legacyName', 'legacyExpenses', 'photo_id', 'matched_by', 'collection', 'specs'];
export const ERAS = ['modern', 'vintage', 'unknown'];
export const UNIDENTIFIED = 'Unidentified watch';
// Text limits match the site's Collector Vault so every Vault record fits.
const TEXT = { brand: 120, model: 160, reference: 120, condition: 120, box_papers: 120, notes: 5000 };
const DATES = ['purchase_date', 'last_service', 'next_service'];
const MONEY = ['purchase', 'estimate'];
const FIELDS = ['id', 'catalogue_id', 'brand', 'model', 'reference', 'era', 'source', 'added_on',
  ...DATES, ...MONEY, 'condition', 'box_papers', 'notes', 'vault', 'photo_id', 'matched_by', 'collection', 'specs'];
const NOT_BACKUP = 'That file is not a My Collection backup, or none of its watches could be read. Nothing was changed.';

const fail = message => { throw new Error(message); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;
const clean = (value, max, field) => {
  if (value == null) return '';
  if (typeof value !== 'string') fail('Use plain text for ' + field + '.');
  const text = value;
  return text.length > max ? fail('Keep ' + field + ' under ' + max + ' characters.') : text;
};
// A date from a date picker is a calendar day, read as year, month and day. It never goes through a time zone.
const parts = value => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').map(Number) : null;
const real = value => { const p = typeof value === 'string' && parts(value); const d = p && new Date(value + 'T00:00:00Z'); return !!d && Number.isFinite(+d) && d.toISOString().startsWith(value + 'T'); };
const dayNumber = value => Date.parse(value + 'T00:00:00Z') / 864e5;
const day = (value, field) => value == null || value === '' ? '' : real(value) ? value : fail('Enter a real date for ' + field + '.');
const cents = (value, field) => value == null || value === ''
  ? null : Number.isSafeInteger(value) && value >= 0 ? value : fail('Enter a plain amount for ' + field + '.');
export function dollarsToCents(text) {
  const raw = String(text ?? '').trim().replace(/^\$\s*/, '');
  if (!raw) return null;
  const match = /^(\d{1,14}|\d{1,3}(?:,\d{3}){1,4})(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) fail('Enter an amount like 1200 or 1200.50.');
  const amount = Number(match[1].replaceAll(',', '') + (match[2] ?? '').padEnd(2, '0'));
  return cents(amount, 'USD');
}
export function moneyInput(amount) {
  if (amount == null) return '';
  const dollars = Math.floor(amount / 100);
  const remainder = amount % 100;
  return remainder ? dollars + '.' + String(remainder).padStart(2, '0') : String(dollars);
}
export const newId = () => globalThis.crypto?.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
// Today is the local calendar day, never the UTC day.
export const today = (now = new Date()) => [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  .map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');

function vaultCopy(value) {
  if (!plain(value) || Object.keys(value).some(key => !VAULT_FIELDS.includes(key))) fail('The saved Collector Vault copy is not in the expected shape.');
  Vault.record(value, true, true);
  return value;
}

export function watch(value) {
  if (!plain(value)) fail('A saved watch could not be read.');
  const extra = Object.keys(value).find(key => !FIELDS.includes(key));
  if (extra) fail('A saved watch has an unknown field: ' + extra + '.');
  const id = value.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) fail('A saved watch has an unreadable ID.');
  const brand = clean(value.brand, TEXT.brand, 'brand');
  const model = clean(value.model, TEXT.model, 'model');
  if (value.era != null && !ERAS.includes(value.era)) fail('A saved watch has an unreadable era.');
  if (value.source != null && !['manual', 'catalogue'].includes(value.source)) fail('A saved watch has an unreadable source.');
  const out = {
    id, catalogue_id: clean(value.catalogue_id, 200, 'catalogue ID') || null, brand, model,
    reference: clean(value.reference, TEXT.reference, 'reference'),
    era: ERAS.includes(value.era) ? value.era : 'unknown', source: value.source === 'catalogue' ? 'catalogue' : 'manual',
    added_on: day(value.added_on, 'date added'), ...Vault.photoFields(value)
  };
  for (const field of DATES) out[field] = day(value[field], field.replace('_', ' '));
  for (const field of MONEY) out[field] = cents(value[field], field);
  for (const field of ['condition', 'box_papers', 'notes']) out[field] = clean(value[field], TEXT[field], field.replace('_', ' '));
  if (value.vault !== undefined) out.vault = vaultCopy(value.vault);
  return out;
}

export const titleOf = item => [item.brand, item.model, item.reference].filter(Boolean).join(' ') || UNIDENTIFIED;

// A record from the site's Collector Vault keeps every original field under `vault`.
export function fromVault(record) {
  Vault.record(record, true);
  return watch({
    id: record.id, brand: record.brand ?? '', model: record.model || record.legacyName || '', reference: record.reference ?? '',
    source: 'manual', purchase_date: record.purchaseDate, purchase: record.purchase, estimate: record.valuation,
    condition: record.condition, box_papers: record.boxPapers, last_service: record.lastService, next_service: record.nextService,
    notes: record.notes, ...Vault.photoFields(record), vault: record
  });
}

export function toVault(item) {
  return {
    ...item.vault, ...Vault.photoFields(item), id: item.id, brand: item.brand, model: item.model || UNIDENTIFIED, reference: item.reference,
    purchaseDate: item.purchase_date, purchase: item.purchase, valuation: item.estimate, condition: item.condition,
    boxPapers: item.box_papers, lastService: item.last_service, nextService: item.next_service, notes: item.notes,
    services: item.vault?.services ?? [], warrantyDate: item.vault?.warrantyDate ?? '',
    estimateDate: item.vault?.estimateDate ?? '', legacyExpenses: item.vault?.legacyExpenses ?? 0
  };
}

export const vaultCSV = state => Vault.toCSV(state.watches.map(toVault), values => values);

function validateList(values, convert, onDamage) {
  if (!Array.isArray(values)) fail(NOT_BACKUP);
  const ids = new Set();
  const result = [];
  for (const [index, raw] of values.entries()) {
    try {
      const item = convert(raw);
      if (ids.has(item.id)) fail('Two saved watches share one ownership ID.');
      ids.add(item.id);
      result.push(item);
    } catch (error) {
      if (!onDamage) throw error;
      onDamage(raw, index);
    }
  }
  return result;
}

const encode = JSON.stringify;
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (plain(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
const equal = (left, right) => encode(stable(left)) === encode(stable(right));

function readPayload(data, onDamage) {
  if (Array.isArray(data)) return empty(validateList(data, record =>
    plain(record) && ('purchaseDate' in record || 'valuation' in record || 'legacyName' in record || 'boxPapers' in record)
      ? fromVault(record) : watch(record), onDamage));
  if (!plain(data) || data.version !== (data.format === VAULT_FORMAT || !('format' in data) ? 2 : VERSION)) fail(NOT_BACKUP);
  if (data.format === VAULT_FORMAT || !('format' in data)) {
    if (Object.keys(data).some(field => !['format', 'version', 'revision', 'watches'].includes(field))) fail(NOT_BACKUP);
    return empty(validateList(data.watches, fromVault, onDamage));
  }
  if (![FORMAT, UNIFIED_FORMAT].includes(data.format)) fail(NOT_BACKUP);
  const fields = ['format', 'version', 'watches', 'revision', 'held', 'exported_on', 'backed_up_on'];
  if (data.format === UNIFIED_FORMAT) fields.push('conflicts', 'value_history', 'binders');
  if (Object.keys(data).some(field => !fields.includes(field))) fail(NOT_BACKUP);
  const state = empty(validateList(data.watches, watch, onDamage));
  if ('held' in data && !Array.isArray(data.held)) fail(NOT_BACKUP);
  state.held = data.held ?? [];
  if (data.format === UNIFIED_FORMAT) {
    if (!Array.isArray(data.conflicts)) fail(NOT_BACKUP);
    state.conflicts = data.conflicts.map(pair => {
      if (!Array.isArray(pair) || pair.length !== 2) fail(NOT_BACKUP);
      const [left, right] = pair.map(watch);
      if (left.id !== right.id) fail(NOT_BACKUP);
      return [left, right];
    });
  }
  state.backed_up_on = day(data.backed_up_on, 'backup date');
  return state;
}

const empty = (watches = []) => ({ watches, held: [], conflicts: [], backed_up_on: '' });
const distinct = values => [...new Map(values.map(value => [encode(stable(value)), value])).values()];

// Ownership IDs identify individual watches across formats.
function merge(current, incoming) {
  const watches = new Map(current.watches.map(item => [item.id, item]));
  const conflicts = [...current.conflicts, ...incoming.conflicts];
  for (const next of incoming.watches) {
    const prior = watches.get(next.id);
    if (!prior) { watches.set(next.id, next); continue; }
    const priorView = toVault(prior);
    const nextView = toVault(next);
    const sharedFields = ['brand', 'model', 'reference', 'purchase_date', 'purchase', 'estimate',
      'condition', 'box_papers', 'notes', 'last_service', 'next_service', 'catalogue_id', 'era'];
    const ownershipFields = ['services', 'estimateDate', 'warrantyDate', 'legacyName', 'legacyExpenses'];
    const missing = value => value == null || value === '' || (Array.isArray(value) && !value.length);
    const differs = (a, b) => !(missing(a) && missing(b)) && !equal(a, b);
    const disputed = sharedFields.some(field => {
      if (field === 'catalogue_id' || field === 'era') {
        return prior.catalogue_id && next.catalogue_id && differs(prior[field], next[field]);
      }
      return differs(prior[field], next[field]);
    });
    if (disputed || (prior.vault && next.vault && ownershipFields.some(field => differs(priorView[field], nextView[field])))) {
      conflicts.push([prior, next]);
    }
    let vault = prior.vault ?? next.vault;
    if (prior.vault && next.vault) {
      vault = { ...next.vault, ...prior.vault };
      for (const field of ownershipFields) if (missing(priorView[field]) && !missing(nextView[field])) vault[field] = nextView[field];
    }
    const combined = { ...prior, vault };
    for (const field of sharedFields) {
      if (missing(prior[field]) || (field === 'era' && prior[field] === 'unknown')) combined[field] = next[field];
    }
    watches.set(next.id, watch(combined));
  }
  return { watches: [...watches.values()], conflicts: distinct(conflicts), held: distinct([...current.held, ...incoming.held]),
    backed_up_on: current.backed_up_on || incoming.backed_up_on };
}

export const BACKUP_KEY = KEY + ':legacy-backup';
const vaultPrefix = VAULT_KEY.replace(/v2$/, 'v1:');
export const ownsKey = key => key === null || [KEY, VAULT_KEY, FIND_KEY, BACKUP_KEY].includes(key) || key?.startsWith(vaultPrefix);
const unreadable = 'Saved collection data could not be read. The original data is preserved. Restore a valid backup or recover the original data before editing.';
const unavailable = 'Browser storage is unavailable. Allow site storage and try again.';
const writeBlocked = 'Your change was not saved. Allow site storage or free up browser space, then try again.';
const stale = 'The collection changed in another tab. Reopen the collection or edit and try again.';

export function parseBackup(raw) {
  if (typeof raw !== 'string' || new Blob([raw]).size > MAX_FILE) fail('Choose a JSON backup of 16 MB or less.');
  try { return readPayload(JSON.parse(raw)); }
  catch { fail(NOT_BACKUP); }
}

export function openCollection(storage) {
  const browserStorage = () => storage ?? globalThis.localStorage;
  function persisted() {
    try { return browserStorage().getItem(KEY); } catch { fail(unavailable); }
  }
  function legacy() {
    try {
      const store = browserStorage();
      const vault = store.getItem(VAULT_KEY);
      const find = store.getItem(FIND_KEY);
      const older = [];
      if (vault === null) {
        for (let i = 0; i < store.length; i++) {
          const name = store.key(i);
          if (name?.startsWith(vaultPrefix)) older.push([name, store.getItem(name)]);
        }
        older.sort(([a], [b]) => a.localeCompare(b));
      }
      return { vault, find, older };
    } catch { fail(unavailable); }
  }
  function load() {
    const raw = persisted();
    const originals = raw === null ? legacy() : null;
    const revision = raw === null ? 'legacy:' + encode(originals) : raw;
    try {
      if (raw !== null) {
        const data = JSON.parse(raw);
        if (data.format !== UNIFIED_FORMAT || typeof data.revision !== 'string' || !data.revision) fail(unreadable);
        const parsed = readPayload(data);
        for (const key of ['watches', 'conflicts', 'held', 'backed_up_on']) {
          if (!equal(parsed[key], data[key])) fail(unreadable);
        }
        return { ...parsed, revision };
      }
      const { vault, find, older } = originals;
      const held = [];
      function recover(key, raw, read) {
        try { return read((value, index) => held.push({ key, index, record: value })); }
        catch { held.push({ key, raw }); return empty(); }
      }
      const v = vault !== null ? recover(VAULT_KEY, vault, damage => {
        const data = JSON.parse(vault);
        if (!plain(data) || data.version !== 2 || 'format' in data) fail(unreadable);
        if (Object.keys(data).some(field => !['version', 'revision', 'watches'].includes(field))) held.push({ key: VAULT_KEY, raw: vault });
        return empty(validateList(data.watches, fromVault, damage));
      }) : empty(older.flatMap(([key, raw]) => recover(key, raw, () => {
        const row = JSON.parse(raw);
        if (!plain(row) || !row.name || row.purchase == null || row.expenses == null ||
            Object.keys(row).some(field => !['name', 'purchase', 'expenses', 'valuation'].includes(field))) fail(unreadable);
        return empty([fromVault({ id: key.slice(vaultPrefix.length), model: row.name, legacyName: row.name,
          purchase: row.purchase, valuation: row.valuation, legacyExpenses: row.expenses })]);
      }).watches));
      const f = find === null ? empty() : recover(FIND_KEY, find, damage => {
        const data = JSON.parse(find);
        if (Array.isArray(data)) return readPayload(data, damage);
        if (data?.format !== FORMAT || data.version !== VERSION) fail(unreadable);
        const state = empty(validateList(data.watches, watch, damage));
        if (Array.isArray(data.held)) state.held = data.held;
        else if ('held' in data) held.push({ key: FIND_KEY, field: 'held', value: data.held });
        if (real(data.backed_up_on)) state.backed_up_on = data.backed_up_on;
        else if (data.backed_up_on != null && data.backed_up_on !== '') {
          held.push({ key: FIND_KEY, field: 'backed_up_on', value: data.backed_up_on });
        }
        if (Object.keys(data).some(field => !['format', 'version', 'watches', 'revision', 'held', 'exported_on', 'backed_up_on'].includes(field))) {
          held.push({ key: FIND_KEY, raw: find });
        }
        return state;
      });
      const state = merge(f, { ...v, held: [...v.held, ...held] });
      let receipt;
      try { receipt = browserStorage().getItem(BACKUP_KEY); } catch { /* The date is optional. */ }
      if (real(receipt) && receipt > state.backed_up_on) state.backed_up_on = receipt;
      return { ...state, revision };
    } catch {
      const held = raw === null ? [] : [{ key: KEY, raw }];
      return { ...empty(), held, revision, error: unreadable };
    }
  }
  function write(expected, change, recover = false) {
    return Vault.locked(KEY, () => {
      const current = load();
      if (current.revision !== expected) fail(stale);
      if (current.error && !recover) fail(current.error);
      const validated = readPayload({ ...change(current), format: UNIFIED_FORMAT, version: VERSION });
      const payload = encode({ ...validated, format: UNIFIED_FORMAT, version: VERSION, revision: newId() });
      try { browserStorage().setItem(KEY, payload); }
      catch { fail(writeBlocked); }
      return { ...validated, revision: payload };
    });
  }
  function modify(expected, apply) {
    return write(expected, ({ revision, ...state }) => ({ ...state, watches: apply(state.watches) }));
  }
  function removeMany(ids, expected) {
    const removing = new Set(ids);
    return write(expected, ({ watches, conflicts, held, backed_up_on }) => {
      if (watches.filter(watch => removing.has(watch.id)).length !== removing.size) fail(stale);
      return { watches: watches.filter(watch => !removing.has(watch.id)),
        conflicts: conflicts.filter(([watch]) => !removing.has(watch.id)), held, backed_up_on };
    });
  }

  return {
    load,
    async markBackedUp(expected) {
      if (!expected.startsWith('legacy:')) return write(expected, ({ revision, ...state }) => ({ ...state, backed_up_on: today() }));
      return Vault.locked(KEY, () => {
        const current = load();
        if (current.revision !== expected || current.error) fail(stale);
        const backed_up_on = today();
        try { browserStorage().setItem(BACKUP_KEY, backed_up_on); }
        catch { fail('The backup reminder could not be updated in browser storage.'); }
        return { ...current, backed_up_on };
      });
    },
    add: (item, expected) => modify(expected, watches => [...watches, watch({ ...item, id: newId(), added_on: today() })]),
    update: (item, expected) => modify(expected, watches => {
      if (!watches.some(w => w.id === item.id)) fail(stale);
      return watches.map(w => w.id === item.id ? watch({ ...w, ...item }) : w);
    }),
    remove: (id, expected) => removeMany([id], expected),
    removeMany,
    clear: expected => write(expected, state => ({ ...empty(), held: state.held })),
    restore(incoming, mode, expected) {
      if (mode === 'replace') return write(expected, current => ({ ...incoming, held: distinct([...current.held, ...incoming.held]) }), true);
      if (mode !== 'merge') fail('Choose whether to merge or replace the collection.');
      return write(expected, current => merge(current, incoming));
    }
  };
}

export function vaultEdit(value, original) {
  const id = original?.id ?? newId();
  const { legacyName, legacyExpenses, estimateDate, warrantyDate, services } = original?.vault ?? {};
  if (!original) {
    for (const [field, limit] of Object.entries({ brand: 120, model: 120, reference: 100, condition: 80, notes: 2000 })) {
      if (typeof value[field] === 'string' && value[field].length > limit) fail('Keep ' + field + ' within ' + limit + ' characters.');
    }
    return fromVault(Vault.record({ ...value, id }, false));
  }
  const previous = toVault(original);
  const changes = Object.fromEntries(Object.entries(value).filter(([field, input]) =>
    field !== 'id' && !equal(input, previous[field])));
  // An existing Find a Watch record can have an incomplete identity and free-form notes.
  // Validate the Vault metadata separately from the common fields.
  const validated = Vault.record({
    ...changes, id, legacyName, legacyExpenses,
    estimateDate: value.estimateDate ?? estimateDate, warrantyDate: value.warrantyDate ?? warrantyDate,
    services: value.services ?? services
  }, true, true);
  const fields = { purchaseDate: 'purchase_date', valuation: 'estimate', boxPapers: 'box_papers',
    lastService: 'last_service', nextService: 'next_service' };
  const next = { ...original, vault: { ...original.vault, id, legacyName: validated.legacyName,
    legacyExpenses: validated.legacyExpenses, estimateDate: validated.estimateDate,
    warrantyDate: validated.warrantyDate, services: validated.services } };
  for (const field of Object.keys(changes)) {
    const name = fields[field] ?? field;
    if (FIELDS.includes(name)) next[name] = validated[field];
  }
  return watch(next);
}

export function backupText(state, backed_up_on = state.backed_up_on) {
  if (state.error) fail(state.error);
  const { watches, conflicts, held } = state;
  return JSON.stringify({ format: UNIFIED_FORMAT, version: VERSION, exported_on: today(),
    watches, conflicts, held, backed_up_on }, null, 2) + '\n';
}

export function collectionNotice(state) {
  if (state.error) return state.error;
  const notes = [];
  if (state.conflicts.length) notes.push('Some ownership records have conflicting details. Both versions are included in the JSON backup.');
  if (state.held.length) notes.push('Some saved collection data could not be read. It is preserved separately and included in JSON backups.');
  return notes.join(' ');
}

export const has = (state, id) => !!id && state.watches.some(w => w.catalogue_id === id);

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
  .format(new Date(value + 'T12:00:00')) : '';
