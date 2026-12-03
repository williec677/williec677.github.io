// Proves the production safety check allows the Find a Watch release and nothing else.
// Every test builds a tiny throw-away git repository and two tiny sites, so no real site data is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkProduction, RELEASE } from './tools/check-production.mjs';
import { FORMAT, VERSION } from './verified.mjs';

const NAV = RELEASE.navLine;
const NAV_TEXT = '<a href="/watch-search/">Find a Watch</a>\n';
const WORKFLOW = '.github/workflows/pr-checks.yml';
const workflow = '      - name: Check catalogue fixtures and payload sizes\n        run: node a\n      - name: Compare and check\n        run: python b\n';
const small = {
  ...RELEASE,
  files: ['watch-search/index.html', 'watch-search/data/index.json', 'watch-search/data/rolex-1.json'],
  records: 2
};
const verified = (id, over = {}, status = 'verified') => ({
  id, maker: 'Rolex', collection: 'Submariner', model: 'Submariner', reference: id.split('-')[1].replace('m', '').slice(0, 6), product_code: id.split('-')[1].toUpperCase() + '-0001',
  dial: 'Black', bezel: 'Rotatable', bracelet: 'Oyster', case_size_mm: 41, metal: 'Oystersteel',
  verification: { status, source_url: 'https://www.rolex.com/en-us/watches/submariner/' + id.split('-')[1], extracted_on: '2026-12-03', checked_on: '2026-12-03', checker: 'Second pass' },
  ...over
});
const publicOf = ({ verification, ...record }) => ({ ...record, source_url: verification.source_url, checked_on: verification.checked_on });
const RECORDS = [verified('rolex-m124060-0001'), verified('rolex-m126610-0001')];
const index = (count = 2, name = 'Rolex') => ({ format: 'mrtictoctalk.public-catalogue', version: 1, count, brands: [{ name, count, files: ['rolex-1.json'] }] });
const sourceFile = records => ({ format: FORMAT, version: VERSION, maker: 'Rolex', records });

async function put(root, path, text) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof text === 'string' ? text : JSON.stringify(text) + '\n');
}
const baseSite = {
  'index.html': '<nav>\n<a href="/news/">News</a>\n<a href="/tools/">Tools</a>\n</nav>\n<p>Home</p>\n',
  'about/index.html': '<nav>\n<a href="/tools/">Tools</a>\n</nav>\n<nav>\n<a href="/tools/">Tools</a>\n</nav>\n<p>About</p>\n',
  'collector-vault/index.html': '<nav>\n<a href="/tools/">Tools</a>\n</nav>\n<p>Vault</p>\n',
  'collector-vault/app.js': 'console.log(1)\n',
  'assets/site.css': 'body{}\n',
  'sitemap.xml': '<urlset><url><loc>https://mrtictoctalk.com/</loc></url><url><loc>https://mrtictoctalk.com/about/</loc></url></urlset>\n',
  'search.json': [{ url: '/', title: 'Home' }],
  'feed.xml': '<feed><updated>one</updated></feed>\n'
};
const withNav = html => html.replaceAll('<a href="/tools/">', NAV_TEXT + '<a href="/tools/">');

// Makes a repo with a base commit and a head commit, plus the base and branch sites.
async function scenario({ source = [RECORDS[0], RECORDS[1]], sourceStatus, edit, site, nav = NAV, pageEdits = {}, built = {}, remove = [], pageHtml = '<p>Find</p>\n' + NAV_TEXT } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'check-production-'));
  const repo = join(dir, 'repo');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' });
  await mkdir(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  await put(repo, WORKFLOW, workflow);
  await put(repo, RELEASE.navFile, '<a href="/news/">News</a>\n<a href="/tools/">Tools</a>\n');
  await put(repo, 'about.md', 'About\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const baseRef = git('rev-parse', 'HEAD').trim();
  await put(repo, RELEASE.navFile, '<a href="/news/">News</a>\n' + nav + '\n<a href="/tools/">Tools</a>\n');
  await put(repo, '_catalogue_preview/verified/rolex.json', sourceFile(source.map(record => sourceStatus ? { ...record, verification: { ...record.verification, status: sourceStatus } } : record)));
  await put(repo, 'watch-search/index.html', pageHtml);
  await put(repo, 'watch-search/data/index.json', index());
  await put(repo, 'watch-search/data/rolex-1.json', RECORDS.map(publicOf));
  if (edit) await edit(repo, put);
  git('add', '-A'); git('commit', '-q', '-m', 'head');
  const baseDir = join(dir, 'base_site');
  const siteDir = join(dir, 'pr_site');
  for (const [path, text] of Object.entries(baseSite)) await put(baseDir, path, text);
  for (const [path, text] of Object.entries(baseSite)) {
    const html = path.endsWith('.html') ? withNav(text) : text;
    await put(siteDir, path, pageEdits[path] ?? (path === 'sitemap.xml' ? text.replace('</urlset>', '<url><loc>https://mrtictoctalk.com/watch-search/</loc></url></urlset>') : html));
  }
  await put(siteDir, 'watch-search/index.html', pageHtml);
  await put(siteDir, 'watch-search/data/index.json', index());
  await put(siteDir, 'watch-search/data/rolex-1.json', RECORDS.map(publicOf));
  for (const [path, text] of Object.entries(built)) await put(siteDir, path, text);
  for (const path of remove) await rm(join(siteDir, path), { force: true });
  if (site) await site(baseDir, siteDir, put);
  const run = () => checkProduction({ baseSite: baseDir, previewSite: siteDir, baseRef, head: 'HEAD', cwd: repo, release: small });
  return { run, dir, repo, git, baseDir, siteDir, baseRef };
}
const fails = async (options, pattern) => {
  const s = await scenario(options);
  try { await assert.rejects(s.run(), pattern); } finally { await rm(s.dir, { recursive: true, force: true }); }
};

test('the exact Find a Watch release passes: one nav link line, the watch-search files, one sitemap entry', async () => {
  const s = await scenario();
  try { assert.deepEqual(await s.run(), { sitemapUrls: 3, release: true }); } finally { await rm(s.dir, { recursive: true, force: true }); }
});

test('the real release plan names exactly the nav include and the eight watch-search files', () => {
  assert.equal(RELEASE.files.length, 8);
  assert.ok(RELEASE.files.every(path => path.startsWith('watch-search/')));
  assert.equal(RELEASE.records, 67);
  assert.equal(RELEASE.maker, 'Rolex');
});

test('any other nav change fails: a second link, a different link, or a removed link', async () => {
  await fails({ nav: NAV + '\n<a href="/other/">Other</a>' }, /only the Find a Watch link/);
  await fails({ nav: '<a href="/other/">Find a Watch</a>' }, /only the Find a Watch link/);
  await fails({ nav: NAV, edit: async (repo, write) => write(repo, RELEASE.navFile, '<a href="/tools/">Tools</a>\n' + NAV + '\n') }, /lose or change any link/);
});

test('any other changed or new source file fails', async () => {
  await fails({ edit: async (repo, write) => write(repo, 'about.md', 'Changed\n') }, /Unexpected branch change about\.md/);
  await fails({ edit: async (repo, write) => write(repo, 'contact/index.md', 'New page\n') }, /Unexpected branch change contact\/index\.md/);
  await fails({ edit: async (repo, write) => write(repo, 'watch-search/extra.js', 'x\n') }, /Unexpected branch change watch-search\/extra\.js/);
  await fails({ edit: async (repo, write) => write(repo, '_posts/2026-12-03-new.md', 'x\n') }, /Unexpected branch change _posts/);
});

test('the release must add every planned watch-search file', async () => {
  const s = await scenario({ edit: async repo => rm(join(repo, 'watch-search/data/index.json')) });
  try { await assert.rejects(s.run(), /exactly the planned watch-search files/); } finally { await rm(s.dir, { recursive: true, force: true }); }
});

test('built HTML may differ from production only by the nav link', async () => {
  await fails({ pageEdits: { 'index.html': withNav(baseSite['index.html']) + '<p>Extra</p>\n' } }, /index\.html changed beyond the Find a Watch nav link/);
  await fails({ pageEdits: { 'index.html': withNav(baseSite['index.html']).replace('Tools', 'Tools and more') } }, /changed beyond/);
  await fails({ pageEdits: { 'about/index.html': withNav(baseSite['about/index.html']).replaceAll(NAV_TEXT, NAV_TEXT + NAV_TEXT) } }, /changed beyond|too many/);
  await fails({ pageEdits: { 'index.html': withNav(baseSite['index.html']).replace('<head>', '') + '<meta name="robots" content="noindex, nofollow">\n' } }, /changed beyond|noindex/);
});

test('every other built file must be byte-identical, including collector files', async () => {
  await fails({ built: { 'assets/site.css': 'body{color:red}\n' } }, /assets\/site\.css changed/);
  await fails({ built: { 'collector-vault/app.js': 'console.log(2)\n' } }, /collector-vault\/app\.js changed/);
  await fails({ built: { 'search.json': [{ url: '/watch-search/', title: 'Find a Watch' }] } }, /search records changed/);
});

test('another new page, preview folder or missing page fails', async () => {
  await fails({ built: { 'extra/index.html': '<p>New</p>\n' } }, /inventory changed/);
  await fails({ built: { '_preview/catalogue/index.html': '<p>x</p>\n' } }, /inventory changed/);
  await fails({ built: { '_catalogue_preview/index.html': '<p>x</p>\n' } }, /inventory changed/);
  await fails({ built: { 'watch-search/more.html': '<p>x</p>\n' } }, /inventory changed/);
  await fails({ remove: ['watch-search/data/rolex-1.json'] }, /inventory changed/);
  await fails({ pageHtml: '<p>Find</p>\n' + NAV_TEXT + '<a href="/_preview/catalogue/">Preview</a>\n' }, /watch-search\/index\.html/);
});

test('exactly one extra sitemap entry, and it is /watch-search/', async () => {
  const sitemap = (...paths) => '<urlset>' + ['', 'about/', ...paths].map(path => '<url><loc>https://mrtictoctalk.com/' + path + '</loc></url>').join('') + '</urlset>\n';
  await fails({ pageEdits: { 'sitemap.xml': sitemap('watch-search/', 'extra/') } }, /wrong number of entries/);
  await fails({ pageEdits: { 'sitemap.xml': sitemap('watch-search/', 'watch-search/') } }, /wrong number of entries/);
  await fails({ pageEdits: { 'sitemap.xml': sitemap() } }, /wrong number of entries/);
  await fails({ pageEdits: { 'sitemap.xml': sitemap('other/') } }, /changed beyond \/watch-search\//);
  await fails({ pageEdits: { 'sitemap.xml': sitemap('_preview/catalogue/') } }, /changed beyond|_preview/);
});

test('price fields and price text in the public data fail', async () => {
  const withPrice = { ...publicOf(RECORDS[0]), price: 9000 };
  const edit = async (repo, write) => write(repo, 'watch-search/data/rolex-1.json', [withPrice, publicOf(RECORDS[1])]);
  await fails({ edit, built: { 'watch-search/data/rolex-1.json': [withPrice, publicOf(RECORDS[1])] } }, /Price fields are never public|price/i);
  const text = { ...publicOf(RECORDS[0]), bracelet: 'Oyster, $9,000' };
  await fails({ built: { 'watch-search/data/rolex-1.json': [text, publicOf(RECORDS[1])] } }, /price/i);
  await fails({ pageHtml: '<p>Retail price 9,000 USD</p>\n' + NAV_TEXT }, /price text/);
});

test('unverified, non-Rolex, extra or missing records fail', async () => {
  await fails({ sourceStatus: 'unverified' }, /Only verified records may be published|verified/i);
  await fails({ source: [verified('rolex-m124060-0001'), verified('rolex-m126610-0001', {}, 'pending')] }, /verified/i);
  const omega = { ...publicOf(RECORDS[1]), maker: 'Omega' };
  await fails({ built: { 'watch-search/data/rolex-1.json': [publicOf(RECORDS[0]), omega] } }, /differs from the verified source|not Rolex|Differs/i);
  const extra = publicOf(verified('rolex-m228238-0001'));
  await fails({ built: { 'watch-search/data/rolex-1.json': [publicOf(RECORDS[0]), publicOf(RECORDS[1]), extra] } }, /differs from the verified source/);
  await fails({ built: { 'watch-search/data/rolex-1.json': [publicOf(RECORDS[0])] } }, /differs from the verified source/);
  await fails({ built: { 'watch-search/data/index.json': index(2, 'Omega') } }, /differs from the verified source/);
  await fails({ source: [RECORDS[0], RECORDS[1], verified('rolex-m228238-0001')] }, /Expected exactly 2 verified records/);
  await fails({ built: { 'watch-search/data/rolex-1.json': [publicOf(RECORDS[0]), { ...publicOf(RECORDS[1]), reference: '000000' }] } }, /differs from the verified source/);
});

test('once /watch-search/ is live the exception switches off and the nav, page and sitemap are protected again', async () => {
  const s = await scenario({
    site: async (baseDir, siteDir, write) => {
      for (const root of [baseDir]) {
        await write(root, 'watch-search/index.html', '<p>Find</p>\n' + NAV_TEXT);
        await write(root, 'watch-search/data/index.json', index());
        await write(root, 'watch-search/data/rolex-1.json', RECORDS.map(publicOf));
        await write(root, 'sitemap.xml', await readFile(join(siteDir, 'sitemap.xml'), 'utf8'));
        for (const path of ['index.html', 'about/index.html', 'collector-vault/index.html']) await write(root, path, await readFile(join(siteDir, path), 'utf8'));
      }
    }
  });
  try { await assert.rejects(s.run(), /Unexpected branch change/); } finally { await rm(s.dir, { recursive: true, force: true }); }
});

test('the workflow outside the catalogue step may not change', async () => {
  await fails({ edit: async (repo, write) => write(repo, WORKFLOW, workflow.replace('python b', 'echo skipped')) }, /Expected values to be strictly equal|equal/i);
});
