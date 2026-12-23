// Proves the production safety check protects the site for catalogue changes and leaves unrelated pull requests alone.
// Every test builds a tiny throw-away git repository and two tiny sites, so no real site data is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { plan } from './public-build.mjs';
import { checkProduction, PUBLIC_STATIC } from './tools/check-production.mjs';
import { FORMAT, VERSION } from './verified.mjs';

const WORKFLOW = '.github/workflows/pr-checks.yml';
const checkoutBaseline = [
  '      - name: Check out the base branch',
  '        with:',
  '          ref: ${{ github.event.pull_request.base.sha }}',
  ''
].join('\n');
const workflow = checkoutBaseline + '      - name: Check catalogue fixtures and payload sizes\n        run: node a\n      - name: Compare and check\n        run: python b\n';
const NAV = '<a href="/watch-search/">Find a Watch</a>\n';
const verified = (id, over = {}, status = 'verified') => ({
  id, maker: 'Rolex', collection: 'Submariner', model: 'Submariner', reference: id.split('-')[1].replace('m', '').slice(0, 6), product_code: id.split('-')[1].toUpperCase() + '-0001',
  dial: 'Black', bezel: 'Rotatable', bracelet: 'Oyster', case_size_mm: 41, metal: 'Oystersteel',
  verification: { status, source_url: 'https://www.rolex.com/en-us/watches/submariner/' + id.split('-')[1], extracted_on: '2026-12-03', checked_on: '2026-12-03', checker: 'Second pass' },
  human_review: { status: 'reviewed', verdict: 'PASS', source_file: 'review.csv', reviewed_on: '2026-12-03' },
  ...over
});
const RECORDS = [verified('rolex-m124060-0001'), verified('rolex-m126610-0001')];
const sourceFile = records => ({ format: FORMAT, version: VERSION, maker: 'Rolex', records });
const outputsFor = records => plan([{ name: 'rolex.json', data: sourceFile(records) }]).outputs;
const pretty = value => (typeof value === 'string' ? value : JSON.stringify(value) + '\n');

async function put(root, path, text) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), pretty(text));
}
const html = body => '<nav>\n' + NAV + '<a href="/tools/">Tools</a>\n</nav>\n<p>' + body + '</p>\n';
const oldHandle = ['Facebook Mr.', 'Tictoctalk'].join(' ');
const baseSite = {
  'fake-rolex-tells/index.html': html(oldHandle),
  'index.html': html('Home'),
  'about/index.html': html('About'),
  'news/a-post/index.html': html('A post'),
  'reviews/index.html': html('Reviews'),
  'guides/index.html': html('Guides'),
  'market-intelligence/index.html': html('Market Intelligence'),
  'collector-vault-commercial/index.html': html('Commercial Vault'),
  'assets/js/market-explorer.js': 'console.log(1)\n',
  'assets/css/collector-products.css': 'body{}\n',
  'collector-vault/index.html': html('Vault'),
  'collector-vault/app.js': 'console.log(1)\n',
  'assets/site.css': 'body{}\n',
  'sitemap.xml': '<urlset><url><loc>https://mrtictoctalk.com/</loc></url><url><loc>https://mrtictoctalk.com/watch-search/</loc></url></urlset>\n',
  'search.json': [{ url: '/', title: 'Home' }],
  'feed.xml': '<feed><updated>one</updated></feed>\n'
};
async function writePublic(root, records = RECORDS, { extra = {}, skip = [] } = {}) {
  for (const name of PUBLIC_STATIC) if (!skip.includes(name)) await put(root, 'watch-search/' + name, name === 'index.html' ? html('Find') : '// ' + name + '\n');
  for (const { path, object } of outputsFor(records)) await put(root, 'watch-search/' + path, object);
  for (const [path, text] of Object.entries(extra)) await put(root, path, text);
}

// head: what the pull request changes in git. site: how the built site differs from production.
async function scenario({ head = async () => {}, site = async () => {}, source = RECORDS, sourceEdit, base, baseBuilt = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'check-production-'));
  const repo = join(dir, 'repo');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' });
  await mkdir(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  await put(repo, WORKFLOW, workflow);
  await put(repo, '_layouts/default.html', 'Original layout\n');
  await put(repo, 'fake-rolex-tells/index.html', oldHandle);
  await put(repo, 'about.md', 'About\n');
  await put(repo, '_catalogue_preview/verified/rolex.json', sourceFile(RECORDS));
  await put(repo, '_catalogue_preview/notes.md', 'Notes\n');
  if (base) await base(repo, put);
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const baseRef = git('rev-parse', 'HEAD').trim();
  await head(repo, put);
  if (sourceEdit) await put(repo, '_catalogue_preview/verified/rolex.json', sourceFile(source));
  git('add', '-A'); git('commit', '-q', '-m', 'head', '--allow-empty');
  const baseDir = join(dir, 'base_site');
  const siteDir = join(dir, 'pr_site');
  for (const root of [baseDir, siteDir]) {
    for (const [path, text] of Object.entries(baseSite)) await put(root, path, text);
    await writePublic(root);
    for (const [path, text] of Object.entries(baseBuilt)) await put(root, path, text);
  }
  await site(siteDir, put);
  const run = () => checkProduction({ baseSite: baseDir, previewSite: siteDir, baseRef, head: 'HEAD', cwd: repo });
  const done = () => rm(dir, { recursive: true, force: true });
  return { run, done };
}
const passes = async (options, expected) => {
  const s = await scenario(options);
  try { assert.deepEqual(Object.fromEntries(Object.entries(await s.run()).filter(([key]) => key in expected)), expected); } finally { await s.done(); }
};
const fails = async (options, pattern) => {
  const s = await scenario(options);
  try { await assert.rejects(s.run(), pattern); } finally { await s.done(); }
};
const catalogueEdit = async (repo, write) => write(repo, '_catalogue_preview/notes.md', 'Changed notes\n');
const regenerated = [...RECORDS, verified('rolex-m228238-0001')];

test('a catalogue update permits only the exact Facebook handle correction', async () => {
  const path = 'fake-rolex-tells/index.html';
  const corrected = 'Facebook MrTicTocTalk';
  const head = async (repo, write) => {
    await catalogueEdit(repo, write);
    await write(repo, path, corrected);
  };
  const site = (root, write) => write(root, path, html(corrected));
  await passes({ head, site }, { catalogue: true });
  await fails({ head: async (repo, write) => {
    await head(repo, write);
    await write(repo, path, corrected + ' extra');
  }, site }, /Unexpected branch change/);
  await fails({ head, site: (root, write) => write(root, path, html('extra')) }, /changed/);
});

test('a catalogue change with an unchanged site passes', async () => {
  await passes({ head: catalogueEdit }, { catalogue: true });
});

test('a catalogue change may regenerate /watch-search/ from the verified source', async () => {
  await passes({
    head: async (repo, write) => { await write(repo, '_catalogue_preview/verified/rolex.json', sourceFile(regenerated)); await writePublic(repo, regenerated); },
    source: regenerated,
    sourceEdit: true,
    site: async siteDir => writePublic(siteDir, regenerated)
  }, { catalogue: true });
});

test('production validates each Strap Finder photo against the built manifest and one verified configuration', async () => {
  const record = outputsFor(RECORDS)[1].object.find(row => row.reference === '124060');
  const { maker, collection, model, reference, product_code, metal, dial, bezel, bracelet } = record;
  const watch = { maker, collection, model, reference, product_code, metal, dial, bezel, bracelet };
  const photo = {
    watch, file: '/assets/img/models/rolex/submariner.webp', thumb: '/assets/img/models/rolex/submariner-thumb.webp',
    width: 640, height: 640, status: 'ok', kind: 'brand_cleared', checked_on: '2026-12-14',
    alt: 'Steel Rolex Submariner', credit: 'Rolex', author: 'Rolex', license: 'Approved use',
    license_url: 'https://www.rolex.com/legal-notice', source_url: record.source_url
  };
  const manifest = { format: 'mrtictoctalk.watch-photos', version: 2, photos: { submariner: photo }, takedown: [] };
  const id = 'rolex-submariner-124060';
  const listing = { id, brand: maker, model: model + ' 41', case: '41mm', stock: 'Oyster bracelet', refs: [reference] };
  const image = { watch, image: photo.file, image_alt: photo.alt, image_credit: photo.credit };
  const fixture = ({ listings = [listing], images = { [id]: image }, includeFile = true, includeManifest = true } = {}) => ({
    head: async (repo, write) => {
      await write(repo, '_tools/build-browse-pages.mjs', '// directory generation\n');
      await write(repo, '_data/photo_takedown.json', []);
      await write(repo, '_data/photo_manifest.json', [{ id: 'submariner', maker, watch }]);
      await write(repo, '_data/straps.json', listings);
      await write(repo, '_data/watch_images.json', images);
      if (includeManifest) await write(repo, 'watch-search/data/photos.json', manifest);
    },
    site: async (site, write) => {
      if (includeManifest) await write(site, 'watch-search/data/photos.json', manifest);
      if (includeFile) await write(site, photo.file.slice(1), 'WebP fixture');
      await write(site, photo.thumb.slice(1), 'Thumbnail fixture');
    }
  });
  await passes(fixture(), { catalogue: false });
  await fails(fixture({ includeManifest: false }), /require the verified photo manifest/);
  await fails(fixture({ includeFile: false }), /ENOENT.*submariner\.webp/);
  await fails(fixture({ listings: [{ ...listing, refs: [reference, '126610'] }] }), /exactly one reference/);
  await fails(fixture({ listings: [{ ...listing, model: 'Sea-Dweller 41' }] }), /mismatched model/);
  await fails(fixture({ listings: [{ ...listing, stock: 'Jubilee bracelet' }] }), /mismatched stock bracelet/);
  for (const field of ['model', 'product_code', 'metal', 'dial', 'bezel', 'bracelet']) {
    await fails(fixture({ images: { [id]: { ...image, watch: { ...watch, [field]: 'Different' } } } }),
      /mismatched catalogue identity/);
  }
  await fails(fixture({ images: { [id]: { ...image, image: '/assets/img/models/rolex/family.webp' } } }), /verified image file/);
  await fails(fixture({ listings: [listing, { ...listing, id: 'second-listing' }], images: { [id]: image, 'second-listing': image } }),
    /reuses a Strap Finder photo/);
});

test('unrelated pull requests are not limited: a news post, a page edit, the nav, a new page and a sitemap entry all pass', async () => {
  await passes({
    head: async (repo, write) => { await write(repo, '_posts/2026-12-04-news.md', 'News\n'); await write(repo, 'about.md', 'Changed\n'); await write(repo, '_includes/primary-nav.html', 'x\n'); },
    site: async (siteDir, write) => {
      await write(siteDir, 'news/new-post/index.html', html('New post'));
      await write(siteDir, 'about/index.html', html('About, changed'));
      await write(siteDir, 'index.html', html('Home, changed'));
      await write(siteDir, 'assets/site.css', 'body{color:red}\n');
      await write(siteDir, 'search.json', [{ url: '/', title: 'Home' }, { url: '/news/new-post/', title: 'New post' }]);
      await write(siteDir, 'sitemap.xml', baseSite['sitemap.xml'].replace('</urlset>', '<url><loc>https://mrtictoctalk.com/news/new-post/</loc></url></urlset>'));
    }
  }, { catalogue: false });
  await passes({ head: async (repo, write) => write(repo, 'about.md', 'Changed\n') }, { catalogue: false });
});

test('no pull request may remove /watch-search/, its nav link or its sitemap entry', async () => {
  const unrelated = async (repo, write) => write(repo, 'about.md', 'Changed\n');
  const sitemap = (...entries) => '<urlset>' + entries.map(path => '<url><loc>https://mrtictoctalk.com/' + path + '</loc></url>').join('') + '</urlset>\n';
  await fails({ head: unrelated, site: async siteDir => rm(join(siteDir, 'watch-search'), { recursive: true }) }, /was removed; \/watch-search\/ must stay live/);
  await fails({ head: unrelated, site: async siteDir => rm(join(siteDir, 'watch-search/index.html')) }, /was removed/);
  await fails({ head: unrelated, site: async siteDir => rm(join(siteDir, 'watch-search/data/index.json')) }, /was removed/);
  await fails({ head: unrelated, site: async (s, w) => w(s, 'index.html', '<p>No nav any more</p>\n') }, /index\.html lost its Find a Watch link/);
  await fails({ head: async (repo, write) => write(repo, '_includes/primary-nav.html', 'x\n'), site: async (s, w) => w(s, 'about/index.html', '<p>About</p>\n') }, /lost its Find a Watch link/);
  await fails({ head: unrelated, site: async (s, w) => w(s, 'sitemap.xml', sitemap('')) }, /exactly once/);
  await fails({ head: unrelated, site: async (s, w) => w(s, 'sitemap.xml', sitemap('', 'watch-search/', 'watch-search/')) }, /exactly once/);
  // A catalogue pull request may not remove it either, only keep the page working.
  await fails({ head: catalogueEdit, site: async siteDir => rm(join(siteDir, 'watch-search'), { recursive: true }) }, /was removed/);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'sitemap.xml', sitemap('')) }, /exactly once/);
});

test('an unrelated pull request that keeps Find a Watch and its link may still change other pages, even the nav', async () => {
  await passes({
    head: async (repo, write) => write(repo, '_includes/primary-nav.html', 'x\n'),
    site: async (s, w) => w(s, 'about/index.html', html('About, changed') + '<p>More</p>\n')
  }, { catalogue: false });
});

test('preview paths and text are refused in every public Find a Watch file and in the site search index and feed', async () => {
  const unrelated = async (repo, write) => write(repo, 'about.md', 'Changed\n');
  const leaks = ['/_preview/catalogue/', '_catalogue_preview/verified', 'Watch catalogue preview', '/_preview/'];
  for (const head of [unrelated, catalogueEdit]) {
    for (const leak of leaks) {
      await fails({ head, site: async (s, w) => w(s, 'watch-search/find.js', '// loads ' + leak + '\n') }, /watch-search\/find\.js names a preview path/);
      await fails({ head, site: async (s, w) => w(s, 'watch-search/find.css', '/* ' + leak + ' */\n') }, /watch-search\/find\.css names a preview path/);
      await fails({ head, site: async (s, w) => w(s, 'watch-search/collection.js', '// ' + leak + '\n') }, /watch-search\/collection\.js names a preview path/);
    }
    await fails({ head, site: async (s, w) => w(s, 'watch-search/data/rolex-1.json', [{ ...outputsFor(RECORDS)[1].object[0], dial: '/_preview/catalogue/' }, outputsFor(RECORDS)[1].object[1]]) }, /watch-search\/data\/rolex-1\.json names a preview path/);
    await fails({ head, site: async (s, w) => w(s, 'watch-search/data/index.json', { ...outputsFor(RECORDS)[0].object, note: '_catalogue_preview' }) }, /watch-search\/data\/index\.json names a preview path/);
    await fails({ head, site: async (s, w) => w(s, 'watch-search/index.html', html('Find') + '<script src="/_preview/catalogue/app.js"></script>\n') }, /watch-search\/index\.html/);
    await fails({ head, site: async (s, w) => w(s, 'search.json', [{ url: '/', title: 'Home' }, { url: '/_preview/catalogue/', title: 'Preview' }]) }, /search\.json names a preview path/);
    await fails({ head, site: async (s, w) => w(s, 'feed.xml', '<feed><link href="https://mrtictoctalk.com/_catalogue_preview/x"/></feed>\n') }, /feed\.xml names a preview path/);
  }
});

test('the always-on protections still stop an unrelated pull request: preview paths, preview text, prices, unplanned files, tampered checks', async () => {
  const unrelated = async (repo, write) => write(repo, 'about.md', 'Changed\n');
  await fails({ head: unrelated, site: async (s, w) => w(s, '_preview/catalogue/index.html', '<p>x</p>\n') }, /Preview folders reached/);
  await fails({ head: unrelated, site: async (s, w) => w(s, '_catalogue_preview/a.json', '{}\n') }, /Preview folders reached/);
  await fails({ head: unrelated, site: async (s, w) => w(s, 'about/index.html', html('See /_preview/catalogue/')) }, /about\/index\.html/);
  await fails({ head: unrelated, site: async (s, w) => w(s, 'news/a-post/index.html', html('Watch catalogue preview')) }, /news\/a-post/);
  await fails({ head: unrelated, site: async (s, w) => w(s, 'sitemap.xml', baseSite['sitemap.xml'].replace('</urlset>', '<url><loc>https://mrtictoctalk.com/_preview/catalogue/</loc></url></urlset>')) }, /preview/i);
  await fails({ head: unrelated, site: async (s, w) => w(s, 'watch-search/data/rolex-1.json', [{ ...outputsFor(RECORDS)[1].object[0], price: 9000 }]) }, /price|differs/i);
  await fails({ head: unrelated, site: async (s, w) => w(s, 'watch-search/extra.html', '<p>x</p>\n') }, /not planned/);
  await fails({ head: async (repo, write) => write(repo, WORKFLOW, workflow.replace('python b', 'echo skipped')) }, /may not change outside its catalogue step/);
});

test('catalogue changes cannot be mixed with other site changes', async () => {
  await fails({ head: async (repo, write) => { await catalogueEdit(repo, write); await write(repo, 'about.md', 'Changed\n'); } }, /Unexpected branch change about\.md/);
  await fails({ head: async (repo, write) => { await catalogueEdit(repo, write); await write(repo, '_posts/2026-12-04-news.md', 'x\n'); } }, /Unexpected branch change _posts/);
  await fails({ head: async (repo, write) => { await catalogueEdit(repo, write); await write(repo, '_includes/primary-nav.html', 'x\n'); } }, /Unexpected branch change _includes/);
  await fails({ head: async (repo, write) => { await write(repo, 'watch-search/find.js', 'x\n'); await write(repo, 'about.md', 'Changed\n'); } }, /Unexpected branch change about\.md/);
});

test('a catalogue change may not alter the rest of the built site', async () => {
  const change = site => ({ head: catalogueEdit, site });
  await fails(change(async (s, w) => w(s, 'about/index.html', html('About, changed'))), /about\/index\.html changed/);
  await fails(change(async (s, w) => w(s, 'index.html', html('Home') + '<meta name="robots" content="noindex, nofollow">\n')), /index\.html/);
  await fails(change(async (s, w) => w(s, 'assets/site.css', 'body{color:red}\n')), /assets\/site\.css changed/);
  await fails(change(async (s, w) => w(s, 'collector-vault/app.js', 'console.log(2)\n')), /collector-vault\/app\.js changed/);
  await fails(change(async (s, w) => w(s, 'extra/index.html', html('New'))), /inventory changed/);
  await fails(change(async (s, w) => w(s, 'extra.txt', 'x\n')), /inventory changed/);
  await fails(change(async (s, w) => rm(join(s, 'about'), { recursive: true })), /inventory changed/);
  await fails(change(async (s, w) => w(s, 'search.json', [{ url: '/x/', title: 'X' }])), /search records changed/);
});

test('a catalogue change may not add, remove or duplicate sitemap entries', async () => {
  const sitemap = (...paths) => '<urlset>' + ['', ...paths].map(path => '<url><loc>https://mrtictoctalk.com/' + path + '</loc></url>').join('') + '</urlset>\n';
  const change = text => ({ head: catalogueEdit, site: async (s, w) => w(s, 'sitemap.xml', text) });
  await fails(change(sitemap('watch-search/', 'extra/')), /sitemap changed|exactly once/);
  await fails(change(sitemap('watch-search/', 'watch-search/')), /sitemap changed|exactly once/);
  await fails(change(sitemap()), /sitemap changed|exactly once/);
  await fails(change(sitemap('watch-search/', '_preview/catalogue/')), /preview/i);
});

test('a catalogue change cannot publish prices, unverified, non-maker, extra or stale records', async () => {
  const priced = { ...outputsFor(RECORDS)[1].object[0], price: 9000 };
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/data/rolex-1.json', [priced, outputsFor(RECORDS)[1].object[1]]) }, /price|differs/i);
  const worded = { ...outputsFor(RECORDS)[1].object[0], bracelet: 'Oyster, $9,000' };
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/data/rolex-1.json', [worded, outputsFor(RECORDS)[1].object[1]]) }, /price/i);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/index.html', html('Retail price 9,000 USD')) }, /price text/);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/find.js', '// Timepiecepedia open database\n') }, /internal wording/);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/data/rolex-1.json', [outputsFor(RECORDS)[1].object[0]]) }, /differs from the verified source/);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/data/rolex-1.json', outputsFor(regenerated)[1].object) }, /differs from the verified source/);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/data/rolex-1.json', [{ ...outputsFor(RECORDS)[1].object[0], maker: 'Omega' }, outputsFor(RECORDS)[1].object[1]]) }, /differs from the verified source/);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/data/index.json', { ...outputsFor(RECORDS)[0].object, count: 3 }) }, /differs from the verified source/);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/more.js', 'x\n') }, /not planned/);
  await fails({ head: catalogueEdit, site: async (s, w) => rm(join(s, 'watch-search/model.js')) }, /not planned/);
  await fails({ head: catalogueEdit, site: async (s, w) => w(s, 'watch-search/data/extra.json', []) }, /not planned/);
});

test('ordinary names that merely contain the word preview are not mistaken for a leak', async () => {
  await passes({
    head: async (repo, write) => write(repo, 'about.md', 'Changed\n'),
    site: async (s, w) => {
      await w(s, 'feed.xml', '<feed><content>assets/social/reels/attesa_grey_vs_blue_preview_1080x1920.mp4, a catalogue preview of the new range</content></feed>\n');
      await w(s, 'search.json', [{ url: '/', title: 'Home' }]);
    }
  }, { catalogue: false });
});

test('an unverified, non-maker or priced source record stops the check, even for an unrelated pull request', async () => {
  const unrelated = async (repo, write) => write(repo, 'about.md', 'Changed\n');
  const edited = over => ({ head: unrelated, sourceEdit: true, source: [RECORDS[0], over] });
  await fails(edited(verified('rolex-m126610-0001', {}, 'unverified')), /verified/i);
  await fails(edited(verified('rolex-m126610-0001', {}, 'pending')), /verified/i);
  await fails(edited(verified('rolex-m126610-0001', { maker: 'Omega' })), /./);
  await fails(edited(verified('rolex-m126610-0001', { price: 9000 })), /price|allowed/i);
  await fails(edited(verified('rolex-m126610-0001', { verification: { ...RECORDS[1].verification, source_url: 'https://example.com/rolex' } })), /official maker page/);
});

test('the one-release allowance is gone: a nav or watch-search change in a catalogue pull request is refused', async () => {
  await fails({ head: async (repo, write) => { await write(repo, '_includes/primary-nav.html', NAV); await catalogueEdit(repo, write); } }, /Unexpected branch change _includes\/primary-nav\.html/);
  await fails({ head: async (repo, write) => { await write(repo, '_includes/primary-nav.html', NAV); await write(repo, 'watch-search/find.css', 'x\n'); } }, /Unexpected branch change _includes\/primary-nav\.html/);
});

test('the two collection interfaces can change together with unchanged verified data', async () => {
  const head = async (repo, write) => {
    await write(repo, 'watch-search/collection-store.js', 'shared storage');
    await write(repo, 'collector-vault/index.html', 'uses the shared storage');
  };
  await passes({ head, site: (root, write) => write(root, 'collector-vault/index.html', html('Shared Vault')) }, { catalogue: false });
  await fails({ head, site: (root, write) => write(root, 'news/a-post/index.html', html('Changed post')) }, /a-post.*changed/);
  await fails({ head: async (repo, write) => { await head(repo, write); await catalogueEdit(repo, write); } }, /Unexpected branch change collector-vault/);
});

const collectionChange = async (repo, write) => {
  await write(repo, 'watch-search/collection-store.js', 'shared storage');
  await write(repo, 'collector-vault/index.html', 'uses shared storage');
};

test('collection integration requires identical catalogue bytes, even for equivalent JSON', async () => {
  await fails({ head: collectionChange, site: (root, write) =>
    write(root, 'watch-search/data/index.json', JSON.stringify(outputsFor(RECORDS)[0].object, null, 2)) },
  /watch-search\/data\/index.json changed/);
});

test('collection exception refuses unrelated sources and any unrelated output additions, edits or deletions', async () => {
  for (const path of ['_posts/unrelated.md', 'market-intelligence/index.html', 'collector-vault-commercial/index.html',
    'assets/css/collector-products.css', '_includes/primary-nav.html', '.github/workflows/pages.yml']) {
    await fails({ head: async (repo, write) => {
      await collectionChange(repo, write);
      await write(repo, path, 'unrelated');
    } }, /Unexpected branch change/);
  }
  for (const path of ['news/a-post/index.html', 'reviews/index.html', 'guides/index.html',
    'market-intelligence/index.html', 'collector-vault-commercial/index.html', 'assets/js/market-explorer.js',
    'assets/css/collector-products.css', 'feed.xml']) {
    await fails({ head: collectionChange, site: (root, write) => write(root, path, html('changed')) }, /changed/);
  }
  await fails({ head: collectionChange, site: (root, write) => write(root, 'extra/index.html', html('extra')) }, /inventory changed/);
  await fails({ head: collectionChange, site: root => rm(join(root, 'reviews'), { recursive: true }) }, /inventory changed/);
});

test('collection integration still blocks route disappearance, unverified data, prices, and preview assets', async () => {
  await fails({ head: collectionChange, site: root => rm(join(root, 'watch-search'), { recursive: true }) }, /must stay live/);
  await fails({ head: collectionChange, sourceEdit: true, source: [verified(RECORDS[0].id, {}, 'unverified'), RECORDS[1]] }, /verified/i);
  await fails({ head: collectionChange, site: (root, write) => write(root, 'watch-search/find.js', '// MSRP $100') }, /price|internal wording/);
  await fails({ head: collectionChange, site: (root, write) => write(root, 'watch-search/find.js', '// /_preview/catalogue/') }, /preview/i);
  await fails({ head: collectionChange, site: (root, write) => write(root, '_preview/private.json', '[]') }, /Preview folders/);
});

test('collection integration rejects workflow edits, shared layout edits, and unscoped new CSS', async () => {
  await fails({ head: async (repo, write) => {
    await collectionChange(repo, write);
    await write(repo, WORKFLOW, workflow.replace('python b', 'echo bypass'));
  } }, /workflow may not change/);
  await fails({ head: async (repo, write) => {
    await collectionChange(repo, write);
    await write(repo, WORKFLOW, workflow.replace('node a', 'echo bypass'));
  } }, /Unexpected branch change.*pr-checks/);
  await fails({ head: async (repo, write) => {
    await collectionChange(repo, write);
    await write(repo, '_layouts/default.html', 'new global layout');
  } }, /Unexpected shared layout change/);
  await fails({ head: collectionChange, site: (root, write) => write(root, 'assets/css/vault-collection.css', '.page-vault p, body {display:none}') },
  /CSS must be scoped/);
});


test('the only allowed workflow change pairs the baseline with the actual tested merge parent', async () => {
  const exact = [
    '      - name: Resolve the baseline of the checked-out merge result',
    '        id: baseline',
    '        run: |',
    "          sha=$(git -C pr rev-parse --verify 'HEAD^1^{commit}')",
    '          echo "sha=$sha" >> "$GITHUB_OUTPUT"',
    checkoutBaseline.replace('github.event.pull_request.base.sha', 'steps.baseline.outputs.sha')
  ].join('\n');
  const change = value => async (repo, write) => {
    await collectionChange(repo, write);
    await write(repo, WORKFLOW, value + workflow.slice(checkoutBaseline.length));
  };
  await passes({ head: change(exact) }, { catalogue: false });
  await fails({ head: change(exact.replace('HEAD^1', 'HEAD^2')) }, /workflow may not change/);
});

test('shared search can change the templates with unchanged verified catalogue bytes', async () => {
  const head = async (repo, write) => {
    await write(repo, 'watch-search/find.js', 'Search UI');
    await write(repo, 'watch-search/lookup.js', 'Lookup');
    await write(repo, '_includes/search-form.html', 'Shared form');
    await write(repo, 'collector-vault/index.html', 'Shared search');
  };
  const site = async (root, write) => {
    await write(root, 'watch-search/lookup.js', 'Lookup');
    await write(root, 'collector-vault/index.html', html('Shared search'));
  };
  await passes({ head, site }, { catalogue: false });
  await fails({ head, site: async (root, write) => {
    await site(root, write);
    await write(root, 'watch-search/data/index.json', JSON.stringify(outputsFor(RECORDS)[0].object, null, 2));
  } }, /watch-search\/data\/index.json changed/);
  await fails({ head: async (repo, write) => {
    await head(repo, write);
    await write(repo, '_posts/unrelated.md', 'Unrelated');
  }, site }, /Unexpected branch change/);
});

test('production validates declared brand photo shards and rejects undeclared or mismatched shards', async () => {
  const record = outputsFor(RECORDS)[1].object.find(row => row.reference === '124060');
  const { maker, collection, model, reference, product_code, metal, dial, bezel, bracelet } = record;
  const watch = { maker, collection, model, reference, product_code, metal, dial, bezel, bracelet };
  const sha = '4ab392f4f8dbe32cdbe7ee442215cfa1390180ff';
  const cdnBase = 'https://cdn.jsdelivr.net/gh/williec677/mrtictoctalk-watch-media@' + sha + '/rolex/';
  const shardEntry = {
    watch, file: cdnBase + 'm124060-0001.webp', thumb: cdnBase + 'm124060-0001-thumb.webp',
    width: 640, height: 640, status: 'ok', kind: 'brand_cleared', checked_on: '2026-12-22',
    alt: 'Steel Rolex Submariner', credit: 'Rolex', author: 'Rolex', license: 'Rolex photos approved by Will',
    license_url: 'https://www.rolex.com/legal-notice', source_url: record.source_url
  };
  const validShard = { format: 'mrtictoctalk.watch-photos-shard', version: 1, brand: 'rolex', photos: { 'rolex-m124060-0001': shardEntry } };
  const fixture = ({ shards = { rolex: 'rolex.json' }, shard = validShard } = {}) => {
    const manifest = { format: 'mrtictoctalk.watch-photos', version: 2, photos: {}, takedown: [], ...(shards ? { shards } : {}) };
    return {
      head: async (repo, write) => {
        await write(repo, '_tools/build-browse-pages.mjs', '// directory generation\n');
        await write(repo, '_data/photo_takedown.json', []);
        await write(repo, '_data/photo_manifest.json', []);
        await write(repo, 'watch-search/data/photos.json', manifest);
        await write(repo, 'watch-search/data/photos/rolex.json', shard);
      },
      site: async (site, write) => {
        await write(site, 'watch-search/data/photos.json', manifest);
        await write(site, 'watch-search/data/photos/rolex.json', shard);
      }
    };
  };
  await passes(fixture(), { catalogue: false });
  await fails(fixture({ shards: null }), /files that are not planned/);
  await fails(fixture({ shard: { ...validShard, photos: { 'rolex-m124060-0001': { ...shardEntry, watch: { ...watch, dial: 'Blue' } } } } }), /mismatched dial/);
});

// A catalogue bezel backfill may copy the exact verified bezel onto existing Market Intelligence records, and nothing else.
test('a catalogue bezel backfill may sync only that exact bezel onto existing market records', async () => {
  const blankBezel = [verified('rolex-m124060-0001', { bezel: '' }), verified('rolex-m126610-0001')];
  const filled = [verified('rolex-m124060-0001'), verified('rolex-m126610-0001')];
  const bezel = filled[0].bezel;
  const quote = (id, over = {}) => ({
    id, product_code: id.split('-')[1].toUpperCase() + '-0001', metal: 'Oystersteel', dial: 'Black',
    source_name: 'Rolex US', source_url: 'https://www.rolex.com/en-us/watches/submariner/' + id.split('-')[1],
    price_usd: 10050, condition: 'unworn', price_type: 'msrp', observed_date: '2026-11-13', brand: 'Rolex',
    reference: id.split('-')[1].replace('m', '').slice(0, 6), case_size_mm: 41, bracelet: 'Oyster', count: 1, sources: [], ...over
  });
  const prices = [quote('rolex-m124060-0001'), quote('rolex-m126610-0001', { bezel: 'Rotatable' })];
  const synced = [{ ...prices[0], bezel }, prices[1]];
  const history = rows => rows.map(({ count, sources, ...row }) => [row]);
  const marketFiles = rows => ({
    '_data/market/prices.json': rows,
    'data/market/rolex-m124060-0001.json': history(rows)[0],
    'data/market/rolex-m126610-0001.json': history(rows)[1]
  });
  const tierPage = rows => '<p>Market Intelligence</p>\n<script type="application/json" id="tier-data">' + JSON.stringify(rows, null, 2) + '<\/script>\n';
  const base = async (repo, write) => {
    await write(repo, '_catalogue_preview/verified/rolex.json', sourceFile(blankBezel));
    for (const [path, value] of Object.entries(marketFiles(prices))) await write(repo, path, value);
  };
  // Jekyll publishes data/market/ but never _data/.
  const publishedMarket = rows => Object.fromEntries(Object.entries(marketFiles(rows)).filter(([path]) => path.startsWith('data/')));
  const baseBuilt = {
    ...publishedMarket(prices),
    'app/observations.json': prices,
    'market-intelligence/index.html': tierPage(prices)
  };
  // rows: the market records the pull request writes. built: how the built site's market copies differ.
  const backfill = ({ rows = synced, files, built = {}, catalogue = filled, extra } = {}) => ({
    base,
    baseBuilt,
    head: async (repo, write) => {
      await write(repo, '_catalogue_preview/verified/rolex.json', sourceFile(catalogue));
      for (const [path, value] of Object.entries(files ?? marketFiles(rows))) await write(repo, path, value);
      if (extra) await extra(repo, write);
    },
    site: async (siteDir, write) => {
      await writePublic(siteDir, catalogue);
      const out = { ...publishedMarket(rows), 'app/observations.json': rows, 'market-intelligence/index.html': tierPage(rows), ...built };
      for (const [path, value] of Object.entries(out)) {
        if (value === null) await rm(join(siteDir, path), { force: true }); else await write(siteDir, path, value);
      }
    }
  });

  await passes(backfill(), { catalogue: true });
  // The built market copies are checked too, even when only they drift.
  await fails(backfill({ built: { 'data/market/rolex-m124060-0001.json': [{ ...history(synced)[0][0], price_usd: 10051 }] } }), /may only add bezel/);
  await fails(backfill({ built: { 'app/observations.json': [{ ...synced[0], source_url: 'https://example.com/' }, synced[1]] } }), /may only add bezel/);
  await fails(backfill({ built: { 'market-intelligence/index.html': tierPage(synced).replace('<p>Market', '<p>Changed Market') } }), /changed outside its embedded market prices/);

  // Negative cases: any other market change still fails hard.
  await fails(backfill({ rows: [{ ...synced[0], price_usd: 10051 }, synced[1]] }), /may only add bezel/);
  await fails(backfill({ rows: [{ ...synced[0], source_url: 'https://www.rolex.com/en-us/watches/submariner/other' }, synced[1]] }), /may only add bezel/);
  await fails(backfill({ rows: [...synced, quote('rolex-m228238-0001')] }), /may not add or delete market records/);
  await fails(backfill({ rows: [synced[0]] }), /may not add or delete market records/);
  await fails(backfill({ rows: [{ ...synced[0], bezel: 'Bidirectional' }, synced[1]] }), /does not match the verified catalogue bezel/);
  await fails(backfill({ rows: [prices[0], { ...prices[1], bezel: 'Rotatable, changed' }] }), /bezel is already set/);
  // The verified brand file changes (second record gains a bracelet note) but the synced record itself has no verified bezel.
  await fails(backfill({ catalogue: [blankBezel[0], verified('rolex-m126610-0001', { bracelet: 'Oyster, three-piece solid links' })] }),
    /verified catalogue has no bezel|files that are not planned|differs from the verified source/);
  // Removing a bezel is not a backfill.
  await fails(backfill({ rows: [synced[0], { ...prices[1], bezel: '' }] }), /bezel is already set/);
  await fails(backfill({ files: { ...marketFiles(synced), 'data/market/rolex-m228238-0001.json': [quote('rolex-m228238-0001')] } }), /may only modify existing market files/);
  await fails(backfill({ extra: async (repo, write) => write(repo, 'about.md', 'Changed\n') }), /Unexpected branch change about\.md/);
  // Without a verified brand file edit, market files stay off limits to a catalogue pull request.
  await fails({
    base, baseBuilt,
    head: async (repo, write) => { await catalogueEdit(repo, write); for (const [path, value] of Object.entries(marketFiles(synced))) await write(repo, path, value); },
    site: async (siteDir, write) => {
      await writePublic(siteDir, blankBezel);
      for (const [path, value] of Object.entries({ ...publishedMarket(synced), 'app/observations.json': synced, 'market-intelligence/index.html': tierPage(synced) })) await write(siteDir, path, value);
    }
  }, /only alongside a bezel backfill/);
});
