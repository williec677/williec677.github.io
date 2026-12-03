import { writeFile } from 'node:fs/promises';
import { batches, project, seed } from '../compile.mjs';
import { titleFor } from '../model.mjs';

const charts = new URL('../reports/', import.meta.url);
const displayed = new Set(project(seed).index.records.map(record => record.id));
const value = fact => fact?.value;
const tableRow = cells => '| ' + cells.map(cell => String(cell ?? '').replaceAll('|', '\\|').replace(/\s+/g, ' ')).join(' | ') + ' |';
const separator = columns => tableRow(Array(columns).fill('---'));

for (const batch of batches) {
  const lines = [
    '# ' + batch.maker + ' review sheet', '',
    'The flag records evidence read for this batch. Earlier eligible examples retain their original local preview status.', '',
    tableRow(['ID', 'Maker', 'Proper title', 'Official name', 'Reference number', 'Flag', 'Source address', 'Read date', 'Reason or next action']),
    separator(9)
  ];
  let read = 0;
  let needsCheck = 0;
  let prior = 0;
  for (const entry of batch.entries) {
    const records = [...entry.configurations];
    if (!records.length || value(entry.publication) === 'held_parent_reference') records.unshift(entry);
    for (const record of records) {
      const id = value(record.id);
      const review = record.review ?? entry.review;
      const evidence = [...new Set([...(record.official_name?.source_ids ?? []), ...(record.reference_number?.source_ids ?? [])])];
      const address = review?.source_url ?? evidence.map(key => seed.sources[key].url).filter(url => url?.startsWith('https://')).join(' ');
      const readHere = review?.status === 'assigned';
      if (readHere) read++;
      else needsCheck++;
      if (!readHere && displayed.has(id)) prior++;
      const official_name = value(record.official_name);
      const reference_number = value(record.reference_number);
      lines.push(tableRow([
        id, batch.maker,
        official_name && reference_number ? titleFor({ maker: batch.maker, official_name, reference_number, distinguishing_feature: value(record.distinguishing_feature) }) : '',
        official_name, reference_number, readHere ? 'source read' : 'needs check',
        address, readHere ? review.read_on : '',
        (displayed.has(id) && !readHere ? 'Original preview entry. ' : '') +
          (review?.next_action ?? 'Review the held source evidence before display.')
      ]));
    }
  }
  if (batch.leads.length) {
    lines.push('', '## Journal leads', '',
      'These model strings identify leads from the Journal. Maker identity and current catalogue coverage still need a source read.', '',
      tableRow(['Model string in Journal', 'Flag', 'Source address', 'Read date', 'Reason']), separator(5));
    for (const lead of batch.leads) lines.push(tableRow([lead.text, 'needs check', lead.journal, '', 'Maker access was blocked.']));
  }
  lines.push('', '## Blocked requests', '',
    tableRow(['Address', 'Attempt date', 'Reason', 'Next action']), separator(4));
  for (const block of batch.blocked_pages) {
    lines.push(tableRow([block.source_url, block.attempted_on, block.reason, block.next_action]));
  }
  lines.push('', '## Counts', '',
    '- Records read from maker pages ' + read,
    '- Records flagged source read ' + read,
    '- Records flagged needs check ' + needsCheck,
    '- Original preview entries included in the needs check count ' + prior,
    '- Journal leads ' + batch.leads.length,
    '- Blocked requests ' + batch.blocked_pages.length, '');
  await writeFile(new URL(batch.maker.toLowerCase() + '.md', charts), lines.join('\n'));
}

const aliases = ['# Proposed aliases', '', 'These proposed bindings are inactive.', '',
  tableRow(['Alias', 'Configuration ID', 'Review']), separator(3)];
for (const { configurations } of seed.entries) {
  for (const config of configurations) {
    for (const alias of config.aliases.filter(alias => alias.status !== 'editorial_approved')) {
      aliases.push(tableRow([alias.value, alias.configuration_id, 'Awaiting Will’s approval']));
    }
  }
}
await writeFile(new URL('proposed-aliases.md', charts), [...aliases, ''].join('\n'));
