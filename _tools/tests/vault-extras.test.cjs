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

test('wrist check lets several watches share a day, with no duplicates, and streaks count back from today or yesterday', async () => {
  const {openExtras, wearStats, EXTRAS_KEY} = await load('vault-wear-log.js');
  const storage = memory();
  const store = openExtras(storage);
  for (const [day, id] of [['2026-12-10', 'a'], ['2026-12-11', 'a'], ['2026-12-12', 'c'], ['2026-12-13', 'a'], ['2026-12-08', 'a'], ['2026-11-01', 'c']]) assert.equal(store.toggle(day, id), true);
  let stats = wearStats(store.load(), watches, '2026-12-14');
  assert.deepEqual(stats.today, []);
  assert.equal(stats.streak, 4, 'yesterday keeps the streak alive');
  assert.equal(stats.longest, 4);
  assert.equal(stats.daysLogged, 6);
  assert.equal(stats.most.watch.id, 'a');
  assert.equal(stats.most.count, 4);
  assert.equal(stats.least.watch.id, 'b');
  assert.deepEqual(stats.resting.map(entry => entry.watch.id), ['b']);
  assert.equal(store.toggle('2026-12-14', 'b'), true);
  assert.equal(store.toggle('2026-12-14', 'c'), true);
  assert.equal(store.toggle('2026-12-14', 'c'), false, 'a second tap on the same watch undoes it');
  assert.equal(store.toggle('2026-12-14', 'c'), true);
  stats = wearStats(store.load(), watches, '2026-12-14');
  assert.deepEqual(stats.today.sort(), ['b', 'c'], 'two watches on one day, each once');
  assert.deepEqual(store.load().wear['2026-12-14'].slice().sort(), ['b', 'c']);
  assert.equal(stats.streak, 5);
  assert.equal(stats.daysLogged, 7, 'two watches on one day count as one day');
  store.toggle('2026-12-14', 'b');
  store.toggle('2026-12-14', 'c');
  assert.equal(store.load().wear['2026-12-14'], undefined, 'an empty day disappears');
  assert.equal(wearStats(store.load(), watches, '2026-12-16').streak, 0, 'the streak ends after a missed day');
  assert.ok(storage.data.has(EXTRAS_KEY));
  store.clear();
  assert.equal(storage.data.has(EXTRAS_KEY), false);
});

test('earlier saves with one watch per day still load', async () => {
  const {openExtras, EXTRAS_KEY} = await load('vault-wear-log.js');
  const storage = memory();
  storage.setItem(EXTRAS_KEY, JSON.stringify({format: 'mrtictoctalk.vault-extras', version: 1, wear: {'2026-12-01': 'a', '2026-12-02': ['a', 'a', 'b']}, serials: {}}));
  assert.deepEqual(openExtras(storage).load().wear, {'2026-12-01': ['a'], '2026-12-02': ['a', 'b']});
});

test('month and year boundaries and deleted watches', async () => {
  const {wearStats, emptyExtras, addDays, localDay} = await load('vault-wear-log.js');
  const extras = emptyExtras();
  extras.wear = {'2026-12-31': ['a'], '2027-01-01': ['gone'], '2027-01-02': ['a', 'c']};
  const stats = wearStats(extras, watches, '2027-01-02');
  assert.equal(stats.streak, 3);
  assert.equal(stats.most.count, 2);
  assert.deepEqual(stats.today.sort(), ['a', 'c']);
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(localDay(new Date(2026, 11, 5)), '2026-12-05');
  assert.equal(wearStats(emptyExtras(), watches, '2026-12-14').least, null, 'no least worn before anything is logged');
});

test('serial numbers show only the last 4 characters until revealed', async () => {
  const {maskSerial, cleanSerial} = await load('vault-wear-log.js');
  assert.equal(maskSerial('R123456'), '\u2022\u2022\u2022' + '3456');
  assert.equal(maskSerial('ABCDEFGHIJKLMNOP'), '\u2022'.repeat(8) + 'MNOP');
  assert.equal(maskSerial('123'), '\u2022\u2022\u2022');
  assert.equal(maskSerial(''), '');
  assert.equal(cleanSerial('  Z 99  '), 'Z 99');
  assert.throws(() => cleanSerial('a'.repeat(41)));
  assert.throws(() => cleanSerial('<b>'));
});

test('the backup carries Wrist Check data, drops bad entries and leaves old backups untouched', async () => {
  const {withExtras, splitBackup, cleanExtras, mergeExtras, emptyExtras} = await load('vault-wear-log.js');
  const main = JSON.stringify({format: 'mrtictoctalk.my-collection', version: 1, watches: []}, null, 2) + '\n';
  assert.equal(withExtras(main, emptyExtras()), main, 'no Wrist Check data means no change to the file');
  assert.deepEqual(splitBackup(main), {main, extras: null}, 'an older backup passes straight through');
  assert.deepEqual(splitBackup('not json').extras, null);
  const extras = cleanExtras({version: 1, wear: {'2026-12-01': ['a', 'b'], '2026-02-30': ['a'], '2026-12-02': ['<bad>']}, serials: {a: 'X123 456', b: '<script>'}});
  assert.deepEqual(extras.wear, {'2026-12-01': ['a', 'b']});
  assert.deepEqual(extras.serials, {a: 'X123 456'});
  const file = withExtras(main, extras);
  const split = splitBackup(file);
  assert.deepEqual(JSON.parse(split.main), JSON.parse(main), 'the main backup is unchanged');
  assert.deepEqual(split.extras, extras);
  assert.throws(() => splitBackup(JSON.stringify({watches: [], vault_extras: 'nope'})), /could not be read/);
  const mine = {...emptyExtras(), wear: {'2026-12-01': ['b', 'c']}, serials: {a: 'MINE1'}};
  const merged = mergeExtras(mine, extras);
  assert.deepEqual(merged.wear['2026-12-01'].slice().sort(), ['a', 'b', 'c'], 'merge adds watches to the same day with no repeats');
  assert.equal(merged.serials.a, 'MINE1', 'this phone wins on the same serial');
});

test('app portfolio fields are extracted before validating a collection backup', async () => {
  const {splitBackup, withExtras, emptyExtras} = await load('vault-wear-log.js');
  const {parseBackup} = await import(pathToFileURL(path.join(__dirname, '../../watch-search/collection-store.js')).href);
  const records = {format: 'mrtictoctalk.collection', version: 1, watches: [], conflicts: []};
  const portfolio = {binders: {binders: [], assign: {}}, value_history: []};
  const file = JSON.stringify({...records, ...portfolio});
  const extras = {...emptyExtras(), serials: {a: 'X123'}};
  for (const [backup, expectedExtras] of [[file, null], [withExtras(file, extras), extras]]) {
    const split = splitBackup(backup);
    assert.deepEqual(JSON.parse(split.main), records);
    assert.deepEqual(parseBackup(split.main).watches, []);
    assert.deepEqual(split.extras, expectedExtras);
    assert.deepEqual(split.portfolio, portfolio);
  }
});

test('a full export and restore round trip brings back watches, wear days and serial numbers', async () => {
  const store = await import(pathToFileURL(path.join(__dirname, '../../watch-search/collection-store.js')).href);
  const log = await load('vault-wear-log.js');
  let queue = Promise.resolve();
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {request(_, task) { const next = queue.then(task); queue = next.catch(() => {}); return next; }}});
  const device = () => {
    const keys = new Map();
    const raw = {get length() { return keys.size; }, key: i => [...keys.keys()][i] ?? null, getItem: k => keys.get(k) ?? null, setItem: (k, v) => keys.set(k, String(v)), removeItem: k => keys.delete(k)};
    return {raw, db: store.openCollection(raw), extras: log.openExtras(raw)};
  };
  const one = device();
  let state = one.db.load();
  await one.db.add({brand: 'Rolex', model: 'Sea-Dweller', reference: '126600', purchase: 1300000}, state.revision);
  await one.db.add({brand: 'Omega', model: 'Speedmaster', estimate: 700000}, one.db.load().revision);
  const ids = one.db.load().watches.map(w => w.id);
  one.extras.toggle('2026-12-12', ids[0]);
  one.extras.toggle('2026-12-13', ids[0]);
  one.extras.toggle('2026-12-13', ids[1]);
  one.extras.serial(ids[0], 'D1234567');
  const file = log.withExtras(store.backupText(one.db.load()), one.extras.load());
  assert.match(file, /vault_extras/);
  assert.match(file, /D1234567/);
  // A new phone: replace restore.
  const two = device();
  const {main, extras} = log.splitBackup(file);
  await two.db.restore(store.parseBackup(main), 'replace', two.db.load().revision);
  two.extras.save(extras);
  assert.deepEqual(two.db.load().watches.map(w => w.id), ids);
  assert.deepEqual(two.extras.load().wear, one.extras.load().wear);
  assert.deepEqual(two.extras.load().serials, {[ids[0]]: 'D1234567'});
  const stats = log.wearStats(two.extras.load(), two.db.load().watches, '2026-12-13');
  assert.equal(stats.streak, 2);
  assert.deepEqual(stats.today.slice().sort(), ids.slice().sort());
  // Merge into a phone that already has its own days.
  const three = device();
  await three.db.add({brand: 'Seiko', model: 'SKX007'}, three.db.load().revision);
  three.extras.toggle('2026-12-13', 'other-watch');
  await three.db.restore(store.parseBackup(log.splitBackup(file).main), 'merge', three.db.load().revision);
  three.extras.save(log.mergeExtras(three.extras.load(), log.splitBackup(file).extras));
  assert.equal(three.db.load().watches.length, 3);
  assert.equal(three.extras.load().wear['2026-12-13'].length, 3);
  // Old backups (no Wrist Check data) still import cleanly.
  const old = store.backupText(one.db.load());
  const four = device();
  const split = log.splitBackup(old);
  assert.equal(split.extras, null);
  await four.db.restore(store.parseBackup(split.main), 'replace', four.db.load().revision);
  assert.equal(four.db.load().watches.length, 2);
  assert.deepEqual(four.extras.load().wear, {});
  // The file written by this version is still plain JSON that the main reader accepts once the extras are removed.
  assert.doesNotThrow(() => store.parseBackup(JSON.stringify((({vault_extras, ...rest}) => rest)(JSON.parse(file)))));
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

test('share card sizes: post and story', async () => {
  const {CARD_SIZES} = await load('vault-share-card.js');
  assert.deepEqual(CARD_SIZES, {post: {width: 1080, height: 1350}, story: {width: 1080, height: 1920}});
});
