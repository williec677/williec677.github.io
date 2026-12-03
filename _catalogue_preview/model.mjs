import { PROPOSED_PRICE_FRESHNESS_DAYS, PROPOSED_AMBIGUOUS_CHOICE_LIMIT } from './policy.mjs';

export const normalize = value => String(value ?? '').normalize('NFD')
  .replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const compact = value => normalize(value).replaceAll(' ', '');
const digit = char => char >= '0' && char <= '9';
// Identifiers stop only where letters and digits meet, so C1 never reaches C12.
export const identifierPrefix = (value, key) => value.startsWith(key) &&
  (value.length === key.length || digit(value[key.length]) !== digit(key.at(-1)));
const startsAs = (value, key) => /\d/.test(key) ? identifierPrefix(value, key) : value.startsWith(key);
export const hasTerm = (text, term) => /\d/.test(term)
  ? text.split(' ').some(word => identifierPrefix(word, term)) : text.includes(term);
// C 1 and C-1 mean C1.
export const queryWords = query => normalize(query).split(' ').filter(Boolean).reduce((out, word) => {
  if (/^[a-z]{1,2}$/.test(out.at(-1)) && /^\d/.test(word)) out[out.length - 1] += word;
  else out.push(word);
  return out;
}, []);

export function titleFor(record) {
  const name = record.official_name;
  const reference = record.reference_number;
  const base = record.evidence && (name === reference || name.endsWith(' ' + reference))
    ? record.maker + ' ' + name : [record.maker, name, reference].join(' ');
  return record.distinguishing_feature ? base + ', ' + record.distinguishing_feature : base;
}

export const placeholderFor = record => 'Illustration unavailable for ' + titleFor(record);

function distance(left, right) {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 0; i < left.length; i++) {
    const row = [i + 1];
    for (let j = 0; j < right.length; j++) {
      row.push(Math.min(previous[j + 1] + 1, row[j] + 1, previous[j] + Number(left[i] !== right[j])));
    }
    previous = row;
  }
  return previous.at(-1);
}

export function findWatches(index, brand, query, options = {}) {
  const input = queryWords(query).join(' ');
  const brandKey = normalize(brand);
  const makers = [...new Set(index.records.map(record => normalize(record.maker)))];
  const explicit = makers.find(maker => input === maker || input.startsWith(maker + ' '));
  const key = explicit ? input.slice(explicit.length).trim() : input;
  const scope = index.records.filter(record =>
    (!brandKey || normalize(record.maker) === brandKey) &&
    (!explicit || normalize(record.maker) === explicit));
  const finish = (records, mode, alias = null) => ({ records, mode, alias });
  if (!key) return finish(scope.filter(record => !record.reference_only), 'browse');

  const code = scope.filter(record => !record.reference_only && record.maker_product_code && compact(record.maker_product_code) === compact(key));
  if (explicit && code.length === 1) return finish(code, 'exact');

  const alias = index.aliases.find(binding => compact(binding.label) === compact(key));
  if (alias) return finish(scope.filter(record => record.id === alias.configuration_id), 'exact', alias.label);

  const references = scope.filter(record => [record.reference_number, ...(record.search_variants ?? [])]
    .some(value => compact(value) === compact(key)));
  if (references.length) {
    const ambiguousHistory = references.length > 1 && references.every(record => record.historical);
    if (ambiguousHistory && options.ambiguousHistoricalQueries !== 'choices') return finish([], 'ambiguous');
    return finish(references.slice(0, PROPOSED_AMBIGUOUS_CHOICE_LIMIT), references.length > 1 ? 'choices' : 'exact');
  }

  if (code.length) return finish(code.slice(0, PROPOSED_AMBIGUOUS_CHOICE_LIMIT), code.length > 1 ? 'choices' : 'exact');

  const prefixed = /\d/.test(key) ? scope.filter(record => !record.reference_only &&
    [record.reference_number, ...(record.search_variants ?? [])].some(value => identifierPrefix(compact(value), compact(key)))) : [];
  if (prefixed.length) return finish(prefixed, 'browse');
  if (/^(?:[a-z]{1,3} )?\d{3,}(?: ?[a-z0-9]+)*$/.test(key)) return finish([], 'none');

  const terms = key.split(' ');
  const text = record => normalize(titleFor(record));
  const matches = scope.filter(record => !record.reference_only && terms.every(term => hasTerm(text(record), term)));
  if (matches.length) return finish(matches, 'browse');

  if (terms.length !== 1 || key.length <= 4) return finish([], 'none');
  const suggestions = scope.filter(record => !record.reference_only && text(record).split(' ').some(word => distance(key, word) === 1));
  return finish(suggestions.slice(0, 3), suggestions.length ? 'suggestions' : 'none');
}

export const WATCH_MESSAGES = {
  empty: 'Please pick a brand or type a model first.',
  none: 'We could not find that watch yet. Try a shorter name, or the number printed on the watch papers.',
  number: 'We could not find that exact number. Type it all, as on the papers, or pick a suggestion.',
  choices: 'Which one do you mean?',
  model: 'Which model do you mean?',
  reference: 'Which reference do you mean?',
  configuration: 'Which one do you mean?'
};

export const modelLabel = record => (record.family && String(record.family).trim()) || record.official_name;

export function nextSelection(records) {
  const steps = [
    ['model', record => modelLabel(record)],
    ['reference', record => record.reference_number],
    ['configuration', record => record.id]
  ];
  for (const [step, keyFor] of steps) {
    const groups = [];
    const index = new Map();
    for (const record of records) {
      const key = keyFor(record);
      let group = index.get(key);
      if (!group) {
        group = { key, label: step === 'configuration' ? titleFor(record) : key, records: [] };
        index.set(key, group);
        groups.push(group);
      }
      group.records.push(record);
    }
    if (groups.length > 1) {
      groups.sort((a, b) => a.label.localeCompare(b.label, 'en'));
      return { step, groups };
    }
  }
  return {
    step: 'result',
    groups: records.map(record => ({ key: record.id, label: titleFor(record), records: [record] }))
  };
}

export const CHOICE_PAGE_SIZE = 20;
const countText = value => Number(value).toLocaleString('en-US');
export const watchCount = count => 'We found ' + countText(count) + (count === 1 ? ' watch.' : ' watches.');

export function selectionCount(step, watches, groups) {
  if (step === 'result' || !groups) return watchCount(watches);
  const unit = step === 'model' ? (groups === 1 ? 'model' : 'models')
    : step === 'reference' ? (groups === 1 ? 'reference' : 'references')
    : (groups === 1 ? 'version' : 'versions');
  return 'We found ' + countText(watches) + (watches === 1 ? ' watch in ' : ' watches in ')
    + countText(groups) + ' ' + unit + '.';
}
export const nicknameNote = alias => 'Matched your search for ' + alias;

export function searchWatches(index, brand, query, selection, policy) {
  if (!brand && !query.trim()) return { records: [], mode: 'empty' };
  if (selection) {
    const record = index.records.find(candidate => candidate.id === selection.record.id);
    if (record && (!brand || record.maker === brand)) return { records: [record], mode: 'exact', alias: selection.alias };
  }
  const result = findWatches(index, brand, query, policy);
  return result.mode === 'suggestions' || !result.records.length ? { records: [], mode: 'none' } : result;
}

export function suggestWatches(index, brand, query, policy) {
  const key = queryWords(query).join('');
  if (!key) return [];
  const exact = findWatches(index, brand, query, policy);
  const hits = new Map();
  const add = (record, alias = null) => {
    if (record && !hits.has(record.id)) hits.set(record.id, { record, alias });
  };
  if (['exact', 'choices'].includes(exact.mode)) exact.records.forEach(record => add(record, exact.alias));
  const scope = index.records.filter(record => !brand || record.maker === brand);
  for (const binding of index.aliases) {
    if (compact(binding.label).startsWith(key)) add(scope.find(record => record.id === binding.configuration_id), binding.label);
  }
  const later = [];
  for (const record of scope) {
    const fields = record.reference_only ? [record.reference_number]
      : [record.reference_number, record.maker_product_code, record.official_name, titleFor(record)];
    if (fields.some(field => startsAs(compact(field), key))) add(record);
    else if (fields.some(field => compact(field).startsWith(key))) later.push(record);
  }
  if (['browse', 'suggestions'].includes(exact.mode)) exact.records.forEach(record => add(record));
  later.forEach(record => add(record));
  return [...hits.values()].slice(0, 8);
}

export const OPEN_EVIDENCE = 'open database, not yet checked against the maker';
export const MAKER_EVIDENCE = "read from the maker's page on 2026-12-02, not yet human-reviewed";

export function openEntries(maker, { records, evidence, reviewer }) {
  if (![OPEN_EVIDENCE, MAKER_EVIDENCE].includes(evidence) || reviewer !== null) throw new Error('Invalid open database evidence');
  return records.map(([family, official_name, reference_number, aliases]) => {
    const search_variants = aliases.filter(alias => typeof alias === 'string');
    const record = { id: maker + ':' + reference_number, maker, family, official_name, reference_number,
      search_variants, evidence, reviewer };
    return [record, [reference_number, ...search_variants].map(compact), normalize(titleFor(record) + ' ' + family)];
  });
}

// Search needs whole identifiers; typing also offers partial numbers.
export function matchOpen(entries, query, limit = Number.POSITIVE_INFINITY, typing = limit === 8) {
  const words = queryWords(query);
  const key = words.join('');
  if (!key) return { records: [], mode: 'none' };
  const cap = Number.isFinite(limit) ? limit : Number.POSITIVE_INFINITY;
  const exact = [];
  const matches = [];
  const partial = [];
  let total = 0;
  let exactCount = 0;
  let direct = false;
  for (const [record, references, text] of entries) {
    if (references.includes(key)) {
      if (references[0] === key && !direct) { direct = true; exact.length = exactCount = 0; }
      if (direct && references[0] !== key) continue;
      exactCount++;
      if (exact.length < PROPOSED_AMBIGUOUS_CHOICE_LIMIT) exact.push(record);
    } else if (references.some(ref => startsAs(ref, key)) || words.every(word => hasTerm(text, word))) {
      total++;
      if (matches.length < cap) matches.push(record);
    } else if (typing && partial.length < cap &&
      (references.some(ref => ref.startsWith(key)) || words.every(word => text.includes(word)))) {
      partial.push(record);
    }
  }
  const extra = typing ? matches.concat(partial) : [];
  if (exact.length) {
    const records = exact.concat(extra);
    return { records: Number.isFinite(limit) ? records.slice(0, limit) : records,
      mode: exactCount > 1 ? 'choices' : 'exact', total: exactCount };
  }
  const records = typing ? extra.slice(0, cap) : matches;
  return { records, mode: records.length ? 'browse' : 'none', total: typing ? records.length : total };
}

const DAY = 86400000;
function utcDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return NaN;
  const millis = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(millis) && new Date(millis).toISOString().slice(0, 10) === value ? millis / DAY : NaN;
}

export function priceRejection(price, configurationId, asOf, limit = PROPOSED_PRICE_FRESHNESS_DAYS) {
  if (!price || price.status !== 'verified') return 'Awaiting human review';
  if (price.configuration_id !== configurationId) return 'Wrong configuration';
  if (price.market !== 'US' || price.currency !== 'USD') return 'Wrong market or currency';
  if (!['maker_list_price', 'msrp'].includes(price.type) || (price.type === 'msrp' && !price.explicit_msrp)) return 'Unsupported price label';
  if (price.withdrawn) return 'Withdrawn listing';
  if (!Number.isSafeInteger(price.amount_minor) || price.amount_minor < 0 || !price.source_id) return 'Missing amount or source';
  if (!price.us_browser_review || !price.second_review || price.us_browser_review === price.second_review) return 'Missing independent review';
  const age = utcDay(asOf) - utcDay(price.checked_on);
  if (!Number.isFinite(age)) return 'Missing or invalid check date';
  if (age < 0) return 'Future check date';
  if (age > limit) return 'Expired check date';
  return null;
}

export function visiblePrice(price, configurationId, asOf, enabled = false) {
  if (!enabled || priceRejection(price, configurationId, asOf)) return null;
  return {
    amount_minor: price.amount_minor,
    currency: price.currency,
    checked_on: price.checked_on,
    label: price.type === 'msrp' ? 'MSRP' : 'Maker list price'
  };
}
