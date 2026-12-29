const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'js', 'collector-vault.js'), 'utf8');

test('collector-vault joins mrtictoctalk:vault-open shared lock', () => {
  assert.match(src, /mrtictoctalk:vault-open/);
});

test('collector-vault refuses import when watches, Wishlist, extras, or owner photos exist without directing import to /app/', () => {
  assert.match(src, /mrtictoctalk:app-wishlist:v1/);
  assert.match(src, /mrtictoctalk:vault-extras:v1/);
  assert.match(src, /photos\.exportAll\(\)/);
  assert.ok(src.includes('This page can import only into an empty Vault. Nothing was changed. Keep your backup file.'));
});
