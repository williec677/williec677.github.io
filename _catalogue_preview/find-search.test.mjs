import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { search } from '../watch-search/find.js';

const data = file => JSON.parse(readFileSync(new URL('../watch-search/data/' + file, import.meta.url), 'utf8'));

test('the deployed search finds every exact reference and maker code across all current files', () => {
  for (const { name, files, count } of data('index.json').brands) {
    const records = files.flatMap(data);
    assert.equal(records.length, count);
    for (const watch of records) {
      for (const term of new Set([watch.reference, watch.reference.replaceAll('.', ''), watch.product_code])) {
        const matches = search(records, term);
        assert.ok(matches.includes(watch), name + ' ' + term + ' did not find ' + watch.id);
        if (name === 'Omega') assert.deepEqual(matches, [watch], term);
      }
    }
  }
});
