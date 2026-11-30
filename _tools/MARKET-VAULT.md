# Market Desk and Collector Vault

## Add a Market Desk record

Edit the corresponding JSON array in `_data/market/`. Pages, filters, research matches and charts consume these files. Run `node --test _tools/tests/*.test.cjs` and the Pages build before submitting changes.

* Give each record a unique, stable `id`, plus `brand`, `model`, `reference` (null if unknown), `category`, `source_url`, and a real `verified` date in YYYY-MM-DD format. Use the manufacturer's reference consistently across files. An optional `article_url` is an existing Journal permalink. Add an image only with an approved local asset and its original credit. Never copy licensed catalogue prose.
* In `retail.json`, enter the official US list price as a USD number in `price`. Verify it on the exact US manufacturer model page. Set `price_label` to `Listed US price` unless the source calls it MSRP. Use `Official MSRP` for current MSRP and `Historical official MSRP` for a dated historical MSRP. Reject sale prices, foreign-currency conversions and third-party price claims. To retain an earlier dated observation, create another ID with `historical: true`, `observed` and the official dated source. The current directory excludes historical rows.
* In `auctions.json`, enter one transaction per public auction lot. Keep the direct lot URL, `permission_url` supporting reuse, `house`, `lot`, `date`, `currency` (USD), the realized `price`, published buyer’s premium treatment in `premium`, and documented `condition` or provenance when available. For an official USD equivalent, identify that basis explicitly in the source notes. Omit estimates, unsold lots, bids, uncertain permissions and transactions without verifiable USD results. Document provenance differences before treating observations as comparable.
* In `editorial.json`, use the existing published article path in both `source_url` and `article_url`. Preserve its title, description, credit and photography. Tags, category labels and curated links determine which Market Perspectives appear.
* Verify all sources again as prices or terms change. A future URL such as `/market-intelligence/references/{stable-id}/` is reserved for references with substantial coverage. Client filters create no new indexed routes.

## Personal records

Vault version 2 stores integer USD cents or null. Purchase and personal estimate totals have independent coverage. Gain and loss require both figures for the same watch; service costs remain separate. Local reminders compare civil calendar days when the page is open. Existing version 1 records retain their original names and undated expenses; collectors supply the brand when editing. Entries are not encrypted and do not sync. JSON is the complete backup. CSV is for spreadsheets. The 16 MiB import ceiling applies to an external file; browser storage space determines the size of the local register. Merge preserves existing IDs. Replace and clear require confirmation.

The Vault never sends a private reference as a market query. Exact brand and reference matches happen locally. Approved source links come from the public catalogue. Matched images use the same fixed public image preload set for every visitor. Calculator prefill uses a path-scoped sessionStorage entry, consumed and deleted on the next calculator load in the same tab. Missing or unavailable storage falls back to a blank calculator.

## Newsletter and measurement

Both products reuse Kit form 10249343 and the site GA4 property. A successful Kit form response dispatches `ckjs:submission:complete`. The handlers validate the form and UID, send only constant signup metadata and ignore the email in the callback. Confirmation of the email address is a subsequent Kit step. The Vault isolates the embed in an opaque frame. Private Vault and calculator pages also isolate the GA4 tag in an opaque frame; the only messages containing usage events have allowlisted categorical fields. Numeric amounts, dates, notes, collection IDs and watch details have no analytics payload fields. Affiliate click tracking remains active on pages containing affiliate links.

## Local checks and future decisions

Run a full Jekyll/GitHub Pages build, then `python _tools/tests/collector-browser.py /path/to/built/site` with Chromium and Python Playwright installed. The browser tests intercept requests and never send test subscriptions or GA4 hits. The PR comparison workflow checks protected paths, generated URLs, links, added file sizes and indexing.

Future accounts would require explicit funding and scope approval, authenticated per-user authorization, encrypted transport and storage, a migration with opt-in and deletion, recovery and export controls. Paid tiers, notification delivery and licensed valuation feeds each need separate approval. This implementation provisions none of those services.
