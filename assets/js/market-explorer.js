import { button, make, watchCard } from '../../watch-search/collection-actions.js';
import { indexMarket, normalize, stylesOf, watchCount, words } from '../../watch-search/lookup.js';
import { mountSearch, searchNotes } from '../../watch-search/search-box.js';

(() => {
  'use strict';
  const form = document.getElementById('market-controls');
  if (!form) return;
  const data = JSON.parse(document.getElementById('market-data').textContent);
  const announce = (name, fields) => window.collectorEvent?.(name, fields);
  const typeNames = {retail: 'Official MSRP', listed: 'Listed US price', auction: 'Documented auction results', editorial: 'Editorial research'};
  const typeData = {retail: data.retail, auction: data.auctions, editorial: data.editorial};
  const catalog = new Map();
  for (const [type, rows] of Object.entries(typeData)) {
    for (const row of rows) {
      const filterType = row.price_label === typeNames.listed ? 'listed' : type;
      catalog.set(row.id, {...row, type, filterType});
    }
  }
  const groups = [...document.querySelectorAll('[data-market-group]')];
  const records = [...document.querySelectorAll('details.data-record')].map(node => ({
    node, record: catalog.get(node.dataset.recordId), year: node.dataset.year
  }));
  // Preserve the term documented in the existing Seiko buyer's guide.
  const aliasIds = new Set(['retail-seiko-srpd51', 'editorial-seiko-5-sports-srpd']);
  const findMarket = indexMarket([...catalog.values()].map(row => ({ ...row, searchAlias: aliasIds.has(row.id) ? '5kx' : '' })));
  const filters = {};
  for (const key of ['category', 'price', 'type', 'year', 'sort']) {
    filters[key] = form.querySelector('#market-' + key);
  }
  let current;
  let brand = '';
  const chips = document.querySelector('#market-brands .watch-grid');
  const watchSection = document.getElementById('market-watches');
  const empty = document.getElementById('market-empty');
  const clear = form.querySelector('[type=reset]');
  const box = mountSearch(document.querySelector('[data-watch-search="market"]'), {
    expandBrands: true,
    onResult(value) { current = value; apply(); },
    onSubmit() { watchSection.scrollIntoView({ block: 'nearest' }); }
  });
  const sortText = new Intl.Collator('en', {sensitivity: 'base', numeric: true});
  const dollars = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2});
  const bands = [
    ['under-500', 'Under $500', 0, 500], ['500-1000', '$500 to $1,000', 500, 1000],
    ['1000-2500', '$1,000 to $2,500', 1000, 2500], ['2500-5000', '$2,500 to $5,000', 2500, 5000],
    ['5000-10000', '$5,000 to $10,000', 5000, 10000], ['10000-25000', '$10,000 to $25,000', 10000, 25000],
    ['above-25000', 'Above $25,000', 25000, Infinity]
  ];
  function inBand(price, band) {
    if (!Number.isFinite(price)) return false;
    if (band[0] === 'above-25000') return price > 25000;
    if (band[0] === '10000-25000') return price >= 10000 && price <= 25000;
    return price >= band[2] && price < band[3];
  }
  const available = field => [...new Set(records.map(({record}) => record[field]).filter(Boolean))].sort(sortText.compare);
  function options(key, entries) {
    const select = filters[key];
    for (const [value, label] of entries) select.add(new Option(label, value));
    select.closest('label').hidden = !entries.length;
  }
  options('category', available('category').map(value => [value, value]));
  options('type', Object.entries(typeNames).filter(([key]) => records.some(row => row.record.filterType === key)));
  options('price', bands.filter(band => records.some(row => inBand(row.record.price, band))));
  const years = [...new Set(records.map(row => row.year).filter(Boolean))].sort().reverse();
  options('year', years.map(value => [value, value]));
  document.querySelectorAll('[data-usd]').forEach(node => { node.textContent = dollars.format(Number(node.dataset.usd)); });

  function sortRecords(a, b) {
    if (filters.sort.value === 'verified') {
      const byDate = b.record.verified.localeCompare(a.record.verified);
      if (byDate) return byDate;
    }
    if (filters.sort.value.startsWith('price')) {
      const lowFirst = filters.sort.value === 'price-low';
      const missing = lowFirst ? Infinity : -Infinity;
      const diff = (a.record.price ?? missing) - (b.record.price ?? missing);
      if (diff) return lowFirst ? diff : -diff;
    }
    return sortText.compare(a.record.brand || '', b.record.brand || '') ||
      sortText.compare(a.record.model, b.record.model) || sortText.compare(a.record.id, b.record.id);
  }
  function sortGroups() {
    const sorted = [...records].sort(sortRecords);
    for (const group of groups) {
      const list = group.querySelector('.market-records');
      for (const row of sorted) {
        if (row.record.type === group.dataset.marketGroup) list.append(row.node);
      }
    }
  }
  function apply() {
    const query = current?.text ?? '';
    // A maker in the market records can be absent from the watch catalogue.
    // Prefer the typed terms before trying a catalogue spelling correction.
    const typed = query ? findMarket(words(query)) : [];
    const hits = !typed.length && current?.result.corrections.length ? findMarket(current.result.terms) : typed;
    const hitIds = new Set(hits.map(record => record.id));
    const band = bands.find(entry => entry[0] === filters.price.value);
    const brandCounts = new Map();
    const addBrand = name => { if (name) brandCounts.set(name, (brandCounts.get(name) ?? 0) + 1); };
    let count = 0;
    for (const {node, record, year} of records) {
      const eligible = (!query || hitIds.has(record.id)) &&
        (!filters.type.value || record.filterType === filters.type.value) &&
        (!filters.year.value || year === filters.year.value) &&
        (!filters.category.value || record.category === filters.category.value) &&
        (!band || inBand(record.price, band));
      if (eligible) addBrand(record.brand);
      const visible = eligible && (!brand || record.brand === brand);
      node.hidden = !visible;
      if (visible) count++;
    }
    const filtering = Boolean(brand || ['type', 'year', 'category', 'price'].some(key => filters[key].value));
    for (const group of groups) group.hidden = Boolean((query || filtering) && !group.querySelector('details.data-record:not([hidden])'));

    const catalogueHits = (current?.result.watches ?? []).filter(record => !filters.category.value ||
      stylesOf(record, current.data.styles).some(style => normalize(style) === normalize(filters.category.value)));
    for (const record of catalogueHits) addBrand(record.maker);
    const watches = catalogueHits.filter(record => !brand || record.maker === brand);
    const brandChoices = [...brandCounts].sort(([a], [b]) => sortText.compare(a, b));
    const focused = document.activeElement?.dataset.marketBrand;
    const toggles = [['', [...brandCounts.values()].reduce((a, b) => a + b, 0)], ...brandChoices].filter(([, total]) => total);
    chips.replaceChildren(...toggles.map(([name, total]) => {
      const chip = button((name || 'All') + ' (' + total + ')', () => { brand = name; apply(); }, 'watch-chip');
      chip.dataset.marketBrand = name;
      chip.setAttribute('aria-pressed', String(brand === name));
      return chip;
    }));
    if (focused !== undefined) [...chips.children].find(chip => chip.dataset.marketBrand === focused)?.focus();
    clear.hidden = !filtering;
    watchSection.hidden = !watches.length;
    const list = watchSection.querySelector('ul');
    watchSection.querySelector('[data-market-more]')?.remove();
    let offset = 12;
    const cards = records => records.map(record => watchCard(record, { nickname: current.result.nickname }));
    list.replaceChildren(...cards(watches.slice(0, offset)));
    if (watches.length > offset) {
      const more = button('Show more watches', () => {
        list.append(...cards(watches.slice(offset, offset + 12)));
        offset += 12;
        if (offset >= watches.length) more.hidden = true;
      }, 'watch-chip');
      more.dataset.marketMore = '';
      watchSection.append(more);
    }
    document.getElementById('market-count').textContent =
      (query ? watchCount(watches.length) + ' and ' : '') + count + (count === 1 ? ' verified record' : ' verified records');
    empty.replaceChildren();
    if (current) empty.append(searchNotes(current.api, current.result, query, current.data.index.brands, {
      correct: () => box.run({ autocorrect: false, suggest: false }), empty: !count && !watches.length && !filtering
    }));
    if (filtering && !count && !watches.length) empty.append(make('p', 'No records match these filters.'));
    empty.hidden = !empty.childNodes.length;
    return count;
  }

  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('change', event => {
    const select = event.target;
    if (select.tagName !== 'SELECT') return;
    if (select === filters.sort) sortGroups();
    const count = apply();
    announce('market_filter', {filter_type: select.id.slice(7), filter_value: select.value || 'all', results_count: count});
  });
  form.addEventListener('reset', event => {
    event.preventDefault();
    brand = '';
    for (const [key, select] of Object.entries(filters)) select.value = key === 'sort' ? 'brand' : '';
    sortGroups();
    announce('market_filter', {filter_type: 'reset', filter_value: 'all', results_count: apply()});
  });

  document.getElementById('research').addEventListener('toggle', event => {
    const card = event.target;
    if (!card.matches('details.data-record') || !card.open) return;
    const row = catalog.get(card.dataset.recordId);
    announce('market_record_view', {record_id: row.id, brand: row.brand || 'Multiple brands', reference: row.reference || 'unspecified', data_type: row.type});
  }, true);
  document.getElementById('main').addEventListener('click', event => {
    const link = event.target.closest('a[data-market-source]');
    if (!link || !catalog.has(link.dataset.marketSource)) return;
    announce('market_source_click', {record_id: link.dataset.marketSource, source_type: link.dataset.sourceType, source_domain: link.hostname});
  });

  function hideUnavailableImage(image) {
    const container = image.closest('.market-hero-photo, .market-details figure, #market-perspectives .card-media');
    if (!container) return;
    container.hidden = true;
    if (container.nextElementSibling?.matches('.card-credit')) {
      container.nextElementSibling.hidden = true;
    }
  }
  const main = document.getElementById('main');
  main.addEventListener('error', event => {
    if (event.target instanceof HTMLImageElement) hideUnavailableImage(event.target);
  }, true);
  for (const image of main.querySelectorAll('img')) {
    if (image.complete && !image.naturalWidth) hideUnavailableImage(image);
  }

  const disclosure = document.getElementById('market-filters');
  const wideScreen = window.matchMedia('(min-width: 48rem)');
  const fitFilters = () => { disclosure.open = wideScreen.matches; };
  fitFilters();
  wideScreen.addEventListener('change', fitFilters);
  sortGroups();
  apply();
  form.hidden = false;
  if (location.hash) {
    const target = document.getElementById(location.hash.slice(1));
    if (target?.matches('details.data-record')) { target.open = true; target.scrollIntoView(); }
  }
  window.CollectorCharts.market(document.getElementById('market-history'), data, (reference, observationCount) => {
    announce('market_chart_interaction', {reference, observation_count: observationCount});
  });
  announce('market_intelligence_view', {page_type: 'market_intelligence'});
})();
