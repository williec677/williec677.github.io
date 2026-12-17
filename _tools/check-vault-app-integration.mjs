import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const store = 'watch-search/collection-store.js';
const checker = '_catalogue_preview/tools/check-production.mjs';
const policy = '_tools/check-vault-app-integration.mjs';
const policyTest = '_tools/tests/vault-app-integration.test.cjs';
const appFiles = [
  'app/app.css', 'app/app.js', 'app/backup.js', 'app/index.html', 'app/install.js',
  'app/manifest.webmanifest', 'app/portfolio.mjs', 'app/sw.js', 'app/values.mjs',
  'app/wishlist-view.js', 'app/wishlist.mjs'
];
const changedOutput = new Set([
  ...appFiles, store, 'assets/js/vault-wear-log.js',
  'collector-vault/index.html', 'index.html', 'links/index.html', 'watch-search/index.html'
]);
const approvedSource = new Set([
  ...appFiles, store, checker, policy, policyTest, 'assets/js/vault-wear-log.js',
  '_includes/search-form.html', 'collector-vault/index.html', 'index.html', 'links.html',
  '_tools/tests/collection-storage.test.cjs', '_tools/tests/vault-app-browser.py',
  '_tools/tests/vault-app.test.cjs', '_tools/tests/vault-extras.test.cjs',
  ...[
    '01-onboarding', '01b-onboarding-catalogue', '01c-onboarding-privacy', '02-empty-home',
    '03-portfolio', '03b-most-valuable-binders', '04-collection', '04b-collection-list',
    '05-browse-brands', '05b-manual-add', '06-search', '06b-quick-add-undo', '07-preview',
    '08-watch-detail', '08b-edit-watch', '08c-watch-specifications', '09-binder', '09b-create-binder',
    '10-wishlist', '11-wishlist-edit', '12-more', '13-offline',
    '14-install-chrome', '14b-install-samsung', '14c-install-ios'
  ].map(name => '_tools/tests/vault-redesign-screens/' + name + '.jpg')
]);

export async function checkVaultAppIntegration({ git, base, head, changes, baseSite, previewSite, baseline, built }) {
  if (!changes.some(([status, path]) => status === 'M' && path === store) ||
      !changes.some(([, path]) => path === 'app/backup.js')) return false;

  for (const [status, path, ...otherPaths] of changes) {
    assert(approvedSource.has(path) && /^[AM]$/.test(status) && !otherPaths.length,
      'Unexpected source change in Vault app integration: ' + path);
    if (path === policy || path === policyTest) {
      assert.equal(status, 'A', 'Only the initial app integration may add ' + path);
    }
  }
  const original = git('merge-base', base, head).trim();
  const before = path => git('show', original + ':' + path);
  const after = path => git('show', head + ':' + path);
  assert(after(store) === before(store).replace(
    "fields.push('conflicts');",
    "fields.push('conflicts', 'value_history', 'binders', 'vault_photos', 'vault_extras');"
  ), 'Unexpected edit to the shared collection parser');

  // The existing catalogue checker can add the scoped app check and use its result.
  // Compare the rest against the base source so existing checks cannot change in this integration.
  const expectedChecker = before(checker)
    .replace("import { INTERNAL, plan, PUBLIC_UI } from '../public-build.mjs';",
      "import { INTERNAL, plan, PUBLIC_UI } from '../public-build.mjs';\n" +
      "import { checkVaultAppIntegration } from '../../_tools/check-vault-app-integration.mjs';")
    .replace('  const catalogue = !collectionOnly && !searchIntegration && !browseIntegration && !takedownOnly && paths.some(isCatalogue);',
      '  const appIntegration = await checkVaultAppIntegration({ git, base, head, changes, baseSite, previewSite, baseline, built });\n' +
      '  const catalogue = !collectionOnly && !searchIntegration && !browseIntegration && !takedownOnly && !appIntegration && paths.some(isCatalogue);');
  assert(after(checker) === expectedChecker, 'Unexpected edit to the catalogue production checker');

  const outside = paths => paths.filter(path => !changedOutput.has(path));
  const unrelated = outside(baseline);
  assert.deepEqual(outside(built), unrelated, 'Unrelated production output inventory changed in the Vault app integration');
  for (const path of unrelated) {
    if (!(await stat(join(baseSite, path))).isFile()) {
      assert((await stat(join(previewSite, path))).isDirectory(), path + ' stopped being a directory');
      continue;
    }
    const previous = await readFile(join(baseSite, path));
    const current = await readFile(join(previewSite, path));
    if (path === 'feed.xml') {
      const omitGeneratedTime = xml => xml.toString().replace(/(<feed[^>]*>[\s\S]*?<updated>)[^<]+/, '$1');
      assert.equal(omitGeneratedTime(current), omitGeneratedTime(previous), path + ' changed');
    } else if (path === 'sitemap.xml') {
      // Jekyll can reorder URLs and uses checkout-dependent mtimes for static files.
      const sitemap = xml => {
        const text = xml.toString().replace(/<lastmod>[^<]*<\/lastmod>/g, '<lastmod/>');
        const url = /<url>[\s\S]*?<\/url>/g;
        return [text.replace(url, ''), ...(text.match(url) ?? []).sort()];
      };
      assert.deepEqual(sitemap(current), sitemap(previous), path + ' changed');
    } else if (path === 'search.json') {
      const entries = json => JSON.parse(json).sort((a, b) => a.url.localeCompare(b.url));
      assert.deepEqual(entries(current), entries(previous), path + ' entries changed');
    } else {
      assert(current.equals(previous), path + ' changed outside the Vault app integration');
    }
  }
  return true;
}
