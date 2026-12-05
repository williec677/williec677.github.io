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
  const normalize = value => String(value ?? '').toLowerCase().normalize('NFD')
    .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
  // The published SRPD buyer's guide documents 5KX as the SRPD family nickname.
  const nicknames = new Map([
    ['retail-seiko-srpd51', '5kx'],
    ['editorial-seiko-5-sports-srpd', '5kx']
  ]);
  const groups = [...document.querySelectorAll('[data-market-group]')];
  const records = [...document.querySelectorAll('details.data-record')].map(node => {
    const record = catalog.get(node.dataset.recordId);
    const reference = normalize(record.reference).replaceAll(' ', '');
    const index = normalize([
      record.brand, record.model, record.reference, reference, record.category,
      nicknames.get(record.id), node.textContent
    ].join(' '));
    return {node, record, index, year: node.dataset.year};
  });
  const filters = {};
  for (const key of ['brand', 'category', 'price', 'type', 'year', 'sort']) {
    filters[key] = form.querySelector('#market-' + key);
  }
  const search = document.getElementById('market-search');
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
  options('brand', available('brand').map(value => [value, value]));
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
    const query = normalize(search.value);
    const terms = query.split(/\s+/).filter(Boolean);
    const band = bands.find(entry => entry[0] === filters.price.value);
    let count = 0;
    for (const {node, record, year, index} of records) {
      const visible = terms.every(term => index.includes(term)) &&
        (!filters.type.value || record.filterType === filters.type.value) &&
        (!filters.brand.value || record.brand === filters.brand.value) &&
        (!filters.year.value || year === filters.year.value) &&
        (!filters.category.value || record.category === filters.category.value) &&
        (!band || inBand(record.price, band));
      node.hidden = !visible;
      if (visible) count++;
    }
    const filtering = query || ['type','brand','year','category','price'].some(key => filters[key].value);
    for (const group of groups) {
      group.hidden = Boolean(filtering && !group.querySelector('details.data-record:not([hidden])'));
    }
    document.getElementById('market-count').textContent = count + (count === 1 ? ' verified record' : ' verified records');
    document.getElementById('market-empty').hidden = count > 0;
    return count;
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    apply();
  });
  let searchTimer;
  let measuredQuery = '';
  search.addEventListener('input', () => {
    const count = apply();
    clearTimeout(searchTimer);
    const query = normalize(search.value);
    if (measuredQuery === query) return;
    searchTimer = setTimeout(() => {
      measuredQuery = query;
      if (query) announce('market_search', {search_category: 'market_directory', results_count: count});
    }, 300);
  });
  form.addEventListener('change', event => {
    const select = event.target;
    if (select.tagName !== 'SELECT') return;
    if (select === filters.sort) sortGroups();
    const count = apply();
    announce('market_filter', {filter_type: select.id.slice(7), filter_value: select.value || 'all', results_count: count});
  });
  form.addEventListener('reset', event => {
    event.preventDefault();
    search.value = measuredQuery = '';
    clearTimeout(searchTimer);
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
  window.CollectorCharts.market(document.getElementById('market-history'), data, (reference, observationCount) => {
    announce('market_chart_interaction', {reference, observation_count: observationCount});
  });
  announce('market_intelligence_view', {page_type: 'market_intelligence'});
})();
