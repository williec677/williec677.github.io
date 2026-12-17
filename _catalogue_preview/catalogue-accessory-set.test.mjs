// Regression guard for the outside-AI review of catalogue batches: accessory SKUs (straps, bracelets, buckles,
// pendants) and strap-bundle ".SET" refs must not be published as watches. Mondaine ".SET" refs are kept only when
// they are a single watch sold with its time-setting pen (for example MST.34020.LBV.SET, Stop2Go 34 mm).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// An accessory SKU names the accessory itself ("Master Titanium Bracelet - 20mm", "Master Titanium Buckle",
// "Runwell Watch Pendant Necklace"). Watches sold on a bracelet or strap ("... Steel Bracelet", "1521 Classic Bracelet")
// name the watch first or pair the word with its material, so they do not match.
const ACCESSORY_NAME = /(?:\b(?:bracelets?|straps?|buckles?|clasps?)\s*-\s)|(?:^(?:replacement\s+)?(?:bracelets?|straps?|buckles?|clasps?)\b)|(?:\b(?:buckles?|clasps?)\s*$)|(?:\b(?:titanium|steel|leather|rubber|milanese)\s+(?:buckles?|clasps?)\b)|\bpendants?\b|\bnecklace\b|\bcufflinks?\b|\bearrings?\b|\bwatch roll\b|\bgift card\b/i;
const KNOWN_ACCESSORY_REFS = new Set(['CINTITAN20', 'CSSSQ20BL', 'CINSSOY20', 'FTITAN-002', 'CINSSBOR18', 'S0120262428-1-Wht-24-USA']);

// Makers added by catalogue PRs #72, #73 and #74. Older makers already on main include pendant-style watches
// (Mido Baroncelli Lady Necklace, Tissot Pendants) that are outside this review.
const BATCH_MAKERS = new Set(['Orient', 'Piaget', 'Swatch', 'Alpina', 'Bell & Ross', 'Yema', 'Luminox', 'Mondaine', 'Marathon', 'Laco', 'Mühle-Glashütte', 'Shinola', 'H. Moser & Cie.', 'Squale', 'Formex']);

async function allRecords() {
  const dir = join(here, 'verified');
  const out = [];
  for (const file of (await readdir(dir)).filter(f => f.endsWith('.json'))) {
    const data = JSON.parse(await readFile(join(dir, file), 'utf8'));
    for (const record of data.records ?? []) if (BATCH_MAKERS.has(record.maker)) out.push(record);
  }
  return out;
}

test('no accessory SKU (strap, bracelet, buckle, pendant) is published as a watch', async () => {
  const records = await allRecords();
  const bad = records.filter(r => KNOWN_ACCESSORY_REFS.has(r.reference) || ACCESSORY_NAME.test(r.model ?? ''));
  assert.deepEqual(bad.map(r => r.maker + ' ' + r.reference + ' ' + r.model), []);
});

test('accessory-name check recognises accessory SKUs and leaves watches on a bracelet alone', () => {
  for (const name of ['Master Titanium Bracelet - 20mm', '1521 Bracelet - Blasted', '1545 Bracelet - 20mm', 'Super-Squale Bracelet - 18mm', 'Master Titanium Buckle', 'Runwell Watch Pendant Necklace - White'])
    assert.equal(ACCESSORY_NAME.test(name), true, name);
  for (const name of ['1521 Classic Bracelet', 'Altitude 39 Date, Black Dial, Steel Bracelet', 'BR-05 Moonphase', 'Spring Drive', 'EVENING RING'])
    assert.equal(ACCESSORY_NAME.test(name), false, name);
});

test('strap-bundle .SET refs are not published, while Mondaine setting-pen .SET refs may be', async () => {
  const records = await allRecords();
  const sets = records.filter(r => /\.SET$/i.test(r.reference));
  const bundles = sets.filter(r => r.maker !== 'Mondaine');
  assert.deepEqual(bundles.map(r => r.maker + ' ' + r.reference), []);
});
