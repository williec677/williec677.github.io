// vault-app-file-version:54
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

// App-side verified nickname corrections and supplemental Rolex nicknames.
// Fixes Coke (16760 original Coke & 16710; never 1675 which is GMT-Master) and adds verified collector nicknames.
const APP_NICKNAME_OVERRIDES = new Map([
  ['coke', {
    nickname: 'Coke',
    maker: 'Rolex',
    family: 'GMT-Master II',
    references: ['16760', '16710'],
    alwaysMatchReferences: ['16760'],
    requireRedBlackBezel: true,
    note: 'Coke applies to 16760 and to 16710 only with a documented black and red bezel.'
  }]
]);

const APP_EXTRA_NICKNAMES = [
  { nickname: 'Batgirl', maker: 'Rolex', family: 'GMT-Master II', references: ['126710BLNR'], braceletIncludes: 'Jubilee' },
  { nickname: 'Bruce Wayne', maker: 'Rolex', family: 'GMT-Master II', references: ['126710GRNR'] },
  { nickname: 'Kermit', maker: 'Rolex', family: 'Submariner', references: ['16610LV'] },
  { nickname: 'Cookie Monster', maker: 'Rolex', family: 'Submariner', references: ['126619LB'] },
  { nickname: 'Smurf', maker: 'Rolex', family: 'Submariner', references: ['116619LB'] },
  { nickname: 'Paul Newman', maker: 'Rolex', family: 'Cosmograph Daytona', references: ['6239', '6241', '6262', '6263', '6264', '6265'] },
  { nickname: 'John Mayer', maker: 'Rolex', family: 'Cosmograph Daytona', references: ['116508', '126508'], dialIncludes: 'green' },
  { nickname: 'Wimbledon', maker: 'Rolex', family: 'Datejust', references: [], dialPrefix: 'Slate',
    note: 'Refers to Datejust slate dial configurations with green-outlined Roman numerals.' },
  { nickname: 'James Cameron', maker: 'Rolex', family: 'Deepsea', references: ['136660', '126660', '116660'], dialIncludes: 'D-blue' },
  { nickname: 'Polar', maker: 'Rolex', family: 'Explorer II', references: ['226570', '216570', '16570'], dialPrefix: 'White' },
  { nickname: 'Fat Lady', maker: 'Rolex', family: 'GMT-Master II', references: ['16760'],
    note: 'Original GMT-Master II 16760 ("Fat Lady" / "Sophia Loren").' },
  { nickname: 'Sophia Loren', maker: 'Rolex', family: 'GMT-Master II', references: ['16760'],
    note: 'Original GMT-Master II 16760 ("Sophia Loren" / "Fat Lady").' }
];

export function normalizeAppNicknames(list) {
  if (!Array.isArray(list) || !list.length) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item.nickname !== 'string') continue;
    const key = item.nickname.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(APP_NICKNAME_OVERRIDES.get(key) ?? item);
  }
  for (const extra of APP_EXTRA_NICKNAMES) {
    const key = extra.nickname.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(extra);
    }
  }
  return out;
}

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
    const normalized = normalizeAppNicknames(list);
    return normalized.map(alias => {
      const bucket = brandBuckets.get(alias.maker) ?? [];
      const watches = [];
      const related = [];
      const hasRefs = Array.isArray(alias.references) && alias.references.length > 0;
      const hasFilter = hasRefs || Boolean(alias.dialPrefix || alias.dialIncludes || alias.braceletIncludes || alias.braceletPrefix);
      if (hasFilter) {
        for (let k = 0; k < bucket.length; k++) {
          const record = records[bucket[k]];
          if (record.collection !== alias.family) continue;
          if (hasRefs && !alias.references.includes(record.reference)) continue;
          if (alias.dialPrefix && !record.dial?.startsWith(alias.dialPrefix)) continue;
          if (alias.dialIncludes && !String(record.dial ?? '').toLowerCase().includes(alias.dialIncludes.toLowerCase())) continue;
          if (alias.braceletIncludes && !String(record.bracelet ?? '').toLowerCase().includes(alias.braceletIncludes.toLowerCase())) continue;
          // nicknames.json expresses the Batgirl Jubilee requirement as braceletPrefix (same rule as watch-search/lookup.js).
          if (alias.braceletPrefix && !String(record.bracelet ?? '').toLowerCase().startsWith(alias.braceletPrefix.toLowerCase())) continue;
          if (alias.requireRedBlackBezel && !alias.alwaysMatchReferences?.includes(record.reference)) {
            const bezelText = (String(record.bezel ?? '') + ' ' + String(record.model ?? '')).toLowerCase();
            if (/\b(blue|pepsi)\b/.test(bezelText)) continue;
            if (!(/\bcoke\b/.test(bezelText) || (/\bred\b/.test(bezelText) && /\bblack\b/.test(bezelText)))) {
              if (record.reference === '16710' && !/\b(black|red|green|brown|grey|gray|white|orange|yellow|purple|pink|silver|gold)\b/.test(bezelText)) {
                related.push(record);
              }
              continue;
            }
          }
          watches.push(record);
        }
      }
      const available = watches.length > 0;
      const note = ['Batman', 'Batgirl'].includes(alias.nickname)
        ? 'Batman: blue and black GMT-Master II 116710BLNR and 126710BLNR on any bracelet. Batgirl: fan nickname for the 126710BLNR on a Jubilee bracelet only.'
        : alias.note;
      const relatedText = related.length
        ? 'Rolex GMT-Master II 16710: related reference. The black and red bezel required for Coke is not documented for this listing. Confirm the bezel before treating it as a Coke.'
        : '';
      const summary = available
        ? alias.nickname + ' (' + alias.maker + ' ' + alias.family + '): ' + watches.length +
          (watches.length === 1 ? ' matching version' : ' matching versions') + ' in the catalogue.' +
          (note ? ' ' + note : '')
        : alias.nickname + ' (' + alias.maker + ' ' + alias.family + ') is not currently listed in the catalogue.';
      const statusText = relatedText ? summary + ' ' + relatedText : summary;
      return { ...alias, note, watches, related, relatedText, available, statusText };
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
      result.related = nickname.related;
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
      result.related = correctedAlias.related;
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
    // search-router.json is preloaded with <link rel="preload" as="fetch" crossorigin>, which uses credentials
    // 'same-origin'. Requesting it with 'omit' would miss that preload and the HTTP cache entry, downloading it twice.
    const credentials = String(url).split('?')[0].endsWith('/' + SEARCH_ROUTER) ? 'same-origin' : 'omit';
    const response = await fetcher(url, { credentials, signal: controller.signal });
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

function parseBrandList(raw, start, end) {
  const list = [];
  let value = 0;
  let has = false;
  for (let i = start; i < end; i++) {
    const code = raw.charCodeAt(i);
    if (code === 46) { // '.'
      list.push(value);
      value = 0;
      has = false;
    } else {
      const digit = code <= 57 ? code - 48 : code >= 97 ? code - 87 : code >= 65 ? code - 55 : NaN;
      value = value * 36 + digit;
      has = true;
    }
  }
  if (has) list.push(value);
  return list;
}
function decodePlainEntries(text) {
  const s = String(text ?? '');
  const entries = [];
  let pos = 0;
  const len = s.length;
  while (pos < len) {
    let comma = s.indexOf(',', pos);
    if (comma === -1) comma = len;
    if (comma > pos) {
      const colon = s.indexOf(':', pos);
      entries.push([s.slice(pos, colon), parseBrandList(s, colon + 1, comma)]);
    }
    pos = comma + 1;
  }
  return entries;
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
  const prefixMap = new Map();
  for (const [prefix, list] of prefixes) {
    for (const b of list) if (!Number.isInteger(b) || b < 0 || b >= brands.length) throw Error('Invalid search router brands');
    prefixMap.set(prefix, list);
  }
  // Lazy-decode token brand lists on query match instead of allocating ~10,000 arrays upfront.
  const tokenKeys = [];
  const tokenRaw = [];
  const tokenParsed = new Map();
  {
    const s = String(router.tokens ?? '');
    const front = router.token_coding === 'front';
    let previous = '';
    let pos = 0;
    const len = s.length;
    while (pos < len) {
      let comma = s.indexOf(',', pos);
      if (comma === -1) comma = len;
      if (comma > pos) {
        const colon = s.indexOf(':', pos);
        let key;
        if (front) {
          const c0 = s.charCodeAt(pos);
          const shared = c0 <= 57 ? c0 - 48 : c0 >= 97 ? c0 - 87 : c0 - 55;
          key = previous.slice(0, shared) + s.slice(pos + 1, colon);
          previous = key;
        } else {
          key = s.slice(pos, colon);
        }
        tokenKeys.push(key);
        tokenRaw.push(s.slice(colon + 1, comma));
      }
      pos = comma + 1;
    }
  }
  const tokenBrandsAt = i => {
    let list = tokenParsed.get(i);
    if (!list) {
      const raw = tokenRaw[i];
      list = parseBrandList(raw, 0, raw.length);
      for (const b of list) if (!Number.isInteger(b) || b < 0 || b >= brands.length) throw Error('Invalid search router brands');
      tokenParsed.set(i, list);
    }
    return list;
  };
  const lowerBound = (list, word) => {
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < word) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const startsIdentity = word => { const i = lowerBound(tokenKeys, word); return i < tokenKeys.length && tokenKeys[i].startsWith(word); };
  const startsReference = word => {
    if (word.length >= L && prefixMap.has(word.slice(0, L))) return true;
    for (const [prefix] of prefixes) if (prefix.startsWith(word) || (word.length >= prefix.length && word.startsWith(prefix))) return true;
    return false;
  };
  const all = () => new Set(brands.map((_, b) => b));
  const prefixBrands = key => {
    const out = new Set();
    if (key.length >= L) {
      const list = prefixMap.get(key.slice(0, L));
      if (list) for (const b of list) out.add(b);
    } else {
      for (const [prefix, list] of prefixes) if (prefix.startsWith(key)) for (const b of list) out.add(b);
    }
    return out;
  };
  const wordBrands = word => {
    const out = new Set();
    const lo = lowerBound(tokenKeys, word);
    for (let i = lo; i < tokenKeys.length && tokenKeys[i].startsWith(word); i++) for (const b of tokenBrandsAt(i)) out.add(b);
    if (/\p{N}/u.test(word)) for (const b of prefixBrands(word)) out.add(b);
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
    if (!selected.length && nicknames.length) {
      const qTerms = words(text);
      const phrase = ' ' + qTerms.join(' ') + ' ';
      const matchedAlias = normalizeAppNicknames(nicknames).find(alias =>
        phrase.includes(' ' + words(alias.nickname).join(' ') + ' ') || qTerms.includes(referenceKey(alias.nickname)));
      if (matchedAlias) {
        const brandIndex = router.brands.findIndex(b => b.name === matchedAlias.maker);
        if (brandIndex >= 0) selected = [brandIndex];
      }
    }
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


export { FIELDS, shardName, isValidId, slugifyRef, prepareColumn, readCol, fetchJson, dataUrl, yieldToBrowser };
