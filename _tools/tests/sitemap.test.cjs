const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const lastName = 'Cama' + 'cho';
const keyUrls = ['/', '/app/', '/watches/', '/strap-finder/', '/market-intelligence/', '/collector-vault/'];
const todayET = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const validDay = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

// Minimal well formedness check: one root element, balanced tags, no stray markup.
function assertWellFormed(xml) {
  let body = xml.replace(/^\uFEFF/, '').replace(/^<\?xml[^?]*\?>\s*/, '');
  for (let start = body.indexOf('<!--'); start !== -1; start = body.indexOf('<!--')) {
    const end = body.indexOf('-->', start + 4);
    assert.notEqual(end, -1, 'unclosed XML comment');
    body = body.slice(0, start) + body.slice(end + 3);
  }
  const stack = [];
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let cursor = 0;
  let roots = 0;
  for (const match of body.matchAll(tag)) {
    const text = body.slice(cursor, match.index);
    assert.doesNotMatch(text, /[<>]/, 'stray markup in sitemap text');
    if (!stack.length) assert.equal(text.trim(), '', 'text outside the root element');
    cursor = match.index + match[0].length;
    if (match[1]) {
      assert.equal(stack.pop(), match[2], 'mismatched closing tag ' + match[2]);
    } else {
      if (!stack.length) roots++;
      if (!match[4]) stack.push(match[2]);
    }
  }
  assert.doesNotMatch(body.slice(cursor), /[<>]/, 'stray markup after the root element');
  assert.equal(stack.length, 0, 'unclosed tags');
  assert.equal(roots, 1, 'sitemap must have exactly one root element');
  assert.match(body, /^\s*<urlset\b/);
}

test('sitemap lastmod source data holds real YYYY-MM-DD dates and no private last name', () => {
  const data = JSON.parse(read('_data/sitemap_lastmod.json'));
  const today = todayET();
  assert.ok(validDay(data.snapshot), 'snapshot date');
  assert.ok(data.snapshot <= today, 'snapshot date is in the future');
  const entries = Object.entries(data.files);
  assert.ok(entries.length > 1000, 'expected the full sitemap source list');
  for (const [file, day] of entries) {
    assert.ok(validDay(day), file + ' has an invalid date ' + day);
    assert.ok(day <= today, file + ' has a future date ' + day);
  }
  const template = read('sitemap.xml');
  assert.match(template, /site\.data\.sitemap_lastmod/);
  for (const file of ['_data/sitemap_lastmod.json', 'sitemap.xml', '_tools/sitemap-lastmod.mjs', '_tools/tests/sitemap.test.cjs']) {
    assert.ok(!read(file).includes(lastName), file + ' contains the private last name');
  }
});

test('Built sitemap.xml is valid XML, lists each URL once, and gives every URL a real lastmod', t => {
  if (!process.env.SITE_DIR) return t.skip('Provide SITE_DIR to verify the Jekyll build.');
  const xml = fs.readFileSync(path.join(process.env.SITE_DIR, 'sitemap.xml'), 'utf8');
  assertWellFormed(xml);
  try {
    execFileSync('python3', ['-c', 'import sys, xml.etree.ElementTree as ET; ET.fromstring(sys.stdin.buffer.read())'], { input: xml });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const blocks = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(match => match[1]);
  assert.ok(blocks.length > 1000, 'sitemap lists ' + blocks.length + ' URLs');
  assert.equal((xml.match(/<loc>/g) || []).length, blocks.length, 'every loc sits inside a url entry');
  const locs = blocks.map(block => {
    const found = [...block.matchAll(/<loc>([^<]*)<\/loc>/g)];
    assert.equal(found.length, 1, 'one loc per url entry');
    return found[0][1];
  });
  const duplicates = locs.filter((loc, index) => locs.indexOf(loc) !== index);
  assert.deepEqual(duplicates, [], 'duplicate sitemap URLs');
  for (const key of keyUrls) {
    assert.ok(locs.includes('https://mrtictoctalk.com' + key), 'sitemap is missing ' + key);
  }
  const today = todayET();
  blocks.forEach((block, index) => {
    const mods = [...block.matchAll(/<lastmod>([^<]*)<\/lastmod>/g)];
    assert.equal(mods.length, 1, locs[index] + ' needs exactly one lastmod');
    const day = mods[0][1];
    assert.ok(validDay(day), locs[index] + ' has an invalid lastmod ' + day);
    assert.ok(day <= today, locs[index] + ' has a future lastmod ' + day);
  });
  assert.ok(!xml.includes(lastName), 'sitemap contains the private last name');
});
