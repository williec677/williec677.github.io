import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { brandPath, watchCount } from '../watch-search/lookup.js';

const html = await readFile(new URL('../watch-search/index.html', import.meta.url), 'utf8');
const js = await readFile(new URL('../watch-search/find.js', import.meta.url), 'utf8');
const index = JSON.parse(await readFile(new URL('../watch-search/data/index.json', import.meta.url), 'utf8'));

function grid(id) {
  const match = html.match(new RegExp('<div class="watch-grid" id="' + id + '">([\\s\\S]*?)</div>'));
  assert.ok(match, id + ' grid is missing');
  return [...match[1].matchAll(/<a class="watch-tile" href="([^"]*)">([^<]*)<\/a>/g)].map(item => ({
    href: item[1],
    label: item[2].replace(/&amp;/g, '&')
  }));
}

test('prerendered brand tiles link to the brand directory pages from directoryPath', () => {
  const tiles = grid('brands');
  const rows = [...index.brands].sort((a, b) => b.count - a.count);
  assert.equal(tiles.length, rows.length);
  assert.equal(tiles.length, 65);
  for (const [i, row] of rows.entries()) {
    assert.equal(tiles[i].href, brandPath(row.name), row.name);
    assert.match(tiles[i].href, /^\/watches\/[a-z0-9-]+\/$/);
    assert.doesNotMatch(tiles[i].href, /#q=/);
    assert.equal(tiles[i].label, row.name + ', ' + watchCount(row.count));
  }
  const brandsBlock = html.match(/id="brands">([\s\S]*?)<\/div>/)[1];
  assert.doesNotMatch(brandsBlock, /#q=/);
});

test('prerendered brand counts and coverage line match watch-search/data/index.json', () => {
  const coverage = 'Our catalogue currently includes ' + index.count.toLocaleString('en-US') +
    ' watch versions across ' + index.brands.length + ' brands. Specifications are checked against manufacturer information, authorized retailer listings and documented historical sources where available.';
  assert.match(html, new RegExp('<p id="catalogue-coverage" class="hint">' + coverage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '</p>'));
  const tiles = grid('brands');
  const rows = [...index.brands].sort((a, b) => b.count - a.count);
  assert.deepEqual(tiles.map(tile => tile.label), rows.map(row => row.name + ', ' + watchCount(row.count)));
});

test('find.js refreshes prerendered counts and directory links in place without duplicating tiles', () => {
  assert.match(js, /if \(!brandGrid\.children\.length\)/);
  assert.match(js, /if \(!styleGrid\.children\.length\)/);
  assert.match(js, /tile\.textContent = text/);
  assert.match(js, /tile\.setAttribute\('href', href\)/);
  assert.match(js, /directoryPath\(\{ brandPath \}, row\.name\)/);
  assert.match(js, /catalogue-coverage'\)\.textContent/);
  const brandElse = js.slice(js.indexOf('const brandGrid'), js.indexOf('styleNames()'));
  assert.match(brandElse, /else \{/);
  assert.doesNotMatch(brandElse, /else \{[\s\S]*brandGrid\.append/);
});
