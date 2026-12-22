#!/usr/bin/env node
// Offline by design. Import reviewed public observations, never scrape or query a private collection.
import assert from 'node:assert/strict';
import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarize } from './market-summary.mjs';
import { matchesVariant } from '../app/prices.mjs';

const pricesFile = new URL('../_data/market/prices.json', import.meta.url);
const data = new URL('../watch-search/data/', import.meta.url);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const schema = (await json(new URL('./prices.schema.json', import.meta.url))).items;

const historyDir = new URL('../data/market/', import.meta.url);
const dealers = new Map([
  ['jomashop.com', ['Jomashop', 'listing']],
  ['bobswatches.com', ["Bob's Watches", 'listing']],
  ['the1916company.com', ['The 1916 Company', 'listing']],
  ['getbezel.com', ['Bezel', 'listing']],
  ['phillips.com', ['Phillips', 'sold']],
  ['sothebys.com', ["Sotheby's", 'sold']],
  ['christies.com', ["Christie's", 'sold']],
  ['ha.com', ['Heritage', 'sold']],
  ['jewelry.ha.com', ['Heritage', 'sold']]
]);

export async function readCatalogue() {
  const index = await json(new URL('index.json', data));
  const files = index.brands.flatMap(brand => brand.files);
  return (await Promise.all(files.map(file => json(new URL(file, data))))).flat();
}

function checkSource(row, record) {
  // No WatchCharts data, Chrono24 scraping, or eBay Browse API averages.
  const url = new URL(row.source_url);
  assert(url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    !url.search && !url.hash && url.pathname.length > 1 && url.href === row.source_url &&
    !/[{}]|watchcharts|chrono24|ebay/i.test(decodeURIComponent(url.href) + row.source_name + (row.title || '')), 'Expected a direct public HTTPS URL');
  if (row.source_url === record.source_url) {
    assert((/^\/(en-us|us-en|us)\//.test(url.pathname) || (url.hostname === 'www.tudorwatch.com' && /^\/en\//.test(url.pathname)) ||
      (['timex.com', 'www.timex.com'].includes(url.hostname) && /^\/products\//.test(url.pathname)) ||
      (url.hostname === 'www.christopherward.com' && /\.html$/.test(url.pathname)) ||
      (url.hostname === 'www.orientwatchusa.com' && /^\/products\//.test(url.pathname)) ||
      (url.hostname === 'www.oris.ch' && /^\/en-US\/product\/watch\//.test(url.pathname)) ||
      (url.hostname === 'epos.ch' && /^\/en\/product\//.test(url.pathname)) ||
      (url.hostname === 'www.glycinewatches.com' && /^\/products\//.test(url.pathname)) ||
      (url.hostname === 'www.mauricelacroix.com' && /^\/us_en\//.test(url.pathname))) && row.source_name === record.maker + ' US' &&
      ['msrp', 'retail'].includes(row.price_type), 'Expected the US maker page and price type');
  } else {
    const [name, ...types] = dealers.get(url.hostname.replace(/^www[.]/,'')) ?? [];
    assert(name && row.source_name === name && types.includes(row.price_type) &&
      !/\/(search|sch|browse|category)(\/|$)/i.test(url.pathname), 'Unapproved source or price type');
    assert(typeof row.title === 'string' && row.title.trim(), 'Listing or lot title required');
    const description = row.title + ' ' + decodeURIComponent(url.pathname);
    assert(!/aftermarket|custom|parts|replica|box[\s_-]*only/i.test(description), 'Excluded listing');
    const twoTone = /two[\s_-]*tone|rolesor/i;
    assert(!twoTone.test(description) || twoTone.test(record.metal), 'Metal mismatch');
    if (row.price_type === 'sold') {
      assert(row.completed === true && ['included','excluded'].includes(row.buyer_premium),
        'Completed lot and buyer premium disclosure required');
    }
  }
  if (row.price_type !== 'sold') assert(row.completed === undefined && row.buyer_premium === undefined);
}

export function validatePrices(rows, records) {
  assert(Array.isArray(rows), 'Expected an array of price observations');
  const catalogue = new Map(records.map(record => [record.id, record]));
  const observations = new Set(), sources = new Map(), msrps = new Set();
  for (const row of rows) {
    const record = catalogue.get(row.id);
    assert(matchesVariant(record, row), 'Catalogue variant mismatch for ' + row.id);
    assert(schema.required.every(key => Object.hasOwn(row, key)) &&
      Object.keys(row).every(key => Object.hasOwn(schema.properties, key)), 'Unexpected price fields');
    const amount = Math.round(row.price_usd * 100);
    assert(Number.isSafeInteger(amount) && amount > 0 && amount / 100 === row.price_usd, 'Invalid USD price');
    assert(schema.properties.condition.enum.includes(row.condition) &&
      schema.properties.price_type.enum.includes(row.price_type) &&
      (row.condition === 'unworn' || ['listing', 'sold'].includes(row.price_type)), 'Invalid condition or type');
    const date = row.observed_date;
    assert(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date) && date <= new Date().toISOString().slice(0, 10), 'Invalid observation date');
    checkSource(row, record);
    const source = row.source_url.replace(/\/$/, '');
    assert(!sources.has(source) || sources.get(source) === row.id, 'URL belongs to another variant');
    sources.set(source, row.id);
    const key = observationKey(row);
    assert(!observations.has(key), 'Duplicate observation for ' + row.id);
    observations.add(key);
    if (['msrp','retail'].includes(row.price_type)) {
      const day = row.id + ':' + date;
      assert(!msrps.has(day), 'Conflicting MSRP for ' + row.id);
      msrps.add(day);
    }
  }
}

// A lot sells once. Reviewing its URL again must not reset its sale date.
const observationKey = row => [row.source_url.replace(/\/$/, ''), row.price_type,
  row.price_type === 'sold' ? '' : row.observed_date].join('|');

export function mergeObservations(previous, batch, records) {
  validatePrices(previous, records);
  assert(Array.isArray(batch) && batch.length, 'Provide a nonempty array of reviewed observations');
  const catalogue = new Map(records.map(record => [record.id, record]));
  const merged = new Map(previous.map(row => [observationKey(row), row]));
  for (const { currency, public_page, terms_permit, robots_permit, ...row } of batch) {
    assert(public_page === true && terms_permit === true && robots_permit === true && currency === 'USD',
      'Public access, usage permission, robots permission and USD must be confirmed');
    const record = catalogue.get(row.id);
    assert(record && matchesVariant(record, row),
      'Exact reference, variant, material, dial, bezel and bracelet required for ' + row.id);
    const key = observationKey(row);
    if (merged.has(key)) assert.deepEqual(row, merged.get(key), 'Refusing to overwrite a dated observation');
    else {
      assert(Date.parse(row.observed_date) >= Date.parse(new Date().toISOString().slice(0,10)) - 90 * 86400000, 'Stale observation');
      merged.set(key, row);
    }
  }
  const rows = [...merged.values()];
  validatePrices(rows, records);
  for (const row of rows.slice(previous.length)) {
    if (['retail','msrp'].includes(row.price_type)) continue;
    const retail = rows.filter(r => r.id === row.id && ['retail','msrp'].includes(r.price_type))
      .sort((a,b)=>b.observed_date.localeCompare(a.observed_date))[0];
    assert(retail && row.price_usd >= retail.price_usd * .45, 'Missing MSRP or below 45% of MSRP');
  }
  return rows;
}

async function save(path, value) {
  const temporary = fileURLToPath(path) + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  await rename(temporary,path);
}

export async function checkIndex(index, records) {
  const {rows, failed, date} = await readHistory(records);
  assert.deepEqual(index, buildIndex(rows,failed,date), 'Summary differs from verified history');
}

async function readHistory(records) {
  const seed = await json(new URL('priority_seed.json',pricesFile));
  const ids = new Set(records.map(r=>r.id));
  assert(seed.length >= 150 && seed.length <= 250 && new Set(seed).size === seed.length && seed.every(id=>ids.has(id)));
  const rows = [];
  for (const file of (await readdir(historyDir)).sort()) {
    if (!file.endsWith('.json')) continue;
    const entries = await json(new URL(file,historyDir));
    assert(entries.length && entries.every(row=>row.id+'.json'===file));
    rows.push(...entries);
  }
  validatePrices(rows,records);
  const {failed,date} = await json(statusFile);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(date).toISOString().startsWith(date) &&
    date <= new Date().toISOString().slice(0,10) && rows.every(row=>row.observed_date <= date), 'Invalid refresh date');
  assert(failed.every(name=>rows.some(row=>row.source_name===name)));
  return {rows,failed,date};
}

const statusFile = new URL('refresh.json',pricesFile);
function buildIndex(rows,failed,date) {
  const byId = new Map();
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, []);
    byId.get(row.id).push(row);
  }
  return [...byId.keys()].sort().flatMap(id => summarize(byId.get(id), failed, Date.parse(date)));
}

async function main([input,option]) {
  const records = await readCatalogue();
  if (input==='--check') {
    await checkIndex(await json(pricesFile),records);
    console.log('Verified market index, histories and priority IDs');
    return;
  }
  assert(input && (!option || option==='--write'), 'Expected reviewed.json [--write]');
  const previous = await readHistory(records);
  const batch = await json(input);
  const observations = Array.isArray(batch) ? batch : batch.observations;
  assert(Array.isArray(observations) && Array.isArray(batch.failed ?? []), 'Expected arrays of observations and failures');
  const failed = new Set(previous.failed);
  for (const row of observations) failed.delete(row.source_name);
  for (const name of batch.failed || []) {
    assert(previous.rows.some(row=>row.source_name===name),'Unknown failed source');
    failed.add(name);
  }
  const rows = observations.length ? mergeObservations(previous.rows, observations, records) : previous.rows;
  const date = new Date().toISOString().slice(0,10);
  const index = buildIndex(rows,[...failed],date);
  console.log(rows.length+' observations across '+index.length+' groups');
  if (option!=='--write') return;
  for (const id of new Set(observations.map(r=>r.id))) {
    await save(new URL(id+'.json',historyDir), rows.filter(r=>r.id===id));
  }
  await save(statusFile,{date,failed:[...failed]});
  await save(pricesFile,index);
  console.log('Rebuild browse pages and bump app service worker version.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
