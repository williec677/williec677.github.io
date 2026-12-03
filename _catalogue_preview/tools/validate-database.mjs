import { writeFile } from 'node:fs/promises';
import { loadInputs, questionableCsv, reportMarkdown, validateDatabase } from '../validate.mjs';

const result = validateDatabase(await loadInputs());
const reports = new URL('../reports/', import.meta.url);
await writeFile(new URL('database-validation.md', reports), reportMarkdown(result));
await writeFile(new URL('questionable-records.csv', reports), questionableCsv(result));
console.log('Checked ' + result.total + ' records. ' + result.questionable.length + ' questionable issues on ' +
  result.questionableRecords + ' records.');
console.table(result.counts);
