// Turns official maker extracts into verified records, but only where a second pass matched every compared field.
// Usage: node _catalogue_preview/tools/ingest-verified.mjs <extract dir> <verification csv> [out json] [report md] [rejects csv]
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, csvCell } from './csv.mjs';
import { assertVerified, FORMAT, VERSION } from '../verified.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const MATCH = 'match';
// Per-field results may be written as match or yes. Anything else, including blank, is not a match.
const FIELD_OK = new Set(['match', 'yes']);
const RESULT_COLUMN = /^(.+?)_(?:match|result|check|status|verdict)$/;
const codeOf = url => /\/m([0-9a-z]+-\d{4})\/?$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? null;
export const idFor = url => 'rolex-m' + codeOf(url);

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

export function ingest({ extracts, verification, known = { ids: new Set(), codes: new Map() }, previous = [], today, allowFixture = false }) {
  const byUrl = new Map();
  for (const row of extracts) byUrl.set(row.source_url, row);
  const accepted = new Map(previous.map(record => [record.id, record]));
  const rejected = [];
  const seen = new Set();
  const overlaps = [];
  const notes = [];
  for (const row of verification) {
    const url = row.source_url || row.url || '';
    const reject = reason => rejected.push({ line: row._line, source_url: url, reference: row.reference ?? '', reason });
    let id;
    try { id = idFor(url); } catch { reject('Unreadable maker address'); continue; }
    if (!codeOf(url)) { reject('Unreadable maker address'); continue; }
    if (seen.has(id)) { reject('Listed twice in the verification file'); continue; }
    seen.add(id);
    const problem = verdict(row);
    if (problem) { reject(problem); continue; }
    const source = byUrl.get(url);
    if (!source) { reject('No official extract row for this address'); continue; }
    if (known.ids.has(id)) { reject('ID already used by an existing record'); continue; }
    const reference = source.reference;
    if (!reference || !codeOf(url).startsWith(reference.toLowerCase())) { reject('Reference does not match the maker address'); continue; }
    if (row.collection && row.collection !== source.collection) { reject('Collection differs between the extract and the second pass'); continue; }
    const size = source.case_size_mm === '' ? undefined : Number(source.case_size_mm);
    // The model name is published only when the second pass read the very same text on the page.
    const model = source.model && (row.model_page === undefined || row.model_page === source.model) ? source.model : '';
    if (source.model && !model) notes.push({ id, note: 'Model name left out: the page shows "' + row.model_page + '"' });
    const record = {
      id, maker: 'Rolex', collection: source.collection, ...(model ? { model } : {}), reference,
      product_code: 'M' + codeOf(url).toUpperCase(),
      ...Object.fromEntries(['dial', 'bezel', 'bracelet', 'metal'].filter(field => source[field]).map(field => [field, source[field]])),
      ...(size !== undefined ? { case_size_mm: size } : {}),
      verification: {
        status: 'verified', source_url: url, extracted_on: source.extracted_on,
        checked_on: row.checked_on || row.verified_on || today, checker: row.checker || row.checked_by || row.verifier || ''
      }
    };
    try { assertVerified(record, { allowFixture }); } catch (error) { reject('Unreadable: ' + error.message); continue; }
    if (accepted.has(id) && JSON.stringify(accepted.get(id)) !== JSON.stringify(record)) { reject('Already verified with different details; kept the earlier record'); continue; }
    accepted.set(id, record);
    // The internal record for the same watch stays as it is and stays internal.
    const internal = known.codes.get(codeOf(url)) ?? known.open?.get(codeOf(url));
    if (internal) overlaps.push({ id, internal });
  }
  const records = [...accepted.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
  return { records, rejected, overlaps, notes };
}

export async function readExtracts(dir) {
  const rows = [];
  for (const name of (await readdir(dir)).filter(name => /^browser_extract_.*\.csv$/.test(name)).sort()) {
    rows.push(...parseCsv(await readFile(join(dir, name), 'utf8')).map(row => ({ ...row, _file: name })));
  }
  return rows;
}

export function reportText({ records, rejected, overlaps = [], notes = [], verificationRows, extractRows, source }) {
  const counts = new Map();
  for (const record of records) counts.set(record.collection, (counts.get(record.collection) ?? 0) + 1);
  return ['# Verified Rolex ingestion report', '',
    'Generated by `node _catalogue_preview/tools/ingest-verified.mjs` from `' + source + '`.',
    'Only rows whose second pass says match for every compared field become verified records. Existing internal records are never changed.', '',
    '| Measure | Count |', '| --- | ---: |',
    '| Official extract rows read | ' + extractRows + ' |', '| Second-pass rows read | ' + verificationRows + ' |',
    '| Verified records | ' + records.length + ' |', '| Rejected or held rows | ' + rejected.length + ' |',
    '| Verified records that also exist as an internal unverified record (left unchanged, still internal) | ' + overlaps.length + ' |', '',
    '## Verified records by collection', '', '| Collection | Records |', '| --- | ---: |',
    ...[...counts].sort().map(([name, count]) => '| ' + name + ' | ' + count + ' |'), '',
    '## Verified records that also exist internally', '', overlaps.length ? 'The internal record stays unverified and internal; the verified record has its own new ID.' : 'None.', '',
    ...overlaps.map(item => '- `' + item.id + '` (internal: `' + item.internal + '`)'), '',
    '## Notes', '', notes.length ? '' : 'None.', ...notes.map(item => '- `' + item.id + '`: ' + item.note), '',
    '## Rejected or held rows', '', rejected.length ? '| Line | Address | Reason |' : 'None.', ...(rejected.length ? ['| ---: | --- | --- |'] : []),
    ...rejected.map(item => '| ' + item.line + ' | ' + item.source_url + ' | ' + item.reason.replaceAll('|', '/') + ' |'), ''].join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [dir, file, out = join(root, 'verified', 'rolex.json'), report = join(root, 'reports', 'verified-rolex.md'),
    rejects = join(root, 'reports', 'verified-rolex-rejected.csv')] = process.argv.slice(2);
  if (!dir || !file) throw new Error('Supply the extract folder and the verification CSV');
  const extracts = await readExtracts(dir);
  const verification = parseCsv(await readFile(file, 'utf8'));
  let previous = [];
  try { previous = JSON.parse(await readFile(out, 'utf8')).records; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n, i) => String(n).padStart(i ? 2 : 4, '0')).join('-');
  const result = ingest({ extracts, verification, known: await existing(), previous, today });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ format: FORMAT, version: VERSION, maker: 'Rolex', records: result.records }, null, 2) + '\n');
  await writeFile(report, reportText({ ...result, verificationRows: verification.length, extractRows: extracts.length, source: basename(file) }));
  await writeFile(rejects, ['line,source_url,reason', ...result.rejected.map(item => [item.line, item.source_url, item.reason].map(csvCell).join(','))].join('\n') + '\n');
  console.log(result.records.length + ' verified, ' + result.rejected.length + ' rejected or held');
}
