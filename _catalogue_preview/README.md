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
