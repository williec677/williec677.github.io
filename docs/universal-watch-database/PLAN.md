---
published: false
sitemap: false
---

# Universal Watch Database

Phase 0 · Discovery and implementation plan · November 30, 2026

**Review status.** This draft covers the coordination note and the repository evidence available for review. The full Executive Product Development Directive and its Section 30 checklist were not included in that note. The numbered topics below are proposed planning topics. Mapping and checking the 20 official deliverables requires the directive itself. HYAN reviews and reports to Will. Implementation starts only after Will approves. ChatGPT owns visual design.

## 1. Purpose and boundaries

Help a visitor identify a watch, understand the evidence for an exact configuration, and optionally add the watch to their private collection. Different bracelets, bezels, dials and historical generations can carry different evidence. An unknown reference is a legitimate outcome.

Keep all existing URLs, articles, affiliate disclosures, and protected image folders. Use plain language and leave dash punctuation out of interface copy. Use no personal surname for the site author. Phase 0 changes this document only. The future catalogue has no checkout, inventory claims, or commercial integrations. Acquire evidence through permitted sources and direct review. Keep source claims, editorial notes, and collector supplied data distinct.

## 2. Audit scope and baseline

The audit uses `main` at `a7310190d3d9c413cd8358c53096c276872c6682`. This includes merged PR #14 and the later Sotheby’s news post. Draft PR #13 at `deef1ac811930c8dc431df1a7ee3b20246fe60f8` is a separate comparison. Its search and data are proposals and remain unmerged. The table reports checked in bytes and reproducible gzip bytes, using Python gzip with a zero timestamp. The numbers describe the checked in files.

| Path or surface | What exists on the audited revision | Consequence for Phase One |
| --- | --- | --- |
| [Collector Vault](../../collector-vault/index.html) and [vault-store.js](../../assets/js/vault-store.js) | Version 2 local register under `mrtictoctalk:/collector-vault/:v2`. Purchase and estimate amounts use integer USD cents. Each watch has a stable private ID, service history, notes, and dates. | The public catalogue needs a separate schema and release version. Keep local data and IDs intact. |
| [Vault actions](../../assets/js/collector-vault.js) and [register](../../assets/js/vault-register.js) | Add, edit, delete, filters, charts and reminders work locally. JSON is the complete backup. Version 2 import has a 16 MiB ceiling. Merge keeps existing IDs. Replace and clear confirm first. CSV exports spreadsheet data and neutralizes formula cells. Register research joins normalized brand and bare reference locally. | Do not join prices by bare reference when configurations differ. Keep JSON and CSV behavior and calculator handoff. |
| [Retail](../../_data/market/retail.json), [editorial](../../_data/market/editorial.json), [auctions](../../_data/market/auctions.json) | Retail has 7 observations including one historical row, 2,731 bytes raw and 771 gzip. Editorial has 10 rows, 3,329 raw and 775 gzip. Auctions are empty, 3 raw and 23 gzip. Rows carry an ID, source and check date. | Treat prices as dated observations. Publish only when their exact configuration and evidence agree. Preserve links to articles. |
| [Market Intelligence](../../market-intelligence/index.html) and [market-explorer.js](../../assets/js/market-explorer.js) | Main embeds the catalogue in the page and filters existing rows through an all terms substring match. Main has no market alias data file. The script is 7,998 raw and 2,659 gzip bytes. | Retain the permalink. The current search is a baseline, with the draft providing the proposed form. |
| [Draft PR #13](https://github.com/williec677/williec677.github.io/pull/13) | Brand, model field, Search, clear and a live count. Draft retail has 16 observations including the historical row, 6,178 raw and 1,294 gzip. Its 9 alias groups are 1,334 raw and 458 gzip. The script is 10,291 raw and 3,262 gzip. It has typo tolerance, article photo results and a three observation threshold for charts. | Keep useful interaction patterns as a proposal. Replace the family alias resolver and bare reference price association before launch. |
| [Strap Finder](../../strap-finder/index.html) and [strap data build](../../_tools/build_strap_data.py) | `straps.json` has 76 rows, 83,339 raw and 11,015 gzip. Rows use stable IDs, reference lists, case and lug data, fit type, sources and notes. `strap_sizes.json` is 2,406 raw and 843 gzip, `strap_picks.json` is 27,951 and 1,848, and `strap_styles.json` is 3,160 and 637. | Crosswalk an existing strap ID only to a checked compatible reference or case. Preserve special fits and differing case or bracelet details. |
| [Ownership Calculator](../../tools/ownership-calculator/index.html) and [script](../../assets/js/ownership-calculator.js) | Uses a one time session storage handoff from the Vault for purchase and one time costs. Computes totals locally using purchase, costs, years and optional resale amounts. Script is 2,082 raw and 849 gzip. | Leave purchase amounts and personal estimates user controlled. The catalogue price cannot fill or replace either automatically. |
| [Image sources](../../_data/image_sources.json) and [watch image mappings](../../_data/watch_images.json) | Source metadata is 46,320 raw and 8,973 gzip, with 38 watch, 14 strap and 24 post entries. The 29 watch image mappings are 6,848 raw and 1,076 gzip. Several images represent a family, comparison or editorial illustration. | Preserve the source files and require separate evidence for an exact configuration mapping. |
| [PR checks](../../.github/workflows/pr-checks.yml), [Pages workflow](../../.github/workflows/pages.yml) and [test suite](../../_tools/tests/) | PR checks build base and PR with the Pages builder and compare protected changes, URLs, broken links, output size and accidental indexing changes. Browser and Node suites exist in the repo. Phase One adds the proposed nickname fixtures. Production builds and deploys separately. | Add permanent accuracy checks to the PR workflow in Phase One only. Keep the production workflow untouched. |

## 3. Phase One scope

Use a reviewed collection of modern, discontinued, and vintage examples. Start with the exact entries in the seed list below. Keep the existing Market Intelligence and Collector Vault URLs, and make a reviewed catalogue useful even when it cannot identify a watch. Continue to let a visitor add a watch manually. Link relevant existing articles without changing the articles or their images. Exclude purchase flows, subscriptions, public collection profiles, automated valuations, and unsupported production claims. Leave any candidate that fails verification in the review queue.

## 4. Identity and keys

Model family groups references. A reference combines the maker and the maker’s reference string. A configuration belongs to exactly one reference and describes the particular bracelet, bezel, dial, and generation when known. Maker product codes are stored verbatim and indexed separately. Use opaque stable IDs in production, with a separately maintained display name. The readable IDs in the examples illustrate the relationships. Assign aliases directly to the configuration ID. A historical generation or configuration can record partial evidence without inheriting every specification on the family.

User entered text and identification confidence belong to private records. For an unidentified item, use a private ID and an optional search lead. Avoid assigning it a public reference or attaching a price, image, or claim of authenticity based on appearance.

## 5. Versioned schema

Use a manifest with `schema_version`, `catalog_version`, a UTC publication timestamp, file paths, content hashes and byte sizes. Increase the schema major version for incompatible changes and give a visible fallback for unsupported versions. Publish the manifest last after validating every file. Keep the preceding catalogue release available for rollback.

The example records below use a compact field representation of `[status, value, source_ids]`. The production representation can use named properties `status`, `value` and `source_ids`. `verified` means the cited source supports the stated fact at the stated scope. `unknown` means no value is asserted. `needs_source` is a review lead and must never appear as a verified specification. `PLAN` marks proposed system identifiers or policy, never a manufacturer claim. An observation or date range in one field is treated as a single claim. Exact date, approximate year, and observed delivery are different kinds of evidence.

| Record | Required fields |
| --- | --- |
| Watch entry | Entry type, identity and family, maker reference, configurations, generations, publication state, and optional editorial paths. |
| Configuration | Configuration ID, maker product code, bracelet, bezel, dial, movement, case size, lifecycle and market, production coverage, aliases, images and prices. Unknown fields stay explicit. |
| Source | ID, public URL or controlled reference, publisher, evidence type, date reviewed, permissions for reuse, scope, notes on conflicts, and review decision. |
| Price observation | Configuration ID, type, market, ISO currency, integer minor units, date checked or observed, source, and verified state. Distinguish manufacturer list price, explicit MSRP and historical observations. |
| Asset | Configuration ID, exact maker evidence, local path, credit, permission evidence, alt text and review state. A family image remains an editorial asset. |
| Alias | Normalized text, original text, explicit configuration ID, evidence and review state. An ambiguous phrase is a prompt to choose among individually checked configurations, with no direct price card. |
| Fit or article association | Existing tool or post ID and URL, relationship type, supported reference or configuration, evidence, and review state. |

## 6. Evidence rules

Use official brand pages and brand documents for current configuration and price. For a historical item, an original manufacturer document or a public primary catalogue for a documented specimen can substantiate only the particular claim it identifies. Where a catalogue describes a manufacturer extract, record the scope of the extract and that the catalogue is reporting it. Do not infer authenticity, production start or end, or an original bracelet from a specimen date. Register editorial leads separately. Record a conflicting date or variant as `needs_source` and keep the public display limited to verified facts.

Keep exact market and currency on every price. Display the maker list price label if the source shows a price without naming it MSRP. Only an explicitly sourced MSRP can use that label. When a listing is unavailable, expired or no longer applies to the configuration, suppress the current price. Never derive a current value from an auction result or from a family member. History groups observations by exact configuration and comparable market, currency and observation type. Keep the existing minimum of three dated observations before showing a history chart. A bare reference with multiple prices may show configuration choices, with a price shown only alongside the matching configuration. No quote is an offer or inventory status.

## 7. Nickname decisions

| Query | Required exact result or review behavior | Evidence and limits |
| --- | --- | --- |
| Coke | Rolex 16710 with red and black bezel. Historical coverage only. | [Documented Coke lot](https://www.sothebys.com/en/buy/auction/2023/fine-watches-10/gmt-master-ii-coke-reference-16710-a-stainless) |
| Pepsi | Rolex 16710 with red and blue bezel. Historical coverage only. Steel 126710BLRO is discontinued from the US catalogue under the directive. Neither it nor a current watch appears as the price result for Pepsi. | [Documented Pepsi lot](https://www.sothebys.com/en/buy/auction/2021/important-watches-part-ii-2/pepsi-gmt-master-ii-ref-16710-stainless-steel-dual) · [Rolex US catalogue](https://www.rolex.com/en-us/watches/gmt-master-ii/all-models) |
| Batman | 126710BLNR Oyster, product `m126710blnr-0003`. | [Exact Rolex US page](https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-0003) |
| Batgirl | 126710BLNR Jubilee, product `m126710blnr-0002`. | [Exact Rolex US page](https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-0002) |
| Hulk | 116610LV with green bezel and green dial. Discontinued. No current price. | [Documented Hulk lot](https://www.sothebys.com/en/buy/auction/2025/fine-watches-5/reference-116610lv-submariner-hulk-a-stainless) |
| Kermit | 16610LV with green bezel and black dial. Discontinued. No current price. | [Sotheby’s reference evidence](https://www.sothebys.com/en/articles/how-to-start-collecting-the-rolex-submariner) |
| Paul Newman | Historical exotic dial coverage only. An individually documented 6239 exotic dial is a seed. Other verified variants require explicit choices. No present Daytona price. | [Documented 6239 lot](https://www.phillips.com/detail/rolex/218255) |
| Starbucks | 126610LV with green bezel, black dial and Oyster bracelet, product `m126610lv-0002`. | [Exact Rolex US page](https://www.rolex.com/en-us/watches/submariner/m126610lv-0002) |
| Sprite | 126720VTNR with green and black bezel, left side crown, and the exact Oyster configuration `m126720vtnr-0001` as the first checked candidate. If the visitor specifies a different bracelet, require an exact checked configuration. | [Exact Rolex US page](https://www.rolex.com/en-us/watches/gmt-master-ii/m126720vtnr-0001) |
| Root Beer | 126711CHNR with brown and black bezel and Oyster bracelet, product `m126711chnr-0002`. | [Exact Rolex US page](https://www.rolex.com/en-us/watches/gmt-master-ii/m126711chnr-0002) |
| Bruce Wayne | 126710GRNR with grey and black bezel, with `m126710grnr-0004` Oyster as the first checked configuration. Resolve any specified bracelet separately. | [Exact Rolex US page](https://www.rolex.com/en-us/watches/gmt-master-ii/m126710grnr-0004) |

Collector names express search intent. They are not official Rolex labels. Normalize case, accents, and separator punctuation for matching without replacing the original reference string. If an explicit bracelet, bezel, date or reference conflicts with a nickname, offer a choice or no exact result. Rolex has no current Coke in the US catalogue. A query for Coke shows only historical 16710 coverage. Keep broad terms such as Speedy, PRX and Black Bay 58 useful as text queries that can list verified configurations, without mapping those terms to a single one by assumption.

## 8. Source register for the examples

| ID | Source and scope |
| --- | --- |
| R1 | [Rolex US Oyster 126710BLNR](https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-0003), exact watch and bracelet, USD list price checked November 30, 2026. |
| R2 | [Rolex US Jubilee 126710BLNR](https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-0002), exact watch and bracelet, USD list price checked November 30, 2026. The page’s title uses Oyster as a case designation. Its bracelet specification says Jubilee. |
| R3 | [Rolex GMT history brochure](https://newsroom-content.rolex.com/-/media/project/rolex/newsroom/rolex/rolex-newsroom-int/2024-04/gmt-master-ii/documents/brochures/03_gmt-master-ii_brochure_english.pdf#page=36), family timeline context. Exact 16710 configuration boundary dates still need scoped factory evidence. |
| R4 | [Sotheby’s Coke 16710 circa 1995](https://www.sothebys.com/en/buy/auction/2024/fine-watches/gmt-master-ii-coke-reference-16710-montre-bracelet), documented specimen and the three bezel choices in the catalogue. |
| R5 | [Sotheby’s Pepsi 16710 circa 2002](https://www.sothebys.com/en/buy/auction/2021/important-watches-part-ii-2/pepsi-gmt-master-ii-ref-16710-stainless-steel-dual), documented specimen. |
| R6 | [Sotheby’s 16710 circa 2006](https://www.sothebys.com/en/buy/auction/2023/fine-watches-7/gmt-master-ii-reference-16710-a-stainless-steel), later specimen and plain black as a listed bezel choice. |
| R7 | [Sotheby’s 16710 with calibre 3186](https://www.sothebys.com/en/buy/auction/2026/fine-watches-pf2660/gmt-master-ii-pepsi-reference-16710-montre), catalogue reports the 1989 introduction and records a later movement example. The full transition dates need more evidence. |
| O1 | [Phillips 145.022 68](https://www.phillips.com/detail/omega/132534), identifies the transitional steel specimen and reports the 1968 to early 1969 period. |
| O2 | [Phillips 145.022 69 with archive extract](https://www.phillips.com/detail/omega/CH080221/209), documents the variant and reports delivery in August 1970 for that specimen. |
| O3 | [Swatch Group Speedmaster anniversary material](https://www.swatchgroup.com/en/services/archive/2019/speedmaster-apollo-11-50th-anniversary), manufacturer group context for a gold BA 145.022. Steel production bounds require their own evidence. |
| O4 | [Christie’s 1954 Seamaster with Omega extract](https://www.christies.com/en/lot/lot-5892866), evidence a Seamaster existed in the decade. Its 2576 reference belongs to that specimen alone. |
| C1 | [Casio US F-91W-1](https://www.casio.com/us/watches/casio/product.F-91W-1/), exact US product and design identity. |
| C2 | [Casio US best sellers](https://www.casio.com/us/watches/best-sellers/), the same F-91W-1 at $29.95 as a listed US price, checked November 30, 2026. |
| J1 | [Journal 16710 guide](../../_posts/2026-11-02-rolex-gmt-master-ii-16710-buyers-guide.md), a lead for the final transition dates. |
| J2 | [Journal 145.022 guide](../../_posts/2026-11-17-omega-speedmaster-145-022-buyers-guide.md), a lead for the later caseback markings and generation details. |
| W | Will’s coordination note, authoritative for the required nickname mappings and the Phase One scope. |
| PLAN | Proposed catalogue identifiers and presentation policy. |

No catalogue photos are approved by this planning document. Historical catalogue images and manufacturer artwork may have different reuse terms. Record permission separately from identity evidence. Do not obtain restricted material by bypassing a block. The Omega brand site was access restricted during this audit, so the plan uses the parent group, public primary auction records and any described archive extract only within its stated scope.

## 9. Complete example records

These examples are review material. Fields marked `needs_source` stay out of verified results. Auction specimen dates are evidence about those specimens. Assembly dates require evidence in addition to a marking such as `145.022-69`.

```yaml
examples:
  - schema_version: ["verified", 1, ["PLAN"]]
    id: ["verified", "rolex-126710blnr", ["PLAN"]]
    entry_type: ["verified", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R1", "R2"]]
    family: ["verified", "GMT Master II", ["R1", "R2"]]
    reference: ["verified", "126710BLNR", ["R1", "R2"]]
    configurations:
      - id: ["verified", "rolex-126710blnr-oyster", ["PLAN"]]
        maker_product_code: ["verified", "m126710blnr-0003", ["R1"]]
        bracelet: ["verified", "Oyster", ["R1"]]
        bezel: ["verified", "Blue and black ceramic", ["R1"]]
        dial: ["verified", "Black", ["R1"]]
        movement: ["verified", "3285", ["R1"]]
        case_diameter_mm: ["verified", 40, ["R1"]]
        lifecycle: ["verified", "current", ["R1"]]
        market: ["verified", "US", ["R1"]]
        production_coverage: ["unknown", null, []]
        aliases: ["verified", ["Batman"], ["W", "R1"]]
        image: ["needs_source", null, ["R1"]]
        price: ["verified", {"type": "maker_list_price", "market": "US", "currency": "USD", "amount_minor": 1180000, "checked_on": "2026-11-30"}, ["R1"]]
      - id: ["verified", "rolex-126710blnr-jubilee", ["PLAN"]]
        maker_product_code: ["verified", "m126710blnr-0002", ["R2"]]
        bracelet: ["verified", "Jubilee", ["R2"]]
        bezel: ["verified", "Blue and black ceramic", ["R2"]]
        dial: ["verified", "Black", ["R2"]]
        movement: ["verified", "3285", ["R2"]]
        case_diameter_mm: ["verified", 40, ["R2"]]
        lifecycle: ["verified", "current", ["R2"]]
        market: ["verified", "US", ["R2"]]
        production_coverage: ["unknown", null, []]
        aliases: ["verified", ["Batgirl"], ["W", "R2"]]
        image: ["needs_source", null, ["R2"]]
        price: ["verified", {"type": "maker_list_price", "market": "US", "currency": "USD", "amount_minor": 1200000, "checked_on": "2026-11-30"}, ["R2"]]
    generations: ["verified", [], ["PLAN"]]
    publication: ["verified", "seed_after_approval", ["PLAN"]]
    article_paths: ["verified", ["/rolex-gmt-master-ii-16710-buyers-guide/"], ["PLAN"]]
  - schema_version: ["verified", 1, ["PLAN"]]
    id: ["verified", "rolex-16710", ["PLAN"]]
    entry_type: ["verified", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R4", "R5", "R6"]]
    family: ["verified", "GMT Master II", ["R4", "R5", "R6"]]
    reference: ["verified", "16710", ["R4", "R5", "R6"]]
    configurations:
      - id: ["verified", "rolex-16710-red-black", ["PLAN"]]
        maker_product_code: ["unknown", null, []]
        bracelet: ["unknown", null, []]
        bezel: ["verified", "Red and black", ["R4"]]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["verified", "discontinued", ["W"]]
        market: ["unknown", null, []]
        production_coverage: ["verified", {"specimen_year": 1995, "precision": "circa"}, ["R4"]]
        aliases: ["verified", ["Coke"], ["W", "R4"]]
        image: ["needs_source", null, ["R4"]]
        price: ["unknown", null, []]
      - id: ["verified", "rolex-16710-red-blue", ["PLAN"]]
        maker_product_code: ["unknown", null, []]
        bracelet: ["unknown", null, []]
        bezel: ["verified", "Red and blue", ["R5"]]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["verified", "discontinued", ["W"]]
        market: ["unknown", null, []]
        production_coverage: ["verified", {"specimen_year": 2002, "precision": "circa"}, ["R5"]]
        aliases: ["verified", ["Pepsi"], ["W", "R5"]]
        image: ["needs_source", null, ["R5"]]
        price: ["unknown", null, []]
      - id: ["verified", "rolex-16710-black", ["PLAN"]]
        maker_product_code: ["unknown", null, []]
        bracelet: ["unknown", null, []]
        bezel: ["verified", "Plain black option", ["R4", "R6"]]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["verified", "discontinued", ["W"]]
        market: ["unknown", null, []]
        production_coverage: ["unknown", null, []]
        aliases: ["verified", [], ["PLAN"]]
        image: ["needs_source", null, ["R6"]]
        price: ["unknown", null, []]
    generations:
      - period_id: ["verified", "16710-introduction", ["PLAN"]]
        proposed_years: ["needs_source", {"start": 1989, "end": null}, ["R3", "R7"]]
        observed_evidence: ["verified", "Catalogue reports introduction in 1989", ["R7"]]
      - period_id: ["verified", "16710-earlier-and-middle-samples", ["PLAN"]]
        proposed_years: ["unknown", null, []]
        observed_evidence: ["verified", {"sample_years": [1995, 2002], "precision": "circa"}, ["R4", "R5"]]
      - period_id: ["verified", "16710-final-transition", ["PLAN"]]
        proposed_years: ["needs_source", {"start": 2007, "end": 2008}, ["J1"]]
        observed_evidence: ["verified", "Catalogue documents a circa 2006 specimen and a separate later movement example", ["R6", "R7"]]
    publication: ["verified", "seed_verified_identity_only", ["PLAN"]]
    article_paths: ["verified", ["/rolex-gmt-master-ii-16710-buyers-guide/"], ["PLAN"]]
  - schema_version: ["verified", 1, ["PLAN"]]
    id: ["verified", "omega-st-145022", ["PLAN"]]
    entry_type: ["verified", "reference", ["PLAN"]]
    maker: ["verified", "Omega", ["O1", "O2"]]
    family: ["verified", "Speedmaster Professional", ["O1", "O2"]]
    reference: ["verified", "ST 145.022", ["O1", "O2"]]
    configurations:
      - id: ["verified", "omega-st-145022-68", ["PLAN"]]
        maker_product_code: ["verified", "ST 145.022-68", ["O1"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["verified", "vintage", ["W"]]
        market: ["unknown", null, []]
        production_coverage: ["needs_source", {"start": 1968, "end": 1969, "end_precision": "early"}, ["O1"]]
        aliases: ["unknown", null, []]
        image: ["needs_source", null, ["O1"]]
        price: ["unknown", null, []]
      - id: ["verified", "omega-st-145022-69", ["PLAN"]]
        maker_product_code: ["verified", "ST 145.022-69", ["O2"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["verified", "vintage", ["W"]]
        market: ["unknown", null, []]
        production_coverage: ["verified", {"specimen_delivery": "1970-08-26"}, ["O2"]]
        aliases: ["unknown", null, []]
        image: ["needs_source", null, ["O2"]]
        price: ["unknown", null, []]
      - id: ["verified", "omega-st-145022-71", ["PLAN"]]
        maker_product_code: ["needs_source", "ST 145.022-71", ["J2"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["needs_source", "vintage", ["J2"]]
        market: ["unknown", null, []]
        production_coverage: ["needs_source", null, ["J2"]]
        aliases: ["unknown", null, []]
        image: ["needs_source", null, ["J2"]]
        price: ["unknown", null, []]
      - id: ["verified", "omega-st-145022-74", ["PLAN"]]
        maker_product_code: ["needs_source", "ST 145.022-74", ["J2"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["needs_source", "vintage", ["J2"]]
        market: ["unknown", null, []]
        production_coverage: ["needs_source", null, ["J2"]]
        aliases: ["unknown", null, []]
        image: ["needs_source", null, ["J2"]]
        price: ["unknown", null, []]
      - id: ["verified", "omega-st-145022-76", ["PLAN"]]
        maker_product_code: ["needs_source", "ST 145.022-76", ["J2"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["needs_source", "vintage", ["J2"]]
        market: ["unknown", null, []]
        production_coverage: ["needs_source", null, ["J2"]]
        aliases: ["unknown", null, []]
        image: ["needs_source", null, ["J2"]]
        price: ["unknown", null, []]
      - id: ["verified", "omega-st-145022-78", ["PLAN"]]
        maker_product_code: ["needs_source", "ST 145.022-78", ["J2"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["needs_source", "vintage", ["J2"]]
        market: ["unknown", null, []]
        production_coverage: ["needs_source", null, ["J2"]]
        aliases: ["unknown", null, []]
        image: ["needs_source", null, ["J2"]]
        price: ["unknown", null, []]
    generations:
      - period_id: ["verified", "145022-transitional", ["PLAN"]]
        proposed_years: ["needs_source", {"start": 1968, "end": 1969, "end_precision": "early"}, ["O1"]]
        observed_evidence: ["verified", "Documented steel 68 configuration", ["O1"]]
      - period_id: ["verified", "145022-69-variants", ["PLAN"]]
        proposed_years: ["unknown", null, []]
        observed_evidence: ["verified", "Archive extract reported for one August 1970 delivery", ["O2"]]
      - period_id: ["verified", "145022-later-variants", ["PLAN"]]
        proposed_years: ["needs_source", null, ["J2"]]
        observed_evidence: ["needs_source", "71, 74, 76 and 78 markings are research leads", ["J2"]]
    publication: ["verified", "seed_verified_identity_only", ["PLAN"]]
    article_paths: ["verified", ["/omega-speedmaster-145-022-buyers-guide/"], ["PLAN"]]
  - schema_version: ["verified", 1, ["PLAN"]]
    id: ["verified", "sample-omega-seamaster-unknown", ["PLAN"]]
    entry_type: ["verified", "private_identification_example", ["PLAN"]]
    maker: ["needs_source", "Omega", ["W"]]
    family: ["needs_source", "Seamaster", ["W"]]
    reference: ["unknown", null, []]
    configurations:
      - id: ["verified", "sample-unidentified-configuration", ["PLAN"]]
        maker_product_code: ["unknown", null, []]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["unknown", null, []]
        market: ["unknown", null, []]
        production_coverage: ["needs_source", {"decade": "1950s", "basis": "owner estimate"}, ["W"]]
        aliases: ["unknown", null, []]
        image: ["unknown", null, []]
        price: ["unknown", null, []]
    generations: ["verified", [], ["PLAN"]]
    publication: ["verified", "private_only", ["PLAN"]]
    article_paths: ["verified", [], ["PLAN"]]
  - schema_version: ["verified", 1, ["PLAN"]]
    id: ["verified", "casio-f91w", ["PLAN"]]
    entry_type: ["verified", "reference", ["PLAN"]]
    maker: ["verified", "Casio", ["C1"]]
    family: ["verified", "F-91W", ["C1"]]
    reference: ["verified", "F-91W-1", ["C1"]]
    configurations:
      - id: ["verified", "casio-f91w-1", ["PLAN"]]
        maker_product_code: ["verified", "F-91W-1", ["C1"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["verified", "Digital display", ["C1"]]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["verified", "current", ["C1", "C2"]]
        market: ["verified", "US", ["C1", "C2"]]
        production_coverage: ["unknown", null, []]
        aliases: ["verified", [], ["PLAN"]]
        image: ["needs_source", null, ["C1"]]
        price: ["verified", {"type": "maker_list_price", "market": "US", "currency": "USD", "amount_minor": 2995, "checked_on": "2026-11-30"}, ["C2"]]
    generations: ["verified", [], ["PLAN"]]
    publication: ["verified", "seed_after_approval", ["PLAN"]]
    article_paths: ["verified", [], ["PLAN"]]
```

An unidentified 1950s Seamaster stays a private example. The 1954 reference 2576 in O4 can be a separate public catalogue candidate, but the example never inherits its reference, price or image. For the 16710, the proposed final transition dates are research leads alongside the observed specimens. For the Speedmaster, later suffixes are separate records so each can be reviewed independently.

## 10. First verified seed coverage

A verified historical identity can be released with incomplete generations and no price. This is the reviewed starting set, subject to editorial signoff for each cited field.

| Cohort | First entries and coverage | Official or primary source |
| --- | --- | --- |
| Modern | Rolex 126710BLNR Oyster and Jubilee. Two current US observations, $11,800 and $12,000 respectively. | R1, R2 |
| Modern | Rolex 126710GRNR Oyster, 126610LV Oyster, 126720VTNR Oyster and 126711CHNR Oyster. Configuration identity verified. Price requires its own reviewed observation. | Exact Rolex product pages in the nickname decisions table |
| Modern | Casio F-91W-1. Exact digital watch identity and $29.95 maker list price. | C1, C2 |
| Discontinued | Rolex 16710 Coke, Pepsi and black bezel options. Catalogue evidence supports the options. Factory dates remain pending where specified. | R3 to R7 |
| Discontinued | Rolex 116610LV Hulk and 16610LV Kermit. Exact historical identities with the green bezel and the appropriate dial. | Primary reference evidence in the nickname decisions table |
| Historical catalogue status | Steel 126710BLRO stays out of current US price cards. The catalogue and directive establish the current display rule. Its discontinuation date needs manufacturer evidence. | [Rolex US catalogue](https://www.rolex.com/en-us/watches/gmt-master-ii/all-models) · W |
| Vintage | Steel Omega Speedmaster Professional 145.022 with documented 68 and 69 configurations. Hold later suffixes in review until their identities and individual facts are sourced. | O1, O2, O3 |
| Vintage | Documented Omega Seamaster 2576 specimen from 1954 can seed a separately reviewed identity. The general 1950s Seamaster stays a manual example. | O4 |
| Vintage | Rolex Daytona 6239 with the exotic dial as an explicit historical alias seed. | [Phillips 6239 catalogue](https://www.phillips.com/detail/rolex/218255) |

## 11. Images and protected assets

A product card may show an image only if it is cleared and the official maker source identifies that exact configuration. The record includes the credit and reuse evidence. Show a neutral branded placeholder when evidence is missing. Journal article images stay in editorial context.

The following files must never stand in for a different configuration: `rolex-submariner.webp`, `rolex-datejust.webp`, `rolex-daytona.webp`, `tissot-prx-40.webp`, and `seiko-5-sports-srpd-lineup.webp`. Family photos, comparisons, and model lineups stay in their documented editorial context. The permanent check must reject reuse outside the documented configuration mapping. Leave the protected image folders and existing image provenance intact.

## 12. Static delivery and load plan

Jekyll and segmented static JSON can carry Phase One at no additional infrastructure cost. Keep source data under `_data` or another unshipped directory. Publish small reviewed projections through Jekyll templates or a checked deterministic generator approved in Phase One. Keep evidence notes and full records out of initial HTML. No paid option is needed for this scope.

| Asset | Proposed raw budget | Proposed gzip budget | When loaded |
| --- | ---: | ---: | --- |
| Release manifest and alias pointers | 12 KiB | 4 KiB | Once on the catalogue or manual lookup screen. Cache by release. |
| Search index | 64 KiB | 20 KiB | On first lookup. Include only stable IDs, maker and model text, exact references and small routing hints. |
| Prices and configuration detail | 64 KiB per shard | 24 KiB per shard | Load the matching maker, reference prefix or selected detail shard. Limit concurrent requests to two. |
| Provenance detail | 48 KiB per shard | 16 KiB per shard | Load on request when the visitor opens the evidence. |
| New catalogue JavaScript | 30 KiB | 12 KiB | Defer on relevant pages. Use native controls and avoid dependencies. |

These are planning ceilings. The draft’s 16 retail observations and 9 alias groups total 7,512 raw bytes and 1,752 gzip bytes. The 76 row Strap Finder file is 11,015 gzip bytes. At 150 to 250 raw bytes per compact index entry, 200 entries need roughly 30 to 50 KiB before compression. At 1,000 entries the estimate is roughly 146 to 244 KiB, so split the index by maker or prefix before that volume. Use exact alias pointers to reach the relevant shard. Keep lookup local. Lazy load approved images with dimensions. Track the actual compressed size in CI.

Measure a cold search at 320px with a throttled phone profile and record bytes, time to first results and errors. Keep private watches usable when the public catalogue is unavailable. If sharding cannot meet the budgets after measurement, bring a separate architecture and cost review to Will before enabling any service.

## 13. Universal search interaction

Keep PR #13’s three controls as the proposed Phase One shell. Port the shell into approved work without merging the draft. Replace family aliases with the exact configuration resolver. Rank checked references and exact aliases above ordinary name matches. Typo tolerance can rank suggestions. It cannot identify an exact watch by itself. Show the source and check date alongside a verified price. Label historical records and unknown evidence plainly.

Keep Journal articles under their own heading. When no current match exists, show historical entries or ask the visitor to choose a configuration. Do not substitute a current family price. The announced result count distinguishes what was found. Keep explicit submit and clear actions, keyboard navigation and visible focus. Analytics may include aggregate counts without typed text.

## 14. Mobile wireframe for ChatGPT design review

**For ChatGPT design review.** This brief describes order, content and interaction. ChatGPT owns visual design and imagery.

**Universal search.** Stack Brand, Model number or name, and Search on a phone. If the reference has two bracelets, the results make that choice clear. Batman shows Oyster. Batgirl shows Jubilee. Coke shows historical 16710 coverage and matching articles. An unclear result offers a short explanation, a few tappable choices and a way to clear the search.

**Add a Watch, step 1.** Start in Collector Vault. Ask for a maker, name or model number. Offer Add manually immediately. The manual form still works when the visitor is offline or has no match.

**Add a Watch, step 2.** Show a few exact matches. Read out the maker, reference and the feature that differs, such as Oyster or Jubilee. Give the visitor an I am not sure choice. Never tell them to open a watch themselves. A vintage Seamaster with no visible reference can be saved as Omega Seamaster with the reference blank.

**Add a Watch, step 3.** Show what will be saved. Purchase amount, dates and notes remain optional and private. Keep Back, Cancel and Save predictable with a keyboard and screen reader. After saving, announce completion and return to the new record.

## 15. Data migration from PR #13

1. Read the draft additions without merging it. Convert approved retail rows into observations tied to exact configuration IDs. Retain their source dates. Convert exact decimal USD to integer cents.
2. Map Oyster only to `m126710blnr-0003` and the separately checked Jubilee to `m126710blnr-0002`. A bare 126710BLNR reference can offer both choices without picking a price.
3. Hold other draft rows until configuration, price label and territory are reviewed together. Keep the historical Grand Seiko observation separate. Keep Casio list price separate from MSRP. Cartier and current US steel 126710BLRO stay out of the initial current price set.
4. Port relevant editorial paths as context. Carry over no family alias as an exact alias. Broad terms become ordinary text discovery. Add individually sourced configuration bindings upon approval.
5. Review a migration report with admitted, rejected and deferred counts and a reason per row. Run nickname fixtures before any current price cards use the new data.

## 16. Vault compatibility and privacy

Leave the Version 2 key, backup format and record IDs unchanged. The validator rejects extra fields. A Phase One matcher can suggest a catalogue entry for old text without writing to the watch. On an explicitly confirmed modern selection, the documented maker product code fits the existing reference field and survives JSON and CSV export. Never replace an earlier bare reference automatically. When an exact historical configuration has no stable maker code, keep the owner’s reference as entered and any tentative configuration choice out of the persisted record. A later backup format review would be needed for persistent configuration links that cannot use a maker code.

Keep purchases, notes, dates, values, IDs and selections local. Public catalogue lookups use public file names and local matching. Requests, analytics and errors must exclude private text and identifiers. Keep clear and replace confirmations, CSV safety and the calculator handoff. Manual saving and exports remain available independently of catalogue availability.

## 17. Permanent accuracy gate

In Phase One, add a Node fixture step to `.github/workflows/pr-checks.yml`. Check both source and compiled catalogue. Run fixtures offline. Review rights and source availability separately. A failure must print the configuration, field and reason. Keep the production workflow intact.

| Fixture | Expected outcome |
| --- | --- |
| Coke, Pepsi, Hulk, Kermit and Paul Newman | Exact supported historical records only. Zero current price cards, even if a family tag also matches. |
| Batman, Batgirl and bare 126710BLNR | Oyster at $11,800 and Jubilee at $12,000 for the dated fixtures. The bare reference offers both choices. |
| Starbucks, Sprite, Root Beer and Bruce Wayne | Exact reference and approved configuration. Unknown bracelet combinations produce a choice or no exact price. |
| Case, spacing and dash variants | Match for lookup while keeping the maker display code. Coke plus 126710BLNR yields no current match. |
| Unknown Seamaster, ambiguous alias and typo | Offer a choice or manual entry. A typo cannot identify, price or replace a private entry. |
| Wrong photo, missing rights, stale source, wrong market | Suppress the photo or price as applicable and fail the fixture. Reject the five named assets outside exact matches. |
| Maker list price, withdrawn listing, auction estimate and duplicate ID | No MSRP label for list price. No current cards for withdrawn listings or auction estimates. Reject duplicate IDs. |
| Old backup, clear, export and privacy | Same key and restorable records. Confirm destructive actions. Keep CSV safe and private data out of requests and events. |

## 18. Implementation order and validation

After approval, submit data and fixtures first, then the catalogue renderer, then optional Vault assistance. Keep each change independently reviewable and reversible. Run a production equivalent build, Node and browser suites. Include 320, 390, 768 and 1280px widths, keyboard and screen reader review, no horizontal scroll, accessible counts, and checks that private information never leaves the browser. Confirm no regression in search, images, history, Strap Finder, Ownership Calculator or the Vault. Check published URLs and protected paths using the existing workflow.

## 19. Rollback and ownership

Keep the previous catalogue manifest available. If a reviewed field is wrong, suppress that particular price, image or alias and preserve the reference, article paths and private watches. Fall back to ordinary search or manual entry if the catalogue or schema is unavailable. Record who reviewed each source and when. HYAN summarizes the findings and review gaps for Will.

## 20. Decisions awaiting review

- Reconcile these planning topics with each entry in the missing Section 30 checklist and any additional permanent rules in Will’s directive.
- Approve the seed limits, historical current price rule and how ambiguous historical queries present their choices.
- Obtain factory evidence for pending production boundaries, and approved sources for any example with an image awaiting clearance.
- Have ChatGPT review the mobile interaction brief. Obtain Will’s approval before implementation.
