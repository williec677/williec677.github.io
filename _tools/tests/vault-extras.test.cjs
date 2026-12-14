'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const load = file => import(pathToFileURL(path.join(__dirname, '../../assets/js', file)).href);

function memory() {
  const data = new Map();
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}
const watches = [
  {id: 'a', brand: 'Rolex', model: 'GMT-Master II', reference: '16710', purchase: 1600000, valuation: 1800000, purchaseDate: '2024-01-02', estimateDate: '2026-12-01', services: [{date: '2025-03-01', cost: 85000, description: 'Full service', nextDate: ''}], notes: 'Birth year watch', legacyExpenses: 0},
  {id: 'b', brand: 'Omega', model: 'Speedmaster', reference: '', purchase: null, valuation: null, services: [], legacyExpenses: 0},
  {id: 'c', brand: 'Seiko', model: 'SKX007', reference: 'SKX007', purchase: 20000, valuation: null, services: [], legacyExpenses: 0}
];

test('wrist check saves one watch per day, streaks count back from today or yesterday', async () => {
  const {openExtras, wearStats, EXTRAS_KEY} = await load('vault-wear-log.js');
  const storage = memory();
  const store = openExtras(storage);
  for (const [day, id] of [['2026-12-10', 'a'], ['2026-12-11', 'a'], ['2026-12-12', 'c'], ['2026-12-13', 'a'], ['2026-12-08', 'a'], ['2026-11-01', 'c']]) store.wear(day, id);
  let stats = wearStats(store.load(), watches, '2026-12-14');
  assert.equal(stats.today, null);
  assert.equal(stats.streak, 4, 'yesterday keeps the streak alive');
  assert.equal(stats.longest, 4);
  assert.equal(stats.daysLogged, 6);
  assert.equal(stats.most.watch.id, 'a');
  assert.equal(stats.most.count, 4);
  assert.equal(stats.least.watch.id, 'b');
  assert.deepEqual(stats.resting.map(entry => entry.watch.id), ['b']);
  store.wear('2026-12-14', 'b');
  store.wear('2026-12-14', 'c');
  stats = wearStats(store.load(), watches, '2026-12-14');
  assert.equal(stats.today, 'c', 'a second tap the same day replaces the first');
  assert.equal(stats.streak, 5);
  store.wear('2026-12-14', null);
  assert.equal(wearStats(store.load(), watches, '2026-12-16').streak, 0);
  assert.ok(storage.data.has(EXTRAS_KEY));
  store.clear();
  assert.equal(storage.data.has(EXTRAS_KEY), false);
});

test('month and year boundaries and deleted watches', async () => {
  const {wearStats, emptyExtras, addDays, localDay} = await load('vault-wear-log.js');
  const extras = emptyExtras();
  extras.wear = {'2026-12-31': 'a', '2027-01-01': 'gone', '2027-01-02': 'a'};
  const stats = wearStats(extras, watches, '2027-01-02');
  assert.equal(stats.streak, 3);
  assert.equal(stats.most.count, 2);
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(localDay(new Date(2026, 11, 5)), '2026-12-05');
  assert.equal(wearStats(emptyExtras(), watches, '2026-12-14').least, null, 'no least worn before anything is logged');
});

test('backups are validated, merged and bad entries dropped', async () => {
  const {parseExtrasBackup, extrasText, mergeExtras, emptyExtras, cleanSerial} = await load('vault-wear-log.js');
  assert.throws(() => parseExtrasBackup('{"format":"other"}'));
  assert.throws(() => parseExtrasBackup('not json'));
  const parsed = parseExtrasBackup(JSON.stringify({format: 'mrtictoctalk.vault-extras', version: 1,
    wear: {'2026-12-01': 'a', '2026-02-30': 'a', '2026-12-02': '<bad>'}, serials: {a: 'X123 456', b: '<script>'}}));
  assert.deepEqual(parsed.wear, {'2026-12-01': 'a'});
  assert.deepEqual(parsed.serials, {a: 'X123 456'});
  const mine = {...emptyExtras(), wear: {'2026-12-01': 'b'}};
  assert.equal(mergeExtras(mine, parsed).wear['2026-12-01'], 'b', 'this phone wins on the same day');
  assert.deepEqual(JSON.parse(extrasText(parsed)), parsed);
  assert.throws(() => cleanSerial('a'.repeat(41)));
  assert.equal(cleanSerial('  Z 99  '), 'Z 99');
});

test('the PDF writer makes a valid file with a correct cross reference table', async () => {
  const {createPdf, pdfText, wrap} = await load('vault-pdf.js');
  assert.equal(pdfText('A (b) \\ c\u2019s \u2014 \u4e2d'), 'A \\(b\\) \\\\ c\'s   ?');
  assert.ok(wrap('word '.repeat(80), 11, 200).length > 3);
  const doc = createPdf();
  const page = doc.addPage();
  doc.text(page, 50, 50, 'Hello');
  const handle = doc.addJpeg(Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9]), 1, 1);
  doc.drawImage(page, handle, 50, 60, 10, 10);
  const bytes = doc.build();
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  const xref = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.equal(text.slice(xref, xref + 4), 'xref');
  const entries = text.slice(xref).split('\n').slice(3).filter(line => / 00000 n $/.test(line));
  entries.forEach((line, index) => {
    const offset = Number(line.slice(0, 10));
    assert.equal(text.slice(offset, offset + String(index + 1).length + 6), (index + 1) + ' 0 obj');
  });
  assert.throws(() => doc.addJpeg(Uint8Array.from([1, 2]), 1, 1));
});

test('the insurance record lists every watch with its details and receipts', async () => {
  const {insurancePdf, insuranceRows} = await load('vault-insurance.js');
  const rows = Object.fromEntries(insuranceRows(watches[0], 'S123'));
  assert.equal(rows['Serial number'], 'S123');
  assert.equal(rows['Purchase price'], '$16,000.00');
  assert.match(rows['Current value'], /\$18,000\.00 \(owner estimate, December 1, 2026\)/);
  assert.equal(Object.fromEntries(insuranceRows(watches[1]))['Purchase price'], 'Not entered');
  const many = Array.from({length: 12}, (_, i) => ({...watches[i % 3], id: 'w' + i, notes: 'Long note '.repeat(200)}));
  const text = Buffer.from(insurancePdf(many, {serials: {w0: 'S123'}, today: '2026-12-14'})).toString('latin1');
  assert.match(text, /Watch Collection Insurance Record/);
  assert.match(text, /\(S123\)/);
  assert.match(text, /Full service/);
  assert.match(text, /Purchase receipt or invoice/);
  const pages = Number(text.match(/\/Type \/Pages \/Count (\d+)/)[1]);
  assert.ok(pages >= 13, 'cover plus one or more pages per watch');
  assert.match(text, new RegExp('Page ' + pages + ' of ' + pages));
  for (const match of text.matchAll(/ (\d+(?:\.\d+)?) Td /g)) {
    assert.ok(Number(match[1]) >= 30, 'nothing runs off the bottom of a page');
  }
});

test('share card names fit in two lines', async () => {
  const {cardLines} = await load('vault-share-card.js');
  assert.deepEqual(cardLines('Rolex Submariner', 20), ['Rolex Submariner']);
  const long = cardLines('Audemars Piguet Royal Oak Offshore Chronograph Diver', 20);
  assert.equal(long.length, 2);
  assert.ok(long.every(line => line.length <= 20));
});
