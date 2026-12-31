'use strict';
// Affiliate link allowlist and tamper check. Runs in CI on every pull request via
// node --test _tools/tests/*.test.cjs (.github/workflows/pr-checks.yml).
// Read only: it never edits files. It checks the repository source and, when a
// Jekyll build is available (CI builds it to ../pr_site), the built HTML too.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
const AMAZON_TAG = 'mrtictoctalk-20';
const EBAY_CAMPID = '5339239000';
// Keep private surname out of the public repo entirely via SHA-256 token hash.
const BANNED = ['watchlog' + '.dev', 'william' + '-c'];
const BANNED_WORD_HASHES = new Set(['d9100bd7edecaeee04226b2b9cae70573ef9053f1576f9e5ed1ed2da64c6a212']);
function hasBannedWordHash(text) {
  const seen = new Set();
  for (const m of text.toLowerCase().matchAll(/[a-z]{5,20}/g)) {
    const w = m[0];
    if (seen.has(w)) continue;
    seen.add(w);
    if (BANNED_WORD_HASHES.has(crypto.createHash('sha256').update(w).digest('hex'))) return true;
  }
  return false;
}

// Approved partner programs: exact host plus the exact referral parameter and value.
const PARTNERS = {
  blackland: { host: 'blacklandwatchco.com', param: 'ref', value: 'MRTICTOCTALK' },
  'tsar-bomba': { host: 'tsarbomba.com', param: 'ref', value: 'gwjrjgeb' },
  nwstraps: { host: 'nwstraps.com', param: 'sca_ref', value: '12799774.nirNn5HJqU' },
  styx: { host: 'www.styxwatch.com', param: 'sca_ref', value: '12735692.SG9rzbfOBw' },
  sangamon: { host: 'sangamonwatches.com', param: 'ref', value: 'hrcyltby' },
  'northern-star': { host: 'www.northernstarwatch.com', param: 'af', value: 'E4E0S' },
  addiesdive: { host: 'addiesdivewatches.de', param: 'ref', value: 'hhpwyvjv' },
  ferro: { host: 'www.ferrowatches.com', param: 'ref', value: 'mrtictoctalk' },
  suitisbest: { host: 'suitisbest.com', param: 'referral_code', value: 'C0XTRADCGTLS' },
  'japan-watch-parts': { host: 'www.japanwatchparts.co.uk', param: 'ref', value: 'mrtictoctalk' },
  'olto-8': { host: 'olto-8.com', param: null, value: null, exact: 'https://olto-8.com/mrtictoctalk' },
  'volt-weiss': { host: 'voltweiss.com', param: null, value: null, exact: 'https://voltweiss.com/ref/mrtictoctalk/' },
  'jack-turner': { host: 'www.jackturnerwatches.com', param: 'sca_ref', value: '13018030.RUHtGONpN2' },
  'oysters-jubilee': { host: 'www.oystersjubilee.com', param: 'sca_ref', value: '13026933.2SO2m7DgZmXC5Rq3' },
  'olevs': { host: 'olevsstore.com', param: null, value: null, exact: 'https://olevsstore.com/aff/13/' },
  'kompas': { host: 'www.kompaswatches.com', param: 'ref', value: 'MRTICTOCTALK' },
};
const PARTNER_HOSTS = new Set(Object.values(PARTNERS).map(p => p.host));
const SPONSORED_HOSTS = new Set([...PARTNER_HOSTS, 'www.amazon.com', 'amazon.com', 'www.ebay.com', 'ebay.com']);
const REFERRAL_PARAMS = ['ref', 'sca_ref', 'referral_code', 'af', 'aff', 'affid', 'tag', 'campid'];

const SKIP_DIRS = new Set(['.git', 'node_modules', '_site', 'vendor', '.jekyll-cache', '.sass-cache']);
const TEXT_EXT = new Set(['.html', '.md', '.markdown', '.yml', '.yaml', '.json', '.js', '.mjs', '.cjs', '.liquid', '.xml', '.txt', '.css', '.webmanifest']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}
const rel = (base, file) => path.relative(base, file).split(path.sep).join('/');
const isText = file => TEXT_EXT.has(path.extname(file).toLowerCase());

function builtDirs() {
  const candidates = [process.env.AFFILIATE_SITE_DIR, path.join(root, '_site'), path.resolve(root, '../pr_site')].filter(Boolean);
  return candidates.filter(d => fs.existsSync(path.join(d, 'index.html')));
}

function decodeEntities(s) {
  return s.replace(/&(?:amp|#38|quot);/g, entity => (entity === '&quot;' ? '"' : '&'));
}

// Minimal YAML reader for the flat list format used by _data/partner_shops.yml.
function parsePartnerShops(text) {
  const entries = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*#/.test(raw) || !raw.trim()) continue;
    const start = raw.match(/^\s*-\s+id:\s*(.+?)\s*$/);
    if (start) {
      current = { id: start[1].replace(/^["']|["']$/g, '') };
      entries.push(current);
      continue;
    }
    const kv = raw.match(/^\s+([A-Za-z_]+):\s*(.*?)\s*$/);
    if (kv && current) {
      let v = kv[2];
      if (/^".*"$/.test(v) || /^'.*'$/.test(v)) v = v.slice(1, -1);
      current[kv[1]] = v === 'true' ? true : v === 'false' ? false : v;
    }
  }
  return entries;
}

function anchors(html) {
  const out = [];
  for (const m of html.matchAll(/<a\b([^>]*)>/gi)) {
    const attrs = m[1];
    const href = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const relAttr = attrs.match(/\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    out.push({ href: href ? decodeEntities(href[1] ?? href[2]) : null, rel: relAttr ? (relAttr[1] ?? relAttr[2]) : '' });
  }
  return out;
}

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return null; }
}

test('partner shops: every active entry is on the approved allowlist with its exact referral code', () => {
  const shops = parsePartnerShops(fs.readFileSync(path.join(root, '_data/partner_shops.yml'), 'utf8'));
  assert.ok(shops.length >= 10, 'partner_shops.yml parsed');
  const problems = [];
  for (const s of shops) {
    const url = s.url || '';
    if (s.active === true) {
      const rule = PARTNERS[s.id];
      if (!rule) { problems.push(s.id + ': active but not on the approved partner allowlist'); continue; }
      if (!/^https:\/\//.test(url)) { problems.push(s.id + ': active URL must use https://'); continue; }
      let u;
      try { u = new URL(url); } catch { problems.push(s.id + ': URL does not parse'); continue; }
      if (u.hostname.toLowerCase() !== rule.host) problems.push(s.id + ': host ' + u.hostname + ' is not approved host ' + rule.host);
      if (rule.exact) {
        if (url !== rule.exact) problems.push(s.id + ': URL must be exactly the approved referral link');
      } else {
        const values = u.searchParams.getAll(rule.param);
        if (values.length !== 1 || values[0] !== rule.value) problems.push(s.id + ': ' + rule.param + ' must be exactly the approved code');
      }
      for (const p of REFERRAL_PARAMS) {
        if (p !== rule.param && u.searchParams.has(p)) problems.push(s.id + ': unexpected tracking parameter ' + p);
      }
    }
    const lower = (url + ' ' + (s.code || '')).toLowerCase();
    for (const b of BANNED) if (lower.includes(b)) problems.push(s.id + ': contains a banned string');
    if (hasBannedWordHash(lower)) problems.push(s.id + ': contains a private name');
  }
  assert.deepEqual(problems, []);
});

test('partner referral links anywhere in site source point at approved hosts with approved codes', () => {
  const byHost = new Map(Object.values(PARTNERS).map(p => [p.host, p]));
  const problems = [];
  for (const file of walk(root)) {
    if (!isText(file)) continue;
    const r = rel(root, file);
    if (r.startsWith('_tools/tests/affiliate-allowlist')) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/https?:\/\/[^\s"'<>)\]}]+/g)) {
      const raw = decodeEntities(m[0]);
      const host = hostOf(raw);
      if (!host || !byHost.has(host)) continue;
      const rule = byHost.get(host);
      if (!raw.startsWith('https://')) problems.push(r + ': partner link not https: ' + raw);
      let u;
      try { u = new URL(raw); } catch { continue; }
      if (rule.param && u.searchParams.has(rule.param) && u.searchParams.get(rule.param) !== rule.value) {
        problems.push(r + ': partner link has a changed ' + rule.param + ' code: ' + raw);
      }
    }
  }
  assert.deepEqual(problems, []);
});

function checkAmazonAndEbay(base, label, problems, requireTags) {
  for (const file of walk(base)) {
    if (!isText(file)) continue;
    const r = label + rel(base, file);
    if (r.endsWith('_tools/tests/affiliate-allowlist.test.cjs')) continue;
    const text = decodeEntities(fs.readFileSync(file, 'utf8'));
    // Any Amazon tracking tag anywhere must be our tag.
    for (const m of text.matchAll(/amazon\.[a-z.]+\/[^\s"'<>]*?[?&]tag=([^&\s"'<>#]*)/gi)) {
      if (m[1] !== AMAZON_TAG && !/^\{\{/.test(m[1])) problems.push(r + ': Amazon tag tampered: tag=' + m[1]);
    }
    for (const m of text.matchAll(/[?&]campid=([^&\s"'<>#]*)/gi)) {
      // aff.html builds the value with Liquid: campid=' | append: site.affiliates.ebay_campid
      const liquid = m[1] === '' && /^'\s*\|\s*append:\s*site\.affiliates\.ebay_campid/.test(text.slice(m.index + m[0].length));
      if (m[1] !== EBAY_CAMPID && !liquid) problems.push(r + ': eBay campid tampered: campid=' + m[1]);
    }
    // Empty Amazon search queries (k=).
    for (const m of text.matchAll(/amazon\.[a-z.]+\/[^\s"'<>]*?[?&]k=(?=&|["'\s<>]|$)/gi)) {
      problems.push(r + ': empty Amazon k= query: ' + m[0]);
    }
    if (requireTags && file.endsWith('.html')) {
      for (const a of anchors(text)) {
        if (!a.href || a.href.includes('{{')) continue;
        const host = hostOf(a.href);
        if (!host) continue;
        if (/(^|\.)amazon\.com$/.test(host)) {
          const tags = new URL(a.href).searchParams.getAll('tag');
          if (tags.length !== 1 || tags[0] !== AMAZON_TAG) problems.push(r + ': Amazon link without exactly tag=' + AMAZON_TAG + ': ' + a.href);
        }
        if (/(^|\.)ebay\.com$/.test(host) && /\bsponsored\b/.test(a.rel)) {
          const ids = new URL(a.href).searchParams.getAll('campid');
          if (ids.length !== 1 || ids[0] !== EBAY_CAMPID) problems.push(r + ': eBay affiliate link without exactly campid=' + EBAY_CAMPID + ': ' + a.href);
        }
      }
    }
  }
}

test('Amazon links use only tag=mrtictoctalk-20 and never an empty k= query', () => {
  const problems = [];
  const cfg = fs.readFileSync(path.join(root, '_config.yml'), 'utf8');
  const tag = cfg.match(/^\s*amazon_tag:\s*["']?([^"'\s#]*)/m);
  assert.ok(tag && tag[1] === AMAZON_TAG, '_config.yml amazon_tag must be ' + AMAZON_TAG);
  checkAmazonAndEbay(root, '', problems, false);
  for (const d of builtDirs()) checkAmazonAndEbay(d, 'built:', problems, true);
  assert.deepEqual(problems, []);
});

test('eBay Partner Network links use only campid=5339239000', () => {
  const problems = [];
  const cfg = fs.readFileSync(path.join(root, '_config.yml'), 'utf8');
  const id = cfg.match(/^\s*ebay_campid:\s*["']?([^"'\s#]*)/m);
  assert.ok(id && id[1] === EBAY_CAMPID, '_config.yml ebay_campid must be ' + EBAY_CAMPID);
  checkAmazonAndEbay(root, '', problems, false);
  for (const d of builtDirs()) checkAmazonAndEbay(d, 'built:', problems, true);
  assert.deepEqual([...new Set(problems.filter(p => /campid|eBay/.test(p)))], []);
});

function checkSponsored(base, label, problems) {
  for (const file of walk(base)) {
    if (!file.endsWith('.html')) continue;
    const r = label + rel(base, file);
    const html = fs.readFileSync(file, 'utf8');
    for (const a of anchors(html)) {
      if (!/\bsponsored\b/.test(a.rel) || !a.href) continue;
      if (a.href.includes('{{') || a.href.includes('{%')) continue; // Liquid template, checked in the build
      if (!/^https:\/\//.test(a.href)) { problems.push(r + ': sponsored link is not https: ' + a.href); continue; }
      if (!/\bnoopener\b/.test(a.rel)) problems.push(r + ': sponsored link missing noopener: ' + a.href);
      const host = hostOf(a.href);
      if (!host || !SPONSORED_HOSTS.has(host)) problems.push(r + ': sponsored link host not on allowlist: ' + a.href);
      if (host && PARTNER_HOSTS.has(host)) {
        const rule = Object.values(PARTNERS).find(p => p.host === host);
        const u = new URL(a.href);
        if (rule.exact ? decodeEntities(a.href) !== rule.exact : u.searchParams.get(rule.param) !== rule.value) problems.push(r + ': partner link missing or changed referral code: ' + a.href);
      }
    }
  }
}

test('sponsored outbound links use https, include noopener and point at approved hosts', () => {
  const problems = [];
  checkSponsored(root, '', problems);
  for (const d of builtDirs()) checkSponsored(d, 'built:', problems);
  assert.deepEqual(problems, []);
});

test('no Watchlog referral, username or owner last name anywhere in site source', () => {
  const problems = [];
  const roots = ['_data', '_layouts', '_includes', '_posts', '_pages', 'app', '_config.yml'];
  const files = [];
  for (const p of roots) {
    const full = path.join(root, p);
    if (!fs.existsSync(full)) continue;
    if (fs.statSync(full).isDirectory()) walk(full, files); else files.push(full);
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && /\.(html|md|markdown|yml|txt|xml|json)$/i.test(entry.name)) files.push(path.join(root, entry.name));
  }
  for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
    if (dir.isDirectory() && !SKIP_DIRS.has(dir.name) && !dir.name.startsWith('_') && !['watch-search', 'watches', 'assets', 'node_modules'].includes(dir.name)) {
      for (const f of walk(path.join(root, dir.name))) files.push(f);
    }
  }
  for (const file of new Set(files)) {
    if (!isText(file)) continue;
    const lower = fs.readFileSync(file, 'utf8').toLowerCase();
    for (const b of BANNED) if (lower.includes(b)) problems.push(rel(root, file) + ': contains a banned string');
    if (hasBannedWordHash(lower)) problems.push(rel(root, file) + ': contains a private name');
  }
  assert.deepEqual(problems, []);
});

test('parser sanity: detects a tampered partner code and a tampered Amazon tag', () => {
  const shops = parsePartnerShops('- id: ferro\n  active: true\n  url: "https://www.ferrowatches.com?ref=someone-else"\n');
  assert.equal(shops[0].url, 'https://www.ferrowatches.com?ref=someone-else');
  assert.notEqual(new URL(shops[0].url).searchParams.get('ref'), PARTNERS.ferro.value);
  const bad = decodeEntities('https://www.amazon.com/s?k=watch&amp;tag=other-20');
  assert.equal([...bad.matchAll(/amazon\.[a-z.]+\/[^\s"'<>]*?[?&]tag=([^&\s"'<>#]*)/gi)][0][1], 'other-20');
  const a = anchors('<a href="http://example.com/x" rel="sponsored nofollow">x</a>')[0];
  assert.equal(a.rel, 'sponsored nofollow');
});
