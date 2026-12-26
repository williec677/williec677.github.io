---
published: false
sitemap: false
---

# Universal Watch Database

## Section 30 deliverable map

| Deliverable number and exact title | Where it is answered | Status |
| --- | --- | --- |
| 1. Complete audit of the existing Collector Vault and relevant website data. | [2. Audit scope and baseline](#2-audit-scope-and-baseline) | Complete |
| 2. Proposed universal watch database schema. | [5. Versioned schema](#5-versioned-schema) · [9. Complete example records](#9-complete-example-records) | Complete |
| 3. Modern and vintage reference architecture. | [Modern and vintage references](#modern-and-vintage-references) | Complete |
| 4. Historical production generation architecture. | [Historical production generations](#historical-production-generations) · [9. Complete example records](#9-complete-example-records) | Complete |
| 5. Factory configuration and nickname architecture. | [4. Identity and keys](#4-identity-and-keys) · [7. Nickname decisions](#7-nickname-decisions) | Complete |
| 6. Vintage originality and condition architecture. | [Vintage originality and condition](#vintage-originality-and-condition) | Complete |
| 7. Universal search architecture. | [13. Universal search interaction](#13-universal-search-interaction) · [12. Static delivery and load plan](#12-static-delivery-and-load-plan) | Complete |
| 8. Progressive watch selection architecture. | [Progressive watch selection](#progressive-watch-selection) | Complete |
| 9. Proposed guided vintage identification experience. | [Guided vintage identification](#guided-vintage-identification) | Complete |
| 10. Initial verified modern and vintage catalog development plan. | [10. First verified seed coverage](#10-first-verified-seed-coverage) | Open. The seed and review plan is specified. US browser price checks, official names for held records, vintage evidence and image rights remain pending. |
| 11. Historical manufacturer coverage plan. | [Historical manufacturer coverage](#historical-manufacturer-coverage) | Complete |
| 12. Data sourcing and licensing strategy. | [6. Evidence rules](#6-evidence-rules) · [Data sourcing and licensing](#data-sourcing-and-licensing) | Complete |
| 13. Database research team workflow. | [Database research team workflow](#database-research-team-workflow) | Complete |
| 14. Existing collection migration strategy. | [16. Vault compatibility and privacy](#16-vault-compatibility-and-privacy) | Complete |
| 15. Mobile user experience proposal. | [14. Mobile wireframe for design review](#14-mobile-wireframe-for-design-review) | Complete |
| 16. Image asset and licensing strategy. | [11. Images and protected assets](#11-images-and-protected-assets) | Complete |
| 17. Data validation and automated testing strategy. | [17. Permanent accuracy gate](#17-permanent-accuracy-gate) | Complete |
| 18. Performance and scalability assessment. | [12. Static delivery and load plan](#12-static-delivery-and-load-plan) | Complete |
| 19. Implementation phases and technical dependencies. | [18. Implementation order and validation](#18-implementation-order-and-validation) | Complete |
| 20. Preview deployment plan. | [Preview deployment plan](#preview-deployment-plan) | Complete |

This plan covers the existing site, the proposed catalogue and watch identification experience, how to collect and verify evidence, and how to test and review the work before implementation. Complete means the plan answers the deliverable. Open evidence and review decisions are listed at the end.

Phase 0 · Discovery and implementation plan · Updated December 2, 2026

## 1. Purpose and boundaries

Help a visitor identify a watch, understand the evidence for an exact configuration, and optionally add the watch to their private collection. Different bracelets, bezels, dials and historical generations can carry different evidence. An unknown reference is a legitimate outcome.

Keep all existing URLs, articles, affiliate disclosures, and protected image folders. Use plain language and leave dash punctuation out of interface copy. Use no personal surname for the site author. Phase 0 changes this document only. The future catalogue has no checkout, inventory claims, or commercial integrations. Acquire evidence through permitted sources and direct review. Keep source claims, editorial notes, and collector supplied data distinct.

## 2. Audit scope and baseline

The audit uses `main` at `a7310190d3d9c413cd8358c53096c276872c6682`. This includes merged PR #14 and the later auction news post. Draft PR #13 at `deef1ac811930c8dc431df1a7ee3b20246fe60f8` is a separate comparison. Its search and data are proposals and remain unmerged. The table reports checked in bytes and reproducible gzip bytes, with a zero timestamp for compression. The numbers describe the checked in files.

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
| [PR checks](../../.github/workflows/pr-checks.yml), [Pages workflow](../../.github/workflows/pages.yml) and [test suite](../../_tools/tests/) | PR checks build base and PR with the Pages builder and compare protected changes, URLs, broken links, output size and accidental indexing changes. Browser and unit test suites exist in the repo. Phase One adds the proposed nickname fixtures. Production builds and deploys separately. | Add permanent accuracy checks to the PR workflow in Phase One only. Keep the production workflow untouched. |

## 3. Phase One scope

Use a reviewed collection of modern, discontinued, and vintage examples. Start with the exact entries in the seed list below. Keep the existing Market Intelligence and Collector Vault URLs, and make a reviewed catalogue useful even when it cannot identify a watch. Continue to let a visitor add a watch manually. Link relevant existing articles without changing the articles or their images. Exclude purchase flows, subscriptions, public collection profiles, automated valuations, and unsupported production claims. Leave any candidate that fails verification in the review queue.

## 4. Identity and keys

Model family groups references. A reference combines the maker and the maker’s reference string. A configuration belongs to exactly one reference and describes the particular bracelet, bezel, dial, and generation when known. Maker product codes are stored verbatim and indexed separately. Use opaque stable IDs in production and keep the maker’s official name and reference number separate from those IDs. The readable IDs in the examples illustrate the relationships. Assign aliases directly to the configuration ID. A historical generation or configuration can record partial evidence without inheriting every specification on the family.

User entered text and identification confidence belong to private records. An unidentified item has a private ID and may have a blank reference. Label it “Reference not identified”. Keep it outside the public catalogue and leave any guessed name, number, price, image or claim of authenticity out of the entry.

### Modern and vintage references

A modern reference can have multiple maker product codes by bracelet, dial, or territory. Index both the base reference and each full code. Keep the maker spelling, punctuation and variant suffix in the display value. Put market availability and price on the exact configuration. An unrecognized variant can remain a lead without borrowing the specifications of a known variant.

A vintage reference can have multiple periods and factory options and may lack a unique code for each. Assign a configuration ID only to a supported factory combination. Link catalogued specimens separately. Store a marking as observed, including where it was read, and keep alternate transcriptions as separate claims. A specimen with a replaced part can still help identify a reference, but does not establish a factory configuration. Keep unidentified watches in the private register until the owner confirms a supported match.

### Historical production generations

Each generation has an assigned period ID, parent reference, supported configuration links and evidence fields for start, end and precision. Leave either boundary unknown if the source only gives a specimen date. Keep overlapping date estimates and disputed transitions as leads. Record an approximate year as approximate, without converting it to a January date. Publish only date ranges supported at the factory or generation level. An observed manufacture, sale or catalogue date belongs to its own specimen and event type.

### Vintage originality and condition

Separate the factory specification, the observed specimen and any assessment. A specimen assessment records the component, what was observed, who assessed it, when, which evidence supports it, and what remains unknown. Track the dial, hands, bezel, movement, case and bracelet separately. Use plain states such as Originality not assessed, Documented original, Documented replacement, and Conflicting evidence. Documented original requires evidence that the part was originally fitted to that specimen. Matching a period specification only supports Period consistent.

Describe wear, damage or restoration as observations with a date and source. Do not transfer an auction description into a site assessment or aggregate component observations into an authenticity verdict. Owner observations and photos remain private. Do not give a condition grade, authentication or valuation when the evidence is incomplete.

## 5. Versioned schema

Use a manifest with `schema_version`, `catalog_version`, a UTC publication timestamp, file paths, content hashes and byte sizes. Increase the schema major version for incompatible changes and give a visible fallback for unsupported versions. Publish the manifest last after validating every file. Keep the preceding catalogue release available for rollback.

The examples use `[status, value, source_ids]`. The production representation can use named properties `status`, `value` and `source_ids`. Use a separate field for each independently reviewed claim.

| Status | Meaning |
| --- | --- |
| `verified` | A cited source supports the claim at the stated scope, such as one configuration, market, dated price or specimen event. |
| `editorial_approved` | Will approved a nickname binding or lifecycle label. It can govern search or display but carries no manufacturer assurance. |
| `assigned` | The catalogue assigns an identifier, schema version, record type, internal publication state or display grouping. `PLAN` records its system origin. |
| `unknown` | No value is asserted. |
| `needs_source` | The value or its scope still needs supporting evidence. Keep it out of verified specifications and exact price matches. If the official name or reference number is unconfirmed or unknown, hold the record as `needs_source` in the review queue and exclude it from public output, results, cards, choices and counts. |

| Record | Required fields |
| --- | --- |
| Watch entry | Assigned ID and entry type, maker and family, required `official_name` and `reference_number` for public display, configurations, generations, publication state and optional editorial paths. |
| Configuration | Assigned ID and parent reference, required `official_name` and `reference_number` for public display, separate `maker_product_code` and optional alternative code with its own evidence status, bracelet, bezel, dial, movement, case size, lifecycle and market, production coverage, aliases, images and prices. Unknown fields stay explicit. |
| Production generation | Assigned period ID, parent reference, supported configurations, start and end with precision and evidence for each, and linked specimen events. |
| Specimen and assessment | Assigned specimen ID, optional configuration, exact markings, type and scope of each dated event, observed component and condition, originality assessment, assessor, evidence and date. Separate a reported manufacture date from a `specimen_sale`. |
| Source | Assigned ID, public URL or controlled reference, publisher, evidence type, exact date last read, reviewer, permissions for reuse, scope, notes on conflicts, and review decision. |
| Price observation | Configuration ID, type, market, ISO currency, integer minor units, date checked or observed, source, and evidence status. Distinguish manufacturer list price, explicit MSRP and historical observations. |
| Asset | Configuration ID, exact maker evidence, local path, credit, rights holder, allowed use, permission evidence, expiry if any, alt text and review state. A family image remains an editorial asset. |
| Alias | Normalized text, original text, explicit configuration ID, evidence and review state. Use `editorial_approved` when Will sets the binding. An ambiguous phrase is a prompt to choose among individually checked configurations, with no direct price card. |
| Fit or article association | Existing tool or post ID and URL, relationship type, supported reference or configuration, evidence, and review state. |

The validator rejects any watch entry or configuration marked for public release if either `official_name` or `reference_number` is blank, unknown or unconfirmed. Use a cited source for the maker’s exact spelling and model or reference number. Store a maker product code such as `m126710blnr-0003` in `maker_product_code`. Keep it separate from `reference_number`, which is `126710BLNR` in that example.

A held parent entry may group source records internally. A configuration can appear independently when its own official name and exact reference are verified. A verified product code can identify the correct maker source for that reference, but the configuration still needs a separate, confirmed `reference_number`. Never publish the held parent as part of the configuration’s public output.

## 6. Evidence rules

Use official brand pages and brand documents for current configuration and price. For a historical item, an original manufacturer document or a public primary catalogue for a documented specimen can substantiate only the particular claim it identifies. Where a catalogue describes a manufacturer extract, record the scope of the extract and that the catalogue is reporting it. Do not infer authenticity, production start or end, or an original bracelet from a specimen date. Register editorial leads separately. Record a conflicting date or variant as `needs_source` and keep the public display limited to verified facts.

Keep exact market and currency on every price. Display the maker list price label if the source shows a price without naming it MSRP. Only an explicitly sourced MSRP can use that label. When a listing is unavailable, expired or no longer applies to the configuration, suppress the current price. Never derive a current value from an auction result or from a family member. History groups observations by exact configuration and comparable market, currency and observation type. Keep the existing minimum of three dated observations before showing a history chart. A bare reference with multiple prices may show configuration choices, with a price shown only alongside the matching configuration. No quote is an offer or inventory status.

The recorded Rolex price checks for R1 and R2 are dated November 30, 2026. Neither price has been rechecked by a person using a US browser. An automated request returned the pages for Casio C1, Casio C2 and Swatch Group O3 on December 2, 2026. No independent reviewer has reproduced that retrieval. This retrieval leaves Casio’s November 30, 2026 price check date intact. The plan cites no direct Omega maker page and records no successful read date for one. Rolex.com and Omega pages return access blocks to automated tools in some sessions. A person using a US browser must recheck every live price page before any price card goes live. Stop when access is blocked and never obtain material by getting around a block.

### Data sourcing and licensing

Start with maker product pages, official catalogues and technical documents. Use a primary auction lot or a reported manufacturer archive extract to establish the lot's own evidence. A Journal article or collector report can suggest a source to review. Verify each claim against its scope and retain disagreements without choosing a winner when the evidence is insufficient. Only human reviewed, attributable source evidence can make a specification `verified`.

For each source, log the canonical URL, publisher, read date, reviewer, exact claim and territory, and whether text, images or other media may be reused. A source can support reporting a fact while granting no permission to reproduce its text, records or images. Write factual summaries in your own words. Store only permitted excerpts and document any terms, expiry, credit and takedown contact. Unclear or blocked sources stay in the review queue. Do not scrape restricted sites, acquire material by circumventing access restrictions, or use commercial price feeds.

### Database research team workflow

1. A researcher records a candidate, identifies the exact reference and configuration, attaches scoped evidence, and records what is still unknown.
2. A second reviewer checks the source against the claim, territory, and exact configuration. The reviewer checks rights separately and flags conflicting evidence for resolution. Keep the original claim and correction in the review history.
3. The catalogue maintainer prepares the small data change, records who reviewed it and when, and checks the generated search index, card and fixture output. A record without required evidence stays in the queue.
4. Will resolves editorial nickname or lifecycle decisions. The maintainer records approved changes with the release and can withdraw an individual claim without removing the underlying reference.

## 7. Nickname decisions

Build the proper title from maker, official name and exact reference number. Put the distinguishing feature next to the title so visitors can tell configurations apart. Collector nicknames can help people search and describe a watch. Keep them out of titles, headings, link text, identifiers, file names and sort keys.

| Maker | Official name | Reference number | Distinguishing feature | Collector nickname | Evidence and limits |
| --- | --- | --- | --- | --- | --- |
| Rolex | GMT-Master II | 16710 | Red and black bezel | Coke | R4 identifies its specimen as GMT-Master II reference 16710 with this bezel. R3 supports the family name from 1982 only. Historical coverage only. |
| Rolex | GMT-Master II | 16710 | Red and blue bezel | Pepsi | R5 identifies its specimen as GMT-Master II reference 16710 with this bezel. R3 supports the family name from 1982 only. Historical coverage only. The steel 126710BLRO is outside this binding and excluded from current US price results. |
| Rolex | GMT-Master II | 126710BLNR | Oyster bracelet | Batman | R1 gives product code `m126710blnr-0003`. The dated price is pending a US browser recheck. |
| Rolex | GMT-Master II | 126710BLNR | Jubilee bracelet | Batgirl | R2 gives product code `m126710blnr-0002`. The dated price is pending a US browser recheck. |
| Rolex | `needs_source` | 116610LV | Green bezel and green dial | Hulk | R15 documents the specimen. Hold the record until a maker source confirms the official name. |
| Rolex | Submariner Date | 16610LV | Green bezel and black dial | Kermit | R8 confirms the name and reference. Historical coverage only. |
| Rolex | Submariner Date | 126610LV | Green bezel, black dial and Oyster bracelet | Starbucks | R9 confirms the name and product code `m126610lv-0002`. The exact binding is a proposal. |
| Rolex | GMT-Master II | 126720VTNR | Green and black bezel, crown on the left and Oyster bracelet | Sprite | R10 confirms the name and product code `m126720vtnr-0001`. The exact binding is a proposal. |
| Rolex | GMT-Master II | 126711CHNR | Brown and black bezel and Oyster bracelet | Root Beer | R11 confirms the name and product code `m126711chnr-0002`. The exact binding is a proposal. |
| Rolex | GMT-Master II | 126710GRNR | Grey and black bezel and Oyster bracelet | Bruce Wayne | R12 confirms the name and product code `m126710grnr-0004`. The exact binding is a proposal. |
| Rolex | Cosmograph | 6239 | Exotic dial on a documented specimen | Paul Newman | R13 lists 6239 under Cosmograph. R14 names the specimen Cosmograph Daytona and documents the dial. The public title needs Will’s approval. The exact binding is a proposal for historical search only. |

W records Will’s decisions to bind Coke and Pepsi to their historical 16710 bezel configurations, Batman to 126710BLNR on Oyster, and Batgirl to 126710BLNR on Jubilee. W also records the reference numbers Will supplied for Hulk, Kermit, Starbucks, Sprite, Root Beer and Bruce Wayne, the historical only search rule for Hulk, Kermit and Paul Newman, and the US discontinued label for steel 126710BLRO. Use `editorial_approved` only for those decisions at that scope. The exact 6239 dial binding and the product code and bracelet choices for Starbucks, Sprite, Root Beer and Bruce Wayne are plan proposals. The 16710 production lifecycle labels still need sources. The Omega 68 and 69 vintage labels are display groupings assigned in the plan.

Paul Newman describes a dial type found across several references. Use it only as an alias or dial note. It never serves as a title or a record of its own. R13 verifies Cosmograph and reference 6239 in the maker’s servicing list. R14 prints Cosmograph Daytona as the model name and documents the specimen’s dial. The seed stays `seed_after_approval` while Will decides which title to use. Each other reference needs its own confirmed identity and configuration evidence.

Normalize case, accents and separator punctuation for matching while preserving the maker’s original spelling. When the query supplies a bracelet, bezel, date or reference that conflicts with an alias, show an eligible choice or no exact result. Broad terms can be ordinary text queries without assuming an exact binding.

## 8. Source register for the examples

| ID | Source and scope |
| --- | --- |
| R1 | [Rolex US Oyster 126710BLNR](https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-0003), exact watch and bracelet. Its US list price was checked November 30, 2026 and is pending a recheck by a person using a US browser. |
| R2 | [Rolex US Jubilee 126710BLNR](https://www.rolex.com/en-us/watches/gmt-master-ii/m126710blnr-0002), exact watch and bracelet. Its US list price was checked November 30, 2026 and is pending a recheck by a person using a US browser. The page’s title uses Oyster as a case designation. Its bracelet specification says Jubilee. |
| R3 | [Rolex GMT history brochure](https://newsroom-content.rolex.com/-/media/project/rolex/newsroom/rolex/rolex-newsroom-int/2024-04/gmt-master-ii/documents/brochures/03_gmt-master-ii_brochure_english.pdf#page=36), page 36 uses GMT-Master II for the family from 1982. It does not list 16710 or establish its configurations. |
| R4 | [Auction catalogue for Rolex GMT-Master II 16710 circa 1995](https://www.sothebys.com/en/buy/auction/2024/fine-watches/gmt-master-ii-coke-reference-16710-montre-bracelet), 2024 auction lot for a circa 1995 specimen and the three bezel choices listed in the catalogue. |
| R5 | [Auction catalogue for Rolex GMT-Master II 16710 circa 2002](https://www.sothebys.com/en/buy/auction/2021/important-watches-part-ii-2/pepsi-gmt-master-ii-ref-16710-stainless-steel-dual), documented specimen. |
| R6 | [Auction catalogue for Rolex GMT-Master II 16710 circa 2006](https://www.sothebys.com/en/buy/auction/2023/fine-watches-7/gmt-master-ii-reference-16710-a-stainless-steel), later specimen and plain black as a listed bezel choice. |
| R7 | [Auction catalogue for Rolex GMT-Master II 16710 with calibre 3186](https://www.sothebys.com/en/buy/auction/2026/fine-watches-pf2660/gmt-master-ii-pepsi-reference-16710-montre), catalogue reports the 1989 introduction and records a later movement example. The full transition dates need more evidence. |
| R8 | [Rolex Submariner history](https://www.rolex.com/watches/submariner/from-tool-watch-to-icon), the 2003 entry pairs Submariner Date with reference 16610LV and describes the green bezel and black dial. |
| R9 | [Rolex Submariner Date 126610LV](https://www.rolex.com/en-us/watches/submariner/m126610lv-0002), official name and the specific Oyster configuration. |
| R10 | [Rolex GMT-Master II 126720VTNR](https://www.rolex.com/en-us/watches/gmt-master-ii/m126720vtnr-0001), official name and the specific Oyster configuration. |
| R11 | [Rolex GMT-Master II 126711CHNR](https://www.rolex.com/en-us/watches/gmt-master-ii/m126711chnr-0002), official name and the specific Oyster configuration. |
| R12 | [Rolex GMT-Master II 126710GRNR](https://www.rolex.com/en-us/watches/gmt-master-ii/m126710grnr-0004), official name and the specific Oyster configuration. |
| R13 | [Rolex reference list for servicing](https://www.rolex.com/en-us/watch-care-and-service/servicing-prices), the maker lists reference 6239 under Cosmograph. |
| R14 | [Auction catalogue for Rolex reference 6239](https://www.phillips.com/detail/rolex/218255), the catalogue prints Cosmograph Daytona followed by the dial nickname in the model name field and documents the specimen’s exotic dial. |
| R15 | [Auction catalogue for Rolex reference 116610LV](https://www.sothebys.com/en/buy/auction/2025/fine-watches-5/reference-116610lv-submariner-hulk-a-stainless), specimen evidence only. The official maker name still needs a maker source. |
| O1 | [Auction catalogue for Omega reference ST 145.022-68](https://www.phillips.com/detail/omega/132534), identifies the transitional steel specimen and reports the 1968 to early 1969 period. |
| O2 | [Auction catalogue for Omega reference 145.022-69 with archive extract](https://www.phillips.com/detail/omega/CH080221/209). The reference field prints `145.022-69`. The essay prints `145.022-69ST`, whose scope as a maker code still needs a source. The lot details report that the extract records the sale of this specimen in the Virgin Islands on August 26, 1970. |
| O3 | [Swatch Group Speedmaster anniversary material](https://www.swatchgroup.com/en/services/archive/2019/speedmaster-apollo-11-50th-anniversary), manufacturer group context for a gold BA 145.022. Steel production bounds require their own evidence. |
| O4 | [1954 Omega Seamaster reference 2576 in an 18K white gold case](https://www.christies.com/en/lot/lot-5892866). The auction catalogue reports an Omega archive extract documenting manufacture of this specimen on April 7, 1954 and its subsequent delivery to Cuba. The extract applies to the lot specimen. |
| C1 | [Casio US F91W-1](https://www.casio.com/us/watches/casio/product.F-91W-1/), the returned page title prints `F91W-1`, while the address uses `F-91W-1`. A person using a US browser still needs to confirm the printed name. The page returned $29.95 in the December 2, 2026 automated retrieval. The example price record uses C2 for its November 30 check. |
| C2 | [Casio US best sellers](https://www.casio.com/us/watches/best-sellers/), source recorded for the November 30, 2026 US list price of $29.95. A recheck by a person using a US browser is pending. |
| C3 | [Casio F91W series and model lineup](https://www.casio.com/us/watches/casio/about/f-91w/), the automated request could not open this page. Use it only as a lead for a person using a US browser to confirm the exact name. |
| J1 | [Journal 16710 guide](../../_posts/2026-11-02-rolex-gmt-master-ii-16710-buyers-guide.md), a lead for the final transition dates. |
| J2 | [Journal 145.022 guide](../../_posts/2026-11-17-omega-speedmaster-145-022-buyers-guide.md), a lead for the later caseback markings and generation details. |
| W | Will’s documented nickname decisions and the US lifecycle label specifically identified in section 7. |
| PLAN | Catalogue assignments and proposed presentation policy. |

No catalogue photos are approved by this planning document. Historical catalogue images and manufacturer artwork may have different reuse terms. Record permission separately from identity evidence. The Omega examples use the parent group, public primary auction records and any described archive extract only within its stated scope.

## 9. Complete example records

These examples are review material. Fields marked `needs_source` stay out of verified results. An unknown or unconfirmed official name or reference puts the whole watch record on hold for public display. The focused nickname examples show identity and source bindings only. Auction specimen dates are evidence about those specimens. Assembly dates require evidence in addition to a marking such as `145.022-69`.

```yaml
examples:
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-126710blnr", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R1", "R2"]]
    family: ["verified", "GMT-Master II", ["R1", "R2"]]
    official_name: ["verified", "GMT-Master II", ["R1", "R2"]]
    reference_number: ["verified", "126710BLNR", ["R1", "R2"]]
    configurations:
      - id: ["assigned", "rolex-126710blnr-oyster", ["PLAN"]]
        official_name: ["verified", "GMT-Master II", ["R1"]]
        reference_number: ["verified", "126710BLNR", ["R1"]]
        maker_product_code: ["verified", "m126710blnr-0003", ["R1"]]
        bracelet: ["verified", "Oyster", ["R1"]]
        bezel: ["verified", "Blue and black ceramic", ["R1"]]
        dial: ["verified", "Black", ["R1"]]
        movement: ["verified", "3285", ["R1"]]
        case_diameter_mm: ["verified", 40, ["R1"]]
        lifecycle: ["verified", "current", ["R1"]]
        market: ["verified", "US", ["R1"]]
        production_coverage: ["unknown", null, []]
        aliases: ["editorial_approved", ["Batman"], ["W"]]
        image: ["needs_source", null, ["R1"]]
        price: ["needs_source", {"type": "maker_list_price", "market": "US", "currency": "USD", "amount_minor": 1180000, "checked_on": "2026-11-30"}, ["R1"]]
      - id: ["assigned", "rolex-126710blnr-jubilee", ["PLAN"]]
        official_name: ["verified", "GMT-Master II", ["R2"]]
        reference_number: ["verified", "126710BLNR", ["R2"]]
        maker_product_code: ["verified", "m126710blnr-0002", ["R2"]]
        bracelet: ["verified", "Jubilee", ["R2"]]
        bezel: ["verified", "Blue and black ceramic", ["R2"]]
        dial: ["verified", "Black", ["R2"]]
        movement: ["verified", "3285", ["R2"]]
        case_diameter_mm: ["verified", 40, ["R2"]]
        lifecycle: ["verified", "current", ["R2"]]
        market: ["verified", "US", ["R2"]]
        production_coverage: ["unknown", null, []]
        aliases: ["editorial_approved", ["Batgirl"], ["W"]]
        image: ["needs_source", null, ["R2"]]
        price: ["needs_source", {"type": "maker_list_price", "market": "US", "currency": "USD", "amount_minor": 1200000, "checked_on": "2026-11-30"}, ["R2"]]
    generations: ["assigned", [], ["PLAN"]]
    publication: ["assigned", "seed_after_approval", ["PLAN"]]
    article_paths: ["assigned", ["/rolex-gmt-master-ii-16710-buyers-guide/"], ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-16710", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R4", "R5", "R6"]]
    family: ["verified", "GMT-Master II", ["R3"]]
    official_name: ["verified", "GMT-Master II", ["R4", "R5", "R6"]]
    reference_number: ["verified", "16710", ["R4", "R5", "R6"]]
    configurations:
      - id: ["assigned", "rolex-16710-red-black", ["PLAN"]]
        official_name: ["verified", "GMT-Master II", ["R4"]]
        reference_number: ["verified", "16710", ["R4"]]
        maker_product_code: ["unknown", null, []]
        bracelet: ["unknown", null, []]
        bezel: ["verified", "Red and black", ["R4"]]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["needs_source", "discontinued", []]
        market: ["unknown", null, []]
        production_coverage: ["verified", {"specimen_year": 1995, "precision": "circa"}, ["R4"]]
        aliases: ["editorial_approved", ["Coke"], ["W"]]
        image: ["needs_source", null, ["R4"]]
        price: ["unknown", null, []]
      - id: ["assigned", "rolex-16710-red-blue", ["PLAN"]]
        official_name: ["verified", "GMT-Master II", ["R5"]]
        reference_number: ["verified", "16710", ["R5"]]
        maker_product_code: ["unknown", null, []]
        bracelet: ["unknown", null, []]
        bezel: ["verified", "Red and blue", ["R5"]]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["needs_source", "discontinued", []]
        market: ["unknown", null, []]
        production_coverage: ["verified", {"specimen_year": 2002, "precision": "circa"}, ["R5"]]
        aliases: ["editorial_approved", ["Pepsi"], ["W"]]
        image: ["needs_source", null, ["R5"]]
        price: ["unknown", null, []]
      - id: ["assigned", "rolex-16710-black", ["PLAN"]]
        official_name: ["verified", "GMT-Master II", ["R4", "R6"]]
        reference_number: ["verified", "16710", ["R4", "R6"]]
        maker_product_code: ["unknown", null, []]
        bracelet: ["unknown", null, []]
        bezel: ["verified", "Plain black option", ["R4", "R6"]]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["needs_source", "discontinued", []]
        market: ["unknown", null, []]
        production_coverage: ["unknown", null, []]
        aliases: ["assigned", [], ["PLAN"]]
        image: ["needs_source", null, ["R6"]]
        price: ["unknown", null, []]
    generations:
      - period_id: ["assigned", "16710-introduction", ["PLAN"]]
        proposed_years: ["needs_source", {"start": 1989, "end": null}, ["R7"]]
        observed_evidence: ["verified", "Catalogue reports introduction in 1989", ["R7"]]
      - period_id: ["assigned", "16710-earlier-and-middle-samples", ["PLAN"]]
        proposed_years: ["unknown", null, []]
        observed_evidence: ["verified", {"sample_years": [1995, 2002], "precision": "circa"}, ["R4", "R5"]]
      - period_id: ["assigned", "16710-final-transition", ["PLAN"]]
        proposed_years: ["needs_source", {"start": 2007, "end": 2008}, ["J1"]]
        observed_evidence: ["verified", "Catalogue documents a circa 2006 specimen and a separate later movement example", ["R6", "R7"]]
    publication: ["assigned", "seed_verified_identity_only", ["PLAN"]]
    article_paths: ["assigned", ["/rolex-gmt-master-ii-16710-buyers-guide/"], ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "omega-st-145022", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Omega", ["O1", "O2"]]
    family: ["needs_source", "Speedmaster Professional", ["O1", "O2"]]
    source_model_name: ["verified", "Speedmaster", ["O1", "O2"]]
    official_name: ["verified", "Speedmaster", ["O1", "O2", "O3"]]
    reference_number: ["needs_source", "ST 145.022", ["O1", "O2"]]
    configurations:
      - id: ["assigned", "omega-st-145022-68", ["PLAN"]]
        official_name: ["verified", "Speedmaster", ["O1", "O3"]]
        reference_number: ["verified", "ST 145.022-68", ["O1"]]
        maker_product_code: ["verified", "ST 145.022-68", ["O1"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["assigned", "vintage", ["PLAN"]]
        market: ["unknown", null, []]
        production_coverage: ["needs_source", {"start": 1968, "end": 1969, "end_precision": "early"}, ["O1"]]
        aliases: ["unknown", null, []]
        image: ["needs_source", null, ["O1"]]
        price: ["unknown", null, []]
      - id: ["assigned", "omega-st-145022-69", ["PLAN"]]
        official_name: ["verified", "Speedmaster", ["O2", "O3"]]
        reference_number: ["verified", "145.022-69", ["O2"]]
        maker_product_code: ["verified", "145.022-69", ["O2"]]
        alternate_product_code: ["needs_source", "145.022-69ST", ["O2"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["assigned", "vintage", ["PLAN"]]
        market: ["unknown", null, []]
        production_coverage: ["verified", {"specimen_sale": {"date": "1970-08-26", "place": "Virgin Islands"}}, ["O2"]]
        aliases: ["unknown", null, []]
        image: ["needs_source", null, ["O2"]]
        price: ["unknown", null, []]
      - id: ["assigned", "omega-st-145022-71", ["PLAN"]]
        official_name: ["needs_source", null, ["J2"]]
        reference_number: ["needs_source", null, ["J2"]]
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
      - id: ["assigned", "omega-st-145022-74", ["PLAN"]]
        official_name: ["needs_source", null, ["J2"]]
        reference_number: ["needs_source", null, ["J2"]]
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
      - id: ["assigned", "omega-st-145022-76", ["PLAN"]]
        official_name: ["needs_source", null, ["J2"]]
        reference_number: ["needs_source", null, ["J2"]]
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
      - id: ["assigned", "omega-st-145022-78", ["PLAN"]]
        official_name: ["needs_source", null, ["J2"]]
        reference_number: ["needs_source", null, ["J2"]]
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
      - period_id: ["assigned", "145022-transitional", ["PLAN"]]
        proposed_years: ["needs_source", {"start": 1968, "end": 1969, "end_precision": "early"}, ["O1"]]
        observed_evidence: ["verified", "Documented steel 68 configuration", ["O1"]]
      - period_id: ["assigned", "145022-69-variants", ["PLAN"]]
        proposed_years: ["unknown", null, []]
        observed_evidence: ["verified", "Archive extract reports sale of one specimen in the Virgin Islands on August 26, 1970", ["O2"]]
      - period_id: ["assigned", "145022-later-variants", ["PLAN"]]
        proposed_years: ["needs_source", null, ["J2"]]
        observed_evidence: ["needs_source", "71, 74, 76 and 78 markings are research leads", ["J2"]]
    publication: ["assigned", "held_parent_reference", ["PLAN"]]
    article_paths: ["assigned", ["/omega-speedmaster-145-022-buyers-guide/"], ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "sample-omega-seamaster-unknown", ["PLAN"]]
    entry_type: ["assigned", "private_identification_example", ["PLAN"]]
    maker: ["needs_source", null, []]
    family: ["needs_source", null, []]
    owner_notes: ["assigned", "Owner entered Omega Seamaster as a possible identification", ["PLAN"]]
    display_label: ["assigned", "Reference not identified", ["PLAN"]]
    official_name: ["needs_source", null, []]
    reference_number: ["unknown", null, []]
    configurations:
      - id: ["assigned", "sample-unidentified-configuration", ["PLAN"]]
        official_name: ["needs_source", null, []]
        reference_number: ["unknown", null, []]
        maker_product_code: ["unknown", null, []]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["unknown", null, []]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["unknown", null, []]
        market: ["unknown", null, []]
        production_coverage: ["needs_source", {"decade": "1950s", "basis": "owner estimate"}, []]
        aliases: ["unknown", null, []]
        image: ["unknown", null, []]
        price: ["unknown", null, []]
    generations: ["assigned", [], ["PLAN"]]
    publication: ["assigned", "private_only", ["PLAN"]]
    article_paths: ["assigned", [], ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "casio-f91w", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Casio", ["C1"]]
    official_name: ["needs_source", "F91W-1", ["C1", "C3"]]
    reference_number: ["verified", "F91W-1", ["C1"]]
    configurations:
      - id: ["assigned", "casio-f91w-1", ["PLAN"]]
        official_name: ["needs_source", "F91W-1", ["C1", "C3"]]
        reference_number: ["verified", "F91W-1", ["C1"]]
        search_variants: ["assigned", ["F-91W-1"], ["PLAN"]]
        maker_product_code: ["verified", "F-91W-1", ["C1"]]
        bracelet: ["unknown", null, []]
        bezel: ["unknown", null, []]
        dial: ["verified", "Digital display", ["C1"]]
        movement: ["unknown", null, []]
        case_diameter_mm: ["unknown", null, []]
        lifecycle: ["verified", "current", ["C1", "C2"]]
        market: ["verified", "US", ["C1", "C2"]]
        production_coverage: ["unknown", null, []]
        aliases: ["assigned", [], ["PLAN"]]
        image: ["needs_source", null, ["C1"]]
        price: ["needs_source", {"type": "maker_list_price", "market": "US", "currency": "USD", "amount_minor": 2995, "checked_on": "2026-11-30"}, ["C2"]]
    generations: ["assigned", [], ["PLAN"]]
    publication: ["assigned", "held_for_official_name", ["PLAN"]]
    article_paths: ["assigned", [], ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-116610lv", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R15"]]
    official_name: ["needs_source", null, []]
    reference_number: ["verified", "116610LV", ["R15"]]
    configurations:
      - id: ["assigned", "rolex-116610lv-green-bezel-green-dial", ["PLAN"]]
        official_name: ["needs_source", null, []]
        reference_number: ["verified", "116610LV", ["R15"]]
    publication: ["assigned", "held_for_official_name", ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-16610lv", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R8"]]
    official_name: ["verified", "Submariner Date", ["R8"]]
    reference_number: ["verified", "16610LV", ["R8"]]
    configurations:
      - id: ["assigned", "rolex-16610lv-green-bezel-black-dial", ["PLAN"]]
        official_name: ["verified", "Submariner Date", ["R8"]]
        reference_number: ["verified", "16610LV", ["R8"]]
    publication: ["assigned", "seed_after_approval", ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-126610lv", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R9"]]
    official_name: ["verified", "Submariner Date", ["R9"]]
    reference_number: ["verified", "126610LV", ["R9"]]
    configurations:
      - id: ["assigned", "rolex-126610lv-oyster", ["PLAN"]]
        official_name: ["verified", "Submariner Date", ["R9"]]
        reference_number: ["verified", "126610LV", ["R9"]]
        maker_product_code: ["verified", "m126610lv-0002", ["R9"]]
    publication: ["assigned", "seed_after_approval", ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-126720vtnr", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R10"]]
    official_name: ["verified", "GMT-Master II", ["R10"]]
    reference_number: ["verified", "126720VTNR", ["R10"]]
    configurations:
      - id: ["assigned", "rolex-126720vtnr-oyster", ["PLAN"]]
        official_name: ["verified", "GMT-Master II", ["R10"]]
        reference_number: ["verified", "126720VTNR", ["R10"]]
        maker_product_code: ["verified", "m126720vtnr-0001", ["R10"]]
    publication: ["assigned", "seed_after_approval", ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-126711chnr", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R11"]]
    official_name: ["verified", "GMT-Master II", ["R11"]]
    reference_number: ["verified", "126711CHNR", ["R11"]]
    configurations:
      - id: ["assigned", "rolex-126711chnr-oyster", ["PLAN"]]
        official_name: ["verified", "GMT-Master II", ["R11"]]
        reference_number: ["verified", "126711CHNR", ["R11"]]
        maker_product_code: ["verified", "m126711chnr-0002", ["R11"]]
    publication: ["assigned", "seed_after_approval", ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-126710grnr", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R12"]]
    official_name: ["verified", "GMT-Master II", ["R12"]]
    reference_number: ["verified", "126710GRNR", ["R12"]]
    configurations:
      - id: ["assigned", "rolex-126710grnr-oyster", ["PLAN"]]
        official_name: ["verified", "GMT-Master II", ["R12"]]
        reference_number: ["verified", "126710GRNR", ["R12"]]
        maker_product_code: ["verified", "m126710grnr-0004", ["R12"]]
    publication: ["assigned", "seed_after_approval", ["PLAN"]]
  - schema_version: ["assigned", 1, ["PLAN"]]
    id: ["assigned", "rolex-6239", ["PLAN"]]
    entry_type: ["assigned", "reference", ["PLAN"]]
    maker: ["verified", "Rolex", ["R13"]]
    official_name: ["verified", "Cosmograph", ["R13"]]
    reference_number: ["verified", "6239", ["R13"]]
    configurations:
      - id: ["assigned", "rolex-6239-exotic-dial", ["PLAN"]]
        official_name: ["verified", "Cosmograph", ["R13"]]
        reference_number: ["verified", "6239", ["R13"]]
        dial: ["verified", "Exotic dial on the documented specimen", ["R14"]]
    publication: ["assigned", "seed_after_approval", ["PLAN"]]
```

The unidentified 1950s Seamaster example is private only. Its blank reference and unconfirmed official name prevent any public display. Show “Reference not identified” in the owner’s Vault. The 1954 Omega Seamaster reference 2576 in O4, with an 18K white gold case and an Omega archive extract reported in the auction catalogue, can be a separate public candidate. That lot supplies no reference, case material, price or image for the unidentified example. For the 16710, the proposed final transition dates are research leads alongside the observed specimens. Hold the unconfirmed Omega parent reference `ST 145.022` out of public output. The documented Omega Speedmaster configurations with reference numbers `ST 145.022-68` and `145.022-69` can be reviewed for independent display using their own confirmed identity fields. O1 and O2 identify the specimens as Speedmaster, and O3 confirms the maker’s spelling in its historical material. Hold the 71, 74, 76 and 78 entries in the review queue until both identity fields are confirmed. Their research markings and the alternate `145.022-69ST` text stay out of the public identity.

## 10. First verified seed coverage

A verified historical identity can be released with incomplete generations and no price. This is the reviewed starting set, subject to editorial signoff for each cited field.

| Cohort | First entries and coverage | Official or primary source |
| --- | --- | --- |
| Modern | Rolex GMT-Master II 126710BLNR with Oyster or Jubilee bracelet. The US list prices of $11,800 and $12,000 respectively were checked November 30, 2026 and are pending a recheck by a person using a US browser. | R1, R2 |
| Modern | Rolex GMT-Master II 126710GRNR, 126720VTNR and 126711CHNR with Oyster bracelets, and Rolex Submariner Date 126610LV with an Oyster bracelet. Configuration identity verified. Price requires its own reviewed observation. | R9 to R12 |
| Modern | Casio F91W-1 is held from public display until a person using a US browser confirms the printed name on C1 or C3. Normalize the spelling variant `F-91W-1` to the same search key. The US list price of $29.95 was checked November 30, 2026 and is pending a US browser recheck. | C1 for the spelling in the returned US product title. C3 awaits a human read. C2 for the November 30 price. |
| Historical only | Rolex GMT-Master II 16710. The catalogues verify the name and reference for their documented specimens. They describe red and black and red and blue specimens and list plain black as a bezel option. This evidence does not establish factory configurations, production dates or lifecycle. | R4 to R6 for specimen identity and catalogue descriptions. R3 for the family name from 1982 only. |
| Historical only | Rolex Submariner Date 16610LV with a green bezel and black dial. Rolex reference 116610LV stays held pending its official name from the maker. | R8 and R15 |
| Historical catalogue status | Rolex GMT-Master II 126710BLRO in steel stays out of current US price cards. The display rule uses Will’s `editorial_approved` lifecycle label. The catalogue is a dated listing snapshot. Its discontinuation date needs manufacturer evidence. | R3 · [Rolex US catalogue](https://www.rolex.com/en-us/watches/gmt-master-ii/all-models) · W |
| Vintage | Omega Speedmaster `ST 145.022-68` and Omega Speedmaster `145.022-69` steel specimens. The wider Speedmaster Professional family label, factory suffix scope and later references remain in review. | O1, O2, O3 |
| Vintage | The 1954 Omega Seamaster reference 2576 with an 18K white gold case and an Omega archive extract reported in the auction catalogue can seed a separate specimen record. The unidentified 1950s Seamaster stays a manual example. | O4 |
| Vintage | Rolex Cosmograph 6239 with the exotic dial as a historical seed. The maker’s servicing list verifies Cosmograph and reference 6239. The auction catalogue prints Cosmograph Daytona for the specimen. Keep the seed at `seed_after_approval` until Will approves the public title. | R13 and R14 |

Admit records field by field. Start with exact identity and maker or specimen evidence, then add supported factory configurations, approved nickname bindings and Journal paths. Add images and current prices only after their separate reviews. Give each record a reviewer, evidence status and next action. A candidate with an unconfirmed official name or reference stays out of all compiled public output, including search results, cards, choices and counts. A verified specimen can appear without a current price, full production dates or a product image.

### Historical manufacturer coverage

Start the historical queue with the Rolex 16710 and documented earlier Rolex configurations in the seed list, and with the documented Omega Speedmaster and Seamaster specimens listed there. Track coverage by maker, family, reference, approximate era and available evidence. For each maker, look first for dated catalogues, manuals, technical bulletins and archive documentation. Use scoped public primary lot records for known specimens when maker sources are limited.

Add another historical maker only when reviewers identify sources and can describe what those sources cover. Keep distinct entries for earlier maker names and for regional references when the sources distinguish them. Record gaps for missing years, movements, factory combinations, or permitted images. Report those gaps in the review queue instead of assigning estimates. Casio starts in modern coverage. Its earlier generations remain outside this seed until period evidence is reviewed.

## 11. Images and protected assets

A product card may show an image only if it is cleared and the official maker source identifies that exact configuration. Record the rights holder, permission evidence, permitted use, any crop or resize limits, expiry if applicable, required credit and exact configuration ID. Store a local copy only when the terms allow it. Use the proper title in image alt text and in the accessible text of the neutral branded placeholder. Publish the required credit wherever the image appears. Show a neutral branded placeholder when rights or the exact match are missing. Journal article images stay in editorial context.

A reviewer checks the pictured bracelet, bezel, dial and product code against the evidence before approving the binding. If permission expires or the rights holder withdraws it, remove the catalogue binding and fall back to the placeholder. Preserve the existing protected image folders and source records.

The following files must never stand in for a different configuration: `rolex-submariner.webp`, `rolex-datejust.webp`, `rolex-daytona.webp`, `tissot-prx-40.webp`, and `seiko-5-sports-srpd-lineup.webp`. Family photos, comparisons, and model lineups stay in their documented editorial context. The permanent check must reject reuse outside the documented configuration mapping. Leave the protected image folders and existing image provenance intact.

## 12. Static delivery and load plan

The existing static site builder and segmented static JSON can carry Phase One at no additional infrastructure cost. Keep source data under `_data` or another unshipped directory. Publish small reviewed projections through existing page templates or a checked deterministic generator approved in Phase One. Keep evidence notes and full records out of initial HTML. No paid option is needed for this scope.

| Asset | Proposed raw budget | Proposed gzip budget | When loaded |
| --- | ---: | ---: | --- |
| Release manifest and alias pointers | 12 KiB | 4 KiB | Once on the catalogue or manual lookup screen. Cache by release. |
| Search index | 64 KiB | 20 KiB | On first lookup. Include only stable IDs, maker and model text, exact references and small routing hints. |
| Prices and configuration detail | 64 KiB per shard | 24 KiB per shard | Load the matching maker, reference prefix or selected detail shard. Limit concurrent requests to two. |
| Provenance detail | 48 KiB per shard | 16 KiB per shard | Load on request when the visitor opens the evidence. |
| New catalogue script | 30 KiB | 12 KiB | Defer on relevant pages. Use native controls and avoid dependencies. |

These are planning ceilings. The draft’s 16 retail observations and 9 alias groups total 7,512 raw bytes and 1,752 gzip bytes. The 76 row Strap Finder file is 11,015 gzip bytes. At 150 to 250 raw bytes per compact index entry, 200 entries need roughly 30 to 50 KiB before compression. At 1,000 entries the estimate is roughly 146 to 244 KiB, so split the index by maker or prefix before that volume. Use exact alias pointers to reach the relevant shard. Keep lookup local. Lazy load approved images with dimensions. Track the actual compressed size in CI.

Measure a cold search at 320px with a throttled phone profile and record bytes, time to first results and errors. Keep private watches usable when the public catalogue is unavailable. If sharding cannot meet the budgets after measurement, bring a separate architecture and cost review to Will before enabling any service.

## 13. Universal search interaction

Keep PR #13’s three controls as the proposed Phase One shell. Port the shell into approved work without merging the draft. Use a small index of official names, makers, exact reference numbers, approved exact nickname pointers and Journal titles. Normalize a copy of the query for lookup while retaining the maker's literal display code. Use the same matching order on the catalogue and in Add a Watch.

Match an explicit maker and full product code first. Then check exact approved aliases and bare references. If a bare reference returns multiple configurations or an alias conflicts with details in the query, offer a choice among eligible records. After exact matches, search maker and model text. Use typo tolerance to rank suggestions only. Fetch the detail shard after identifying a candidate or choice, and show the source and check date with any verified price. Label historical records and unknown evidence plainly.

Use the proper title in results, choices, announcements and alt text. Put the distinguishing feature beside the title. A nickname query returns only eligible, properly named records. Show the alias as a separate note such as “Matched your search for Batman”. If no confirmed watch matches, return no result or eligible choices with their own verified titles. Leave unconfirmed names and references out of cards, choices and counts.

Keep Journal articles under their own heading. When no current match exists, show historical entries or ask the visitor to choose a configuration. Do not substitute a current family price. Count only eligible watches and distinguish them from Journal articles in the announcement. When a count or announcement identifies individual watches, use their proper titles. Keep explicit submit and clear actions, keyboard navigation and visible focus. Analytics may include aggregate counts without typed text.

## 14. Mobile wireframe for design review

**For design review.** This brief specifies the order of controls, the information shown and how people move through each step.

**Universal search.** Stack Brand, Model number or name, and Search on a phone. Use the proper title in every watch result and choice, in announcements that name a watch, and in image alt text. Count only watches with confirmed proper titles. Put the distinguishing feature beside the title, with the nickname match on a separate line.

A search for Batman shows Rolex GMT-Master II 126710BLNR with Oyster bracelet and the note “Matched your search for Batman”. A search for Batgirl shows Rolex GMT-Master II 126710BLNR with Jubilee bracelet and the note “Matched your search for Batgirl”. A search for Coke shows the historical Rolex GMT-Master II 16710 with red and black bezel and the note “Matched your search for Coke”. Journal links stay in their own group. An unclear result offers a short explanation, a few eligible choices and a way to clear the search.

### Progressive watch selection

**Add a Watch, step 1.** Start in Collector Vault. Ask for a maker, name or model number. Offer Add manually immediately. The manual form still works when the visitor is offline or has no match.

**Add a Watch, step 2.** Show a few exact matches with the proper title and a separate feature such as Oyster or Jubilee. Use the same title in choice announcements and image alt text. Count only eligible matches. Show a nickname match as a separate note. Give the visitor an I am not sure choice. Never tell them to open a watch themselves. Offer a private entry with a blank reference and the label “Reference not identified”. Keep the visitor’s notes without guessing a name, number, price or image.

**Add a Watch, step 3.** Show what will be saved. Purchase amount, dates and notes remain optional and private. Keep Back, Cancel and Save predictable with a keyboard and screen reader. After saving, announce completion and return to the new record.

Keep the form entries while a visitor goes back to change a choice. Show which fields come from a catalogue match and which the visitor entered. Require a confirmation before saving a suggested maker code. Unknown, multiple and unavailable results all keep Add manually reachable. Use single column order on a phone, plainly labelled controls, visible focus and readable text. Keep the form and help available without requiring images.

### Guided vintage identification

Start with what the visitor knows. Begin with an optional maker or name, then ask for visible wording, approximate era and any number they can already see or find in their papers. Invite them to skip a question. Explain where to look without opening a case. A watchmaker can read internal marks if the owner later decides to get help.

Show a few candidates with the specific observation that supports each and the detail that would distinguish it. A visible match gives a possible lead. It does not confirm the factory configuration or originality. If someone suspects a watch is an Omega Seamaster and knows only an estimated decade, offer Save without a reference and label it “Reference not identified”. Keep their description as private notes and any owner photos private. Never transfer material, generation, pricing, images or an assessment from a candidate to the saved watch without the required evidence and confirmation.

## 15. Data migration from PR #13

1. Read the draft additions without merging it. Convert approved retail rows into observations tied to exact configuration IDs. Retain their source dates. Convert exact decimal USD to integer cents.
2. Map Oyster only to `m126710blnr-0003` and the separately checked Jubilee to `m126710blnr-0002`. A bare 126710BLNR reference can offer both choices without picking a price.
3. Hold other draft rows until configuration, price label and territory are reviewed together. Keep the historical Grand Seiko observation separate. Keep Casio list price separate from MSRP. Cartier and current US steel 126710BLRO stay out of the initial current price set.
4. Port relevant editorial paths as context. Carry over no family alias as an exact alias. Broad terms become ordinary text discovery. Add individually sourced configuration bindings upon approval.
5. Review a migration report with admitted, rejected and deferred counts and a reason per row. Run nickname fixtures before any current price cards use the new data.

## 16. Vault compatibility and privacy

Leave the Version 2 key, backup format and record IDs unchanged. The validator rejects extra fields. A Phase One matcher can suggest a catalogue entry for old text without writing to the watch. On an explicitly confirmed selection, store the confirmed model or reference number in the existing reference field and keep that number intact in exports. Keep the maker product code separate from the reference number. Preserve earlier entries exactly as saved unless the visitor chooses to edit them. When the existing format cannot persist a separate configuration selection, keep that choice out of the stored record. A later backup format review would be needed for persistent configuration links that cannot use a maker code.

Keep purchases, notes, dates, values, IDs and selections local. Public catalogue lookups use public file names and local matching. Requests, analytics and errors must exclude private text and identifiers. Keep clear and replace confirmations, CSV safety and the calculator handoff. Manual saving and exports remain available independently of catalogue availability. When a visitor leaves the reference blank, keep the entry private and use “Reference not identified”. Never publish it or generate a guessed name, number, price or image.

Before offering matches for existing collections, test restore using a sample Version 2 backup in a separate browser profile. Compare watch count, IDs and fields before and after the lookup. A cancelled or failed lookup leaves the stored record byte for byte intact. After an owner confirms a supported edit, save using the normal Vault path and verify that JSON restore and CSV export still preserve the existing fields. A later schema change would need its own reviewed migration, reversible backup and decision from Will.

## 17. Permanent accuracy gate

In Phase One, add a fixture step to `.github/workflows/pr-checks.yml`. Check both source and compiled catalogue. Run fixtures offline. Review rights and source availability separately. A failure must print the configuration, field and reason. Keep the production workflow intact.

| Fixture | Expected outcome |
| --- | --- |
| Coke, Pepsi, Hulk, Kermit and Paul Newman | Exact supported historical records with confirmed names and references only. Zero current price cards, even if a family tag also matches. A held record produces no match. |
| Batman, Batgirl and bare 126710BLNR | Batman resolves only to the Oyster configuration ID. Batgirl resolves only to the Jubilee configuration ID. Assert the displayed amount, currency and check date against each resolved record’s own approved US price observation. The bare reference offers both choices. |
| Starbucks, Sprite, Root Beer and Bruce Wayne | Exact reference and approved configuration. A binding that is still a proposal produces no exact alias result. Unknown bracelet combinations produce an eligible choice or no exact price. |
| Case, spacing and dash variants | Match for lookup while keeping the maker display code. Coke plus 126710BLNR yields no current match. |
| Unknown Seamaster, ambiguous alias and typo | Offer a choice or manual entry. A typo cannot identify, price or replace a private entry. |
| Wrong photo, missing rights, stale source, wrong market | Suppress the photo or price as applicable and fail the fixture. Reject the five named assets outside exact matches. |
| Maker list price, withdrawn listing, auction estimate and duplicate ID | No MSRP label for list price. No current cards for withdrawn listings or auction estimates. Reject duplicate IDs. |
| Old backup, clear, export and privacy | Same key and restorable records. Confirm destructive actions. Keep CSV safe and private data out of requests and events. |
| Required public identity | Every record and configuration marked public in the source and every record or configuration in compiled public output has nonempty `official_name` and `reference_number`. Fail the build with the record ID and missing field. |
| Nickname free display and keys | Fail if any title, heading, link text, ID, file name or sort key equals or contains a registered collector nickname after normalizing case and separators. |
| Properly named alias results | Each nickname query returns only eligible watches with the title built from maker, official name and reference number. Show the matched nickname only in a separate note. |
| Unconfirmed identity | Exclude any record with an unknown or `needs_source` official name or reference number from compiled public output, results, cards, choices and counts. Check that a confirmed configuration can appear independently and that its unconfirmed parent cannot. |
| Nickname without a confirmed match | Return no result or show eligible, properly titled choices. Never invent a record. |
| Image text and placeholders | Image alt text and the text of neutral branded placeholders use the proper title. |
| Private blank reference | A visitor’s entry with a blank reference shows “Reference not identified” privately and never appears in the public catalogue. Verify that no guessed name, number, price or image was attached. |

Keep the expected configuration ID for each nickname in the fixture. Load each expected amount and checked date from that configuration’s reviewed source record and compare these with the compiled card. The fixture never stores a second price constant. The November 30, 2026 examples record $11,800 for Batman and $12,000 for Batgirl. While a record is awaiting its US browser recheck, assert that it shows no price. Once the observation is approved, use its recorded amount and date in the price comparison. For current observations, use a proposed freshness limit of 30 calendar days. Fail if the checked date is missing, is in the future, or is older than 30 UTC calendar days, or if the output amount, currency or check date differs from the source record. Suppress stale current prices on the page even between builds. Run the boundary and stale tests with a fixed date, and check release records against the UTC date of the build.

For a price change, a person with a US browser checks the exact product page, configuration, currency and price label. The reviewer records the evidence, old and new amount, and new checked date. A second reviewer checks the record and its source before the maintainer appends the new observation and regenerates the output. The fixture reads the newly approved observation without a hand edit. Retain the prior observation as dated history. If the source cannot be checked, leave the new amount out and suppress any expired price.

## 18. Implementation order and validation

1. Phase 0 ends at plan review. Implementation starts only after Will approves.
2. Phase One starts with the schema, reviewed source records and offline fixtures. It depends on the evidence queue, exact configuration IDs and the existing production build and unit test setup. Hold any seed field that lacks evidence or rights.
3. Add the segmented output and catalogue renderer once the compiled records and fixtures agree. Test search, preview output, privacy and performance before proposing Vault assistance.
4. Offer optional Vault assistance only after the local search works and Version 2 restore, export and manual entry pass. Treat broader historical coverage or a new backup format as separate decisions with their own evidence, cost and compatibility review.

Keep each change independently reviewable and reversible. Run a production equivalent build, unit and browser suites. Include 320, 390, 768 and 1280 px widths, keyboard and screen reader review, no horizontal scroll, accessible counts, and checks that private information never leaves the browser. Confirm no regression in search, images, history, Strap Finder, Ownership Calculator or the Vault. Check published URLs and protected paths using the existing workflow.

### Preview deployment plan

After Will approves implementation, first use a production equivalent build served on loopback. Use synthetic collection data in a separate browser profile. Record the commit, catalogue version, fixture results and screenshots. Do not copy an actual collection into the preview.

If Will approves a shared preview, use the built output as a temporary draft PR artifact only if access is limited to the approved reviewers. Verify who can fetch it and for how long. If access cannot be limited, use the local preview with screenshots in the review instead of publishing a shared URL. Leave the production Pages workflow, domain and public URLs untouched. The preview checklist covers search, choice and manual save, stale price suppression, indexing and unchanged URLs. Remove the temporary artifact after review under the agreed retention terms. Keep all implementation PRs as drafts until Will approves in his own words.

## 19. Rollback and ownership

Keep the previous catalogue manifest available. If a reviewed field is wrong, suppress that particular price, image or alias and preserve the reference, article paths and private watches. Fall back to ordinary search or manual entry if the catalogue or schema is unavailable. Record who reviewed each source and when. Include the findings and unresolved evidence in the review for Will.

## 20. Decisions awaiting review

**Open evidence**

- A person using a US browser must recheck the exact configuration and current amount on every live price page, including both Rolex 126710BLNR bracelets and Casio. Keep the dates of those human checks with the observations.
- Seek scoped maker evidence for the 16710 production boundaries and lifecycle labels, the full Speedmaster Professional family name, the scope of the `145.022-69ST` form, later suffixes and the steel 126710BLRO discontinuation date. Keep the unidentified Seamaster separate from any documented specimen.
- Obtain a maker source for the official name of Rolex reference 116610LV and confirm both identity fields for other held public candidates. Have a person using a US browser confirm that Casio C1 or C3 prints `F91W-1` before releasing the Casio record.
- Obtain documented reuse permission and exact configuration matches before approving product images.

**Open items for Will**

1. Approve the seed limits, the treatment of ambiguous historical queries and the proposed exact nickname bindings.
2. Confirm the official names after their sources are cited and approve the proposed title format of maker, official name and reference number, with the distinguishing feature shown beside it.
3. Approve or revise the proposed 30 calendar day freshness limit and confirm who will review source claims and price changes.
4. Confirm the outcome of design review and whether a restricted shared preview is needed, who should have access and how long it should be retained.
5. Approve the proper title for reference 6239. The maker’s servicing list supports “Rolex Cosmograph 6239”. The auction model name supports “Rolex Cosmograph Daytona 6239”.

Implementation starts only after Will approves in his own words. Nothing merges until that approval is given.
