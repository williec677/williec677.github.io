// Collector's Vault fast catalogue search.
//
// The Add tab used to download all 150 brand shards (about 7.1 MB of JSON) and rebuild the lookup engine
// (watch-search/lookup.js createLookup, about 1-2 s on a phone) before the first result could appear.
// This module loads ONE compact file, watch-search/data/search-index.json (added by the catalogue search-index PR),
// builds lightweight indexes from it, and fetches a single brand shard only when a watch is opened or added.
// When search-index.json is not published yet (404) or is invalid, it falls back to the existing full loader.
import { loadIndex, validRecord } from '../watch-search/catalogue.js';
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

function identityWords(value) {  const parts = words(value);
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

// Decodes one compact-index column: a plain array, or a dictionary { d: [...], i: [...] }.
function column(value, count, name) {
  if (Array.isArray(value)) {
    if (value.length !== count) throw Error('Invalid search index column ' + name);
    return value;
  }
  if (value && Array.isArray(value.d) && Array.isArray(value.i) && value.i.length === count &&
      value.i.every(i => Number.isSafeInteger(i) && i >= 0 && i < value.d.length)) {
    return value.i.map(i => value.d[i]);
  }
  throw Error('Invalid search index column ' + name);
}

// Accepts the compact columnar format (PR 2) and a plain array-of-objects format.
// Returns { records, shardOf } where shardOf maps a record id to its brand shard file.
export function decodeSearchIndex(data, index) {
  const shardBrand = new Map();
  for (const brand of index.brands) for (const file of brand.files) shardBrand.set(file, brand.name);
  const rows = [];
  if (Array.isArray(data)) {
    for (const row of data) {
      if (!row || typeof row !== 'object') throw Error('Invalid search index row');
      rows.push({ ...row, maker: row.maker ?? row.brand, shard: row.shard ?? row.file });
    }
  } else if (data && typeof data === 'object' && !Array.isArray(data.records)) {
    if (data.format !== SEARCH_INDEX_FORMAT || data.version !== 1 || !Number.isSafeInteger(data.count) || data.count < 1 ||
        !Array.isArray(data.brands) || !data.columns || typeof data.columns !== 'object') throw Error('Invalid search index');
    const count = data.count;
    const brandColumn = column(data.columns.b, count, 'b');
    const shardColumn = data.columns.f ? column(data.columns.f, count, 'f') : null;
    const fields = Object.fromEntries(FIELDS.filter(name => data.columns[name] !== undefined)
      .map(name => [name, column(data.columns[name], count, name)]));
    if (!fields.id || !fields.reference) throw Error('Invalid search index');
    for (let i = 0; i < count; i++) {
      const brand = data.brands[brandColumn[i]];
      if (!brand || typeof brand.name !== 'string') throw Error('Invalid search index brand');
      const row = { maker: brand.name, shard: shardColumn ? shardColumn[i] : undefined };
      for (const [name, values] of Object.entries(fields)) if (values[i] !== '' && values[i] != null) row[name] = values[i];
      if (typeof data.id_rule === 'string') {
        // Catalogue PR (compact search index) stores 0 when the id is <brand slug>-<reference slug>, else the literal suffix.
        const slug = typeof brand.slug === 'string' ? brand.slug : '';
        const suffix = row.id === 0 || row.id === '0' || row.id === undefined
          ? String(row.reference ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
          : String(row.id);
        row.id = slug + '-' + suffix;
      }
      rows.push(row);
    }
  } else if (data && Array.isArray(data.records)) {
    return decodeSearchIndex(data.records, index);
  } else throw Error('Invalid search index');

  const ids = new Set();
  const shardOf = new Map();
  const records = rows.map(row => {
    if (typeof row.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(row.id) || ids.has(row.id)) throw Error('Invalid search index id');
    ids.add(row.id);
    let shard = row.shard;
    if (shard !== undefined && (!shardName.test(shard) || !shardBrand.has(shard))) throw Error('Invalid search index shard');
    if (shard === undefined) {
      // Without a shard column, the brand's only shard is used; multi-shard brands are resolved on selection.
      const entry = index.brands.find(brand => brand.name === row.maker);
      if (!entry) throw Error('Invalid search index maker');
      shard = entry.files.length === 1 ? entry.files[0] : null;
    }
    if (shard && shardBrand.get(shard) !== row.maker) throw Error('Search index shard does not match its brand');
    shardOf.set(row.id, shard);
    const record = { id: row.id, maker: row.maker, reference: String(row.reference ?? '') };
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
    record.compact = true;
    return record;
  });
  if (records.length !== index.count) throw Error('Search index count does not match the catalogue index');
  return { records, shardOf };
}

// Lookup with the same query rules as watch-search/lookup.js createLookup, built without MiniSearch.
// Word searches scan one prepared text per watch, built once while the catalogue loads.
export function createFastLookup(records, aliases = []) {
  const n = records.length;
  const terms = new Array(n), plain = new Array(n);
  // Word search scans one prepared text per watch instead of building an inverted index up front.
  // texts[i] holds every search term of the watch, space separated (prefix and exact-word checks use ' term').
  // heads[i] holds the first letters of those terms, so a scan can skip watches that cannot match.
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
  let flat, flatAscii;
  function ensureFlat() {
    if (flat) return;
    flat = new Array(n);
    flatAscii = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = records[i];
      const raw = (r.maker + ' ' + (r.collection ?? '') + ' ' + (r.model ?? '') + ' ' +
        (r.dial ?? '') + ' ' + (r.bezel ?? '') + ' ' + (r.bracelet ?? '') + ' ' +
        (r.metal ?? '') + ' ' + (r.case_size_mm ?? '')).toLowerCase();
      flat[i] = raw;
      flatAscii[i] = nonAscii.test(raw) ? 0 : 1;
    }
  }
  function recordMatchesDirect(i, queryTerms, simpleTerms) {
    if (simpleTerms && flatAscii[i]) {
      const raw = flat[i];
      for (let k = 0; k < queryTerms.length; k++) {
        const w = queryTerms[k];
        if (!raw.includes(w)) {
          if (w.length < 4 || !raw.includes(w.slice(0, 3))) return false;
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
  function wordResults(queryTerms) {
    if (!queryTerms.length) return [];
    if (texts) {
      const letters = firstLetters(queryTerms);
      const hits = [];
      for (let i = 0; i < n; i++) {
        if (!letters.every(letter => heads[i].includes(' ' + letter + ' '))) continue;
        if (queryTerms.every(word => hasTerm(i, word))) hits.push(i);
      }
      return hits;
    }
    const simpleTerms = queryTerms.every(w => !nonAscii.test(w) && !numeralValues.has(w));
    if (simpleTerms) ensureFlat();
    const hits = [];
    for (let i = 0; i < n; i++) {
      if (recordMatchesDirect(i, queryTerms, simpleTerms)) hits.push(i);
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

  let vocabulary;
  const refTable = new Map(), punctuatedRefs = new Map(), corrections = new Map();
  // Reference prefixes (length 5 up to the full key) are expanded per first character only when a prefix query needs them,
  // instead of storing every prefix of all 17,564 references up front.
  const refKeys = new Set();
  const prefixBuckets = new Map();
  const prefixes = {
    bucket(prefix) {
      const head = prefix[0];
      let bucket = prefixBuckets.get(head);
      if (!bucket) {
        bucket = new Map();
        for (const key of refKeys) {
          if (key[0] !== head) continue;
          for (let length = 5; length < key.length; length++) {
            const prefix = key.slice(0, length);
            let set = bucket.get(prefix);
            if (!set) bucket.set(prefix, set = new Set());
            for (const i of refTable.get(key)) set.add(i);
          }
        }
        prefixBuckets.set(head, bucket);
      }
      return bucket;
    },
    has(prefix) { return prefix.length >= 5 && this.bucket(prefix).has(prefix); },
    get(prefix) { return this.bucket(prefix).get(prefix); }
  };
  const brandCounts = new Map();
  const addKey = (map, key, i) => {
    let set = map.get(key);
    if (!set) map.set(key, set = new Set());
    set.add(i);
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
    for (const alias of aliases) addCorrection(alias.nickname);
  }
  for (let i = 0; i < n; i++) {
    const record = records[i];
    brandCounts.set(record.maker, (brandCounts.get(record.maker) ?? 0) + 1);
    const ref = record.reference;
    if (ref) {
      const normRef = normalize(ref);
      addKey(punctuatedRefs, normRef, i);
      const refK = nonAscii.test(normRef) ? normRef.replace(/[^\p{L}\p{N}]/gu, '') : normRef.replace(/[^a-z0-9]/g, '');
      if (refK) { addKey(refTable, refK, i); refKeys.add(refK); }
    }
    const pc = record.product_code;
    if (pc) {
      const normPc = normalize(pc);
      addKey(punctuatedRefs, normPc, i);
      const product = nonAscii.test(normPc) ? normPc.replace(/[^\p{L}\p{N}]/gu, '') : normPc.replace(/[^a-z0-9]/g, '');
      if (product) {
        addKey(refTable, product, i); refKeys.add(product);
        const stripped = product.replace(/^m/, '');
        if (stripped && stripped !== product) { addKey(refTable, stripped, i); refKeys.add(stripped); }
      }
    }
  }
  // product_code is not in the compact index. Maker codes that differ from the reference (Omega digits-only codes,
  // Rolex "M...-...." codes) are indexed once their brand shard has been hydrated.
  const brands = [...brandCounts].map(([maker, count]) => ({ maker, count })).sort((a, b) => b.count - a.count);

  const nicknames = aliases.map(alias => {
    const watches = records.filter(record => record.maker === alias.maker && record.collection === alias.family &&
      alias.references.includes(record.reference) && (!alias.dialPrefix || record.dial?.startsWith(alias.dialPrefix)));
    return { ...alias, watches, available: alias.references.length > 0 &&
      alias.references.every(reference => watches.some(record => record.reference === reference)) };
  });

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
    const brandOnly = brands.find(({ maker }) => words(maker).join(' ') === originalTerms.join(' '));
    const presentBrands = brands.filter(({ maker }) => words(maker).every(word => originalTerms.includes(word)));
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
        for (const i of refTable.get(key) ?? rawMatches ?? prefixes.get(key)) {
          const score = (rawMatches?.has(i) ? 2 : 0) + Number(presentBrands.some(brand => brand.maker === records[i].maker));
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
      result.brands = [brandOnly];
      result.watches = records.filter(record => record.maker === brandOnly.maker);
      return result;
    }

    let queryTerms = unique(originalTerms);
    const found = wordResults(queryTerms);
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
        matchesTerm(terms[i], word) && !matchesTerm(plains[i] ??= nonDecimalWords(records[i]), word));
      // Stable sort keeps catalogue order for equal scores, matching the previous engine's tie order only approximately.
      result.watches = hits.filter(i => !decimalOnly(i)).sort((a, b) =>
        queryTerms.filter(word => terms[b].has(word)).length - queryTerms.filter(word => terms[a].has(word)).length || a - b)
        .map(i => records[i]);
      result.brands = brands.filter(({ maker }) => queryTerms.some(word =>
        words(maker).some(term => !digit.test(word) && term.startsWith(word))));
      result.brandOnly = result.brands.some(({ maker }) => words(maker).join(' ') === queryTerms.join(' '));
      if (result.brandOnly && result.brands.length === 1) {
        result.watches = result.watches.filter(record => record.maker === result.brands[0].maker);
      }
    }
    if (!result.watches.length) result.ignored = [];
    return result;
  }

  // Adds maker codes from a hydrated shard so exact maker-code searches keep working after that brand is opened.
  function addProductCodes(fullRecords) {
    const byId = new Map(records.map((record, i) => [record.id, i]));
    for (const full of fullRecords) {
      const i = byId.get(full.id);
      if (i === undefined || !full.product_code || full.product_code === full.reference) continue;
      const product = referenceKey(full.product_code);
      for (const key of unique([product, product.replace(/^m/, '')])) {
        if (!key) continue;
        addKey(refTable, key, i);
        refKeys.add(key);
      }
      prefixBuckets.clear();
      addKey(punctuatedRefs, normalize(full.product_code), i);
    }
  }
  return { query, brands, addProductCodes, buildWords, buildWordsChunked, prepareVocabulary };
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
  const indexPromise = preloaded?.index ?? loadIndex();
  const payloadPromise = (preloaded?.searchIndex ?? fetchJson(dataUrl(SEARCH_INDEX, base), fetcher)).catch(error => {
    // Network failures and timeouts propagate so the app shows Retry; only unreadable content falls back.
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || error instanceof TypeError ||
        /failed/i.test(error?.message ?? '')) throw error;
    return { invalid: true }; // Not JSON (for example a 404 page): treat as not published.
  });
  const [index, payload, resolvedNicknames] = await Promise.all([
    indexPromise,
    payloadPromise,
    nicknamesPromise ?? Promise.resolve(nicknames ?? [])
  ]);
  if (payload.invalid) return null;
  if (payload.missing) return null;
  let decoded;
  try { decoded = decodeSearchIndex(payload.data, index); } catch { return null; }
  const { records, shardOf } = decoded;
  const lookup = createFastLookup(records, resolvedNicknames ?? []);
  const byId = new Map(records.map(record => [record.id, record]));
  const shards = new Map();
  const full = new Map();

  function loadShard(file) {
    if (!shards.has(file)) {
      shards.set(file, fetchJson(dataUrl(file, base), fetcher).then(({ data, missing }) => {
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
    await Promise.all(files.map(loadShard));
    applyFull();
    return records;
  }

  function applyFull() {
    for (const record of records) {
      const complete = full.get(record.id);
      if (complete && record.compact) {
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
    await Promise.all([...files].map(loadShard));
    applyFull();
    return records;
  }

  return { index, records, lookup, compact: true, hydrate, hydrateBrands, hydrateRecords, byId, shardOf };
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
  return { index, records, lookup, compact: false, hydrate, hydrateBrands, hydrateRecords };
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
  const nicknames = await nicknamesPromise;
  return loadFullCatalogueFast({ fetcher, nicknames, fullLoader });
}
