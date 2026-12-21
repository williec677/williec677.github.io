#!/usr/bin/env node
// Offline by design. Import reviewed public observations, never scrape or query a private collection.
import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesVariant } from '../app/prices.mjs';

const pricesFile = new URL('../_data/market/prices.json', import.meta.url);
const data = new URL('../watch-search/data/', import.meta.url);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const schema = (await json(new URL('./prices.schema.json', import.meta.url))).items;

// Only reviewed, direct product and lot pages. Extend this list after checking a new dealer.
const dealers = new Map([
  ['www.watchesofswitzerland.com', ['Watches of Switzerland', 'retail']],
  ['www.tourneau.com', ['Tourneau', 'retail']],
  ['www.exquisitetimepieces.com', ['Exquisite Timepieces', 'retail']],
  ['www.jomashop.com', ['Jomashop', 'listing']],
  ['www.bobswatches.com', ["Bob's Watches", 'listing', 'sold']],
  ['www.the1916company.com', ['The 1916 Company', 'listing', 'sold']],
  ['www.crownandcaliber.com', ['Crown & Caliber', 'listing', 'sold']],
  ['www.chrono24.com', ['Chrono24', 'listing']],
  ['www.ebay.com', ['eBay', 'sold']]
]);

export async function readCatalogue() {
  const index = await json(new URL('index.json', data));
  const files = index.brands.flatMap(brand => brand.files);
  return (await Promise.all(files.map(file => json(new URL(file, data))))).flat();
}

function checkSource(row, record) {
  const url = new URL(row.source_url);
  assert(url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    !url.search && !url.hash && url.pathname.length > 1 && url.href === row.source_url &&
    !/[{}]|watchcharts/i.test(url.href), 'Expected a direct public HTTPS URL');
  if (row.source_url === record.source_url) {
    assert(/^\/(en-us|us-en|us)\//.test(url.pathname) && row.source_name === record.maker + ' US' &&
      ['msrp', 'retail'].includes(row.price_type), 'Expected the US maker page and price type');
  } else {
    const [name, ...types] = dealers.get(url.hostname) ?? [];
    assert(name && row.source_name === name && types.includes(row.price_type) &&
      !/\/(search|sch|browse|category)(\/|$)/i.test(url.pathname), 'Unapproved source or price type');
    if (name === 'eBay') assert(/^\/itm\/(?:[^/]+\/)?\d+\/?$/.test(url.pathname), 'Expected a sold item URL');
  }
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
      (row.condition === 'new' || ['listing', 'sold'].includes(row.price_type)), 'Invalid condition or type');
    const date = row.observed_date;
    assert(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().startsWith(date) && date <= new Date().toISOString().slice(0, 10), 'Invalid observation date');
    checkSource(row, record);
    assert(!sources.has(row.source_url) || sources.get(row.source_url) === row.id, 'URL belongs to another variant');
    sources.set(row.source_url, row.id);
    const key = observationKey(row);
    assert(!observations.has(key), 'Duplicate observation for ' + row.id);
    observations.add(key);
    if (row.price_type === 'msrp') {
      const day = row.id + ':' + date;
      assert(!msrps.has(day), 'Conflicting MSRP for ' + row.id);
      msrps.add(day);
    }
  }
}

const observationKey = row => [row.source_url, row.price_type, row.observed_date].join('|');

export function mergeObservations(previous, batch, records) {
  validatePrices(previous, records);
  assert(Array.isArray(batch) && batch.length, 'Provide a nonempty array of reviewed observations');
  const catalogue = new Map(records.map(record => [record.id, record]));
  const merged = new Map(previous.map(row => [observationKey(row), row]));
  for (const { reference, bracelet, currency, public_page, terms_permit, robots_permit, ...row } of batch) {
    assert(public_page === true && terms_permit === true && robots_permit === true && currency === 'USD',
      'Public access, usage permission, robots permission and USD must be confirmed');
    const record = catalogue.get(row.id);
    assert(record && reference === record.reference && bracelet === record.bracelet && matchesVariant(record, row),
      'Exact reference, variant, material, dial, bezel and bracelet required for ' + row.id);
    const key = observationKey(row);
    if (merged.has(key)) assert.deepEqual(row, merged.get(key), 'Refusing to overwrite a dated observation');
    else merged.set(key, row);
  }
  const rows = [...merged.values()];
  validatePrices(rows, records);
  return rows;
}

async function main(args) {
  const [input, option] = args;
  assert(args.length === 1 || args.length === 2 && option === '--write' && input !== '--check',
    'Usage: node _tools/refresh-prices.mjs --check | reviewed.json [--write]');
  const previous = await json(pricesFile);
  const records = await readCatalogue();
  if (input === '--check') {
    validatePrices(previous, records);
    console.log(previous.length + ' verified rows across ' + new Set(previous.map(row => row.id)).size + ' variants');
    return;
  }
  const rows = mergeObservations(previous, await json(input), records);
  const count = rows.length - previous.length;
  console.log(count + ' new observations, ' + rows.length + ' total');
  if (option !== '--write' || !count) return;
  const temporary = fileURLToPath(pricesFile) + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx' });
  await rename(temporary, pricesFile);
  console.log('Run node _tools/build-browse-pages.mjs and bump the app service worker version.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
