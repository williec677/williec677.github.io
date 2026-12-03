// Offline audit of every searchable identity. It reads the same inputs as the preview and
// changes nothing: questionable records are reported, never removed or marked verified.
import { readFile } from 'node:fs/promises';
import { identityDirectory } from './maker-identities.mjs';
import { MAKER_EVIDENCE, OPEN_EVIDENCE, normalize, identifierPrefix } from './model.mjs';

const compact = value => normalize(value).replaceAll(' ', '');
const PLACEHOLDER = /^(?:|n a|na|none|null|unknown|tbd|tba|ref|reference|various|other|misc|x+|0+)$/;
const REFERENCE_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} .\-\/()+#&*_]*$/u;
export const SEED_LABEL = 'Phase One seed (unreviewed)';
const STOP = new Set(['the', 'and', 'of', 'de', 'la', 'le', 'du', 'des', 'a', 'for', 'by', 'mens', 'ladies', 'watch']);

export const CHECKS = Object.freeze({
  duplicate_id: 'Two records share one stable ID',
  duplicate_code: 'Same brand and same reference once punctuation is ignored',
  alias_collision: "An alias or alternate format equals another record's reference",
  missing_name: 'Missing model name',
  missing_reference: 'Missing reference',
  missing_family: 'Missing model family (search groups it under its name)',
  missing_source: 'Maker-read record without a maker source address and date',
  invalid_evidence: 'Evidence label or reviewer is not an allowed unreviewed value',
  placeholder_reference: 'Reference is a placeholder',
  invalid_reference_characters: 'Reference contains unexpected characters or spacing',
  reference_length: 'Reference is shorter than 2 or longer than 40 characters',
  reference_is_year: 'Reference is only a four digit year',
  family_not_in_name: 'Model name shares no word with its model family',
  family_is_brand: 'Model family is only the brand name',
  name_in_several_families: 'The same model name is grouped under more than one model family',
  other_brand_in_name: 'Model name contains another brand name',
  redundant_alias: 'Alias repeats the record reference or another alias',
  prefix_neighbour: 'Reference continues another reference with more digits (kept apart by exact matching)'
});
// Informational checks describe the data shape and are not questionable on their own.
export const INFORMATIONAL = new Set(['missing_family', 'prefix_neighbour', 'redundant_alias', 'family_not_in_name']);

export async function loadInputs(base = new URL('./', import.meta.url)) {
  const json = async path => JSON.parse(await readFile(new URL(path, base), 'utf8'));
  const { seed, project } = await import(new URL('compile.mjs', base));
  const csv = await readFile(new URL('open_database/maker_identities.csv', base), 'utf8');
  return { seed, project, openDatabase: await json('open_database/catalogue.json'),
    makerDatabase: await json('maker_identities.json'), makerCsv: csv };
}

function csvRows(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(item => item.some(Boolean));
}

export function validateDatabase({ seed, project, openDatabase, makerDatabase, makerCsv }) {
  const directory = identityDirectory(openDatabase, makerDatabase, seed);
  const brandNames = directory.map(([name]) => name);
  const records = [];
  for (const [maker, items] of directory) {
    for (const { row, evidence } of items) {
      const [family, official_name, reference_number, aliases] = row;
      records.push({ id: maker + ':' + reference_number, maker, family, official_name, reference_number,
        aliases: aliases.filter(alias => typeof alias === 'string'), evidence, reviewer: null, origin: 'open' });
    }
  }
  const { index } = project(seed);
  for (const record of index.records) {
    records.push({ id: record.id, maker: record.maker, family: record.family ?? '', official_name: record.official_name,
      reference_number: record.reference_number, aliases: record.search_variants ?? [], evidence: SEED_LABEL,
      reviewer: null, origin: 'seed' });
  }

  const [header, ...rows] = csvRows(makerCsv);
  const at = name => header.indexOf(name);
  const makerSources = new Map();
  for (const row of rows) {
    makerSources.set(normalize(row[at('brand')]) + ':' + compact(row[at('reference')]),
      { url: row[at('source_url')], date: row[at('date_checked')] });
  }

  const issues = [];
  const flag = (record, check, detail = '') => issues.push({ check, record, detail });
  const ids = new Map();
  const codes = new Map();
  const otherBrands = brandNames.filter(name => normalize(name).length >= 4)
    .map(name => [name, normalize(name)]);
  for (const record of records) {
    const prior = ids.get(record.id);
    if (prior) flag(record, 'duplicate_id', 'also ' + prior.reference_number);
    else ids.set(record.id, record);
    const reference = record.reference_number ?? '';
    const code = normalize(record.maker) + ':' + compact(reference);
    // Seed configurations of one reference, such as Oyster and Jubilee bracelets, are not duplicates.
    const first = codes.get(code);
    if (!first) codes.set(code, record);
    else if (!(first.origin === 'seed' && record.origin === 'seed')) flag(record, 'duplicate_code', 'same as ' + first.reference_number);
    if (!String(record.official_name ?? '').trim()) flag(record, 'missing_name');
    if (!reference.trim()) flag(record, 'missing_reference');
    if (!String(record.family ?? '').trim() && record.origin !== 'seed') flag(record, 'missing_family');
    if (record.origin === 'open' && (![OPEN_EVIDENCE, MAKER_EVIDENCE].includes(record.evidence) || record.reviewer !== null)) {
      flag(record, 'invalid_evidence', record.evidence);
    }
    if (record.evidence === MAKER_EVIDENCE) {
      const variants = [reference, ...record.aliases];
      const source = variants.map(value => makerSources.get(normalize(record.maker) + ':' + compact(value))).find(Boolean);
      if (!source || !/^https:\/\//.test(source.url) || !/^\d{4}-\d{2}-\d{2}$/.test(source.date)) flag(record, 'missing_source');
    }
    if (reference.trim()) {
      if (PLACEHOLDER.test(normalize(reference))) flag(record, 'placeholder_reference', reference);
      else if (!REFERENCE_CHARS.test(reference) || reference !== reference.trim() || /\s{2,}/.test(reference)) {
        flag(record, 'invalid_reference_characters', JSON.stringify(reference));
      }
      if (compact(reference).length < 2 || reference.length > 40) flag(record, 'reference_length', reference);
      if (/^(?:18|19|20)\d\d$/.test(reference.trim())) flag(record, 'reference_is_year', reference);
    }
    const family = normalize(record.family);
    const name = normalize(record.official_name);
    if (family) {
      const words = family.split(' ').filter(word => !STOP.has(word));
      const nameWords = new Set(name.split(' '));
      if (family === normalize(record.maker)) flag(record, 'family_is_brand', record.family);
      else if (words.length && !words.some(word => nameWords.has(word) || name.includes(word))) {
        flag(record, 'family_not_in_name', record.family + ' / ' + record.official_name);
      }
    }
    const own = normalize(record.maker);
    const padded = ' ' + name + ' ';
    const found = otherBrands.find(([other, key]) => key !== own && !own.includes(key) && !key.includes(own) &&
      padded.includes(' ' + key + ' '));
    if (found) flag(record, 'other_brand_in_name', found[0] + ' in ' + record.official_name);
    const seen = new Set([compact(reference)]);
    for (const alias of record.aliases) {
      if (seen.has(compact(alias))) flag(record, 'redundant_alias', alias);
      seen.add(compact(alias));
    }
  }
  const byBrand = new Map();
  for (const record of records) {
    const key = normalize(record.maker);
    if (!byBrand.has(key)) byBrand.set(key, []);
    byBrand.get(key).push(record);
  }
  for (const group of byBrand.values()) {
    const refs = new Map(group.map(record => [compact(record.reference_number), record]));
    for (const record of group) {
      for (const alias of record.aliases) {
        const other = refs.get(compact(alias));
        if (other && other !== record) flag(record, 'alias_collision', alias + ' is the reference of ' + other.id);
      }
    }
    const families = new Map();
    for (const record of group) {
      if (!normalize(record.family)) continue;
      const name = normalize(record.official_name);
      if (!families.has(name)) families.set(name, new Map());
      families.get(name).set(normalize(record.family), record.family);
    }
    for (const record of group) {
      const seen = families.get(normalize(record.official_name));
      if (normalize(record.family) && seen?.size > 1) {
        flag(record, 'name_in_several_families', record.official_name + ' in ' + [...seen.values()].sort().join(', '));
      }
    }
    const sorted = [...refs.keys()].filter(Boolean).sort();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length && sorted[j].startsWith(sorted[i]); j++) {
        if (!identifierPrefix(sorted[j], sorted[i])) {
          flag(refs.get(sorted[j]), 'prefix_neighbour', sorted[i] + ' vs ' + sorted[j]);
          break;
        }
      }
    }
  }
  const counts = Object.fromEntries(Object.keys(CHECKS).map(check => [check, 0]));
  for (const issue of issues) counts[issue.check]++;
  const questionable = issues.filter(issue => !INFORMATIONAL.has(issue.check))
    .sort((a, b) => a.record.maker.localeCompare(b.record.maker, 'en') || a.record.id.localeCompare(b.record.id, 'en') ||
      a.check.localeCompare(b.check));
  const questionableIds = new Set(questionable.map(issue => issue.record.id + '\u0000' + issue.record.maker));
  return {
    total: records.length,
    origins: { open: records.filter(r => r.origin === 'open' && r.evidence === OPEN_EVIDENCE).length,
      maker: records.filter(r => r.evidence === MAKER_EVIDENCE).length, seed: records.filter(r => r.origin === 'seed').length },
    brands: new Set(records.map(record => record.maker)).size,
    verifiedChanged: records.filter(r => r.reviewer !== null).length,
    counts, issues, questionable, questionableRecords: questionableIds.size
  };
}

const csvCell = value => {
  let text = String(value ?? '');
  if (/^[=+@\-\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
};

export function questionableCsv(result) {
  const lines = [['brand', 'stable_id', 'reference', 'model_name', 'family', 'evidence', 'check', 'detail']];
  for (const { record, check, detail } of result.questionable) {
    lines.push([record.maker, record.id, record.reference_number, record.official_name, record.family, record.evidence, check, detail]);
  }
  return lines.map(line => line.map(csvCell).join(',')).join('\n') + '\n';
}

export function reportMarkdown(result) {
  const n = value => Number(value).toLocaleString('en-US');
  const sum = checks => checks.reduce((total, check) => total + result.counts[check], 0);
  const brandCounts = new Map();
  for (const { record } of result.questionable) brandCounts.set(record.maker, (brandCounts.get(record.maker) ?? 0) + 1);
  const top = [...brandCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en')).slice(0, 15);
  const sample = check => result.issues.filter(issue => issue.check === check).slice(0, 5)
    .map(({ record, detail }) => record.maker + ' ' + record.reference_number + (detail ? ' (' + detail + ')' : '')).join('; ');
  return [
    '# Database validation report',
    '',
    'Generated by `node _catalogue_preview/tools/validate-database.mjs`. The audit reads the preview inputs and changes nothing.',
    'No record was deleted, merged or marked verified. Questionable records stay searchable with their existing unreviewed label',
    'and are listed one issue per line in [questionable-records.csv](questionable-records.csv) for human review.',
    '',
    '## Summary',
    '',
    '| Measure | Count |',
    '| --- | ---: |',
    '| Records checked | ' + n(result.total) + ' |',
    '| Open database records | ' + n(result.origins.open) + ' |',
    "| Maker-page records | " + n(result.origins.maker) + ' |',
    '| Phase One seed records (unreviewed) | ' + n(result.origins.seed) + ' |',
    '| Brands | ' + n(result.brands) + ' |',
    '| Duplicate identities (same ID, same reference ignoring punctuation, alias equal to another reference) | ' + n(sum(['duplicate_id', 'duplicate_code', 'alias_collision'])) + ' |',
    '| Missing required fields (name, reference, maker source) | ' + n(sum(['missing_name', 'missing_reference', 'missing_source'])) + ' |',
    '| Invalid references (placeholder, characters, length, year only) | ' + n(sum(['placeholder_reference', 'invalid_reference_characters', 'reference_length', 'reference_is_year'])) + ' |',
    '| Model grouping concerns (one name in several families, family is the brand) | ' + n(sum(['name_in_several_families', 'family_is_brand'])) + ' |',
    '| Configuration concerns (another brand in the name, bad evidence label) | ' + n(sum(['other_brand_in_name', 'invalid_evidence'])) + ' |',
    '| Questionable issues listed for review | ' + n(result.questionable.length) + ' |',
    '| Distinct questionable records | ' + n(result.questionableRecords) + ' |',
    '| Records changed to verified by this audit | ' + n(result.verifiedChanged) + ' |',
    '',
    '## Every check',
    '',
    '| Check | Meaning | Count | Questionable | Examples |',
    '| --- | --- | ---: | --- | --- |',
    ...Object.entries(CHECKS).map(([check, meaning]) => '| `' + check + '` | ' + meaning + ' | ' + n(result.counts[check]) + ' | ' +
      (INFORMATIONAL.has(check) ? 'No, information only' : 'Yes') + ' | ' + (sample(check) || 'None').replaceAll('|', '/') + ' |'),
    '',
    '## Brands with the most questionable issues',
    '',
    '| Brand | Issues |',
    '| --- | ---: |',
    ...top.map(([brand, count]) => '| ' + brand + ' | ' + n(count) + ' |'),
    '',
    '## Notes',
    '',
    '- The 11 Phase One seed records are labelled "' + SEED_LABEL + '". Seed configurations of one reference, such as Oyster and Jubilee bracelets, are not counted as duplicates.',
    '- Stable IDs are brand plus reference, as the preview builds them. Source addresses and review status are not changed.',
    '- Open database records cite the Timepiecepedia snapshot as a whole; they carry no per-record maker address and remain labelled "' + OPEN_EVIDENCE + '".',
    '- `prefix_neighbour` pairs such as C1 and C12 were the cause of loose matches. Search now matches identifiers exactly, so these pairs no longer mix.',
    '- `family_not_in_name` is listed for information: most are collection names such as Grand Complications. Grouping errors are counted by `name_in_several_families`.',
    '- `missing_family` is expected for many maker rows; search groups those under the model name.',
    ''
  ].join('\n');
}
