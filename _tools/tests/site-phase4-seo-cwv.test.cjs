const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const lastName = 'Cama' + 'cho';

test('sitemap configuration excludes the ownership verification page', () => {
  const config = read('_config.yml');
  const sitemap = read('sitemap.xml');
  assert.match(config, /path: "fo-verify\.html"[\s\S]*?sitemap: false/);
  assert.match(sitemap, /item\.name != "fo-verify\.html"/);
  assert.doesNotMatch(sitemap, /<loc>[^<]*fo-verify\.html/);
});

test('legacy strap finder and privacy .html URLs redirect to the canonical pages', () => {
  const strap = read('strap-finder/rolex-submariner-41-html-redirect.html');
  assert.match(strap, /permalink: \/strap-finder\/rolex-submariner-41\.html/);
  assert.match(strap, /http-equiv="refresh" content="0; url=\/strap-finder\/rolex-submariner-41\/"/);
  assert.match(strap, /rel="canonical" href="https:\/\/mrtictoctalk\.com\/strap-finder\/rolex-submariner-41\/"/);
  assert.match(strap, /sitemap: false/);
  const privacy = read('privacy-html-redirect.html');
  assert.match(privacy, /permalink: \/privacy\.html/);
  assert.match(privacy, /url=\/privacy\//);
  const target = read('strap-finder/rolex-submariner-41.html');
  assert.match(target, /permalink: \/strap-finder\/rolex-submariner-41\//);
});

test('/app/ has zero GA4 or third-party telemetry hooks', () => {
  const files = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(html|js|css|json|webmanifest)$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(root, 'app'));
  files.push(path.join(root, '_layouts/vault-app.html'));
  const banned = /googletagmanager|google-analytics|gtag\(|G-PD7095GQ1D|kit\.com|convertkit|sendBeacon|\/g\/collect|public-funnel/;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, banned, path.relative(root, file) + ' contains telemetry');
  }
  const layout = read('_layouts/default.html');
  assert.match(layout, /\{% if site_tracking %\}<script src="\{\{ '\/assets\/js\/public-funnel\.js' \| relative_url \}\}" defer><\/script>\{% endif %\}/);
  assert.match(layout, /page\.private_tool or page\.url == "\/search\/"/);
});

test('/watch-search/ reserves browse height and renders style cards in the initial HTML', () => {
  const html = read('watch-search/index.html');
  const css = read('watch-search/find.css');
  const js = read('watch-search/find.js');
  assert.match(html, /id="styles"><a class="watch-tile"/);
  assert.match(html, /id="brands"><a class="watch-tile"/);
  assert.match(html, /Browse by style/);
  assert.match(html, /id="catalogue-coverage" class="hint">This catalogue lists /);
  assert.match(css, /#styles \{ min-height:/);
  assert.match(css, /#brands \{ min-height:/);
  assert.match(js, /if \(!brandGrid\.children\.length\)/);
  assert.match(js, /if \(!styleGrid\.children\.length\)/);
});

test('homepage LCP hero uses responsive sources, dimensions and high fetch priority', () => {
  const index = read('index.html');
  const layout = read('_layouts/default.html');
  const featured = read('_includes/home-featured.html');
  assert.match(index, /fetchpriority="high"/);
  assert.match(index, /width="960" height="600"/);
  assert.match(index, /srcset="\{\{ hero_srcset \}\}"/);
  assert.match(index, /sizes="\{\{ hero_sizes \}\}"/);
  assert.match(featured, /-480w\.webp/);
  assert.match(featured, /-768w\.webp/);
  assert.match(layout, /rel="preload" as="image"/);
  assert.match(layout, /imagesrcset/);
  assert.ok(fs.existsSync(path.join(root, 'assets/img/watches/breguet-classique-7155-chinese-new-year-2027-goat-480w.webp')));
  assert.ok(fs.existsSync(path.join(root, 'assets/img/watches/breguet-classique-7155-chinese-new-year-2027-goat-768w.webp')));
  const small = fs.statSync(path.join(root, 'assets/img/watches/breguet-classique-7155-chinese-new-year-2027-goat-480w.webp')).size;
  const original = fs.statSync(path.join(root, 'assets/img/watches/breguet-classique-7155-chinese-new-year-2027-goat.webp')).size;
  assert.ok(small < original / 2, 'mobile hero should be much smaller than the original');
  assert.match(index, /loading="lazy" decoding="async"/);
});

test('public funnel events stay categorical and the landing page names Collector\'s Vault', () => {
  const funnel = read('assets/js/public-funnel.js');
  assert.match(funnel, /vault_cta_click/);
  assert.match(funnel, /strap_finder_use/);
  assert.match(funnel, /newsletter_signup/);
  assert.match(funnel, /path\.indexOf\('\/app\/'\) === 0/);
  assert.doesNotMatch(funnel, /serial|purchase price|email address/i);
  const landing = read('collector-vault/index.html');
  assert.match(landing, /About Collector's Vault/);
  assert.match(landing, /FAQPage/);
  assert.match(landing, /encrypted Full Vault backup/);
  assert.match(read('_includes/collector-head.html'), /Collector's Vault/);
  for (const file of ['index.html', 'collector-vault/index.html', 'assets/js/public-funnel.js', 'sitemap.xml', '_config.yml']) {
    assert.ok(!read(file).includes(lastName), file + ' contains the private last name');
  }
});

test('built site keeps verification pages out of the sitemap and publishes the legacy redirect', t => {
  if (!process.env.SITE_DIR) return t.skip('Provide SITE_DIR to verify the Jekyll build.');
  const site = process.env.SITE_DIR;
  const xml = fs.readFileSync(path.join(site, 'sitemap.xml'), 'utf8');
  assert.doesNotMatch(xml, /fo-verify\.html/);
  assert.doesNotMatch(xml, /google13bdca9921e07c3d\.html/);
  const redirect = fs.readFileSync(path.join(site, 'strap-finder/rolex-submariner-41.html'), 'utf8');
  assert.match(redirect, /rolex-submariner-41\//);
  const home = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
  assert.match(home, /fetchpriority="high"/);
  assert.match(home, /srcset=/);
  assert.match(home, /rel="preload" as="image"/);
  const app = fs.readFileSync(path.join(site, 'app/index.html'), 'utf8');
  assert.doesNotMatch(app, /googletagmanager|G-PD7095GQ1D|public-funnel|gtag\(/);
  const search = fs.readFileSync(path.join(site, 'watch-search/index.html'), 'utf8');
  assert.match(search, /id="styles"><a class="watch-tile"/);
  assert.doesNotMatch(search, /public-funnel\.js/);
});
