// vault-app-file-version:54
import { make } from '../watch-search/collection-actions.js';
import { exactRecord } from '../watch-search/photos.js';
function fastExactRecord(watch, catalogue) {
  if (!catalogue?.records || !watch?.catalogue_id) return exactRecord(watch, catalogue);
  const records = catalogue.records;
  if (!records.__byId) {
    Object.defineProperty(records, '__byId', { value: new Map(records.map(record => [record.id, record])), configurable: true });
  }
  const record = records.__byId.get(watch.catalogue_id);
  return exactRecord(watch, { records: record ? [record] : [] });
}


// Keep catalogue identity and stored values intact. Only format display text.
export const caption = value => String(value ?? '').replace(/\s+[-–—]+\s+/g, ' · ');

const materials = ['Steel', 'Gold', 'Titanium', 'Platinum', 'Ceramic', 'Bronze', 'Carbon', 'Silver', 'Aluminium', 'Brass'];
const colours = ['Black', 'Blue', 'Green', 'White', 'Silver', 'Grey', 'Brown', 'Champagne', 'Pink', 'Red',
  'Orange', 'Yellow', 'Purple', 'Beige', 'Salmon', 'Turquoise', 'Pearl', 'Skeleton'];

function tags(value, choices) {
  if (!value) return [];
  const text = value.toLowerCase().replace(/gray/g, 'grey').replace(/aluminum/g, 'aluminium');
  const hits = choices.filter(choice => text.includes(choice.toLowerCase()));
  return hits.length ? hits : ['Other'];
}

export function setupFilters(root, reset, records, change) {
  const options = [
    ['Brand', r => [r.maker]],
    ['Metal', r => tags(r.metal, materials)],
    ['Dial', r => tags(r.dial, colours)],
    ['Case size', r => r.case_size_mm ? [r.case_size_mm + ' mm'] : []]
  ];
  const fields = options.map(([label, values]) => {
    const select = make('select');
    select.setAttribute('aria-label', label);
    const choices = new Set(records.flatMap(values));
    select.add(new Option(label, ''));
    for (const value of [...choices].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
      select.add(new Option(caption(value), value));
    }
    root.append(select);
    select.addEventListener('change', update);
    return { select, values };
  });
  let active = [];
  function update() {
    active = fields.filter(({ select }) => select.value);
    for (const { select } of fields) select.classList.toggle('chosen', !!select.value);
    reset.hidden = !active.length;
    change();
  }
  reset.addEventListener('click', () => {
    for (const { select } of fields) select.value = '';
    update();
    fields[0].select.focus();
  });
  return {
    get active() { return active.length > 0; },
    get brand() { return fields[0].select.value; },
    chooseBrand(name) { fields[0].select.value = name; update(); },
    matches: record => active.every(({ select, values }) => values(record).includes(select.value))
  };
}

const completionCache = new WeakMap();
export function completion(catalogue, watches) {
  const cached = completionCache.get(catalogue);
  if (cached && cached.watches === watches) return cached.value;
  const ids = new Set();
  const brands = new Map();
  for (const watch of watches) {
    const record = fastExactRecord(watch, catalogue);
    if (!record || ids.has(record.id)) continue;
    ids.add(record.id);
    brands.set(record.maker, (brands.get(record.maker) || 0) + 1);
  }
  const value = { ids, brands };
  completionCache.set(catalogue, { watches, value });
  return value;
}

export function meter(label, owned, total) {
  const group = make('span', undefined, 'completion');
  const bar = make('progress');
  bar.max = total;
  bar.value = owned;
  bar.setAttribute('aria-label', label);
  const badge = owned === total ? 'Complete' : owned ? 'Collecting' : 'Explore';
  group.append(make('strong', caption(label)), bar,
    make('span', owned + ' of ' + total.toLocaleString('en') + ' · ' + badge, 'tally'));
  return group;
}
