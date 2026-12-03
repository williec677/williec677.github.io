import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { mock, test } from 'node:test';
import { backupText, dollars, dollarsToCents, longDate, summary, FORMAT, has, KEY, MAX_FILE, migrate, needsBackup, today, openCollection, skippedNote, titleOf, UNIDENTIFIED, VAULT_KEY } from './collection-store.mjs';

function memory(seed = {}) {
  const data = new Map(Object.entries(seed));
  let full = false;
  return {
    data, fill: value => { full = value; },
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => { if (full) throw new Error('QuotaExceededError'); data.set(key, String(value)); },
    removeItem: key => data.delete(key)
  };
}
const catalogueWatch = { catalogue_id: 'Christopher Ward:C01-40AMP2-S00K0-B1', brand: 'Christopher Ward', model: 'C1 Moonglow',
  reference: 'C01-40AMP2-S00K0-B1', era: 'unknown', source: 'catalogue' };

test('a catalogue watch saves with no optional details and survives a reload', () => {
  const storage = memory();
  const state = openCollection(storage).add(catalogueWatch);
  assert.equal(state.watches.length, 1);
  const reloaded = openCollection(storage).load();
  assert.equal(reloaded.watches[0].catalogue_id, catalogueWatch.catalogue_id);
  assert.equal(titleOf(reloaded.watches[0]), 'Christopher Ward C1 Moonglow C01-40AMP2-S00K0-B1');
  assert.equal(JSON.parse(storage.getItem(KEY)).format, FORMAT);
});

test('modern, vintage and unidentified watches can all be saved by hand', () => {
  const box = openCollection(memory());
  box.add({ brand: 'Seiko', model: 'SKX007', era: 'modern' });
  box.add({ brand: 'Omega', model: 'Seamaster', reference: '', era: 'vintage', notes: 'From my grandfather' });
  const state = box.add({ brand: 'Not sure', model: '', reference: 'Not sure' });
  assert.deepEqual(state.watches.map(titleOf), ['Seiko SKX007', 'Omega Seamaster', UNIDENTIFIED]);
  assert.deepEqual(state.watches.map(w => w.era), ['modern', 'vintage', 'unknown']);
  assert.equal(state.watches[2].brand, '');
  assert.equal(state.watches[2].reference, '');
});

test('edit and delete change only the chosen watch, and a backup is kept of the earlier copy', () => {
  const storage = memory();
  const box = openCollection(storage);
  box.add(catalogueWatch);
  const [first, second] = box.add({ brand: 'Tudor', model: 'Black Bay' }).watches;
  const edited = box.update({ ...second, condition: 'Very good', purchase: dollarsToCents('$3,200.50') });
  assert.equal(edited.watches[1].condition, 'Very good');
  assert.equal(edited.watches[1].purchase, 320050);
  assert.equal(edited.watches[0].catalogue_id, first.catalogue_id);
  const removed = box.remove(first.id);
  assert.deepEqual(removed.watches.map(w => w.model), ['Black Bay']);
  assert.equal(JSON.parse(storage.getItem(KEY + ':previous')).watches.length, 2);
  assert.throws(() => box.update({ ...first, notes: 'gone' }), /no longer in your collection/);
});

test('export and restore round trip, and restore never deletes or overwrites what is already saved', () => {
  const box = openCollection(memory());
  box.add(catalogueWatch);
  const state = box.add({ brand: 'Rolex', model: 'Datejust', era: 'vintage', purchase: 150000 });
  const backup = backupText(state);
  const fresh = openCollection(memory());
  const restored = fresh.restore(backup);
  assert.equal(restored.added, 2);
  assert.deepEqual(restored.state.watches, state.watches);
  fresh.update({ ...restored.state.watches[0], notes: 'Changed after restore' });
  const again = fresh.restore(backup);
  assert.equal(again.added, 0);
  assert.equal(again.kept, 2);
  assert.equal(again.state.watches[0].notes, 'Changed after restore');
  assert.throws(() => fresh.restore('not json'), /not a My Collection backup/);
  assert.equal(fresh.load().watches.length, 2);
});

test('Collector Vault records migrate with every original field kept, and the Vault copy is untouched', () => {
  const vault = { version: 2, revision: 'r1', watches: [
    { id: 'older', brand: '', model: 'My vintage diver', legacyName: 'My vintage diver', purchase: 10005, valuation: null,
      services: [], legacyExpenses: 501 },
    { id: 'abc', brand: 'Omega', model: 'Speedmaster', reference: '311.30.42.30.01.005', purchaseDate: '2020-05-01',
      purchase: 500000, valuation: 650000, condition: 'Good', boxPapers: 'Yes', notes: 'Birthday',
      services: [{ date: '2024-01-02', cost: 60000, description: 'Full service', nextDate: '' }] }
  ] };
  const raw = JSON.stringify(vault);
  const storage = memory({ 'mrtictoctalk:/collector-vault/:v2': raw });
  const box = openCollection(storage);
  const loaded = box.load();
  assert.equal(loaded.watches.length, 2);
  assert.equal(loaded.watches[0].model, 'My vintage diver');
  assert.equal(loaded.watches[1].estimate, 650000);
  assert.deepEqual(loaded.watches[1].vault.services, vault.watches[1].services);
  box.add({ brand: 'Casio', model: 'F-91W' });
  assert.equal(openCollection(storage).load().watches.length, 3);
  assert.equal(storage.getItem('mrtictoctalk:/collector-vault/:v2'), raw);
  const fromBackup = migrate({ format: 'mrtictoctalk.collector-vault', version: 2, watches: vault.watches });
  assert.equal(fromBackup.watches[1].vault.notes, 'Birthday');
});

test('unreadable, newer or blocked storage is never overwritten', () => {
  const broken = memory({ [KEY]: '{oops' });
  const box = openCollection(broken);
  assert.throws(() => box.load(), /left exactly as it was/);
  assert.throws(() => box.add(catalogueWatch), /left exactly as it was/);
  assert.equal(broken.getItem(KEY), '{oops');
  const future = JSON.stringify({ format: FORMAT, version: 99, watches: [] });
  const newer = memory({ [KEY]: future });
  assert.throws(() => openCollection(newer).add(catalogueWatch), /newer version/);
  assert.equal(newer.getItem(KEY), future);
  const full = memory();
  const kept = openCollection(full);
  kept.add(catalogueWatch);
  const before = full.getItem(KEY);
  full.fill(true);
  assert.throws(() => kept.add({ brand: 'Seiko', model: 'Alpinist' }), /not saved. Nothing was lost/);
  assert.equal(full.getItem(KEY), before);
});

test('backup reminders appear until a recent backup exists', () => {
  const box = openCollection(memory());
  const state = box.add(catalogueWatch);
  assert.equal(needsBackup(state), true);
  const backed = box.markBackedUp('2026-12-03');
  assert.equal(needsBackup(backed, '2026-12-20'), false);
  assert.equal(needsBackup(backed, '2027-01-10'), true);
  assert.equal(needsBackup({ watches: [] }), false);
});

test('collection code sends nothing over the network and uses the site colours and sizes', async () => {
  for (const name of ['collection-store.mjs', 'collection.mjs']) {
    const code = await readFile(new URL('./' + name, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|indexedDB)\b/, name);
    assert.doesNotMatch(code, /https?:\/\//, name);
    assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/, name);
    assert.doesNotMatch(code, /market|marketplace|appraisal/i, name);
  }
  const css = await readFile(new URL('./preview.css', import.meta.url), 'utf8');
  for (const colour of ['#171C20', '#C5AD84', '#F4EEE3']) assert.ok(css.includes(colour), colour);
  assert.match(css, /font: 112\.5%/);
  for (const [, size] of css.matchAll(/\.vault[^{]*\{[^}]*min-height: (\d+)px/g)) assert.ok(Number(size) >= 48, size);
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /id="mine"/);
  assert.match(html, /id="by-hand"/);
  const ui = await readFile(new URL('./collection.mjs', import.meta.url), 'utf8');
  assert.match(ui, /Clearing browser data or using private browsing erases it/);
  assert.match(ui, /<details>|make\('details'\)/);
  assert.match(ui, /'Not sure'/);
  assert.match(ui, /'Skip'/);
  for (const words of ['Add a Watch', 'Nothing due', 'Total you paid', 'Your own estimate', 'Service reminders', 'My Watches', 'Last service date']) assert.ok(ui.includes(words), words);
});

const vaultRecord = (over = {}) => ({ id: 'abc-123', brand: 'Rolex', model: 'Submariner', reference: '124060', purchaseDate: '2020-01-01',
  purchase: 900000, valuation: 1100000, estimateDate: '', condition: 'Very good', boxPapers: 'Box and papers', warrantyDate: '',
  lastService: '', nextService: '', notes: 'hi', services: [], legacyName: '', legacyExpenses: 0, ...over });

test('Vault records with long notes and conditions migrate, and one broken record never blocks the rest', () => {
  const watches = [vaultRecord({ id: 'long', notes: 'n'.repeat(2500) }), vaultRecord({ id: 'cond', condition: 'c'.repeat(100), boxPapers: 'b'.repeat(100) }),
    vaultRecord({ id: 'broken', purchaseDate: 'not a date' }), vaultRecord({ id: 'max', notes: 'm'.repeat(5000) })];
  const raw = JSON.stringify({ version: 2, revision: 'r1', watches });
  const storage = memory({ [VAULT_KEY]: raw });
  const box = openCollection(storage);
  const loaded = box.load();
  assert.deepEqual(loaded.watches.map(w => w.id), ['long', 'cond', 'max']);
  assert.equal(loaded.watches[0].notes.length, 2500);
  assert.equal(loaded.watches[1].condition.length, 100);
  assert.equal(loaded.skipped.length, 1);
  assert.match(skippedNote(loaded), /^1 saved watch could not be read \(Rolex Submariner\)\. It is still safe in the Collector Vault/);
  const saved = box.add(catalogueWatch);
  assert.equal(saved.watches.length, 4);
  assert.equal(storage.getItem(VAULT_KEY), raw);
  const after = openCollection(storage).load();
  assert.equal(after.watches.length, 4);
  // The skipped Vault record is kept aside after the first save, so the note never disappears.
  assert.equal(after.held.length, 1);
  assert.match(skippedNote(after), /^1 saved watch could not be read \(Rolex Submariner\)\. It is kept aside/);
  assert.equal(JSON.parse(backupText(after)).held[0].id, 'broken');
  assert.equal(box.add(catalogueWatch).held.length, 1);
});

test('a broken record in My Collection is kept aside, never dropped, and saves still work', () => {
  const good = { id: 'good', brand: 'Seiko', model: 'SKX007' };
  const bad = { id: 'bad', brand: 'Seiko', model: 'Alpinist', purchase_date: '2020-13-45' };
  const storage = memory({ [KEY]: JSON.stringify({ format: FORMAT, version: 1, revision: 'r', watches: [good, bad] }) });
  const box = openCollection(storage);
  assert.deepEqual(box.load().watches.map(w => w.id), ['good']);
  assert.match(skippedNote(box.load()), /kept aside unchanged/);
  const state = box.add({ brand: 'Omega', model: 'Seamaster' });
  assert.equal(state.watches.length, 2);
  const stored = JSON.parse(storage.getItem(KEY));
  assert.deepEqual(stored.held, [bad]);
  box.add({ brand: 'Tudor', model: 'Pelagos' });
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).held, [bad]);
  assert.deepEqual(JSON.parse(backupText(box.load())).held, [bad]);
  assert.match(skippedNote(box.load()), /^1 saved watch could not be read \(Seiko Alpinist\)\. It is kept aside/);
});

test('restoring a Vault backup skips only the broken record and reports it', () => {
  const box = openCollection(memory());
  box.add(catalogueWatch);
  const file = JSON.stringify({ format: 'mrtictoctalk.collector-vault', version: 2,
    watches: [vaultRecord({ id: 'a', notes: 'n'.repeat(2500) }), vaultRecord({ id: 'b', purchase: -5 }), vaultRecord({ id: 'c', model: 'GMT' })] });
  const result = box.restore(file);
  assert.equal(result.added, 2);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.state.watches.length, 3);
  // The skipped Vault record is kept aside in the new store, shown, and kept in later backups.
  assert.equal(result.aside, 1);
  assert.equal(result.state.held.length, 1);
  assert.match(skippedNote(result.state), /^1 saved watch could not be read \(Rolex Submariner\)\. It is kept aside/);
  assert.equal(JSON.parse(backupText(box.load())).held[0].id, 'b');
});

test('restore keeps unreadable and held records from a backup aside, once, and says so', () => {
  const good = { id: 'good1', brand: 'Rolex', model: 'GMT' };
  const file = JSON.stringify({ format: FORMAT, version: 1, watches: [good, { id: 'bad1', brand: 'Omega', model: 'Speedmaster', purchase: -1 }],
    held: [{ id: 'old', brand: 'Seiko', model: 'Alpinist', future: 'field' }, 42] });
  const storage = memory();
  const box = openCollection(storage);
  const result = box.restore(file);
  assert.equal(result.added, 1);
  assert.equal(result.aside, 3);
  assert.equal(result.state.held.length, 3);
  assert.match(skippedNote(result.state), /^3 saved watches could not be read \(Seiko Alpinist, A watch, Omega Speedmaster\)\. They are kept aside unchanged/);
  assert.deepEqual(JSON.parse(backupText(result.state)).held.map(h => h.id ?? h), ['old', 42, 'bad1']);
  // Restoring the same file again does not pile up copies.
  assert.equal(box.restore(file).state.held.length, 3);
  // Later saves, reloads and backups still carry them.
  const later = box.add({ brand: 'Tudor', model: 'Black Bay' });
  assert.equal(later.held.length, 3);
  assert.equal(JSON.parse(backupText(openCollection(storage).load())).held.length, 3);
  // A fresh browser restoring that backup keeps them too.
  assert.equal(openCollection(memory()).restore(backupText(later)).state.held.length, 3);
});

test('malformed, oversized or hostile backups give a plain message and change nothing', () => {
  const storage = memory();
  const box = openCollection(storage);
  box.add(catalogueWatch);
  const before = storage.getItem(KEY);
  for (const text of ['[1,2,3]', '["a"]', 'null', '', 'hello', '{"format":"x","watches":[]}',
    JSON.stringify({ format: FORMAT, version: 1, watches: [{ id: 'z', brand: 'b', vault: { junk: 'x' } }] }),
    JSON.stringify({ format: FORMAT, version: 1, watches: [{ id: 'z', brand: 'b', vault: { notes: 'x'.repeat(300000) } }] })]) {
    assert.throws(() => box.restore(text), error => /not a My Collection backup|Nothing was changed/.test(error.message) &&
      !/Cannot use|in operator|undefined/.test(error.message), text.slice(0, 40));
    assert.equal(storage.getItem(KEY), before);
  }
  assert.throws(() => box.restore(' '.repeat(MAX_FILE + 1)), /16 MB or less/);
  assert.equal(storage.getItem(KEY), before);
});

test('a Vault record with an unusual ID keeps the same ID on every load', () => {
  const storage = memory({ [VAULT_KEY]: JSON.stringify({ version: 2, revision: 'r', watches: [vaultRecord({ id: 'bad id!' })] }) });
  const box = openCollection(storage);
  assert.equal(box.load().watches[0].id, box.load().watches[0].id);
  assert.equal(box.load().watches[0].id, 'v-bad_id_');
});

test('has() finds a catalogue watch already saved', () => {
  const box = openCollection(memory());
  const state = box.add(catalogueWatch);
  assert.equal(has(state, catalogueWatch.catalogue_id), true);
  assert.equal(has(state, 'Other:1'), false);
  assert.equal(has(state, null), false);
});

test('dashboard empty state has no totals and nothing due', () => {
  const sum = summary(openCollection(memory()).load(), '2026-12-03');
  assert.deepEqual(sum, { count: 0, paid: { cents: null, of: 0 }, estimate: { cents: null, of: 0 }, due: [] });
  assert.equal(dollars(sum.paid.cents), 'Not entered');
});

test('dashboard totals use only typed amounts and never guess the rest', () => {
  const box = openCollection(memory());
  box.add({ brand: 'Rolex', model: 'Submariner' });
  let sum = summary(box.load(), '2026-12-03');
  assert.equal(sum.count, 1);
  assert.equal(dollars(sum.paid.cents), 'Not entered');
  assert.equal(dollars(sum.estimate.cents), 'Not entered');
  box.add({ brand: 'Omega', model: 'Speedmaster', purchase: dollarsToCents('4,500'), estimate: dollarsToCents('6000.50') });
  box.add({ brand: 'Seiko', model: 'Pocket watch', era: 'vintage', purchase: dollarsToCents('$1200.25') });
  sum = summary(box.load(), '2026-12-03');
  assert.equal(sum.count, 3);
  assert.deepEqual(sum.paid, { cents: 570025, of: 2 });
  assert.deepEqual(sum.estimate, { cents: 600050, of: 1 });
  assert.equal(dollars(sum.paid.cents), '$5,700.25');
  assert.equal(dollars(sum.estimate.cents), '$6,000.50');
});

test('currency is plain US dollars with commas and cents only when needed', () => {
  assert.equal(dollars(0), '$0');
  assert.equal(dollars(5), '$0.05');
  assert.equal(dollars(123456789), '$1,234,567.89');
  assert.equal(dollars(1230000), '$12,300');
  assert.equal(dollars(99999999999), '$999,999,999.99');
  assert.equal(dollars(null), 'Not entered');
});

test('service reminders show late and soon services, not far ones, oldest first', () => {
  const box = openCollection(memory());
  box.add({ brand: 'Far', model: 'A', next_service: '2027-12-01', last_service: '2022-01-01' });
  box.add({ brand: 'Soon', model: 'B', next_service: '2027-02-15' });
  box.add({ brand: 'Late', model: 'C', next_service: '2026-11-01' });
  box.add({ brand: 'None', model: 'D', last_service: '2010-05-05' });
  const due = summary(box.load(), '2026-12-03').due;
  assert.deepEqual(due.map(d => [d.item.brand, d.late]), [['Late', true], ['Soon', false]]);
  assert.equal(longDate('2027-02-15'), 'February 15, 2027');
  assert.equal(box.load().watches[0].last_service, '2022-01-01');
  assert.deepEqual(summary(box.load(), '2020-01-01').due, []);
  assert.throws(() => box.add({ brand: 'X', last_service: '2026-02-30' }), /real date for last service/);
});

test('Vault last and next service dates come across', () => {
  const box = openCollection(memory({ [VAULT_KEY]: JSON.stringify({ version: 2, watches: [vaultRecord({ lastService: '2024-03-01', nextService: '2026-12-20' })] }) }));
  const [item] = box.load().watches;
  assert.equal(item.last_service, '2024-03-01');
  assert.equal(summary(box.load(), '2026-12-03').due.length, 1);
});

test('money accepts proper thousands commas only, and refuses a lone dollar sign', () => {
  const message = error => error.message === 'Enter an amount like 1200 or 1200.50.';
  for (const text of ['1,2,3', '$', ' $ ', '$$', '1,20', '12,34', '1200,', ',500', '1,2000', '1,200,00', '-5', '1e3', '12.345', '1.', '.5', 'abc', '1,000,000,000', '1 2,3'])
    assert.throws(() => dollarsToCents(text), message, JSON.stringify(text));
  const ok = { '1,200': 120000, '1,200.50': 120050, '$1,200': 120000, '$ 1,200.5': 120050, '1200': 120000, '1200.50': 120050, '0': 0, '999,999,999.99': 99999999999,
    '123456789': 12345678900, '12,345': 1234500, '$1200.25': 120025, '': null, '   ': null, null: null, undefined: null };
  for (const [text, cents] of Object.entries(ok)) assert.equal(dollarsToCents(text === 'null' ? null : text === 'undefined' ? undefined : text), cents, text);
});

// Time zones are simulated by setting the process zone and a fake clock.
function at(zone, iso, run) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
  try { run(); } finally {
    mock.timers.reset();
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
}
const addDays = (day, n) => { const d = new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8)) + n); return today(d); };

test('today is the local day: New York 8:30 PM Dec 3 (already Dec 4 in UTC)', () => {
  at('America/New_York', '2026-12-04T01:30:00Z', () => {
    assert.equal(new Date().toISOString().slice(0, 10), '2026-12-04');
    assert.equal(today(), '2026-12-03');
    const box = openCollection(memory());
    const state = box.add({ brand: 'Rolex', model: 'Submariner', next_service: '2026-12-03' });
    assert.equal(state.watches[0].added_on, '2026-12-03');
    assert.equal(JSON.parse(backupText(state)).exported_on, '2026-12-03');
    const due = summary(state).due;
    assert.equal(due.length, 1);
    assert.equal(due[0].late, false);
    assert.equal(box.markBackedUp().backed_up_on, '2026-12-03');
    // Day 90 is the last day listed, day 91 is not.
    for (const [n, listed] of [[-1, true], [0, true], [90, true], [91, false]]) {
      const watches = openCollection(memory());
      watches.add({ brand: 'A', next_service: addDays(today(), n) });
      const one = summary(watches.load());
      assert.equal(one.due.length === 1, listed, 'day ' + n);
      if (listed) assert.equal(one.due[0].late, n < 0);
    }
    // The 30 day backup reminder is exact: 30 days is still fine, 31 days asks again.
    const backed = { watches: [{}], backed_up_on: '2026-11-03' };
    assert.equal(needsBackup(backed), false);
    assert.equal(needsBackup({ ...backed, backed_up_on: '2026-11-02' }), true);
  });
});

test('today is the local day: Tokyo 8 AM Dec 4 (still Dec 3 in UTC)', () => {
  at('Asia/Tokyo', '2026-12-03T23:00:00Z', () => {
    assert.equal(new Date().toISOString().slice(0, 10), '2026-12-03');
    assert.equal(today(), '2026-12-04');
    const box = openCollection(memory());
    const state = box.add({ brand: 'Seiko', model: 'Alpinist', next_service: '2026-12-04' });
    assert.equal(state.watches[0].added_on, '2026-12-04');
    assert.equal(summary(state).due[0].late, false);
    const yesterday = openCollection(memory()).add({ brand: 'B', next_service: '2026-12-03' });
    assert.equal(summary(yesterday).due[0].late, true);
    for (const [n, listed] of [[90, true], [91, false]]) {
      const watches = openCollection(memory());
      watches.add({ brand: 'A', next_service: addDays('2026-12-04', n) });
      assert.equal(summary(watches.load()).due.length === 1, listed, 'day ' + n);
    }
  });
});

test('dates are read as calendar days, never as UTC instants, across daylight saving changes', () => {
  for (const zone of ['America/New_York', 'Asia/Tokyo', 'Pacific/Auckland', 'UTC']) {
    at(zone, '2026-03-07T12:00:00Z', () => {
      const day = today();
      const box = openCollection(memory());
      // Spans a daylight saving change in New York (Mar 8 2026): still exactly 90 days.
      box.add({ brand: 'A', next_service: addDays(day, 90) });
      box.add({ brand: 'B', next_service: addDays(day, 91) });
      assert.deepEqual(summary(box.load(), day).due.map(d => d.item.brand), ['A'], zone);
      assert.equal(longDate('2026-12-03'), 'December 3, 2026');
      assert.equal(longDate('2026-02-30'), '');
    });
  }
  for (const name of ['collection-store.mjs', 'collection.mjs']) {
    assert.doesNotMatch(readFileSync(new URL('./' + name, import.meta.url), 'utf8'), /toISOString|Date\.parse|new Date\([^)]*['"`]|T00:00|timeZone/, name);
  }
});
