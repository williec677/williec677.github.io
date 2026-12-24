const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const root = join(__dirname, '../..');
const read = name => readFileSync(join(root, name), 'utf8');
const forbidden = /brand_cleared|brand_uncleared|approved by Will|\b(?:un)?confirmed\b|\buncleared\b|\bcleared\b/i;

test('photo credits and the source photo manifest carry no public permission status claim', () => {
  const manifest = JSON.parse(read('_data/photo_manifest.json'));
  assert.equal(manifest.length, 11, 'the 11 local Rolex source records are present');
  for (const entry of manifest) {
    assert(!Object.hasOwn(entry, 'kind'), entry.id + ' must omit the permission status field');
    assert.equal(entry.license, 'Reference image from the brand official product page', entry.id);
    assert.equal(entry.status, 'ok', entry.id + ' must stay live');
  }
  for (const name of ['_data/photo_manifest.json', 'photo-credits/index.html', 'assets/img/models/CREDITS.md', 'assets/img/IMAGE-SOURCES.md']) {
    assert(!forbidden.test(read(name)), name + ' still carries a public permission status claim');
  }
  const credits = read('photo-credits/index.html');
  assert.match(credits, /Reference images shown on MrTicTocTalk are credited to the watch brand that published them\./);
  assert.match(credits, /Brand owners who want a photo corrected or removed can send a DM to <a href="https:\/\/www\.instagram\.com\/mrtictoctalk\/">MrTicTocTalk on Instagram<\/a>\./,
    'the instant takedown contact stays on the photo credits page');
  assert.equal((credits.match(/ data-brand="/g) || []).length, 65, 'the 65 brand credit rows stay listed');
  assert(!/official product photos?\./.test(credits), 'brand rows use neutral reference image wording');
});

