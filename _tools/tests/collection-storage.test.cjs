const assert = require('node:assert/strict');
const { test } = require('node:test');
const api = import('../../watch-search/collection-store.js');
const event = { date: '2024-01-01', cost: 12345, description: 'Overhaul', nextDate: '2029-01-01' };
const vaultWatch = { id: 'one', brand: 'Omega', model: 'Seamaster', reference: '123', purchase: 100,
  valuation: 300, estimateDate: '2025-02-01', warrantyDate: '2028-01-01', services: [event], notes: 'First\n\nSecond' };
const findWatch = { id: 'two', brand: 'Rolex', model: 'Submariner', catalogue_id: 'rolex-m124060-0001', notes: 'Find note' };
const historicalVault = { format: 'mrtictoctalk.collector-vault', version: 2, watches: [vaultWatch] };

function storage(values = {}) {
  const keys = new Map(Object.entries(values));
  return {
    get length() { return keys.size; },
    writes: 0,
    key: index => [...keys.keys()][index],
    getItem: key => keys.get(key) ?? null,
    setItem(key, value) {
      if (this.blocked) throw new DOMException('Full', 'QuotaExceededError');
      this.writes++;
      keys.set(key, value);
    }
  };
}

let queue = Promise.resolve();
Object.defineProperty(navigator, 'locks', { value: {
  request(_, task) {
    const next = queue.then(task);
    queue = next.catch(() => {});
    return next;
  }
} });

async function setup(vault, find, extra = {}) {
  const s = await api;
  const raw = storage({
    ...(vault && { [s.VAULT_KEY]: JSON.stringify({ version: 2, revision: 'old', watches: vault }) }),
    ...(find && { [s.FIND_KEY]: JSON.stringify({ version: 1, format: s.FORMAT, watches: find }) }),
    ...extra
  });
  return { s, raw, db: s.openCollection(raw) };
}

test('new visitor and backup download are read-only', async () => {
  const { s, raw, db } = await setup();
  const first = db.load();
  assert.deepEqual(s.parseBackup(s.backupText(first)).watches, []);
  assert.equal(raw.writes, 0);
  await db.add({ brand: 'New' }, first.revision);
  assert.equal(db.load().watches.length, 1);
});

test('Vault only preserves service, amounts, notes, dates and original key', async () => {
  const { s, raw, db } = await setup([vaultWatch]);
  const original = raw.getItem(s.VAULT_KEY);
  const first = db.load();
  assert.deepEqual(first.watches[0].vault, vaultWatch);
  await db.update({ id: 'one', notes: 'New notes' }, first.revision);
  assert.equal(raw.getItem(s.VAULT_KEY), original);
  assert.deepEqual(s.toVault(db.load().watches[0]).services, [event]);
  assert.equal(db.load().watches[0].notes, 'New notes');
});

test('Find only preserves catalogue ID, zero purchase and original key', async () => {
  const { s, raw, db } = await setup(null, [{ ...findWatch, catalogue_id: 'unknown-legacy', purchase: 0 }]);
  const original = raw.getItem(s.FIND_KEY);
  await db.update({ id: 'two', estimate: 200 }, db.load().revision);
  assert.equal(db.load().watches[0].catalogue_id, 'unknown-legacy');
  assert.equal(db.load().watches[0].purchase, 0);
  assert.equal(raw.getItem(s.FIND_KEY), original);
});

test('identical ownership records collapse without conflict', async () => {
  const item = (await api).fromVault(vaultWatch);
  const { db } = await setup([vaultWatch], [item]);
  assert.deepEqual(db.load().watches, [item]);
  assert.deepEqual(db.load().conflicts, []);
});

test('different records from both stores are present', async () => {
  const { db } = await setup([vaultWatch], [findWatch]);
  assert.deepEqual(db.load().watches.map(w => w.id), ['two', 'one']);
});

test('conflicting versions survive writes and round-trip backups', async () => {
  const item = (await api).fromVault(vaultWatch);
  const { s, db } = await setup([vaultWatch], [{ ...item, purchase: 150, notes: 'Updated' }]);
  await db.add({ model: 'Third watch' }, db.load().revision);
  const result = s.parseBackup(s.backupText(db.load()));
  assert.equal(result.watches.filter(w => w.id === item.id).length, 1);
  assert.deepEqual(result.conflicts.map(pair => pair.map(w => [w.purchase, w.notes])),
    [[[150, 'Updated'], [100, vaultWatch.notes]]]);
});

test('multiple watches with identical references and catalogue IDs stay distinct', async () => {
  const item = { ...(await api).fromVault(vaultWatch), id: 'owned-twice', catalogue_id: 'unknown-legacy' };
  const { db } = await setup([vaultWatch], [item, { ...item, id: 'owned-three-times' }]);
  assert.equal(db.load().watches.length, 3);
});

test('manual watches without catalogue IDs support Vault service edits', async () => {
  const { s, db } = await setup();
  const first = await db.add({ notes: '<worn>\n\nDaily', purchase: 0 }, db.load().revision);
  const [item] = first.watches;
  const edited = s.vaultEdit({ ...s.toVault(item), services: [event] }, item);
  await db.update(edited, first.revision);
  const [result] = db.load().watches;
  assert.equal(result.catalogue_id, null);
  assert.equal(result.model, '');
  assert.equal(result.notes, '<worn>\n\nDaily');
  assert.deepEqual(result.vault.services, [event]);
});

test('interrupted migration preserves source bytes and retries once', async () => {
  const { s, raw, db } = await setup([vaultWatch], [findWatch]);
  const original = raw.getItem(s.VAULT_KEY);
  raw.blocked = true;
  await assert.rejects(db.add({}, db.load().revision), /free up browser space/);
  assert.equal(raw.getItem(s.KEY), null);
  assert.equal(raw.getItem(s.VAULT_KEY), original);
  raw.blocked = false;
  await db.add({}, db.load().revision);
  assert.equal(db.load().watches.length, 3);
});

test('repeated migration does not duplicate or resurrect deleted watches', async () => {
  const { s, raw, db } = await setup([vaultWatch], [findWatch]);
  await db.remove('one', db.load().revision);
  for (let i = 0; i < 3; i++) assert.deepEqual(s.openCollection(raw).load().watches.map(w => w.id), ['two']);
  assert.equal(raw.writes, 1);
});

test('corrupt legacy envelopes are preserved separately and a readable store stays usable', async () => {
  const { FIND_KEY, VAULT_KEY } = await api;
  const { s, raw, db } = await setup([vaultWatch], null, { [FIND_KEY]: '{broken' });
  const first = db.load();
  assert.deepEqual(first.watches.map(w => w.id), ['one']);
  assert.deepEqual(first.held, [{ key: FIND_KEY, raw: '{broken' }]);
  assert.match(s.collectionNotice(first), /preserved separately/);
  const fully = await setup(null, null, { [FIND_KEY]: '{broken', [VAULT_KEY]: 'invalid vault' });
  assert.deepEqual(fully.db.load().watches, []);
  assert.equal(fully.db.load().held.length, 2);
  await fully.db.restore(s.parseBackup(JSON.stringify(historicalVault)), 'replace', fully.db.load().revision);
  assert.equal(fully.db.load().held.length, 2);
  assert.equal(fully.raw.getItem(FIND_KEY), '{broken');
  assert.equal(raw.writes, 0);
});

test('mixed damaged records survive interrupted recovery and later deletion without duplication', async () => {
  const broken = { ...vaultWatch, id: 'bad', purchase: -1, notes: 'recover these bytes' };
  const { s, raw, db } = await setup([broken, vaultWatch, broken], [findWatch, { ...findWatch, catalogue_id: 5 }]);
  const original = [raw.getItem(s.VAULT_KEY), raw.getItem(s.FIND_KEY)];
  const first = db.load();
  assert.deepEqual(first.watches.map(w => w.id), ['two', 'one']);
  assert.equal(first.held.length, 3);
  assert.deepEqual(s.parseBackup(s.backupText(first)).held, first.held);
  raw.blocked = true;
  await assert.rejects(db.remove('one', first.revision), /not saved/);
  assert.equal(raw.getItem(s.KEY), null);
  assert.deepEqual(db.load(), first);
  raw.blocked = false;
  await db.remove('one', db.load().revision);
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(db.load().watches.map(w => w.id), ['two']);
    assert.deepEqual(db.load().held, first.held);
  }
  assert.deepEqual([raw.getItem(s.VAULT_KEY), raw.getItem(s.FIND_KEY)], original);
});

test('backup generation is read-only and successful download tracking before migration only writes a receipt', async () => {
  const { s, raw, db } = await setup([vaultWatch], [findWatch]);
  const first = db.load();
  assert.equal(s.needsBackup(first), true);
  s.backupText(first);
  assert.equal(raw.writes, 0);
  raw.blocked = true;
  await assert.rejects(db.markBackedUp(first.revision), /reminder could not be updated/);
  assert.equal(s.needsBackup(db.load()), true);
  raw.blocked = false;
  await db.markBackedUp(first.revision);
  assert.equal(raw.getItem(s.KEY), null);
  assert.equal(raw.getItem(s.BACKUP_KEY), s.today());
  assert.equal(s.needsBackup(db.load()), false);
  const migrated = await db.update({ id: 'one', estimate: 700 }, first.revision);
  assert.equal(migrated.backed_up_on, s.today());
  await assert.rejects(db.markBackedUp(first.revision), /changed in another tab/);
  assert.equal((await db.markBackedUp(migrated.revision)).backed_up_on, s.today());
});

test('Vault enforces original limits for new watches and retains longer imported values on edits', async () => {
  const s = await api;
  const source = { ...vaultWatch, model: 'M'.repeat(140), reference: 'R'.repeat(115),
    condition: 'C'.repeat(110), notes: 'N'.repeat(3500) };
  for (const [field, value] of Object.entries({ model: source.model, reference: source.reference, condition: source.condition, notes: source.notes })) {
    assert.throws(() => s.vaultEdit({ brand: 'Example', model: 'Watch', [field]: value }), /characters/);
  }
  const original = s.fromVault(source);
  const changed = s.vaultEdit({ ...s.toVault(original), purchase: 234 }, original);
  for (const field of ['model', 'reference', 'condition', 'notes']) assert.equal(changed[field], source[field]);
});

for (const [name, operation] of Object.entries({
  add: (db, state) => db.add({}, state.revision),
  edit: (db, state) => db.update({ id: 'two', notes: 'Not saved' }, state.revision),
  delete: (db, state) => db.remove('two', state.revision),
  clear: (db, state) => db.clear(state.revision),
  merge: (db, state) => db.restore(state, 'merge', state.revision),
  receipt: (db, state) => db.markBackedUp(state.revision),
  restore: (db, state) => db.restore(state, 'replace', state.revision)
})) {
  test('quota failure during ' + name + ' keeps the last committed bytes', async () => {
    const { s, raw, db } = await setup(null, [findWatch]);
    const saved = await db.update({ id: 'two', purchase: 100 }, db.load().revision);
    const before = raw.getItem(s.KEY);
    raw.blocked = true;
    await assert.rejects(operation(db, saved), /not saved/);
    assert.equal(raw.getItem(s.KEY), before);
  });
}

test('unavailable storage gives an actionable error', async () => {
  const s = await api;
  assert.throws(s.openCollection({ getItem() { throw Error(); } }).load, /storage is unavailable/i);
});

test('a blocked browser write lock reports recovery instructions without exposing technical details', async () => {
  const { s, raw, db } = await setup(null, [findWatch]);
  const { request } = navigator.locks;
  navigator.locks.request = () => { throw new DOMException('Internal lock details', 'SecurityError'); };
  try {
    await assert.rejects(db.clear(db.load().revision), { message: 'Browser storage is unavailable. Allow site storage and try again.' });
    assert.equal(raw.getItem(s.KEY), null);
  } finally {
    navigator.locks.request = request;
  }
});

test('corrupt authoritative storage never falls back to deleted legacy data', async () => {
  const { KEY } = await api;
  const { raw, db } = await setup([vaultWatch], [findWatch], { [KEY]: '{broken' });
  assert.ok(db.load().error);
  assert.deepEqual(db.load().watches, []);
  await assert.rejects(db.clear(db.load().revision), /original data is preserved/);
  assert.equal(raw.getItem(KEY), '{broken');
});

test('explicit replacement of damaged unified data keeps the original bytes in recovery', async () => {
  const { s, raw, db } = await setup([vaultWatch], [findWatch], { 'mrtictoctalk:collection:v1': '{broken' });
  const legacy = [raw.getItem(s.VAULT_KEY), raw.getItem(s.FIND_KEY)];
  const { revision } = db.load();
  const incoming = s.parseBackup(JSON.stringify(historicalVault));
  await assert.rejects(db.restore(incoming, 'merge', revision), /original data is preserved/);
  raw.blocked = true;
  await assert.rejects(db.restore(incoming, 'replace', revision), /not saved/);
  assert.equal(raw.getItem(s.KEY), '{broken');
  raw.blocked = false;
  const restored = await db.restore(incoming, 'replace', revision);
  assert.deepEqual(restored.held, [{ key: s.KEY, raw: '{broken' }]);
  assert.deepEqual(restored.watches, incoming.watches);
  assert.deepEqual(db.load(), restored);
  assert.deepEqual([raw.getItem(s.VAULT_KEY), raw.getItem(s.FIND_KEY)], legacy);
});

test('empty and repeated backups preserve ownership identity', async () => {
  const { s, db } = await setup(null, [findWatch]);
  const incoming = s.parseBackup(JSON.stringify([findWatch, { ...findWatch, id: 'another-copy' }]));
  for (const mode of ['merge', 'merge', 'replace', 'replace']) {
    const state = await db.restore(incoming, mode, db.load().revision);
    assert.deepEqual(state.watches.map(w => w.id), ['two', 'another-copy']);
  }
  const empty = s.parseBackup('[]');
  assert.equal((await db.restore(empty, 'merge', db.load().revision)).watches.length, 2);
  assert.equal((await db.restore(empty, 'replace', db.load().revision)).watches.length, 0);
  for (const payload of ['{', '{}', '{"version":3,"watches":[]}', '{"format":"other","version":1,"watches":[]}',
    '{"format":"mrtictoctalk.collection","version":1,"watches":[]}']) {
    assert.throws(() => s.parseBackup(payload), /Nothing was changed/);
  }
});

test('simultaneous changes from separate store readers cannot both commit', async () => {
  const { s, raw, db } = await setup([vaultWatch], [findWatch]);
  const other = s.openCollection(raw);
  const first = db.load();
  const second = other.load();
  const results = await Promise.allSettled([
    db.update({ id: 'one', notes: 'First' }, first.revision),
    other.update({ id: 'one', notes: 'Stale' }, second.revision)]);
  assert.equal(results[0].status, 'fulfilled');
  assert.match(results[1].reason.message, /changed in another tab/);
  assert.equal(other.load().watches.find(w => w.id === 'one').notes, 'First');
});

test('stale deletion is rejected, including during migration', async () => {
  const { db } = await setup([vaultWatch]);
  const old = db.load().revision;
  await db.update({ id: 'one', notes: 'Committed' }, old);
  await assert.rejects(db.remove('one', old), /changed in another tab/);
  assert.equal(db.load().watches.length, 1);
});

test('unified app backups import through the shared parser with portfolio metadata', async () => {
  const s = await api;
  const records = { format: 'mrtictoctalk.collection', version: 1, watches: [findWatch], conflicts: [] };
  const portfolio = {
    value_history: [{ date: '2026-12-17', total_cents: 12500, count: 1 }],
    binders: { binders: [{ id: 'daily', name: 'Daily', created: '2026-12-17' }], assign: { [findWatch.id]: 'daily' } },
    vault_photos: { version: 1, photos: { [findWatch.id]: 'data:image/jpeg;base64,AA==' } },
    vault_extras: { version: 1, wear: { '2026-12-17': [findWatch.id] }, serials: {} }
  };
  assert.deepEqual(s.parseBackup(JSON.stringify({ ...records, ...portfolio })), s.parseBackup(JSON.stringify(records)));
  assert.throws(() => s.parseBackup(JSON.stringify({ ...records, unknown: true })), /backup/i);
  assert.throws(() => s.parseBackup(JSON.stringify({ format: s.FORMAT, version: 1, watches: [findWatch], ...portfolio })), /backup/i);
});

test('historical Vault and Find files load and unified backups round-trip', async () => {
  const { s, db } = await setup();
  const oldFind = { format: s.FORMAT, version: 1, watches: [findWatch], held: [{ kept: true }] };
  await db.restore(s.parseBackup(JSON.stringify(historicalVault)), 'merge', db.load().revision);
  await db.restore(s.parseBackup(JSON.stringify(oldFind)), 'merge', db.load().revision);
  const original = db.load();
  const backup = s.parseBackup(s.backupText(original));
  await db.clear(original.revision);
  await db.restore(backup, 'replace', db.load().revision);
  assert.deepEqual(db.load().watches, original.watches);
  assert.deepEqual(db.load().held, oldFind.held);
});

test('invalid entries and duplicate ownership IDs reject the entire backup', async () => {
  const { s, db } = await setup([vaultWatch], [findWatch]);
  const original = db.load();
  for (const watches of [[findWatch, { ...findWatch, id: 'bad', purchase: -1 }], [findWatch, findWatch]]) {
    assert.throws(() => s.parseBackup(JSON.stringify({ format: s.FORMAT, version: 1, watches })), /backup/i);
  }
  assert.deepEqual(db.load(), original);
});

test('preserved legacy bytes recover the pre-migration collection in isolation', async () => {
  const { s, raw, db } = await setup([vaultWatch], [findWatch]);
  await db.clear(db.load().revision);
  assert.equal(db.load().watches.length, 0);
  const recovered = s.openCollection(storage({
    [s.VAULT_KEY]: raw.getItem(s.VAULT_KEY), [s.FIND_KEY]: raw.getItem(s.FIND_KEY)
  }));
  assert.equal(recovered.load().watches.length, 2);
});

test('pre-v2 Vault entries retain undated expenses and remain recoverable', async () => {
  const { VAULT_KEY } = await api;
  const key = VAULT_KEY.replace(/v2$/, 'v1:old');
  const original = JSON.stringify({ name: 'Vintage watch', purchase: 30, expenses: 20, valuation: 100 });
  const { raw, db } = await setup(null, null, { [key]: original });
  const first = db.load();
  assert.equal(first.watches[0].vault.legacyExpenses, 20);
  await db.clear(first.revision);
  assert.equal(raw.getItem(key), original);
  assert.equal(db.load().watches.length, 0);
});

test('conflicts preserve both entered service histories and a previously cleared note', async () => {
  const s = await api;
  const findVersion = s.fromVault({ ...vaultWatch, services: [{ ...event, cost: 999 }] });
  const { db } = await setup([vaultWatch], [{ ...findVersion, notes: '' }]);
  const result = db.load();
  assert.deepEqual(result.conflicts[0].map(w => w.vault.services[0].cost), [999, event.cost]);
  assert.deepEqual(result.conflicts[0].map(w => w.notes), ['', vaultWatch.notes]);
});

test('editing round-trips the full safe integer range in USD cents', async () => {
  const s = await api;
  for (const cents of [0, 4, 75, 999_999_999, Number.MAX_SAFE_INTEGER]) {
    assert.equal(s.dollarsToCents(s.moneyInput(cents)), cents);
  }
  assert.throws(() => s.dollarsToCents('90071992547409.92'), /amount/);
});
