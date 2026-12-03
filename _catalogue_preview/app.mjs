import { findWatches, normalize, placeholderFor, titleFor, visiblePrice } from './model.mjs';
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
let selectedRelease;
let manifestRequest;
let searchSequence = 0;

async function manifest() {
  manifestRequest ??= fetch('manifest.json', { credentials: 'omit' }).then(response => {
    if (!response.ok) throw new Error('Manifest unavailable');
    return response.json();
  }).catch(error => { manifestRequest = undefined; throw error; });
  return manifestRequest;
}

async function readPayload(release, key) {
  if (release.schema_version !== SCHEMA_VERSION) throw new Error('Unsupported schema');
  const file = release.files[key];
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

async function getIndex() {
  const info = await manifest();
  if (info.publication !== 'local_sample') throw new Error('Preview unavailable');
  byId('rollback').hidden = info.previous?.schema_version !== SCHEMA_VERSION;
  const release = selectedRelease ?? info;
  return { index: await readPayload(release, 'index.json'), policy: info.policy, release };
}

function button(label, action, type = 'button') {
  const control = make('button', label);
  control.type = type;
  if (action) control.addEventListener('click', action);
  return control;
}

function resultCard(record, alias, release, choose, heading = 'h3') {
  const title = titleFor(record);
  const card = make('li');
  const placeholder = make('div', placeholderFor(record));
  placeholder.className = 'placeholder';
  placeholder.setAttribute('role', 'img');
  placeholder.setAttribute('aria-label', placeholderFor(record));
  card.append(make(heading, title), placeholder);
  if (alias) card.append(make('p', 'Matched your search for ' + alias + '.'));
  if (record.historical) card.append(make('p', 'Historical reference evidence'));
  const price = visiblePrice(record.price, record.id, new Date().toISOString().slice(0, 10), previewPolicy.priceDisplay);
  if (price) {
    const amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: price.currency }).format(price.amount_minor / 100);
    card.append(make('p', price.label + ' ' + amount + '. Checked on ' + price.checked_on + '.'));
  }
  if (choose) {
    card.append(button('Choose ' + title, () => choose(record)));
    return card;
  }
  const details = make('div');
  details.className = 'detail';
  details.hidden = true;
  const control = button('View sources for ' + title, async () => {
    if (!details.hidden) {
      details.hidden = true;
      control.setAttribute('aria-expanded', 'false');
      return;
    }
    details.hidden = false;
    details.textContent = 'Loading sources.';
    control.setAttribute('aria-expanded', 'true');
    control.disabled = true;
    try {
      const shard = await readPayload(release, record.shard + '.json');
      const links = shard[record.id]?.sources ?? [];
      details.replaceChildren(...links.filter(source => /^https:\/\//.test(source.url)).map(source => {
        const link = make('a', 'View source for ' + title + ' at ' + source.publisher);
        link.href = source.url;
        link.rel = 'noreferrer';
        return link;
      }));
      if (!details.childNodes.length) details.textContent = 'Source details are not available.';
    } catch {
      details.textContent = 'Source details are not available.';
    } finally {
      control.disabled = false;
    }
  });
  control.setAttribute('aria-expanded', 'false');
  card.append(control, details);
  return card;
}

function countMessage(result) {
  if (result.mode === 'ambiguous') return 'Enter a more specific reference or collector nickname.';
  if (result.mode === 'suggestions') return 'No exact matches. Here are possible leads.';
  return result.records.length + (result.records.length === 1 ? ' watch found.' : ' watches found.');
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
  return articles.length;
}

async function search() {
  const sequence = ++searchSequence;
  const query = byId('query').value;
  const brand = byId('brand').value;
  byId('status').textContent = 'Looking up watches.';
  try {
    const { index, policy, release } = await getIndex();
    if (sequence !== searchSequence) return;
    const result = findWatches(index, brand, query, policy);
    byId('results').replaceChildren(...result.records.map(record => resultCard(record, result.alias, release)));
    const articles = displayArticles(index, result, query);
    byId('status').textContent = countMessage(result) + (articles ? ' ' + articles + (articles === 1 ? ' article found.' : ' articles found.') : '');
  } catch {
    if (sequence !== searchSequence) return;
    byId('results').replaceChildren();
    byId('journal').hidden = true;
    byId('status').textContent = 'This catalogue version is unavailable. You can still add a sample manually.';
  }
}

byId('search').addEventListener('submit', event => { event.preventDefault(); search(); });
byId('clear').addEventListener('click', () => {
  searchSequence++;
  byId('search').reset();
  byId('results').replaceChildren();
  byId('journal').hidden = true;
  byId('status').textContent = 'Search cleared.';
  byId('query').focus();
});
byId('rollback').addEventListener('click', async () => {
  try {
    selectedRelease = (await manifest()).previous;
    await search();
  } catch {
    byId('status').textContent = 'The previous sample is unavailable.';
  }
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
      const { index, policy, release } = await getIndex();
      if (token !== flowSequence || active !== attempt) return;
      const result = findWatches(index, draft.maker, draft.query, policy);
      const eligible = result.mode === 'exact' || result.mode === 'choices';
      results.replaceChildren(...result.records.map(record => resultCard(record, result.alias, release, eligible ? match => {
        selection = match;
        draft.reference = match.reference_number;
        openEdit();
      } : null, 'h4')));
      flowStatus.textContent = countMessage(result);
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
