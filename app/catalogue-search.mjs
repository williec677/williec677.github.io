// Collector's Vault fast catalogue search.
//
// The Add tab used to download all 150 brand shards (about 7.1 MB of JSON) and rebuild the lookup engine
// (watch-search/lookup.js createLookup, about 1-2 s on a phone) before the first result could appear.
// This module loads ONE compact file, watch-search/data/search-index.json (added by the catalogue search-index PR),
// builds lightweight indexes from it, and fetches a single brand shard only when a watch is opened or added.
// When search-index.json is not published yet (404) or is invalid, it falls back to the existing full loader.
const nonAscii = /[^\x00-\x7f]/;
const normalize = value => {
  const s = String(value ?? '');
  return nonAscii.test(s) ? s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase() : s.toLowerCase();
};
const referenceKey = value => {
  const s = normalize(value);
  return nonAscii.test(s) ? s.replace(/[^\p{L}\p{N}]/gu, '') : s.replace(/[^a-z0-9]/g, '');
};

export const SEARCH_INDEX = 'search-index.json';
export const SEARCH_INDEX_FORMAT = 'mrtictoctalk.catalogue-search-index';
const FIELDS = ['id', 'model', 'reference', 'collection', 'dial', 'bezel', 'metal', 'bracelet', 'case_size_mm'];
const shardName = /^([a-z0-9]+(?:-[a-z0-9]+)*)-[1-9]\d*\.json$/;
const numerals = new Map([
  ['one', '1'], ['two', '2'], ['ii', '2'], ['three', '3'], ['iii', '3'], ['four', '4'], ['iv', '4'],
  ['five', '5'], ['six', '6'], ['vi', '6'], ['seven', '7'], ['vii', '7'], ['eight', '8'], ['viii', '8'],
  ['nine', '9'], ['ix', '9'], ['ten', '10']
]);
const digit = /\p{N}/u;
const canonical = word => numerals.get(word) ?? word;
const rawWords = value => {
  const s = normalize(value);
  return (nonAscii.test(s) ? s.match(/[\p{L}\p{N}]+/gu) : s.match(/[a-z0-9]+/g)) ?? [];
};
const words = value => rawWords(value).map(canonical);
const unique = values => [...new Set(values)];

function isValidId(s) {
  if (typeof s !== 'string' || s.length < 3) return false;
  let seenDash = false;
  let prevDash = true;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57)) {
      prevDash = false;
    } else if (c === 45) {
      if (prevDash) return false;
      seenDash = true;
      prevDash = true;
    } else {
      return false;
    }
  }
  return seenDash && !prevDash;
}

function slugifyRef(ref) {
  const s = String(ref ?? '').toLowerCase();
  let out = '';
  let dash = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57)) {
      if (dash && out.length) out += '-';
      out += s[i];
      dash = false;
    } else {
      dash = true;
    }
  }
  return out;
}

function identityWords(value) {
  const parts = words(value);
  const terms = [...parts];
  for (let start = 0; start < parts.length; start++) {
    for (let end = start + 2; end <= Math.min(start + 5, parts.length); end++) terms.push(parts.slice(start, end).join(''));
  }
  return terms;
}
const sizeWords = value => String(value ?? '').split(' x ').filter(Boolean).flatMap(size => [size, size + 'mm', ...words(size + ' mm')]);
const decimalSize = value => /^\d+\.\d+$/.test(value);
const recordWords = record => [...[record.maker, record.collection, record.model].flatMap(identityWords),
  ...rawWords([record.dial, record.bezel, record.bracelet, record.metal].join(' ')), ...sizeWords(record.case_size_mm)];
const nonDecimalWords = record => new Set([...[record.maker, record.collection, record.model].flatMap(identityWords),
  ...rawWords([record.dial, record.bezel, record.bracelet, record.metal].join(' ')),
  ...String(record.case_size_mm ?? '').split(' x ').filter(Boolean)
    .flatMap(size => decimalSize(size) ? [size, size + 'mm', size.split('.')[0], 'mm'] : sizeWords(size))]);

function distance(left, right) {
  const a = Array.from(left), b = Array.from(right);
  const matrix = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  matrix[0] = Array.from({ length: b.length + 1 }, (_, i) => i);
  const lastRow = new Map();
  for (let i = 1; i <= a.length; i++) {
    let lastColumn = 0;
    for (let j = 1; j <= b.length; j++) {
      const previousRow = lastRow.get(b[j - 1]) ?? 0;
      const previousColumn = lastColumn;
      const cost = Number(a[i - 1] !== b[j - 1]);
      if (!cost) lastColumn = j;
      const swap = previousRow && previousColumn
        ? matrix[previousRow - 1][previousColumn - 1] + i - previousRow + j - previousColumn - 1
        : Infinity;
      matrix[i][j] = Math.min(matrix[i - 1][j] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j - 1] + cost, swap);
    }
    lastRow.set(a[i - 1], i);
  }
  return matrix[a.length][b.length];
}

function candidateWindows(pieces) {
  const candidates = [];
  for (let start = 0; start < pieces.length; start++) {
    for (let end = start + 1; end <= Math.min(start + 8, pieces.length); end++) {
      const raw = pieces.slice(start, end).join(' ');
      const key = referenceKey(raw);
      if (key.length >= 3 && digit.test(key)) candidates.push({ raw, key, start, end });
    }
  }
  return candidates.sort((a, b) => b.key.length - a.key.length);
}

// Validates a column descriptor (plain array or dictionary { d, i }) without allocating an expanded copy.
function prepareColumn(value, count, name) {
  if (value === undefined) return null;
  if (Array.isArray(value)) {
    if (value.length !== count) throw Error('Invalid search index column ' + name);
    return { arr: value, d: null, i: null };
  }
  if (value && Array.isArray(value.d) && Array.isArray(value.i) && value.i.length === count) {
    return { arr: null, d: value.d, i: value.i };
  }
  throw Error('Invalid search index column ' + name);
}

function readCol(col, idx) {
  if (!col) return undefined;
  if (col.arr) return col.arr[idx];
  const code = col.i[idx];
  if (typeof code !== 'number' || code < 0 || code >= col.d.length || (code | 0) !== code) {
    throw Error('Invalid search index column');
  }
  return col.d[code];
}

function indexFromSearchPayload(data) {
  if (!data || typeof data !== 'object' || data.format !== SEARCH_INDEX_FORMAT || data.version !== 1 ||
      !Number.isSafeInteger(data.count) || data.count < 1 || !Array.isArray(data.brands) || !Array.isArray(data.shards)) {
    return null;
  }
  const bySlug = new Map();
  for (const file of data.shards) {
    if (typeof file !== 'string') return null;
    const match = shardName.exec(file);
    if (!match) return null;
    const slug = match[1];
    let list = bySlug.get(slug);
    if (!list) bySlug.set(slug, list = []);
    list.push(file);
  }
  const brands = [];
  for (const brand of data.brands) {
    if (!brand || typeof brand.name !== 'string' || typeof brand.slug !== 'string') return null;
    const files = bySlug.get(brand.slug);
    if (!files?.length) return null;
    brands.push({ name: brand.name, files });
  }
  return { count: data.count, brands };
}

// Accepts the compact columnar format (PR 2) and a plain array-of-objects format.
// Returns { records, shardOf } where shardOf maps a record id to its brand shard file.
export function decodeSearchIndex(data, index) {
  const shardBrand = new Map();
  const brandByName = new Map();
  for (const brand of index.brands) {
    brandByName.set(brand.name, brand);
    for (const file of brand.files) shardBrand.set(file, brand.name);
  }

  // Fast single-pass columnar decoder (avoids 17,564 intermediate row objects and 158k Object.entries allocations).
  if (data && typeof data === 'object' && !Array.isArray(data) && !Array.isArray(data.records)) {
    if (data.format !== SEARCH_INDEX_FORMAT || data.version !== 1 || !Number.isSafeInteger(data.count) || data.count < 1 ||
        !Array.isArray(data.brands) || !data.columns || typeof data.columns !== 'object') throw Error('Invalid search index');
    const count = data.count;
    if (count !== index.count) throw Error('Search index count does not match the catalogue index');
    const cols = data.columns;
    const bCol = prepareColumn(cols.b, count, 'b');
    const fCol = prepareColumn(cols.f, count, 'f');
    const idCol = prepareColumn(cols.id, count, 'id');
    const refCol = prepareColumn(cols.reference, count, 'reference');
    if (!idCol || !refCol) throw Error('Invalid search index');
    const modelCol = prepareColumn(cols.model, count, 'model');
    const collCol = prepareColumn(cols.collection, count, 'collection');
    const dialCol = prepareColumn(cols.dial, count, 'dial');
    const bezelCol = prepareColumn(cols.bezel, count, 'bezel');
    const metalCol = prepareColumn(cols.metal, count, 'metal');
    const braceCol = prepareColumn(cols.bracelet, count, 'bracelet');
    const sizeCol = prepareColumn(cols.case_size_mm, count, 'case_size_mm');
    const pcCol = prepareColumn(cols.product_code, count, 'product_code');

    // Pre-validate shard dictionary entries once instead of 17,564 times.
    if (fCol?.d) {
      for (let j = 0; j < fCol.d.length; j++) {
        const s = fCol.d[j];
        if (s !== '' && s != null && (!shardName.test(s) || !shardBrand.has(s))) throw Error('Invalid search index shard');
      }
    }
    // Pre-parse case_size_mm dictionary entries once.
    let parsedSizeDict = null;
    if (sizeCol?.d) {
      parsedSizeDict = sizeCol.d.map(raw => {
        if (raw === undefined || raw === null || raw === '') return undefined;
        const str = String(raw);
        const num = Number(raw);
        return Number.isFinite(num) && str.trim() !== '' && !str.includes('x') ? num : str;
      });
    }

    const useIdRule = typeof data.id_rule === 'string';
    const byId = new Map();
    const shardOf = new Map();
    const records = new Array(count);

    for (let i = 0; i < count; i++) {
      const brand = data.brands[readCol(bCol, i)];
      if (!brand || typeof brand.name !== 'string') throw Error('Invalid search index brand');
      const maker = brand.name;
      const rawRef = readCol(refCol, i);
      const reference = rawRef == null ? '' : String(rawRef);
      const rawId = readCol(idCol, i);
      let id;
      if (useIdRule) {
        const slug = typeof brand.slug === 'string' ? brand.slug : '';
        const suffix = rawId === 0 || rawId === '0' || rawId === undefined || rawId === '' || rawId === null
          ? slugifyRef(reference)
          : String(rawId);
        id = slug + '-' + suffix;
      } else {
        id = rawId;
      }
      if (!isValidId(id) || byId.has(id)) throw Error('Invalid search index id');

      let shard = fCol ? readCol(fCol, i) : undefined;
      if (shard === '' || shard === null) shard = undefined;
      if (shard !== undefined) {
        if (!fCol.d && (!shardName.test(shard) || !shardBrand.has(shard))) throw Error('Invalid search index shard');
        if (shardBrand.get(shard) !== maker) throw Error('Search index shard does not match its brand');
      } else {
        const entry = brandByName.get(maker);
        if (!entry) throw Error('Invalid search index maker');
        shard = entry.files.length === 1 ? entry.files[0] : null;
      }
      shardOf.set(id, shard);

      const record = { id, maker, reference, compact: true };
      const model = readCol(modelCol, i);
      if (typeof model === 'string' && model !== '') record.model = model;
      const coll = readCol(collCol, i);
      if (typeof coll === 'string' && coll !== '') record.collection = coll;
      else record.collection = record.model ?? '';
      const dial = readCol(dialCol, i);
      if (typeof dial === 'string' && dial !== '') record.dial = dial;
      const bezel = readCol(bezelCol, i);
      if (typeof bezel === 'string' && bezel !== '') record.bezel = bezel;
      const metal = readCol(metalCol, i);
      if (typeof metal === 'string' && metal !== '') record.metal = metal;
      const bracelet = readCol(braceCol, i);
      if (typeof bracelet === 'string' && bracelet !== '') record.bracelet = bracelet;
      if (parsedSizeDict) {
        const code = sizeCol.i[i];
        if (typeof code !== 'number' || code < 0 || code >= parsedSizeDict.length || (code | 0) !== code) {
          throw Error('Invalid search index column case_size_mm');
        }
        const sz = parsedSizeDict[code];
        if (sz !== undefined) record.case_size_mm = sz;
      } else if (sizeCol) {
        const rawSz = sizeCol.arr[i];
        if (rawSz !== undefined && rawSz !== null && rawSz !== '') {
          const str = String(rawSz);
          const num = Number(rawSz);
          record.case_size_mm = Number.isFinite(num) && str.trim() !== '' && !str.includes('x') ? num : str;
        }
      }
      const pc = readCol(pcCol, i);
      if (typeof pc === 'string' && pc) record.product_code = pc;
      byId.set(id, record);
      records[i] = record;
    }
    return { records, shardOf, byId };
  }

  // Fallback for plain array-of-objects or { records: [...] } format.
  if (data && typeof data === 'object' && Array.isArray(data.records)) {
    return decodeSearchIndex(data.records, index);
  }
  if (!Array.isArray(data)) throw Error('Invalid search index');
  const ids = new Set();
  const shardOf = new Map();
  const records = data.map(row => {
    if (!row || typeof row !== 'object') throw Error('Invalid search index row');
    const maker = row.maker ?? row.brand;
    const id = row.id;
    if (!isValidId(id) || ids.has(id)) throw Error('Invalid search index id');
    ids.add(id);
    let shard = row.shard ?? row.file;
    if (shard !== undefined && (!shardName.test(shard) || !shardBrand.has(shard))) throw Error('Invalid search index shard');
    if (shard === undefined) {
      const entry = brandByName.get(maker);
      if (!entry) throw Error('Invalid search index maker');
      shard = entry.files.length === 1 ? entry.files[0] : null;
    }
    if (shard && shardBrand.get(shard) !== maker) throw Error('Search index shard does not match its brand');
    shardOf.set(id, shard);
    const record = { id, maker, reference: String(row.reference ?? ''), compact: true };
    for (const name of ['model', 'collection', 'dial', 'bezel', 'metal', 'bracelet']) {
      if (typeof row[name] === 'string' && row[name] !== '') record[name] = row[name];
    }
    if (row.collection === undefined) record.collection = record.model ?? '';
    if (row.case_size_mm !== undefined && row.case_size_mm !== '') {
      const size = Number(row.case_size_mm);
      record.case_size_mm = Number.isFinite(size) && String(row.case_size_mm).trim() !== '' && !String(row.case_size_mm).includes('x')
        ? size : String(row.case_size_mm);
    }
    if (typeof row.product_code === 'string' && row.product_code) record.product_code = row.product_code;
    return record;
  });
  if (records.length !== index.count) throw Error('Search index count does not match the catalogue index');
  return { records, shardOf };
}

// Lookup with the same query rules as watch-search/lookup.js createLookup, built without MiniSearch.
// Word searches scan one prepared text per watch, built once while the catalogue loads.
export function createFastLookup(records, aliases = []) {
  const n = records.length;
  const terms = new Array(n);
  let texts = null, heads = null, plains = null;
  const firstLetters = queryTerms => unique(queryTerms.map(word => word[0]));
  function buildWords() {
    if (texts) return;
    texts = new Array(n);
    heads = new Array(n);
    plains = new Array(n);
    for (let i = 0; i < n; i++) {
      const list = recordWords(records[i]);
      terms[i] = new Set(list);
      texts[i] = ' ' + list.join(' ') + ' ';
      let h = ' ';
      for (let j = 0; j < list.length; j++) {
        const c = list[j][0];
        if (!h.includes(' ' + c + ' ')) h += c + ' ';
      }
      heads[i] = h;
    }
  }
  async function buildWordsChunked() {
    if (texts) return;
    texts = new Array(n);
    heads = new Array(n);
    plains = new Array(n);
    for (let i = 0; i < n; i++) {
      const list = recordWords(records[i]);
      terms[i] = new Set(list);
      texts[i] = ' ' + list.join(' ') + ' ';
      let h = ' ';
      for (let j = 0; j < list.length; j++) {
        const c = list[j][0];
        if (!h.includes(' ' + c + ' ')) h += c + ' ';
      }
      heads[i] = h;
      if (i % 2500 === 2499) await yieldToBrowser();
    }
  }
  const hasTerm = (i, word) => digit.test(word) ? texts[i].includes(' ' + word + ' ') : texts[i].includes(' ' + word);
  const numeralValues = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
  let flat;
  function ensureFlat() {
    if (flat) return;
    flat = new Array(n);
    for (let i = 0; i < n; i++) {
      const r = records[i];
      const raw = r.maker + ' ' + (r.collection ?? '') + ' ' + (r.model ?? '') + ' ' +
        (r.dial ?? '') + ' ' + (r.bezel ?? '') + ' ' + (r.bracelet ?? '') + ' ' +
        (r.metal ?? '') + ' ' + (r.case_size_mm ?? '');
      flat[i] = nonAscii.test(raw) ? normalize(raw) : raw.toLowerCase();
    }
  }
  let flatCompact;
  function recordMatchesDirect(i, queryTerms, simpleTerms, allowJoined = false) {
    if (simpleTerms) {
      const raw = flat[i];
      for (let k = 0; k < queryTerms.length; k++) {
        const w = queryTerms[k];
        if (!raw.includes(w)) {
          if (!allowJoined || w.length < 5) return false;
          flatCompact ??= new Array(n);
          const comp = flatCompact[i] ??= raw.replace(/[^a-z0-9]+/g, '');
          if (!comp.includes(w)) return false;
        }
      }
    }
    const list = recordWords(records[i]);
    const text = ' ' + list.join(' ') + ' ';
    for (let k = 0; k < queryTerms.length; k++) {
      const w = queryTerms[k];
      if (digit.test(w) ? !text.includes(' ' + w + ' ') : !text.includes(' ' + w)) return false;
    }
    terms[i] ??= new Set(list);
    return true;
  }
  function wordResults(queryTerms, pool = null) {
    if (!queryTerms.length) return [];
    if (texts) {
      const letters = firstLetters(queryTerms);
      const hits = [];
      if (pool) {
        for (let p = 0; p < pool.length; p++) {
          const i = pool[p];
          if (!letters.every(letter => heads[i].includes(' ' + letter + ' '))) continue;
          if (queryTerms.every(word => hasTerm(i, word))) hits.push(i);
        }
      } else {
        for (let i = 0; i < n; i++) {
          if (!letters.every(letter => heads[i].includes(' ' + letter + ' '))) continue;
          if (queryTerms.every(word => hasTerm(i, word))) hits.push(i);
        }
      }
      return hits;
    }
    const simpleTerms = queryTerms.every(w => !nonAscii.test(w) && !numeralValues.has(w));
    const hits = [];
    if (pool) {
      for (let p = 0; p < pool.length; p++) {
        const i = pool[p];
        if (simpleTerms) {
          const r = records[i];
          const raw = flat ? flat[i] : (r.maker + ' ' + (r.collection ?? '') + ' ' + (r.model ?? '') + ' ' +
            (r.dial ?? '') + ' ' + (r.bezel ?? '') + ' ' + (r.bracelet ?? '') + ' ' +
            (r.metal ?? '') + ' ' + (r.case_size_mm ?? '')).toLowerCase();
          if (!nonAscii.test(raw)) {
            let ok = true;
            for (let k = 0; k < queryTerms.length; k++) {
              const w = queryTerms[k];
              if (!raw.includes(w) && (w.length < 4 || !raw.includes(w.slice(0, 3)))) { ok = false; break; }
            }
            if (!ok) continue;
          }
        }
        const list = recordWords(records[i]);
        const text = ' ' + list.join(' ') + ' ';
        let match = true;
        for (let k = 0; k < queryTerms.length; k++) {
          const w = queryTerms[k];
          if (digit.test(w) ? !text.includes(' ' + w + ' ') : !text.includes(' ' + w)) { match = false; break; }
        }
        if (match) { terms[i] ??= new Set(list); hits.push(i); }
      }
      return hits;
    }
    if (simpleTerms) ensureFlat();
    for (let i = 0; i < n; i++) {
      if (recordMatchesDirect(i, queryTerms, simpleTerms, false)) hits.push(i);
    }
    if (!hits.length && simpleTerms && queryTerms.some(w => w.length >= 5)) {
      for (let i = 0; i < n; i++) {
        if (recordMatchesDirect(i, queryTerms, simpleTerms, true)) hits.push(i);
      }
    }
    return hits;
  }
  let vocabularyTerms = null, vocabularyPrefixes = null;
  function prepareVocabulary() {
    buildWords();
    if (vocabularyTerms) return;
    vocabularyTerms = new Set();
    vocabularyPrefixes = new Set();
    for (let i = 0; i < n; i++) {
      for (const term of terms[i]) {
        if (vocabularyTerms.has(term)) continue;
        vocabularyTerms.add(term);
        if (digit.test(term)) continue;
        for (let length = 1; length <= term.length; length++) vocabularyPrefixes.add(term.slice(0, length));
      }
    }
  }
  const vocabularyHas = word => {
    prepareVocabulary();
    return digit.test(word) ? vocabularyTerms.has(word) : vocabularyPrefixes.has(word);
  };

  const refTable = new Map(), punctuatedRefs = new Map(), corrections = new Map();
  // Reference prefixes (length 5 up to the full key) are expanded per first character only when a prefix query needs them,
  // instead of storing every prefix of all 17,564 references up front.
  const prefixBuckets = new Map();
  const iterKey = val => val === undefined ? [] : typeof val === 'number' ? [val] : val;
  const hasKeyVal = (val, i) => typeof val === 'number' ? val === i : Boolean(val?.includes(i));
  const prefixes = {
    bucket(prefix) {
      const head = prefix[0];
      let bucket = prefixBuckets.get(head);
      if (!bucket) {
        bucket = new Map();
        for (const [key, val] of refTable) {
          if (key[0] !== head) continue;
          for (let length = 5; length < key.length; length++) {
            const p = key.slice(0, length);
            let set = bucket.get(p);
            if (!set) bucket.set(p, set = new Set());
            if (typeof val === 'number') set.add(val);
            else for (let k = 0; k < val.length; k++) set.add(val[k]);
          }
        }
        prefixBuckets.set(head, bucket);
      }
      return bucket;
    },
    has(prefix) { return prefix.length >= 5 && this.bucket(prefix).has(prefix); },
    get(prefix) { return this.bucket(prefix).get(prefix); }
  };
  const brandBuckets = new Map();
  const addKey = (map, key, i) => {
    const cur = map.get(key);
    if (cur === undefined) map.set(key, i);
    else if (typeof cur === 'number') { if (cur !== i) map.set(key, [cur, i]); }
    else if (!cur.includes(i)) cur.push(i);
  };
  function addCorrection(text) {
    for (const word of rawWords(text)) if (!digit.test(word) && !corrections.has(word)) corrections.set(word, text);
    const joined = referenceKey(text);
    if (!digit.test(joined) && !corrections.has(joined)) corrections.set(joined, text);
  }
  // Spelling-correction vocabulary is only needed for queries with no match, so build it on first use.
  let correctionsBuilt = false;
  function buildCorrections() {
    if (correctionsBuilt) return;
    correctionsBuilt = true;
    for (const record of records) for (const field of [record.maker, record.collection, record.model]) addCorrection(field);
    for (const alias of aliasList) addCorrection(alias.nickname);
  }
  for (let i = 0; i < n; i++) {
    const record = records[i];
    let bucket = brandBuckets.get(record.maker);
    if (!bucket) brandBuckets.set(record.maker, bucket = []);
    bucket.push(i);
    const ref = record.reference;
    if (ref) {
      const normRef = normalize(ref);
      addKey(punctuatedRefs, normRef, i);
      const refK = nonAscii.test(normRef) ? normRef.replace(/[^\p{L}\p{N}]/gu, '') : normRef.replace(/[^a-z0-9]/g, '');
      if (refK) { addKey(refTable, refK, i); }
    }
    const pc = record.product_code;
    if (pc) {
      const normPc = normalize(pc);
      addKey(punctuatedRefs, normPc, i);
      const product = nonAscii.test(normPc) ? normPc.replace(/[^\p{L}\p{N}]/gu, '') : normPc.replace(/[^a-z0-9]/g, '');
      if (product) {
        addKey(refTable, product, i);
        const stripped = product.replace(/^m/, '');
        if (stripped && stripped !== product) { addKey(refTable, stripped, i); }
      }
    }
  }
  // product_code is not in the compact index. Maker codes that differ from the reference (Omega digits-only codes,
  // Rolex "M...-...." codes) are indexed once their brand shard has been hydrated.
  const brands = [...brandBuckets].map(([maker, list]) => ({ maker, count: list.length, words: words(maker) }))
    .sort((a, b) => b.count - a.count);

  // Kept mutable so nicknames that arrive after the compact index can be attached without rebuilding the lookup.
  let nicknames = [];
  let aliasList = aliases;
  function buildNicknames(list) {
    return list.map(alias => {
    const bucket = brandBuckets.get(alias.maker) ?? [];
    const watches = [];
    for (let k = 0; k < bucket.length; k++) {
      const record = records[bucket[k]];
      if (record.collection === alias.family && alias.references.includes(record.reference) &&
          (!alias.dialPrefix || record.dial?.startsWith(alias.dialPrefix))) {
        watches.push(record);
      }
    }
    return { ...alias, watches, available: alias.references.length > 0 &&
      alias.references.every(reference => watches.some(record => record.reference === reference)) };
    });
  }
  nicknames = buildNicknames(aliasList);

  // Attaches nicknames loaded after the lookup was created. Returns true when aliases were applied.
  function setNicknames(list) {
    if (!Array.isArray(list) || !list.length) return false;
    aliasList = list;
    nicknames = buildNicknames(list);
    if (correctionsBuilt) for (const alias of list) addCorrection(alias.nickname);
    return true;
  }

  function correct(word) {
    const length = Array.from(word).length;
    if (length < 4 || digit.test(word)) return;
    buildCorrections();
    let best = length >= 9 ? 2 : 1;
    let match;
    for (const candidate of corrections.keys()) {
      if (candidate[0] !== word[0] || Math.abs(candidate.length - length) > best) continue;
      const edits = distance(word, candidate);
      if (edits <= best && (!match || edits < best || (edits === best && candidate < match))) {
        best = edits;
        match = candidate;
      }
    }
    if (match) return { original: word, term: canonical(match), label: corrections.get(match) };
  }

  function query(text, { autocorrect = true } = {}) {
    const pieces = normalize(text).trim().split(/\s+/).filter(Boolean);
    const typedDecimal = /\d\.\d/.test(normalize(text));
    const originalTerms = words(String(text ?? '').replace(/(\d)\s*[x×]\s*(?=\d)/gi, (_, d) => d + ' '));
    const result = { watches: [], brands: [], models: [], ignored: [], corrections: [], brandOnly: false, terms: originalTerms };
    if (!originalTerms.length) return result;
    const joinedOriginal = originalTerms.join(' ');
    const brandOnly = brands.find(b => b.words.join(' ') === joinedOriginal);
    const presentBrands = brands.filter(b => b.words.every(word => originalTerms.includes(word)));
    const decimalSizePiece = piece => /^\d+\.\d+$/.test(piece) && !punctuatedRefs.has(piece) && !prefixes.has(referenceKey(piece));
    const windows = candidateWindows(pieces).filter(({ start, end }) => !pieces.slice(start, end).some(decimalSizePiece));
    const exact = windows.filter(({ raw, key }) => punctuatedRefs.has(raw) || refTable.has(key));
    const refs = exact.length ? exact : windows.filter(({ key }) => prefixes.has(key));

    if (refs.length) {
      const covered = new Set(), scores = new Map();
      for (const { raw, key, start, end } of refs) {
        const positions = Array.from({ length: end - start }, (_, i) => i + start);
        if (positions.some(position => covered.has(position))) continue;
        positions.forEach(position => covered.add(position));
        const rawMatches = punctuatedRefs.get(raw);
        const refHits = refTable.get(key);
        const list = refHits !== undefined ? iterKey(refHits) : rawMatches !== undefined ? iterKey(rawMatches) : prefixes.get(key);
        for (const i of list) {
          const score = (hasKeyVal(rawMatches, i) ? 2 : 0) + Number(presentBrands.some(brand => brand.maker === records[i].maker));
          scores.set(i, Math.max(scores.get(i) ?? 0, score));
        }
      }
      const rest = pieces.filter((_, i) => !covered.has(i)).flatMap(words);
      const matches = (i, word) => { buildWords(); return [...terms[i]].some(term => digit.test(word) ? term === word : term.startsWith(word)); };
      const candidates = [...scores.keys()];
      const compatible = candidates.filter(i => rest.every(word => matches(i, word)));
      const collision = new Set(candidates.map(i => records[i].maker)).size > 1;
      result.watches = (compatible.length && !collision ? compatible : exact.length ? candidates : [])
        .sort((a, b) => scores.get(b) - scores.get(a)).map(i => records[i]);
      if (!compatible.length && exact.length) {
        result.ignored = unique(rest.filter(word => !candidates.every(i => matches(i, word))));
      }
      result.groupByBrand = collision;
      result.terms = [refs[0].key, ...rest];
      return result;
    }

    function aliasFor(queryTerms) {
      const phrase = ' ' + queryTerms.join(' ') + ' ';
      return nicknames.find(alias => phrase.includes(' ' + words(alias.nickname).join(' ') + ' ') ||
        queryTerms.includes(referenceKey(alias.nickname)));
    }
    const nickname = aliasFor(originalTerms);
    if (nickname && !originalTerms.some(word => digit.test(word))) {
      result.nickname = nickname;
      result.watches = nickname.available ? nickname.watches : [];
      return result;
    }
    if (brandOnly) {
      result.brandOnly = true;
      result.brands = [{ maker: brandOnly.maker, count: brandOnly.count }];
      result.watches = (brandBuckets.get(brandOnly.maker) ?? []).map(i => records[i]);
      return result;
    }

    let queryTerms = unique(originalTerms);
    // Narrow to the single brand bucket when a known brand appears in the query (e.g. "Omega Speedmaster"),
    // falling back to the full scan if the brand word matched a non-brand field (e.g. a dial or nickname).
    let brandPool = null;
    if (presentBrands.length === 1) {
      const targetWords = presentBrands[0].words;
      const related = brands.filter(b => b.words.some(w => targetWords.includes(w)));
      if (related.length === 1) brandPool = brandBuckets.get(related[0].maker);
      else brandPool = related.flatMap(b => brandBuckets.get(b.maker));
    }
    let found = brandPool ? wordResults(queryTerms, brandPool) : wordResults(queryTerms);
    if (brandPool && !found.length) found = wordResults(queryTerms);
    if (!found.length) {
      const replaced = queryTerms.map(word => {
        if (vocabularyHas(word) ||
          nicknames.some(alias => words(alias.nickname).some(term => term.startsWith(word)))) return word;
        const correction = autocorrect && correct(word);
        if (correction) {
          result.corrections.push(correction);
          return correction.term;
        }
        if (!digit.test(word)) result.ignored.push(word);
        return digit.test(word) ? word : null;
      });
      queryTerms = replaced.filter(Boolean);
    }
    result.terms = queryTerms;
    const correctedAlias = aliasFor(queryTerms);
    if (correctedAlias && !queryTerms.some(word => digit.test(word))) {
      result.nickname = correctedAlias;
      result.watches = correctedAlias.available ? correctedAlias.watches : [];
    } else {
      const hits = found.length ? found : wordResults(queryTerms);
      const matchesTerm = (set, word) => [...set].some(term => term === word || (!digit.test(word) && term.startsWith(word)));
      const decimalOnly = i => !typedDecimal && records[i].maker === 'Certina' && queryTerms.some(word => /^\d+$/.test(word) &&
        matchesTerm(terms[i], word) && !matchesTerm((plains ??= new Array(n))[i] ??= nonDecimalWords(records[i]), word));
      // Stable sort keeps catalogue order for equal scores, matching the previous engine's tie order only approximately.
      result.watches = hits.filter(i => !decimalOnly(i)).sort((a, b) =>
        queryTerms.filter(word => terms[b].has(word)).length - queryTerms.filter(word => terms[a].has(word)).length || a - b)
        .map(i => records[i]);
      result.brands = brands.filter(b => queryTerms.some(word =>
        b.words.some(term => !digit.test(word) && term.startsWith(word)))).map(({ maker, count }) => ({ maker, count }));
      result.brandOnly = result.brands.some(({ maker }) => words(maker).join(' ') === queryTerms.join(' '));
      if (result.brandOnly && result.brands.length === 1) {
        result.watches = result.watches.filter(record => record.maker === result.brands[0].maker);
      }
    }
    if (!result.watches.length) result.ignored = [];
    return result;
  }

  // Adds maker codes from a hydrated shard so exact maker-code searches keep working after that brand is opened.
  let idToIndex = null;
  function addProductCodes(fullRecords) {
    if (!idToIndex) {
      idToIndex = new Map();
      for (let i = 0; i < n; i++) idToIndex.set(records[i].id, i);
    }
    let added = false;
    for (const full of fullRecords) {
      const i = idToIndex.get(full.id);
      if (i === undefined || !full.product_code || full.product_code === full.reference) continue;
      const product = referenceKey(full.product_code);
      for (const key of unique([product, product.replace(/^m/, '')])) {
        if (!key) continue;
        addKey(refTable, key, i);
        added = true;
      }
      addKey(punctuatedRefs, normalize(full.product_code), i);
    }
    if (added) prefixBuckets.clear();
  }
  return { query, brands: brands.map(({ maker, count }) => ({ maker, count })), addProductCodes, buildWords, buildWordsChunked, prepareVocabulary, ensureFlat, setNicknames };
}

async function fetchJson(url, fetcher, timeout = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetcher(url, { credentials: 'omit', signal: controller.signal });
    if (response.status === 404) return { missing: true };
    if (!response.ok) throw Error('Catalogue request failed (' + response.status + ')');
    return { data: await response.json() };
  } finally {
    clearTimeout(timer);
  }
}

const dataUrl = (file, base) => new URL('../watch-search/data/' + file, base).href;
const yieldToBrowser = () => new Promise(resolve => setTimeout(resolve, 0));

// Loads the compact search index first. Resolves to a catalogue object shaped like searchCatalogue()'s result,
// or null when the compact index is unavailable so the caller can use the full loader.
export async function loadCompactCatalogue({ base = import.meta.url, fetcher = (...args) => fetch(...args), nicknames, nicknamesPromise, preloaded } = {}) {
  const payloadPromise = (preloaded?.searchIndex ?? fetchJson(dataUrl(SEARCH_INDEX, base), fetcher)).catch(error => {
    // Network failures and timeouts propagate so the app shows Retry; only unreadable content falls back.
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || error instanceof TypeError ||
        /failed/i.test(error?.message ?? '')) throw error;
    return { invalid: true }; // Not JSON (for example a 404 page): treat as not published.
  });
  // nicknames.json is small but can stall on a slow CDN. Never wait for it: use nicknames that are already
  // available synchronously, otherwise start with none and attach them when nicknamesPromise settles.
  const payload = await payloadPromise;
  const resolvedNicknames = Array.isArray(nicknames) ? nicknames : [];
  const lateNicknames = nicknamesPromise && !Array.isArray(nicknames) ? Promise.resolve(nicknamesPromise) : null;
  if (payload.invalid || payload.missing) return null;
  let index = preloaded?.index ? await preloaded.index : indexFromSearchPayload(payload.data);
  if (!index) {
    const { loadIndex } = await import('../watch-search/catalogue.js');
    index = await loadIndex();
  }
  let decoded;
  try { decoded = decodeSearchIndex(payload.data, index); } catch { return null; }
  const { records, shardOf } = decoded;
  // Compact search-index brands only carry a name and slug. Brand progress meters need each brand's count.
  const brandCounts = new Map();
  for (const record of records) brandCounts.set(record.maker, (brandCounts.get(record.maker) || 0) + 1);
  for (const brand of index.brands) brand.count = brandCounts.get(brand.name) || 0;
  const lookup = createFastLookup(records, resolvedNicknames ?? []);
  const byId = decoded.byId ?? new Map(records.map(record => [record.id, record]));
  Object.defineProperty(records, '__byId', { value: byId, configurable: true });
  const shards = new Map();
  const full = new Map();
  let catalogueModPromise;
  const getValidRecord = () => (catalogueModPromise ??= import('../watch-search/catalogue.js')).then(m => m.validRecord);

  function loadShard(file) {
    if (!shards.has(file)) {
      shards.set(file, Promise.all([fetchJson(dataUrl(file, base), fetcher), getValidRecord()]).then(([{ data, missing }, validRecord]) => {
        const brand = index.brands.find(entry => entry.files.includes(file));
        if (missing || !Array.isArray(data) || !brand || !data.every(record => validRecord(record, brand.name))) {
          throw Error('Catalogue details could not be loaded');
        }
        for (const record of data) full.set(record.id, record);
        lookup.addProductCodes(data);
        return data;
      }).catch(error => { shards.delete(file); throw error; }));
    }
    return shards.get(file);
  }

  // Full verified record for a compact search result, from its single brand shard (cached in memory).
  async function hydrate(record) {
    if (!record?.compact) return record;
    if (full.has(record.id)) return full.get(record.id);
    const shard = shardOf.get(record.id);
    const entry = index.brands.find(brand => brand.name === record.maker);
    const files = shard ? [shard] : entry?.files ?? [];
    for (const file of files) {
      await loadShard(file);
      if (full.has(record.id)) return full.get(record.id);
    }
    throw Error('Catalogue details could not be loaded');
  }

  // Replaces compact records in place with full records for the given brands (used for saved collection watches).
  async function hydrateBrands(makers) {
    const wanted = new Set(makers);
    const files = index.brands.filter(brand => wanted.has(brand.name)).flatMap(brand => brand.files);
    const loaded = await Promise.all(files.map(loadShard));
    for (const shard of loaded) applyFull(shard);
    return records;
  }

  function applyFull(shardRecords) {
    if (shardRecords) {
      for (const complete of shardRecords) {
        const record = byId.get(complete.id);
        if (record && record.compact) {
          for (const key of Object.keys(record)) if (!(key in complete)) delete record[key];
          Object.assign(record, complete);
        }
      }
      return;
    }
    for (const [id, complete] of full) {
      const record = byId.get(id);
      if (record && record.compact) {
        for (const key of Object.keys(record)) if (!(key in complete)) delete record[key];
        Object.assign(record, complete);
      }
    }
  }

  // Loads only the shard files that contain the given records (one file per shard, cached in memory).
  async function hydrateRecords(list) {
    const files = new Set();
    for (const record of list) {
      if (!record?.compact || full.has(record.id)) continue;
      const shard = shardOf.get(record.id);
      if (shard) files.add(shard);
      else for (const file of index.brands.find(brand => brand.name === record.maker)?.files ?? []) files.add(file);
    }
    const loaded = await Promise.all([...files].map(loadShard));
    for (const shard of loaded) applyFull(shard);
    if (!loaded.length) {
      for (const item of list) {
        const complete = full.get(item.id);
        const record = byId.get(item.id);
        if (complete && record && record.compact) {
          for (const key of Object.keys(record)) if (!(key in complete)) delete record[key];
          Object.assign(record, complete);
        }
      }
    }
    return records;
  }

  const nicknamesReady = attachLateNicknames(lookup, lateNicknames);
  return { index, records, lookup, compact: true, hydrate, hydrateBrands, hydrateRecords, byId, shardOf, nicknamesReady };
}

// Resolves with the late nickname list once it has been attached to the lookup (or [] when none arrived).
function attachLateNicknames(lookup, lateNicknames) {
  if (!lateNicknames) return Promise.resolve([]);
  return lateNicknames.then(list => {
    if (!Array.isArray(list) || !list.length) return [];
    lookup.setNicknames(list);
    return list;
  }, () => []);
}


// Fallback when search-index.json is not published: the existing full loader (all brand shards), indexed with the
// same fast lookup so the lookup rebuild stall is still avoided. records already carry product_code here.
export async function loadFullCatalogueFast({ fetcher = (...args) => fetch(...args), nicknames = [], fullLoader } = {}) {
  const { loadCatalogue } = await import('../watch-search/catalogue.js');
  const { index, records } = await (fullLoader ?? loadCatalogue)();
  await yieldToBrowser();
  const lookup = createFastLookup(records, nicknames);
  await lookup.buildWordsChunked();
  const hydrate = async record => record;
  const hydrateBrands = async () => records;
  const hydrateRecords = async () => records;
  return { index, records, lookup, compact: false, hydrate, hydrateBrands, hydrateRecords, nicknamesReady: Promise.resolve([]) };
}

// Loads nicknames (small, optional) and then the compact index, falling back to the full catalogue.
export async function loadSearchCatalogue({ base = import.meta.url, fetcher = (...args) => fetch(...args), fullLoader, preloaded } = {}) {
  const nicknamesPromise = preloaded?.nicknames ?? Promise.resolve().then(async () => {
    try {
      const response = await fetcher(new URL('../watch-search/lookup/nicknames.json', base).href, { credentials: 'omit' });
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data)) return data;
      }
    } catch { /* Nicknames are optional; search still works without them. */ }
    return [];
  });
  const compact = await loadCompactCatalogue({ base, fetcher, nicknamesPromise, preloaded });
  if (compact) return compact;
  // The full fallback also starts without waiting for nicknames; they attach when they arrive.
  const full = await loadFullCatalogueFast({ fetcher, nicknames: [], fullLoader });
  full.nicknamesReady = attachLateNicknames(full.lookup, nicknamesPromise);
  return full;
}

// Split search index for a fast cold first search on a phone.
//
// watch-search/data/search-router.json (about 26 KB gzip) maps reference prefixes and model, brand and nickname
// words to brand shards. watch-search/data/search-shards/<brand-slug>.json holds one brand in the same columnar
// layout as search-index.json. A cold query that routes to a few brands can be answered from the router plus those
// shards instead of waiting for the full 252 KB gzip search-index.json. The routing and decoding rules below match
// the catalogue split index builder; nothing from the catalogue build tools is imported at runtime.
export const SEARCH_ROUTER = 'search-router.json';
export const SEARCH_ROUTER_FORMAT = 'mrtictoctalk.catalogue-search-router';
export const SEARCH_SHARD_FORMAT = 'mrtictoctalk.catalogue-search-shard';
export const SEARCH_SHARD_DIR = 'search-shards';
// Use shards only while the router plus the routed shards stay well under the full index transfer.
export const SPLIT_MAX_SHARDS = 6;
const splitSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function decodeFrontCodedEntries(text) {
  const entries = [];
  let previous = '';
  for (const item of String(text ?? '').split(',').filter(Boolean)) {
    const colon = item.indexOf(':');
    const shared = parseInt(item[0], 36);
    const key = previous.slice(0, shared) + item.slice(1, colon);
    previous = key;
    entries.push([key, item.slice(colon + 1).split('.').map(code => parseInt(code, 36))]);
  }
  return entries;
}
function decodePlainEntries(text) {
  return String(text ?? '').split(',').filter(Boolean).map(item => {
    const colon = item.indexOf(':');
    return [item.slice(0, colon), item.slice(colon + 1).split('.').map(code => parseInt(code, 36))];
  });
}
function decodeFrontCodedList(list) {
  const out = [];
  let previous = '';
  for (const item of list) {
    const shared = parseInt(item[0], 36);
    previous = previous.slice(0, shared) + item.slice(1);
    out.push(previous);
  }
  return out;
}

// Returns { route, brands } or throws when the router is not the published format.
export function createSearchRouter(router) {
  if (!router || typeof router !== 'object' || router.format !== SEARCH_ROUTER_FORMAT || router.version !== 1 ||
      !Array.isArray(router.brands) || !router.brands.length || !Number.isSafeInteger(router.prefix_length) ||
      router.prefix_length < 1 || typeof router.prefixes !== 'string' || typeof router.tokens !== 'string') {
    throw Error('Invalid search router');
  }
  const brands = router.brands;
  for (const brand of brands) {
    if (!brand || typeof brand.name !== 'string' || typeof brand.slug !== 'string' || !splitSlug.test(brand.slug) ||
        brand.shard !== SEARCH_SHARD_DIR + '/' + brand.slug + '.json') throw Error('Invalid search router brand');
  }
  const L = router.prefix_length;
  const prefixes = decodePlainEntries(router.prefixes);
  const tokens = router.token_coding === 'front' ? decodeFrontCodedEntries(router.tokens) : decodePlainEntries(router.tokens);
  const valid = list => list.every(b => Number.isInteger(b) && b >= 0 && b < brands.length);
  if (!prefixes.every(([, list]) => valid(list)) || !tokens.every(([, list]) => valid(list))) throw Error('Invalid search router brands');
  const details = [];
  {
    let previous = '';
    for (const item of String(router.detail_words ?? '').split(' ').filter(Boolean)) {
      previous = previous.slice(0, parseInt(item[0], 36)) + item.slice(1);
      details.push(previous);
    }
    details.sort();
  }
  const lowerBound = (list, word) => {
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < word) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const startsDetail = word => { const i = lowerBound(details, word); return i < details.length && details[i].startsWith(word); };
  const startsIdentity = word => { const i = lowerBound(tokenKeys, word); return i < tokenKeys.length && tokenKeys[i].startsWith(word); };
  const startsReference = word => {
    for (const [prefix] of prefixes) if (prefix.startsWith(word) || (word.length >= prefix.length && word.startsWith(prefix))) return true;
    return false;
  };
  const tokenKeys = tokens.map(([key]) => key);
  const all = () => new Set(brands.map((_, b) => b));
  const prefixBrands = key => {
    const out = new Set();
    if (key.length >= L) {
      const head = key.slice(0, L);
      for (const [prefix, list] of prefixes) if (prefix === head) for (const b of list) out.add(b);
    } else {
      for (const [prefix, list] of prefixes) if (prefix.startsWith(key)) for (const b of list) out.add(b);
    }
    return out;
  };
  const wordBrands = word => {
    const out = new Set();
    if (/\p{N}/u.test(word)) {
      let start = 0, end = tokenKeys.length;
      while (start < end) { const mid = (start + end) >> 1; if (tokenKeys[mid] < word) start = mid + 1; else end = mid; }
      for (let i = start; i < tokenKeys.length && tokenKeys[i].startsWith(word); i++) for (const b of tokens[i][1]) out.add(b);
      for (const b of prefixBrands(word)) out.add(b);
      return out;
    }
    let lo = 0, hi = tokenKeys.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tokenKeys[mid] < word) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < tokenKeys.length && tokenKeys[i].startsWith(word); i++) for (const b of tokens[i][1]) out.add(b);
    return out;
  };
  // Brand indexes whose shards can contain results for the query. Conservative: never drops a brand that matches.
  function route(query) {
    const text = normalize(query);
    const list = rawWords(query);
    if (!list.length) return all();
    if (/\d\.\d/.test(text) && (referenceKey(text).length < 5 || /\d\s*[x×]\s*\d/.test(text))) return all();
    if (list.length === 1 && /^\d{1,4}$/.test(list[0])) return all();
    const pieces = text.trim().split(/\s+/).filter(Boolean);
    const windows = new Set();
    for (let start = 0; start < pieces.length; start++) {
      for (let end = start + 1; end <= Math.min(start + 8, pieces.length); end++) {
        const key = referenceKey(pieces.slice(start, end).join(' '));
        if (key.length >= 3 && /\p{N}/u.test(key) && (end === start + 1 || /^\p{N}/u.test(key))) windows.add(key);
      }
    }
    const referenceBrands = new Set();
    for (const key of windows) for (const b of prefixBrands(key)) referenceBrands.add(b);
    if (!referenceBrands.size && list.some(word => !startsIdentity(word) && !startsReference(word))) return all();
    let intersection = all();
    for (const word of list) {
      const selected = wordBrands(word);
      if (!selected.size) continue;
      intersection = new Set([...intersection].filter(b => selected.has(b)));
    }
    for (const b of referenceBrands) intersection.add(b);
    return intersection.size ? intersection : all();
  }
  return { route, brands };
}

// Decodes one brand shard into compact records shaped exactly like decodeSearchIndex() records.
export function decodeSearchShard(shard, brand) {
  if (!shard || typeof shard !== 'object' || shard.format !== SEARCH_SHARD_FORMAT || shard.version !== 1 ||
      !Number.isSafeInteger(shard.count) || shard.count < 1 || !shard.brand || shard.brand.slug !== brand.slug ||
      shard.brand.name !== brand.name || !shard.columns || typeof shard.columns !== 'object' || !Array.isArray(shard.shards)) {
    throw Error('Invalid search shard');
  }
  const files = shard.shards;
  if (!files.length || files.some(file => typeof file !== 'string' || !shardName.test(file) || shardName.exec(file)[1] !== brand.slug)) {
    throw Error('Invalid search shard files');
  }
  const count = shard.count;
  const cols = {};
  for (const [name, value] of Object.entries(shard.columns)) {
    cols[name] = value && !Array.isArray(value) && Array.isArray(value.q) ? decodeFrontCodedList(value.q) : value;
  }
  const column = (name, required = false) => {
    const value = cols[name];
    if (value === undefined) {
      if (required) throw Error('Invalid search shard column ' + name);
      return null;
    }
    return prepareColumn(value, count, name);
  };
  const idCol = column('id', true), refCol = column('reference', true), fCol = column('f');
  const modelCol = column('model'), collCol = column('collection'), dialCol = column('dial'), bezelCol = column('bezel');
  const metalCol = column('metal'), braceCol = column('bracelet'), sizeCol = column('case_size_mm');
  const useIdRule = typeof shard.id_rule === 'string';
  const records = new Array(count);
  const shardOf = new Map();
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    const reference = String(readCol(refCol, i) ?? '');
    const rawId = readCol(idCol, i);
    const suffix = rawId === 0 || rawId === '0' || rawId === undefined || rawId === '' || rawId === null ? slugifyRef(reference) : String(rawId);
    const id = useIdRule ? brand.slug + '-' + suffix : rawId;
    if (!isValidId(id) || seen.has(id)) throw Error('Invalid search shard id');
    seen.add(id);
    let file = fCol ? readCol(fCol, i) : undefined;
    if (file === '' || file === null) file = undefined;
    if (file !== undefined) {
      if (!files.includes(file)) throw Error('Invalid search shard file');
    } else file = files.length === 1 ? files[0] : null;
    shardOf.set(id, file);
    const record = { id, maker: brand.name, reference, compact: true };
    const model = readCol(modelCol, i);
    if (typeof model === 'string' && model !== '') record.model = model;
    const coll = readCol(collCol, i);
    if (typeof coll === 'string' && coll !== '') record.collection = coll;
    else record.collection = record.model ?? '';
    for (const [name, col] of [['dial', dialCol], ['bezel', bezelCol], ['metal', metalCol], ['bracelet', braceCol]]) {
      const value = readCol(col, i);
      if (typeof value === 'string' && value !== '') record[name] = value;
    }
    if (sizeCol) {
      const raw = readCol(sizeCol, i);
      if (raw !== undefined && raw !== null && raw !== '') {
        const number = Number(raw);
        record.case_size_mm = Number.isFinite(number) && String(raw).trim() !== '' && !String(raw).includes('x') ? number : String(raw);
      }
    }
    records[i] = record;
  }
  return { records, shardOf, files };
}

// Loads the router and brand shards on demand for public Find a Watch queries only.
// search(text) resolves to { match, view, shards } when the routed shards answer the query with at least one match,
// or { fallback: reason } when the caller should use the full search-index.json instead.
export function createSplitSearch({ base = import.meta.url, fetcher = (...args) => fetch(...args), nicknamesPromise,
  maxShards = SPLIT_MAX_SHARDS } = {}) {
  let routerPromise = null;
  let routerFailed = false;
  const shards = new Map();
  const lookups = new Map();
  let nicknames = [];
  let nicknamesSettled = false;
  const lateNicknames = nicknamesPromise ? Promise.resolve(nicknamesPromise) : null;
  if (lateNicknames) {
    lateNicknames.then(list => {
      nicknamesSettled = true;
      if (!Array.isArray(list) || !list.length) return;
      nicknames = list;
      for (const entry of lookups.values()) entry.lookup.setNicknames(list);
    }, () => { nicknamesSettled = true; });
  } else nicknamesSettled = true;

  function preloadRouter() {
    if (!routerPromise) {
      routerPromise = fetchJson(dataUrl(SEARCH_ROUTER, base), fetcher).then(({ data, missing }) => {
        if (missing) throw Error('Search router not published');
        return createSearchRouter(data);
      }).catch(error => { routerFailed = true; throw error; });
      routerPromise.catch(() => {});
    }
    return routerPromise;
  }

  function loadShard(router, b) {
    const brand = router.brands[b];
    if (!shards.has(b)) {
      shards.set(b, fetchJson(dataUrl(brand.shard, base), fetcher).then(({ data, missing }) => {
        if (missing) throw Error('Search shard not published');
        const decoded = decodeSearchShard(data, brand);
        if (Number.isSafeInteger(brand.count) && decoded.records.length !== brand.count) throw Error('Search shard count mismatch');
        return decoded;
      }).catch(error => { shards.delete(b); throw error; }));
    }
    return shards.get(b);
  }

  function lookupFor(selected, decoded) {
    const key = selected.join('.');
    let entry = lookups.get(key);
    if (!entry) {
      const records = decoded.flatMap(item => item.records);
      const shardOf = new Map();
      for (const item of decoded) for (const [id, file] of item.shardOf) shardOf.set(id, file);
      const lookup = createFastLookup(records, nicknames);
      const byId = new Map(records.map(record => [record.id, record]));
      entry = { records, shardOf, lookup, byId, files: new Map(decoded.map((item, i) => [selected[i], item.files])) };
      lookups.set(key, entry);
    }
    return entry;
  }

  // Catalogue-shaped view over the loaded shards, so result rows, hydration and preview work before the full index loads.
  function viewFor(router, selected, entry) {
    const brands = router.brands.map((brand, b) => ({ name: brand.name, slug: brand.slug, count: brand.count, files: entry.files.get(b) ?? [] }));
    const index = { brands, count: router.count ?? brands.reduce((sum, brand) => sum + (brand.count || 0), 0) };
    const full = new Map();
    const detail = new Map();
    let validRecordPromise;
    const getValidRecord = () => (validRecordPromise ??= import('../watch-search/catalogue.js')).then(m => m.validRecord);
    function loadDetail(file) {
      if (!detail.has(file)) {
        detail.set(file, Promise.all([fetchJson(dataUrl(file, base), fetcher), getValidRecord()]).then(([{ data, missing }, validRecord]) => {
          const brand = brands.find(item => item.files.includes(file));
          if (missing || !Array.isArray(data) || !brand || !data.every(record => validRecord(record, brand.name))) {
            throw Error('Catalogue details could not be loaded');
          }
          for (const record of data) full.set(record.id, record);
          entry.lookup.addProductCodes(data);
          return data;
        }).catch(error => { detail.delete(file); throw error; }));
      }
      return detail.get(file);
    }
    async function hydrate(record) {
      if (!record?.compact) return record;
      if (full.has(record.id)) return full.get(record.id);
      const shard = entry.shardOf.get(record.id);
      const files = shard ? [shard] : brands.find(brand => brand.name === record.maker)?.files ?? [];
      for (const file of files) {
        await loadDetail(file);
        if (full.has(record.id)) return full.get(record.id);
      }
      throw Error('Catalogue details could not be loaded');
    }
    async function hydrateRecords(list) {
      const files = new Set();
      for (const record of list) {
        if (!record?.compact || full.has(record.id)) continue;
        const shard = entry.shardOf.get(record.id);
        if (shard) files.add(shard);
      }
      await Promise.all([...files].map(loadDetail));
      for (const [id, complete] of full) {
        const record = entry.byId.get(id);
        if (record && record.compact) {
          for (const key of Object.keys(record)) if (!(key in complete)) delete record[key];
          Object.assign(record, complete);
        }
      }
      return entry.records;
    }
    return { index, records: entry.records, lookup: entry.lookup, compact: true, split: true, hydrate, hydrateRecords,
      hydrateBrands: async () => entry.records, byId: entry.byId, shardOf: entry.shardOf };
  }

  async function search(text) {
    let router;
    try { router = await preloadRouter(); } catch { return { fallback: 'router' }; }
    let selected;
    try { selected = [...router.route(text)].sort((a, b) => a - b); } catch { return { fallback: 'route' }; }
    if (!selected.length || selected.length >= router.brands.length || selected.length > maxShards) {
      return { fallback: 'too-many-shards', shards: selected.length };
    }
    let decoded;
    try { decoded = await Promise.all(selected.map(b => loadShard(router, b))); } catch { return { fallback: 'shard' }; }
    try {
      const entry = lookupFor(selected, decoded);
      const match = entry.lookup.query(text);
      // Zero shard matches can be a routing gap (for example a pasted dial description), so confirm with the full index.
      if (!match.watches.length) return { fallback: 'zero-results', shards: selected.length };
      return { match, view: viewFor(router, selected, entry), shards: selected.map(b => router.brands[b].slug) };
    } catch { return { fallback: 'decode' }; }
  }

  return { preloadRouter, search, routerFailed: () => routerFailed, nicknamesSettled: () => nicknamesSettled };
}
