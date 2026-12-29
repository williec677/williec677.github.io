'use strict';
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
let journal, keys;
const store = 'mrtictoctalk:collection:v1';
const wish = 'mrtictoctalk:app-wishlist:v1';
const sealed = 'mrtictoctalk:vault-sealed:v1';
before(async () => {
  journal = await import('../../app/recovery-journal.mjs');
  keys = await journal.createInbox();
});

function storage() {
  const rows = new Map([[sealed, JSON.stringify({ recipient: keys.recipient })]]);
  return {
    fail: null,
    getItem: key => rows.get(key) ?? null,
    setItem(key, value) {
      rows.set(key, value);
      if (this.fail === key) throw Error('Stopped after data write');
    },
    removeItem: key => rows.delete(key),
    entries() { return journal.decodeEntries(keys.secret, JSON.parse(rows.get(journal.JOURNAL))); }
  };
}

const first = { id: 'one', model: 'Current', target: 3500 };
const second = { id: 'two', model: 'Second' };

test('Muse 28: canonical Wishlist bytes from an independent start cannot certify disable publication', async () => {
  const db = storage();
  const after = JSON.stringify([first]);
  db.fail = wish;
  await assert.rejects(journal.independentWrite(db, wish, null, after, first));
  const [entry] = await db.entries();
  assert.equal(entry.kind, 'edit');
  assert.equal(entry.before, null);
  assert.equal(entry.after, after);
  assert.deepEqual(journal.mergeEdit([first, second], [], JSON.parse(entry.after)), [first, second]);
});

for (const action of ['sibling insertion', 'another store', 'delete']) {
  test('Muse 29 and 30: unacknowledged add survives ' + action, async () => {
    const db = storage();
    const original = JSON.stringify([first]);
    db.fail = store;
    await assert.rejects(journal.independentWrite(db, store, null, original, first));
    db.fail = null;
    const other = action === 'another store' ? wish : store;
    const update = action === 'delete' ? [] : other === wish ? [second] : [first, second];
    await journal.independentWrite(db, other, db.getItem(other), JSON.stringify(update), second);
    const current = db.getItem(store);
    await assert.rejects(journal.independentWrite(db, store, current, JSON.stringify([...JSON.parse(current), first]), first),
      /awaiting recovery/);
    assert.equal(db.getItem(store), current);
    const entries = await db.entries();
    assert.equal(entries.length, 2);
    assert.notEqual(entries[0].operation, entries[1].operation);
  });
}

test('Muse 30: second edit of an independent copy retains newer sealed fields', () => {
  const old = { ...first, target: null };
  const state = journal.mergeEdit([first, second], [], [old]);
  const edited = journal.mergeEdit(state, [old], [{ ...old, model: 'Owner edit' }]);
  assert.deepEqual(edited, [{ ...first, model: 'Owner edit' }, second]);
});

for (const kind of ['remove', 'restore']) {
  test('Muse 30: a replacement after ' + kind + ' preserves unseen watches', async () => {
    const db = storage();
    const original = JSON.stringify([first]);
    db.setItem(store, original);
    const partial = kind === 'remove' ? null : '[]';
    await journal.publish(db, keys.recipient, 'operation', kind, store, original, partial);
    await journal.independentWrite(db, store, partial, original, null);
    const [entry, edit] = await db.entries();
    assert.equal(entry.after, edit.before);
    assert.deepEqual(journal.mergeEdit([first, second], JSON.parse(edit.before) ?? [], JSON.parse(edit.after)), [first, second]);
  });
}

for (const note of ['rollback', 'one returned service']) {
  test('Muse 30: partial recovery cannot certify missing records from ' + note, () => {
    const entries = [];
    const before = [{ ...first, notes: note }, second];
    const after = [{ ...first, model: 'Import', notes: note }];
    const live = [{...after[0], notes: 'Updated'}];
    journal.appendEntry(entries, 'import', 'import', store, JSON.stringify(before), JSON.stringify(after));
    const recovered = journal.replayStore(entries, store, JSON.stringify(live),
      (target, source, current) => JSON.stringify(journal.mergeEdit(JSON.parse(target), JSON.parse(source), JSON.parse(current))));
    assert.deepEqual(JSON.parse(recovered), [{ ...first, notes: 'Updated' }, second]);
  });
}

test('Muse 30: malformed predecessor bytes do not block a repair overwrite', async () => {
  const db = storage();
  db.setItem(store, '{broken');
  await journal.independentWrite(db, store, '{broken', '[]', null);
  assert.equal(db.getItem(store), '[]');
  assert.equal((await db.entries())[0].before, '{broken');
});

test('Muse 30: same date, description and price preserve distinct next service occurrences', () => {
  const a = { date: '2024-01-01', cost: 100, description: 'Inspection', nextDate: '2026-01-01' };
  const b = { ...a, nextDate: '2026-03-01' };
  const c = { ...b, cost: 400 };
  assert.deepEqual(journal.mergeEdit([a, b, b], [b], [c]), [a, c, b]);
});

test('Muse 30: protected journal metadata contains no plaintext, digest or public retry index', async () => {
  const db = storage();
  const text = JSON.stringify([{ model: 'Private model', notes: 'low entropy' }]);
  await journal.independentWrite(db, store, null, text, first);
  const encoded = db.getItem(journal.JOURNAL);
  const metadata = JSON.parse(encoded).map(({body,wrapped,...header})=>header);
  assert.doesNotMatch(JSON.stringify(metadata), /Private model|low entropy|nonce|digest|retry|seen/);
  assert.doesNotMatch(encoded, /Private model|low entropy|"target":3500/);
  const [entry] = JSON.parse(encoded);
  assert.deepEqual(Object.keys(entry).sort(), ['body','kind','operation','sequence','store','wrapped']);
  assert.equal((await db.entries())[0].after, text);
  await assert.rejects(journal.decodeEntries(keys.secret, [{...entry, store: wish}]));
});

test('A repair preserves a malformed journal without exposing the damaged bytes', async () => {
  const db = storage();
  db.setItem(journal.JOURNAL, '{private predecessor');
  await journal.independentWrite(db, store, null, '[]', null);
  const [damaged, edit] = await db.entries();
  assert.equal(damaged.kind, 'quarantine');
  assert.equal(damaged.before, '{private predecessor');
  assert.equal(edit.sequence, 2);
  assert.equal(db.getItem(store), '[]');
  assert.ok(!db.getItem(journal.JOURNAL).includes('private predecessor'));
});

for (const destination of [store, wish]) test('reload keeps unacknowledged operation for ' + destination, async t => {
  const previous = globalThis.sessionStorage;
  const session = globalThis.sessionStorage = storage();
  t.after(() => { if (previous) globalThis.sessionStorage = previous; else delete globalThis.sessionStorage; });
  const disk = storage();
  const request = {model:'Private watch'};
  disk.fail = destination;
  await assert.rejects(journal.independentWrite(disk, destination, null, 'first', request), /confirmed/);
  disk.fail = null;
  const [first] = await disk.entries();
  await journal.independentWrite(disk, destination, 'first', 'both', {model:'Sibling'});
  const restarted = await import('../../app/recovery-journal.mjs?reload=' + crypto.randomUUID());
  await assert.rejects(restarted.independentWrite(disk, destination, 'both', 'duplicate', request), /awaiting recovery/);
  assert.equal(disk.getItem(destination), 'both');
  assert.deepEqual((await disk.entries()).map(row => row.before), [null, 'first']);
  assert.equal((await disk.entries())[0].operation,first.operation);
  assert.ok(!session.getItem(journal.JOURNAL + ':operations:' + destination).includes(request.model));
  disk.removeItem(journal.JOURNAL);
  await restarted.independentWrite(disk, destination, 'both', 'next', {model:'Another'});
  assert.equal(disk.getItem(destination), 'next');
});
