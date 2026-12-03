# Local catalogue preview

Build the site with the Pages builder, then pass that output to the preview server.

```sh
node _catalogue_preview/serve.mjs /path/to/built/site
```

Open `http://127.0.0.1:4173/_preview/catalogue/`. The preview is unpublished and stays on loopback.

The page has one Brand dropdown, one Model name or number box and one Search button. When more than one match exists, selection continues one step at a time: Brand, then Model, then Reference, then Configuration. Choice lists are built from every match, not just the first page of hits. Only the next step is shown, with one clear button for each choice. A long list shows a page of choices at a time, with Show more, Back and Start over. The status names the number of watches and models or references, and does not ask for a narrower search when the full choice list is available.

## Evidence

Brand files contain source records and the review queue. The shared register in `sources.json` preserves the original sources. Each new eligible identity needs a null reviewer, a date, an exact maker address on the allowlist and a short page excerpt with both literal identity fields. Record an automated read as an assigned evidence observation with a `source read` flag in the review sheet. A held observation uses `needs_source` and the review sheet label `needs check`. Human review is still pending. Existing eligible records from Phase One retain their earlier preview status. The preview shows those records with their original source links. Imported identities stay labelled unreviewed.

Generate the review sheets or run the offline fixtures with:

```sh
node _catalogue_preview/tools/review-sheets.mjs
node --test _tools/tests/*.test.cjs _catalogue_preview/*.test.mjs
```

The maintenance reader accepts a brand and one or more HTTPS page addresses from its allowlist. It consults robots.txt, waits between requests and stops on an access error or restriction. It prints text for a local evidence review. After a stop, record the address, date and reason in the brand file. Keep the reader outside the build and CI.

## Timepiecepedia

The local preview includes a CC0 identity snapshot. The [data review](reports/open-database.md) links the pinned CSV and records the import counts and exclusions. To reproduce the snapshot, download that exact CSV and run `python _catalogue_preview/tools/import-open-database.py /path/to/references.csv`. The importer checks its SHA256 before generating the snapshot and report. Compilation and tests use the checked in snapshot offline.

Choose a brand to search its imported references and eligible original records. The dropdown includes brands with at least one eligible identity. The open dataset appears with its evidence flag and a null reviewer. The original preview records take priority.

## Data foundation

`foundation-schema.json` and `foundation.mjs` define the lasting identity model and the private stores that stay off the public preview. Build the foundation from seed records and imported identities with `buildFoundation`. Fields may be empty. Every imported field is stored as `unreviewed` until a person reviews it.

Stable unique IDs:

- Brand: `brand:{name}`
- Model or collection: `model:{brand}:{model}`
- Reference: `reference:{brand}:{reference}`
- Configuration: the existing configuration ID when one exists, otherwise `config:{brand}:{reference}:{feature}`

Identity records may also hold, with a source URL, verification date and review status on each field:

- Reference aliases, alternate formats and collector nicknames
- Production years, generation, discontinued and vintage flags
- Factory configuration: dial, bezel, bracelet, strap, case material and movement

These remain in separate stores and are never written into the compiled preview:

- Price history records
- Private ownership records, including purchase price, condition and service history
- Image records, including credit and permission
- Commercial inventory records

`assertPublicPreviewPayload` rejects those private keys if they appear in a preview file. The preview itself shows no prices, photographs or technical specifications.

## Preview release

The compiler emits a manifest, search indexes and detail shards under the local preview route. It verifies payload sizes and replaces the manifest last. The browser checks file sizes and hashes. The previous local release supports fallback when a catalogue file fails to load. The compiler blocks public release. The loopback server retains the unpublished headers and the production build excludes the preview.

## Supplied maker identities

When the maker CSV is available, run:

```sh
python3 _catalogue_preview/tools/import-maker-identities.py _catalogue_preview/open_database/maker_identities.csv
```

The CSV needs brand, model name, reference, source URL and read date columns. The importer keeps identity fields only, counts duplicate brand and reference pairs, and records the supplied maker read date with no human reviewer. Run the offline fixtures again after importing. The loopback catalogue prefers maker identities over duplicate open records while preserving the original preview seeds. Matching modern Christopher Ward band variants share one result. Each original reference still finds that result. The importer does not confirm manufacturer facts or enable publication.

## My Collection

After a watch is identified, tap Add to My Collection, then Save. The card then shows In My Collection ✓ (View); a second copy of the same watch is only saved after Already in your collection. Add another? is confirmed. Optional details (age, date, price paid, own estimate, condition, box and papers, next service, notes) stay folded away and can be skipped. Choice steps offer Not sure, save what I know. Add a watch by hand covers vintage, partial and unidentified watches; every field may be left blank or set to Not sure.

My Collection opens as a simple dashboard: one Add a Watch button, the number of watches, the total you paid, your own estimate, service reminders and the list of My Watches. Tap a watch to see every detail and to edit or delete it. The money totals add up only the amounts the owner typed, show Not entered when none were typed and say how many watches they cover; nothing is looked up, estimated or sent anywhere. A service reminder appears when a watch's own Next service date is past or within 90 days; otherwise the dashboard says Nothing due. Last service date is an optional field next to it.

The collection is stored only in this browser under `mrtictoctalk:my-collection`, with one earlier copy under `mrtictoctalk:my-collection:previous`. There is no account and nothing is sent over the network. Watches already in the site's Collector Vault (`mrtictoctalk:/collector-vault/:v2`) appear on first open and are copied on the first save; the Vault copy is never changed. Records are copied one by one with the Vault's own text limits (condition and box and papers 120 characters, notes 5,000). A record that cannot be read is skipped and named on the My Collection page; it stays in the Vault, or is kept aside unchanged in this page's own store and included in backups. A newer or unreadable store as a whole is left untouched and the page refuses to write over it. Download a backup saves a JSON file; Restore from a backup only adds watches and keeps the ones already saved. Collector Vault backups can be restored too. Backup files over 16 MB, or files that are not a backup, are refused with a plain message and nothing changes. The backup reminder clears only after the download starts. The page reminds people that clearing browser data erases the collection.

`collection-store.mjs` and `collection.mjs` load only when a collection button is pressed, so they have their own script budget and do not slow the first search.

## Database validation

```sh
node _catalogue_preview/tools/validate-database.mjs
```

This audits all 41,249 searchable records and writes `reports/database-validation.md` and `reports/questionable-records.csv`. It never deletes, merges or verifies a record.

## Exact identifiers

When Search is pressed, a term with a digit must match a whole identifier, or stop where letters change to digits or back. C1, C 1 and C-1 find C1 watches and never C12 watches; 126710 still finds 126710BLNR. While typing, suggestions also show partial numbers (1267, SRPD5, M79, SBGM22) after any exact ones. A number that is not found gets a number message, not a shorter-name hint.

## Public release (draft)

Only records verified against the maker's own page can be published. `verified/rolex.json` holds them; `node _catalogue_preview/tools/ingest-verified.mjs <extract folder> <verification csv>` creates it from the official extracts and a second pass, keeping only rows where every compared field matched (`reports/verified-rolex.md` lists the rest). `ingest-verified.mjs` also needs each documented human review file, `--review=<csv>@<YYYY-MM-DD>` (repeat the flag), and stores a `human_review` entry (reviewed, verdict, file, date) on every record; without one the record is held, and the public build refuses any record that lacks it. `node _catalogue_preview/public-build.mjs` then writes the public page to `/watch-search/` (Find a Watch). The build stops with an error, rather than skipping, if a record is not verified, comes from outside the maker's website, carries any price or internal field, or mentions fixture data. Everything else in this folder stays internal: Jekyll does not publish folders that start with an underscore, and the preview compiler still refuses a public release. Test fixtures live in `fixtures/verified-ingest/` and are never published. `tools/check-public.py` checks the built page in a browser and `tools/compare-sites.py` compares two Jekyll builds.

`tools/check-production.mjs` runs in the pull request checks. It always keeps preview paths out of the built site and requires `/watch-search/` to equal the verified source; a pull request that changes anything under `_catalogue_preview/` or `watch-search/` may change nothing else on the site. Unrelated pull requests are not limited by the catalogue rules. See `reports/PHASE_STATUS.md` for the phase status.
