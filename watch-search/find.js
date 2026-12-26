import { brandPath, createLookup, display, families, indexMarket, materialOf, stylesOf, titleOf, watchCount, words } from './lookup.js';
import { loadIndex } from './catalogue.js';
import { button, link, make, watchCard } from './collection-actions.js';
import { watchPhoto } from './photos.js';
import { directoryPath, initialQuery, mountSearch, queryPath, searchCatalogue, searchNotes } from './search-box.js';
import { ownsKey } from './collection-store.js';

export { titleOf } from './lookup.js';
export { validIndex, validRecord } from './catalogue.js';
const indexes = new WeakMap();
export function search(records, text) {
  if (!indexes.has(records)) indexes.set(records, createLookup(records));
  return indexes.get(records).query(text).watches;
}

const use = (name, ...args) => import('./collection.js').then(module => module[name](...args));
const byId = id => document.getElementById(id);
const styleNames = async () => {
  const response = await fetch(new URL('./lookup/styles.json', import.meta.url), { credentials: 'omit' });
  if (!response.ok) throw new Error('Style list could not load');
  return Object.keys(await response.json());
};

function start() {
  const host = byId('results');
  const browse = byId('watch-browse');
  const status = byId('status');
  const notes = byId('watch-notes');
  const filterHost = byId('watch-filters');
  let current, selected = {}, brands = [];
  let isStyle = false;
  let findMarket;
  let moreOpen = false;
  const manual = text => use('manualPanel', undefined, brands, { model: text || '' });

  const facets = [
    ['brand', 'Brand', record => [record.maker]],
    ['style', 'Style', record => stylesOf(record, current.data.styles)],
    ['size', 'Case size', record => record.case_size_mm ? [record.case_size_mm + ' mm'] : []],
    ['material', 'Material', record => [materialOf(record)]]
  ];
  const clearFilters = () => { selected = {}; render(); };
  function filter(records, except) {
    return records.filter(record => facets.every(([key, , values]) =>
      key === except || !selected[key] || values(record).includes(selected[key])));
  }

  function renderFilters(records, collapseBrands) {
    filterHost.hidden = !records.length;
    const rows = facets.map(([key, label, values]) => {
      if (collapseBrands && key !== 'style') return;
      const pool = filter(records, key);
      const totals = new Map();
      for (const record of pool) for (const value of values(record)) totals.set(value, (totals.get(value) ?? 0) + 1);
      if (!totals.size && !selected[key]) return;
      const row = make('fieldset', undefined, 'watch-filter-row');
      row.append(make('legend', label));
      const grid = make('div', undefined, 'watch-grid');
      const options = [['', pool.length], ...[...totals].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))];
      for (const [value, count] of options) {
        if (!count) continue;
        const toggle = button((value || 'All') + ' (' + count + ')', () => {
          selected[key] = value === selected[key] ? '' : value;
          render();
          filterHost.querySelector('[data-facet="' + key + '"] [aria-pressed="true"]')?.focus();
        }, 'watch-chip');
        toggle.setAttribute('aria-pressed', String((selected[key] ?? '') === value));
        grid.append(toggle);
      }
      row.dataset.facet = key;
      row.append(grid);
      return row;
    });
    const material = rows.pop();
    filterHost.replaceChildren(...rows.filter(Boolean));
    if (material) {
      const disclosure = make('details');
      disclosure.open = moreOpen;
      disclosure.append(make('summary', 'More filters'), material);
      disclosure.addEventListener('toggle', () => { if (disclosure.isConnected) moreOpen = disclosure.open; });
      filterHost.append(disclosure);
    }
    if (Object.values(selected).some(Boolean)) filterHost.append(button('Clear filters', clearFilters, 'watch-chip'));
  }

  function section(label, nodes, className) {
    if (!nodes.length) return;
    const wrapper = make('section', undefined, className);
    wrapper.append(make('h2', label), ...nodes);
    host.append(wrapper);
  }

  function render() {
    host.replaceChildren();
    notes.replaceChildren();
    browse.hidden = !!current;
    if (!current) {
      status.textContent = '';
      filterHost.hidden = true;
      return;
    }
    const { result, text, data } = current;
    const found = filter(result.watches);
    const groupNames = result.brandOnly || result.groupByBrand;
    const showModels = result.brandOnly;
    renderFilters(result.watches, showModels);
    status.textContent = watchCount(found.length) + " for '" + text + "'.";
    notes.append(searchNotes(current.api, result, text, data.index.brands, {
      correct: () => box.run({ autocorrect: false, suggest: false }), manual, empty: !isStyle
    }));
    if (result.watches.length && !found.length) notes.append(make('p', 'No watches match these filters.'));
    if (showModels) {
      section('Brands', [make('div', undefined, 'watch-grid')]);
      const grid = host.querySelector('.watch-grid');
      function resultTile(title, maker, family) {
        const tile = link(title, directoryPath(current.api, maker, family), 'watch-tile');
        const photo = watchPhoto({ maker, collection: family }, { size: 64, context: data });
        photo.setAttribute('aria-hidden', 'true');
        tile.prepend(photo);
        return tile;
      }
      for (const { maker } of result.brands) {
        grid.append(resultTile(maker + ', ' + watchCount(found.filter(record => record.maker === maker).length), maker));
      }
      const models = make('div', undefined, 'watch-grid');
      for (const { maker, family, count } of families(found)) {
        models.append(resultTile(family + ', ' + watchCount(count), maker, family));
      }
      section('Models', [models]);
    } else if (found.length) {
      const rows = make('div');
      const makers = groupNames ? [...new Set(found.map(record => record.maker))] : [null];
      for (const maker of makers) {
        const records = maker ? found.filter(record => record.maker === maker) : found;
        const list = make('ul', undefined, 'results');
        const show = (offset, limit) => list.append(...records.slice(offset, limit).map(record => watchCard(record, { nickname: result.nickname })));
        show(0, 24);
        if (maker) rows.append(make('h3', maker));
        rows.append(list);
        if (records.length > 24) {
          let next = 24;
          const more = button('Show more watches', () => {
            show(next, next + 24);
            list.children[next]?.querySelector('h3')?.scrollIntoView({ block: 'nearest' });
            next += 24;
            if (next >= records.length) more.hidden = true;
          });
          rows.append(more);
        }
      }
      section('Watches', [rows]);
    }
    if (!findMarket) findMarket = indexMarket(JSON.parse(byId('find-market-data').textContent));
    const list = (rows, href, title) => {
      const ul = make('ul', undefined, 'watch-link-list');
      for (const row of rows) {
        const entry = make('li');
        entry.append(link(title(row), href(row)));
        ul.append(entry);
      }
      return rows.length ? [ul] : [];
    };
    const market = isStyle || (result.nickname && !result.nickname.available) ? [] : findMarket(result.terms ?? words(text));
    section('Prices and market notes', list(market, row => '/market-intelligence/#' + encodeURIComponent(row.id),
      row => display([row.brand, row.model, row.reference].filter(Boolean).join(' '))));
    if (!isStyle) section('Articles', [
      ...list(result.articles ?? [], row => row.url, row => row.title),
      link("Search the Journal for '" + text + "'", queryPath('/search/', text))
    ]);
  }

  const box = mountSearch(document.querySelector('[data-watch-search="find"]'), {
    manual,
    onSubmit(text) {
      history.replaceState(null, '', queryPath(location.pathname, text));
      status.scrollIntoView({ block: 'nearest' });
    },
    onResult(value) {
      if (!value && isStyle) return;
      if (current?.text !== value?.text || isStyle) selected = {};
      isStyle = false;
      current = value;
      render();
    }
  });
  const applyLocation = async () => {
    const style = new URLSearchParams(location.hash.slice(1)).get('style');
    if (style) {
      box.input.value = '';
      box.close();
      const [data, module] = await Promise.all([searchCatalogue(), import('./search-box.js').then(search => search.searchModules())]);
      if (!Object.hasOwn(data.styles, style)) return;
      isStyle = true;
      const brand = new URLSearchParams(location.hash.slice(1)).get('brand');
      selected = { style, brand: data.index.brands.some(entry => entry.name === brand) ? brand : '' };
      current = { text: style, data, api: module, result: { watches: data.records, ignored: [], corrections: [] } };
      render();
    } else {
      isStyle = false;
      box.input.value = initialQuery();
      if (box.input.value || current) box.run({ suggest: false });
    }
  };
  window.addEventListener('hashchange', () => applyLocation().catch(() => { status.textContent = 'Search could not load. Try again.'; }));
  applyLocation().catch(() => { status.textContent = 'Search could not load. Try again.'; });

  loadIndex().then(index => {
    const rows = [...index.brands].sort((a, b) => b.count - a.count);
    byId('catalogue-coverage').textContent = 'This catalogue lists ' + index.count.toLocaleString('en-US') +
      ' watch versions from ' + index.brands.length + ' brands, checked against each maker website.';
    brands = rows.map(row => row.name);
    const brandGrid = byId('brands');
    if (!brandGrid.children.length) brandGrid.append(...rows.map(({ name, count }) => link(name + ', ' + watchCount(count),
      directoryPath({ brandPath }, name), 'watch-tile')));
    else {
      const byName = new Map(rows.map(row => [row.name, row]));
      for (const tile of brandGrid.children) {
        const name = tile.textContent.replace(/, \d[\d,]* watches?$/, '');
        const row = byName.get(name);
        if (!row) continue;
        const text = row.name + ', ' + watchCount(row.count);
        if (tile.textContent !== text) tile.textContent = text;
        const href = directoryPath({ brandPath }, row.name);
        if (tile.getAttribute('href') !== href) tile.setAttribute('href', href);
      }
    }
  }).catch(() => { status.textContent = 'Search could not load. Try again.'; });
  styleNames().then(styles => {
    const styleGrid = byId('styles');
    if (!styleGrid.children.length) styleGrid.append(...styles.map(style =>
      link(style, '#style=' + encodeURIComponent(style), 'watch-tile')));
    else {
      for (const tile of styleGrid.children) {
        const style = tile.textContent;
        if (!styles.includes(style)) continue;
        const href = '#style=' + encodeURIComponent(style);
        if (tile.getAttribute('href') !== href) tile.setAttribute('href', href);
      }
    }
  }).catch(() => {});

  byId('mine').onclick = () => use('showCollection', undefined, brands);
  byId('by-hand').onclick = () => manual('');
  use('setCount');
  const update = () => {
    use('setCount');
    if (!byId('vault').hidden) use('refreshCollection');
  };
  document.addEventListener('collectionchange', update);
  window.addEventListener('storage', event => { if (ownsKey(event.key)) update(); });
}
if (typeof document !== 'undefined' && byId('query')) start();
