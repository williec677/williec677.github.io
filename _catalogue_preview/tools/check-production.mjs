// Production safety check for pull requests, run by .github/workflows/pr-checks.yml.
//
// Protections that apply to EVERY pull request:
//   - the pr-checks workflow itself may not change outside its catalogue step;
//   - no _preview or _catalogue_preview path or text may reach the built site;
//   - everything published under /watch-search/ must be exactly what the verified source produces:
//     verified, maker-sourced records only, no price fields or price wording, no internal wording, no unplanned files,
//     and no preview path or text in any of its page, script, style or data files;
//   - the site search index and feed carry no preview path or text either;
//   - once /watch-search/ is live it may never be removed: the page and its data, its Find a Watch nav link on every page
//     that has one, and the robots directive must agree with its sitemap entry.
//
// Extra protections for a CATALOGUE change (any changed path under _catalogue_preview/ or watch-search/):
//   - it may change only _catalogue_preview/, watch-search/ and the workflow's catalogue step;
//   - apart from exact Facebook handle corrections, other built pages must match main. Only the generated feed, sitemap
//     and search index may differ in timestamp or order, and their entries must not change.
//
// A pull request with no catalogue path (a news post, a page, the nav, a style) is not limited by the second list.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoPrice, hasPriceText, publicRecord } from '../verified.mjs';
import { INTERNAL, plan, PUBLIC_UI } from '../public-build.mjs';
import { checkVaultAppIntegration } from '../../_tools/check-vault-app-integration.mjs';

import { photoIdentityFields, validPhotos, validPhotoShard } from '../../watch-search/photos.js';

const WORKFLOW = '.github/workflows/pr-checks.yml';
const PUBLIC_DIR = 'watch-search';
// The files public-build.mjs writes besides the data files. Nothing else may be in /watch-search/.
export const PUBLIC_STATIC = ['collection-store.js', 'collection.js', 'find.css', 'find.js', 'index.html', 'model.js'];
const overlay = /(?:\/_preview\/catalogue|_catalogue_preview|Watch catalogue preview)/i;
// Any preview path or text, used on the public Find a Watch files, the search index and the feed.
// `_preview` counts only as a whole path part, so an ordinary file name such as blue_preview_1080x1920.mp4 is not a leak.
const previewText = /(?:^|[^A-Za-z0-9])_preview(?![A-Za-z0-9])|_catalogue_preview|\/preview\/catalogue|Watch catalogue preview/i;
const NAV_LINK = /<a href="\/watch-search\/"(?: aria-current="page")?>Find a Watch<\/a>/;
const WATCH_SEARCH_LOC = '<loc>https://mrtictoctalk.com/watch-search/</loc>';
const noindex = /<meta\b[^>]*content=["'][^"']*\bnoindex\b[^"']*["'][^>]*>/gi;
const timeStamped = new Set(['feed.xml', 'sitemap.xml', 'search.json']);
const locations = xml => xml.match(/<loc>[^<]*<\/loc>/g) ?? [];
const isCatalogue = path => path.startsWith('_catalogue_preview/') || path.startsWith(PUBLIC_DIR + '/');
// Collection integration spans both tools. This exact set can ship together only
// when no catalogue or other site source is part of the change.
const collectionPaths = new Set([
  WORKFLOW,
  '_catalogue_preview/tools/check-production.mjs', '_catalogue_preview/check-production.test.mjs', '_catalogue_preview/public-build.mjs',
  '_layouts/default.html', '_tools/COLLECTION-STORAGE.md', '_tools/tests/collection-storage.test.cjs',
  '_tools/tests/collection-browser.py',
  'assets/css/vault-collection.css', 'assets/js/collector-vault.js', 'assets/js/vault-store.js',
  'collector-vault/index.html', 'watch-search/collection-store.js', 'watch-search/collection.js', 'watch-search/find.js', 'watch-search/find.css'
]);
const searchUiPaths = new Set([
  ...PUBLIC_UI.map(name => PUBLIC_DIR + '/' + name),
  'watch-search/collection.js',
  '_config.yml', '_includes/search-form.html', '_includes/site-chrome.html', '_includes/primary-nav.html', '_layouts/default.html',
  'assets/vendor/minisearch-7.2.0.mjs', 'assets/vendor/minisearch-7.2.0.LICENSE.txt',
  'assets/js/collector-vault.js', 'assets/js/market-explorer.js', 'assets/js/search.js',
  'collector-vault/index.html', 'market-intelligence/index.html', 'search.html',
  '_tools/tests/search-lookup.test.cjs', '_tools/tests/collection-browser.py', '_tools/tests/collector-browser.py',
  '_catalogue_preview/check-production.test.mjs', '_catalogue_preview/public-build.mjs',
  '_catalogue_preview/public/index.html', '_catalogue_preview/public-release.test.mjs', '_catalogue_preview/tools/check-production.mjs'
]);
const browseUiPaths = new Set([
  '_includes/ebay-shop.html', '_includes/primary-nav.html', '_includes/watch-family-journal.html',
  '_includes/watch-family-shop.html', '_layouts/watch-directory.html', '_tools/build-browse-pages.mjs',
  '_tools/tests/browse-pages.test.cjs', '_tools/tests/collection-browser.py',
  '_catalogue_preview/tools/check-production.mjs', '_catalogue_preview/check-production.test.mjs',
  'assets/js/watch-directory.js', 'assets/css/watch-directory.css', 'watch-search/find.js',
  'watch-search/index.html', 'watch-search/search-box.js', 'watch-search/search-box.css'
]);
const directoryToolPaths = new Set(['_includes/watch-source.html', '_tools/build-browse-pages.mjs', '_tools/tests/browse-pages.test.cjs', '_tools/tests/search-lookup.test.cjs', '_tools/tests/photos.test.cjs']);
const isDirectoryPage = path => /^watches\/(?:(?:[\p{L}\p{N}-]+\/){0,3}|[\p{L}\p{N}-]+\/[\p{L}\p{N}-]+\/page\/\d+\/)index\.html$/u.test(path);
const isBrowseUi = path => browseUiPaths.has(path) || isDirectoryPage(path);
const takedownSource = '_data/photo_takedown.json';
const publicPhotos = 'watch-search/data/photos.json';
const strapImagesSource = '_data/watch_images.json';
const photoUiPaths = new Set([
  '_data/photo_manifest.json', takedownSource, '_data/market/editorial.json',
  '_data/market/retail.json', '_includes/market-watch-photo.html', '_includes/market-watch-silhouette.html',
  '_includes/collector-metrics.html', '_includes/vault-newsletter.html', 'assets/js/collector-events.js',
  '_tools/build-model-photos.py', '_tools/tests/photos.test.cjs', '_tools/tests/photos-browser.py',
  '_tools/COLLECTION-STORAGE.md', 'assets/img/IMAGE-SOURCES.md', 'assets/img/models/CREDITS.md',
  'assets/js/vault-easy-add.js', 'assets/js/vault-register.js', 'assets/js/vault-store.js',
  'assets/css/vault-collection.css', 'photo-credits/index.html',
  'watch-search/collection-store.js'
]);
// Photo verification also updates the Vault shell and the Strap Finder's image presentation.
const exactPhotoPaths = new Set([
  '_data/straps.json', strapImagesSource, '_layouts/strap-model.html',
  '_tools/build_strap_data.py', '_tools/tests/vault-app-browser.py', '_tools/tests/vault-app.test.cjs',
  'app/app.js', 'app/sw.js',
  'assets/js/vault-extras.js', 'strap-finder/index.html'
]);
const isPhotoUi = path => photoUiPaths.has(path) || /^watch-search\/data\/photos\/[a-z0-9-]+\.json$/.test(path) ||
  /^_tools\/tests\/photos-screens\/(?:add-watch|confirm-watch|my-watches|browse-family|market-record)\.jpg$/.test(path) ||
  /^assets\/img\/models\/(?:[a-z0-9-]+\/[a-z0-9-]+\.webp|silhouette-(?:sport|dress|chrono)\.svg)$/.test(path);
const inPublic = path => path === PUBLIC_DIR || path.startsWith(PUBLIC_DIR + '/');

// A catalogue pull request that backfills bezel on verified records may also copy that exact bezel onto the matching
// Market Intelligence records, and nothing else. Only these market files may ride along.
const verifiedBrandFile = /^_catalogue_preview\/verified\/[^/]+\.json$/;
const marketDataFile = /^data\/market\/[^/]+\.json$/;
const marketPrices = '_data/market/prices.json';
const isMarketFile = path => path === marketPrices || marketDataFile.test(path);
// Built pages that embed _data/market/prices.json verbatim.
const embeddedPrices = new Map([
  ['app/observations.json', null],
  ['market-intelligence/index.html', /(<script type="application\/json" id="tier-data">)([\s\S]*?)(<\/script>)/g]
]);
const blank = value => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (isObject(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
const parseJson = (text, label) => {
  try { return JSON.parse(text); } catch { assert.fail(label + ' is not valid JSON'); }
};

// The verified publicRecord bezel of every catalogue record, by id, plus each record's product_code.
function catalogueBezels(git, rev) {
  const names = git('ls-tree', '--name-only', rev, '_catalogue_preview/verified/').split('\n').filter(name => name.endsWith('.json'));
  const byId = new Map();
  for (const name of names) {
    const data = parseJson(git('show', rev + ':' + name), name);
    for (const record of Array.isArray(data?.records) ? data.records : []) {
      let bezel;
      try { bezel = publicRecord(record).bezel; } catch { bezel = undefined; }
      byId.set(record.id, { bezel, product_code: record.product_code });
    }
  }
  return byId;
}

// Every changed market record must already exist, have had no bezel, and differ only by gaining the exact verified bezel.
function assertBezelOnlySync(beforeText, afterText, label, bezels) {
  const before = parseJson(beforeText, label + ' on main');
  const after = parseJson(afterText, label + ' in the pull request');
  assert(Array.isArray(before) && Array.isArray(after), label + ': market data must be an array of records');
  assert.equal(after.length, before.length, label + ': a catalogue bezel sync may not add or delete market records');
  before.forEach((old, index) => {
    const now = after[index];
    const where = label + ' record ' + (isObject(old) && typeof old.id === 'string' ? old.id : '#' + index);
    assert(isObject(old) && isObject(now), where + ' must be a market record object');
    assert.equal(now.id, old.id, where + ': a catalogue bezel sync may not add, delete or reorder market records');
    if (canonical(now) === canonical(old)) return;
    assert(blank(old.bezel), where + ': its bezel is already set, so a catalogue bezel sync may not change this record');
    assert(typeof now.bezel === 'string' && now.bezel.trim() !== '', where + ': a catalogue bezel sync may only add a bezel');
    const { bezel: _oldBezel, ...oldRest } = old;
    const { bezel: _newBezel, ...newRest } = now;
    assert.equal(canonical(newRest), canonical(oldRest),
      where + ': a catalogue bezel sync may only add bezel; a price, currency, date, source URL or other field changed');
    const verified = bezels.get(now.id);
    assert(verified && typeof verified.bezel === 'string' && verified.bezel !== '',
      where + ': the verified catalogue has no bezel for this record');
    assert.equal(now.product_code, verified.product_code, where + ': its product_code does not match the verified catalogue record');
    assert.equal(now.bezel, verified.bezel, where + ': its bezel does not match the verified catalogue bezel');
  });
}

// Splits a built page that embeds the prices into the unchanged markup around it and the embedded JSON.
function splitEmbedded(text, pattern, label) {
  if (!pattern) return { around: '', json: text };
  const parts = [...text.matchAll(pattern)];
  assert.equal(parts.length, 1, label + ' must embed the market prices exactly once');
  const [match] = parts;
  return { around: text.slice(0, match.index) + match[1] + match[3] + text.slice(match.index + match[0].length), json: match[2] };
}

export async function checkProduction({ baseSite, previewSite, baseRef, head = 'HEAD', cwd = process.cwd() }) {
  assert(baseSite && previewSite && baseRef, 'Supply the base build, branch build and base revision');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', cwd, maxBuffer: 256 * 1024 * 1024 });
  const base = git('rev-parse', baseRef).trim();
  const get = (root, path) => readFile(join(root, path), 'utf8');
  const baseline = (await readdir(baseSite, { recursive: true })).sort();
  const built = (await readdir(previewSite, { recursive: true })).sort();
  const changes = git('diff', '--name-status', base + '...' + head).trim().split('\n').filter(Boolean).map(line => line.split('\t'));
  const paths = changes.flatMap(([, ...names]) => names);
  const collectionOnly = paths.some(path => path === 'watch-search/collection-store.js') &&
    paths.every(path => collectionPaths.has(path));
  const exactPhotoUpdate = paths.includes(publicPhotos) && paths.includes('_data/photo_manifest.json');
  const browseIntegration = paths.includes('_tools/build-browse-pages.mjs') &&
    paths.every(path => isBrowseUi(path) || searchUiPaths.has(path) || isPhotoUi(path) ||
      (exactPhotoUpdate && exactPhotoPaths.has(path)));
  const searchIntegration = paths.some(path => path === 'watch-search/search-box.js' || path === 'watch-search/lookup.js') &&
    paths.every(path => searchUiPaths.has(path));
  const takedownOnly = paths.includes(takedownSource) &&
    paths.every(path => path === takedownSource || path === publicPhotos || isDirectoryPage(path));
  const appIntegration = await checkVaultAppIntegration({ git, base, head, changes, baseSite, previewSite, baseline, built });
  const catalogue = !collectionOnly && !searchIntegration && !browseIntegration && !takedownOnly && !appIntegration && paths.some(isCatalogue);


  // Every pull request: the checks themselves may not be weakened.
  const outsideNodeStep = source => source.replace(
    /(^      - name: Check catalogue fixtures and payload sizes\n)[\s\S]+?(?=^      - name: Compare and check\n)/m, '$1');
  const baseWorkflow = git('show', base + ':' + WORKFLOW);
  const headWorkflow = git('show', head + ':' + WORKFLOW);
  const checkoutStep = '      - name: Check out the base branch';
  // Permit only the precise event-SHA to merge-parent baseline switch. The
  // original protections and workflow comparison still apply to everything else.
  const matchedBaselineWorkflow = baseWorkflow
    .replace(checkoutStep, [
      '      - name: Resolve the baseline of the checked-out merge result',
      '        id: baseline',
      '        run: |',
      "          sha=$(git -C pr rev-parse --verify 'HEAD^1^{commit}')",
      '          echo "sha=$sha" >> "$GITHUB_OUTPUT"',
      checkoutStep
    ].join('\n'))
    .replaceAll('github.event.pull_request.base.sha', 'steps.baseline.outputs.sha');
  const exactBaselineSwitch = baseWorkflow !== matchedBaselineWorkflow && headWorkflow === matchedBaselineWorkflow;
  // One-time exception approved by Will (Dec 24, 2026): permit only the exact SHA pinning of
  // actions/checkout and actions/jekyll-build-pages in PR #183. Once that pinned workflow is on the
  // base, baseWorkflow equals matchedPinnedWorkflow, so this is false for every later pull request.
  const matchedPinnedWorkflow = baseWorkflow
    .replaceAll('        uses: actions/checkout@v7\n', '        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\n')
    .replaceAll('        uses: actions/jekyll-build-pages@v1\n', '        uses: actions/jekyll-build-pages@44a6e6beabd48582f863aeeb6cb2151cc1716697 # v1\n');
  const exactShaPinSwitch = baseWorkflow !== matchedPinnedWorkflow && headWorkflow === matchedPinnedWorkflow;
  assert(exactBaselineSwitch || exactShaPinSwitch || outsideNodeStep(headWorkflow) === outsideNodeStep(baseWorkflow),
    'The pr-checks workflow may not change outside its catalogue step');
  if (collectionOnly && paths.includes(WORKFLOW)) {
    assert(exactBaselineSwitch, 'Unexpected branch change ' + WORKFLOW + ' in a collection integration');
  }

  // Every pull request: no preview path or text in the built site.
  const segments = path => path.split('/');
  const leaked = built.filter(path => segments(path).some(part => part === '_preview' || part === '_catalogue_preview'));
  assert.deepEqual(leaked, [], 'Preview folders reached the built site');
  for (const path of built.filter(path => /\.html$/.test(path))) assert.doesNotMatch(await get(previewSite, path), overlay, path);
  const sitemap = await get(previewSite, 'sitemap.xml');
  assert.doesNotMatch(sitemap, overlay, 'The sitemap names a preview path');
  for (const path of ['search.json', 'feed.xml'].filter(path => built.includes(path))) {
    assert.doesNotMatch(await get(previewSite, path), previewText, path + ' names a preview path');
  }

  // Every pull request: once /watch-search/ is live it may not be removed, in whole or in part.
  if (baseline.includes(PUBLIC_DIR + '/index.html')) {
    for (const path of [PUBLIC_DIR + '/index.html', PUBLIC_DIR + '/data/index.json']) assert(built.includes(path), path + ' was removed; /watch-search/ must stay live');
    const findHtml = await get(previewSite, PUBLIC_DIR + '/index.html');
    const privateSearch = /<meta name="robots" content="noindex">/.test(findHtml);
    assert.equal(locations(sitemap).filter(entry => entry === WATCH_SEARCH_LOC).length, privateSearch ? 0 : 1,
      privateSearch ? 'The sitemap must omit the noindex search page' : 'The sitemap must list /watch-search/ exactly once');
    for (const path of baseline.filter(path => /\.html$/.test(path) && built.includes(path))) {
      if (NAV_LINK.test(await get(baseSite, path))) assert.match(await get(previewSite, path), NAV_LINK, path + ' lost its Find a Watch link');
    }
  }

  // Every pull request: what is published under /watch-search/ is exactly the verified source.
  const published = built.filter(path => path.startsWith(PUBLIC_DIR + '/') && /\.[a-z0-9]+$/i.test(path));
  if (published.length) await checkPublicData({ previewSite, head, git, published });

  if (takedownOnly) {
    const photoData = async root => {
      const { takedown, ...photos } = JSON.parse(await get(root, publicPhotos));
      return photos;
    };
    assert.deepEqual(await photoData(previewSite), await photoData(baseSite), 'Only the takedown list may change in the photo manifest');
  }
  if (searchIntegration || browseIntegration || takedownOnly) {
    for (const path of baseline.filter(path => path.startsWith(PUBLIC_DIR + '/data/') && path.endsWith('.json') && path !== publicPhotos)) {
      assert((await readFile(join(previewSite, path))).equals(await readFile(join(baseSite, path))), path + ' changed');
    }
  }

  if (built.includes('watches/index.html')) {
    const { measure, readPages } = await import('../../_tools/build-browse-pages.mjs');
    measure(await readPages(join(previewSite, 'watches')), { report: true, source: false });
  }

  if (collectionOnly) {
    // The shared layout may only switch the Vault controller to a module.
    const layout = '_layouts/default.html';
    if (paths.includes(layout)) {
      const before = git('show', base + ':' + layout);
      const expected = before
        .replace(/^.*<script defer src=".*vault-store\.js.*<\/script>\n/m, '')
        .replace(`<script defer src="{{ '/assets/js/collector-vault.js' | relative_url }}">`,
          `<script type="module" src="{{ '/assets/js/collector-vault.js' | relative_url }}">`);
      assert.equal(git('show', head + ':' + layout), expected, 'Unexpected shared layout change');
    }
    const toolFiles = new Set([...collectionPaths].filter(path => !path.startsWith('_')));
    const stylesheet = 'assets/css/vault-collection.css';
    assert.deepEqual(built.filter(path => path !== stylesheet), baseline.filter(path => path !== stylesheet),
      'Production output inventory changed in the collection integration');
    for (const path of baseline.filter(path => /\.[a-z0-9]+$/i.test(path) && !toolFiles.has(path))) {
      if (path === 'feed.xml') {
        const omitBuildTimestamp = xml => xml.replace(/(<feed[^>]*>[\s\S]*?<updated>)[^<]+/, '$1');
        assert.equal(omitBuildTimestamp(await get(previewSite, path)), omitBuildTimestamp(await get(baseSite, path)), path + ' changed');
      } else {
        assert((await readFile(join(previewSite, path))).equals(await readFile(join(baseSite, path))), path + ' changed');
      }
    }
    // The only added public asset can select elements of the Vault page.
    if (built.includes(stylesheet)) {
      const css = (await get(previewSite, stylesheet)).replace(/\/\*[\s\S]*?\*\//g, '');
      for (const rule of css.split('}').filter(rule => rule.trim())) {
        assert.match(rule, /^\s*(?:body)?\.page-vault\b[^{}]*\{[^{}]*$/, 'Vault collection CSS must be scoped to the Vault');
        // Match only top-level selector separators, ignoring commas inside :is().
        const selectors = rule.slice(0, rule.indexOf('{')).replace(/\([^()]*\)/g, '');
        assert(selectors.split(',').every(selector => /^\s*(?:body)?\.page-vault\s/.test(selector)),
          'Vault collection CSS must be scoped to the Vault');
      }
    }
  }

  // Market bezel sync: allowed only in a catalogue change that edits a verified brand file and touches market files,
  // and only when every changed market record gains exactly its verified catalogue bezel.
  let marketSync = false;
  let syncBezels;
  if (catalogue && paths.some(isMarketFile)) {
    assert(changes.some(([status, file]) => status === 'M' && verifiedBrandFile.test(file)),
      'Market data may change in a catalogue pull request only alongside a bezel backfill of _catalogue_preview/verified/<brand>.json');
    for (const [status, ...names] of changes) {
      for (const path of names) if (isMarketFile(path)) assert.equal(status, 'M', path + ': a catalogue bezel sync may only modify existing market files');
    }
    syncBezels = catalogueBezels(git, head);
    const syncBase = git('merge-base', base, head).trim();
    for (const path of new Set(paths.filter(isMarketFile))) {
      assertBezelOnlySync(git('show', syncBase + ':' + path), git('show', head + ':' + path), path, syncBezels);
    }
    marketSync = true;
  }

  if (catalogue) {
    // Permit only the exact copy and title corrections alongside the data audit.
    // Editorial approval is still enforced separately by the workflow.
    const fixHandle = text => text.replaceAll(/Facebook Mr\. Tictoctalk/g, 'Facebook MrTicTocTalk');
    const handlePages = new Set();
    const mergeBase = git('merge-base', base, head).trim();
    for (const [status, ...names] of changes) {
      const [file] = names;
      const article = /^_posts\/\d{4}-\d{2}-\d{2}-(.+)\.md$/.exec(file);
      const guide = file === 'fake-rolex-tells/index.html';
      const video = file === '_tools/run_latest_video_update.sh';
      if (status === 'M' && (article || guide || video)) {
        const before = git('show', mergeBase + ':' + file);
        const expected = video
          ? before.replace(/^(title="\$\(python3 .* )"\$DATA"\)"$/m, '$1"$TMP/expected.yml")"')
          : fixHandle(before);
        assert.notEqual(expected, before, 'Unexpected branch change ' + file);
        assert.equal(git('show', head + ':' + file), expected, 'Unexpected branch change ' + file);
        if (!video) handlePages.add(guide ? file : article[1] + '/index.html');
        continue;
      }
      // The generated watch directory (watches/) is rebuilt from the catalogue, so a catalogue change carries it; its pages are
      // still checked for staleness by the browse-pages test and for size by measure() above.
      // The directory builder and its tests (#76 size budget, #78 brand-page pagination) may ride along with a catalogue
      // change, because the catalogue is what the builder publishes; every other site file is still refused.
      for (const path of names) assert(isCatalogue(path) || path === WORKFLOW || isDirectoryPage(path) || directoryToolPaths.has(path) ||
        (marketSync && isMarketFile(path)), 'Unexpected branch change ' + path + ' (catalogue changes may not be mixed with other site changes)');
    }
    const outside = list => list.filter(path => !inPublic(path) && !path.startsWith('watches/'));
    assert.deepEqual(outside(built), outside(baseline), 'Production output inventory changed outside /watch-search/');
    for (const path of outside(built).filter(path => /\.html$/.test(path))) {
      const html = await get(previewSite, path);
      const before = await get(baseSite, path);
      assert.deepEqual(html.match(noindex), before.match(noindex), path);
      if (marketSync && html !== before && embeddedPrices.get(path)) {
        const was = splitEmbedded(before, embeddedPrices.get(path), path);
        const now = splitEmbedded(html, embeddedPrices.get(path), path);
        assert.equal(now.around, was.around, path + ' changed outside its embedded market prices');
        assertBezelOnlySync(was.json, now.json, path, syncBezels);
        continue;
      }
      assert.equal(html, handlePages.has(path) ? fixHandle(before) : before, path + ' changed');
    }
    for (const path of outside(baseline).filter(path => /\.[a-z0-9]+$/i.test(path) && !/\.html$/.test(path) && !timeStamped.has(path))) {
      if (marketSync && (marketDataFile.test(path) || embeddedPrices.get(path) === null) &&
          !(await readFile(join(previewSite, path))).equals(await readFile(join(baseSite, path)))) {
        assertBezelOnlySync(await get(baseSite, path), await get(previewSite, path), path, syncBezels);
        continue;
      }
      assert((await readFile(join(previewSite, path))).equals(await readFile(join(baseSite, path))), path + ' changed');
    }
    const notDirectory = list => list.filter(entry => !/^<loc>https?:\/\/[^/]+\/watches\//.test(entry));
    assert.deepEqual(notDirectory(locations(sitemap)).sort(), notDirectory(locations(await get(baseSite, 'sitemap.xml'))).sort(), 'The sitemap changed');
    const entries = async root => JSON.parse(await get(root, 'search.json')).sort((a, b) => a.url.localeCompare(b.url));
    assert.ok(JSON.stringify(await entries(previewSite)) === JSON.stringify(await entries(baseSite)), 'Production search records changed');
  }
  return { catalogue, sitemapUrls: locations(sitemap).length, published: published.length };
}

export async function checkStrapPhotos({ images, straps, records, manifest, site }) {
  const listings = new Map(straps.map(strap => [strap.id, strap]));
  const files = new Set();
  for (const [id, image] of Object.entries(images)) {
    const strap = listings.get(id);
    const watch = image.watch;
    assert(watch && photoIdentityFields.every(field => typeof watch[field] === 'string' && watch[field].trim()),
      id + ' needs an exact photo identity');
    assert(strap && strap.brand === watch.maker, id + ' has a mismatched maker or no listing');
    assert.deepEqual(strap.refs, [watch.reference], id + ' must list exactly one reference');

    const options = records.filter(record => record.maker === strap.brand && record.reference === watch.reference);
    assert.equal(options.length, 1, id + ' must identify one catalogue configuration');
    const [record] = options;
    assert(record.case_size_mm && strap.case === record.case_size_mm + 'mm', id + ' has a mismatched case size');
    assert([record.model, record.model + ' ' + record.case_size_mm].includes(strap.model), id + ' has a mismatched model');
    assert([record.bracelet, record.bracelet?.split(',')[0] + ' bracelet'].includes(strap.stock), id + ' has a mismatched stock bracelet');
    const identity = Object.fromEntries(photoIdentityFields.map(field => [field, record[field]]));
    assert.deepEqual(watch, identity, id + ' has a mismatched catalogue identity');

    const photo = Object.values(manifest.photos).find(entry => entry.watch.product_code === record.product_code);
    assert(photo?.status === 'ok', id + ' needs a verified photo');
    assert.deepEqual(photo.watch, identity, id + ' has a mismatched photo identity');
    assert.equal(image.image, photo.file, id + ' must use the verified image file');
    assert.equal(image.image_alt, photo.alt, id + ' has mismatched image alt text');
    assert.equal(image.image_credit, photo.credit, id + ' has mismatched image credit');
    assert(!files.has(image.image), id + ' reuses a Strap Finder photo');
    files.add(image.image);
    assert((await stat(join(site, image.image))).isFile(), id + ' must publish the verified image file');
  }
}

// The published watch-search/ folder must hold only verified maker records, exactly as the verified source projects them.
async function checkPublicData({ previewSite, head, git, published }) {
  const names = git('ls-tree', '--name-only', head, '_catalogue_preview/verified/').split('\n').filter(name => name.endsWith('.json'));
  assert(names.length, '/watch-search/ is published but there are no verified source files');
  const files = names.map(name => ({ name: name.split('/').pop(), data: JSON.parse(git('show', head + ':' + name)) }));
  const { outputs } = plan(files); // throws on any record that is not verified, not from the maker, priced, or fixture data
  const planned = new Map(outputs.map(output => [PUBLIC_DIR + '/' + output.path, output.object]));
  const tracked = new Set(git('ls-tree', '-r', '--name-only', head, PUBLIC_DIR).trim().split('\n'));
  const support = PUBLIC_UI.filter(name => tracked.has(PUBLIC_DIR + '/' + name));
  const photoShards = new Map();
  if (published.includes(publicPhotos)) {
    const rootPhotos = JSON.parse(await readFile(join(previewSite, publicPhotos), 'utf8'));
    assert(validPhotos(rootPhotos), 'Invalid photo manifest');
    for (const [brand, file] of Object.entries(rootPhotos.shards ?? {})) {
      const shardPath = PUBLIC_DIR + '/data/photos/' + file;
      assert(!photoShards.has(shardPath), 'Duplicate photo shard file ' + shardPath);
      photoShards.set(shardPath, brand);
    }
  }
  // The compact search index is optional. When present it must be byte-identical to the deterministic
  // builder output from the committed brand shards, so it can never carry unplanned or priced data.
  const searchIndex = PUBLIC_DIR + '/data/search-index.json';
  const searchIndexes = tracked.has(searchIndex) ? [searchIndex] : [];
  // The optional split search index (a routing manifest plus one compact shard per brand) is verified the same way.
  const splitRouter = PUBLIC_DIR + '/data/search-router.json';
  const splitShardDir = PUBLIC_DIR + '/data/search-shards/';
  const splitFiles = [...tracked].filter(path => path === splitRouter || path.startsWith(splitShardDir)).sort();
  const expected = [...new Set([...PUBLIC_STATIC, ...support].map(name => PUBLIC_DIR + '/' + name)), ...planned.keys(), ...photoShards.keys(), ...searchIndexes, ...splitFiles].sort();
  const strapImages = git('ls-tree', '--name-only', head, strapImagesSource).trim()
    ? JSON.parse(git('show', head + ':' + strapImagesSource)) : {};
  assert(strapImages && typeof strapImages === 'object' && !Array.isArray(strapImages), 'Invalid Strap Finder image map');
  const verifyStrapPhotos = Object.keys(strapImages).length > 0;
  assert(!verifyStrapPhotos || published.includes(publicPhotos), 'Strap Finder photos require the verified photo manifest');
  assert.deepEqual([...published].sort(), expected, '/watch-search/ holds files that are not planned');
  const records = outputs.flatMap(({ object }) => Array.isArray(object) ? object : []);
  const hashes = new Map();
  const seenPhotoIds = new Set();
  const seenPhotoCodes = new Set();
  const seenPhotoFiles = new Set();
  const verifyPhotoEntry = async (id, photo) => {
    const matches = records.filter(record => record.product_code === photo.watch.product_code &&
      record.maker === photo.watch.maker);
    assert.equal(matches.length, 1, id + ' must describe one catalogue product');
    for (const field of photoIdentityFields) assert.equal(photo.watch[field], matches[0][field], id + ' has a mismatched ' + field);
    const codeKey = photo.watch.product_code.trim().toLowerCase();
    assert(!seenPhotoIds.has(id), id + ' is duplicated across photo manifests');
    assert(!seenPhotoCodes.has(codeKey), photo.watch.product_code + ' is duplicated across photo manifests');
    assert(!seenPhotoFiles.has(photo.file) && !seenPhotoFiles.has(photo.thumb), id + ' reuses a photo path across manifests');
    seenPhotoIds.add(id);
    seenPhotoCodes.add(codeKey);
    seenPhotoFiles.add(photo.file);
    seenPhotoFiles.add(photo.thumb);
    for (const [field, limit] of [['file', 90_000], ['thumb', 20_000]]) {
      if (photo[field].startsWith('https://')) continue;
      const bytes = await readFile(join(previewSite, photo[field]));
      assert(bytes.length <= limit, photo[field] + ' exceeds its byte budget');
      const hash = createHash('sha256').update(bytes).digest('hex');
      assert(!hashes.has(hash) || hashes.get(hash) === id, photo[field] + ' is shared across product codes');
      hashes.set(hash, id);
    }
  };
  for (const path of published) {
    const text = await readFile(join(previewSite, path), 'utf8');
    assert.ok(!previewText.test(text), path + ' names a preview path');
    assert.ok(!INTERNAL.test(text), path + ' has internal wording');
    assert.ok(!/[$€£¥]\s?\d/.test(text) && !hasPriceText(text), path + ' has price text');
    if (!path.startsWith(PUBLIC_DIR + '/data/') || !path.endsWith('.json')) continue;
    const object = JSON.parse(text);
    assertNoPrice(object, path);
    if (path === publicPhotos) {
      assert(validPhotos(object), 'Invalid photo manifest');
      const takedown = JSON.parse(git('show', head + ':' + takedownSource));
      assert.deepEqual(object.takedown, takedown, 'Run node _tools/build-browse-pages.mjs after editing the photo takedown list');
      const source = JSON.parse(git('show', head + ':_data/photo_manifest.json'));
      const approved = new Map(source.map(entry => [entry.id, entry]));
      assert.equal(approved.size, source.length, 'Duplicate source photo ID');
      assert.equal(approved.size, Object.keys(object.photos).length, 'Photo manifests differ');
      for (const [id, photo] of Object.entries(object.photos)) {
        const entry = approved.get(id);
        assert(entry && !['matches', 'family', 'generic_brand'].some(key => key in entry), id + ' must have one exact source identity');
        assert.equal(entry.maker, photo.watch.maker, id + ' has a different source maker');
        assert.deepEqual(entry.watch, photo.watch, id + ' has a different source identity');
        await verifyPhotoEntry(id, photo);
      }
      if (verifyStrapPhotos) {
        const straps = JSON.parse(git('show', head + ':_data/straps.json'));
        await checkStrapPhotos({ images: strapImages, straps, records, manifest: object, site: previewSite });
      }
    } else if (photoShards.has(path)) {
      const brand = photoShards.get(path);
      assert(validPhotoShard(object, brand), 'Invalid photo shard ' + path);
      for (const [id, photo] of Object.entries(object.photos)) await verifyPhotoEntry(id, photo);
    } else if (path === searchIndex) {
      const { buildSearchIndex, serialize } = await import('./build-search-index.mjs');
      const source = await mkdtemp(join(tmpdir(), 'search-index-'));
      try {
        await mkdir(join(source, 'data'));
        for (const name of git('ls-tree', '--name-only', head, PUBLIC_DIR + '/data/').split('\n').filter(name => name.endsWith('.json'))) {
          await writeFile(join(source, 'data', name.split('/').pop()), git('show', head + ':' + name));
        }
        assert.equal(text, serialize(await buildSearchIndex(join(source, 'data'))),
          path + ' differs from the index built from the committed brand shards; run node _catalogue_preview/tools/build-search-index.mjs');
      } finally { await rm(source, { recursive: true, force: true }); }
    } else if (splitFiles.includes(path)) {
      const { splitOutputs } = await import('./build-split-search-index.mjs');
      const source = await mkdtemp(join(tmpdir(), 'split-search-index-'));
      try {
        await mkdir(join(source, 'data'));
        await mkdir(join(source, 'lookup'));
        for (const name of git('ls-tree', '--name-only', head, PUBLIC_DIR + '/data/').split('\n').filter(name => name.endsWith('.json'))) {
          await writeFile(join(source, 'data', name.split('/').pop()), git('show', head + ':' + name));
        }
        const nicknames = PUBLIC_DIR + '/lookup/nicknames.json';
        if (git('ls-tree', '--name-only', head, nicknames).trim()) await writeFile(join(source, 'lookup', 'nicknames.json'), git('show', head + ':' + nicknames));
        const expectedSplit = await splitOutputs(join(source, 'data'));
        const relative = path.slice(PUBLIC_DIR.length + 1);
        assert.equal(text, expectedSplit.get(relative),
          path + ' differs from the split index built from the committed brand shards; run node _catalogue_preview/tools/build-search-index.mjs');
      } finally { await rm(source, { recursive: true, force: true }); }
    } else assert.deepEqual(object, planned.get(path), path + ' differs from the verified source');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [baseSite, previewSite, baseRef, head = 'HEAD'] = process.argv.slice(2);
  const result = await checkProduction({ baseSite, previewSite, baseRef, head });
  console.log('Production safety passed with ' + result.sitemapUrls + ' sitemap URLs; ' +
    (result.catalogue ? 'catalogue change: the rest of the site is unchanged' : 'no catalogue change: only the always-on protections apply') +
    '; ' + result.published + ' public Find a Watch files verified.');
}
