'use strict';
// Tier 1A Strap Finder monetization and guide link checks.
// Source checks always run. Built page checks run when a Jekyll build is available
// (CI builds it to ../pr_site) or when SITE_DIR is set.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const straps = JSON.parse(fs.readFileSync(path.join(root, '_data/straps.json'), 'utf8'));
const layout = fs.readFileSync(path.join(root, '_layouts/strap-model.html'), 'utf8');
const hubSource = fs.readFileSync(path.join(root, 'strap-finder/index.html'), 'utf8');
const GUIDE = '/best-watch-straps-hamilton-khaki-field-38mm-20mm/';
const GUIDE_IDS = ['hamilton-khaki-field-mechanical', 'hamilton-khaki-field-auto-38'];
const REL = 'sponsored noopener noreferrer';

const workflowSite = path.resolve(root, '../pr_site');
const siteDir = process.env.SITE_DIR || (fs.existsSync(path.join(workflowSite, 'strap-finder/index.html')) ? workflowSite : null);
const decode = s => s.replace(/&amp;/g, '&');
function anchors(html) {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map(m => {
    const attrs = m[1];
    const get = name => { const a = attrs.match(new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"', 'i')); return a ? decode(a[1]) : null; };
    return { href: get('href'), rel: get('rel') || '', target: get('target'), text: m[2].replace(/[<>]/g, '').replace(/\s+/g, ' ').trim() };
  });
}
const section = (html, cls) => { const i = html.indexOf('<section class="' + cls + '"'); if (i < 0) return ''; return html.slice(i, html.indexOf('</section>', i)); };

test('strap data keeps 111 models and only the two Khaki Field 38mm models carry the strap guide link', () => {
  assert.equal(straps.length, 111);
  const withGuide = straps.filter(s => s.guide_url !== undefined || s.guide_title !== undefined).map(s => s.id).sort();
  assert.deepEqual(withGuide, [...GUIDE_IDS].sort());
  for (const id of GUIDE_IDS) {
    const s = straps.find(x => x.id === id);
    assert.equal(s.guide_url, GUIDE, id);
    assert.ok(s.guide_title && s.guide_title.length > 0, id + ' guide title');
    assert.equal(s.lug, 20, id);
  }
  const posts = fs.readdirSync(path.join(root, '_posts'));
  assert.ok(posts.some(p => p.endsWith('-best-watch-straps-hamilton-khaki-field-38mm-20mm.md')), 'guide post exists');
});

test('strap model layout renders the optional guide block and editorial content only when present', () => {
  assert.match(layout, /\{%-?\s*if m\.guide_url and m\.guide_url != ""\s*-?%\}/);
  assert.ok(layout.includes('Read the Full Strap Guide'));
  assert.match(layout, /assign sf_editorial = content \| strip/);
  assert.match(layout, /if sf_editorial != ""/);
});

test('built Strap Finder pages carry tagged Amazon and eBay affiliate CTAs with disclosure', t => {
  if (!siteDir) { t.diagnostic('Set SITE_DIR to verify the built Strap Finder pages.'); return; }
  let checked = 0;
  for (const m of straps) {
    const file = path.join(siteDir, 'strap-finder', m.id, 'index.html');
    const html = fs.readFileSync(file, 'utf8');
    assert.ok(html.includes('This page contains affiliate links.'), m.id + ' FTC disclosure');
    assert.ok(html.includes('As an Amazon Associate I earn from qualifying purchases.'), m.id + ' Amazon disclosure');
    const buy = section(html, 'sf-buy');
    assert.ok(buy, m.id + ' buy section');
    const links = anchors(buy);
    const amazon = links.filter(a => a.href && /^https:\/\/www\.amazon\.com\/s\?/.test(a.href));
    const ebay = links.filter(a => a.href && /^https:\/\/www\.ebay\.com\//.test(a.href));
    assert.ok(amazon.length >= 1, m.id + ' Amazon CTA');
    assert.equal(ebay.length, 1, m.id + ' one eBay watch CTA');
    for (const a of [...amazon, ...ebay]) {
      assert.equal(a.rel, REL, m.id + ' rel on ' + a.href);
      assert.equal(a.target, '_blank', m.id + ' target on ' + a.href);
    }
    for (const a of amazon) {
      const u = new URL(a.href);
      assert.deepEqual(u.searchParams.getAll('tag'), ['mrtictoctalk-20'], m.id + ' Amazon tag');
      const k = u.searchParams.get('k') || '';
      assert.ok(k.trim(), m.id + ' Amazon query');
      if (m.fit === 'standard') {
        assert.ok(k.startsWith(m.lug + 'mm '), m.id + ' Amazon search uses exact lug width: ' + k);
      } else {
        assert.ok(m.shop.some(s => s.q.replace(/\+/g, ' ') === k), m.id + ' special fit uses its model specific search: ' + k);
        assert.ok(!/^\d+mm /.test(k), m.id + ' special fit must not push a universal lug width strap');
      }
    }
    if (m.fit === 'standard') {
      const ks = amazon.map(a => new URL(a.href).searchParams.get('k'));
      for (const want of ['watch strap', 'nato watch strap', 'leather watch strap', 'fkm rubber watch strap', 'sailcloth watch strap']) {
        assert.ok(ks.includes(m.lug + 'mm ' + want), m.id + ' missing ' + want);
      }
    } else {
      assert.ok(/universal spring bar straps do not fit/.test(buy), m.id + ' special fit warning');
      assert.ok(!/universal \d+mm strap fits/.test(buy), m.id + ' special fit must not claim universal fit');
    }
    const e = new URL(ebay[0].href);
    assert.deepEqual(e.searchParams.getAll('campid'), ['5339239000'], m.id + ' eBay campid');
    const q = (e.searchParams.get('_nkw') || '').toLowerCase();
    for (const part of [m.brand, m.model, m.refs[0]]) {
      assert.ok(q.includes(part.toLowerCase()), m.id + ' eBay query missing ' + part + ': ' + q);
    }
    assert.ok(!/strap/.test(q), m.id + ' eBay watch query should target the watch');
    assert.equal(ebay[0].text, 'Shop this watch on eBay', m.id);
    assert.ok(!/\(Authenticity Guarantee\)/.test(ebay[0].text), m.id + ' button must not imply every listing qualifies');
    assert.match(buy, /Shop this watch on eBay<\/a>\s*<\/p>\s*<p class="meta sf-ebay-note">Look for the eBay Authenticity Guarantee badge on eligible listings\. Confirm the reference, condition and seller details before purchasing\.<\/p>/, m.id + ' eligibility note directly under the eBay button');
    for (const a of anchors(html)) {
      if (a.href && /amazon\.com|ebay\.com/.test(a.href)) assert.ok(!/blumsafe|takeads|briteco/i.test(a.href), m.id);
    }
    checked++;
  }
  assert.equal(checked, 111);
});

test('built Khaki Field Mechanical 38 and Auto 38 pages link to the strap guide, and no other model does', t => {
  if (!siteDir) { t.diagnostic('Set SITE_DIR to verify the built Strap Finder pages.'); return; }
  assert.ok(fs.existsSync(path.join(siteDir, GUIDE, 'index.html')), 'guide page is published');
  for (const m of straps) {
    const html = fs.readFileSync(path.join(siteDir, 'strap-finder', m.id, 'index.html'), 'utf8');
    const guide = anchors(html).filter(a => a.href === GUIDE && /Read the Full Strap Guide/.test(a.text));
    if (GUIDE_IDS.includes(m.id)) {
      assert.equal(guide.length, 1, m.id + ' guide CTA');
      assert.ok(html.includes('class="sf-guide"'), m.id + ' guide block');
    } else {
      assert.ok(!html.includes('class="sf-guide"'), m.id + ' unexpected guide block');
    }
    assert.ok(!html.includes('class="sf-editorial"'), m.id + ' blank pages render no editorial wrapper');
  }
});

test('built Strap Finder hub has disclosed Amazon lug width CTAs and a Browse watches on eBay CTA', t => {
  assert.ok(hubSource.includes('sf-buy'), 'hub source has buy section');
  if (!siteDir) { t.diagnostic('Set SITE_DIR to verify the built Strap Finder hub.'); return; }
  const html = fs.readFileSync(path.join(siteDir, 'strap-finder/index.html'), 'utf8');
  assert.ok(html.includes('This page contains affiliate links.'), 'hub disclosure');
  const buy = section(html, 'sf-buy');
  const links = anchors(buy);
  const amazon = links.filter(a => a.href && a.href.startsWith('https://www.amazon.com/s?'));
  const ebay = links.filter(a => a.href && a.href.startsWith('https://www.ebay.com/'));
  assert.ok(amazon.length >= 6, 'hub Amazon CTAs');
  assert.equal(ebay.length, 1, 'hub eBay CTA');
  for (const a of [...amazon, ...ebay]) {
    assert.equal(a.rel, REL, 'hub rel ' + a.href);
    assert.equal(a.target, '_blank', 'hub target ' + a.href);
  }
  for (const a of amazon) assert.deepEqual(new URL(a.href).searchParams.getAll('tag'), ['mrtictoctalk-20']);
  assert.deepEqual(new URL(ebay[0].href).searchParams.getAll('campid'), ['5339239000']);
  assert.equal(ebay[0].text, 'Browse watches on eBay');
  assert.match(buy, /Browse watches on eBay<\/a><\/p>\s*<p class="meta sf-ebay-note">Look for the eBay Authenticity Guarantee badge on eligible listings\. Confirm the reference, condition and seller details before purchasing\.<\/p>/, 'hub eligibility note directly under the eBay button');
  assert.ok(!hubSource.includes('Shop watches on eBay (Authenticity Guarantee)'), 'hub button no longer claims Authenticity Guarantee');
});

test('source wording uses Shop this watch on eBay and Browse watches on eBay with the eligibility note underneath', () => {
  assert.ok(layout.includes('>Shop this watch on eBay</a>'), 'model button label');
  assert.ok(!layout.includes('Shop this watch on eBay (Authenticity Guarantee)'), 'model button must not say Authenticity Guarantee');
  assert.match(layout, /Shop this watch on eBay<\/a>\s*<\/p>\s*<p class="meta sf-ebay-note">Look for the eBay Authenticity Guarantee badge on eligible listings\. Confirm the reference, condition and seller details before purchasing\.<\/p>/, 'model note is directly underneath the button');

  assert.ok(hubSource.includes('>Browse watches on eBay</a>'), 'hub button label');
  assert.ok(!hubSource.includes('(Authenticity Guarantee)'), 'hub no longer quotes Authenticity Guarantee on a button');
  assert.match(hubSource, /Browse watches on eBay<\/a><\/p>\s*<p class="meta sf-ebay-note">Look for the eBay Authenticity Guarantee badge on eligible listings\. Confirm the reference, condition and seller details before purchasing\.<\/p>/, 'hub note is directly underneath the button');
});

test('the private Vault app stays free of the public funnel and affiliate scripts', t => {
  if (!siteDir) { t.diagnostic('Set SITE_DIR to verify the built app.'); return; }
  const app = fs.readFileSync(path.join(siteDir, 'app/index.html'), 'utf8');
  assert.ok(!app.includes('public-funnel'), '/app/ must not load public-funnel.js');
  assert.ok(!app.includes('data-affiliate-partner'), '/app/ must not carry affiliate tracking attributes');
});
