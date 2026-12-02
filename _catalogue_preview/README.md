# Local catalogue preview

This folder is excluded from the production build. The preview page also declares `published: false` and `sitemap: false`. The local server serves the preview only on loopback and provides no shared preview.

## Run locally

Build the site with the same Pages builder used by the pull request checks. Pass the resulting site directory to the loopback server.

```sh
node _catalogue_preview/serve.mjs /path/to/built/site
```

Open `http://127.0.0.1:4173/_preview/catalogue/`. Use synthetic notes, purchases and dates. The preview retains them in memory for the life of the tab. It leaves the live Vault, storage key, backups and exports alone.

Run the offline fixtures with:

```sh
node --test _tools/tests/*.test.cjs _catalogue_preview/catalogue.test.mjs
```

## Evidence and release

The source file retains the evidence classifications in the supplied plan for local examples only. A cited classification in those examples does not record a new human source review. The review queue retains the missing reviewer and read details and the recorded access block for C3. The compiler rejects public release. It emits only eligible sample identities, approved exact alias bindings and narrow source details. Price observations, owner entries, unapproved alias choices and uncleared images remain out of the projection.

The compiler checks payload budgets, writes the selected release and its rollback files, then replaces the manifest. The browser checks the selected schema version, bytes and hashes before using a payload. The starting rollback is an empty sample. Later local compilations into the same directory retain the prior sample and its manifest references.

The proposed freshness limit lives in the preview policy. Pending choices about seed limits, ambiguous historical searches, reviewers and design are left unset. Price display and shared preview are off.
