import { formatValue } from './values.mjs';
import { exactRecord } from '../watch-search/photos.js';

// A reference can span several bracelets or bezel colours. Never group by reference.
export function matchesVariant(record, row) {
  return ['id', 'product_code', 'metal', 'dial'].every(key =>
    typeof record?.[key] === 'string' && record[key].trim() && record[key] === row?.[key]) &&
    record.bezel === row.bezel && (row.reference === undefined || row.reference === record.reference);
}

const categories = [
  ['msrp', 'Official MSRP'], ['retail', 'Retail range'],
  ['sold', 'Secondary Market · Sold'], ['listing', 'Secondary Market · Asking']
];

const cents = row => Math.round(row.price_usd * 100);
const newest = (a, b) => b.observed_date.localeCompare(a.observed_date);

function summarize(rows) {
  const history = [...rows].sort(newest);
  const groups = new Map();
  for (const [type] of categories) {
    const series = history.filter(row => row.price_type === type);
    if (!series.length) continue;
    // Compare like observations from the latest day. A previous price is history.
    const date = series[0].observed_date;
    const current = series.filter(row => row.observed_date === date);
    const amounts = current.map(cents).sort((a, b) => a - b);
    const low = amounts[0], high = amounts.at(-1);
    const middle = Math.floor(amounts.length / 2);
    const median = amounts.length % 2 ? amounts[middle] :
      Math.round(amounts[middle - 1] / 2 + amounts[middle] / 2);
    const range = formatValue(low) + (high > low ? ' to ' + formatValue(high) : '');
    groups.set(type, { date, range, median });
  }
  const type = ['sold', 'listing', 'retail', 'msrp'].find(key => groups.has(key));
  const label = { sold: 'Sold', listing: 'Asking', retail: 'Retail', msrp: 'Official MSRP' }[type];
  return { groups, history, value: { cents: groups.get(type).median, label, tracked: true } };
}

export function priceIndex(records, rows) {
  const byId = new Map(records.map(record => [record.id, record]));
  const matches = new Map();
  for (const row of rows) {
    if (!matchesVariant(byId.get(row.id), row)) continue;
    if (!matches.has(row.id)) matches.set(row.id, []);
    matches.get(row.id).push(row);
  }
  const summaries = new Map();
  for (const [id, history] of matches) summaries.set(id, summarize(history));
  return {
    forRecord: record => {
      const summary = summaries.get(record?.id);
      return summary && matchesVariant(record, summary.history[0]) ? summary : null;
    },
    forWatch: watch => {
      const record = byId.get(watch.catalogue_id);
      if (!record || !summaries.has(record.id) || watch.reference !== record.reference ||
          (watch.specs?.metal ?? watch.metal) !== record.metal ||
          (watch.specs?.dial ?? watch.dial) !== record.dial ||
          !exactRecord(watch, { records: [record] })) return null;
      return summaries.get(record.id);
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
const types = { msrp: 'MSRP', retail: 'Retail', listing: 'Asking', sold: 'Sold' };

// Both surfaces render the same public data. No saved fields enter this HTML.
export function pricePanel(summary, heading = 'h2') {
  if (!summary) return '<p class="price-empty">No verified prices yet</p>';
  const { groups, history } = summary;
  const amounts = categories.map(([type, label]) => {
    const group = groups.get(type);
    if (!group && type === 'listing') return '';
    if (!group && type === 'sold') {
      if (groups.has('listing')) return '';
      label = 'Secondary Market range';
    }
    return '<div><dt>' + label + '</dt><dd>' + (group ? group.range + '<br>' + time(group.date) : 'No data') + '</dd></div>';
  }).join('');
  const condition = row => row.condition === 'new' ? 'New' : 'Preowned';
  const sources = history.map(row => '<li>' + sourceLink(row) + ' · ' + time(row.observed_date) + '<br>' +
    types[row.price_type] + ' · ' + condition(row) + ' · ' + formatValue(cents(row)) + '</li>').join('');
  return '<section class="market-prices"><' + heading + '>Verified prices · USD</' + heading + '>' +
    '<dl>' + amounts + '</dl>' + (history.length === 1 ? condition(history[0]) + ' · ' + sourceLink(history[0]) :
      '<details><summary>Price history and sources (' + history.length + ')</summary><ul>' + sources + '</ul></details>') +
    '</section>';
}
