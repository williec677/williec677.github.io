import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const [baseSite, previewSite, baseRef, head = 'HEAD'] = process.argv.slice(2);
assert(baseSite && previewSite && baseRef, 'Supply the base build, branch build and base revision');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const base = git('rev-parse', baseRef).trim();
const paths = git('diff', '--name-only', base + '...' + head).trim().split('\n').filter(Boolean);
for (const path of paths) {
  assert(path.startsWith('_catalogue_preview/') || path === '.github/workflows/pr-checks.yml', 'Unexpected branch change ' + path);
}
const workflow = '.github/workflows/pr-checks.yml';
const outsideNodeStep = source => source.replace(
  /(^      - name: Check catalogue fixtures and payload sizes\n)[\s\S]+?(?=^      - name: Compare and check\n)/m, '$1');
assert.equal(outsideNodeStep(git('show', head + ':' + workflow)), outsideNodeStep(git('show', base + ':' + workflow)));
const baseline = (await readdir(baseSite, { recursive: true })).sort();
const built = (await readdir(previewSite, { recursive: true })).sort();
assert.deepEqual(built, baseline, 'Production output inventory changed');
const get = (root, path) => readFile(join(root, path), 'utf8');
const overlay = /(?:\/_preview\/catalogue|_catalogue_preview|Watch catalogue preview)/i;

for (const path of built.filter(path => /\.html$/.test(path))) {
  const html = await get(previewSite, path);
  assert.doesNotMatch(html, overlay, path);
  const noindex = /<meta\b[^>]*content=["'][^"']*\bnoindex\b[^"']*["'][^>]*>/gi;
  assert.deepEqual(html.match(noindex), (await get(baseSite, path)).match(noindex), path);
}
const sitemap = await get(previewSite, 'sitemap.xml');
const locationCount = xml => (xml.match(/<loc>/g) ?? []).length;
assert.equal(locationCount(sitemap), locationCount(await get(baseSite, 'sitemap.xml')));
assert.doesNotMatch(sitemap, overlay);
const entries = async root => JSON.parse(await get(root, 'search.json')).sort((a, b) => a.url.localeCompare(b.url));
assert.ok(JSON.stringify(await entries(previewSite)) === JSON.stringify(await entries(baseSite)), 'Production search records changed');
const collector = /^(?:collector-vault(?:-commercial)?\/|market-intelligence\/|tools\/ownership-calculator\/|assets\/js\/(?:vault-|collector-|market-|ownership-calculator))/;
for (const path of built.filter(path => collector.test(path) && /\.[a-z]+$/.test(path))) {
  assert((await readFile(join(previewSite, path))).equals(await readFile(join(baseSite, path))), path + ' changed');
}
console.log('Production safety passed with ' + locationCount(sitemap) + ' sitemap URLs.');
