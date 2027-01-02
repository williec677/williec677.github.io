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
  const { checkIndex } = await refresh;
  const { familyPath, slug } = await import('../../watch-search/lookup.js');
  const catalogue = await records;
  await checkIndex(rows, catalogue);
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
    specs: { size: record.case_size_mm + ' mm', dial: record.dial, metal: record.metal, bezel: record.bezel, bracelet: record.bracelet } };
  assert.equal(prices.forWatch(saved), prices.forRecord(record));
  assert.equal(prices.forWatch(saved).value.cents, Math.round(quote.price_usd * 100));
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

const original = require('../../data/market/'+id+'.json')[0];
const today = new Date().toISOString().slice(0,10);
function listing(n, price_usd = 8000) {
  return {...original, price_usd, observed_date:today, price_type:'listing', title:'Original watch',
    source_name:'Jomashop', source_url:'https://www.jomashop.com/watch/'+n};
}
const reviewed = row => ({...row,currency:'USD',public_page:true,terms_permit:true,robots_permit:true});

test('exact public USD evidence, approved sources and completed auction terms', async () => {
  const {mergeObservations} = await refresh;
  const record = (await records).find(r=>r.id===id);
  const merge = edit=>mergeObservations([original],[reviewed({...listing(1),...edit})],[record]);
  assert.equal(merge({}).length,2);
  for (const edit of [{brand:'Other'},{case_size_mm:41},{bracelet:undefined},{reference:'126710'},
    {dial:'Blue'},{product_code:'Other'},{bezel:undefined},{metal:''},{condition:'preowned'},
    {price_usd:5309},{price_usd:8000.001},{observed_date:'2025-02-30'},{observed_date:'2020-01-01'},
    {observed_date:'2999-01-01'},{source_url:'javascript:alert(1)'},{price_type:'retail'},
    ...['replica','aftermarket','custom','parts','box only','two-tone','rolesor','eBay Browse API','Chrono24','WatchCharts'].map(title=>({title})),
    ...['www.ebay.com','www.chrono24.com','watchcharts.com','www.jomashop.com.evil.test'].map(h=>({source_url:'https://'+h+'/item'}))])
    assert.throws(()=>merge(edit),undefined,JSON.stringify(edit));
  for (const edit of [{public_page:false},{robots_permit:false},{terms_permit:false},{currency:'EUR'}])
    assert.throws(()=>mergeObservations([original],[{...reviewed(listing(1)),...edit}],[record]));
  const lot = {price_type:'sold',source_url:'https://www.phillips.com/detail/lot',source_name:'Phillips'};
  assert.throws(()=>merge(lot));
  assert.throws(()=>merge({...lot,completed:true}));
  assert.equal(merge({...lot,completed:true,buyer_premium:'included'}).length,2);
});

test('independent buckets, robust range, duplicate removal, confidence, swings and failed sources', async ()=>{
  const {summarize} = await import('../market-summary.mjs');
  const {pricePanel} = await market;
  const prior = [1,2,3].map(n=>({...listing(n,6800),observed_date:new Date(Date.now()-8*86400000).toISOString().slice(0,10)}));
  const history = [original,...prior,listing(1),listing(1),listing(2,8100),listing(3,8200),listing(4,50000),
    {...listing(5),condition:'watch_only'}];
  const groups = summarize(history);
  const asking = groups.find(r=>r.median);
  assert.equal(asking.median,810000);
  assert.equal(asking.count,3);
  assert.equal(asking.alert,'Weekly swing');
  assert.equal(groups.find(r=>r.condition==='watch_only').median,undefined);
  assert.ok(summarize(history,['Jomashop']).every(r=>!r.median));
  const html = pricePanel({groups});
  assert.match(html,/Low confidence/);
  assert.match(html,/No verified comps yet/);
  let plainText = '';
  for (let i = 0, inTag = false; i < html.length; i++) {
    const ch = html[i];
    if (ch === '<') inTag = true;
    else if (ch === '>') inTag = false;
    else if (!inTag) plainText += ch;
  }
  assert.doesNotMatch(plainText, /[-–—]/);
});

test('confidence thresholds, premium separation and stale observations use eligible comps only', async () => {
  const {summarize} = await import('../market-summary.mjs');
  const {pricePanel} = await market;
  const asOf = Date.parse(today);
  const atAge = days => new Date(asOf - days*86400000).toISOString().slice(0,10);
  const maker = {...original,observed_date:atAge(10)};
  const listings = Array.from({length:10},(_,i)=>listing(i,8000+i));
  for (const [size,badge] of [[2,null],[3,'Low'],[4,'Low'],[5,'Medium'],[9,'Medium'],[10,'High']]) {
    const groups = summarize([maker,...listings.slice(0,size)],[],asOf);
    const html = pricePanel({groups});
    if (badge) assert.ok(html.includes(badge+' confidence'));
    else assert.doesNotMatch(html,/Median|confidence/);
  }
  const sold = listings.map((r,i)=>({...r,price_type:'sold',completed:true,
    buyer_premium:i<2?'included':'excluded',source_name:'Phillips',source_url:'https://www.phillips.com/detail/'+i}));
  const groups = summarize([maker,...sold,...listings.map(r=>({...r,observed_date:atAge(91)}))],[],asOf);
  assert.equal(groups.find(r=>r.buyer_premium==='included').median,undefined);
  assert.equal(groups.find(r=>r.buyer_premium==='excluded').count,8);
  assert.equal(groups.find(r=>r.price_type==='listing').count,0);
  assert.match(pricePanel({groups}),/Buyer premium included/);
  const prior = listings.map(r=>({...r,observed_date:atAge(8),price_usd:6000}));
  assert.ok(summarize([maker,...prior,...listings],[],asOf).some(r=>r.alert==='Review required'));
});

test('reviewed import preserves evidence, ignores repeats and refuses changes to a dated price', async () => {
  const {mergeObservations} = await refresh;
  const record = (await records).find(r=>r.id===id);
  const batch = [reviewed(listing(1))];
  const previous = [{...original, observed_date:today}];
  const merged = mergeObservations(previous,batch,[record]);
  assert.equal(previous.length,1);
  assert.equal(merged.length,2);
  assert.deepEqual(mergeObservations(merged,batch,[record]),merged);
  assert.throws(()=>mergeObservations(merged,[reviewed(listing(1,9000))],[record]),/overwrite/);
  assert.throws(()=>mergeObservations(previous,[reviewed({...listing(1),observed_date:'2020-01-01'})],[record]),/Stale/);
});

test('Wave 11 official US maker pages are accepted only on their exact official host and path', async () => {
  const {validatePrices} = await refresh;
  const catalogue = await records;
  const cases = [
    ['Oris', 'https://www.oris.ch/en-US/product/watch/', [
      'https://www.oris.ch/en-GB/product/watch/aquis/aquis-date/x', 'https://www.oris.ch/de-CH/product/watch/aquis/aquis-date/x',
      'https://oris.ch/en-US/product/watch/aquis/aquis-date/x', 'https://www.oris.ch/en-US/product/strap/leather/x',
      'https://www.oris.ch.evil.test/en-US/product/watch/aquis/aquis-date/x']],
    ['Epos', 'https://epos.ch/en/product/', [
      'https://epos.ch/de/product/x/', 'https://epos.ch/fr/product/x/', 'https://www.epos.ch/en/product/x/',
      'https://epos.ch/en/product-category/timeless/', 'https://epos.ch.evil.test/en/product/x/']],
    ['Glycine', 'https://www.glycinewatches.com/products/', [
      'https://glycinewatches.com/products/x', 'https://www.glycinewatches.com/collections/x',
      'https://www.glycinewatches.ch/products/x', 'https://www.glycinewatches.com.evil.test/products/x']],
    ['Maurice Lacroix', 'https://www.mauricelacroix.com/us_en/', [
      'https://www.mauricelacroix.com/ch_de/watches/x.html', 'https://www.mauricelacroix.com/eu_en/watches/x.html',
      'https://mauricelacroix.com/us_en/watches/x.html', 'https://www.mauricelacroix.com.evil.test/us_en/watches/x.html']]
  ];
  for (const [maker, prefix, bad] of cases) {
    const published = rows.find(row => row.brand === maker && row.price_type === 'msrp' && row.source_url.startsWith(prefix));
    assert(published, 'Expected a published ' + maker + ' MSRP');
    const record = catalogue.find(r => r.id === published.id);
    const history = require('../../data/market/' + published.id + '.json');
    assert.equal(record.source_url, published.source_url);
    assert.doesNotThrow(() => validatePrices(history, [record]), maker);
    for (const source_url of bad)
      assert.throws(() => validatePrices(history.map(row => ({...row, source_url})), [{...record, source_url}]),
        undefined, maker + ' ' + source_url);
    assert.throws(() => validatePrices(history.map(row => ({...row, source_name: maker})), [record]), undefined, maker + ' source name');
  }
});

test('rectangular watches with a W x H case size string stay outside priced eligibility', async () => {
  const {validatePrices} = await refresh;
  const catalogue = await records;
  const rectangular = catalogue.filter(r => typeof r.case_size_mm === 'string');
  assert(rectangular.length > 0);
  const priced = new Set(rows.map(row => row.id));
  assert(rectangular.every(r => !priced.has(r.id)), 'No rectangular W x H watch may carry a price row');
  const sample = rows.find(row => row.brand === 'Herbelin');
  const target = rectangular.find(r => r.maker === 'Herbelin');
  const fake = {...sample, ...Object.fromEntries(['id','product_code','reference','metal','dial','bracelet'].map(k => [k, target[k]])),
    case_size_mm: target.case_size_mm, source_url: target.source_url};
  delete fake.count; delete fake.sources;
  assert.throws(() => validatePrices([fake], [target]), /Catalogue variant mismatch/);
});
