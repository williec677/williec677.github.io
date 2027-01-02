// vault-app-file-version:56
import { formatValue } from './values.mjs';
import { exactRecord } from '../watch-search/photos.js';

export function matchesVariant(record, row) {
  return record?.maker && record.maker === row.brand &&
    record.case_size_mm > 0 && record.case_size_mm === row.case_size_mm &&
    ['id','product_code','reference','metal','dial','bracelet'].every(key =>
      typeof record[key] === 'string' && record[key].trim() && record[key] === row[key]) &&
    record.bezel === row.bezel;
}

function matchesCompactVariant(record, row) {
  return record?.maker && record.maker === row.brand &&
    record.id === row.id &&
    record.case_size_mm > 0 && record.case_size_mm === row.case_size_mm &&
    ['reference','metal','dial','bracelet'].every(key =>
      typeof record[key] === 'string' && record[key].trim() && record[key] === row[key]) &&
    record.bezel === row.bezel;
}

const retail = row => ['retail','msrp'].includes(row.price_type);
export function priceIndex(records, rows) {
  const byId = records?.__byId || new Map(records.map(r=>[r.id,r]));
  const rowsById = new Map();
  for (const row of rows) {
    let list = rowsById.get(row.id);
    if (!list) rowsById.set(row.id, list = []);
    list.push(row);
  }
  const cache = new WeakMap();
  // Compact search-index records can be hydrated in place later (hydrateRecords / hydrateBrands mutate the same
  // object and drop its compact flag), so a cached result is reused only while the record is still in the same
  // hydration state. Records that never change state keep the fast cached path.
  function summarize(record) {
    if (!record) return null;
    const compact = record.compact === true;
    const cached = cache.get(record);
    if (cached && cached.compact === compact) return cached.entry;
    const list = rowsById.get(record.id);
    if (!list) { cache.set(record, { compact, entry: null }); return null; }
    let entry = null;
    for (const row of list) {
      if (!matchesVariant(record, row)) continue;
      entry ??= { groups: [] };
      entry.groups.push(row);
      // Vault uses only the official quote. Never substitute a market median.
      if (retail(row) && row.count) {
        entry.value = {
          cents: Math.round(row.price_usd*100), label: row.price_type==='msrp'?'Official MSRP':'Retail', tracked:true
        };
        // Audit 5 (f): the search label needs the observation date and brand of the row that set the price.
        entry.observed_date = row.observed_date ?? null;
        entry.brand = row.brand ?? null;
      }
    }
    cache.set(record, { compact, entry });
    return entry;
  }

  const savedWatchCache = new WeakMap();
  function summarizeSavedWatch(watch, record) {
    const cached = savedWatchCache.get(watch);
    if (cached && cached.record === record && cached.compact === (record.compact === true)) return cached.entry;
    const list = rowsById.get(record.id);
    let entry = null;
    if (list) {
      const metal = watch.specs?.metal ?? watch.metal;
      const dial = watch.specs?.dial ?? watch.dial;
      const bracelet = watch.specs?.bracelet ?? watch.bracelet;
      const size = (watch.specs?.size ?? watch.case_size_mm)?.toString().replace(/ mm$/, '');
      const bezel = watch.specs?.bezel ?? watch.bezel;
      for (const row of list) {
        if (row.id !== watch.catalogue_id || row.brand !== watch.brand || row.reference !== watch.reference) continue;
        if (String(row.case_size_mm) !== String(size) || row.metal !== metal || row.dial !== dial || row.bracelet !== bracelet) continue;
        if (bezel != null && bezel !== '' && row.bezel !== bezel) continue;
        if (typeof watch.product_code === 'string' && watch.product_code.trim() && row.product_code !== watch.product_code) continue;
        if (record.bezel !== undefined && record.bezel !== row.bezel) continue;
        entry ??= { groups: [] };
        entry.groups.push(row);
        if (retail(row) && row.count) entry.value = {
          cents: Math.round(row.price_usd*100), label: row.price_type==='msrp'?'Official MSRP':'Retail', tracked:true
        };
      }
    }
    savedWatchCache.set(watch, { record, compact: record.compact === true, entry });
    return entry;
  }

  return {
    forRecord(record) {
      const entry = summarize(record);
      return entry && matchesVariant(record, entry.groups[0]) ? entry : null;
    },
    // Wishlist items store catalogue id, brand and reference, but not variant specs.
    // A compact exact record still carries dial, metal, bracelet, size and bezel, so match those to the price row.
    forExactRecord(record) {
      if (!record) return null;
      if (record.compact !== true) {
        const entry = summarize(record);
        return entry && matchesVariant(record, entry.groups[0]) ? entry : null;
      }
      const list = rowsById.get(record.id);
      if (!list) return null;
      let entry = null;
      for (const row of list) {
        if (!matchesCompactVariant(record, row)) continue;
        entry ??= { groups: [] };
        entry.groups.push(row);
        if (retail(row) && row.count) entry.value = {
          cents: Math.round(row.price_usd*100), label: row.price_type==='msrp'?'Official MSRP':'Retail', tracked:true
        };
      }
      return entry;
    },
    forWatch(watch) {
      const record = byId.get(watch.catalogue_id);
      if (!record || watch.reference !== record.reference || watch.brand !== record.maker ||
          (watch.specs?.metal ?? watch.metal) !== record.metal ||
          (watch.specs?.dial ?? watch.dial) !== record.dial ||
          (watch.specs?.bracelet ?? watch.bracelet) !== record.bracelet ||
          (watch.specs?.size ?? watch.case_size_mm)?.toString().replace(/ mm$/,'') !== String(record.case_size_mm) ||
          !exactRecord(watch,{records:[record]})) return null;
      // Compact search-index records omit product_code, so they cannot use matchesVariant.
      // Price the saved watch from its own stored variant fields. Never fetch a brand shard for this.
      if (record.compact === true) return summarizeSavedWatch(watch, record);
      return summarize(record);
    }
  };
}
const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'
});
const time = date => '<time datetime="' + date + '">' + dateFormat.format(new Date(date)) + '</time>';
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
function sourceLink(row) {
  const name = escape(row.source_name);
  if (!row.source_url.startsWith('https://')) return name;
  return '<a href="' + escape(row.source_url) + '" target="_blank" rel="noopener noreferrer">' + name + '</a>';
}

function groupMarkup(row) {
  const {count,condition,buyer_premium,alert,stale} = row;
  const badge = count>=10?'High':count>=5?'Medium':'Low';
  const evidence = count ? [row,...row.sources].map(r=>sourceLink(r)+' · '+time(r.observed_date)).join('<br>') : '';
  return '<p>'+condition.replace('_',' ')+' · '+count+(count===1?' comp':' comps')+
    (buyer_premium?' · Buyer premium '+escape(String(buyer_premium)):'')+
    (retail(row) && count?'<br>Official price '+formatValue(Math.round(row.price_usd*100)):'')+
    (count>=3?'<br><strong>Median '+formatValue(row.median)+'</strong><br>Range '+formatValue(row.low)+' to '+
      formatValue(row.high)+'<br><mark>'+badge+' confidence</mark>':'')+
    (alert?'<br>'+escape(String(alert)):'')+(stale?'<br>Stale · '+escape(stale.join(', ')):'')+
    (evidence?'<br>'+evidence:'')+
    (count>3?'<br><a href="/data/market/'+encodeURIComponent(row.id)+'.json">All observations</a>':'')+'</p>';
}

export function pricePanel(summary, heading = 'h2', watch = {}) {
  const groups = summary?.groups || [];
  const item = groups[0] || watch;
  const query = [item.brand || item.maker,item.product_code || item.reference].filter(Boolean).map(x=>'"'+x+'"').join(' ');
  const cards = [['Retail',retail],['Asking',r=>r.price_type==='listing'],['Sold',r=>r.price_type==='sold']];
  return '<section class="market-prices"><'+heading+'>Verified prices · USD</'+heading+'>'+
    (!summary?'<p class="price-empty">No verified prices yet</p>':'')+
    '<div class="tier-grid">'+cards.map(([name,match])=>{
      const rows = groups.filter(match);
      const fallback = query?'<a href="https://www.google.com/search?q='+encodeURIComponent(query+' '+name)+'" rel="noreferrer">Search exact reference</a>':'';
      return '<div class="tier-card"><strong>'+name+'</strong>'+
        (rows.length?rows.map(groupMarkup).join(''):'<p>0 comps</p>')+
        (!rows.length || rows.some(r=>r.count<3)?'No verified comps yet<br>'+fallback:'')+'</div>';
    }).join('')+'</div><a href="/market-intelligence/methodology/">Methodology</a> · '+
    '<a href="https://www.facebook.com/MrTicTocTalk">Report a bad price</a></section>';
}

// Safe DOM rendering of the same price panel, for pages that show it at runtime.
// Every value is written with textContent or as an attribute, so imported or third-party
// text can never become markup. Only absolute https:// links become anchors.
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
};
function safeHttps(url) {
  if (typeof url !== 'string' || !url.startsWith('https://')) return null;
  try { return new URL(url).protocol === 'https:' ? url : null; } catch { return null; }
}
function anchor(label, href, attributes = {}) {
  const link = element('a', label);
  link.setAttribute('href', href);
  for (const [name, value] of Object.entries(attributes)) link.setAttribute(name, value);
  return link;
}
function appendSource(parent, row) {
  const name = String(row.source_name ?? '');
  const href = safeHttps(row.source_url);
  parent.append(href ? anchor(name, href, { target: '_blank', rel: 'noopener noreferrer' }) : document.createTextNode(name));
  parent.append(' · ');
  const stamp = element('time', dateFormat.format(new Date(row.observed_date)));
  stamp.setAttribute('datetime', String(row.observed_date ?? ''));
  parent.append(stamp);
}
function groupNode(row) {
  const { count, condition, buyer_premium, alert, stale } = row;
  const badge = count >= 10 ? 'High' : count >= 5 ? 'Medium' : 'Low';
  const p = element('p');
  const br = () => p.append(element('br'));
  p.append(String(condition).replace('_', ' ') + ' · ' + count + (count === 1 ? ' comp' : ' comps') +
    (buyer_premium ? ' · Buyer premium ' + buyer_premium : ''));
  if (retail(row) && count) { br(); p.append('Official price ' + formatValue(Math.round(row.price_usd * 100))); }
  if (count >= 3) {
    br(); p.append(element('strong', 'Median ' + formatValue(row.median)));
    br(); p.append('Range ' + formatValue(row.low) + ' to ' + formatValue(row.high));
    br(); p.append(element('mark', badge + ' confidence'));
  }
  if (alert) { br(); p.append(String(alert)); }
  if (stale) { br(); p.append('Stale · ' + stale.join(', ')); }
  if (count) {
    [row, ...(row.sources ?? [])].forEach(source => { br(); appendSource(p, source); });
  }
  if (count > 3) { br(); p.append(anchor('All observations', '/data/market/' + encodeURIComponent(row.id) + '.json')); }
  return p;
}

export function pricePanelNode(summary, heading = 'h2', watch = {}) {
  const groups = summary?.groups || [];
  const item = groups[0] || watch;
  const query = [item.brand || item.maker, item.product_code || item.reference].filter(Boolean).map(x => '"' + x + '"').join(' ');
  const cards = [['Retail', retail], ['Asking', r => r.price_type === 'listing'], ['Sold', r => r.price_type === 'sold']];
  const section = element('section', undefined, 'market-prices');
  section.append(element(/^h[1-6]$/.test(heading) ? heading : 'h2', 'Verified prices · USD'));
  if (!summary) section.append(element('p', 'No verified prices yet', 'price-empty'));
  const grid = element('div', undefined, 'tier-grid');
  for (const [name, match] of cards) {
    const rows = groups.filter(match);
    const card = element('div', undefined, 'tier-card');
    card.append(element('strong', name));
    if (rows.length) card.append(...rows.map(groupNode));
    else card.append(element('p', '0 comps'));
    if (!rows.length || rows.some(r => r.count < 3)) {
      card.append('No verified comps yet', element('br'));
      if (query) card.append(anchor('Search exact reference',
        'https://www.google.com/search?q=' + encodeURIComponent(query + ' ' + name), { rel: 'noreferrer' }));
    }
    grid.append(card);
  }
  section.append(grid, anchor('Methodology', '/market-intelligence/methodology/'), ' · ',
    anchor('Report a bad price', 'https://www.facebook.com/MrTicTocTalk'));
  return section;
}

export function targetHits(summary, target) {
  if (!summary || !Number.isSafeInteger(target)) return [];
  const tiers = [['msrp', 'Official Retail (MSRP)'], ['retail', 'Official Retail'],
    ['listing', 'Dealer Asking'], ['sold', 'Completed Sold']];
  const groups = Array.isArray(summary.groups) ? summary.groups : [];
  const valid = value => Number.isSafeInteger(value) && value > 0;
  return tiers.flatMap(([type, label]) => groups
    .filter(row => row.price_type === type && row.count > 0 && !row.stale)
    .flatMap(row => {
      // Official quotes use the brand price. Market tiers use a median only once it is shown (3 or more comps).
      const amount = retail(row) ? Math.round(row.price_usd * 100) : row.count >= 3 ? row.median : null;
      if (!valid(amount) || amount > target) return [];
      const condition = row.condition ? ' · ' + row.condition.replace('_', ' ') : '';
      return [label + condition + ' · ' + formatValue(amount) + ' · ' + row.observed_date];
    }));
}

// Financial valuation clarity (Will's Executive Direction #5).
// Every dollar figure is labeled with exactly one category, with its observation date and source where known.
export const VALUATION_CATEGORIES = Object.freeze({
  msrp: 'Official Retail (MSRP)',
  purchase: 'Owner Purchase Price',
  estimate: 'Personal Estimate',
  listing: 'Dealer Asking Price',
  sold: 'Verified Completed Sale',
  market: 'Market Estimate'
});
export const STALE_DAYS = 90;

const makeNode = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
};
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export function ageInDays(date, now = new Date()) {
  if (!validDate(date)) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((today - Date.parse(date)) / 86400000);
}
const httpsUrl = value => {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; }
  catch { return null; }
};
function timeNode(date) {
  if (!validDate(date)) return makeNode('span', 'Observation date not recorded');
  const node = makeNode('time', dateFormat.format(new Date(date)));
  node.dateTime = date;
  return node;
}
function sourceNode(row) {
  const name = typeof row.source_name === 'string' && row.source_name.trim() ? row.source_name.trim() : 'Source not recorded';
  const href = httpsUrl(row.source_url);
  if (!href) return makeNode('span', name);
  const link = makeNode('a', name);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}
function warning(text) {
  const node = makeNode('p', text, 'price-warning');
  node.setAttribute('role', 'note');
  return node;
}

// Warnings for one observation: stale (>90 days), non-USD currency, or a reference/variant mismatch.
export function observationWarnings(row, watch = {}, now = new Date()) {
  const notes = [];
  const age = ageInDays(row.observed_date, now);
  if (age !== null && age > STALE_DAYS) notes.push('Stale price: observed ' + age + ' days ago (more than ' + STALE_DAYS + ' days).');
  if (Array.isArray(row.stale) && row.stale.length) notes.push('Stale sources: ' + row.stale.join(', ') + '.');
  if (row.currency !== undefined && String(row.currency).toUpperCase() !== 'USD') {
    notes.push('Currency mismatch: recorded in ' + String(row.currency) + ', not USD.');
  }
  const ref = watch.product_code || watch.reference;
  if (ref && row.reference && String(row.reference).toLowerCase() !== String(ref).toLowerCase() &&
      (!row.product_code || String(row.product_code).toLowerCase() !== String(ref).toLowerCase())) {
    notes.push('Reference mismatch: this price is for ' + row.reference + ', not ' + ref + '.');
  } else if (watch.catalogue_id && row.id && row.id !== watch.catalogue_id) {
    notes.push('Reference mismatch: this price belongs to a different catalogue variant.');
  }
  return notes;
}

function ownerLine(list, label, cents, detail) {
  const item = makeNode('div', undefined, 'valuation-row');
  item.append(makeNode('dt', label), makeNode('dd', cents == null ? 'Not entered' : formatValue(cents)));
  if (detail) item.append(makeNode('dd', detail, 'label'));
  list.append(item);
}

// Builds the price panel with safe DOM APIs only (createElement/textContent), never innerHTML.
export function renderPricePanel(summary, heading = 'h2', watch = {}, { now = new Date() } = {}) {
  const groups = Array.isArray(summary?.groups) ? summary.groups : [];
  const section = makeNode('section', undefined, 'market-prices');
  section.append(makeNode(heading === 'h3' ? 'h3' : 'h2', 'Prices and values · USD'));

  // Owner-entered values, always labeled by category.
  if (watch && (watch.purchase != null || watch.estimate != null || watch.purchase_date)) {
    const owner = makeNode('dl', undefined, 'valuation-owner');
    if (watch.purchase != null) {
      ownerLine(owner, VALUATION_CATEGORIES.purchase, watch.purchase,
        watch.purchase_date && validDate(watch.purchase_date) ? 'Purchased ' + dateFormat.format(new Date(watch.purchase_date)) : 'Entered by you');
    }
    if (watch.estimate != null) ownerLine(owner, VALUATION_CATEGORIES.estimate, watch.estimate, 'Entered by you');
    section.append(owner);
  }

  const cards = [
    ['msrp', retail, 'The brand\'s official US retail price (MSRP) for this exact variant, as observed on the source date.'],
    ['listing', row => row.price_type === 'listing', 'Median of dealer asking prices for this exact variant. An asking price is not a sale.'],
    ['sold', row => row.price_type === 'sold', 'Median of verified completed sales for this exact variant.'],
    ['market', row => row.price_type === 'market' || row.price_type === 'estimate', 'Market estimate for this exact variant from the listed sources.']
  ];
  if (!summary) section.append(makeNode('p', 'No verified prices yet', 'price-empty'));
  const grid = makeNode('div', undefined, 'tier-grid');
  for (const [category, match, explanation] of cards) {
    const rows = groups.filter(match);
    if (category === 'market' && !rows.length) continue;
    const card = makeNode('div', undefined, 'tier-card');
    card.dataset.category = category;
    card.append(makeNode('strong', VALUATION_CATEGORIES[category]));
    if (!rows.length) card.append(makeNode('p', 'None recorded yet'));
    for (const row of rows) {
      const count = Number(row.count) || 0;
      const line = makeNode('p', undefined, 'valuation-observation');
      const isRetail = retail(row);
      if (isRetail && count) line.append(makeNode('strong', formatValue(Math.round(row.price_usd * 100))));
      else if (!isRetail && count >= 3 && Number.isFinite(row.median)) {
        line.append(makeNode('strong', 'Median ' + formatValue(row.median)),
          makeNode('span', ' · Range ' + formatValue(row.low) + ' to ' + formatValue(row.high)));
      }
      const condition = typeof row.condition === 'string' ? row.condition.replace('_', ' ') + ' · ' : '';
      line.append(makeNode('span', (line.childElementCount ? ' · ' : '') + condition + count + (count === 1 ? ' observation' : ' observations')));
      line.append(makeNode('br'), 'Observed: ', timeNode(row.observed_date));
      line.append(makeNode('br'), 'Source: ', sourceNode(row));
      for (const extra of Array.isArray(row.sources) ? row.sources : []) {
        line.append(makeNode('br'), 'Source: ', sourceNode(extra), ' · ', timeNode(extra.observed_date));
      }
      if (!isRetail && count > 0 && count < 3) line.append(makeNode('br'), 'Fewer than 3 observations, so no median is shown.');
      if (row.buyer_premium) line.append(makeNode('br'), 'Buyer premium ' + String(row.buyer_premium));
      if (row.alert) line.append(makeNode('br'), String(row.alert));
      card.append(line);
      for (const note of observationWarnings(row, watch, now)) card.append(warning(note));
    }
    card.append(makeNode('p', explanation, 'label valuation-explanation'));
    grid.append(card);
  }
  section.append(grid);
  const links = makeNode('p', undefined, 'label');
  const methodology = makeNode('a', 'Methodology');
  methodology.href = '/market-intelligence/methodology/';
  const report = makeNode('a', 'Report a bad price');
  report.href = 'https://www.facebook.com/MrTicTocTalk';
  report.rel = 'noopener noreferrer';
  links.append(methodology, ' · ', report);
  section.append(links);
  return section;
}

// Short category label for a collection value computed by collectionValue().
export function valueCategory(label) {
  return ({ 'Personal estimate': VALUATION_CATEGORIES.estimate, 'Purchase price': VALUATION_CATEGORIES.purchase,
    'Official MSRP': VALUATION_CATEGORIES.msrp, Retail: VALUATION_CATEGORIES.msrp })[label] ?? label;
}
