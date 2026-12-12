import { loadIndex, recordsFor } from '../../watch-search/catalogue.js';
import { button, collectionActions, link, make } from '../../watch-search/collection-actions.js';
import { display, familyPath, slug } from '../../watch-search/lookup.js';

const main = document.querySelector('main[data-maker]');
const { maker, family, reference } = main.dataset;
const list = main.querySelector('[data-watch-list]');
const variants = main.querySelector('[data-watch-variants]');
const status = main.querySelector('[data-watch-status]');
const REPORT_URL = '/privacy/#changes-and-contact';
const compare = new Intl.Collator('en', { numeric: true }).compare;

function makerLink(record) {
  return link('See it on the ' + record.maker + ' website', record.source_url);
}

function checked(record) {
  const date = make('time', record.checked_on);
  date.dateTime = record.checked_on;
  const line = make('p', 'Checked ');
  line.append(date);
  return line;
}

function modelRow(record) {
  const path = familyPath(maker, family) + slug(record.reference) + '/';
  const row = make('li', undefined, 'directory-row');
  const about = make('div', undefined, 'watch-browse-links');
  about.append(link(record.reference, path), make('p', [
    display(record.dial), record.case_size_mm && record.case_size_mm + ' mm', display(record.metal)
  ].filter(Boolean).join(' · ')), checked(record), makerLink(record));
  row.append(about, collectionActions(row, record, { short: true }));
  return row;
}

function variantCard(record) {
  const card = make('article', undefined, 'directory-spec');
  card.id = record.id;
  const facts = make('dl');
  facts.setAttribute('aria-label', 'Watch specifications');
  for (const [label, value] of [['Reference', record.reference], ['Model', record.model], ['Dial', record.dial],
    ['Bezel', record.bezel], ['Bracelet', record.bracelet], ['Size', record.case_size_mm && record.case_size_mm + ' mm'],
    ['Material', record.metal]]) {
    if (!value) continue;
    const line = make('div');
    line.append(make('dt', label), make('dd', display(value)));
    facts.append(line);
  }
  const links = make('div', undefined, 'watch-browse-links');
  links.append(makerLink(record), link('Report an Error', REPORT_URL));
  card.append(make('h3', record.product_code), facts, checked(record), links, collectionActions(card, record));
  return card;
}

function scrollToVariant() {
  if (!location.hash) return;
  document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

const first = main.querySelector('[data-watch-id]');
if (first) {
  const record = { id: first.dataset.watchId, model: first.dataset.watchModel, maker, collection: family, reference };
  first.querySelector('[data-watch-add]').append(collectionActions(first, record));
}

async function populate() {
  status.textContent = 'Loading watches…';
  try {
    const index = await loadIndex();
    const entry = index.brands.find(brand => brand.name === maker);
    if (!entry) throw new Error('Missing brand');
    const records = (await recordsFor(entry)).filter(record => record.collection === family);
    if (list) {
      const ordered = records.sort((a, b) => compare(a.reference, b.reference) || compare(a.product_code, b.product_code));
      list.replaceChildren(...ordered.map(modelRow));
    } else {
      const otherVersions = records.filter(record => record.reference === reference && record.id !== first.dataset.watchId);
      otherVersions.sort((a, b) => compare(a.product_code, b.product_code));
      variants.replaceChildren(...otherVersions.map(variantCard));
      scrollToVariant();
    }
    status.textContent = '';
  } catch {
    status.replaceChildren('Watches could not load. ', button('Try again', populate, 'watch-chip'));
  }
}

if (list || variants) populate();
