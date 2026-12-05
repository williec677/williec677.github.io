import { has, openCollection, ownsKey } from './collection-store.js';

const store = openCollection();
const cards = new Map();

// Find a Watch: searches only records verified against the maker's own website. Nothing typed here is sent anywhere.
const NOT_FOUND = "We haven't verified this watch yet. You can still add it manually to your collection.";
const LOAD_FAILED = "We couldn't load the watch information. Please try searching again.";
const REPORT = '/privacy/#changes-and-contact';
const byId = id => document.getElementById(id);
let brand, query, status, results;
const make = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const button = (label, action, cls) => {
  const el = make('button', label, cls);
  el.type = 'button';
  el.addEventListener('click', action);
  return el;
};
const use = (name, ...args) => import('./collection.js').then(module => module[name](...args));
const code = text => String(text ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
const words = text => String(text ?? '').normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
export const titleOf = record => [record.maker, record.model || record.collection, record.reference].join(' ');
const date = value => {
  const [y, m, d] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(new Date(y, m - 1, d));
};

const catalogue = new Map();
const optionalText = ['model', 'dial', 'bezel', 'bracelet', 'metal'];
const nonblank = value => typeof value === 'string' && value.trim() !== '';
const positiveCount = value => Number.isSafeInteger(value) && value > 0;

function validIndex(index) {
  if (index?.format !== 'mrtictoctalk.public-catalogue' || index.version !== 1 ||
      !Array.isArray(index.brands) || !index.brands.length) return false;
  const names = new Set();
  const files = new Set();
  let count = 0;
  for (const entry of index.brands) {
    if (!nonblank(entry?.name) || names.has(entry.name) || !positiveCount(entry.count) ||
        !Array.isArray(entry.files) || !entry.files.length) return false;
    names.add(entry.name);
    count += entry.count;
    for (const file of entry.files) {
      if (typeof file !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*-[1-9]\d*\.json$/.test(file) || files.has(file)) return false;
      files.add(file);
    }
  }
  return Number.isSafeInteger(count) && index.count === count;
}

function validRecord(record, maker) {
  if (record?.maker !== maker || !['id', 'collection', 'reference', 'product_code'].every(key => nonblank(record[key])) ||
      !optionalText.every(key => record[key] === undefined || typeof record[key] === 'string')) return false;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(record.id)) return false;
  const size = record.case_size_mm;
  if (size !== undefined) {
    const dimensions = typeof size === 'string' && /^\d+(?:\.\d+)? x \d+(?:\.\d+)?$/.test(size)
      ? size.split(' x ').map(Number) : [size];
    if (!dimensions.every(value => Number.isFinite(value) && value > 10 && value < 70)) return false;
  }
  const checked = Date.parse(record.checked_on);
  if (typeof record.checked_on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.checked_on) ||
      !Number.isFinite(checked) || new Date(checked).toISOString().slice(0, 10) !== record.checked_on) return false;
  if (!nonblank(record.source_url)) return false;
  const source = new URL(record.source_url);
  return source.protocol === 'https:' && !source.username && !source.password;
}

async function json(file, validate) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch('data/' + file, { credentials: 'omit', cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('Catalogue request failed');
    const data = await response.json();
    if (!validate(data)) throw new Error('Invalid catalogue data');
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function load(file, validate) {
  // Share in-flight requests and keep validated responses for later searches.
  if (!catalogue.has(file)) {
    catalogue.set(file, json(file, validate).catch(error => {
      catalogue.delete(file);
      throw error;
    }));
  }
  return catalogue.get(file);
}

let populatedIndex;
async function loadIndex() {
  const index = await load('index.json', validIndex);
  if (populatedIndex !== index) {
    const selected = brand.value;
    brand.options.length = 1;
    for (const { name } of index.brands) brand.append(Object.assign(make('option', name), { value: name }));
    if (index.brands.some(entry => entry.name === selected)) brand.value = selected;
    populatedIndex = index;
  }
  return index;
}

async function recordsFor(entry) {
  const indexRequest = catalogue.get('index.json');
  const requests = entry.files.map(file => load(file, records => Array.isArray(records) && records.length > 0 &&
    records.every(record => validRecord(record, entry.name)) && new Set(records.map(record => record.id)).size === records.length));
  const records = (await Promise.all(requests)).flat();
  if (records.length !== entry.count || new Set(records.map(record => record.id)).size !== records.length) {
    // The index has no per-file counts, so any file in this group could be stale.
    entry.files.forEach((file, i) => {
      if (catalogue.get(file) === requests[i]) catalogue.delete(file);
    });
    if (catalogue.get('index.json') === indexRequest) catalogue.delete('index.json');
    throw new Error('Incomplete catalogue');
  }
  return records;
}

// A number must match a whole reference or maker code, or stop where digits meet letters (126710 finds 126710BLNR, never 1267100).
const digit = char => char >= '0' && char <= '9';
const fits = (token, value) => {
  const full = code(value);
  return [full, full.replace(/^m(?=\d)/, '')].some(id => id === token || (id.startsWith(token) && digit(token.at(-1)) !== digit(id[token.length])));
};
const numberMatch = (token, record) => fits(token, record.reference) || fits(token, record.product_code);
export function search(records, text) {
  const tokens = words(text);
  if (!tokens.length) return [];
  const whole = code(text);
  return records.filter(record => {
    if (/\d/.test(whole) && numberMatch(whole, record)) return true;
    const vocabulary = words([record.collection, record.model, record.dial, record.bezel, record.bracelet, record.metal].join(' '));
    return tokens.every(token => /\d/.test(token) ? numberMatch(token, record) || vocabulary.includes(token)
      : vocabulary.some(word => word.startsWith(token)));
  });
}

function card(record) {
  const li = make('li', undefined, 'find-card');
  li.append(make('h2', titleOf(record)));
  const facts = make('dl');
  for (const [label, value] of [['Collection', record.collection], ['Model', record.model], ['Reference number', record.reference],
    ['Maker code', record.product_code], ['Dial', record.dial], ['Bezel', record.bezel], ['Bracelet', record.bracelet],
    ['Case size', record.case_size_mm && record.case_size_mm + ' mm'], ['Case material', record.metal]]) {
    if (value) facts.append(make('dt', label), make('dd', String(value)));
  }
  const source = make('p', 'Checked against the ' + record.maker + ' website on ' + date(record.checked_on) + '. ', 'hint');
  const link = make('a', 'See it on the ' + record.maker + ' website');
  link.href = record.source_url;
  link.rel = 'noopener noreferrer';
  source.append(link);
  const item = { catalogue_id: record.id, brand: record.maker, model: record.model || record.collection, reference: record.reference, era: 'modern', source: 'catalogue' };
  const add = button('Add to My Collection', event => use('addPanel', li, item, event.currentTarget));
  const view = button('In My Collection ✓ (View)', () => use('showCollection'));
  const again = button('Add another', event => use('addPanel', li, item, event.currentTarget), 'quiet');
  const report = make('a', 'Report an Error', 'find-report');
  report.href = REPORT;
  const actions = make('div', undefined, 'vault-actions');
  actions.append(add, view, again);
  li.append(facts, source, actions, report);
  cards.set(item.catalogue_id, { add, view, again });
  return li;
}

function notFound(text) {
  status.textContent = NOT_FOUND;
  const li = make('li', undefined, 'find-card');
  li.append(button('Add it by hand', event => use('manualPanel', undefined, undefined, { brand: brand.value, model: text.trim() }, false, event.currentTarget), 'primary'));
  cards.clear();
  results.replaceChildren(li);
}

let activeSearch;
let submitted = false;

async function run(event) {
  event.preventDefault();
  const selection = { maker: brand.value, text: query.value };
  if (activeSearch?.maker === selection.maker && activeSearch.text === selection.text) return;
  submitted = true;
  brand.removeAttribute('aria-invalid');
  query.removeAttribute('aria-invalid');
  activeSearch = selection;
  cards.clear();
  results.replaceChildren();
  status.textContent = 'Searching…';

  const isCurrent = () => activeSearch === selection && brand.value === selection.maker && query.value === selection.text;
  try {
    const index = await loadIndex();
    if (!isCurrent()) return;
    const entry = index.brands.find(item => item.name === selection.maker);
    if (!entry || !selection.text.trim()) {
      const field = entry ? query : brand;
      status.textContent = entry ? 'Type a model name or number, then press Search.' : 'Choose a brand first.';
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return;
    }
    const records = await recordsFor(entry);
    if (!isCurrent()) return;
    const found = search(records, selection.text);
    if (!found.length) return notFound(selection.text);
    status.textContent = found.length === 1 ? 'We found 1 watch.' : 'We found ' + found.length + ' watches.';
    results.replaceChildren(...found.slice(0, 50).map(card));
    collectionChanged();
    if (found.length > 50) results.append(make('li', 'Showing the first 50. Type more of the name or number to narrow it down.', 'hint'));
  } catch {
    if (isCurrent()) status.textContent = LOAD_FAILED;
  } finally {
    if (activeSearch === selection) activeSearch = undefined;
  }
}

function start() {
  [brand, query, status, results] = ['brand', 'query', 'status', 'results'].map(byId);
  byId('search').addEventListener('submit', run);
  const invalidateSearch = event => {
    const wasInvalid = event.currentTarget.hasAttribute('aria-invalid');
    event.currentTarget.removeAttribute('aria-invalid');
    if (!activeSearch && !wasInvalid) return;
    activeSearch = undefined;
    status.textContent = '';
  };
  brand.addEventListener('change', invalidateSearch);
  query.addEventListener('input', invalidateSearch);
  loadIndex().catch(() => {
    if (!submitted) status.textContent = LOAD_FAILED;
  });
  byId('mine').onclick = () => use('showCollection');
  byId('by-hand').onclick = event => use('manualPanel', undefined, undefined, { brand: brand.value }, false, event.currentTarget);
  collectionChanged();
  document.addEventListener('collectionchange', () => {
    collectionChanged();
    if (!byId('vault').hidden) use('refreshCollection');
  });
  window.addEventListener('storage', event => {
    if (!ownsKey(event.key)) return;
    collectionChanged();
    if (!byId('vault').hidden) use('refreshCollection');
  });
}

function collectionChanged() {
  let state;
  try { state = store.load(); } catch {}
  byId('mine').textContent = !state || state.error ? 'My Collection' : 'My Collection (' + state.watches.length + ')';
  for (const [id, { add, view, again }] of cards) {
    const inCollection = state && has(state, id);
    add.hidden = !!inCollection;
    view.hidden = again.hidden = !inCollection;
  }
}
if (typeof document !== 'undefined' && byId('search')) start();
