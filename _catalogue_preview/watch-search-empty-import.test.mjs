import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const colSrc = readFileSync(new URL('../watch-search/collection.js', import.meta.url), 'utf8');
const storeSrc = readFileSync(new URL('../watch-search/collection-store.js', import.meta.url), 'utf8');
const actSrc = readFileSync(new URL('../watch-search/collection-actions.js', import.meta.url), 'utf8');

test('watch-search collection scripts fit the 12,288-byte gzip budget', () => {
  const bytes = gzipSync(Buffer.concat([Buffer.from(storeSrc), Buffer.from(colSrc)]), { level: 9 }).length;
  assert.ok(bytes <= 12288, 'Expected <= 12288 gzip bytes, got ' + bytes);
});

test('watch-search joins mrtictoctalk:vault-open, blocks writes on protected Vault with /app/ link, and refuses filled or media backups', () => {
  assert.match(colSrc, /mrtictoctalk:vault-open/);
  assert.match(colSrc, /mrtictoctalk:vault-sealed:v1/);
  assert.match(actSrc, /mrtictoctalk:vault-sealed:v1/);
  assert.ok(colSrc.includes('Your Vault is protected. Open the app to add or change watches.'));
  assert.ok(colSrc.includes('This page can import only into an empty Vault. Nothing was changed. Keep your backup file.'));
  assert.ok(colSrc.includes('This backup includes photos or wear records that this page cannot import. Nothing was changed. Keep your backup file.'));
  assert.ok(colSrc.includes('/app/'));
  assert.doesNotMatch(colSrc, /Merge from a backup/);
});
