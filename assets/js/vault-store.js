// vault-app-file-version:54
/* Local Vault records use integer USD cents. Only explicit exports leave this store. */
(() => {
  'use strict';
  const format = 'mrtictoctalk.collector-vault';
  const version = 2;
  const maxImportBytes = 16 * 1024 * 1024;
  const invalidBackup = 'Choose a compatible, complete Collector\'s Vault JSON backup.';
  const storageFailure = 'Browser storage is unavailable or full. Your changes were not saved.';
  const conflict = 'The collection changed in another tab. Refresh the collection before trying again.';
  const specificationKeys = ['dial', 'bezel', 'bracelet', 'size', 'metal'];
  const identityFields = Object.freeze({
    maker: 120, product_code: 120, metal: 300, case_material: 300, material: 300,
    dial: 300, dial_color: 300, bezel: 300, bracelet: 300, strap: 300
  });
  const photoKeys = ['photo_id', 'matched_by', 'collection', 'specs', ...Object.keys(identityFields)];
  const watchKeys = ['id', 'brand', 'model', 'reference', 'purchaseDate', 'purchase', 'valuation',
    'estimateDate', 'condition', 'boxPapers', 'warrantyDate', 'lastService', 'nextService',
    'notes', 'services', 'legacyName', 'legacyExpenses', 'catalogue_id', ...photoKeys];

  function object(value, keys) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).some(key => !keys.includes(key))) throw Error(invalidBackup);
  }

  function text(value, field, length, multiline = false) {
    if (value === null || value === undefined) return '';
    if (typeof value !== 'string' || value.length > length ||
        /[<>\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value) ||
        (!multiline && /[\t\r\n]/.test(value)) ||
        /(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|image\/svg\+xml)|\bon(?:click|load|error)\s*=/i.test(value)) {
      throw Error('Use plain text within the allowed length for ' + field + '.');
    }
    return value.trim();
  }

  function date(value, field) {
    if (value === '' || value === null || value === undefined) return '';
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw Error('Enter a valid date for ' + field + '.');
    }
    const parsed = new Date(value + 'T00:00:00.000Z');
    if (!Number.isFinite(parsed.getTime()) || !parsed.toISOString().startsWith(value + 'T')) {
      throw Error('Enter a valid date for ' + field + '.');
    }
    return value;
  }

  function cents(value, field) {
    if (value === undefined || value === null) return null;
    if (!Number.isSafeInteger(value) || value < 0) throw Error('Enter a valid nonnegative amount for ' + field + '.');
    return value;
  }

  function service(value) {
    object(value, ['date', 'cost', 'description', 'nextDate']);
    const entry = {
      date: date(value.date, 'service date'),
      cost: cents(value.cost, 'service cost'),
      description: text(value.description, 'service description', 2000, true),
      nextDate: date(value.nextDate, 'next service date')
    };
    if (!entry.date || entry.cost === null || !entry.description) {
      throw Error('Each service event needs a date, cost and description.');
    }
    return entry;
  }

  function photoFields(value) {
    const result = {};
    for (const [field, limit] of Object.entries(identityFields)) {
      if (value[field] != null) result[field] = text(value[field], field, limit);
    }
    if (value.photo_id != null) {
      if (typeof value.photo_id !== 'string' || !/^[a-z0-9-]{1,128}$/.test(value.photo_id)) throw Error(invalidBackup);
      result.photo_id = value.photo_id;
    }
    if (value.matched_by !== undefined) {
      if (!['catalogue', 'you', 'none'].includes(value.matched_by)) throw Error(invalidBackup);
      result.matched_by = value.matched_by;
    }
    if (value.collection !== undefined) result.collection = text(value.collection, 'collection', 160);
    if (value.specs !== undefined) {
      object(value.specs, specificationKeys);
      result.specs = Object.fromEntries(Object.entries(value.specs)
        .map(([name, item]) => [name, text(item, name, 300)]));
    }
    return result;
  }

  function record(value, allowLegacy, allowIncomplete = false) {
    object(value, watchKeys);
    if (typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value.id)) throw Error(invalidBackup);
    const brand = text(value.brand, 'brand', 120);
    const model = text(value.model, 'model', 160);
    const legacyName = text(value.legacyName, 'earlier watch name', 120);
    if (!allowIncomplete && (!model || (!brand && !(allowLegacy && legacyName && model === legacyName)))) {
      throw Error('Enter a brand and model for each watch.');
    }
    if (value.services !== undefined && !Array.isArray(value.services)) throw Error(invalidBackup);
    return {
      id: value.id, brand, model, reference: text(value.reference, 'reference', 120),
      purchaseDate: date(value.purchaseDate, 'purchase date'), purchase: cents(value.purchase, 'purchase price'),
      valuation: cents(value.valuation, 'personal estimate'), estimateDate: date(value.estimateDate, 'estimate date'),
      condition: text(value.condition, 'condition', 120), boxPapers: text(value.boxPapers, 'box and papers', 120),
      warrantyDate: date(value.warrantyDate, 'warranty expiration'), lastService: date(value.lastService, 'last service date'),
      nextService: date(value.nextService, 'next service date'), notes: text(value.notes, 'notes', 5000, true),
      services: (value.services || []).map(service), legacyName,
      legacyExpenses: cents(value.legacyExpenses, 'earlier expenses') ?? 0, ...photoFields(value),
      ...(value.catalogue_id == null ? {} : { catalogue_id: text(value.catalogue_id, 'catalogue ID', 200) })
    };
  }

  function records(values) {
    if (!Array.isArray(values)) throw Error(invalidBackup);
    const ids = new Set();
    return values.map(value => {
      const watch = record(value, true);
      if (ids.has(watch.id)) throw Error('Each watch in the backup must have a unique identifier.');
      ids.add(watch.id);
      return watch;
    });
  }

  function parseBackup(raw) {
    if (typeof raw !== 'string') throw Error(invalidBackup);
    if (raw.length > maxImportBytes || new Blob([raw]).size > maxImportBytes) {
      throw Error('Choose a JSON backup of 16 MiB or less.');
    }
    let data;
    try { data = JSON.parse(raw); } catch { throw Error(invalidBackup); }
    object(data, ['format', 'version', 'watches']);
    if (data.format !== format || data.version !== version) throw Error(invalidBackup);
    return records(data.watches);
  }

  function toJSON(watches) {
    return JSON.stringify({format, version, watches: records(watches)}, null, 2);
  }

  function csvCell(value) {
    let content = String(value ?? '');
    // Spreadsheet quoting alone does not neutralize a formula. Check compatibility forms as well.
    if (/^(?:\s*[=+@-]|[\t\r\n])/.test(content.normalize('NFKC'))) content = "'" + content;
    return '"' + content.replaceAll('"', '""') + '"';
  }

  function toCSV(watches, validate = records) {
    const dollars = value => value === null ? '' : (value / 100).toFixed(2);
    const rows = [['Watch ID', 'Brand', 'Model', 'Reference', 'Purchase date', 'Purchase price USD',
      'Personal estimate USD', 'Estimate date', 'Condition', 'Box and papers', 'Warranty expiration',
      'Last service date', 'Next service date', 'Service costs USD', 'Service events', 'Earlier expenses USD',
      'Original watch name', 'Personal notes']];
    const checked = validate(watches);
    const withPhotos = checked.some(watch => watch.photo_id || watch.matched_by);
    if (withPhotos) rows[0].push('Photo ID', 'Matched by');
    for (const w of checked) {
      const history = w.services.map(s => [s.date, dollars(s.cost) + ' USD', s.description,
        s.nextDate ? 'Next service ' + s.nextDate : ''].filter(Boolean).join(' | ')).join('\n');
      rows.push([w.id, w.brand, w.model, w.reference, w.purchaseDate, dollars(w.purchase), dollars(w.valuation),
        w.estimateDate, w.condition, w.boxPapers, w.warrantyDate, w.lastService, w.nextService,
        dollars(w.services.reduce((total, s) => total + s.cost, 0)), history,
        dollars(w.legacyExpenses), w.legacyName, w.notes]);
      if (withPhotos) rows.at(-1).push(w.photo_id, w.matched_by);
    }
    return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function newId() {
    const crypto = globalThis.crypto;
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  // An exclusive IndexedDB transaction provides the write gate in browsers without Web Locks.
  // No collection record is written to IndexedDB.
  function locked(name, write) {
    const blockedMessage = 'Browser storage is unavailable. Allow site storage and try again.';
    if (globalThis.navigator?.locks) {
      // Keep validation errors from the write and translate lock acquisition errors.
      let acquired = false;
      const request = async () => navigator.locks.request(name, () => {
        acquired = true;
        return write();
      });
      return request().catch(error => { throw acquired ? error : Error(blockedMessage); });
    }
    return new Promise((resolve, reject) => {
      const unavailable = () => reject(Error(blockedMessage));
      let request;
      try { request = indexedDB.open(name + ':lock', 1); } catch { unavailable(); return; }
      request.onupgradeneeded = () => request.result.createObjectStore('gate');
      let blocked = false;
      request.onerror = unavailable;
      request.onblocked = () => { blocked = true; unavailable(); };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        db.onversionchange = () => db.close();
        let tx;
        try { tx = db.transaction('gate', 'readwrite'); } catch { db.close(); unavailable(); return; }
        tx.oncomplete = () => db.close();
        tx.onabort = () => { db.close(); unavailable(); };
        const guard = tx.objectStore('gate').get('write');
        guard.onsuccess = () => {
          try { resolve(write()); } catch (error) { reject(error); }
        };
      };
    });
  }

  function open(path) {
    const prefix = 'mrtictoctalk:' + path + ':';
    const key = prefix + 'v2';
    const legacyPrefix = prefix + 'v1:';

    function legacyKeys(store) {
      const keys = [];
      for (let i = 0; i < store.length; i++) {
        const name = store.key(i);
        if (name && name.startsWith(legacyPrefix)) keys.push(name);
      }
      return keys.sort();
    }

    function load() {
      let raw;
      let old;
      try {
        const store = globalThis.localStorage;
        raw = store.getItem(key);
        if (raw === null) old = legacyKeys(store).map(name => [name, store.getItem(name)]);
      } catch { throw Error('Browser storage is unavailable. Allow site storage to use the Vault.'); }
      try {
        if (raw !== null) {
          const payload = JSON.parse(raw);
          object(payload, ['version', 'revision', 'watches']);
          if (payload.version !== version || typeof payload.revision !== 'string' || !payload.revision) throw Error();
          return {revision: payload.revision, watches: records(payload.watches)};
        }
        const watches = old.map(([name, value]) => {
          const previous = JSON.parse(value);
          object(previous, ['name', 'purchase', 'expenses', 'valuation']);
          if (!previous.name || previous.purchase == null || previous.expenses == null) throw Error();
          return record({
            id: name.slice(legacyPrefix.length), brand: '', model: previous.name, legacyName: previous.name,
            purchase: previous.purchase, valuation: previous.valuation, legacyExpenses: previous.expenses
          }, true);
        });
        // Include legacy values so a change made in an older tab invalidates an open edit.
        return {revision: 'legacy:' + JSON.stringify(old), watches};
      } catch {
        throw Error('Some saved Vault data could not be read. The original records have been preserved.');
      }
    }

    async function change(expected, apply) {
      return locked(key, () => {
        const current = load();
        if (expected !== current.revision) throw Error(conflict);
        const watches = apply(current.watches);
        const revision = newId();
        let store, oldKeys;
        try {
          store = globalThis.localStorage;
          oldKeys = legacyKeys(store);
          // A single setItem is the commit point, including merge, replace and clear.
          store.setItem(key, JSON.stringify({version, revision, watches}));
        } catch { throw Error(storageFailure); }
        // A cleanup error must not report the committed update as a failed write.
        try {
          for (const oldKey of oldKeys) store.removeItem(oldKey);
        } catch {
          return {revision, watches, warning: 'The update was saved. Older storage entries could not be removed.'};
        }
        return {revision, watches};
      });
    }

    return {
      load,
      ownsKey: name => name === null || name === key || (typeof name === 'string' && name.startsWith(legacyPrefix)),
      save(watch, expected) {
        return change(expected, watches => {
          const next = record({...watch, id: watch.id || newId()}, false);
          if (!watch.id) return [...watches, next];
          if (!watches.some(w => w.id === watch.id)) throw Error(conflict);
          return watches.map(w => w.id === watch.id ? next : w);
        });
      },
      remove(id, expected) {
        return change(expected, watches => {
          if (!watches.some(w => w.id === id)) throw Error(conflict);
          return watches.filter(w => w.id !== id);
        });
      },
      clear: expected => change(expected, () => []),
      import(values, mode, expected) {
        return change(expected, watches => {
          const incoming = records(values);
          if (mode === 'replace') return incoming;
          if (mode !== 'merge') throw Error('Choose merge or replace before importing.');
          const ids = new Set(watches.map(w => w.id));
          return watches.concat(incoming.filter(w => !ids.has(w.id)));
        });
      }
    };
  }

  const api = Object.freeze({open, parseBackup, toJSON, toCSV, maxImportBytes, locked, record, photoFields, photoKeys});
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.VaultStore = api;
})();
