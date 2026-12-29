# Paused Feature Tests (Original Verbatim Copies)

This folder preserves the verbatim pre-Round-4 originals of test files that were adapted when four Collector's Vault features were intentionally paused for the December 31 launch scope:

1. **Turn On Passphrase Protection** (`enableEncryption` UI and public API) — kept for already-protected Vaults via `_debug.enableEncryptionCore` in active tests.
2. **Turn Off Passphrase Protection** (`disableEncryption`) — paused; active tests assert refusal and that sealed storage remains intact.
3. **Change Passphrase** (`changePassphrase`) — paused; active tests verify underlying core behavior via `_debug.changePassphraseCore` where needed.
4. **Merge or Replace Import into a Populated Vault** — paused; active tests assert empty-Vault-only import and refusal with storage unchanged when the Vault already has items.

## Files Archived Here

- `vault-encryption-migration.test.cjs` — Original passphrase Turn On / Turn Off / Change Passphrase / recovery suite (26 tests adapted in active suite: 25 setup-only via `_debug`, 1 Turn Off refusal).
- `vault-audit3-p0-backup.test.cjs` — Original P0 backup and populated-merge/replace suite (14 tests adapted in active suite for empty-Vault-only import refusal and updated empty-Vault mismatch wording).
- `vault-audit4-p0-backup-integrity.test.cjs` — Original P0 backup integrity, concurrent populated-import race, and Turn Off Protection suite (41 tests adapted in active suite: 10 setup-only via `_debug`, 25 populated-import/replace refusals or empty-Vault equivalents, 4 Turn Off refusals, 1 Steering B stale-journal preservation, 1 render-guard test unchanged after fixing real bug).
- `vault-delayed-prices.test.cjs` — Original delayed prices browser suite (1 browser test setup-only via `_debug.enableEncryptionCore`; 2 unit tests unchanged after fixing real `toolsReady` bug).

## CI and Publishing

- **Not run in CI:** CI runs `node --test _tools/tests/*.test.cjs _catalogue_preview/*.test.mjs`. Because the glob is non-recursive (`*.test.cjs`), files inside `_tools/tests/paused/` are never executed.
- **Not published by Jekyll:** Jekyll ignores all top-level directories starting with an underscore (`_tools/`), and `_tools` is never copied into `_site`.
- When any paused feature is re-enabled in a future PR, restore the corresponding assertions from these verbatim originals.
