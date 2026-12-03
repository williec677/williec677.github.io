// Production safety check for catalogue branches, run by .github/workflows/pr-checks.yml.
// A catalogue branch may not change the public site at all, with ONE exception: the Find a Watch release.
// That release may add exactly: the Find a Watch nav link, the files under watch-search/, and the /watch-search/ sitemap entry.
// Once /watch-search/ is live in the base build, the exception switches itself off and every change is refused again.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoPrice, hasPriceText } from '../verified.mjs';
import { INTERNAL, assertPublicRecords, plan } from '../public-build.mjs';

export const RELEASE = {
  navFile: '_includes/primary-nav.html',
  navLine: `<a href="{{ '/watch-search/' | relative_url }}"{% if page.url == "/watch-search/" %} aria-current="page"{% endif %}>Find a Watch</a>`,
  files: ['watch-search/collection-store.js', 'watch-search/collection.js', 'watch-search/data/index.json', 'watch-search/data/rolex-1.json',
    'watch-search/find.css', 'watch-search/find.js', 'watch-search/index.html', 'watch-search/model.js'],
  page: 'watch-search/index.html',
  location: 'https://mrtictoctalk.com/watch-search/',
  maker: 'Rolex',
  records: 67
};
// The built form of the nav link: the only text that may differ in an existing page.
const NAV_LINK = /<a href="\/watch-search\/"( aria-current="page")?>Find a Watch<\/a>\n?/g;
// The site header and the mobile menu each print the nav include once.
const MOST_LINKS_PER_PAGE = 2;
const WORKFLOW = '.github/workflows/pr-checks.yml';
const overlay = /(?:\/_preview\/catalogue|_catalogue_preview|Watch catalogue preview)/i;
const noindex = /<meta\b[^>]*content=["'][^"']*\bnoindex\b[^"']*["'][^>]*>/gi;
const timeStamped = new Set(['feed.xml', 'sitemap.xml', 'search.json']);
const locations = xml => xml.match(/<loc>[^<]*<\/loc>/g) ?? [];
const parents = path => path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'));

export async function checkProduction({ baseSite, previewSite, baseRef, head = 'HEAD', cwd = process.cwd(), release = RELEASE }) {
  assert(baseSite && previewSite && baseRef, 'Supply the base build, branch build and base revision');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', cwd });
  const base = git('rev-parse', baseRef).trim();
  const get = (root, path) => readFile(join(root, path), 'utf8');
  const baseline = (await readdir(baseSite, { recursive: true })).sort();
  const built = (await readdir(previewSite, { recursive: true })).sort();
  // The release exception exists only until /watch-search/ is in the base build.
  const pending = !baseline.includes(release.page);
  const navFor = html => (pending ? html.replace(NAV_LINK, '') : html);

  const changes = git('diff', '--name-status', base + '...' + head).trim().split('\n').filter(Boolean).map(line => line.split('\t'));
  const added = [];
  for (const [status, path] of changes) {
    if (path.startsWith('_catalogue_preview/') || path === WORKFLOW) continue;
    if (pending && status === 'A' && release.files.includes(path)) { added.push(path); continue; }
    if (pending && status === 'M' && path === release.navFile) {
      const lines = git('diff', '-U0', base + '...' + head, '--', path).split('\n');
      const plus = lines.filter(line => line.startsWith('+') && !line.startsWith('+++')).map(line => line.slice(1));
      const minus = lines.filter(line => line.startsWith('-') && !line.startsWith('---'));
      assert.deepEqual(plus, [release.navLine], 'The nav may gain only the Find a Watch link');
      assert.deepEqual(minus, [], 'The nav may not lose or change any link');
      continue;
    }
    assert.fail('Unexpected branch change ' + path);
  }
  if (pending) {
    assert.deepEqual(added.sort(), [...release.files].sort(), 'The release must add exactly the planned watch-search files');
    assert(changes.some(([, path]) => path === release.navFile), 'The release must add the Find a Watch nav link');
  }

  const workflow = git('show', head + ':' + WORKFLOW);
  const outsideNodeStep = source => source.replace(
    /(^      - name: Check catalogue fixtures and payload sizes\n)[\s\S]+?(?=^      - name: Compare and check\n)/m, '$1');
  assert.equal(outsideNodeStep(workflow), outsideNodeStep(git('show', base + ':' + WORKFLOW)));

  const expected = [...baseline];
  if (pending) for (const path of release.files) expected.push(path, ...parents(path));
  assert.deepEqual(built, [...new Set(expected)].sort(), 'Production output inventory changed');

  for (const path of built.filter(path => /\.html$/.test(path))) {
    const html = await get(previewSite, path);
    assert.doesNotMatch(html, overlay, path);
    if (path === release.page && pending) {
      const links = (html.match(NAV_LINK) ?? []).length;
      assert(links >= 1 && links <= MOST_LINKS_PER_PAGE, path + ' must carry the nav link, and no more than the nav include prints');
      continue;
    }
    const before = await get(baseSite, path);
    assert.deepEqual(html.match(noindex), before.match(noindex), path);
    assert.equal(navFor(html), before, path + ' changed beyond the Find a Watch nav link');
    if (pending) assert((html.match(NAV_LINK) ?? []).length <= MOST_LINKS_PER_PAGE, path + ' has too many Find a Watch links');
  }
  // Every other file must be byte-identical. Only the generated feed, sitemap and search index may differ.
  for (const path of baseline.filter(path => /\.[a-z0-9]+$/i.test(path) && !/\.html$/.test(path) && !timeStamped.has(path))) {
    assert((await readFile(join(previewSite, path))).equals(await readFile(join(baseSite, path))), path + ' changed');
  }

  const sitemap = await get(previewSite, 'sitemap.xml');
  const before = locations(await get(baseSite, 'sitemap.xml'));
  const now = locations(sitemap);
  const wanted = pending ? [...before, '<loc>' + release.location + '</loc>'] : before;
  assert.equal(now.length, wanted.length, 'The sitemap has the wrong number of entries');
  assert.deepEqual([...now].sort(), [...wanted].sort(), 'The sitemap changed beyond /watch-search/');
  assert.doesNotMatch(sitemap, overlay);
  const entries = async root => JSON.parse(await get(root, 'search.json')).sort((a, b) => a.url.localeCompare(b.url));
  assert.ok(JSON.stringify(await entries(previewSite)) === JSON.stringify(await entries(baseSite)), 'Production search records changed');
  const collector = /^(?:collector-vault(?:-commercial)?\/|market-intelligence\/|tools\/ownership-calculator\/|assets\/js\/(?:vault-|collector-|market-|ownership-calculator))/;
  for (const path of built.filter(path => collector.test(path) && /\.[a-z]+$/.test(path))) {
    const [a, b] = await Promise.all([readFile(join(previewSite, path)), readFile(join(baseSite, path))]);
    assert(/\.html$/.test(path) ? navFor(a.toString('utf8')) === b.toString('utf8') : a.equals(b), path + ' changed');
  }

  if (pending) await checkPublicData({ previewSite, head, git, release });
  return { sitemapUrls: now.length, release: pending };
}

// The published watch-search/ folder must hold only verified Rolex records, exactly as the verified source projects them.
async function checkPublicData({ previewSite, head, git, release }) {
  const names = git('ls-tree', '--name-only', head, '_catalogue_preview/verified/').split('\n').filter(name => name.endsWith('.json'));
  assert(names.length, 'No verified source files');
  const files = names.map(name => ({ name: name.split('/').pop(), data: JSON.parse(git('show', head + ':' + name)) }));
  const { outputs, allowed, count } = plan(files);
  assert.equal(count, release.records, 'Expected exactly ' + release.records + ' verified records');
  const seen = [];
  for (const path of release.files) {
    const text = await readFile(join(previewSite, path), 'utf8');
    assert.ok(!INTERNAL.test(text), path + ' has internal wording');
    assert.ok(!/[$€£¥]\s?\d/.test(text) && !hasPriceText(text), path + ' has price text');
    if (!path.endsWith('.json')) continue;
    const object = JSON.parse(text);
    assertNoPrice(object, path);
    const planned = outputs.find(output => 'watch-search/' + output.path === path);
    assert(planned, path + ' is not a planned output');
    assert.deepEqual(object, planned.object, path + ' differs from the verified source');
    if (path !== 'watch-search/data/index.json') {
      assertPublicRecords(object, allowed);
      for (const record of object) { assert.equal(record.maker, release.maker, record.id + ' is not ' + release.maker); seen.push(record.id); }
    }
  }
  assert.equal(seen.length, release.records, 'The public data must hold exactly ' + release.records + ' records');
  assert.equal(new Set(seen).size, seen.length, 'Duplicate public records');
  const index = JSON.parse(await readFile(join(previewSite, 'watch-search/data/index.json'), 'utf8'));
  assert.equal(index.count, release.records);
  assert.deepEqual(index.brands.map(brand => brand.name), [release.maker]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [baseSite, previewSite, baseRef, head = 'HEAD'] = process.argv.slice(2);
  const result = await checkProduction({ baseSite, previewSite, baseRef, head });
  console.log('Production safety passed with ' + result.sitemapUrls + ' sitemap URLs' +
    (result.release ? ' (Find a Watch release: nav link, watch-search/ and one sitemap entry).' : '.'));
}
