const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const load = import('../build-browse-pages.mjs');
const root = resolve(__dirname, '../..');

const items = html => JSON.parse(html.match(/^items: (.+)$/m)?.[1] ?? '[]');
const watchIds = html => items(html).map(item => item[0]);

const retiredWatchPages = JSON.parse(require('node:fs').readFileSync(resolve(root, '_tools/retired-watch-pages.json'), 'utf8'));
const redirects = new Map([
  ['rolex/cosmograph-daytona/page/6/index.html', '/watches/rolex/cosmograph-daytona/page/5/'],
  ['rolex/datejust/page/7/index.html', '/watches/rolex/datejust/page/6/'],
  ...retiredWatchPages.map(({ path, target }) => [path.slice('watches/'.length), target])
]);

test('the generated watch directory is current and stays within both byte budgets', async () => {
  const { build, measure, output, readPages } = await load;
  const destination = await fs.mkdtemp(join(tmpdir(), 'browse-pages-'));
  try {
    await build(destination);
    await build(destination);
    const [actual, committed] = await Promise.all([readPages(destination), readPages(output)]);
    assert.deepEqual([...committed.keys()], [...actual.keys()]);
    for (const [path, html] of actual) assert.equal(committed.get(path), html, path + ' is stale');
    measure(committed);
    assert.throws(() => measure(new Map([['too-large.html', 'A'.repeat(16000)]])), /page budget/);
    const tooManyPages = new Map(Array.from({ length: 7000 }, (_, n) => [n + "/index.html", "a".repeat(6000)]));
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
  const expectedModelRows = new Map();
  for (const { name, files } of brands) {
    routes.add(brandPath(name));
    // Brand pages with many model families are paginated at /watches/<brand>/page/N/.
    for (let n = 2; pages.has(brandPath(name).slice('/watches/'.length) + 'page/' + n + '/index.html'); n++) {
      routes.add(brandPath(name) + 'page/' + n + '/');
    }
    const records = (await Promise.all(files.map(file => json(file)))).flat();
    for (const record of records) {
      const family = familyPath(name, record.collection);
      routes.add(family);
      if (!expectedModelRows.has(family)) expectedModelRows.set(family, []);
      expectedModelRows.get(family).push(record.id);
      const route = family + slug(record.reference) + '/';
      routes.add(route);
      const html = pages.get(route.slice('/watches/'.length) + 'index.html');
      assert.match(html, /robots: "noindex,follow"/);
      assert.match(html, /sitemap: false/);
      const item = items(html).find(([id]) => id === record.id);
      assert.ok(item, record.id);
      assert.deepEqual(item.slice(1, 5), [record.model || record.collection, record.checked_on,
        record.source_url, record.product_code]);
      for (const value of item[5]) assert.doesNotMatch(value, / - |[–—]/);
    }
  }
  for (const [family, expected] of expectedModelRows) {
    const covered = [];
    let url = family;
    let previous;
    while (url) {
      const html = pages.get(url.slice('/watches/'.length) + 'index.html');
      assert.ok(html, 'Missing reference list at ' + url);
      assert.doesNotMatch(html, /noindex/);
      assert.ok(html.includes('{% include watch-rows.html %}'));
      covered.push(...watchIds(html));
      if (previous) assert.equal(html.match(/rel="prev" href="([^"]+)"/)?.[1], previous);
      const next = html.match(/rel="next" href="([^"]+)"/)?.[1];
      if (next) {
        assert.ok(!routes.has(next), 'Invalid or circular pagination link ' + next);
        routes.add(next);
      }
      previous = url;
      url = next;
    }
    assert.deepEqual(covered.sort(), expected.sort(), family);
  }
  for (const [path, target] of redirects) {
    const html = pages.get(path);
    assert.ok(html, path + ' was removed');
    assert.ok(html.includes('watch_redirect: "' + target + '"'));
    assert.ok(html.includes('sitemap: false'));
    assert.ok(html.includes('robots: "noindex,follow"'));
    assert.ok(!html.includes('class="directory-row"'));
    assert.ok(routes.has(target), target + ' is not a populated page');
    routes.add('/watches/' + path.replace(/index\.html$/, ''));
  }
  const frontMatterValue = (html, key) => html.match(new RegExp('^' + key + ': "(.+)"$', 'm'))?.[1];
  assert.equal(pages.size, routes.size);
  for (const key of ['permalink', 'title', 'description']) {
    const values = [...pages.values()].map(html => frontMatterValue(html, key));
    assert.equal(new Set(values).size, pages.size, key);
    if (key === 'title') for (const title of values) assert.doesNotMatch(title, / - |[–—]/);
    assert.ok(values.every(Boolean), key);
    if (key === 'permalink') assert.deepEqual(new Set(values), routes);
  }
  assert.ok(pages.has('omega/speedmaster/310-20-42-50-02-001/index.html'));
  assert.ok(pages.has('rolex/gmt-master-ii/index.html'));
  assert.doesNotMatch(pages.get('rolex/submariner/index.html'), /What the letters mean/);
  assert.doesNotMatch(pages.get('rolex/submariner/index.html'), /robots:/);
});

test('directory photos appear only on matching product rows', async () => {
  const { createPages } = await load;
  const pages = await createPages();
  const manifest = JSON.parse(await fs.readFile(join(root, 'watch-search/data/photos.json'), 'utf8'));
  const { eligiblePhoto } = await import('../../watch-search/photos.js');
  const thumbs = new Map(Object.entries(manifest.photos).filter(([id]) => eligiblePhoto(manifest, id))
    .map(([, photo]) => [photo.watch.product_code, photo.thumb]));
  let rolesorCount = 0;
  for (const [path, html] of pages) {
    assert.doesNotMatch(html, /Photo shows the .* family/i, path);
    for (const figure of html.matchAll(/<figure class="directory-photo">([\s\S]*?)<\/figure>/g)) {
      assert.match(figure[1], /src="\/assets\/img\/models\/silhouette-[a-z]+\.svg"/, path);
    }
    for (const tile of html.matchAll(/<a class="watch-tile"[^>]*><img src="([^"]+)"/g)) {
      assert.match(tile[1], /\/silhouette-[a-z]+\.svg$/, path);
    }
    if (!html.includes('{% include watch-rows.html %}')) continue;
    let pageRolesor = 0;
    for (const [id, , , , , , src] of items(html)) {
      const code = id.startsWith('rolex-') ? id.slice('rolex-'.length).toUpperCase() : '';
      const thumb = thumbs.get(code);
      if (thumb) assert.equal(src, thumb, id);
      else assert.match(src, /\/silhouette-[a-z]+\.svg$/, id);
      if (src.endsWith('/sea-dweller-thumb.webp')) {
        assert.equal(code, 'M126603-0001');
        pageRolesor++;
      }
    }
    rolesorCount += pageRolesor;
  }
  assert.equal(rolesorCount, Number(thumbs.has('M126603-0001')));
});

test('rendered directory uses the site layout and page-specific eBay tracking', async t => {
  const workflowSite = resolve(root, '../pr_site');
  const site = process.env.SITE_DIR ?? (existsSync(join(workflowSite, 'watches/index.html')) ? workflowSite : undefined);
  if (!site) {
    t.skip('Set SITE_DIR to verify the Jekyll output.');
    return;
  }
  const built = resolve(site);
  const { measure, readPages } = await load;
  const pages = await readPages(join(built, 'watches'));
  measure(pages, { report: true, source: false });
  const source = await readPages(join(root, 'watches'));
  assert.deepEqual([...pages.keys()], [...source.keys()]);
  for (const [path, html] of pages) {
    const input = source.get(path);
    const records = items(input);
    const isReference = input.includes('watch_reference:');
    const blocks = [...html.matchAll(isReference
      ? /<article class="directory-spec" id="([^"]+)"[\s\S]*?<\/article>/g
      : /<li class="directory-row" id="([^"]+)"[\s\S]*?<\/li>/g)];
    assert.deepEqual(blocks.map(match => match[1]), watchIds(input), path);
    const twoTone = /(?:rolex-sea-dweller|sea-dweller-thumb)\.webp/g;
    const expected = isReference ? 0 : records.filter(row => row[6].endsWith('/sea-dweller-thumb.webp')).length;
    assert.equal([...html.matchAll(twoTone)].length, expected, path);
    for (const [index, [block, id]] of blocks.entries()) {
      const [, , checked, , code, , thumb] = records[index];
      assert.ok(block.includes('<time>' + checked + '</time>'), id);
      if (isReference) assert.ok(block.includes('<h3>' + code + '</h3>'), id);
      else assert.ok(block.includes('src="' + thumb + '"'), id);
    }
  }
  const sitemap = await fs.readFile(join(built, 'sitemap.xml'), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/mrtictoctalk\.com\/watches\/rolex\/submariner\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/mrtictoctalk\.com\/collector-vault\/<\/loc>/);
  assert.doesNotMatch(sitemap, /<loc>https:\/\/mrtictoctalk\.com\/(?:watch-search|search)\/<\/loc>/);
  assert.doesNotMatch(sitemap, /<loc>https:\/\/mrtictoctalk\.com\/watches\/[^/]+\/[^/]+\/[^/]+\/<\/loc>/);
  for (const [path, target] of redirects) {
    const html = pages.get(path);
    const canonicals = [...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(canonicals, ['https://mrtictoctalk.com' + target]);
    assert.match(html, /<meta name="robots" content="noindex,follow">/);
    assert.ok(html.includes('<meta http-equiv="refresh" content="0; url=' + target + '">'));
    assert.ok(!sitemap.includes('<loc>https://mrtictoctalk.com/watches/' + path.replace(/index\.html$/, '') + '</loc>'));
    assert.ok(sitemap.includes('<loc>https://mrtictoctalk.com' + target + '</loc>'));
  }
  const robots = await fs.readFile(join(built, 'robots.txt'), 'utf8');
  assert.doesNotMatch(robots, /Disallow: \/(?:watch-search|search|watches)\//);
  const reference = pages.get('rolex/submariner/126610ln/index.html');
  assert.match(reference, /<meta name="robots" content="noindex,follow">/);
  assert.match(reference, /href="https:\/\/www\.rolex\.com\//);
  const model = pages.get('rolex/submariner/index.html');
  assert.match(model, /Related Journal posts/);
  assert.doesNotMatch(pages.get('rolex/padellone/index.html'), /Related Journal posts/);
  assert.match(model, /<li class="directory-row" id="rolex-m126610ln-0001"/);
  assert.match(model, /<a href="\/watches\/rolex\/submariner\/126610ln\/">126610LN<\/a>/);
  for (const html of [pages.get('index.html'), model, reference]) {
    assert.match(html, /<footer class="site-footer">/);
    assert.match(html, /<main[^>]*>[\s\S]*?data-watch-search="browse"[\s\S]*?id="browse-query"/);
    assert.equal((html.match(/id="header-query"/g) ?? []).length, 1);
    assert.equal((html.match(/id="browse-query"/g) ?? []).length, 1);
    assert.match(html, /<link rel="canonical" href="https:\/\/mrtictoctalk\.com\/watches\//);
    const description = html.match(/<meta name="description" content="([^"]+)"/)?.[1];
    assert.ok(description);
    assert.ok(html.includes('property="og:description" content="' + description + '"'));
    assert.ok(html.includes('name="twitter:description" content="' + description + '"'));
    const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)[1];
    const metadata = [...html.matchAll(/<script type="application\/ld\+json">([^]*?)<\/script>/g)]
      .map(match => JSON.parse(match[1])).find(value => value['@type'] === 'WebPage');
    assert.equal(metadata.url, canonical);
    assert.ok(metadata.headline && metadata.description && metadata.image);
    assert.match(html, /gtag\('config',/);
    assert.match(html, /<meta name="referrer" content="strict-origin">/);
  }

  const affiliate = html => [...html.replaceAll('&amp;', '&').matchAll(/href="(https:\/\/www\.ebay\.com\/sch\/i\.html[^"]+)"/g)]
    .map(match => new URL(match[1]));
  const original = await fs.readFile(join(built, 'rolex-sea-dweller-vs-submariner/index.html'), 'utf8');
  const campaign = affiliate(original).find(url => url.searchParams.get('_nkw') === 'rolex submariner 124060');
  assert.ok(campaign?.searchParams.get('campid'), 'Expected the original site campaign');
  const ids = new Set();
  for (const [path, html] of pages) {
    for (const url of affiliate(html)) {
      const customid = 'watches-' + path.replace('/index.html', '').replaceAll('/', '-');
      assert.equal(url.searchParams.get('campid'), campaign.searchParams.get('campid'));
      assert.equal(url.searchParams.get('customid'), customid);
      assert.ok(![...url.searchParams.keys()].some(key => key.startsWith('utm_')));
      ids.add(customid);
    }
  }
  assert.ok(ids.has('watches-rolex-submariner'));
  assert.ok(ids.has('watches-rolex-sea-dweller'));
  assert.equal(affiliate(model)[0].searchParams.get('_nkw'), campaign.searchParams.get('_nkw'));

  // /watches/ defers variant price data to /app/observations.json so raw HTML stays slim for crawlers.
  const directoryIndex = pages.get('index.html');
  assert.ok(Buffer.byteLength(directoryIndex) < 100_000,
    'Built /watches/index.html should stay under 100 KB raw HTML, got ' + Buffer.byteLength(directoryIndex) + ' bytes');
  assert.doesNotMatch(directoryIndex, /id="tier-data"/);
  assert.match(directoryIndex, /<h1>Watch Brands<\/h1>/);
  assert.match(directoryIndex, /const source = "\/app\/observations\.json";/);
  assert.match(directoryIndex, /fetch\(source, \{ credentials: 'omit' \}/);
  const { brands } = JSON.parse(await fs.readFile(join(root, 'watch-search/data/index.json'), 'utf8'));
  const { brandPath } = await import('../../watch-search/lookup.js');
  for (const { name } of brands) {
    assert.ok(directoryIndex.includes('href="' + brandPath(name) + '"'), 'Missing brand link for ' + name);
  }
});

test('/watches/ index defers variant price JSON to /app/observations.json', async () => {
  const { createPages } = await load;
  const pages = await createPages();
  const indexHtml = pages.get('index.html');
  assert.match(indexHtml, /\{% include market-tiers\.html src="\/app\/observations\.json" %\}/);
  assert.doesNotMatch(indexHtml, /\{% include market-tiers\.html %\}/);
  const includeHtml = await fs.readFile(join(root, '_includes/market-tiers.html'), 'utf8');
  assert.match(includeHtml, /\{%-?\s*if include\.src\s*%\}/);
});
