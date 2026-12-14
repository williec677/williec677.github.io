# Shared collection storage

This change is based on main at `9e97a86`. The public Watch Search index contains 746 verified records. The seven published catalogue data files and their identifiers are byte-for-byte unchanged.

## Formats and commit

| Key | Format and ownership data |
| --- | --- |
| `mrtictoctalk:/collector-vault/:v2` | Vault local state with schema version 2, a revision, and watches in integer USD cents. Vault JSON exports use the `mrtictoctalk.collector-vault` marker. Vault records carry service history, warranty, estimate dates and earlier ownership expenses. |
| `mrtictoctalk:my-collection` | Find a Watch local state and JSON exports use `mrtictoctalk.my-collection` version 1. Ownership IDs and catalogue IDs are distinct. Some records carry an embedded `vault` copy and some files carry earlier undecodable entries in `held`. |
| `mrtictoctalk:collection:v1` | Authoritative when present. Its marker is `mrtictoctalk.collection`, version 1. It uses Find's common fields and optional embedded Vault details, with `held`, `conflicts`, a write revision and the last successful JSON download initiation date. An exported JSON file includes the same ownership metadata without the write revision. |

The shared key leaves both original keys intact and carries all the fields needed by both pages. Earlier `mrtictoctalk:/collector-vault/:v1:*` entries are read only when the Vault v2 key is absent. Historical Vault and Find backup formats, and arrays of recognisable ownership records, can be imported in either current interface. Local storage is scoped to the current origin and browser profile.

Without a shared key, each read validates and projects both legacy stores in memory. Backup generation serializes the same projection without writing. Only after a JSON download is initiated successfully does the UI record today's date. Before migration this uses the separate `mrtictoctalk:collection:v1:legacy-backup` date-only key, leaving both legacy stores and the authoritative key untouched. The first collection commit carries that date forward. After migration, the date is written with the normal revision check. A failed export or date write leaves the reminder visible. CSV exports do not mark a JSON backup. The first successful mutation commits migration and the requested change together. A single `setItem` is the commit point. Before committing, the store takes an exclusive Web Lock or uses a read/write transaction on an IndexedDB lock database. The lock database holds no collection data. The revision check and validation run inside the lock. Migration compares the exact legacy input from the read. Once the shared key exists, deletion and clear stay in effect across reloads because the legacy keys are no longer inputs. Storage events refresh the other open tab. An open edit keeps its original revision and can be reopened after a conflict.

## Identity and conflicts

Only an exact ownership ID can match watches across inputs. Both legacy implementations generate per-watch IDs, and the Vault-to-Find adapter carries that ID across. Multiple watches with the same manufacturer, model, reference or catalogue ID remain distinct. Missing and unknown catalogue identifiers are valid.

On initial migration, Find's live version is the starting point for a shared ID. Available values fill missing fields, including Vault-only details. Conflicting entered values retain that starting point in the register and keep both versions in `conflicts`. On backup merge the active collection is the starting point. Compare each pair by watch ID in a locally downloaded JSON file before editing the displayed record. Service arrays with conflicting entered histories keep both complete versions for review. A previous `held` entry is retained. Legacy recovery validates each ownership record. It keeps damaged entries in `held` with their storage key and index, preserves unreadable envelopes as their raw text, and shows a warning on both tools. A readable legacy store remains available when the other store is fully unreadable. Both original values are retained, and recovery entries travel in JSON exports and survive a clear or replace. New malformed imported backups fail validation as a whole.

## Recovery and rollback

1. If a save fails because storage is full or blocked, keep the tab and its draft open. Allow storage or free browser space outside this site's stored data, then retry. A stale edit needs a fresh view before retrying.
2. If legacy data is unreadable, download the current JSON backup to preserve the raw recovery entries with any readable watches. The original values remain under their original keys. A known-good complete JSON backup can be restored with **Replace collection** in Vault or **Restore from a backup** in Find a Watch. Confirm the replacement only after checking the backup covers the records you need. Use **Merge** to add records to a readable collection.
3. If only the preserved raw data is available, use the browser's developer tools to copy all collection key names and raw values to a private local file. For recovery, use a separate browser profile with the same site origin. Seed valid legacy values there while leaving the shared key absent. Reload and export from either tool. Inspect the result before merging or explicitly replacing in the original profile. If one origin value is malformed, preserve its raw copy while repairing it separately. If the shared key itself is damaged, explicitly replace the collection with a known-good backup. The replacement keeps the original damaged value in the backup’s held records. If the replacement fails, the original value remains in place.
4. To roll back Fix 2, export a JSON backup and revert its code. The previous version reads the same unified key, including held recovery records. Keep all stored keys in place.
5. To roll back PR #38 as well, export from the unified implementation before reverting. The older pages read their preserved legacy snapshots. Those snapshots reflect the pre-migration collection and can include watches deleted later. Post-migration edits remain in the unified key and backup. Legacy page versions predate the unified backup marker and will require the unified UI to recover those edits. During a rollback window, keep the unified key and backup and avoid collecting new edits on the legacy versions. A subsequent rollout will resume the most recent unified collection. Any data collected in legacy pages during that window should be explicitly reviewed and merged from backup. Never reset the shared key on the original profile as part of a code revert.

The browser's local storage quota still applies. Keeping legacy originals may leave too little room for a unified commit. A failed commit preserves all existing keys and the readable migration can still be exported. Tabs running code from before rollout can write only to obsolete keys and should be reloaded before editing. Conflict inspection is via JSON. Clearing the active collection leaves preserved legacy recovery copies on the device.

## Accessibility and form limits

The Vault-only stylesheet and Find a Watch styles target 48 px controls and 18 px primary text. Existing longer Vault values remain editable at their stored lengths. New Vault fields use the original limits, including 120 for model, 100 for reference, 80 for condition and 2,000 for notes.

The common header and footer still use shared target styles. The Vault styles allow 44 px for the logo, menu button, header search, navigation and footer links. Find a Watch uses the site's default header/footer styles and individual navigation links are also below 48 px at some widths. These shared elements are for the subsequent accessibility PR.

## Files and verification commands

- `watch-search/collection-store.js` contains the shared store, migration, formats and write gate. `watch-search/collection.js` and `watch-search/find.js` integrate editor, recovery, search indicators and storage events.
- `assets/js/collector-vault.js` uses the same store. `assets/js/vault-store.js` provides the existing Vault validation, CSV and write lock. The layout loads the Vault controller as a module. `collector-vault/index.html` and `assets/css/vault-collection.css` retain the layout and update backup wording and target sizes.
- `_catalogue_preview/public-build.mjs` uses the maintained production scripts when regenerating verified catalogue output and checks their payloads. `_catalogue_preview/tools/check-production.mjs` allows only the required collection paths and one Vault-only public stylesheet. It checks the shared layout's exact script switch, requires all other output bytes and paths to match main, and preserves the catalogue and workflow checks. Only the feed build timestamp is ignored. The PR workflow uses the tested merge result’s first parent for the baseline build and both comparisons. This prevents an older PR event SHA from comparing the result against unrelated main changes. The guard accepts that exact workflow change while continuing to protect the rest of the workflow. Its regression test verifies the allowance and protected output.
- `_tools/tests/collection-storage.test.cjs` and `_tools/tests/collection-browser.py` cover migration, backup, recovery, stale writes and rendered integration. The existing browser harness exercises the separate Market Intelligence workflows and the Vault register.

Run the repository's standard checks and browser suites with matching base and PR Jekyll builds:

```sh
node --test _tools/tests/*.test.cjs _catalogue_preview/*.test.mjs
node _catalogue_preview/compile.mjs /tmp/collection-preview
node _catalogue_preview/tools/check-production.mjs /path/to/base_site /path/to/pr_site 5a5bbf3 HEAD
python3 _tools/tests/collector-browser.py /path/to/pr_site
python3 -B _tools/tests/collection-browser.py /path/to/pr_site /path/to/pre-pr-38-site
```

### Optional watch photo fields

Version 1 of the shared backup and version 2 of the earlier Vault backup also
accept a `photo_id` and `matched_by`. The photo ID is a local manifest key.
`matched_by` is `catalogue`, `you`, or `none`. A declined identification
stays declined after reload and restore. `collection` and `specs` are optional
plain text fields used for the model family and the catalogue details. The two
photo fields are included in CSV exports when present. Use JSON to restore a
collection. Older backups may omit every new field.
