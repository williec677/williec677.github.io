const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

test('the Vault app integration allows only approved source and output changes', async t => {
  const { checkVaultAppIntegration } = await import('../check-vault-app-integration.mjs');
  const temp = await mkdtemp(join(tmpdir(), 'vault-app-integration-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const baseSite = join(temp, 'base');
  const previewSite = join(temp, 'pr');
  const store = 'watch-search/collection-store.js';
  const checker = '_catalogue_preview/tools/check-production.mjs';
  const originalChecker = [
    "import { INTERNAL, plan, PUBLIC_UI } from '../public-build.mjs';",
    '  const catalogue = !collectionOnly && !searchIntegration && !browseIntegration && !takedownOnly && paths.some(isCatalogue);'
  ].join('\n');
  const actualChecker = await readFile(join(__dirname, '../../', checker), 'utf8');
  const currentChecker = actualChecker.split('\n').filter(line =>
    line.includes('import { INTERNAL') || line.includes('import { checkVaultAppIntegration') ||
    line.includes('const appIntegration = ') || line.includes('const catalogue = ')).join('\n');
  const originalStore = "if (data.format === UNIFIED_FORMAT) fields.push('conflicts');";
  const currentStore = (await readFile(join(__dirname, '../../', store), 'utf8'))
    .split('\n').find(line => line.includes('fields.push(')).trim();
  const sources = {
    ['base:' + store]: originalStore, ['pr:' + store]: currentStore,
    ['base:' + checker]: originalChecker, ['pr:' + checker]: currentChecker
  };
  const git = (command, ref) => command === 'merge-base' ? 'base\n' : sources[ref];
  const changes = [['M', 'app/backup.js'], ['M', store], ['M', checker]];
  const baseline = ['about.html', 'app', 'app/index.html', 'feed.xml', 'search.json', 'sitemap.xml'];
  const built = [...baseline, 'app/portfolio.mjs'].sort();
  for (const root of [baseSite, previewSite]) {
    await mkdir(join(root, 'app'), { recursive: true });
    await writeFile(join(root, 'about.html'), '<p>About</p>');
    await writeFile(join(root, 'app/index.html'), root);
    await writeFile(join(root, 'feed.xml'), '<feed><updated>' + root + '</updated><entry>Same</entry></feed>');
    const entries = [{ url: '/app/', title: 'App' }, { url: '/about/', title: 'About' }];
    await writeFile(join(root, 'search.json'), JSON.stringify(root === baseSite ? entries : entries.reverse()));
    const urls = ['<url><loc>/about/</loc><lastmod>' + root + '</lastmod></url>', '<url><loc>/</loc></url>'];
    await writeFile(join(root, 'sitemap.xml'), (root === baseSite ? urls : urls.reverse()).join('\n'));
  }
  await writeFile(join(previewSite, 'app/portfolio.mjs'), '// Portfolio');
  const options = { git, base: 'base', head: 'pr', changes, baseline, built, baseSite, previewSite };
  assert.equal(await checkVaultAppIntegration(options), true);
  for (const path of ['about.md', 'app/unapproved.js', '_catalogue_preview/check-production.test.mjs']) {
    await assert.rejects(checkVaultAppIntegration({ ...options, changes: [...changes, ['M', path]] }), /Unexpected source change/);
  }
  sources['pr:' + checker] += '\n// Unrelated checker edit';
  await assert.rejects(checkVaultAppIntegration(options), /Unexpected edit to the catalogue production checker/);
  sources['pr:' + checker] = currentChecker;
  await assert.rejects(checkVaultAppIntegration({ ...options, built: [...built, 'rogue.html'] }), /inventory changed/);
  await writeFile(join(previewSite, 'about.html'), '<p>Changed</p>');
  await assert.rejects(checkVaultAppIntegration(options), /about.html changed outside/);
  await writeFile(join(previewSite, 'about.html'), '<p>About</p>');
  await writeFile(join(previewSite, 'sitemap.xml'), '<url><loc>/unrelated/</loc></url>');
  await assert.rejects(checkVaultAppIntegration(options), /sitemap.xml changed/);
  await writeFile(join(previewSite, 'sitemap.xml'), await readFile(join(baseSite, 'sitemap.xml')));
  await writeFile(join(previewSite, 'search.json'), '[]');
  await assert.rejects(checkVaultAppIntegration(options), /search.json entries changed/);
});
