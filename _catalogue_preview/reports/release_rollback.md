# Find a Watch release: rollback point

Recorded: Thursday Dec 3, 2026, 3:10 PM ET, before any merge.

- Repository: williec677/williec677.github.io
- Rollback point (main before the release): `04ac7de0601d84927382046bffd161f86349dba4`
  ("News: Citizen Automatic NK0051 US launch, ...; release log 12 PM check")
- Last production deploy before the release: Pages workflow run 47162504572 (success, commit 04ac7de).

## Merges in this release (filled in as they happen)

| Order | PR | Merge commit on main | Method |
| --- | --- | --- | --- |
| 1 | #16 | `50df9c8976d82ddf30fc2ab9c575c28324d5198b` | merge commit |
| 2 | #17 | `8b53c511cc8618f2d08b9b842c9d17b4f3f0938c` | merge commit |
| 3 | #18 | `6d17b7e5b23cd3cb2e39a863a529635fda228540` | merge commit |
| 4 | #19 | `c9df899f1be3b20759bad4ddcc9f15eea8f55ef4` | merge commit |
| 5 | #20 | `1667cf4608e2f3342d689f275043bcb7db1fc6a6` | merge commit |
| 6 | #21 | `bdb33d6deca7419681063e14db8ddf94fe99f308` | merge commit |
| 7 | #22 | `abdfe7d32a731944383ff424db2e9024e3c676d9` | merge commit |
| 8 | #23 | `540b23a6f8ede01f1182fdc0c30ef846f761d00a` | merge commit |
| 9 | #24 | `a6f392ae36e5532dc399db99249f0f18cc616cbf` | merge commit |
| 10 | #25 | `8c7f480d73fcc71ec6d0a68afa0904b9a32419da` | merge commit |
| 11 | #26 | `9ea4bc70cdf56a8b4120d85fdf5c12e017222193` | merge commit |
| 12 | #27 | `8e466493316098b5773de5b6b5a640b1fb75222e` | merge commit |
| 13 | #28 | `d25ab78ac9905a5528dd7ac6114d8c4c838e147d` | merge commit |

### Batch 1 (#20) production deploy
- Merged: Thursday Dec 3, 2026, 6:30:45 PM ET.
- Pages workflow run 47228010887 (Build and deploy) succeeded. The deploy job finished at 6:32:03 PM ET; the workflow finished at 6:33:25 PM ET.
- Live check passed at 6:33–6:34 PM ET: 117 Rolex records, unique IDs and addresses, no prices or internal keys, Find a Watch nav and one sitemap entry intact, preview paths 404. `live-verify-full.py` (EXPECT_COUNT=117) passed (11 checks, including search, not-found, My Collection backup and restore). 390 px shots of 124200 (5), Oyster Perpetual 36 (11) and not-found are in `/workspace/site-shots/live-batch1/`. Compared with the previous main (`c198814`), only `watch-search/data/index.json` and `watch-search/data/rolex-1.json` changed; the rest of the site is unchanged.
- Later catalogue PRs (#21–#28) stay on their branches; do not delete those branches. Each later merge SHA and deploy time is recorded below as it happens.
### Batch 2A (#21) production deploy
- Merged: Thursday Dec 3, 2026, 6:37:04 PM ET (`bdb33d6deca7419681063e14db8ddf94fe99f308`).
- Pages run 47228982793 succeeded. Deploy job finished at 6:38:26 PM ET; workflow finished at 6:39:47 PM ET.
- Live check passed: 153 Rolex records. `live-verify-full.py` (EXPECT_COUNT=153) passed (11 checks). 390 px shots of 277200 (6, Oyster Perpetual 31), Datejust 31 (30) and not-found are in `/workspace/site-shots/live-batch2a/`. Nav and one sitemap entry intact; no prices or internal keys. Branch `build/rolex-batch-2a` was not deleted.


## Exact revert plan

All three PRs are merged with merge commits, so each can be undone with `git revert -m 1`. Never force-push or reset main: main forbids force pushes, and history stays as it is.

1. Undo the newest merge first (currently #28 `d25ab78`, then #27 back through #20, then #19, then #18). Work on a new branch from the current main:
   ```
   git fetch origin
   git switch -c revert/find-a-watch origin/main
   # newest catalogue merge first, for example:
   git revert -m 1 1667cf4608e2f3342d689f275043bcb7db1fc6a6   # #20, Batch 1
   # then, only if also needed, in this order:
   git revert -m 1 c9df899f1be3b20759bad4ddcc9f15eea8f55ef4   # #19
   git revert -m 1 <merge commit of #18>        # removes /watch-search/ and the Find a Watch nav link
   git revert -m 1 <merge commit of #17>
   git revert -m 1 <merge commit of #16>
   git push origin revert/find-a-watch
   gh pr create -R williec677/williec677.github.io --base main --head revert/find-a-watch \
     --title "Revert Find a Watch release" --body "Rollback to 04ac7de content per release_rollback.md"
   ```
2. Wait for the pr-checks run to pass, then merge that revert PR with a merge commit.
3. The Pages workflow (`pages.yml`) deploys main on push. Watch it with
   `gh run list -R williec677/williec677.github.io --workflow pages.yml -L 3`.
4. Check production: https://mrtictoctalk.com/watch-search/ returns 404, the nav has no Find a Watch link,
   and /sitemap.xml has no /watch-search/ entry.

The content after a full revert is identical to `04ac7de` for everything these PRs touched. News posts merged to main in the meantime are kept.
Do not delete any branch as part of a rollback; branch cleanup needs Will's separate approval.

## Branches deleted Dec 3, 2026 (all fully merged into main, no open PR; tip SHAs kept so any can be restored with git push origin <sha>:refs/heads/<name>)
- build/universal-watch-database-phase-one 0a8d5ba3bef9c8589a141c2662914ce0aed06064
- build/universal-watch-database-phase-two 6d7a9d8b275ebd20a6fa07d98759aec8be36886d
- build/universal-watch-database-public-release-draft 0a9d3ada6b1ec9d970d0185c16a0e81cc22287a0
- analytics/ga4-gtag 36c6864f3c0be53b9cace342fba2873165f40855
- infra/media-cleanup-2026-11-26 2d8da1987e9f93d8e1fbc5450db98cba3cffd3bb
- newsletter/kit-weekly-watch-report 544181f23133bbbd0b8dd1b75016346c28c29e1a
- vault-artwork-assets 69b34b283730b3fcbf649a19d6ea3edeb6494db4
- web/homepage-and-guide-discovery 53dcab4839a13f1e7bdaff2dcc266f446c571c06
- web/market-vault d9e2d4abd61faff678cff17008e1b5723d478301
- web/official-photos-three-posts fa0100e72e282fd1f1d9082a5115cb12e8ca2d08
- web/seo-crawl-hygiene 5c16454022b79384e44bf5f93f99075504b39773
- web/vault-artwork 9659536507de6892c400501b1ee5a68b4c135ab0

## Close-out (Dec 3, 2026)

- PR #19 (scoped production check + PHASE_STATUS doc) merged with a merge commit: `c9df899f1be3b20759bad4ddcc9f15eea8f55ef4`. Deploy run for that commit succeeded; live check passed (67 records, search, collection backup/restore, no price text, preview paths 404, one sitemap entry).
- Rollback tag: `prod-backup-2026-12-03-pre-find-a-watch` (annotated, tag object `64c261676790302510c90dd32457ed11ca43ab17`) points to `04ac7de0601d84927382046bffd161f86349dba4`.
- Merge commits on main: #16 `50df9c8`, #17 `8b53c51`, #18 `6d17b7e`, #19 `c9df899`.
- NOTE for any rollback: the check now refuses any change that removes /watch-search/, its nav link or its sitemap entry, so a revert PR will fail pr-checks by design. Merging it needs Will's approval and the admin bypass.
- Branch `build/scope-production-check` was deleted after merge. History was not rewritten.

### Batch PR #22 production deploy
- Merged: Thursday Dec 3, 2026, 6:42:20 PM ET (`abdfe7d32a731944383ff424db2e9024e3c676d9`).
- Pages run 47229775903 succeeded. Deploy job finished at 6:43:59 PM ET.
- Live check passed: 179 Rolex records. `live-verify-full.py` (EXPECT_COUNT=179) passed (11 checks). 390 px shots (Datejust 36 x18, 126334 x3, not-found) are in `/workspace/site-shots/live-batch2b`. Nav and one sitemap entry intact; no prices or internal keys. The PR branch was not deleted.

### Batch PR #23 production deploy
- Merged: Thursday Dec 3, 2026, 6:47:49 PM ET (`540b23a6f8ede01f1182fdc0c30ef846f761d00a`).
- Pages run 47230604448 succeeded. Deploy job finished at 6:49:17 PM ET.
- Live check passed: 227 Rolex records. `live-verify-full.py` (EXPECT_COUNT=227) passed (11 checks). 390 px shots (279171 x6, Lady-Datejust x48, not-found) are in `/workspace/site-shots/live-batch2c`. Nav and one sitemap entry intact; no prices or internal keys. The PR branch was not deleted.

### Batch PR #24 production deploy
- Merged: Thursday Dec 3, 2026, 6:52:09 PM ET (`a6f392ae36e5532dc399db99249f0f18cc616cbf`).
- Pages run 47231250042 succeeded. Deploy job finished at 6:53:24 PM ET.
- Live check passed: 235 Rolex records. `live-verify-full.py` (EXPECT_COUNT=235) passed (11 checks). 390 px shots (279381RBR x4, Lady-Datejust x56 (first 50 shown), not-found) are in `/workspace/site-shots/live-batch2d`. Nav and one sitemap entry intact; no prices or internal keys. The PR branch was not deleted.

### Batch PR #25 production deploy
- Merged: Thursday Dec 3, 2026, 6:55:10 PM ET (`8c7f480d73fcc71ec6d0a68afa0904b9a32419da`).
- Pages run 47231697949 succeeded. Deploy job finished at 6:56:26 PM ET.
- Live check passed: 267 Rolex records. `live-verify-full.py` (EXPECT_COUNT=267) passed (11 checks). 390 px shots (128235 x2, Day-Date 36 x32, not-found) are in `/workspace/site-shots/live-batch3a`. Nav and one sitemap entry intact; no prices or internal keys. The PR branch was not deleted.

### Batch PR #26 production deploy
- Merged: Thursday Dec 3, 2026, 6:58:26 PM ET (`9ea4bc70cdf56a8b4120d85fdf5c12e017222193`).
- Pages run 47232170170 succeeded. Deploy job finished at 6:59:53 PM ET.
- Live check passed: 291 Rolex records. `live-verify-full.py` (EXPECT_COUNT=291) passed (11 checks). 390 px shots (228235 x4, Day-Date 40 x24, not-found) are in `/workspace/site-shots/live-batch3b`. Nav and one sitemap entry intact; no prices or internal keys. The PR branch was not deleted.

### Batch PR #27 production deploy
- Merged: Thursday Dec 3, 2026, 7:01:42 PM ET (`8e466493316098b5773de5b6b5a640b1fb75222e`).
- Pages run 47232670519 succeeded. Deploy job finished at 7:02:57 PM ET.
- Live check passed: 330 Rolex records. `live-verify-full.py` (EXPECT_COUNT=330) passed (11 checks). 390 px shots (336235 x3, Sky-Dweller x39, not-found) are in `/workspace/site-shots/live-batch3c`. Nav and one sitemap entry intact; no prices or internal keys. The PR branch was not deleted.

### Batch PR #28 production deploy
- Merged: Thursday Dec 3, 2026, 7:04:47 PM ET (`d25ab78ac9905a5528dd7ac6114d8c4c838e147d`).
- Pages run 47233130008 succeeded. Deploy job finished at 7:06:06 PM ET.
- Live check passed: 377 Rolex records. `live-verify-full.py` (EXPECT_COUNT=377) passed (11 checks). 390 px shots (126500LN x2, Cosmograph Daytona x47, not-found) are in `/workspace/site-shots/live-batch3d`. Nav and one sitemap entry intact; no prices or internal keys. The PR branch was not deleted.

## Close-out of Rolex official extracts (Dec 3, 2026, evening ET)

PRs #20–#28 are all on main as merge commits. Production after #28 lists **377 unique Rolex configurations**, covering every row in the current official extracts. Find a Watch nav and exactly one sitemap entry remain; preview paths 404; no prices or internal review data in public files. All nine `build/rolex-batch-*` branches were left in place.

## Omega Batch 1 (PR #29)

### PR #29 production deploy
- Merged (merge commit, after the branch already contained main `d25ab78`): Thursday Dec 3, 2026, 7:29:04 PM ET (`610a46cf713103a1f3c531efd09d49d42ed5daa9`). Main before this merge: `d25ab78ac9905a5528dd7ac6114d8c4c838e147d` (the revert target if Omega must be withdrawn: revert the merge commit with `git revert -m 1 610a46c`; Rolex files are untouched by it).
- Branch head at merge: `67bedba9ff20c9febdf22db53e9db2b38312cb4d`. `pr-checks` passed on that head (also after marking ready). The PR was a draft until it was marked ready at about 7:27 PM ET.
- Pages run 47236671611 succeeded. Deploy job started 7:30:05 PM ET and finished 7:33:01 PM ET.
- Live check passed: 425 records (377 Rolex, 48 Omega). `live-verify-full.py` (EXPECT_COUNT=425, EXPECT_ROLEX=377, EXPECT_OMEGA=48, ROLEX_DIR set) passed (22 checks): live Rolex data files byte-identical to the repository, brands alphabetical (Choose a brand, Omega, Rolex) at 390 px, dotted and compact Omega references (1 card each), Omega model searches (24, 8, 8), Rolex and Omega references not found under the other brand, exact not-found messages, Rolex searches and My Collection unchanged, one sitemap entry (232 URLs), mobile nav intact, no currency amounts or internal keys. 390 px shots are in `/workspace/site-shots/omega1-live/`. The branch `build/omega-batch-1` was not deleted.
- The first live run stopped on an Omega dropdown assertion that read the list before the page had loaded the index (the script, not the site). I fixed the script to wait for the options and re-ran; the second run passed everything.

## Omega Batch 2 (PR #30)

### PR #30 production deploy
- Merged (merge commit, after the branch already contained main `610a46c`): Thursday Dec 3, 2026, 8:35:02 PM ET (`b3d3a1af8721fa9d203f33065dd9542b42c019eb`). Main before this merge: `610a46cf713103a1f3c531efd09d49d42ed5daa9` (the revert target if Omega Batch 2 must be withdrawn: revert the merge commit with `git revert -m 1 b3d3a1a`; Rolex files are untouched by it, and the held Observatory was never published).
- Branch head at merge: `3b9524a1f0b11c332578c3e2cd7504f6ebbda40f`. `pr-checks` passed on that head, and again after the PR was marked ready at about 8:33 PM ET.
- Pages run 47244690151 succeeded. Build finished 8:35:57 PM ET. Deploy job started 8:36:04 PM ET and finished 8:37:58 PM ET. IndexNow finished 8:39:29 PM ET.
- Live check passed: **450** unique records (377 Rolex, 73 Omega). `live-verify-full.py` (EXPECT_COUNT=450, EXPECT_ROLEX=377, EXPECT_OMEGA=73, ROLEX_DIR set) passed (31 checks): live Rolex data files byte-identical to the repository, brands alphabetical at 390 px, Batch 1 and Batch 2 Omega searches (Speedmaster 38 x11, Constellation Observatory x8, Ladymatic x4, Tourbillon x2, dotted and compact references), the held Observatory `140.53.39.21.99.002` / `14053392199002` not found, "Numbered Edition" not found, Rolex searches and My Collection unchanged, one sitemap entry (232 URLs), mobile nav intact, no currency amounts or internal keys. 390 px shots are in `/workspace/site-shots/omega2-live/`. The branch `build/omega-batch-2` was not deleted.
- Held internally, not public: `omega-14053392199002`. First hands-on read recorded Dial color "Sedna™ gold"; three later fresh loads recorded "Pink". Both observations are in `batch2_verification.csv` and `batch2_corrected_result.csv` (explicit FAIL). Neither dial is published. A person-level independent check of the official page is still required before this record can be public.
- The first live-verify run stopped on a script assertion that Omega source links must start with `watch-omega-speedmaster-` (the Observatory cards correctly link to `watch-omega-constellation-...`). I generalized the prefix and re-ran; the second run passed everything. The site was not at fault.

## Omega Batch 3 (PR #31)

### PR #31 production deploy
- Merged (merge commit, after the branch already contained main `b3d3a1a`): Friday Dec 4, 2026, 12:25:38 AM ET (`8160771b49c463ef3a13ae7500b939cdc9e8a4ff`). Main before this merge: `b3d3a1af8721fa9d203f33065dd9542b42c019eb` (the revert target if Omega Batch 3 must be withdrawn: revert the merge commit with `git revert -m 1 8160771`; Rolex files are untouched by it, and the held Observatory was never published).
- Branch head at merge: `27a89ea4ad2540c780316e78a378619b65c89d89`. `pr-checks` passed on that head, and again after the PR was marked ready at about 12:23 AM ET.
- Pages run 47273780767 succeeded. Build finished 12:26:34 AM ET. Deploy job started 12:26:39 AM ET and finished 12:26:57 AM ET. IndexNow finished 12:28:42 AM ET.
- Live check passed: **467** unique records (377 Rolex, 90 Omega). `live-verify-full.py` (EXPECT_COUNT=467, EXPECT_ROLEX=377, EXPECT_OMEGA=90, ROLEX_DIR set) passed (37 checks): live Rolex data files byte-identical to the repository, brands alphabetical at 390 px, Batch 1–3 Omega searches including Planet Ocean 600M x9 and 6000M x8 and dotted/compact `217.32.42.21.01.001`, the held Observatory `140.53.39.21.99.002` / `14053392199002` not found, "Numbered Edition", "Ultra Deep" and "Ultra Deep Summer Blue" not found, Rolex searches and My Collection unchanged, one sitemap entry (232 URLs), mobile nav intact, Find a Watch UI unchanged, no currency amounts or internal keys. 390 px shots are in `/workspace/site-shots/omega3-live/`. The branch `build/omega-batch-3` was not deleted.

## Omega Batch 4 (PR #32)

### PR #32 production deploy
- Merged (merge commit, after the branch already contained main `8160771`): Friday Dec 4, 2026, 1:43:42 AM ET (`6049730e934b2ddfb65bf5058c8621f41170a18d`). Main before this merge: `8160771b49c463ef3a13ae7500b939cdc9e8a4ff` (the revert target if Omega Batch 4 must be withdrawn: revert the merge commit with `git revert -m 1 6049730`; Rolex files are untouched by it, and the held Observatory was never published).
- Branch head at merge: `9659b9b342f313c7f5d53a4acba109122f89e0cd`. `pr-checks` passed on that head, and again after the PR was marked ready at about 1:42 AM ET.
- Pages run 47283579722 succeeded. Build finished 1:44:36 AM ET. Deploy job started 1:44:41 AM ET and finished 1:45:08 AM ET. IndexNow finished 1:46:34 AM ET.
- Live check passed: **515** unique records (377 Rolex, 138 Omega). `live-verify-full.py` (EXPECT_COUNT=515, EXPECT_ROLEX=377, EXPECT_OMEGA=138, ROLEX_DIR set) passed (46 checks): live Rolex data files byte-identical to the repository, brands alphabetical at 390 px, Batch 1–4 Omega searches including Diver 300M x26 and Aqua Terra 150M x22 and dotted/compact `210.30.42.20.03.004`, the held Observatory `140.53.39.21.99.002` / `14053392199002` not found, "Numbered Edition", "Ultra Deep", "Ultra Deep Summer Blue", "James Bond Edition", "Spectre Edition", "America's Cup", "Milano Cortina 2026" and "Paris 2024" not found, Rolex searches and My Collection unchanged, one sitemap entry (232 URLs), mobile nav intact, Find a Watch UI unchanged, no currency amounts or internal keys. 390 px shots are in `/workspace/site-shots/omega4-live/`. The branch `build/omega-batch-4` was not deleted.

## Omega Batch 5 (PR #33)

### PR #33 production deploy
- Merged (merge commit, after the branch already contained main `6049730`): Friday Dec 4, 2026, 3:41:25 AM ET (`c3a8fc307ad4ee26ec1ce75da5cc6574b6aa9bbe`). Main before this merge: `6049730e934b2ddfb65bf5058c8621f41170a18d` (the revert target if Omega Batch 5 must be withdrawn: revert the merge commit with `git revert -m 1 c3a8fc3`; Rolex files are untouched by it, and both held records were never published).
- Branch head at merge: `669bdfa0fab9cce5be97ac5ad3b99f731378a30c`. `pr-checks` passed on that head, and again after the PR was marked ready at about 3:39 AM ET.
- Pages run 47299740560 succeeded. Build finished 3:42:21 AM ET. Deploy job started 3:42:26 AM ET and finished 3:43:10 AM ET. IndexNow finished 3:44:32 AM ET.
- Live check passed: **564** unique records (377 Rolex, 187 Omega). `live-verify-full.py` (EXPECT_COUNT=564, EXPECT_ROLEX=377, EXPECT_OMEGA=187, ROLEX_DIR set) passed (56 checks): live Rolex data files byte-identical to the repository, Omega served from both `omega-1.json` (146) and `omega-2.json` (41) with sampled searches from each file (including `220.10.41.21.01.002` / `210.30.42.20.01.001` from omega-1 and `310.60.42.50.01.001` / `332.12.41.51.11.001` from omega-2), Diver 300M x43 and Aqua Terra 150M x54 (first 50 cards shown), brands alphabetical at 390 px, both held ids `140.53.39.21.99.002` / `14053392199002` and `210.32.42.20.10.001` / `21032422010001` not found, "Summer Blue" and earlier edition nicknames not found, Rolex searches and My Collection unchanged, one sitemap entry (232 URLs), mobile nav intact, Find a Watch UI unchanged, no currency amounts or internal keys. 390 px shots are in `/workspace/site-shots/omega5-live/`. The branch `build/omega-batch-5` was not deleted.

## Omega Batch 6 (PR #34)

### PR #34 production deploy
- Merged (merge commit, after the branch already contained main `c3a8fc3`): Friday Dec 4, 2026, 4:29:21 AM ET (`ac2b5a1afd34018fdfb8a0ed9b11b81701d9bcab`). Main before this merge: `c3a8fc307ad4ee26ec1ce75da5cc6574b6aa9bbe` (the revert target if Omega Batch 6 must be withdrawn: revert the merge commit with `git revert -m 1 ac2b5a1`; Rolex files are untouched by it, and both held records were never published).
- Branch head at merge: `9e8cbc9007023dab46b2e77aab6840c1fad9c676`. `pr-checks` passed on that head after the PR was marked ready at 4:27:08 AM ET (run 47306641602 / job 144951234432, 1m21s, finished 4:28:49 AM ET).
- Pages run 47306976886 succeeded. Build finished 4:30:21 AM ET. Deploy job started 4:30:26 AM ET and finished 4:31:07 AM ET. IndexNow finished 4:32:30 AM ET.
- Live check passed: **611** unique records (377 Rolex, 234 Omega). `live-verify-full.py` (EXPECT_COUNT=611, EXPECT_ROLEX=377, EXPECT_OMEGA=234, ROLEX_DIR set) passed (68 checks): live Rolex data files byte-identical to the repository, Omega served from both `omega-1.json` (147) and `omega-2.json` (87) with sampled searches from each file plus Batch 6 searches (Aqua Terra Shades x22, Railmaster x4, Ploprof 1200M, dotted and compact `227.32.55.21.03.001` / `22732552103001` and `220.10.38.20.13.003`), Aqua Terra 150M x56 (first 50 cards shown), brands alphabetical at 390 px, both held ids `140.53.39.21.99.002` / `14053392199002` and `210.32.42.20.10.001` / `21032422010001` not found, "Summer Blue" and earlier edition nicknames not found, Rolex searches and My Collection unchanged, one sitemap entry (232 URLs), mobile nav intact, Find a Watch UI unchanged, no currency amounts or internal keys. The live Ploprof card shows the official case size **55 x 45 mm**. A My Collection save, note edit, backup, delete and restore round-trip kept the watch identity (`catalogue_id` `omega-22732552103001`, model Seamaster Ploprof 1200M, reference `227.32.55.21.03.001`) and the edited note; `case_size_mm` is a catalogue field on the Find a Watch card, not a My Collection field, and is not stored in the backup JSON. After restore the live card still shows 55 x 45 mm. 390 px shots are in `/workspace/site-shots/omega6-live/`. The branch `build/omega-batch-6` was not deleted.

## Omega Batch 7 (PR #35)

### PR #35 production deploy
- Merged (merge commit, after the branch already contained main `ac2b5a1`): Friday Dec 4, 2026, 5:08:52 AM ET (`b743ac415cc3690531f3e9a9026fa18afd2032ba`). Main before this merge: `ac2b5a1afd34018fdfb8a0ed9b11b81701d9bcab` (the revert target if Omega Batch 7 must be withdrawn: revert the merge commit with `git revert -m 1 b743ac4`; Rolex files are untouched by it, and the held Observatory was never published).
- Branch head at merge: `03bfa19474b860c85c72d751cc2bbbdbcca5eff4`. `pr-checks` had already passed on first open, and passed again after the PR was marked ready at 5:07:29 AM ET (run 47312941300 / job 144972630450, started 5:07:35 AM ET, finished 5:08:32 AM ET).
- Pages run 47313154504 succeeded. Build finished 5:09:51 AM ET. Deploy job started 5:09:56 AM ET and finished 5:10:11 AM ET. IndexNow finished 5:11:36 AM ET.
- Live check passed: **653** unique records (377 Rolex, 276 Omega). `live-verify-full.py` (EXPECT_COUNT=653, EXPECT_ROLEX=377, EXPECT_OMEGA=276, ROLEX_DIR set) passed (74 checks): live Rolex data files byte-identical to the repository, Omega served from both `omega-1.json` (151) and `omega-2.json` (125) with sampled searches from each file plus Batch 7 searches (De Ville Mini Trésor x22, Constellation Meteorite-catalogue `131.30.41.21.99.001` / `13130412199001` printed only as Constellation, Mini Trésor `428.17.26.60.04.008`, Trésor `435.13.40.22.01.001`, and the previously held Diver `210.32.42.20.10.001` / `21032422010001`), Diver 300M x44 and Aqua Terra 150M x56 (first 50 cards shown), brands alphabetical at 390 px, the held Observatory `140.53.39.21.99.002` / `14053392199002` not found, "Meteorite" not found as a public line name, earlier edition nicknames not found, Rolex searches and My Collection unchanged, one sitemap entry (232 URLs), mobile nav intact, Find a Watch UI unchanged, no currency amounts or internal keys. 390 px shots are in `/workspace/site-shots/omega7-live/`. The branch `build/omega-batch-7` was not deleted.

## Omega Batch 8 (PR #36)

### PR #36 production deploy
- Merged (merge commit, after the branch already contained main `b743ac4`): Friday Dec 4, 2026, 8:23:46 AM ET (`05dfc52778f110683cae7f260b9b3abb9db51c9d`). Main before this merge: `b743ac415cc3690531f3e9a9026fa18afd2032ba` (the revert target if Omega Batch 8 must be withdrawn: revert the merge commit with `git revert -m 1 05dfc52`; Rolex files are untouched by it, and both held records were never published). A later news commit (`b27c926`, 8:26:55 AM ET) sits on top of this merge and is unrelated to the catalogue.
- Branch head at merge: `82f2bf8694e52f5291e9cfd91b615ee34360639b`. `pr-checks` had already passed on first open (run 47342586984), and passed again after the PR was marked ready at 8:21:52 AM ET (run 47343031781 / job 145075492118, started 8:21:59 AM ET, finished 8:23:14 AM ET).
- Pages run 47343345831 succeeded. Build finished 8:24:50 AM ET. Deploy job started 8:24:55 AM ET and finished 8:26:08 AM ET. IndexNow finished 8:27:35 AM ET.
- Live check passed: **698** unique records (377 Rolex, 321 Omega). `live-verify-full.py` (EXPECT_COUNT=698, EXPECT_ROLEX=377, EXPECT_OMEGA=321, ROLEX_DIR set) passed (85 checks): live Rolex data files byte-identical to the repository, Omega served from all three data files (`omega-1.json` 151, `omega-2.json` 144, `omega-3.json` 26) with sampled searches from each file plus Batch 8 searches (Aqua Terra 150M `220.10.38.20.01.004` / `22010382003004`, Aqua Terra Shades `220.20.34.20.10.002`, Diver 300M `210.92.44.20.01.003` / `21092442001003`), Diver 300M x67 and Aqua Terra 150M x74 (first 50 cards shown), Aqua Terra Shades x26, brands alphabetical at 390 px, the held Observatory `140.53.39.21.99.002` / `14053392199002` not found, the held disputed-dial Aqua Terra `220.58.38.20.99.007` / `22058382099007` not found, edition nicknames including Summer Blue not found, the internal "Black Black" tag not shown on any card, Rolex searches and My Collection unchanged, one sitemap entry (232 URLs), mobile nav intact, Find a Watch UI unchanged, no currency amounts or internal keys, and the collection / Ploprof backup-restore round trip. 390 px shots are in `/workspace/site-shots/omega8-live/`. The branch `build/omega-batch-8` was not deleted.
- `omega-22058382099007` (220.58.38.20.99.007) stays held: the printed official tech sheet says Dial color Sedna™ gold; the hidden page data and the rendered-browser read say Pink. Both observations are kept internally until a person confirms the dial from authoritative Omega documentation. The Observatory remains excluded.
- ChatGPT's next-batch order: the remaining Seamaster configurations, then Constellation and De Ville, at most 50 per PR.

## Omega Batch 9 (PR #37)

### PR #37 production deploy
- Merged (merge commit, after the branch already contained main `71ce7fc`): Friday Dec 4, 2026, 12:54:52 PM ET (`9e97a864cb29bd06aece08c14d82ef84cb011565`). Main before this merge: `71ce7fc News: Holthinrichs x Sartory-Billard New Deco, Vostra ALT-8080; log Dec 4 12 PM run` (the revert target if Omega Batch 9 must be withdrawn: revert the merge commit with `git revert -m 1 9e97a86`; Rolex files are untouched by it, and the held records were never published).
- Branch head at merge: `7b0b1b31fbbabac9f8c63e434f9d22d0521f8d19`. `pr-checks` had already passed on the draft (run 47391599518 / job 145246133044, started 12:52:08 PM ET, finished 12:53:27 PM ET) and was confirmed green before the merge. A further `pr-checks` run after the PR was marked ready also passed (run 47392092912 / job 145247866078, started 12:54:54 PM ET, finished 12:55:59 PM ET).
- Pages run 47392108600 succeeded. Build finished 12:55:52 PM ET. Deploy job started 12:55:58 PM ET and finished 12:59:03 PM ET. IndexNow finished 1:00:42 PM ET.
- Live check passed: **746** unique records (377 Rolex, 369 Omega). `live-verify-full.py` (EXPECT_COUNT=746, EXPECT_ROLEX=377, EXPECT_OMEGA=369, ROLEX_DIR set) passed (92 checks): live Rolex data files byte-identical to the repository, Omega served from all three data files (`omega-1.json` 154, `omega-2.json` 147, `omega-3.json` 68) with sampled searches from each file plus Batch 9 searches (Constellation x75, dotted and compact `131.10.28.60.01.001` / `13123412110001`, Planet Ocean 600M x10 including dotted and compact `215.30.40.20.03.002` / `21530402003002`), Diver 300M x67 and Aqua Terra 150M x74 (first 50 cards shown), Aqua Terra Shades x26, brands alphabetical at 390 px, the held Observatory `140.53.39.21.99.002` / `14053392199002` not found, the held disputed-dial Aqua Terra `220.58.38.20.99.007` / `22058382099007` not found, the held Burgundy/Red Constellation `131.15.28.60.11.001` / `13115286011001` not found, edition nicknames including Summer Blue not found, the internal "Black Black" tag not shown on any card, Rolex searches and My Collection unchanged, one sitemap entry (235 URLs), mobile nav intact, Find a Watch UI unchanged, no currency amounts or internal keys, and the collection / Ploprof backup-restore round trip. 390 px shots are in `/workspace/site-shots/omega9-live/`. The branch `build/omega-batch-9` was not deleted.
- ChatGPT's rulings, under Will's Dec 3 delegation: Planet Ocean 600M `215.30.40.20.03.002` is included (commercial availability is irrelevant to catalogue eligibility when the official specifications are verified; no schema change, no availability claim). Constellation `131.15.28.60.11.001` stays held: printed Dial color Burgundy, hidden structured data Red; both observations are kept internally until a person confirms from authoritative Omega documentation. The Observatory and `220.58.38.20.99.007` remain excluded.
- ChatGPT's next-batch order: finish the remaining Constellation and De Ville configurations, then revisit the outstanding Omega references before moving on to Cartier, at most 50 per PR.

## Collector’s Vault Fix 1 (PR #38)

### PR #38 production deploy
- Merged (merge commit, after confirming CI was green against latest main `604e751` and that all 746 catalogue records were byte-identical to main): Friday Dec 4, 2026, 7:00:53 PM ET (`0940caf2dab186f5186e7465a4c51a79bd08a0c7`). Main before this merge: `604e75131a91e2e958fd2013b7be10b359e4bbb0` (the News commit of 6:24:14 PM ET). The revert target if this storage change must be withdrawn: `git revert -m 1 0940caf`. The 746 catalogue records (377 Rolex, 369 Omega) were not changed by this merge.
- Branch head at merge: `f645272191ecff743712352ac5433109954d5655`. `pr-checks` had already passed on the draft against that head after `604e751` was on main (run 47447927607 / job 145442014270, started 6:35:15 PM ET, finished 6:36:18 PM ET) and was confirmed green before the merge. The branch `fix/unified-collection-storage` was not deleted.
- Pages run 47451205074 succeeded. Build finished 7:01:52 PM ET. Deploy job started 7:01:57 PM ET and finished 7:02:16 PM ET. IndexNow finished 7:03:40 PM ET.
- Live check passed: **746** unique records (377 Rolex, 369 Omega). `live-verify-full.py` (EXPECT_COUNT=746, EXPECT_ROLEX=377, EXPECT_OMEGA=369, ROLEX_DIR set) passed (92 checks), including searches, held-row exclusions, nickname exclusions, Rolex byte-identical files, and the Find a Watch My Collection save / edit / backup / restore round trip against the new authoritative key `mrtictoctalk:collection:v1`. Post-merge Playwright checks on the live site at 320 px, 390 px and desktop (1440 px) passed: both collection tools share the same authoritative storage; migration from `mrtictoctalk:my-collection` and `mrtictoctalk:/collector-vault/:v2` works; add, edit, delete, backup export and restore work; legacy recovery data is preserved; no personal collection data left the device (off-site newsletter and analytics loaders were blocked and carried no collection data). The official `_tools/tests/collection-browser.py` suite against a production Jekyll build of this merge plus a pre-merge main build also passed (13 checks), including the rollback path in which the prior pages read preserved legacy snapshots and reapplying the fix resumes the unified data. 390 px and desktop shots are in `/workspace/site-shots/pr38-live/`.
- **Ownership changes made after migration, if this merge is reverted:** A code rollback (`git revert -m 1 0940caf`) makes the prior pages read the preserved legacy snapshots under `mrtictoctalk:my-collection` and `mrtictoctalk:/collector-vault/:v2`. Those snapshots reflect the pre-migration collection and can include watches that were deleted after migration. Edits, additions and deletions made after migration remain in the unified key `mrtictoctalk:collection:v1` and in any unified JSON backup. Legacy page versions predate the unified backup marker and will require the unified UI (or a restored unified backup after the fix is reapplied) to recover those post-migration ownership changes. During a rollback window: export a unified JSON backup first; keep the unified key and that backup; do not collect new edits on the legacy pages; do not reset the shared key on a collector’s original profile. A later rollout of the unified code resumes the most recent unified collection. Any data collected in legacy pages during the window should be reviewed and merged from backup. Keep the recovery instructions in `_tools/COLLECTION-STORAGE.md` (Recovery and rollback).

## Docs PR #39

### PR #39 production deploy
- Merged (merge commit): Friday Dec 4, 2026, 7:16:51 PM ET (`e043ebd04471467f8dc140e2fe9464ac4cf10467`). Main before this merge: `0940caf2dab186f5186e7465a4c51a79bd08a0c7` (PR #38). The revert target if these status notes must be withdrawn: `git revert -m 1 e043ebd`. This PR changed only `_catalogue_preview/reports/PHASE_STATUS.md` (Batch 9 live at 746, and the Collector’s Vault Fix 1 / PR #38 deploy and recovery notes). Catalogue records were unchanged.
- Branch head at merge: `b193598de3848d0c4c33fb8920e4676ac7801bd8`. `pr-checks` had already passed on the draft and was confirmed green before the merge. The branch `docs/pr38-unified-storage` was not deleted.
- Pages run 47453211023 succeeded. Build finished 7:17:48 PM ET. Deploy job started 7:17:53 PM ET and finished 7:18:10 PM ET. IndexNow finished 7:19:30 PM ET. Production still listed 746 unique configurations (377 Rolex, 369 Omega).

## Omega Batch 10 (PR #40)

### PR #40 production deploy
- Main after PR #39 (`e043ebd`) was merged into `build/omega-batch-10` with a normal merge commit (`ced81cd7350770cba94f5677f9ec6f7192cb0a30`). `PHASE_STATUS.md` was resolved by hand so the newer Batch 10 draft notes and all Fix 1 deployment and recovery documentation were both kept. CI was re-run and passed (run 47453614902 / job 145461398460) before the merge. The two Lilac references `131.15.29.20.60.001` and `131.18.29.20.60.001` stayed excluded. The existing 369 Omega records and all 377 Rolex records were byte-identical to main.
- Merged (merge commit): Friday Dec 4, 2026, 7:23:32 PM ET (`5a5bbf3a5bf5a69ac68f71baaf5aa2c835ec4f18`). Main before this merge: `e043ebd04471467f8dc140e2fe9464ac4cf10467`. The revert target if Omega Batch 10 must be withdrawn: `git revert -m 1 5a5bbf3`. Rolex files are untouched by it, and the held records were never published.
- Branch head at merge: `ced81cd7350770cba94f5677f9ec6f7192cb0a30`. The branch `build/omega-batch-10` was not deleted.
- Pages run 47454024577 succeeded. Build finished 7:24:33 PM ET. Deploy job started 7:24:37 PM ET and finished 7:24:54 PM ET. IndexNow finished 7:26:17 PM ET.
- Live check passed: **794** unique records (377 Rolex, 417 Omega). `live-verify-full.py` (EXPECT_COUNT=794, EXPECT_ROLEX=377, EXPECT_OMEGA=417, ROLEX_DIR set) passed (101 checks): live Rolex data files byte-identical to the repository, Omega served from all three data files (`omega-1.json` 155, `omega-2.json` 148, `omega-3.json` 114) with sampled searches from each file plus Batch 10 searches (Constellation x116, De Ville Prestige x7, dotted and compact `131.10.29.20.52.001` / `13110256002002` and `434.20.42.22.02.001` / `43420412102001`), held rows not found (`131.15.29.20.60.001` / `13115292060001`, `131.18.29.20.60.001` / `13118292060001`, plus the earlier Burgundy/Red, disputed-dial Aqua Terra and Observatory holds), edition nicknames including Summer Blue not found, Rolex searches and My Collection unchanged, and the collection / Ploprof backup-restore round trip against `mrtictoctalk:collection:v1`. A separate 390 px live spot-check of the new Constellation and De Ville Prestige cards also passed (8 checks). 390 px shots are in `/workspace/site-shots/omega10-live/`.

## Docs PR #41

### PR #41 production deploy
- Merged (merge commit): Friday Dec 4, 2026, 8:08:25 PM ET (`f78566bef5c542078df2840b4315a6a8c8938e03`). Main before this merge: `5a5bbf3a5bf5a69ac68f71baaf5aa2c835ec4f18` (PR #40). The revert target if these status notes must be withdrawn: `git revert -m 1 f78566b`. This PR changed only `_catalogue_preview/reports/PHASE_STATUS.md` (Batch 10 live at 794, and the PRs #39 and #40 deploy notes). Catalogue records were unchanged.
- Branch head at merge: `d032f911ef836556b933c745e6350b45afbcbd76`. `pr-checks` had already passed on the draft (run 47454576047 / job 145464669347) and was confirmed green before the merge. The branch `docs/batch10-live` was not deleted.
- Pages run 47459348732 succeeded. Build finished 8:09:19 PM ET. Deploy job started 8:09:24 PM ET and finished 8:09:52 PM ET. IndexNow finished 8:11:14 PM ET. Production still listed 794 unique configurations (377 Rolex, 417 Omega).

## Collector’s Vault Fix 2 (PR #42)

### PR #42 production deploy
- Main after PR #41 (`f78566b`) was merged into `fix/collection-restoration-reliability` with a normal merge commit (`ec59f60633b6aac90f1dd51a30747e5c9659b2aa`). That merge brought only the docs-only `PHASE_STATUS.md` change from #41; the Fix 2 code and tests were otherwise unchanged (+258 / -30 across the same 7 files). Catalogue records stayed byte-identical to main. CI was re-run on that head and passed (run 47459389238 / job 145480887662, started 8:08:54 PM ET, finished 8:10:38 PM ET) before the merge.
- Merged (merge commit): Friday Dec 4, 2026, 8:10:52 PM ET (`14783c6857f2db819a2ee0ec51e64b1f1fbfa5ef`). Main before this merge: `f78566bef5c542078df2840b4315a6a8c8938e03`. The revert target if this restoration and write-error change must be withdrawn: `git revert -m 1 14783c6`. The 794 catalogue records (377 Rolex, 417 Omega) were not changed by this merge.
- Branch head at merge: `ec59f60633b6aac90f1dd51a30747e5c9659b2aa`. The branch `fix/collection-restoration-reliability` was not deleted.
- Pages run 47459622783 succeeded. Build finished 8:12:07 PM ET. Deploy job started 8:12:12 PM ET and finished 8:12:58 PM ET. IndexNow finished 8:14:21 PM ET.
- Live check passed: **794** unique records (377 Rolex, 417 Omega). `live-verify-full.py` (EXPECT_COUNT=794, EXPECT_ROLEX=377, EXPECT_OMEGA=417, ROLEX_DIR set) passed (101 checks), including Rolex files byte-identical to the repository, Omega served from all three data files, Batch 10 searches, held-row and nickname exclusions, and the Find a Watch My Collection save / edit / backup / restore round trip against `mrtictoctalk:collection:v1`. Post-merge Playwright checks on the live site at 320 px, 390 px and desktop (1440 px) passed (11 checks): both collection tools share the same authoritative storage; migration, add, edit, delete, backup export and restore work; a confirmed restore of damaged shared data keeps the original bytes in held records (a cancelled restore leaves the damaged value in place); a storage-blocked write shows the plain recovery message, leaves the collection unchanged and re-enables the Import button; no personal collection data left the device (off-site newsletter and analytics loaders were blocked and carried no collection data). 320, 390 and 1440 px shots are in `/workspace/site-shots/pr42-live/`.
- **Rollback of Fix 2:** Export a JSON backup first, then revert only this PR's code with `git revert -m 1 14783c6`. The previous version (main after Fix 1) reads the same unified key, including held recovery records. Keep `mrtictoctalk:collection:v1`, both legacy keys and backup receipts in place. Do not reset the shared key on a collector’s original profile. The pre-PR #38 rollback procedure remains in the Fix 1 section above and in `_tools/COLLECTION-STORAGE.md`.
- **Future usability improvements (not release blockers):** (1) The Vault Merge button still appears when the shared collection is damaged; merge then fails safely with the plain “original data is preserved” message (Find already disables Merge in that state). (2) In-page review and repair of individual held or conflicting entries is not built; those entries travel in JSON backups today.

## Docs PR #43

### PR #43 production deploy
- Merged (merge commit): Friday Dec 4, 2026, 9:13:01 PM ET (`879e9f57b5e9c69a75732cd9e2b533b382f593a3`). Main before this merge: `14783c6857f2db819a2ee0ec51e64b1f1fbfa5ef` (PR #42). The revert target if these Fix 2 live notes must be withdrawn: `git revert -m 1 879e9f57`. This PR changed only `_catalogue_preview/reports/PHASE_STATUS.md` (Collector’s Vault Fix 2 live notes for PRs #41 and #42). Catalogue records were unchanged.
- Branch head at merge: `6bbf016907ec0e9ba430cf52947fdbe35fb4e096`. `pr-checks` had already passed on the draft (run 47460170810 / job 145483477057) and remained green. The branch `docs/pr42-fix2-live` was not deleted.
- Pages run 47466176294 succeeded. Build finished 9:13:55 PM ET. Deploy job started 9:14:01 PM ET and finished 9:14:19 PM ET. IndexNow finished 9:15:46 PM ET. Production still listed 794 unique configurations (377 Rolex, 417 Omega).

## Find a Watch retry / Fix 3 (PR #44)

### PR #44 production deploy
- The PR body rollback wording was corrected before merge so that an approved undo uses a merge commit only (`git revert -m 1 <merge-sha>` through a reviewed PR; do not squash). Rollback remains code-only. (A first GraphQL edit timed out and briefly cleared the PR body; the full body was restored immediately from the previously captured text, with that merge-commit-only sentence in place, before the merge.)
- Main after PR #43 (`879e9f57`) was merged into `fix/find-a-watch-retry` with a normal merge commit (`c55b153153a5bfd02c5f8e2e74b601555e909978`). That merge brought only the docs-only `PHASE_STATUS.md` change from #43; the Fix 3 code and tests were otherwise unchanged (+445 / -28 across the same 3 files). Catalogue records stayed byte-identical to main. CI was re-run on that head and passed (run 47466258693 / job 145503708777, started 9:13:57 PM ET, finished 9:14:59 PM ET) before the merge.
- Merged (merge commit): Friday Dec 4, 2026, 9:16:09 PM ET (`a222736af4f689894bde0107e3b8e19e9d833337`). Main before this merge: `879e9f57b5e9c69a75732cd9e2b533b382f593a3`. The revert target if this catalogue-request retry change must be withdrawn: `git revert -m 1 a222736`. The 794 catalogue records (377 Rolex, 417 Omega) were not changed by this merge.
- Branch head at merge: `c55b153153a5bfd02c5f8e2e74b601555e909978`. The branch `fix/find-a-watch-retry` was not deleted.
- Pages run 47466500207 succeeded. Build finished 9:17:50 PM ET. Deploy job started 9:17:55 PM ET and finished 9:18:15 PM ET. IndexNow finished 9:19:37 PM ET. Live `watch-search/find.js` matched main `a222736` (SHA-256 `6c87072a86632f8cbd68384f41d1b04380db291bb691020874ceb1a8303e2cb7`).
- Live check passed: **794** unique records (377 Rolex, 417 Omega), unchanged. `live-verify-full.py` (EXPECT_COUNT=794, EXPECT_ROLEX=377, EXPECT_OMEGA=417, ROLEX_DIR set) passed (101 checks), including Rolex files byte-identical to the repository, Omega served from all three data files (`omega-1.json` 155, `omega-2.json` 148, `omega-3.json` 114), Batch 10 searches (Constellation ×116, De Ville Prestige ×7, dotted and compact checks), held-row and nickname exclusions, and the Find a Watch My Collection save / edit / backup / restore round trip against `mrtictoctalk:collection:v1`. A separate live collection check (`live-collection-check-pr42.py`) also passed (11 checks): both collection tools still share the same authoritative storage; migration, add, edit, delete, backup export and restore work; a confirmed restore of damaged shared data keeps the original bytes in held records; a storage-blocked write shows the plain recovery message; no personal collection data left the device. Shots are in `/workspace/site-shots/pr44-live/` and `/workspace/site-shots/pr44-live-collection/`.
- **Rollback of Fix 3:** Revert only this PR's code with `git revert -m 1 a222736` through a reviewed PR. Catalogue data files are untouched by this merge. Collection storage (`mrtictoctalk:collection:v1` and both legacy keys) is unchanged by this revert.

## Omega Batch 11 (PR #45)

### PR #45 production deploy
- Opened as a draft off main `14783c6857f2db819a2ee0ec51e64b1f1fbfa5ef`. First head: `e73ab61912f0dc33af2d8cf71ec7395f82d67594`. Independent review: `/workspace/open-db/batch11_pr_independent_review.md` (PASS). Last-winning review file: `batch11_independent_review.csv`. `pr-checks` passed on that head (run 47466105526 / job 145503187947).
- After PRs #43 and #44, current main (`a222736af4f689894bde0107e3b8e19e9d833337`) was brought into `build/omega-batch-11` with a normal merge commit (`c985107d82ea46b5dcb703ddee0d04a8b5a41d64`). The only conflict was `_catalogue_preview/reports/PHASE_STATUS.md`, resolved by keeping both the live Fix 2 (PR #42) bullet and the Batch 11 draft bullet. Find a Watch on the branch then included the merged Fix 3 retry code from #44. Catalogue contents were unchanged by that merge (still 49 new Prestige records; held `434.23.40.20.02.001` excluded). CI was re-run on `c985107` and passed (run 47467227281 / job 145506903036, started 9:23:23 PM ET, finished 9:24:43 PM ET). Main had not moved when ChatGPT approved the merge.
- Merged (merge commit): Friday Dec 4, 2026, 9:28:17 PM ET (`baeff54dee80b1f43e798fee06896beb36b519ac`). Main before this merge: `a222736af4f689894bde0107e3b8e19e9d833337`. The revert target if Omega Batch 11 must be withdrawn: `git revert -m 1 baeff54`. Rolex files are untouched by it, and the held records were never published.
- Branch head at merge: `c985107d82ea46b5dcb703ddee0d04a8b5a41d64`. The branch `build/omega-batch-11` was not deleted.
- Pages run 47467721910 succeeded. Build finished 9:29:18 PM ET. Deploy job started 9:29:23 PM ET and finished 9:29:41 PM ET. IndexNow finished 9:31:12 PM ET.
- Live check passed: **843** unique records (377 Rolex, 466 Omega). `live-verify-full.py` (EXPECT_COUNT=843, EXPECT_ROLEX=377, EXPECT_OMEGA=466, ROLEX_DIR set) passed (107 checks): live Rolex data files byte-identical to the repository; Omega served from all four data files (`omega-1.json` 155, `omega-2.json` 149, `omega-3.json` 143, `omega-4.json` 19) with sampled searches from each file plus Batch 11 searches (De Ville Prestige ×56, dotted and compact `434.23.41.21.02.001` / `43410402010001` and `434.55.34.20.61.001`); all six held references not found (`131.15.29.20.60.001` / `13115292060001`, `131.18.29.20.60.001` / `13118292060001`, `131.15.28.60.11.001` / `13115286011001`, `220.58.38.20.99.007` / `22058382099007`, `140.53.39.21.99.002` / `14053392199002`, and `434.23.40.20.02.001` / `43423402002001`); Chrono Chime and edition nicknames including Summer Blue not found; Rolex searches and My Collection unchanged, including the collection / Ploprof backup-restore round trip against `mrtictoctalk:collection:v1`. A separate live collection check (`live-collection-check-pr42.py`) also passed (11 checks). Shots are in `/workspace/site-shots/omega11-live/` and `/workspace/site-shots/omega11-live-collection/`.
- Deployment docs: draft PR https://github.com/williec677/williec677.github.io/pull/46 (`docs/batch11-live`, head `375ef0b87f9bdd1e70145294eb176fd67622decf`) updates `_catalogue_preview/reports/PHASE_STATUS.md` so Batch 11 is recorded as live at 843, with the Pages deploy times and `git revert -m 1 baeff54`. Catalogue records are unchanged. This docs PR has not been merged.

## Omega Batch 12 (PR #48, merged Dec 4, 2026, 11:17:11 PM ET; see the merged entry at the end of this file)

### Draft PR (not merged)
- Opened as a draft off current main `baeff54dee80b1f43e798fee06896beb36b519ac` (0 behind). Branch `build/omega-batch-12`. Head: `c9dcff7185b6d5a4a39dec7f12d2b10dcb79bfb6`. PR: https://github.com/williec677/williec677.github.io/pull/48. Real diff vs main: 10 files, +1181 / −89.
- Independent review: `/workspace/open-db/batch12_pr_independent_review.md` (PASS). Last-winning review file: `batch12_independent_review.csv` (38 PASS, 1 FAIL, 11 UNSURE).
- Contents: 38 new official records (De Ville Prestige ×24, De Ville Trésor ×6, Speedmaster Chronoscope ×7, Speedmaster Pilot ×1). Held out: `434.10.30.60.02.001` (printed Silvery rose vs hidden Silver). 11 rows pending a later browser retry are listed in `enrichment/omega/batch12_browser_pending.csv`. Every earlier held reference stays excluded. Rolex files and the previous 466 Omega records are byte-identical to main. Projected post-merge counts: **881** total (377 Rolex, 504 Omega), four Omega data files (156 / 150 / 146 / 52).
- Local checks on this head: Node suite 192/192, public-release tests 59/59, `check-production.mjs` passed against Jekyll builds of main and this branch, local live-verify-style check 39/39 at expected 881 / 377 / 504. `pr-checks` on this head: SUCCESS (run 47475646957 / job 145534329359, about 1 minute 15 seconds).
- Do not merge until approved. After a merge, the revert target would be `git revert -m 1 <merge-commit>`. The branch must not be deleted.

## Docs: Omega Batch 11 live (PR #46)
- Merged (merge commit): Friday Dec 4, 2026, 11:01:13 PM ET (`6eb48c05c93a73a257377c8b8732daeb2f314dcb`). Main before this merge: `baeff54dee80b1f43e798fee06896beb36b519ac`. Branch head at merge: `375ef0b87f9bdd1e70145294eb176fd67622decf`. `pr-checks` passed on that head, before it was marked ready and again after (latest run 47476109412). The branch `docs/batch11-live` was not deleted.
- Pages run 47476371730 succeeded. Build finished 11:02:16 PM ET. Deploy job started 11:02:21 PM ET and finished 11:02:39 PM ET. IndexNow finished 11:04:01 PM ET. Only `_catalogue_preview/reports/PHASE_STATUS.md` changed (+8 / −3), so the live site is unchanged: production still lists 843 (377 Rolex, 466 Omega).
- Verified on main: `PHASE_STATUS.md` is identical to the PR #46 branch and records Batch 11 as merged and live at 843 with the deploy times and `git revert -m 1 baeff54`.
- **Rollback of PR #46:** `git revert -m 1 6eb48c05c93a73a257377c8b8732daeb2f314dcb` (docs only; no site or catalogue effect).

## Market Intelligence recovery (PR #47)
- Merged (merge commit): Friday Dec 4, 2026, 11:09:21 PM ET (`9ff661f56b3421bb7d77cdf4a1615c62c21af9f7`). Main before this merge: `6eb48c05c93a73a257377c8b8732daeb2f314dcb`. Branch head at merge: `bc2ff5ffda8fef5b5fbea607855171efbbb8f561` (the original head `20a5fef` plus a normal merge of main; no conflicts). `pr-checks` passed on that head before and after it was marked ready (runs 47476664760 and 47476969003). The branch `fix/market-intelligence-recovery` was not deleted.
- Pages run 47477103319 succeeded. Build 11:09:26–11:10:13 PM ET. Deploy 11:10:19–11:10:50 PM ET. IndexNow finished 11:12:12 PM ET.
- Files: `assets/js/market-explorer.js`, `market-intelligence/index.html`, `_tools/tests/collector-browser.py`. Production `market-explorer.js` is byte-identical to the repo.
- Production check of `/market-intelligence/` (read-only, other origins blocked) at 320, 390 and 1440 px: 66 checks, 0 failed (script `/workspace/vault-phase2/pr47-review/probe_live.py`, screenshots in `/workspace/site-shots/pr47-live/`). 'Seiko 5KX' returns the two Seiko 5 Sports records; 'Rolex coke gmt' shows the empty state with a 0 count; with every image request aborted, all 22 images' hero, figure and card-media containers and credit lines hide (collapsed sections opened first); charts render; the Find a Watch and Collector Vault links meet the 44 px target and navigate; no overflow; no private data in requests. The catalogue index still lists 843.
- **Rollback of PR #47:** `git revert -m 1 9ff661f56b3421bb7d77cdf4a1615c62c21af9f7` (restores the previous Market Intelligence JS and page; the catalogue is unaffected).

## Omega Batch 12 merged (PR #48)
- Merged (merge commit): Friday Dec 4, 2026, 11:17:11 PM ET (`298d601ad43e8109d3b271f488afee4b3cd79cea`). Main before this merge: `9ff661f56b3421bb7d77cdf4a1615c62c21af9f7`. Branch head at merge: `656249ceacfd6b3117f2d9e609d11cf60f667eb5` (original head `c9dcff7` plus a normal merge of main). The one conflict, in `_catalogue_preview/reports/PHASE_STATUS.md`, was resolved by keeping #46's live Batch 11 wording and deployment lines plus the Batch 12 bullet and Remaining-work text; the Batch 12 wording and the headline count were then changed from draft to merged (881 watches, 504 Omega). The catalogue files are unchanged by the merge: 156 + 150 + 146 + 52 = 504 Omega records, 377 Rolex. `pr-checks` passed on that head before and after it was marked ready (runs 47477521430 and 47477687466). The branch `build/omega-batch-12` was not deleted.
- Pages run 47477825500 succeeded. Build 11:17:18–11:18:19 PM ET. Deploy 11:18:24–11:18:42 PM ET. IndexNow finished 11:20:16 PM ET.
- Live checks against production after the deploy: the live index lists 881 (377 Rolex, 504 Omega); `live-verify-full.py` at EXPECT 881 / 377 / 504 passed 107 checks (log `/workspace/open-db/omega12_live_verify.log`, screenshots `/workspace/site-shots/omega12-live/`); `live-collection-check-pr42.py` passed 11 checks (log `omega12_live_collection.log`). `omega12_exclusion_check.py` found all 11 unverified rows (dotted and compact), the 7 held references and Chrono Chime absent from production (log `omega12_exclusion_check.log`).
- Test fixture updates needed in `live-verify-full.py` (script only, no site change): shard map entries `omega-31060425001001` and `omega-31092445101003` to omega-4, `omega-22010382001004` to omega-3 (as requested), plus two further values that the re-sharding changed: `omega-43410402010001` moved from omega-1 to omega-2, and the expected "De Ville Prestige" search count went from 56 to 80 (56 + 24 new, equal to the data). The first live run failed on those two stale expectations; every other check passed once they were corrected.
- **Rollback of PR #48:** `git revert -m 1 298d601ad43e8109d3b271f488afee4b3cd79cea` (returns the catalogue to 843 / 377 Rolex / 466 Omega; the revert must also undo the PHASE_STATUS wording). Do not delete the branch.
- Follow-up docs PR #49 (`docs/batch12-live`) added the Batch 12 deploy lines to `PHASE_STATUS.md` and was merged on Saturday Dec 5, 2026 (see the Docs PR #49 section below). The branch was not deleted.

## Docs PR #49

### PR #49 production deploy
- Merged (merge commit): Saturday Dec 5, 2026, 1:03:16 PM ET (`e17365439d7aaec11ab11821180056be2b0d5ab6`). Main before this merge: `a461fd0180de6d5b1be0177fda4655d638600409`. The revert target if these Batch 12 live notes must be withdrawn: `git revert -m 1 e17365439d7aaec11ab11821180056be2b0d5ab6`. This PR changed only `_catalogue_preview/reports/PHASE_STATUS.md` (Batch 12 deploy lines). Catalogue records were unchanged.
- Branch head at merge: `ac819a5541e0c9c53cbded8753ec91bcc99e6a0f`. `pr-checks` passed after the PR was marked ready. The branch `docs/batch12-live` was not deleted.
- Pages run 47551399783 succeeded. Build finished 1:04:59 PM ET. Deploy 1:05:03–1:05:21 PM ET. IndexNow finished 1:06:39 PM ET. Production still listed 881 unique configurations (377 Rolex, 504 Omega) until Batch 13 was merged minutes later.
- **Rollback of PR #49:** `git revert -m 1 e17365439d7aaec11ab11821180056be2b0d5ab6`. Do not delete the branch.

## Omega Batch 13 (PR #51)

### PR #51 production deploy
- Current main (including the PR #49 merge `e173654`) was merged into `build/omega-batch-13` with a normal merge commit (`50e8a53b34f7b08cbc8a9b96ee9038048f17e021`). That merge auto-merged `PHASE_STATUS.md` and brought in later news posts already on main; Rolex files and `omega-1.json`–`omega-3.json` stayed byte-identical to the Batch 13 commit. "Moonshine™ gold" in the published records uses U+2122 (no mojibake). `pr-checks` was re-run on that head and passed before the merge.
- Merged (merge commit): Saturday Dec 5, 2026, 1:07:05 PM ET (`faf0ac7d096b652ac7c40d41ad6a0eed8a00303f`). Main before this merge: `e17365439d7aaec11ab11821180056be2b0d5ab6`. The revert target if Omega Batch 13 must be withdrawn: `git revert -m 1 faf0ac7d096b652ac7c40d41ad6a0eed8a00303f`. Rolex files are untouched by it, and the seven held references and Chrono Chime were never published.
- Branch head at merge: `50e8a53b34f7b08cbc8a9b96ee9038048f17e021` (Batch 13 content commit `e2477f1968c59bb461178870983fca9644c384c6`). The branch `build/omega-batch-13` was not deleted.
- Pages run 47551777431 succeeded. Build finished 1:08:04 PM ET. Deploy 1:08:08–1:08:27 PM ET. IndexNow finished 1:09:49 PM ET.
- Live check passed: **892** unique records (377 Rolex, 515 Omega) across `omega-1.json` (156), `omega-2.json` (150), `omega-3.json` (146) and `omega-4.json` (63). `live-verify-full.py` (EXPECT_COUNT=892, EXPECT_ROLEX=377, EXPECT_OMEGA=515, ROLEX_DIR set) passed (107 checks), including Rolex files byte-identical to the repository, Omega served from all four data files, shard-map checks, held-row and nickname exclusions (including "Paris 2024" and Chrono Chime not found), and the Find a Watch My Collection save / edit / backup / restore round trip against `mrtictoctalk:collection:v1`. `live-collection-check-pr42.py` also passed (11 checks) on the live site. The 11 previously pending Batch 12 official Speedmaster pages are now public. The held Prestige `omega-43410306002001` and `omega-43423402002001`, the two held Lilac/Purple Constellation rows `omega-13115292060001` and `omega-13118292060001`, the held Burgundy/Red Constellation `omega-13115286011001`, the held Aqua Terra `omega-22058382099007` and the Observatory `omega-14053392199002` remain excluded. Chrono Chime is not published.
- Independent review: `/workspace/open-db/batch13_pr_independent_review.md` (PASS). Coverage-gap note: `/workspace/open-db/omega_coverage_gaps_2026-12-05.md`.
- **Rollback of PR #51:** `git revert -m 1 faf0ac7d096b652ac7c40d41ad6a0eed8a00303f` (returns the catalogue to 881 / 377 Rolex / 504 Omega; the revert must also undo the PHASE_STATUS wording if a later docs PR has already recorded the Batch 13 deploy). Do not delete the branch.
