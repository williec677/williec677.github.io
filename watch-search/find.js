import { has, openCollection, ownsKey } from './collection-store.js';

const store = openCollection();
const cards = new Map();

// Find a Watch: searches only records verified against the maker's own website. Nothing typed here is sent anywhere.
const NOT_FOUND = "We haven't verified this watch yet. You can still add it manually to your collection.";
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

let index;
const shards = new Map();
async function json(path) {
  const response = await fetch(path, { credentials: 'omit' });
  if (!response.ok) throw new Error('Not available');
  return response.json();
}
async function recordsFor(name) {
  const entry = index.brands.find(item => item.name === name);
  if (!entry) return [];
  if (!shards.has(name)) shards.set(name, Promise.all(entry.files.map(file => json('data/' + file))).then(parts => parts.flat()));
  return shards.get(name);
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
  const add = button('Add to My Collection', () => use('addPanel', li, item));
  const view = button('In My Collection ✓ (View)', () => use('showCollection'));
  const again = button('Add another', () => use('addPanel', li, item), 'quiet');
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
  li.append(button('Add it by hand', () => use('manualPanel', undefined, undefined, { brand: brand.value, model: text.trim() }), 'primary'));
  cards.clear();
  results.replaceChildren(li);
}

async function run(event) {
  event?.preventDefault();
  const text = query.value;
  if (!brand.value) { status.textContent = 'Choose a brand first.'; brand.focus(); return; }
  if (!text.trim()) { status.textContent = 'Type a model name or number, then press Search.'; query.focus(); return; }
  status.textContent = 'Searching…';
  let found = [];
  try { found = search(await recordsFor(brand.value), text); } catch { status.textContent = 'The watch list could not load. Please try again.'; return; }
  if (!found.length) return notFound(text);
  status.textContent = found.length === 1 ? 'We found 1 watch.' : 'We found ' + found.length + ' watches.';
  cards.clear();
  results.replaceChildren(...found.slice(0, 50).map(card));
  collectionChanged();
  if (found.length > 50) results.append(make('li', 'Showing the first 50. Type more of the name or number to narrow it down.', 'hint'));
}

async function start() {
  [brand, query, status, results] = ['brand', 'query', 'status', 'results'].map(byId);
  try {
    index = await json('data/index.json');
    for (const { name } of index.brands) brand.append(Object.assign(make('option', name), { value: name }));
  } catch { status.textContent = 'The watch list could not load. Please try again.'; }
  byId('search').addEventListener('submit', run);
  byId('mine').onclick = () => use('showCollection');
  byId('by-hand').onclick = () => use('manualPanel', undefined, undefined, { brand: brand.value });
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
