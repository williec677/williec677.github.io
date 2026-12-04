// Turns official maker extracts into verified records, but only where a second pass matched every compared field.
// Usage: node _catalogue_preview/tools/ingest-verified.mjs <extract dir> <verification csv> [out json] [report md] [rejects csv] --review=<csv>@<date> ...
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, csvCell } from './csv.mjs';
import { assertVerified, officialCaseSize, FORMAT, VERSION } from '../verified.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const MATCH = 'match';
// Per-field results may be written as match or yes. Anything else, including blank, is not a match.
const FIELD_OK = new Set(['match', 'yes']);
const RESULT_COLUMN = /^(.+?)_(?:match|result|check|status|verdict)$/;
// Rolex: the code is the official product code in the address (/m126710blnr-0003). Omega: the compact official reference at the end of the
// address (…-31030425004001), which is the dotted reference without its dots. Any other host keeps the Rolex reading, as before.
export const OMEGA_HOST = 'www.omegawatches.com';
const hostOf = url => { try { return new URL(url).hostname; } catch { return ''; } };
export const makerOf = url => hostOf(url) === OMEGA_HOST ? 'Omega' : 'Rolex';
const codeOf = url => makerOf(url) === 'Omega'
  ? /^\/en-us\/watch-omega-[a-z0-9-]+-(\d[0-9a-z]{9,19})\/?$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? null
  : /\/m([0-9a-z]+-\d{4})\/?$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? null;
export const idFor = url => (makerOf(url) === 'Omega' ? 'omega-' : 'rolex-m') + codeOf(url);
const compact = text => String(text ?? '').toLowerCase().replace(/[^0-9a-z]/g, '');

// Existing IDs and product codes, so a verified record never duplicates or overwrites one.
export async function existing() {
  const ids = new Set();
  const codes = new Map();
  for (const name of await readdir(join(root, 'brands'))) {
    const data = JSON.parse(await readFile(join(root, 'brands', name), 'utf8'));
    for (const entry of data.entries) {
      for (const record of [entry, ...entry.configurations, ...(entry.generations ?? [])]) {
        const id = record.id?.value ?? record.period_id?.value;
        if (id) ids.add(id);
        const code = record.maker_product_code?.value;
        if (code) codes.set(code.toLowerCase().replace(/^m/, ''), id);
      }
    }
  }
  // Open database Rolex rows use the product code without the leading M. They stay internal.
  const open = new Map();
  const data = JSON.parse(await readFile(join(root, 'open_database', 'catalogue.json'), 'utf8'));
  for (const row of data.brands.Rolex ?? []) open.set(row[2].toLowerCase().replace(/^m/, ''), 'Rolex:' + row[2]);
  return { ids, codes, open };
}

function verdict(row) {
  const results = Object.entries(row).filter(([name]) => RESULT_COLUMN.test(name) && name !== 'overall');
  if ((row.overall ?? '').toLowerCase() !== MATCH) return 'Second pass overall is ' + (row.overall ? '"' + row.overall + '"' : 'missing');
  if (!results.length) return 'No compared fields in the second pass';
  const off = results.filter(([, value]) => !FIELD_OK.has(value.toLowerCase()));
  if (off.length) return 'Not every compared field matched: ' + off.map(([name, value]) => name + '=' + (value || 'blank')).join(', ');
  return '';
}

// True when the second pass failed only the dial comparison (the extract dial was wrong; every other compared field matched).
const onlyDialMismatch = row => {
  const results = Object.entries(row).filter(([name]) => RESULT_COLUMN.test(name) && name !== 'overall');
  const off = results.filter(([, value]) => !FIELD_OK.has((value || '').toLowerCase()));
  return off.length === 1 && /^dial_(?:match|result|check|status|verdict)$/.test(off[0][0]);
};

// reviews: documented human reviews as { id, verdict, model_official, source_file, reviewed_on }. When supplied, a record needs an explicit
// PASS row; UNSURE, FAIL, anything else and a missing review are all held. If the same watch has several rows, the last one wins, so a
// later re-check replaces an earlier one. Left out only by the unit tests.
export function ingest({ extracts, verification, known = { ids: new Set(), codes: new Map() }, previous = [], straps = [], reviews, today, allowFixture = false, maker = 'Rolex' }) {
  // The last review of a watch decides the verdict, the file and the date; a model the earlier reviewer read stays unless the later one gives its own.
  const reviewById = new Map();
  for (const review of reviews ?? []) {
    const before = reviewById.get(review.id);
    reviewById.set(review.id, before && !review.model_official && before.model_official ? { ...review, model_official: before.model_official } : review);
  }
  const rejected = [];
  const marker = review => ({ status: 'reviewed', verdict: review.verdict, source_file: review.source_file, reviewed_on: review.reviewed_on });
  const byUrl = new Map();
  for (const row of extracts) byUrl.set(row.source_url, row);
  const seen = new Set();
  const overlaps = [];
  const notes = [];
  const usedStraps = new Set();
  const strapByUrl = new Map();
  for (const row of straps) {
    const url = row.source_url || row.url || '';
    const printed = (row.strap_text_as_printed || row.strap_text || '').trim();
    if (!url || !printed) { notes.push({ id: row.id || url || 'strap', note: 'Strap row skipped: missing official address or printed text' }); continue; }
    if (strapByUrl.has(url)) { notes.push({ id: row.id || url, note: 'Strap row listed twice for the same official page; kept the first' }); continue; }
    strapByUrl.set(url, printed);
  }
  // Records from an earlier pass are kept only if this file does not cover them.
  const incoming = new Set(verification.map(row => { try { return idFor(row.source_url || row.url || ''); } catch { return ''; } }).filter(Boolean));
  const accepted = new Map();
  for (const record of previous.filter(record => !incoming.has(record.id))) {
    // Earlier records keep the review they have; a later review file replaces it, and one without a review gets it from the files.
    const review = reviewById.get(record.id);
    const current = review ? marker(review) : record.human_review;
    if (reviews && current?.verdict !== 'PASS') {
      rejected.push({ line: '', source_url: record.verification.source_url, reference: record.reference, reason: 'Earlier record held: ' + (current ? 'human review verdict is ' + current.verdict : 'no documented human review') });
      continue;
    }
    accepted.set(record.id, current && current !== record.human_review ? { ...record, human_review: current } : record);
  }
  for (const row of verification) {
    const url = row.source_url || row.url || '';
    const reject = reason => rejected.push({ line: row._line, source_url: url, reference: row.reference ?? '', reason });
    let id;
    try { id = idFor(url); } catch { reject('Unreadable maker address'); continue; }
    if (!codeOf(url)) { reject('Unreadable maker address'); continue; }
    if (maker !== 'Rolex' && makerOf(url) !== maker) { reject('The official address is not a ' + maker + ' page'); continue; }
    if (seen.has(id)) { reject('Listed twice in the verification file'); continue; }
    seen.add(id);
    const problem = verdict(row);
    const review = reviewById.get(id);
    // A later explicit PASS may name the official dial (dial_official) when the extract was wrong. Only then may a dial-only mismatch proceed; it still cannot be public without that PASS. Any other mismatch is held.
    const dialCorrection = review?.verdict === 'PASS' && review.dial_official && onlyDialMismatch(row);
    if (problem && !dialCorrection) { reject(problem); continue; }
    const source = byUrl.get(url);
    if (!source) { reject('No official extract row for this address'); continue; }
    if (known.ids.has(id)) { reject('ID already used by an existing record'); continue; }
    const reference = source.reference;
    // Rolex: the product code starts with the reference. Omega: the compact address code is the reference without its dots.
    if (!reference || (maker === 'Omega' ? compact(reference) !== codeOf(url) : !codeOf(url).startsWith(reference.toLowerCase()))) {
      reject('Reference does not match the maker address'); continue;
    }
    if (row.collection && row.collection !== source.collection) { reject('Collection differs between the extract and the second pass'); continue; }
    const size = (() => {
      const text = source.case_size_mm;
      if (text === '' || text == null) return undefined;
      const n = Number(text);
      if (Number.isFinite(n)) return n;
      const printed = String(text).trim().replace(/\s*mm$/i, '').replace(/\s+/g, ' ');
      return officialCaseSize(printed) ? printed : n;
    })();
    // The model name is published only when the page shows it, or when the page prints only the collection name as the model.
    let model = source.model && (row.model_page === undefined || row.model_page === source.model) ? source.model : '';
    if (!model && !source.model && row.model_page && row.model_page === source.collection) model = source.collection;
    if (reviews) {
      if (!review) { reject('No documented human review'); continue; }
      if (review.verdict !== 'PASS') { reject('Human review verdict is ' + (review.verdict || 'missing')); continue; }
    }
    // The model the reviewer read on the official page, used when the extract left it blank.
    if (review?.model_official) {
      if (source.model && source.model !== review.model_official) { reject('Model differs between the extract and the human review'); continue; }
      model = review.model_official;
    }
    if (source.model && !model) notes.push({ id, note: 'Model name left out: the page shows "' + row.model_page + '"' });
    const record = {
      id, maker, collection: source.collection, ...(model ? { model } : {}), reference,
      product_code: (maker === 'Omega' ? '' : 'M') + codeOf(url).toUpperCase(),
      ...Object.fromEntries(['dial', 'bezel', 'bracelet', 'metal'].filter(field => source[field]).map(field => [field, source[field]])),
      ...(size !== undefined ? { case_size_mm: size } : {}),
      ...(strapByUrl.has(url) ? { strap_text: strapByUrl.get(url) } : {}),
      ...(review ? { human_review: marker(review) } : {}),
      verification: {
        status: 'verified', source_url: url, extracted_on: source.extracted_on,
        checked_on: row.checked_on || row.verified_on || today, checker: row.checker || row.checked_by || row.verifier || ''
      }
    };
    // A later explicit PASS may carry dial_official, the wording printed on the official page, when the extract was wrong. It is applied only after the PASS check above, so a FAIL or missing review never publishes the correction. Other extract fields are unchanged.
    if (review?.dial_official) record.dial = review.dial_official;
    try { assertVerified(record, { allowFixture }); } catch (error) { reject('Unreadable: ' + error.message); continue; }
    accepted.set(id, record);
    if (strapByUrl.has(url)) usedStraps.add(url);
    // The internal record for the same watch stays as it is and stays internal.
    const internal = known.codes.get(codeOf(url)) ?? (maker === 'Rolex' ? known.open?.get(codeOf(url)) : undefined);
    if (internal) overlaps.push({ id, internal });
  }
  for (const [url, printed] of strapByUrl) {
    if (!usedStraps.has(url)) notes.push({ id: url, note: 'Official strap text was not used: no verified record for that page (' + printed + ')' });
  }
  const records = [...accepted.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  return { records, rejected, overlaps, notes, straps: usedStraps.size };
}

export async function readExtracts(dir) {
  const rows = [];
  for (const name of (await readdir(dir)).filter(name => /^browser_extract_.*\.csv$/.test(name)).sort()) {
    rows.push(...parseCsv(await readFile(join(dir, name), 'utf8')).map(row => ({ ...row, _file: name })));
  }
  return rows;
}

// A printed model name read as one name. An Omega heading line, whose parts are separated by ' / ', is not a model name by itself.
const modelOnly = text => text && !/ \/ /.test(text) ? text : '';

// Reads one human review file. Accepts an id column or an official address, and a verdict or result column.
export function readReviews(rows, sourceFile, reviewedOn) {
  return rows.map(row => {
    let id = row.id || '';
    if (!id) { try { id = idFor(row.source_url || row.url || ''); } catch { id = ''; } }
    // Verdict may be in `verdict` (Batch 3 sample results) or `result` (earlier review files). The value is read as written and never rewritten.
    const dial_official = (row.dial_official || '').trim();
    return { id, verdict: (row.verdict || row.result || '').trim().toUpperCase(), model_official: (row.model_official || modelOnly(row.printed_model_verbatim)).trim(), ...(dial_official ? { dial_official } : {}), source_file: sourceFile, reviewed_on: reviewedOn };
  });
}

export function reportText({ records, rejected, overlaps = [], notes = [], straps = 0, verificationRows, extractRows, source, maker = 'Rolex' }) {
  const counts = new Map();
  for (const record of records) counts.set(record.collection, (counts.get(record.collection) ?? 0) + 1);
  return ['# Verified ' + maker + ' ingestion report', '',
    'Generated by `node _catalogue_preview/tools/ingest-verified.mjs` from `' + source + '`.',
    'Only rows whose second pass says match for every compared field become verified records. Existing internal records are never changed.', '',
    '| Measure | Count |', '| --- | ---: |',
    '| Official extract rows read | ' + extractRows + ' |', '| Second-pass rows read | ' + verificationRows + ' |',
    '| Verified records | ' + records.length + ' |', '| Rejected or held rows | ' + rejected.length + ' |',
    '| Verified records that also exist as an internal unverified record (left unchanged, still internal) | ' + overlaps.length + ' |',
    '| Official strap texts applied | ' + straps + ' |',
    '| Records with a documented human review | ' + records.filter(record => record.human_review).length + ' |', '',
    '## Verified records by collection', '', '| Collection | Records |', '| --- | ---: |',
    ...[...counts].sort().map(([name, count]) => '| ' + name + ' | ' + count + ' |'), '',
    '## Verified records that also exist internally', '', overlaps.length ? 'The internal record stays unverified and internal; the verified record has its own new ID.' : 'None.', '',
    ...overlaps.map(item => '- `' + item.id + '` (internal: `' + item.internal + '`)'), '',
    '## Notes', '', notes.length ? '' : 'None.', ...notes.map(item => '- `' + item.id + '`: ' + item.note), '',
    '## Rejected or held rows', '', rejected.length ? '| Line | Address | Reason |' : 'None.', ...(rejected.length ? ['| ---: | --- | --- |'] : []),
    ...rejected.map(item => '| ' + item.line + ' | ' + item.source_url + ' | ' + item.reason.replaceAll('|', '/') + ' |'), ''].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // --review=<csv>@<YYYY-MM-DD> (repeatable) names each documented human review file and the day it was done.
  // --maker=Omega selects Omega files and reading; without it everything is Rolex, exactly as before.
  const flags = process.argv.slice(2).filter(arg => arg.startsWith('--review='));
  const maker = process.argv.slice(2).find(arg => arg.startsWith('--maker='))?.slice('--maker='.length) ?? 'Rolex';
  if (!['Rolex', 'Omega'].includes(maker)) throw new Error('Expected --maker=Rolex or --maker=Omega');
  const slug = maker.toLowerCase();
  const [dir, file, out = join(root, 'verified', slug + '.json'), report = join(root, 'reports', 'verified-' + slug + '.md'),
    rejects = join(root, 'reports', 'verified-' + slug + '-rejected.csv')] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
  if (!dir || !file) throw new Error('Supply the extract folder and the verification CSV');
  if (!flags.length) throw new Error('Supply at least one documented human review: --review=<csv>@<YYYY-MM-DD>');
  const reviews = [];
  for (const flag of flags) {
    const [path, day] = flag.slice('--review='.length).split('@');
    if (!path || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) throw new Error('Expected --review=<csv>@<YYYY-MM-DD>');
    reviews.push(...readReviews(parseCsv(await readFile(path, 'utf8')), basename(path), day));
  }
  const extracts = await readExtracts(dir);
  const verification = parseCsv(await readFile(file, 'utf8'));
  let straps = [];
  try { straps = parseCsv(await readFile(join(dir, 'strap_details.csv'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let previous = [];
  try { previous = JSON.parse(await readFile(out, 'utf8')).records; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
  const result = ingest({ extracts, verification, known: await existing(), previous, straps, reviews, today, maker });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ format: FORMAT, version: VERSION, maker, records: result.records }, null, 2) + '\n');
  await writeFile(report, reportText({ ...result, verificationRows: verification.length, extractRows: extracts.length, source: basename(file), maker }));
  await writeFile(rejects, ['line,source_url,reason', ...result.rejected.map(item => [item.line, item.source_url, item.reason].map(csvCell).join(','))].join('\n') + '\n');
  console.log(result.records.length + ' verified, ' + result.rejected.length + ' rejected or held');
}
