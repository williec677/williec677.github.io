// vault-app-file-version:56
/* Collection Snapshot: verified Official US MSRP value and simple collection insights.
   Loaded only after the collector owns at least one watch, so it adds nothing to an empty first visit.
   Values come only from the verified official US MSRP index for exact matched variants. Personal
   estimates, purchase prices and secondary market prices are never counted here. */

import { formatValue } from './values.mjs';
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


const text = value => String(value ?? '').trim();
const caption = value => text(value).replace(/\s+[-\u2013\u2014]+\s+/g, ' · ');

// Official US MSRP in cents for an owned watch, only when it matches one exact catalogue variant
// that has an official MSRP row. Anything else stays unpriced.
export function officialMsrp(watch, { catalogue, prices } = {}) {
  if (!catalogue?.records || !prices || !watch) return null;
  const record = fastExactRecord(watch, catalogue);
  if (!record) return null;
  const summary = prices.forWatch(watch);
  if (!summary || !Array.isArray(summary.groups)) return null;
  const row = summary.groups.find(entry => entry.price_type === 'msrp' && entry.count > 0 &&
    entry.id === record.id && Number.isFinite(entry.price_usd) && entry.price_usd > 0);
  return row ? Math.round(row.price_usd * 100) : null;
}

// A case size counts only when it is one plain number. Rectangular sizes such as "26 x 32" are skipped.
export function numericCaseSize(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  const raw = text(value).replace(/\s*mm$/i, '');
  return /^\d+(?:\.\d+)?$/.test(raw) && Number(raw) > 0 ? Number(raw) : null;
}

function caseSizeOf(watch, catalogue) {
  const record = catalogue?.records && watch.matched_by !== 'none' ? fastExactRecord(watch, catalogue) : null;
  for (const value of [record?.case_size_mm, watch.case_size_mm, watch.specs?.size]) {
    const size = numericCaseSize(value);
    if (size != null) return size;
  }
  return null;
}

export function collectionInsights(watches, { catalogue, prices } = {}) {
  const owned = Array.isArray(watches) ? watches : [];
  let totalCents = 0, priced = 0;
  const brands = new Map();
  const sizes = [];
  for (const watch of owned) {
    const cents = officialMsrp(watch, { catalogue, prices });
    if (cents != null) { priced++; totalCents += cents; }
    const brand = text(watch.brand);
    if (brand) {
      const key = brand.toLocaleLowerCase();
      const entry = brands.get(key) ?? { name: brand, count: 0 };
      entry.count++;
      brands.set(key, entry);
    }
    const size = caseSizeOf(watch, catalogue);
    if (size != null) sizes.push(size);
  }
  const ranked = [...brands.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const average = sizes.length ? sizes.reduce((sum, size) => sum + size, 0) / sizes.length : null;
  const count = owned.length;
  return {
    owned: count,
    priced,
    totalCents: priced ? totalCents : null,
    total: priced ? formatValue(totalCents) : 'No verified MSRP yet',
    coverage: !count ? '' : priced ? priced + ' of ' + count + (count === 1 ? ' watch priced' : ' watches priced')
      : 'No verified MSRP yet',
    brands: brands.size,
    topBrand: ranked.length ? ranked[0].name : '',
    topBrandCount: ranked.length ? ranked[0].count : 0,
    averageCase: average == null ? null : Math.round(average * 10) / 10,
    sizedCount: sizes.length
  };
}

const make = (tag, value, className) => {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
};

const STYLE = '.insights{padding:14px 16px;margin-bottom:16px}.insights h2{margin:0 0 8px;font-size:1.05rem}' +
  '.insights-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:0}' +
  '.insights-grid>div{min-width:0;padding:10px;border:1px solid var(--border);border-radius:12px;background:#1b2227}' +
  '.insights dt{font-size:.75rem;color:#e4dccc;font-weight:600}.insights dd{margin:3px 0 0;font-weight:700;overflow-wrap:anywhere}' +
  '.insights .insights-value{color:var(--gold);font-size:1.2rem}.insights .insights-note{display:block;font-weight:500;font-size:.75rem;color:#c9c2b4;margin-top:2px}' +
  '@media (max-width:359px){.insights-grid{grid-template-columns:1fr}}';

function ensureStyle() {
  if (document.getElementById('insights-style')) return;
  const style = make('style', STYLE);
  style.id = 'insights-style';
  document.head.append(style);
}

function stat(label, value, note, className) {
  const cell = make('div');
  const detail = make('dd', value, className);
  if (note) detail.append(make('span', note, 'insights-note'));
  cell.append(make('dt', label), detail);
  return cell;
}

// Renders the snapshot into each root. Roots are created on demand and removed when nothing is owned.
export function renderInsights(roots, watches, context = {}) {
  const owned = Array.isArray(watches) ? watches : [];
  if (!owned.length) {
    for (const root of roots) root?.remove();
    return null;
  }
  ensureStyle();
  const data = collectionInsights(owned, context);
  for (const root of roots.filter(Boolean)) {
    root.className = 'surface insights';
    root.hidden = false;
    const heading = make('h2', 'Collection Snapshot');
    heading.id = root.id + '-title';
    root.setAttribute('aria-labelledby', heading.id);
    const grid = make('dl', undefined, 'insights-grid');
    grid.append(
      stat('Official US MSRP', data.total, data.priced ? data.coverage : '', data.priced ? 'insights-value' : ''),
      stat('Brands', String(data.brands), data.topBrand ? 'Most collected: ' + caption(data.topBrand) : ''),
      stat('Average case size', data.averageCase == null ? 'Not listed' : data.averageCase + ' mm',
        data.sizedCount && data.sizedCount < data.owned ? data.sizedCount + ' of ' + data.owned + ' watches' : ''));
    if (!data.priced) grid.firstChild.querySelector('dd').append(make('span', data.coverage, 'insights-note'));
    root.replaceChildren(heading, grid);
  }
  return data;
}

export function insightsRoot(id, anchor, where = 'beforebegin') {
  let root = document.getElementById(id);
  if (!root && anchor) {
    root = make('section');
    root.id = id;
    anchor.insertAdjacentElement(where, root);
  }
  return root;
}
