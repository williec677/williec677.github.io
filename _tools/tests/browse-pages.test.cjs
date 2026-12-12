const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const load = import('../build-browse-pages.mjs');
const root = resolve(__dirname, '../..');

test('the generated watch directory is current and stays within both byte budgets', async () => {
  const { build, measure, output, readPages } = await load;
  const destination = await fs.mkdtemp(join(tmpdir(), 'browse-pages-'));
  try {
    await build(destination);
    const [actual, committed] = await Promise.all([readPages(destination), readPages(output)]);
    assert.deepEqual([...committed.keys()], [...actual.keys()]);
    for (const [path, html] of actual) assert.equal(committed.get(path), html, path + ' is stale');
    measure(committed);
    assert.throws(() => measure(new Map([['too-large.html', 'A'.repeat(8000)]])), /page budget/);
    const tooManyPages = new Map(Array.from({ length: 1000 }, (_, n) => [n + '/index.html', 'a'.repeat(6000)]));
    assert.throws(() => measure(tooManyPages), /total budget/);
  } finally {
    await fs.rm(destination, { recursive: true, force: true });
  }
});

test('every brand, family and reference has its own slug, title, description and indexing rules', async () => {
  const { createPages } = await load;
  const { brandPath, familyPath, slug } = await import('../../watch-search/lookup.js');
  const pages = await createPages();
  const json = async file => JSON.parse(await fs.readFile(join(root, 'watch-search/data', file), 'utf8'));
  const { brands } = await json('index.json');
  const routes = new Set(['/watches/']);
  for (const { name, files } of brands) {
    routes.add(brandPath(name));
    const records = (await Promise.all(files.map(file => json(file)))).flat();
    for (const record of records) {
      const family = familyPath(name, record.collection);
      routes.add(family);
      const route = family + slug(record.reference) + '/';
      routes.add(route);
      const html = pages.get(route.slice('/watches/'.length) + 'index.html');
      assert.match(html, /robots: "noindex,follow"/);
      assert.match(html, /sitemap: false/);
      assert.ok(html.includes('id="' + record.id + '"') || html.includes('href="#' + record.id + '"'));
    }
  }
  const frontMatterValue = (html, key) => html.match(new RegExp('^' + key + ': "(.+)"$', 'm'))?.[1];
  assert.equal(pages.size, routes.size);
  for (const key of ['permalink', 'title', 'description']) {
    const values = [...pages.values()].map(html => frontMatterValue(html, key));
    assert.equal(new Set(values).size, pages.size, key);
    assert.ok(values.every(Boolean), key);
    if (key === 'permalink') assert.deepEqual(new Set(values), routes);
  }
  assert.ok(pages.has('omega/speedmaster/310-20-42-50-02-001/index.html'));
  assert.ok(pages.has('rolex/gmt-master-ii/index.html'));
  assert.doesNotMatch(pages.get('rolex/submariner/index.html'), /What the letters mean/);
  assert.doesNotMatch(pages.get('rolex/submariner/index.html'), /robots:/);
});

test('production output respects the byte budget, excludes private search and reference URLs, and keeps maker links', async t => {
  const workflowSite = resolve(root, '../pr_site');
  const site = process.env.SITE_DIR ?? (existsSync(join(workflowSite, 'watches/index.html')) ? workflowSite : undefined);
  if (!site) {
    t.skip('Set SITE_DIR to verify the Jekyll output.');
    return;
  }
  const built = resolve(site);
  const { measure, readPages } = await load;
  const pages = await readPages(join(built, 'watches'));
  measure(pages, true);
  const sitemap = await fs.readFile(join(built, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/mrtictoctalk\.com\/watches\/rolex\/submariner\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/mrtictoctalk\.com\/collector-vault\/<\/loc>/);
  assert.doesNotMatch(sitemap, /<loc>https:\/\/mrtictoctalk\.com\/(?:watch-search|search)\/<\/loc>/);
  assert.doesNotMatch(sitemap, /<loc>https:\/\/mrtictoctalk\.com\/watches\/[^/]+\/[^/]+\/[^/]+\/<\/loc>/);
  const robots = await fs.readFile(join(built, 'robots.txt'), 'utf8');
  assert.doesNotMatch(robots, /Disallow: \/(?:watch-search|search|watches)\//);
  const reference = pages.get('rolex/submariner/126610ln/index.html');
  assert.match(reference, /<meta name="robots" content="noindex,follow">/);
  assert.match(reference, /href="https:\/\/www\.rolex\.com\//);
  const model = pages.get('rolex/submariner/index.html');
  assert.match(model, /Related Journal posts/);
  assert.doesNotMatch(pages.get('rolex/padellone/index.html'), /Related Journal posts/);
  const original = await fs.readFile(join(built, 'rolex-sea-dweller-vs-submariner/index.html'), 'utf8');
  const affiliate = model.match(/href="(https:\/\/www\.ebay\.com\/sch\/i\.html[^"]+)"/)?.[1];
  assert.ok(affiliate && original.replaceAll('&amp;', '&').includes(affiliate), 'The model page must reuse the existing affiliate destination');
  assert.doesNotMatch(affiliate, /utm_/i);
});
