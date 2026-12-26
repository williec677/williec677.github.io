'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const straps = JSON.parse(fs.readFileSync(path.join(root, '_data/straps.json'), 'utf8'));
const sizes = JSON.parse(fs.readFileSync(path.join(root, '_data/strap_sizes.json'), 'utf8'));
const officialHosts = new Set(['www.tudorwatch.com', 'www.omegawatches.com', 'www.hamiltonwatch.com']);
const added = straps.filter(strap => strap.lug_source === 'official');

test('strap finder coverage grew with officially sourced lug widths only', () => {
  assert.ok(straps.length > 76, 'expected more than the 76 watches reviewed in the audit');
  assert.equal(new Set(straps.map(strap => strap.id)).size, straps.length);
  assert.ok(added.length >= 30, 'expected the official expansion');
  for (const strap of added) {
    assert.equal(strap.verified_on, '2026-12-26', strap.id);
    assert.ok(strap.sources.length >= 1, strap.id);
    for (const source of strap.sources) {
      const url = new URL(source);
      assert.equal(url.protocol, 'https:', strap.id);
      assert.ok(officialHosts.has(url.hostname), strap.id + ' source is not an official brand page: ' + source);
    }
    if (strap.fit === 'standard') {
      assert.ok(Number.isInteger(strap.lug) && strap.lug >= 18 && strap.lug <= 24, strap.id + ' lug width');
      assert.equal(strap.official_lug_mm, undefined, strap.id);
    } else {
      assert.equal(strap.lug, null, strap.id + ' special fits stay out of the standard size lists');
      assert.ok(Number.isInteger(strap.official_lug_mm), strap.id + ' official lug width');
      assert.ok(strap.restriction && /spring bar straps do not fit/.test(strap.restriction), strap.id + ' restriction');
    }
    const page = path.join(root, 'strap-finder', strap.id + '.html');
    assert.ok(fs.existsSync(page), 'missing page for ' + strap.id);
    const stub = fs.readFileSync(page, 'utf8');
    assert.ok(stub.includes('strap_id: ' + strap.id));
    assert.ok(stub.includes('permalink: /strap-finder/' + strap.id + '/'));
  }
});

test('size lists and special fits match the strap records', () => {
  const listed = sizes.sizes.flatMap(size => size.ids);
  const standard = straps.filter(strap => strap.fit === 'standard');
  assert.deepEqual([...listed].sort(), standard.map(strap => strap.id).sort());
  for (const size of sizes.sizes) {
    for (const id of size.ids) {
      const strap = straps.find(item => item.id === id);
      assert.equal(strap.lug, size.mm, id);
      assert.equal(strap.fit, 'standard', id);
    }
  }
  assert.deepEqual([...sizes.special].sort(), straps.filter(strap => strap.fit !== 'standard').map(strap => strap.id).sort());
  assert.ok(sizes.special.includes('tudor-pelagos-fxd'));
  assert.ok(sizes.special.includes('tudor-pelagos-fxd-chrono'));
});

test('strap finder pages distinguish standard spring bar straps from integrated and proprietary fits', t => {
  const index = fs.readFileSync(path.join(root, 'strap-finder/index.html'), 'utf8');
  const layout = fs.readFileSync(path.join(root, '_layouts/strap-model.html'), 'utf8');
  assert.ok(index.includes('Standard spring bar straps'));
  assert.ok(index.includes('Integrated bracelet. Standard spring bar straps do not fit.'));
  assert.ok(index.includes('Proprietary attachment. Standard spring bar straps do not fit.'));
  assert.ok(layout.includes('Fit type'));
  assert.ok(layout.includes('Compatibility restriction'));

  const workflowSite = path.resolve(root, '../pr_site');
  const siteDir = process.env.SITE_DIR || (fs.existsSync(path.join(workflowSite, 'strap-finder/index.html')) ? workflowSite : null);
  if (!siteDir) {
    t.diagnostic('Set SITE_DIR to verify the built Strap Finder pages.');
    return;
  }
  const built = fs.readFileSync(path.join(siteDir, 'strap-finder/index.html'), 'utf8');
  assert.ok(built.includes(straps.length + ' watches so far'));
  assert.ok(built.includes(added.length + ' of them were added from the brand\'s own official product page.'));
  const standardCount = straps.filter(strap => strap.fit === 'standard').length;
  assert.ok(built.includes('(' + standardCount + ' watches)'));
  assert.ok(built.includes('(' + (straps.length - standardCount) + ' watches)'));
  for (const strap of straps) {
    const detail = fs.readFileSync(path.join(siteDir, 'strap-finder', strap.id, 'index.html'), 'utf8');
    assert.ok(detail.includes('Fit type'), strap.id);
    if (strap.fit === 'standard') {
      assert.ok(detail.includes('standard spring bar straps'), strap.id);
      assert.ok(detail.includes('<td>' + strap.lug + 'mm</td>'), strap.id + ' lug width');
    } else {
      assert.ok(detail.includes('model specific'), strap.id);
    }
    if (strap.restriction) assert.ok(detail.includes(strap.restriction), strap.id + ' restriction');
  }
});
