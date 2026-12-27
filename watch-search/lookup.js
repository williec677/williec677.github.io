import MiniSearch from '../assets/vendor/minisearch-7.2.0.mjs';

export const normalize = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
export const referenceKey = value => normalize(value).replace(/[^\p{L}\p{N}]/gu, '');
export const slug = value => normalize(value).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
export const watchCount = count => count + (count === 1 ? ' watch' : ' watches');
// Show the official text as printed; a spaced dash (for example "Steel - yellow gold") is kept, not rewritten as "and".
export const display = value => String(value ?? '');
export const titleOf = record => {
  const model = record.model || record.collection;
  return [normalize(model).startsWith(normalize(record.maker) + ' ') ? model : record.maker + ' ' + model,
    record.reference].join(' ');
};

const numerals = new Map([
  ['one', '1'], ['two', '2'], ['ii', '2'], ['three', '3'], ['iii', '3'], ['four', '4'], ['iv', '4'],
  ['five', '5'], ['six', '6'], ['vi', '6'], ['seven', '7'], ['vii', '7'], ['eight', '8'], ['viii', '8'],
  ['nine', '9'], ['ix', '9'], ['ten', '10']
]);
const digit = /\p{N}/u;
const canonical = word => numerals.get(word) ?? word;
const rawWords = value => normalize(value).match(/[\p{L}\p{N}]+/gu) ?? [];
export const words = value => rawWords(value).map(canonical);
const unique = values => [...new Set(values)];

function identityWords(value) {
  const parts = words(value);
  const terms = [...parts];
  for (let start = 0; start < parts.length; start++) {
    for (let end = start + 2; end <= Math.min(start + 5, parts.length); end++) {
      terms.push(parts.slice(start, end).join(''));
    }
  }
  return terms;
}

function sizeWords(value) {
  return String(value ?? '').split(' x ').filter(Boolean).flatMap(size => [
    size, size + 'mm', ...words(size + ' mm')
  ]);
}
const decimalSize = value => /^\d+\.\d+$/.test(value);
// Words a record carries apart from the bare decimal digits of its decimal case sizes. A decimal size such as "41.2"
// still gives "41" and "mm", but not the bare "2", so a model-number query such as "GMT 2" can be told apart from a
// watch that only matches "2" through its 41.2 mm case.
function nonDecimalWords(record) {
  const sizes = String(record.case_size_mm ?? '').split(' x ').filter(Boolean);
  return new Set([...[record.maker, record.collection, record.model].flatMap(identityWords),
    ...rawWords([record.dial, record.bezel, record.bracelet, record.metal].join(' ')),
    ...sizes.flatMap(size => decimalSize(size) ? [size, size + 'mm', size.split('.')[0], 'mm'] : sizeWords(size))]);
}

export function materialOf(record) {
  const metal = normalize(record.metal);
  const steel = /steel/.test(metal);
  const gold = /gold/.test(metal);
  if (steel && gold) return 'Steel and gold';
  if (steel) return 'Steel';
  if (gold) return 'Gold';
  return metal.includes('platinum') ? 'Platinum' : 'Other';
}

export const stylesOf = (record, styles) => Object.keys(styles).filter(style =>
  styles[style][record.maker]?.includes(record.collection));
export const brandPath = maker => '/watches/' + slug(maker) + '/';
export const familyPath = (maker, family) => brandPath(maker) + slug(family) + '/';

export function families(records) {
  const groups = new Map();
  for (const record of records) {
    const key = JSON.stringify([record.maker, record.collection]);
    const group = groups.get(key) ?? { maker: record.maker, family: record.collection, count: 0 };
    group.count++;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.family.localeCompare(b.family));
}

export function distance(left, right) {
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

function indexFields(rows, termsOf) {
  const engine = new MiniSearch({ fields: ['terms'], tokenize: value => value.split(' '), processTerm: term => term || null });
  engine.addAll(rows.map((row, id) => ({ id, terms: unique(termsOf(row)).join(' ') })));
  return engine;
}

function wordResults(engine, terms) {
  if (!terms.length) return [];
  return engine.search(terms.join(' '), {
    combineWith: 'AND', prefix: term => !digit.test(term), fuzzy: false
  });
}

function documents(rows, termsOf) {
  const engine = indexFields(rows, termsOf);
  return terms => wordResults(engine, terms).map(hit => rows[hit.id]);
}

export const indexArticles = rows => documents(rows, row => words([row.title, row.description, row.category, row.tags].join(' ')));
export const indexMarket = rows => documents(rows, row => [
  ...[row.brand, row.model, row.category, row.reference, row.searchAlias].flatMap(identityWords),
  referenceKey(row.reference)
]);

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

function recordWords(record) {
  return [...[record.maker, record.collection, record.model].flatMap(identityWords),
    // Detail text keeps written numbers as printed ("two-piece", "three-blade"), so they do not answer a model-number query such as "GMT 2".
    ...rawWords([record.dial, record.bezel, record.bracelet, record.metal].join(' ')), ...sizeWords(record.case_size_mm)];
}

export function createLookup(records, aliases = []) {
  const terms = new Map(records.map(record => [record, new Set(recordWords(record))]));
  const plain = new Map(records.map(record => [record, nonDecimalWords(record)]));
  const engine = indexFields(records, record => [...terms.get(record)]);
  const vocabulary = unique([...terms.values()].flatMap(set => [...set])).sort();
  const refTable = new Map(), punctuatedRefs = new Map(), prefixes = new Map(), corrections = new Map();
  const brandCounts = new Map();
  const addKey = (map, key, record) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(record);
  };
  function addCorrection(text) {
    for (const word of rawWords(text)) {
      if (!digit.test(word) && !corrections.has(word)) corrections.set(word, text);
    }
    const joined = referenceKey(text);
    if (!digit.test(joined) && !corrections.has(joined)) corrections.set(joined, text);
  }
  for (const record of records) {
    brandCounts.set(record.maker, (brandCounts.get(record.maker) ?? 0) + 1);
    for (const field of [record.maker, record.collection, record.model]) addCorrection(field);
    const product = referenceKey(record.product_code);
    for (const key of unique([referenceKey(record.reference), product, product.replace(/^m/, '')])) {
      if (!key) continue;
      addKey(refTable, key, record);
      for (let length = 5; length < key.length; length++) addKey(prefixes, key.slice(0, length), record);
    }
    for (const value of [record.reference, record.product_code]) {
      if (value) addKey(punctuatedRefs, normalize(value), record);
    }
  }
  const brands = [...brandCounts].map(([maker, count]) => ({ maker, count })).sort((a, b) => b.count - a.count);
  function cokeStatus(record) {
    if (record.reference === '16760') return 'confirmed';
    if (record.reference !== '16710') return 'excluded';
    const detail = normalize([record.bezel, record.model].join(' '));
    if (/\b(blue|pepsi)\b/.test(detail)) return 'excluded';
    if (/\bcoke\b/.test(detail) || (/\bred\b/.test(detail) && /\bblack\b/.test(detail))) return 'confirmed';
    return /\b(black|red|green|brown|grey|gray|white|orange|yellow|purple|pink|silver|gold)\b/.test(detail)
      ? 'excluded' : 'related';
  }

  const nicknames = aliases.map(alias => {
    addCorrection(alias.nickname);
    const related = [];
    const candidates = records.filter(record => record.maker === alias.maker && record.collection === alias.family &&
      alias.references.includes(record.reference) &&
      (!alias.dialPrefix || normalize(record.dial).startsWith(normalize(alias.dialPrefix))) &&
      (!alias.braceletPrefix || normalize(record.bracelet).startsWith(normalize(alias.braceletPrefix))));
    const watches = alias.nickname !== 'Coke' ? candidates : candidates.filter(record => {
      const status = cokeStatus(record);
      if (status === 'related') related.push(record);
      return status === 'confirmed';
    });
    return { ...alias, watches, related, available: watches.length > 0 };
  });

  function correct(word) {
    const length = Array.from(word).length;
    if (length < 4 || digit.test(word)) return;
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
    // A two-dimension case size can be typed with "x" ("35 x 43", "35x43"); records index each dimension, so read the "x" as a separator.
    const typedDecimal = /\d\.\d/.test(normalize(text));
    const originalTerms = words(String(text ?? '').replace(/(\d)\s*[x×]\s*(?=\d)/gi, (_, digit) => digit + ' '));
    const result = { watches: [], brands: [], models: [], ignored: [], corrections: [], brandOnly: false, terms: originalTerms };
    if (!originalTerms.length) return result;
    const brandOnly = brands.find(({ maker }) => words(maker).join(' ') === originalTerms.join(' '));
    const presentBrands = brands.filter(({ maker }) => words(maker).every(word => originalTerms.includes(word)));
    // A decimal number such as "39.3" is a case-size part, not a reference with the dot removed ("393"),
    // unless the dotted text is itself a printed reference such as NOMOS "701.1".
    // ...and not when the digits without the dot are the start of a longer reference, such as Omega "310.20".
    const decimalSize = piece => /^\d+\.\d+$/.test(piece) && !punctuatedRefs.has(piece) && !prefixes.has(referenceKey(piece));
    const windows = candidateWindows(pieces).filter(({ start, end }) => !pieces.slice(start, end).some(decimalSize));
    const exact = windows.filter(({ raw, key }) => punctuatedRefs.has(raw) || refTable.has(key));
    const refs = exact.length ? exact : windows.filter(({ key }) => prefixes.has(key));

    if (refs.length) {
      const covered = new Set(), scores = new Map();
      for (const { raw, key, start, end } of refs) {
        const positions = Array.from({ length: end - start }, (_, i) => i + start);
        if (positions.some(position => covered.has(position))) continue;
        positions.forEach(position => covered.add(position));
        const rawMatches = punctuatedRefs.get(raw);
        for (const record of refTable.get(key) ?? rawMatches ?? prefixes.get(key)) {
          const score = (rawMatches?.has(record) ? 2 : 0) + Number(presentBrands.some(brand => brand.maker === record.maker));
          scores.set(record, Math.max(scores.get(record) ?? 0, score));
        }
      }
      const rest = pieces.filter((_, i) => !covered.has(i)).flatMap(words);
      const matches = (record, word) => [...terms.get(record)].some(term => digit.test(word) ? term === word : term.startsWith(word));
      const candidates = [...scores.keys()];
      const compatible = candidates.filter(record => rest.every(word => matches(record, word)));
      const collision = new Set(candidates.map(record => record.maker)).size > 1;
      result.watches = (compatible.length && !collision ? compatible : exact.length ? candidates : [])
        .sort((a, b) => scores.get(b) - scores.get(a));
      if (!compatible.length && exact.length) {
        result.ignored = unique(rest.filter(word => !candidates.every(record => matches(record, word))));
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
      result.brands = [brandOnly];
      result.watches = records.filter(record => record.maker === brandOnly.maker);
      result.models = families(result.watches);
      return result;
    }

    let queryTerms = unique(originalTerms);
    const found = wordResults(engine, queryTerms);
    if (!found.length) {
      const replaced = queryTerms.map(word => {
        if (vocabulary.some(term => digit.test(word) ? term === word : term.startsWith(word)) ||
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
      const hits = found.length ? found : wordResults(engine, queryTerms);
      // Without a typed decimal, a Certina watch whose only match for a numeric term is the decimal digit of its case
      // size (such as a 41.2 mm Certina DS-X GMT for "GMT 2") is not a match. Other watches and queries that type a
      // decimal keep main's results.
      const matchesTerm = (set, word) => [...set].some(term => term === word || (!digit.test(word) && term.startsWith(word)));
      const decimalOnly = record => !typedDecimal && record.maker === 'Certina' && queryTerms.some(word => /^\d+$/.test(word) &&
        matchesTerm(terms.get(record), word) && !matchesTerm(plain.get(record), word));
      result.watches = hits.map(hit => records[hit.id]).filter(record => !decimalOnly(record)).sort((a, b) =>
        queryTerms.filter(word => terms.get(b).has(word)).length - queryTerms.filter(word => terms.get(a).has(word)).length);
      result.brands = brands.filter(({ maker }) => queryTerms.some(word =>
        words(maker).some(term => !digit.test(word) && term.startsWith(word))));
      result.brandOnly = result.brands.some(({ maker }) => words(maker).join(' ') === queryTerms.join(' '));
      if (result.brandOnly && result.brands.length === 1) {
        result.watches = result.watches.filter(record => record.maker === result.brands[0].maker);
      }
      result.models = families(result.watches);
    }
    if (!result.watches.length) result.ignored = [];
    return result;
  }
  return { query, brands };
}

export const SOURCE_CLASSIFICATIONS = Object.freeze({
  manufacturer: 'Manufacturer',
  authorized_retailer: 'Authorized retailer',
  cpo: 'Certified Pre-Owned listing',
  historical: 'Historical documentation',
  independent: 'Independent reference source',
  unverified: 'Unverified information'
});

const AUTHORIZED_RETAILERS = new Set([
  'watches-of-switzerland.co.uk', 'watchesofswitzerland.com', 'tourneau.com',
  'bucherer.com', 'mayors.com', 'goldsmiths.co.uk', 'mappinandwebb.com'
]);

const OFFICIAL_MAKER_HOSTS = new Set([
  'alpinawatches.com', 'archimede-watches.com', 'audemarspiguet.com', 'bellross.com', 'breguet.com',
  'breitling.com', 'bremont.com', 'bulova.com', 'cartier.com', 'certina.com', 'chopard.com',
  'christopherward.com', 'circulawatches.com', 'citizenwatch.com', 'davosa.com', 'doxawatches.com',
  'epos.ch', 'favreleuba.com', 'formexwatch.com', 'fortis-swiss.com', 'frederiqueconstant.com',
  'girard-perregaux.com', 'glashuette-original.com', 'glycinewatches.com', 'grand-seiko.com',
  'h-moser.com', 'hamiltonwatch.com', 'hanhart.com', 'herbelin.com', 'junghans.de', 'junkers.de',
  'laco-watches.com', 'longines.com', 'lorierwatches.com', 'luminox.com', 'marathonwatch.com',
  'mauricelacroix.com', 'meistersinger.com', 'midowatches.com', 'mondaine.com', 'movado.com',
  'muehle-glashuette.de', 'nomos-glashuette.com', 'omegawatches.com', 'orientwatchusa.com',
  'oris.ch', 'patek.com', 'piaget.com', 'rado.com', 'raymond-weil.com', 'rolex.com',
  'seikowatches.com', 'serica-watches.com', 'shinola.com', 'squale.ch', 'steinhartwatches.de',
  'sternglas.de', 'swatch.com', 'timex.com', 'tissotwatches.com', 'tudorwatch.com', 'tutima.com',
  'ulysse-nardin.com', 'venezianico.com', 'yema.com'
]);

export function classifySource(record) {
  if (!record || typeof record !== 'object') return SOURCE_CLASSIFICATIONS.unverified;
  if (record.source_type && SOURCE_CLASSIFICATIONS[record.source_type]) return SOURCE_CLASSIFICATIONS[record.source_type];
  const raw = String(record.source_url ?? '').trim();
  if (!raw) return SOURCE_CLASSIFICATIONS.unverified;
  let parsed;
  try { parsed = new URL(raw); } catch { return SOURCE_CLASSIFICATIONS.unverified; }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const full = (parsed.pathname + ' ' + parsed.search).toLowerCase();
  if (AUTHORIZED_RETAILERS.has(host)) {
    if (/certified[-_+\s]?pre|pre[-_+\s]?owned|\bcpo\b/.test(full)) return SOURCE_CLASSIFICATIONS.cpo;
    return SOURCE_CLASSIFICATIONS.authorized_retailer;
  }
  if (/\/(?:press-archive|historical-archive|heritage-archive|museum|archive)\b/.test(full)) {
    return SOURCE_CLASSIFICATIONS.historical;
  }
  if (OFFICIAL_MAKER_HOSTS.has(host)) return SOURCE_CLASSIFICATIONS.manufacturer;
  return SOURCE_CLASSIFICATIONS.independent;
}

export function sourceLinkLabel(record) {
  const kind = classifySource(record);
  if (kind === SOURCE_CLASSIFICATIONS.manufacturer) return 'See it on the ' + record.maker + ' website';
  if (kind === SOURCE_CLASSIFICATIONS.cpo) return 'View Certified Pre-Owned listing';
  if (kind === SOURCE_CLASSIFICATIONS.authorized_retailer) return 'View authorized retailer listing';
  if (kind === SOURCE_CLASSIFICATIONS.historical) return 'View historical documentation';
  if (kind === SOURCE_CLASSIFICATIONS.independent) return 'View independent reference source';
  return 'View source';
}

export function catalogueAttribution(count, brandCount) {
  return 'Our catalogue currently includes ' + Number(count).toLocaleString('en-US') + ' watch versions across ' +
    brandCount + ' brands. Specifications are checked against manufacturer information, authorized retailer listings and documented historical sources where available.';
}

export function nicknameMessage(alias) {
  if (alias.nickname === "Paul Newman" && !alias.references.length) {
    return "Paul Newman requires a verified exotic dial. We don't list that one yet.";
  }
  if (alias.nickname === 'Coke' && (alias.available || alias.related?.length)) {
    const summary = 'Coke applies to Rolex GMT-Master II 16760 and documented black-and-red 16710 configurations. ' +
      watchCount(alias.watches.length) + ' listed in the catalogue.';
    return summary + (alias.related?.length
      ? ' Rolex GMT-Master II 16710: related reference. The Coke nickname applies only to the black-and-red bezel, which is not documented for this listing. Confirm the bezel before treating it as a Coke.'
      : '');
  }
  const refs = Array.isArray(alias.references) ? alias.references : [];
  const subject = refs.length
    ? 'is the fan name for ' + [alias.maker, alias.family, refs.join(' and ')].join(' ')
    : 'is a fan name for an ' + alias.maker + ' ' + alias.family;
  if (alias.available && Array.isArray(alias.watches) && alias.watches.length) {
    return alias.nickname + ' ' + subject + '. ' + watchCount(alias.watches.length) + ' listed in the catalogue.' +
      (alias.note ? ' ' + alias.note : '');
  }
  return alias.nickname + ' ' + subject + ". We don't list that one yet.";
}

export function correctionMessage(label, original) {
  return 'Showing results for ' + label + ". Search for '" + original + "' instead?";
}

export function noMatch(brands) {
  const ordered = [...brands].sort((a, b) => a.count - b.count);
  const names = new Intl.ListFormat('en').format(ordered.map(brand => brand.maker ?? brand.name));
  return "We don't have that watch yet. Right now we list " + names + ", checked against manufacturer information, authorized retailer listings and documented historical sources where available.";
}
