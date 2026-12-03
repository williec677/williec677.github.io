import {
  CHOICE_PAGE_SIZE, matchOpen, modelLabel, nicknameNote, normalize, nextSelection, openEntries, placeholderFor,
  searchWatches, selectionCount, suggestWatches, titleFor, WATCH_MESSAGES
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
const mine = byId('mine');
const vaultHost = byId('vault');
// My Collection code loads only when it is used. It never sends collection data anywhere.
const vault = () => import('./collection.mjs');
const brandNames = () => [...brand.options].slice(1).map(option => option.value);
const keep = (host, item) => vault().then(module => module.addPanel(host, item));
try { mine.textContent = 'My Collection (' + (JSON.parse(localStorage.getItem('mrtictoctalk:my-collection'))?.watches?.length ?? 0) + ')'; } catch {}
mine.onclick = () => vault().then(module => module.showCollection(vaultHost, brandNames()));
byId('by-hand').onclick = () => vault().then(module => module.manualPanel(vaultHost, brandNames(), { brand: brand.value }));
const owned = record => ({ catalogue_id: record.id, brand: record.maker, model: modelLabel(record),
  reference: record.reference_number, era: record.historical ? 'vintage' : 'unknown', source: 'catalogue' });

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
  if (info.files['open_directory.json']) directory = await readPayload(info, 'open_directory.json').catch(() => []);
  const names = new Set([...info.brands.map(item => item.name), ...directory.map(([name]) => name)]);
  brand.append(...[...names].sort((a, b) => a.localeCompare(b, 'en')).map(name => make('option', name)));
  return true;
}).catch(() => false);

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

function resultCard(record, alias, detail) {
  const title = titleFor(record);
  const card = make('li');
  const placeholder = make('div', 'MrTicTocTalk');
  placeholder.className = 'placeholder';
  placeholder.setAttribute('role', 'img');
  placeholder.setAttribute('aria-label', placeholderFor(record));
  card.append(make('h3', title));
  if (record.distinguishing_feature) card.append(make('p', record.distinguishing_feature));
  if (alias) card.append(make('p', nicknameNote(alias)));
  if (record.historical) card.append(make('p', 'Older model, no longer sold'));
  if (record.evidence) card.append(make('p', record.evidence));
  card.append(placeholder, button('Add to My Collection', () => keep(card, owned(record))));
  if (detail?.maker_read) {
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
  const maker = brand.value;
  if (!maker || !text.trim()) return;
  try {
    if (!await brandsReady || sequence !== suggestionSequence) return;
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
}

const back = byId('back');
let trail = [];

function announce(message, count, first) {
  const announcement = make('span', first ? ' First result ' + first + '.' : '');
  announcement.className = 'sr-only';
  status.replaceChildren();
  if (message) status.append(make('span', message + ' '));
  status.append(make('span', count), announcement);
}

function choiceCard(group, action) {
  const card = make('li');
  card.append(make('h3', group.label));
  card.append(button('Choose ' + group.label, action));
  return card;
}

function setBack(result, release, index, text, sequence) {
  back.hidden = !trail.length;
  back.onclick = trail.length ? event => {
    event.preventDefault();
    const previous = trail.pop();
    renderMatches(previous, release, index, text, sequence);
  } : null;
}

function paintChoices(result, fork, release, index, text, sequence, visible) {
  if (sequence !== searchSequence) return;
  const shown = Math.min(visible, fork.groups.length);
  results.replaceChildren(...fork.groups.slice(0, shown).map(group => choiceCard(group, () => {
    trail.push(result);
    renderMatches({
      ...result,
      records: group.records,
      mode: group.records.length > 1 ? result.mode : 'exact',
      total: group.records.length
    }, release, index, text, sequence);
  })));
  const unsure = make('li');
  const first = result.records[0];
  unsure.append(make('p', 'Not sure which one?'), button('Not sure, save what I know', () => keep(unsure, {
    brand: first.maker, model: fork.step === 'model' ? text.trim() : modelLabel(first),
    reference: fork.step === 'configuration' ? first.reference_number : '', source: 'manual'
  })));
  if (shown < fork.groups.length) {
    const more = make('li');
    more.append(button('Show more', () => {
      paintChoices(result, fork, release, index, text, sequence, shown + CHOICE_PAGE_SIZE);
    }));
    results.append(more);
  }
  results.append(unsure);
  displayArticles(index, result, text);
  const count = selectionCount(fork.step, result.records.length, fork.groups.length)
    + (shown < fork.groups.length ? ' Showing ' + shown + '.' : '');
  announce(WATCH_MESSAGES[fork.step] ?? WATCH_MESSAGES.choices, count, fork.groups[0]?.label);
}

async function renderMatches(result, release, index, text, sequence) {
  if (sequence !== searchSequence) return;
  setBack(result, release, index, text, sequence);
  const fork = nextSelection(result.records);
  if (result.records.length > 1 && fork.step !== 'result') {
    paintChoices(result, fork, release, index, text, sequence, CHOICE_PAGE_SIZE);
    return;
  }
  const names = [...new Set(result.records.flatMap(record => record.shard ? [record.shard] : []))];
  const shards = await Promise.all(names.map(async name => [name, await readPayload(release, name + '.json')]));
  if (sequence !== searchSequence) return;
  const details = new Map(shards);
  const items = result.records.map(record => resultCard(record, result.alias, details.get(record.shard)?.[record.id]));
  results.replaceChildren(...items);
  displayArticles(index, result, text);
  if (!items.length) {
    status.textContent = WATCH_MESSAGES.none;
    const hand = make('li');
    hand.append(button('Add it by hand', () => vault().then(module =>
      module.manualPanel(vaultHost, brandNames(), { brand: brand.value, model: text.trim() }))));
    results.append(hand);
  }
  else announce('', selectionCount('result', result.records.length), items[0] ? titleFor(result.records[0]) : '');
}

function clearTrail() {
  trail = [];
  back.hidden = true;
  back.onclick = null;
}

async function search() {
  const sequence = ++searchSequence;
  closeSuggestions();
  clearResults();
  clearTrail();
  const text = query.value;
  const maker = brand.value;
  const selection = chosen;
  status.textContent = 'Looking up watches.';
  try {
    const ready = await brandsReady;
    if (sequence !== searchSequence) return;
    if (!ready) throw new Error('Preview unavailable');
    if (!maker) {
      status.textContent = 'Please pick a brand.';
      brand.focus();
      return;
    }
    startOver.hidden = !previewPolicy.proposedStartOver;
    const { index, release } = await getIndex(maker);
    let result = searchWatches(index, maker, text, selection, previewPolicy);
    if (selection?.record.evidence && selection.record.maker === maker) {
      result = { records: [selection.record], mode: 'exact' };
    } else if (text.trim() && !['exact', 'choices'].includes(result.mode)) {
      const open = matchOpen(await getOpen(maker), text);
      if (open.mode !== 'none') {
        if (open.mode === 'browse' && result.mode === 'browse') {
          const seen = new Set(result.records.map(record => record.id));
          const records = result.records.concat(open.records.filter(record => !seen.has(record.id)));
          result = { ...open, records, total: records.length };
        } else result = open;
      }
    }
    await renderMatches(result, release, index, text, sequence);
  } catch {
    if (sequence !== searchSequence) return;
    status.textContent = 'This catalogue version is unavailable.';
  }
}

byId('search').addEventListener('submit', event => { event.preventDefault(); search(); });
startOver.addEventListener('click', event => {
  event.preventDefault();
  searchSequence++;
  chosen = undefined;
  byId('search').reset();
  clearResults();
  clearTrail();
  closeSuggestions();
  startOver.hidden = true;
  brand.focus();
});
