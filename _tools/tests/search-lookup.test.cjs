const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');

const root = resolve(__dirname, '../..');
const json = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const manifest = json('watch-search/data/index.json');
const records = manifest.brands.flatMap(brand => brand.files.flatMap(file => json('watch-search/data/' + file)));
const nicknames = json('watch-search/lookup/nicknames.json');
const modulePromise = import('../../watch-search/lookup.js');
const engine = modulePromise.then(api => api.createLookup(records, nicknames));
const run = async (query, options) => (await engine).query(query, options);
const ids = result => result.watches.map(record => record.id);
const fromFamily = (maker, family) => records.filter(record => record.maker === maker && record.collection === family);

test('a brand query groups model families and computes their counts from the catalogue', async () => {
  const result = await run('Rolex');
  const rolex = records.filter(watch => watch.maker === 'Rolex');
  assert.equal(result.brandOnly, true);
  assert.deepEqual(result.brands, [{ maker: 'Rolex', count: rolex.length }]);
  assert.equal(result.models.length, new Set(rolex.map(record => record.collection)).size);
  for (const { family, count } of result.models) assert.equal(count, fromFamily('Rolex', family).length);
});

test('full references and maker codes survive punctuation, spacing and other query words', async () => {
  for (const query of ['Rolex Submariner 126610LN', '126610LN', '126610 LN', '126610-ln', '126610ln', 'm126610ln-0001']) {
    assert.deepEqual(ids(await run(query)), ['rolex-m126610ln-0001'], query);
  }
  for (const query of ['Omega speedmaster 310.20.42.50.02.001', '310 20 42 50 02 001']) {
    assert.deepEqual(ids(await run(query)), ['omega-31020425002001'], query);
  }
  const contradiction = await run('Omega Sea 126610LN');
  assert.deepEqual(ids(contradiction), ['rolex-m126610ln-0001']);
  assert.deepEqual(contradiction.ignored, ['omega', 'sea']);
  assert.deepEqual(ids(await run('126610 41')), ids(await run('126610')));
});

test('reference prefixes start at the beginning and no digit receives typo matching', async () => {
  assert.deepEqual((await run('126610')).watches.map(record => record.reference).sort(), ['126610LN', '126610LV']);
  const prefix = (await run('12661')).watches;
  assert.ok(prefix.length && prefix.every(record => record.reference.startsWith('12661')));
  for (const query of ['26610', '1267100', '126610LX', '126611', '310.20.42.50.02.002', 'zzzz 000000']) {
    assert.deepEqual(ids(await run(query)), [], query);
  }
});

test('Roman, written and Arabic numerals match, along with size, order and joined names', async () => {
  const expected = fromFamily('Rolex', 'GMT-Master II').map(record => record.id).sort();
  for (const query of ['GMT 2', 'GMT II', 'gmt two', 'GMT Master 2', 'GMT Master two', 'gmt-master 2', 'GMT-Master II', 'gmtmaster ii']) {
    assert.deepEqual(ids(await run(query)).sort(), expected, query);
  }
  assert.deepEqual(ids(await run('Submariner Rolex')), ids(await run('Rolex Submariner')));
  const watches = (await run('Rolex Submariner black 41mm')).watches;
  assert.ok(watches.length && watches.every(watch => watch.collection === 'Submariner' && watch.case_size_mm === 41));
  assert.deepEqual(ids(await run('Rolex Submariner black 41 mm')).sort(), watches.map(record => record.id).sort());
});

test('word corrections use Damerau distance, valid prefixes are preserved and unknown words are reported', async () => {
  const { correctionMessage, distance, titleOf, noMatch } = await modulePromise;
  assert.equal(distance('submarnier', 'submariner'), 1);
  assert.equal(titleOf(records.find(record => record.model === 'Rolex Deepsea')).split('Rolex').length, 2);
  const rolx = await run('Rolx');
  assert.equal(correctionMessage(rolx.corrections[0].label, rolx.corrections[0].original),
    "Showing results for Rolex. Search for 'rolx' instead?");
  assert.equal(rolx.brandOnly, true);
  assert.deepEqual(ids(await run('rolx', { autocorrect: false })), []);
  for (const [query, family] of [['submarnier', 'Submariner'], ['daytonna', 'Cosmograph Daytona'], ['speedmastar', 'Speedmaster']]) {
    const result = await run(query);
    assert.equal(result.corrections.length, 1, query);
    assert.ok(result.watches.length && result.watches.every(record => record.collection === family), query);
  }
  assert.deepEqual(ids(await run('Tolex')), []);
  assert.deepEqual((await run('date')).corrections, []);
  const ignored = await run('Submariner zzzz');
  assert.deepEqual(ignored.ignored, ['zzzz']);
  assert.deepEqual(ids(ignored), ids(await run('Submariner')));
  assert.deepEqual(ids(await run('Kermit')), ['rolex-16610lv']);
  assert.match(noMatch(manifest.brands), /checked against manufacturer information, authorized retailer listings and documented historical sources where available\.$/);
});

test('nicknames resolve to their listed references and do not admit the black Panda dial', async () => {
  const { createLookup, nicknameMessage } = await modulePromise;
  const pepsi = await run('Pepsi');
  assert.deepEqual(ids(pepsi), []);
  assert.equal(nicknameMessage(pepsi.nickname), "Pepsi is the fan name for Rolex GMT-Master II 126710BLRO. We don't list that one yet.");
  assert.equal(nicknameMessage((await run('Snoopy')).nickname), "Snoopy is a fan name for an Omega Speedmaster. We don't list that one yet.");
  assert.deepEqual((await run('Batman')).watches.map(record => record.reference).sort(), ['116710BLNR', '126710BLNR', '126710BLNR']);
  assert.deepEqual(ids(await run('Batgirl')), ['rolex-m126710blnr-0002']);
  assert.deepEqual(ids(await run('Panda')), ['rolex-m126500ln-0001']);
  assert.deepEqual((await run('Starbucks')).watches.map(record => record.reference), ['126610LV']);
  for (const nickname of nicknames) {
    const matches = createLookup(records, [nickname]).query(nickname.nickname);
    assert.equal(matches.nickname.available, nickname.listed, nickname.nickname);
  }
  const futurePepsi = { ...records.find(record => record.reference === '126710BLNR'), id: 'new', reference: '126710BLRO' };
  assert.deepEqual(ids(createLookup([...records, futurePepsi], nicknames).query('Pepsi')), ['new']);
});

test('punctuated collisions rank first and both brands remain grouped, with exact vintage and modern identifiers', async () => {
  const { createLookup } = await modulePromise;
  const sample = (id, maker, reference) => ({ id, maker, collection: 'Example', reference, product_code: reference });
  const fixture = createLookup([
    sample('first', 'Alpha', '357050'), sample('second', 'Beta', '3570.50'), sample('vintage', 'Alpha', '1002'),
    sample('blue', 'Alpha', '126710BLNR'), sample('red', 'Alpha', '126710BLRO')
  ]);
  assert.deepEqual(ids(fixture.query('3570.50')), ['second', 'first']);
  assert.deepEqual(ids(fixture.query('357050')), ['first', 'second']);
  assert.equal(fixture.query('3570.50').groupByBrand, true);
  assert.deepEqual(ids(fixture.query('1002')), ['vintage']);
  assert.deepEqual(ids(fixture.query('100')), []);
  for (const [reference, id] of [['126710BLNR', 'blue'], ['126710BLRO', 'red']]) {
    assert.deepEqual(ids(fixture.query(reference)), [id]);
  }
});

test('market data count comes from all three files and the directory keeps every current record', t => {
  const dir = '_data/market/';
  // Dated price observations repeat catalogue IDs and are separate from directory records.
  const rows = Object.fromEntries(['auctions', 'editorial', 'retail'].map(name => [name, json(dir + name + '.json')]));
  const all = Object.values(rows).flat();
  assert.equal(new Set(all.map(row => row.id)).size, all.length);
  if (!process.env.SITE_DIR) {
    t.diagnostic('Set SITE_DIR to verify rendered market records and chart observations.');
    return;
  }
  const html = readFileSync(resolve(process.env.SITE_DIR, 'market-intelligence/index.html'), 'utf8');
  const cards = [...html.matchAll(/<details class="data-record"[^>]*data-record-id="([^"]+)"[^>]*>([\s\S]*?)<\/details>/g)];
  assert.deepEqual(cards.map(match => match[1]).sort(), all.filter(row => !row.historical).map(row => row.id).sort());
  const chartData = html.match(/<script id="market-data" type="application\/json">(.*?)<\/script>/s);
  assert.deepEqual(JSON.parse(chartData[1]), rows);
  const app = readFileSync(resolve(process.env.SITE_DIR, 'app/index.html'), 'utf8');
  assert.ok(!app.includes('id="market-data"'));
  const prices = readFileSync(resolve(process.env.SITE_DIR, 'app/observations.json'), 'utf8');
  assert.deepEqual(JSON.parse(prices), json(dir + 'prices.json'));
  if (process.env.BASE_SITE_DIR) {
    const base = readFileSync(resolve(process.env.BASE_SITE_DIR, 'market-intelligence/index.html'), 'utf8');
    const originals = [...base.matchAll(/<details class="data-record"[^>]*data-record-id="([^"]+)"[^>]*>([\s\S]*?)<\/details>/g)];
    assert.deepEqual(cards.map(match => match.slice(1)), originals.map(match => match.slice(1)));
  }
});

test('the shared layout preserves affiliate origin referrers and excludes URLs containing typed queries', () => {
  const site = process.env.SITE_DIR ?? resolve(root, '../pr_site');
  const built = resolve(site, 'rolex-sea-dweller-vs-submariner/index.html');
  const html = readFileSync(existsSync(built) ? built : resolve(root, '_layouts/default.html'), 'utf8');
  assert.deepEqual([...html.matchAll(/<meta name="referrer" content="([^"]+)">/g)].map(match => match[1]), ['strict-origin']);
});

test('cached site chrome keeps the active links and analytics specific to each page', t => {
  const workflowSite = resolve(root, '../pr_site');
  const site = process.env.SITE_DIR ?? (existsSync(resolve(workflowSite, 'watch-search/index.html')) ? workflowSite : undefined);
  if (!site) {
    t.skip('Set SITE_DIR to verify the rendered layout.');
    return;
  }
  for (const [path, current, tracking] of [
    ['watch-search', '/watch-search/', false],
    ['collector-vault', '/collector-vault/', false],
    ['market-intelligence', '/market-intelligence/', true],
    ['search', null, false],
    ['about', '/about/', true]
  ]) {
    const html = readFileSync(resolve(site, path, 'index.html'), 'utf8');
    const header = html.match(/<header class="site-header">[\s\S]*?<\/header>/)?.[0];
    assert.ok(header, path);
    const active = [...header.matchAll(/<a [^>]*href="([^"]+)" aria-current="page"/g)].map(match => match[1]);
    assert.deepEqual([...new Set(active)], current ? [current] : [], path);
    assert.equal(html.includes("gtag('config',"), tracking, path);
    assert.match(html, /<footer class="site-footer">/);
  }
});

test('an "x" between two numbers is read as a size separator, so "32 x 50" finds the same watches as "32 50"', async () => {
  const twoSize = records.filter(record => typeof record.case_size_mm === 'string' && /^\d+(?:\.\d+)? x \d+(?:\.\d+)?$/.test(record.case_size_mm));
  assert.ok(twoSize.length, 'catalogue has two-dimension sizes');
  const spaced = await run('Hamilton 32 50');
  assert.ok(spaced.watches.length && spaced.watches.every(record => record.case_size_mm === '32 x 50'), 'Hamilton 32 50 returns the 32 x 50 watches');
  for (const query of ['Hamilton 32 x 50', 'Hamilton 32x50', 'Hamilton 32 X 50', 'Hamilton 32 × 50', 'Hamilton 32x 50']) {
    assert.deepEqual(ids(await run(query)).sort(), ids(spaced).sort(), query);
  }
  // Breguet "35 x 43" exists only once the catalogue branches are stacked on #67; check it when it is present.
  const breguet = records.filter(record => record.case_size_mm === '35 x 43');
  if (breguet.length) {
    const spaced = ids(await run('Breguet 35 43')).sort();
    assert.ok(spaced.length && (await run('Breguet 35 43')).watches.every(record => record.case_size_mm === '35 x 43'));
    for (const query of ['Breguet 35 x 43', 'Breguet 35x43', 'Breguet 35 \u00d7 43']) {
      assert.deepEqual(ids(await run(query)).sort(), spaced, query);
    }
  }
  // Every whole-number two-dimension size in the catalogue is found by typing it with "x", the same as with a space.
  const wholeSizes = new Set(twoSize.map(record => record.case_size_mm).filter(size => /^\d+ x \d+$/.test(size)));
  assert.ok(wholeSizes.size);
  for (const size of wholeSizes) {
    const [a, b] = size.split(' x ');
    assert.deepEqual(ids(await run(`${a} x ${b}`)).sort(), ids(await run(`${a} ${b}`)).sort(), size);
    assert.deepEqual(ids(await run(`${a}x${b}`)).sort(), ids(await run(`${a} ${b}`)).sort(), size);
  }
  // An "x" that is not between two numbers stays a word: brand collaborations such as "Timex" or "x" in a name are untouched.
  const { words } = await modulePromise;
  assert.deepEqual((await run('Rolex')).terms, words('Rolex'));
  assert.deepEqual((await run('32 x')).terms, words('32 x'));
});

test('decimal case-size parts such as "39.3" stay size terms, while dotted references such as NOMOS "701.1" still match', async () => {
  const { createLookup } = await modulePromise;
  const sample = [
    { id: 'cartier-wjcs0011', maker: 'Cartier', collection: 'Coussin de Cartier', model: 'Coussin de Cartier', reference: 'WJCS0011', product_code: 'WJCS0011', case_size_mm: '39.3 x 31.9' },
    { id: 'nomos-glashutte-393', maker: 'NOMOS Glashütte', collection: 'Orion', model: 'Orion neomatik champagne', reference: '393', product_code: '393', case_size_mm: 36.4 },
    { id: 'nomos-glashutte-319', maker: 'NOMOS Glashütte', collection: 'Orion', model: 'Orion 33 duo doré', reference: '319', product_code: '319', case_size_mm: 32.8 },
    { id: 'nomos-glashutte-701-1', maker: 'NOMOS Glashütte', collection: 'Club', model: 'Club', reference: '701.1', product_code: '701.1', case_size_mm: 36 }
  ];
  const lookup = createLookup(sample, []);
  const found = query => lookup.query(query).watches.map(record => record.id);
  for (const query of ['39.3 x 31.9', '39.3x31.9', '39.3 31.9', '39.3 × 31.9', 'Cartier 39.3 x 31.9']) {
    assert.deepEqual(found(query), ['cartier-wjcs0011'], query);
  }
  assert.deepEqual(found('393'), ['nomos-glashutte-393']);
  assert.deepEqual(found('319'), ['nomos-glashutte-319']);
  assert.deepEqual(found('701.1'), ['nomos-glashutte-701-1']);
  assert.deepEqual(found('NOMOS 701.1'), ['nomos-glashutte-701-1']);
  // Every decimal two-dimension size in the catalogue returns its own watches in the "a x b", "axb" and "a b" forms.
  for (const size of new Set(records.map(record => record.case_size_mm).filter(size => typeof size === 'string' && /\d\.\d/.test(size) && size.includes(' x ')))) {
    const [a, b] = size.split(' x ');
    const own = records.filter(record => record.case_size_mm === size).map(record => record.id);
    for (const query of [`${a} x ${b}`, `${a}x${b}`, `${a} ${b}`]) {
      const got = ids(await run(query));
      assert.ok(own.every(id => got.includes(id)), `${size} as "${query}"`);
    }
  }
  // Dotted references in the catalogue still find themselves.
  for (const record of records.filter(record => /\d\.\d/.test(record.reference ?? ''))) {
    assert.ok(ids(await run(record.reference)).includes(record.id), record.reference);
  }
});

test('a partial dotted reference such as Omega "310.20" still matches by reference prefix, while decimal size parts stay size terms', async () => {
  const dotted = records.filter(record => /^\d{3}\.\d{2}\./.test(record.reference ?? ''));
  assert.ok(dotted.length, 'catalogue has dotted references');
  const prefixesSeen = new Set(dotted.map(record => record.reference.slice(0, 6)));
  for (const prefix of prefixesSeen) {
    const matching = records.filter(record => (record.reference ?? '').startsWith(prefix + '.'));
    const own = matching.map(record => record.id);
    // Other makers (Doxa) also use dotted references, so the maker-scoped query only promises that maker's records.
    const ownOmega = matching.filter(record => record.maker === 'Omega').map(record => record.id);
    for (const [query, wanted] of [[prefix, own], [`Omega ${prefix}`, ownOmega]]) {
      const got = ids(await run(query));
      assert.ok(wanted.every(id => got.includes(id)), `${query} finds every reference starting ${prefix}`);
    }
  }
  for (const record of records.filter(record => /\d\.\d/.test(record.reference ?? ''))) {
    assert.ok(ids(await run(record.reference)).includes(record.id), record.reference);
  }
  // Decimal size parts are still size terms, including "21.5", whose digits start other references but are too short to be a reference prefix.
  const { createLookup } = await modulePromise;
  const sample = [
    { id: 'cartier-wjcs0011', maker: 'Cartier', collection: 'Coussin de Cartier', model: 'Coussin de Cartier', reference: 'WJCS0011', product_code: 'WJCS0011', case_size_mm: '39.3 x 31.9' },
    { id: 'longines-l5-200-0-71-0', maker: 'Longines', collection: 'DolceVita', model: 'DolceVita', reference: 'L5.200.0.71.0', product_code: 'L5.200.0.71.0', case_size_mm: '21.5 x 29' },
    { id: 'nomos-glashutte-393', maker: 'NOMOS Glashütte', collection: 'Orion', model: 'Orion', reference: '393', product_code: '393', case_size_mm: 36.4 },
    { id: 'nomos-glashutte-215', maker: 'NOMOS Glashütte', collection: 'Tangente', model: 'Tangente', reference: '215', product_code: '215', case_size_mm: 35 },
    { id: 'omega-310-20-42-50-02-001', maker: 'Omega', collection: 'Speedmaster', model: 'Speedmaster', reference: '310.20.42.50.02.001', product_code: '31020425002001', case_size_mm: 42 }
  ];
  const lookup = createLookup(sample, []);
  const found = query => lookup.query(query).watches.map(record => record.id).sort();
  for (const query of ['39.3 x 31.9', '39.3 31.9', '39.3x31.9']) assert.deepEqual(found(query), ['cartier-wjcs0011'], query);
  for (const query of ['21.5 x 29', '21.5 29']) assert.deepEqual(found(query), ['longines-l5-200-0-71-0'], query);
  assert.deepEqual(found('310.20'), ['omega-310-20-42-50-02-001']);
  assert.deepEqual(found('Omega 310.20'), ['omega-310-20-42-50-02-001']);
  assert.deepEqual(found('310.20.42'), ['omega-310-20-42-50-02-001']);
});

test('decimal collection names and decimal sizes with a spaced mm keep the results from before the Certina change', async () => {
  for (const query of ['Code 11.59', 'Audemars Piguet Code 11.59']) {
    const watches = (await run(query)).watches;
    assert.equal(watches.length, 91, query);
    assert.ok(watches.every(watch => watch.maker === 'Audemars Piguet' && /11\.59/.test(watch.collection + ' ' + watch.model)), query);
  }
  assert.equal((await run('Archimede SportTaucher 41.5 mm')).watches.length, 19);
  assert.equal((await run('Alpina Alpiner 37.5 mm')).watches.length, 6);
});

test('"GMT 2" returns only the Rolex GMT-Master II, with no Certina DS-X GMT watch matched through its 41.2 mm case', async () => {
  const expected = fromFamily('Rolex', 'GMT-Master II').map(record => record.id).sort();
  assert.equal(expected.length, 16);
  const watches = (await run('GMT 2')).watches;
  assert.deepEqual(watches.map(record => record.id).sort(), expected);
  assert.ok(!watches.some(watch => watch.maker === 'Certina'));
  assert.ok(records.some(record => record.maker === 'Certina' && record.model === 'DS-X GMT' && String(record.case_size_mm).includes('41.2')));
});

test('Batgirl requires Jubilee 126710BLNR, Batman requires Oyster BLNR, and Coke excludes Pepsi and all-black 16710', async () => {
  const { createLookup } = await modulePromise;
  const batgirl = await run('Batgirl');
  assert.deepEqual(ids(batgirl), ['rolex-m126710blnr-0002']);
  assert.ok(batgirl.watches.every(record => /jubilee/i.test(record.bracelet)), 'Batgirl matches Jubilee only');
  assert.equal(ids(batgirl).includes('rolex-m126710blnr-0003'), false, 'Batgirl must never match Oyster 126710BLNR');

  const batman = await run('Batman');
  assert.ok(ids(batman).includes('rolex-116710blnr') && ids(batman).includes('rolex-m126710blnr-0003'), 'Batman includes Oyster 116710BLNR and 126710BLNR');

  const base16710 = records.find(record => record.reference === '16710');
  const base16760 = records.find(record => record.reference === '16760');
  const base126710 = records.find(record => record.id === 'rolex-m126710blnr-0003');
  const synthetic = [
    { ...base126710, id: 'syn-blnr-oyster', bracelet: 'Oyster, three-piece solid links' },
    { ...base126710, id: 'syn-blnr-jubilee', bracelet: 'Jubilee, five-piece links' },
    { ...base16710, id: 'syn-16710-coke', bezel: 'Two-colour black and red 24-hour' },
    { ...base16710, id: 'syn-16710-pepsi', bezel: 'Two-colour blue and red 24-hour' },
    { ...base16710, id: 'syn-16710-black', bezel: 'Bezel rotatable, BLACK, 24-hour' },
    base16760
  ];
  const synLookup = createLookup(synthetic, nicknames);
  assert.deepEqual(ids(synLookup.query('Batgirl')), ['syn-blnr-jubilee']);
  // braceletPrefix filtering also isolates Oyster-only aliases cleanly
  const oysterOnlyLookup = createLookup(synthetic, [{ nickname: 'Batman', maker: 'Rolex', family: 'GMT-Master II', references: ['126710BLNR'], braceletPrefix: 'Oyster' }]);
  assert.deepEqual(ids(oysterOnlyLookup.query('Batman')), ['syn-blnr-oyster']);
  assert.deepEqual(ids(synLookup.query('Coke')).sort(), ['rolex-16760', 'syn-16710-coke']);
});
