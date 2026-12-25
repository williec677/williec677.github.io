// Regression for PR #192 review: preloadCatalogue() resolves when the compact search index is ready,
// and observations.json arrives later. Home totals, verified valuations and the Wishlist must update
// once those prices arrive. A Vault locked or erased before observations.json resolves must not render private data.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' is defined');
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error('Could not extract ' + name);
}

function extrasHarness({ hidden = false, delay = 30 } = {}) {
  const calls = [];
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const record = { id: 'breitling-a10310121q1p1', compact: true, maker: 'Breitling' };
  const context = {
    catalogueExtrasRequest: undefined,
    photoData: undefined,
    observationsData: undefined,
    catalogue: {
      records: [record],
      byId: new Map([[record.id, record]]),
      hydrateRecords: async list => { for (const item of list) item.compact = false; calls.push('hydrate'); }
    },
    prices: undefined,
    progress: undefined,
    filters: undefined,
    priceIndex: () => ({ priced: true }),
    completion: () => ({ ids: new Set(), brands: new Map() }),
    setupFilters: () => ({}),
    byId: () => ({}),
    showBrandProgress() {},
    search() {},
    refreshBrowse() { calls.push('browse'); },
    updateBadges() {},
    scheduleResultPhotos() {},
    loadAllPhotoShards: undefined,
    photoShardLoadStarted: false,
    allPhotoShardsReady: false,
    state: { watches: [{ catalogue_id: record.id, brand: 'Breitling' }] },
    savedWishlistSafe: () => [],
    privateDataHidden: () => hidden,
    render() { calls.push('render'); },
    wishlist: { reload() { calls.push('wishlist'); } },
    refreshVisibleResultPrices() { calls.push('results'); },
    loadCatalogueTools: async () => {},
    loadPhotos: async () => ({}),
    fetch: async () => {
      await delayed;
      return { ok: true, json: async () => [{ id: record.id }] };
    },
    window: { setTimeout() {}, addEventListener() {} },
    calls,
    release: () => release(),
    delay
  };
  vm.createContext(context);
  vm.runInContext(extractFunction(read('app/app.js'), 'preloadCatalogueExtras') + '\nthis.preloadCatalogueExtras = preloadCatalogueExtras;', context);
  return context;
}

test('delayed observations redraw Home and Wishlist after prices arrive', async () => {
  const context = extrasHarness();
  const pending = context.preloadCatalogueExtras();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(context.calls.includes('render'), false, 'Home is not redrawn before observations.json resolves');
  context.release();
  await pending;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(context.prices, 'prices are set when observations.json resolves');
  assert.equal(context.calls.includes('hydrate'), false, 'saved watches are priced without fetching brand shards');
  assert.ok(context.calls.includes('render'), 'Home totals are redrawn once observations.json resolves');
  assert.ok(context.calls.includes('wishlist'), 'Wishlist is reloaded once observations.json resolves');
  assert.ok(context.calls.includes('results'), 'visible search price badges are refreshed once prices arrive');
});

test('delayed observations do not redraw private data when the Vault is locked or erased', async () => {
  const context = extrasHarness({ hidden: true });
  const pending = context.preloadCatalogueExtras();
  context.release();
  await pending;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(context.prices, 'prices can load while private data stays hidden');
  assert.equal(context.calls.includes('render'), false, 'locked or erased Vault does not render Home');
  assert.equal(context.calls.includes('wishlist'), false, 'locked or erased Vault does not reload the Wishlist');
  assert.equal(context.calls.includes('results'), false, 'locked or erased Vault does not redraw private result state');
});

test('compact catalogue brands include counts so brand progress meters can render', async () => {
  const { loadSearchCatalogue } = await import(pathToFileURL(path.join(root, 'app/catalogue-search.mjs')).href);
  const fetcher = async url => {
    const pathname = new URL(String(url)).pathname.replace(/^\/+/, '');
    const file = path.join(root, pathname);
    if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
  };
  const catalogue = await loadSearchCatalogue({ base: 'https://mrtictoctalk.com/app/app.js', fetcher });
  const index = JSON.parse(read('watch-search/data/index.json'));
  const alpina = catalogue.index.brands.find(brand => brand.name === 'Alpina');
  const expected = index.brands.find(brand => brand.name === 'Alpina');
  assert.equal(alpina.count, expected.count);
  assert.ok(catalogue.index.brands.every(brand => Number.isFinite(brand.count) && brand.count > 0));
});

function playwrightPath() {
  const candidates = [
    '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs',
    path.join(root, 'node_modules/playwright/index.mjs')
  ];
  return candidates.find(file => fs.existsSync(file));
}

test('browser: delayed observations update Home and Wishlist, and never reveal a locked or erased Vault', async t => {
  const modulePath = playwrightPath();
  const chrome = ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(file => fs.existsSync(file));
  if (!modulePath || !chrome) return t.skip('Playwright and Chrome are required for the delayed observations browser check.');
  const { chromium } = await import(pathToFileURL(modulePath).href);
  const layout = read('_layouts/vault-app.html');
  const body = read('app/index.html').replace(/^---[\s\S]*?---\s*/, '');
  const html = layout.replace(/\{\{(?! content)[^}]*\}\}/g, '').replace('{{ content }}', body);
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  let delayObs = 0;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://x').pathname;
    const send = (buf, type, wait = 0) => setTimeout(() => {
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(buf);
    }, wait);
    if (pathname === '/app/' || pathname === '/app') return send(html, 'text/html');
    if (pathname === '/app/observations.json') return send(fs.readFileSync(path.join(root, '_data/market/prices.json')), 'application/json', delayObs);
    const file = path.join(root, pathname.slice(1));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    send(fs.readFileSync(file), mime[path.extname(file)] || 'application/octet-stream');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox'] });
  const seed = page => page.evaluate(async () => {
    localStorage.setItem('mrtictoctalk:app-prefs:v1', JSON.stringify({ onboarded: true }));
    const { openCollection } = await import('/watch-search/collection-store.js');
    const { itemOf } = await import('/watch-search/collection-actions.js');
    const idx = await (await fetch('/watch-search/data/index.json')).json();
    let rec;
    for (const brand of idx.brands) for (const file of brand.files) {
      const rows = await (await fetch('/watch-search/data/' + file)).json();
      rec ??= rows.find(row => row.id === 'breitling-a10310121q1p1');
    }
    const db = openCollection();
    if (!db.load().watches.length) await db.add(itemOf(rec), db.load().revision);
    localStorage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([
      { id: 'wish-breitling', brand: 'Breitling', model: 'Lady Premier Automatic 36', reference: 'A10310121Q1P1', target: 600000, catalogue_id: 'breitling-a10310121q1p1' }
    ]));
  });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    await page.goto(origin + '/app/');
    await seed(page);
    const shardFiles = new Set(JSON.parse(read('watch-search/data/search-index.json')).shards);
    const shardRequests = [];
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      const file = pathname.split('/').pop();
      if (pathname.includes('/watch-search/data/brands/') || shardFiles.has(file)) shardRequests.push(pathname);
    });
    delayObs = 4000;
    await page.reload();
    await page.waitForTimeout(900);
    assert.equal(await page.locator('#total').textContent(), 'No value yet');
    await page.waitForFunction(() => document.getElementById('total').textContent === '$5,450', null, { timeout: 12000 });
    assert.match(await page.locator('#coverage').textContent(), /\$5,450 from verified prices/);
    await page.click('.tab-bar [data-open="wishlist"]');
    await page.waitForFunction(() => document.getElementById('wanted-watches').textContent.includes('At or below target'), null, { timeout: 8000 });
    assert.deepEqual(shardRequests, [], 'reload and delayed observations must not fetch brand shards');
    assert.equal(shardRequests.filter(url => url.includes('/watch-search/data/brands/')).length, 0);
    await context.close();

    const locked = await browser.newContext({ serviceWorkers: 'block' });
    const lockedPage = await locked.newPage();
    lockedPage.on('dialog', dialog => dialog.accept());
    delayObs = 0;
    await lockedPage.goto(origin + '/app/');
    await seed(lockedPage);
    await lockedPage.click('.tab-bar [data-open="more"]');
    await lockedPage.fill('#vault-passphrase', 'correct horse battery');
    await lockedPage.fill('#vault-passphrase-confirm', 'correct horse battery');
    await lockedPage.click('button:has-text("Turn on passphrase protection")');
    await lockedPage.waitForTimeout(1200);
    delayObs = 4500;
    await lockedPage.reload();
    await lockedPage.waitForSelector('#vault-lock-screen');
    await lockedPage.waitForTimeout(6500);
    assert.equal(await lockedPage.locator('#total').textContent(), 'No value yet');
    assert.equal(await lockedPage.evaluate(() => document.body.innerText.includes('Lady Premier')), false);
    await locked.close();

    const erased = await browser.newContext({ serviceWorkers: 'block' });
    const erasedPage = await erased.newPage();
    erasedPage.on('dialog', dialog => dialog.accept());
    delayObs = 0;
    await erasedPage.goto(origin + '/app/');
    await seed(erasedPage);
    delayObs = 5000;
    await erasedPage.reload();
    await erasedPage.waitForTimeout(700);
    await erasedPage.click('.tab-bar [data-open="more"]');
    await erasedPage.click('#erase-all');
    await erasedPage.click('#erase-continue');
    await erasedPage.fill('#erase-confirm-text', 'ERASE');
    await erasedPage.click('#erase-confirm');
    await erasedPage.waitForTimeout(6500);
    assert.equal(await erasedPage.locator('#total').textContent(), 'No value yet');
    assert.equal(await erasedPage.evaluate(() => document.body.innerText.includes('Lady Premier')), false);
    await erased.close();
  } finally {
    await browser.close();
    server.close();
  }
});
