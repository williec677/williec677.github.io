'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const {webcrypto} = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../../assets/js/vault-store.js'), 'utf8');
const base = '/collector-vault/';
const legacyKey = 'mrtictoctalk:' + base + ':v1:older';
const legacy = {name: 'My vintage diver', purchase: 10005, expenses: 501, valuation: null};

function fixture() {
  const data = new Map();
  const storage = {
    get length() { return data.size; },
    key: i => Array.from(data.keys())[i] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key)
  };
  let turn = Promise.resolve();
  const locks = {request(_key, invoke) {
    const outcome = turn.then(invoke);
    turn = outcome.catch(() => {});
    return outcome;
  }};
  const context = {crypto: webcrypto, localStorage: storage, navigator: {locks}, Blob};
  vm.runInNewContext(source, context);
  const api = context.VaultStore;
  return {api, db: api.open(base), data, storage, context};
}

test('old names and undated generic expenses survive migration without an invented brand or service', async () => {
  const {db, data, api} = fixture();
  const other = 'mrtictoctalk:/preview/collector-vault/:v1:different';
  data.set(legacyKey, JSON.stringify(legacy));
  data.set(other, 'unrelated');
  const snapshot = db.load();
  const prior = snapshot.watches[0];
  assert.equal(prior.brand, '');
  assert.equal(prior.model, legacy.name);
  assert.equal(prior.legacyName, legacy.name);
  assert.equal(prior.legacyExpenses, 501);
  assert.equal(prior.purchase, 10005);
  assert.equal(prior.valuation, null);
  assert.equal(prior.services.length, 0);
  assert.equal(prior.purchaseDate, '');
  assert.equal(data.has(legacyKey), true);
  const saved = await db.save({brand: 'Example', model: 'A'}, snapshot.revision);
  assert.equal(saved.watches.length, 2);
  assert.equal(db.load().watches[0].id, 'older');
  assert.equal(data.has(legacyKey), false);
  assert.equal(data.get(other), 'unrelated');
  const backup = api.parseBackup(api.toJSON(saved.watches));
  assert.equal(backup[0].legacyName, legacy.name);
  assert.equal(backup[0].legacyExpenses, 501);
  await assert.rejects(db.save(prior, saved.revision), /brand and model/);
});

test('legacy changes in another tab invalidate an open edit', async () => {
  const {db, data} = fixture();
  data.set(legacyKey, JSON.stringify(legacy));
  const before = db.load();
  data.set(legacyKey, JSON.stringify({...legacy, valuation: 500}));
  await assert.rejects(db.remove('older', before.revision), /another tab/);
  assert.equal(db.load().watches[0].valuation, 500);
});

test('refresh and validated JSON import preserve cents, unknowns, dates, service events and identities', async () => {
  const {db, api} = fixture();
  const watch = {brand: 'Example', model: 'Model A', reference: 'R001', valuation: 0,
    purchase: null, purchaseDate: '2024-02-29', notes: 'First line\nSecond line',
    services: [{date: '2026-02-11', cost: 15001, description: 'Gasket and test', nextDate: ''}]};
  const saved = await db.save(watch, db.load().revision);
  const w = db.load().watches[0];
  assert.ok(w.id);
  assert.equal(w.purchase, null);
  assert.equal(w.valuation, 0);
  const backup = api.parseBackup(api.toJSON(saved.watches));
  const empty = await db.clear(saved.revision);
  assert.equal(empty.watches.length, 0);
  const restored = await db.import(backup, 'replace', empty.revision);
  assert.equal(api.toJSON(restored.watches), api.toJSON(saved.watches));
  const edit = await db.save({...w, model: 'Model B'}, restored.revision);
  assert.equal(edit.watches[0].id, w.id);
  assert.equal(edit.watches[0].model, 'Model B');
  const removed = await db.remove(w.id, edit.revision);
  assert.equal(removed.watches.length, 0);
});

test('merge retains the local version of duplicate ids; replace is explicit', async () => {
  const {db} = fixture();
  const before = await db.save({brand: 'A', model: 'Local'}, db.load().revision);
  const incoming = [{...before.watches[0], model: 'Changed elsewhere'}, {id: 'new', brand: 'B', model: 'Incoming'}];
  const merged = await db.import(incoming, 'merge', before.revision);
  assert.equal(merged.watches.length, 2);
  assert.equal(merged.watches[0].model, 'Local');
  await assert.rejects(db.import(incoming, 'invalid', merged.revision), /merge or replace/);
  const replaced = await db.import(incoming, 'replace', merged.revision);
  assert.equal(replaced.watches[0].model, 'Changed elsewhere');
});

test('unsafe, malformed, duplicate, oversized and unsupported inputs are rejected without replacing records', async () => {
  const {db, api} = fixture();
  const before = await db.save({brand: 'A', model: 'B'}, db.load().revision);
  const original = before.watches[0];
  const malformed = [
    {notes: '<img src=x onerror=alert(1)>'}, {reference: 'javascript:alert(1)'},
    {notes: 'data:text/html,test'}, {notes: 'A\u0000B'}, {purchase: -1}, {purchase: '20'},
    {purchase: 0.01}, {valuation: 1e25}, {purchaseDate: '2026-02-30'}, {estimateDate:'tomorrow'},
    {services: {}}, {services:[{date:'2024-01-01',cost:-1,description:'test'}]},
    {services:[{date:'2024-01-01',cost:10,description:'<script>'}]},
    {services:[{date:'2024-01-01',cost:10,description:'',nextDate:''}]},
    {brand: ''}, {model: ' '}, {constructor: 'unsafe'}, {id:'<unsafe>'}
  ];
  for (const fields of malformed) {
    const incoming = [{...original, ...fields}];
    assert.throws(() => api.parseBackup(JSON.stringify({format:'mrtictoctalk.collector-vault', version:2, watches:incoming})));
    await assert.rejects(db.import(incoming, 'replace', before.revision));
  }
  assert.throws(() => api.parseBackup('not JSON'));
  assert.throws(() => api.parseBackup('{}'));
  assert.throws(() => api.parseBackup('abc'.repeat(Math.ceil(api.maxImportBytes / 3) + 1)), /16 MiB/);
  assert.throws(() => api.toJSON([original, original]), /unique/);
  assert.equal(db.load().revision, before.revision);
  assert.equal(db.load().watches.length, 1);
});

test('new input requires brand and model, and zero costs are valid', async () => {
  const {db} = fixture();
  const rev = db.load().revision;
  await assert.rejects(db.save({brand:' ',model:'Watch'},rev), /brand and model/);
  await assert.rejects(db.save({brand:'Brand',model:''},rev), /brand and model/);
  const saved = await db.save({brand:'Brand',model:'Watch',purchase:0,valuation:0},rev);
  assert.equal(saved.watches[0].purchase, 0);
  assert.equal(saved.watches[0].valuation, 0);
});

test('stale concurrent writers never silently overwrite a successful writer', async () => {
  const {db, api} = fixture();
  const rev = db.load().revision;
  const other = api.open(base);
  const results = await Promise.allSettled([db.save({brand:'A',model:'One'},rev), other.save({brand:'B',model:'Two'},rev)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(results.find(r => r.status === 'rejected').reason.message, /another tab/);
  assert.equal(db.load().watches.length, 1);
  await assert.rejects(other.clear(rev), /another tab/);
});

test('quota failure keeps previous complete state and original legacy data, including on clear', async () => {
  const {db,data,storage} = fixture();
  data.set(legacyKey, JSON.stringify(legacy));
  const rev = db.load().revision;
  storage.setItem = () => { throw Error('quota'); };
  await assert.rejects(db.save({brand:'A',model:'B'},rev), /unavailable or full/);
  await assert.rejects(db.clear(rev), /unavailable or full/);
  assert.equal(data.size, 1);
  assert.equal(data.get(legacyKey), JSON.stringify(legacy));
  assert.equal(db.load().revision, rev);
});

test('private storage and corrupt stored records never turn into a silently empty write', async () => {
  const {db,data,context} = fixture();
  data.set(legacyKey, '{');
  assert.throws(() => db.load(), /preserved/);
  assert.equal(data.get(legacyKey), '{');
  Object.defineProperty(context,'localStorage',{get() { throw Error('storage disabled'); }});
  assert.throws(() => db.load(), /unavailable/);
  await assert.rejects(db.save({brand:'A',model:'B'}, 'dummy'), /unavailable/);
});

test('CSV protects formula cells, handles commas/quotes/newlines, and keeps unknown prices blank', async () => {
  const {db,api} = fixture();
  const watch = {brand:'=danger', model:'＋wide', notes:'   @formula, "quoted"\nsecond line',
    purchase:null, valuation:95, reference:'-danger', services:[{date:'2024-02-20',cost:4,description:'Repair'}]};
  const saved = await db.save(watch,db.load().revision);
  const csv = api.toCSV(saved.watches);
  for (const safe of [`"'=danger"`,`"'＋wide"`,`"'-danger"`,`"'@formula, ""quoted""\nsecond line"`]) {
    assert.ok(csv.includes(safe), safe);
  }
  assert.ok(csv.includes('"","","0.95"'));
  assert.ok(csv.includes('2024-02-20 | 0.04 USD | Repair'));
  assert.ok(csv.endsWith('\r\n'));
});

test('a storage cleanup failure after commit is reported accurately and retried on the next save', async () => {
  const {db,data,storage} = fixture();
  data.set(legacyKey, JSON.stringify(legacy));
  storage.removeItem = () => { throw Error('storage disabled during cleanup'); };
  const save = await db.save({brand:'A',model:'B'},db.load().revision);
  assert.match(save.warning, /update was saved/);
  assert.equal(db.load().revision,save.revision);
  assert.equal(db.load().watches.length,2);
  assert.equal(data.has(legacyKey),true);
  storage.removeItem = k => data.delete(k);
  await db.clear(save.revision);
  assert.equal(data.has(legacyKey),false);
  assert.equal(db.load().watches.length,0);
});
