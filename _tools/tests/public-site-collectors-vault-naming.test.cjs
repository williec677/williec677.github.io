const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

// ChatGPT Audit #2, Sections 13 and 15 (standardize "Collector's Vault") and P0.01
// (dedicated Vault origin isolation, migration verification path, preserved original
// records, browser storage limits). Public site sources only.

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// "Collector Vault" without the apostrophe, including HTML entity and curly forms of
// an apostrophe that would still read correctly are NOT matched; only the missing one.
const missingApostrophe = /Collector(?:\s|&nbsp;|&#32;|\u00a0)+Vault/i;

// The app and catalogue preview sources, plus build and tooling output, are not scanned here.
// Market Intelligence, Strap Finder, Find a Watch and the watch directory pages are scanned.
const skipDirs = new Set([
  'app', '_catalogue_preview',
  '_site', '.git', 'node_modules', '.jekyll-cache', '.sass-cache', '_tools',
]);
const pageExt = /\.(html|md|markdown)$/;

function publicPages(dir = root, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (dir === root && skipDirs.has(entry.name)) continue;
      if (entry.name.startsWith('.')) continue;
      publicPages(full, out);
    } else if (pageExt.test(entry.name)) {
      out.push(path.relative(root, full));
    }
  }
  return out;
}

test('shared site header, mobile menu and footer use "Collector\'s Vault"', () => {
  const chrome = read('_includes/site-chrome.html');
  assert.doesNotMatch(chrome, missingApostrophe);
  const labels = chrome.match(/>Collector's Vault<\/a>/g) || [];
  assert.equal(labels.length, 3, 'desktop header link, mobile menu link and footer link');
  assert.match(chrome, /href="\{\{ '\/collector-vault\/' \| relative_url \}\}"/);
});

test('homepage names the Vault "Collector\'s Vault" everywhere it is visible', () => {
  const home = read('index.html');
  assert.doesNotMatch(home, missingApostrophe);
  assert.match(home, /<h3 id="desk-vault">Collector's Vault<\/h3>/);
  assert.match(home, /Get the Collector's Vault app/);
});

test('privacy page names the Vault "Collector\'s Vault" everywhere', () => {
  const privacy = read('privacy.md');
  assert.doesNotMatch(privacy, missingApostrophe);
  assert.match(privacy, /^## Collector's Vault$/m);
  assert.match(privacy, /^The Collector's Vault keeps your watches/m);
});

test('no public site page, layout, include, title or meta description says "Collector Vault"', () => {
  const files = publicPages().concat(['_layouts', '_includes'].flatMap(d =>
    fs.readdirSync(path.join(root, d)).filter(f => f.endsWith('.html')).map(f => d + '/' + f)));
  assert.ok(files.includes('index.html') && files.includes('privacy.md'));
  assert.ok(files.includes('collector-vault/index.html') && files.includes('tools/index.html'));
  assert.ok(files.includes('market-intelligence/index.html'), 'Market Intelligence is scanned');
  assert.ok(files.some(f => f.startsWith('strap-finder/')) && files.some(f => f.startsWith('watches/')), 'Strap Finder and watch directory pages are scanned');
  const bad = files.filter(f => missingApostrophe.test(read(f)));
  assert.deepEqual(bad, [], 'pages still using "Collector Vault": ' + bad.join(', '));
});

test('internal URLs, ids and classes that use collector-vault are unchanged', () => {
  assert.match(read('collector-vault/index.html'), /^permalink: \/collector-vault\/$/m);
  assert.match(read('_includes/site-chrome.html'), /'\/collector-vault\/' \| relative_url/);
  assert.match(read('index.html'), /href="\{\{ '\/collector-vault\/' \| relative_url \}\}"/);
  assert.match(read('tools/index.html'), /'\/collector-vault\/' \| relative_url/);
});

test('existing /app/ links and the website register stay in place while the launch hold is on', () => {
  const landing = read('collector-vault/index.html');
  assert.match(landing, /href="\{\{ '\/app\/' \| relative_url \}\}">Open Collector's Vault/);
  assert.match(landing, /<div id="vault" data-base=/);
  assert.match(landing, /id="clear-vault"/);
  assert.match(read('index.html'), /href="\{\{ '\/app\/' \| relative_url \}\}">Get the Collector's Vault app/);
  for (const f of ['privacy.md', 'collector-vault/index.html', '_includes/site-chrome.html', 'index.html']) {
    assert.doesNotMatch(read(f), /href="https:\/\/vault\.mrtictoctalk\.com/, f + ' must not link visitors to the held vault host');
  }
});

test('privacy page documents dedicated Vault origin isolation and the migration verification path (P0.01)', () => {
  const privacy = read('privacy.md');
  assert.match(privacy, /^## Dedicated Collector's Vault address and moving your records$/m);
  assert.match(privacy, /dedicated Collector's Vault address, vault\.mrtictoctalk\.com/);
  assert.match(privacy, /records saved on mrtictoctalk\.com do not appear automatically on vault\.mrtictoctalk\.com/);
  assert.match(privacy, /public launch of vault\.mrtictoctalk\.com is still on hold/);
  assert.match(privacy, /existing links to \/app\/ stay as they are/);
  assert.match(privacy, /local register on the Collector's Vault page \(\/collector-vault\/\) stays in place/);
  assert.match(privacy, /export an encrypted Full Vault Bundle and keep the file somewhere safe/);
  assert.match(privacy, /import that bundle/);
  assert.match(privacy, /Check the migration report/);
  assert.match(privacy, /original records on mrtictoctalk\.com are preserved until restoration on the dedicated address is confirmed/);
});

test('privacy page documents browser storage limits and why encrypted Full Vault backups are recommended (P0.01)', () => {
  const privacy = read('privacy.md');
  assert.match(privacy, /^## Where Collector's Vault stores your records$/m);
  assert.match(privacy, /localStorage and IndexedDB/);
  assert.match(privacy, /limited amount of space/);
  assert.match(privacy, /clear saved data when you clear browsing data/);
  assert.match(privacy, /do not appear in another browser or on another device/);
  assert.match(privacy, /recommended backup is the encrypted Full Vault Bundle/);
});

test("Collector's Vault guide page carries the storage and dedicated address notes (P0.01)", () => {
  const landing = read('collector-vault/index.html');
  assert.match(landing, /id="vault-storage-note"/);
  assert.match(landing, /localStorage and IndexedDB/);
  assert.match(landing, /id="vault-origin-note"/);
  assert.match(landing, /vault\.mrtictoctalk\.com/);
  assert.match(landing, /public launch is still on hold/);
  assert.match(landing, /original records are preserved until restoration there is confirmed/);
});

test('new public disclosures do not include the owner last name', () => {
  const lastName = 'Cama' + 'cho';
  for (const f of ['privacy.md', 'collector-vault/index.html', 'index.html', '_includes/site-chrome.html']) {
    assert.ok(!read(f).includes(lastName), f);
  }
});

test('Market Intelligence ownership resources link says "Open Collector\'s Vault"', () => {
  const market = read('market-intelligence/index.html');
  assert.doesNotMatch(market, missingApostrophe);
  assert.match(market, /href="\{\{ '\/collector-vault\/' \| relative_url \}\}" data-collector-link="collector_vault" data-placement="ownership">Open Collector's Vault<\/a>/);
});
