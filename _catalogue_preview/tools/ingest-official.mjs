// Turns a scripted official-page extract into verified records for makers beyond Rolex and Omega.
// Every row carries two independent reads of the same official page (one *_match column per compared field).
// Only rows where every compared field says match, and whose review file says PASS, become verified records. Nothing is corrected or invented.
// Usage: node _catalogue_preview/tools/ingest-official.mjs --maker="Patek Philippe" <extract csv> --review=<csv>@<YYYY-MM-DD> [out json] [report md]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from './csv.mjs';
import { assertVerified, officialCaseSize, MAKER_HOSTS, FORMAT, VERSION } from '../verified.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
export const slug = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const officialId = (maker, code) => slug(maker) + '-' + slug(code);
const RESULT = /_match$/;

export function ingestOfficial({ maker, rows, reviews, checker, today }) {
  if (!MAKER_HOSTS[maker] || ['Rolex', 'Omega'].includes(maker)) throw new Error('Use ingest-verified.mjs for Rolex and Omega; ' + maker + ' needs an allowlisted host');
  const verdicts = new Map(reviews.map(review => [review.id, review]));
  const records = [];
  const held = [];
  const seen = new Set();
  for (const row of rows) {
    const hold = reason => held.push({ source_url: row.source_url, reference: row.reference, reason });
    if (row.maker !== maker) { hold('Wrong maker'); continue; }
    if (!row.reference || !row.product_code) { hold('Missing reference'); continue; }
    const id = officialId(maker, row.product_code);
    if (seen.has(id)) { hold('Listed twice'); continue; }
    seen.add(id);
    const results = Object.entries(row).filter(([name]) => RESULT.test(name));
    if (!results.length) { hold('No compared fields'); continue; }
    const off = results.filter(([, value]) => value !== 'match');
    if (off.length) { hold('Not every compared field matched: ' + off.map(([name]) => name).join(', ')); continue; }
    const review = verdicts.get(id);
    if (!review) { hold('No review'); continue; }
    if (review.verdict !== 'PASS') { hold('Review verdict is ' + review.verdict); continue; }
    // A single millimetre number, or the maker's printed two-dimension size kept as text ("19 x 27").
    const printed = String(row.case_size_mm ?? '').trim();
    const size = printed === '' ? undefined : /^\d+(?:\.\d+)? x \d+(?:\.\d+)?$/.test(printed) ? printed : Number(printed);
    if (size !== undefined && !officialCaseSize(size)) { hold('Case size is not a single official millimetre value'); continue; }
    const record = {
      id, maker, collection: row.collection, ...(row.model ? { model: row.model } : {}), reference: row.reference, product_code: row.product_code,
      ...Object.fromEntries(['dial', 'bezel', 'bracelet', 'metal'].filter(field => row[field]).map(field => [field, row[field]])),
      ...(size !== undefined ? { case_size_mm: size } : {}),
      human_review: { status: 'reviewed', verdict: 'PASS', source_file: review.source_file, reviewed_on: review.reviewed_on },
      verification: { status: 'verified', source_url: row.source_url, extracted_on: row.extracted_on, checked_on: row.checked_on || row.extracted_on || today, checker }
    };
    try { assertVerified(record); } catch (error) { hold('Unreadable: ' + error.message); continue; }
    records.push(record);
  }
  records.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  return { records, held };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const maker = args.find(arg => arg.startsWith('--maker='))?.slice(8);
  const flags = args.filter(arg => arg.startsWith('--review='));
  const [file, out = join(root, 'verified', slug(maker ?? '') + '.json'), report = join(root, 'reports', 'verified-' + slug(maker ?? '') + '.md')] = args.filter(arg => !arg.startsWith('--'));
  if (!maker || !file || !flags.length) throw new Error('Usage: --maker=<maker> <extract csv> --review=<csv>@<YYYY-MM-DD>');
  const reviews = [];
  for (const flag of flags) {
    const [path, day] = flag.slice(9).split('@');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) throw new Error('Expected --review=<csv>@<YYYY-MM-DD>');
    for (const row of parseCsv(await readFile(path, 'utf8'))) reviews.push({ id: row.id, verdict: (row.verdict || '').trim().toUpperCase(), source_file: basename(path), reviewed_on: day });
  }
  const rows = parseCsv(await readFile(file, 'utf8'));
  const { records, held } = ingestOfficial({ maker, rows, reviews, checker: 'scripted two-read comparison of the official page', today: new Date().toISOString().slice(0, 10) });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({ format: FORMAT, version: VERSION, maker, records }, null, 2) + '\n');
  const counts = new Map();
  for (const record of records) counts.set(record.collection, (counts.get(record.collection) ?? 0) + 1);
  await writeFile(report, ['# Verified ' + maker + ' ingestion report', '',
    'Generated by `node _catalogue_preview/tools/ingest-official.mjs` from `' + basename(file) + '`. Each row was read twice from the same official page by two separate methods; only rows where every compared field matched are kept. Nothing was corrected or filled in.', '',
    '| Measure | Count |', '| --- | ---: |', '| Extract rows | ' + rows.length + ' |', '| Verified records | ' + records.length + ' |', '| Held rows | ' + held.length + ' |', '',
    '## Verified records by collection', '', '| Collection | Records |', '| --- | ---: |', ...[...counts].sort().map(([name, count]) => '| ' + name + ' | ' + count + ' |'), '',
    '## Held rows', '', held.length ? '| Address | Reason |' : 'None.', ...(held.length ? ['| --- | --- |'] : []),
    ...held.map(item => '| ' + item.source_url + ' | ' + item.reason.replaceAll('|', '/') + ' |'), ''].join('\n'));
  console.log(records.length + ' verified, ' + held.length + ' held');
}
