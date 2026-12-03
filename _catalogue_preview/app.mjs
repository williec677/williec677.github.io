import {
  findWatches, matchOpen, nicknameNote, normalize, OPEN_EVIDENCE, openEntries, placeholderFor, searchWatches,
  suggestWatches, titleFor, watchCount, WATCH_MESSAGES
} from './model.mjs';
import { SCHEMA_VERSION, previewPolicy } from './policy.mjs';

const byId = id => document.getElementById(id);
const make = (tag, text) => Object.assign(document.createElement(tag), text === undefined ? {} : { textContent: text });
const cache = new Map();
const pending = [];
let transfers = 0;

function transfer(load) {
  return new Promise((resolve, reject) => {
    const start = () => {
      transfers++;
      load().then(resolve, reject).finally(() => {
        transfers--;
        pending.shift()?.();
      });
    };
    if (transfers < 2) start();
    else pending.push(start);
  });
}
let manifestRequest;
let searchSequence = 0;

async function manifest() {
  manifestRequest ??= fetch('manifest.json', { credentials: 'omit' }).then(response => {
    if (!response.ok) throw new Error('Manifest unavailable');
    return response.json();
  }).catch(error => { manifestRequest = undefined; throw error; });
  return manifestRequest;
}

async function readPayload(release, key, file = release.files[key]) {
  if (release.schema_version !== SCHEMA_VERSION) throw new Error('Unsupported schema');
  if (!file || !/^releases\/[a-z0-9-]+\/[a-z0-9_]+\.json$/.test(file.path)) throw new Error('Catalogue file unavailable');
  if (cache.has(file.sha256)) return cache.get(file.sha256);
  const request = transfer(async () => {
    const response = await fetch(file.path, { credentials: 'omit' });
    if (!response.ok) throw new Error('Catalogue file unavailable');
    const data = await response.arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', data);
    const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    if (file.bytes !== data.byteLength || file.sha256 !== hex) throw new Error('Catalogue file failed validation');
    return JSON.parse(new TextDecoder().decode(data));
  }).catch(error => { cache.delete(file.sha256); throw error; });
  cache.set(file.sha256, request);
  return request;
}

const brand = byId('brand');
const query = byId('query');
const list = byId('suggestions');
const suggestionStatus = byId('suggestion-status');
const status = byId('status');
const results = byId('results');
const startOver = byId('clear');
const manualLink = byId('no-match-manual');

function checkRelease(info) {
  if (info.publication !== 'local_sample' || info.schema_version !== SCHEMA_VERSION) throw new Error('Preview unavailable');
}

async function getIndex(brandName = '') {
  const info = await manifest();
  checkRelease(info);
  const files = brandName ? info.brands.find(item => item.name === brandName)?.indexes ?? []
    : info.all_brands ? ['index.json'] : info.brands.flatMap(item => item.indexes);
  let release = info;
  let parts;
  try {
    parts = await Promise.all(files.map(key => readPayload(release, key)));
  } catch (error) {
    if (!info.previous || info.previous.publication === 'public' || !info.previous.files['index.json']) throw error;
    release = info.previous;
    parts = [await readPayload(release, 'index.json')];
  }
  const index = {
    records: parts.flatMap(part => part.records).filter(record => !brandName || record.maker === brandName)
      .sort((a, b) => titleFor(a).localeCompare(titleFor(b), 'en')),
    aliases: parts.flatMap(part => part.aliases),
    articles: [...new Map(parts.flatMap(part => part.articles).map(article => [article.path, article])).values()]
  };
  return { index, release };
}

let directory = [];
const openCache = new Map();
const brandsReady = manifest().then(async info => {
  checkRelease(info);
  if (info.files['open_directory.json']) directory = await readPayload(info, 'open_directory.json');
  const names = new Set([...info.brands.map(item => item.name), ...directory.map(([name]) => name)]);
  brand.options[0].textContent = info.all_brands ? 'All brands' : 'Choose a brand';
  brand.append(...[...names].sort((a, b) => a.localeCompare(b, 'en')).map(name => make('option', name)));
  return info.all_brands;
}).catch(() => null);

async function getOpen(maker) {
  const slot = directory.findIndex(([name]) => name === maker);
  if (slot < 0) return [];
  if (!openCache.has(maker)) {
    const entries = manifest().then(release => Promise.all(directory[slot][1].map(([bytes, sha256], part) =>
      readPayload(release, '', { bytes, sha256, path: 'releases/' + release.catalog_version + '/open_' +
        slot + '_' + part + '.json' }))))
      .then(parts => parts.flatMap(part => openEntries(maker, part)))
      .catch(error => { openCache.delete(maker); throw error; });
    openCache.set(maker, entries);
  }
  return openCache.get(maker);
}

function button(label, action, type = 'button') {
  const control = make('button', label);
  control.type = type;
  if (action) control.addEventListener('click', action);
  return control;
}

function sourceLink(text, url) {
  const link = make('a', text);
  link.href = url;
  link.rel = 'noreferrer';
  return link;
}

function resultCard(record, alias, detail, choose, heading = 'h3') {
  const title = titleFor(record);
  const card = make('li');
  const placeholder = make('div', 'MrTicTocTalk');
  placeholder.className = 'placeholder';
  placeholder.setAttribute('role', 'img');
  placeholder.setAttribute('aria-label', placeholderFor(record));
  card.append(make(heading, title));
  if (record.distinguishing_feature) card.append(make('p', record.distinguishing_feature));
  if (alias) card.append(make('p', nicknameNote(alias)));
  if (record.historical) card.append(make('p', 'Older model, no longer sold'));
  if (record.evidence === OPEN_EVIDENCE) card.append(make('p', record.evidence));
  card.append(placeholder);
  if (choose) {
    card.append(button('Choose ' + title, () => choose(record)));
  } else if (detail?.maker_read) {
    const { url, read_on } = detail.maker_read;
    const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(read_on));
    card.append(make('p', "Checked against the maker's own page on " + date), sourceLink("View the maker's page", url));
  } else if (detail) {
    card.append(make('p', 'Sources from the original preview.'));
    for (const source of detail.sources.filter(item => item.url?.startsWith('https://'))) {
      card.append(sourceLink('View source at ' + source.publisher, source.url));
    }
  }
  return card;
}

async function cards(result, release) {
  if (result.mode === 'choices') {
    return result.records.map(record => resultCard(record, result.alias, null, () => {
      chooseSuggestion({ record, alias: result.alias });
      query.focus();
      search();
    }));
  }
  const names = [...new Set(result.records.flatMap(record => record.shard ? [record.shard] : []))];
  const shards = await Promise.all(names.map(async name => [name, await readPayload(release, name + '.json')]));
  const details = new Map(shards);
  return result.records.map(record => resultCard(record, result.alias, details.get(record.shard)?.[record.id]));
}

function displayArticles(index, result, query) {
  const terms = normalize(query).split(' ').filter(Boolean);
  const refs = new Set(result.mode === 'suggestions' ? [] : result.records.map(record => record.reference_number));
  const articles = (index.articles ?? []).filter(article => terms.length && (
    article.references.some(ref => refs.has(ref)) ||
    terms.every(term => normalize(article.title).includes(term))
  ));
  byId('journal').hidden = !articles.length;
  byId('articles').replaceChildren(...articles.map(article => {
    const li = make('li');
    const link = make('a', article.title);
    link.href = article.path;
    li.append(link);
    return li;
  }));
}

let suggestions = [];
let active = -1;
let suggestionSequence = 0;
let chosen;

function setActive(index) {
  active = index;
  Array.from(list.children).forEach((row, position) => row.setAttribute('aria-selected', String(position === active)));
  if (active < 0) query.removeAttribute('aria-activedescendant');
  else {
    const row = list.children[active];
    query.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  }
}

function closeSuggestions() {
  suggestionSequence++;
  suggestions = [];
  list.replaceChildren();
  list.hidden = true;
  query.setAttribute('aria-expanded', 'false');
  setActive(-1);
  suggestionStatus.textContent = '';
}

function chooseSuggestion(item) {
  chosen = item;
  query.value = titleFor(item.record);
  closeSuggestions();
  suggestionStatus.textContent = query.value + '. Ready to search.';
}

async function updateSuggestions() {
  closeSuggestions();
  const sequence = suggestionSequence;
  const text = query.value;
  if (!text.trim()) return;
  try {
    const allBrands = await brandsReady;
    if (allBrands === null || (!allBrands && !brand.value) || sequence !== suggestionSequence) return;
    const maker = brand.value;
    const [{ index }, entries] = await Promise.all([getIndex(maker), getOpen(maker)]);
    if (sequence !== suggestionSequence) return;
    suggestions = suggestWatches(index, maker, text, previewPolicy);
    const open = matchOpen(entries, text, 8).records.map(record => ({ record }));
    suggestions = suggestions.concat(open).slice(0, 8);
    for (const [position, item] of suggestions.entries()) {
      const row = make('li');
      row.id = 'suggestion-' + position;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.append(make('span', titleFor(item.record)));
      const note = item.alias ? nicknameNote(item.alias) : item.record.evidence;
      if (note) row.append(make('span', note));
      row.addEventListener('pointerdown', event => event.preventDefault());
      row.addEventListener('click', () => chooseSuggestion(item));
      list.append(row);
    }
    list.hidden = !suggestions.length;
    query.setAttribute('aria-expanded', String(!list.hidden));
    suggestionStatus.textContent = suggestions.length + (suggestions.length === 1 ? ' suggestion.' : ' suggestions.');
  } catch {
    if (sequence === suggestionSequence) closeSuggestions();
  }
}

query.addEventListener('input', () => { chosen = undefined; updateSuggestions(); });
query.addEventListener('blur', closeSuggestions);
brand.addEventListener('change', () => {
  searchSequence++;
  chosen = undefined;
  clearResults();
  closeSuggestions();
});
query.addEventListener('focus', () => getOpen(brand.value).catch(() => {}));
query.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (event.key === 'Escape') { closeSuggestions(); return; }
  if (event.key === 'Enter' && active >= 0) {
    event.preventDefault();
    chooseSuggestion(suggestions[active]);
  } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && suggestions.length) {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = active < 0 ? (step > 0 ? 0 : suggestions.length - 1) : active + step;
    setActive(Math.max(0, Math.min(suggestions.length - 1, next)));
  }
});

function clearResults() {
  status.textContent = '';
  results.replaceChildren();
  byId('articles').replaceChildren();
  byId('journal').hidden = true;
  manualLink.hidden = true;
}

async function search() {
  const sequence = ++searchSequence;
  closeSuggestions();
  clearResults();
  startOver.hidden = !previewPolicy.proposedStartOver;
  const text = query.value;
  const maker = brand.value;
  const selection = chosen;
  if (!maker && !text.trim()) { status.textContent = WATCH_MESSAGES.empty; return; }
  status.textContent = 'Looking up watches.';
  try {
    const allBrands = await brandsReady;
    if (sequence !== searchSequence) return;
    if (allBrands === false && !maker) { status.textContent = 'Please pick a brand.'; return; }
    const { index, release } = await getIndex(maker);
    let result = searchWatches(index, maker, text, selection, previewPolicy);
    if (selection?.record.evidence === OPEN_EVIDENCE && selection.record.maker === maker) {
      result = { records: [selection.record], mode: 'exact' };
    } else if (maker && text.trim() && !['exact', 'choices'].includes(result.mode)) {
      const open = matchOpen(await getOpen(maker), text, 20);
      if (open.mode !== 'none') {
        result = open.mode === 'browse' && result.mode === 'browse'
          ? { ...open, records: result.records.concat(open.records).slice(0, 20), total: open.total + result.records.length }
          : open;
      }
    }
    const items = await cards(result, release);
    if (sequence !== searchSequence) return;
    results.replaceChildren(...items);
    displayArticles(index, result, text);
    manualLink.hidden = Boolean(items.length);
    if (!items.length) status.textContent = WATCH_MESSAGES.none;
    else {
      const count = watchCount(result.total ?? items.length) +
        (result.total > items.length ? ' Showing ' + items.length + '. Try a more specific search.' : '');
      const announcement = make('span', ' First result ' + titleFor(result.records[0]) + '.');
      announcement.className = 'sr-only';
      status.replaceChildren();
      if (result.mode === 'choices') status.append(make('span', WATCH_MESSAGES.choices + ' '));
      status.append(make('span', count), announcement);
    }
  } catch {
    if (sequence !== searchSequence) return;
    manualLink.hidden = false;
    status.textContent = 'This catalogue version is unavailable. You can still add a sample manually.';
  }
}

byId('search').addEventListener('submit', event => { event.preventDefault(); search(); });
startOver.addEventListener('click', event => {
  event.preventDefault();
  searchSequence++;
  chosen = undefined;
  byId('search').reset();
  clearResults();
  closeSuggestions();
  startOver.hidden = true;
  brand.focus();
});
manualLink.addEventListener('click', event => {
  event.preventDefault();
  start('manual');
});

let selection;
let draft;
let lookupStep;
const savedSamples = [];
const initialDraft = () => ({ reference: '', notes: '', amount: '', date: '' });
const flow = byId('flow');
const flowStatus = byId('flow-status');
let flowSequence = 0;

function field(label, type, preset = '') {
  const wrap = make('label', label);
  const control = make(type === 'textarea' ? 'textarea' : 'input');
  if (control.tagName === 'INPUT') control.type = type;
  control.autocomplete = 'off';
  control.maxLength = type === 'textarea' ? 600 : 120;
  control.value = preset;
  wrap.append(control);
  return { wrap, control };
}

function panel(title) {
  flow.replaceChildren();
  const heading = make('h3', title);
  heading.tabIndex = -1;
  flow.append(heading);
  heading.focus();
}

function controls(...items) {
  const row = make('div');
  row.className = 'buttons';
  row.append(...items);
  return row;
}

function cancelFlow() {
  flowSequence++;
  selection = null;
  draft = null;
  flow.replaceChildren();
  flowStatus.textContent = 'Sample entry cancelled.';
  byId('add').focus();
}

function openLookup(vintage) {
  const token = ++flowSequence;
  lookupStep = vintage;
  draft ??= initialDraft();
  panel(vintage ? 'Guided vintage identification' : 'Find a watch to add');
  flowStatus.textContent = '';
  if (vintage) flow.append(make('p', 'Use visible markings or papers with the watch. You can skip any question. Leave the case closed.'));
  const form = make('form');
  const fields = make('div');
  fields.className = 'fields';
  const maker = field('Maker', 'text', draft.maker);
  const query = field(vintage ? 'Visible wording or number' : 'Model name or number', 'text', draft.query);
  const era = field('Approximate era', 'text', draft.era);
  fields.append(maker.wrap, query.wrap);
  if (vintage) fields.append(era.wrap);
  form.append(fields, controls(button('Find matches', null, 'submit'), button('Add manually', () => {
    remember();
    selection = null;
    openEdit();
  }), button('Cancel', cancelFlow)));
  const results = make('ul');
  results.className = 'results';
  results.setAttribute('aria-label', 'Sample matches');
  const manual = button('I am not sure', () => {
    remember();
    selection = null;
    openEdit();
  });
  flow.append(form, results, manual);

  function remember() {
    Object.assign(draft, { maker: maker.control.value, query: query.control.value, era: era.control.value });
  }
  let attempt = 0;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const active = ++attempt;
    remember();
    flowStatus.textContent = 'Looking for sample matches.';
    try {
      const { index } = await getIndex();
      if (token !== flowSequence || active !== attempt) return;
      const result = findWatches(index, draft.maker, draft.query, previewPolicy);
      const eligible = result.mode === 'exact' || result.mode === 'choices';
      results.replaceChildren(...result.records.map(record => resultCard(record, result.alias, null, eligible ? match => {
        selection = match;
        draft.reference = match.reference_number;
        openEdit();
      } : null, 'h4')));
      flowStatus.textContent = result.mode === 'suggestions' ? 'Here are possible leads.' : watchCount(result.records.length);
      if (vintage && result.records.length) flowStatus.textContent += eligible
        ? ' The visible reference or approved nickname matches. Compare the details. A match does not confirm originality.'
        : ' These are possible leads only. Compare the visible details. A match does not confirm originality.';
    } catch {
      if (token === flowSequence && active === attempt) {
        results.replaceChildren();
        flowStatus.textContent = 'Matches are unavailable. You can add a sample manually.';
      }
    }
  });
}

function openEdit() {
  flowSequence++;
  panel('Sample watch details');
  flowStatus.textContent = '';
  if (selection) flow.append(make('p', 'Catalogue match: ' + titleFor(selection)));
  const form = make('form');
  const fields = make('div');
  fields.className = 'fields';
  const reference = field('Reference number, optional', 'text', draft.reference);
  const amount = field('Purchase amount, optional', 'number', draft.amount);
  amount.control.min = '0';
  amount.control.step = '0.01';
  const date = field('Purchase date, optional', 'date', draft.date);
  const notes = field('Private notes, optional', 'textarea', draft.notes);
  fields.append(reference.wrap, amount.wrap, date.wrap, notes.wrap);
  form.append(fields, controls(button('Review sample', null, 'submit'), button('Back', () => {
    remember();
    openLookup(lookupStep);
  }), button('Cancel', cancelFlow)));
  flow.append(form);

  function remember() {
    Object.assign(draft, { reference: reference.control.value.trim(), amount: amount.control.value, date: date.control.value, notes: notes.control.value });
    if (selection && selection.reference_number !== draft.reference) selection = null;
  }
  form.addEventListener('submit', event => { event.preventDefault(); remember(); openReview(); });
}

function showPrivateRecord(record) {
  flow.append(make('p', record.title));
  if (record.notes) flow.append(make('p', record.notes));
  if (record.era) flow.append(make('p', 'Era supplied: ' + record.era));
  if (record.date) flow.append(make('p', 'Date entered: ' + record.date));
  if (record.amount) flow.append(make('p', 'Purchase amount entered: ' + record.amount));
}

function openReview() {
  panel('Review sample entry');
  const title = selection ? titleFor(selection) : (draft.reference ? 'Reference ' + draft.reference : 'Reference not identified');
  const record = { title, reference: draft.reference, notes: draft.notes, era: draft.era, date: draft.date, amount: draft.amount };
  showPrivateRecord(record);
  flow.append(controls(button('Save sample', () => {
    savedSamples.push(record);
    panel('Saved sample entry');
    showPrivateRecord(savedSamples.at(-1));
    flowStatus.textContent = 'Sample saved in this tab.';
    selection = null;
    draft = null;
  }), button('Back', openEdit), button('Cancel', cancelFlow)));
}

function start(mode) {
  selection = null;
  draft = initialDraft();
  lookupStep = mode === 'vintage';
  if (mode === 'manual') openEdit();
  else openLookup(lookupStep);
}
byId('add').addEventListener('click', () => start('lookup'));
byId('vintage').addEventListener('click', () => start('vintage'));
byId('manual').addEventListener('click', () => start('manual'));
