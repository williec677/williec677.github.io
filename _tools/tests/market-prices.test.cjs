const assert = require('node:assert/strict');
const { test } = require('node:test');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

const rows = require('../../_data/market/prices.json');
const market = import('../../app/prices.mjs');
const refresh = import('../refresh-prices.mjs');
const records = refresh.then(module => module.readCatalogue());
const id = 'rolex-m126710blnr-0003';
const quote = rows.find(row => row.id === id);

test('each published quote matches an exact public variant and only its own reference article', async () => {
  const { validatePrices } = await refresh;
  const { familyPath, slug } = await import('../../watch-search/lookup.js');
  const catalogue = await records;
  validatePrices(rows, catalogue);
  const priced = new Set(rows.map(row => row.id));
  for (const row of rows) {
    const watch = catalogue.find(record => record.id === row.id);
    const path = familyPath(watch.maker, watch.collection) + slug(watch.reference);
    const source = readFileSync(join(__dirname, '../..', path, 'index.html'), 'utf8');
    const items = JSON.parse(source.match(/^items: (.+)$/m)[1]);
    for (const item of items) assert.equal(Boolean(item[6]), priced.has(item[0]), item[0]);
    const { variant, panel } = items.find(item => item[0] === row.id)[6];
    const { product_code, metal, dial, bezel, bracelet } = watch;
    assert.deepEqual(variant, JSON.parse(JSON.stringify({ product_code, metal, dial, bezel, bracelet })));
    assert.ok(panel.includes(row.source_url.replaceAll('&', '&amp;')));
    assert.ok(panel.includes('datetime="' + row.observed_date + '"'));

    const site = process.env.SITE_DIR || join(__dirname, '../../../pr_site');
    if (!process.env.SITE_DIR && !existsSync(site)) continue;
    const html = readFileSync(join(site, path, 'index.html'), 'utf8');
    const articles = [...html.matchAll(/<article class="directory-spec" id="([^"]+)"[\s\S]*?<\/article>/g)];
    const article = articles.find(([, key]) => key === row.id)[0];
    assert.ok(article.includes(panel));
    assert.ok(article.includes('data-variant="'));
    assert.ok(article.includes(row.source_url.replaceAll('&', '&amp;')));
    assert.ok(article.includes('datetime="' + row.observed_date + '"'));
    for (const [markup, key] of articles) assert.equal(markup.includes('class="market-prices"'), priced.has(key));
  }
});

test('a sibling bracelet, contradictory specs, missing identifiers and loose reference searches never match', async () => {
  const { priceIndex, pricePanel } = await market;
  const all = await records;
  const record = all.find(entry => entry.id === id);
  const sibling = all.find(entry => entry.reference === record.reference && entry.id !== id);
  const prices = priceIndex(all, [quote]);
  const saved = { catalogue_id: id, brand: record.maker, model: record.model, reference: record.reference,
    specs: { dial: record.dial, metal: record.metal, bezel: record.bezel, bracelet: record.bracelet } };
  assert.equal(prices.forWatch(saved), prices.forRecord(record));
  assert.equal(prices.forWatch(saved).value.cents, 1180000);
  assert.equal(prices.forRecord(sibling), null);
  for (const edit of [{ catalogue_id: sibling.id }, { catalogue_id: null }, { matched_by: 'none' },
    { reference: '126710GRNR' }, { product_code: sibling.product_code }, { specs: {} }, { dial_color: 'Blue' },
    ...['dial', 'metal', 'bezel', 'bracelet'].map(key => ({ specs: { ...saved.specs, [key]: 'Other' } }))]) {
    assert.equal(prices.forWatch({ ...saved, ...edit }), null, JSON.stringify(edit));
  }
  for (const key of ['id', 'product_code', 'metal', 'dial', 'bezel']) {
    assert.equal(priceIndex(all, [{ ...quote, [key]: 'Other' }]).forRecord(record), null);
  }
  assert.match(pricePanel(null), /No verified prices yet/);
});

test('daily ranges and median values distinguish sold prices, listings, retail and historical observations', async () => {
  const { priceIndex, pricePanel } = await market;
  const record = (await records).find(entry => entry.id === id);
  const sample = (price_type, price_usd, observed_date = '2025-03-01') =>
    ({ ...quote, price_type, price_usd, observed_date });
  const points = [sample('listing', 7000), sample('listing', 7350.25), sample('retail', 8500),
    sample('retail', 9500), sample('msrp', 10000), sample('listing', 4500, '2024-01-01')];
  const summary = priceIndex([record], points).forRecord(record);
  assert.equal(summary.groups.get('listing').range, '$7,000 to $7,350.25');
  assert.equal(summary.groups.get('retail').range, '$8,500 to $9,500');
  assert.deepEqual(summary.value, { cents: 717513, label: 'Asking', tracked: true });
  const sold = priceIndex([record], [...points, sample('sold', 5980)]).forRecord(record);
  assert.deepEqual(sold.value, { cents: 598000, label: 'Sold', tracked: true });
  const panel = pricePanel(sold);
  assert.match(panel, /Secondary Market · Sold/);
  assert.match(panel, /Secondary Market · Asking/);
  assert.match(panel, /Jan 1, 2024/);
  assert.equal(panel.match(/<a href=/g).length, points.length + 1);
  assert.doesNotMatch(panel.replace(/<[^>]*>/g, ''), /[–—]| - /);
});

test('offline refresh requires public USD evidence and rejects conflicts without mutating the original', async () => {
  const { mergeObservations } = await refresh;
  const record = (await records).find(row => row.id === id);
  const batch = { ...quote, observed_date: '2025-12-02', reference: record.reference, bracelet: record.bracelet,
    currency: 'USD', public_page: true, terms_permit: true, robots_permit: true };
  const merge = (edit, previous = [quote]) => mergeObservations(previous, [{ ...batch, ...edit }], [record]);
  const updated = merge({});
  assert.equal(updated.length, 2);
  assert.deepEqual(updated, merge({}, updated));
  assert.ok(!('currency' in updated[1]));
  assert.throws(() => merge({ price_usd: 1 }, updated), /overwrite/);
  for (const edit of [{ price_usd: 0 }, { price_usd: 10.001 }, { observed_date: '2025-02-30' },
    { observed_date: '2999-01-01' }, { source_url: 'javascript:alert(1)' }, { source_url: 'https://www.rolex.com.evil.test/item' },
    { source_url: 'https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-0002' },
    { currency: 'EUR' }, { condition: 'preowned' }, { price_type: 'unknown' }, { public_page: false },
    { robots_permit: false }, { terms_permit: null }, { reference: '126710' }, { bracelet: undefined },
    { product_code: 'M126710BLNR-0002' }, { metal: '' }, { dial: 'Blue' }, { bezel: undefined }]) {
    assert.throws(() => merge(edit), undefined, JSON.stringify(edit));
  }
  const sale = { price_type: 'sold', source_url: 'https://www.ebay.com/itm/12345', source_name: 'eBay', condition: 'preowned' };
  assert.equal(merge(sale).at(-1).price_type, 'sold');
  assert.throws(() => merge({ ...sale, source_url: 'https://www.ebay.com/sch/i.html' }));
  assert.equal(updated.length, 2);
});
