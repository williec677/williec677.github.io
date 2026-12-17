---
published: false
---

# Codex build brief: MrTicTocTalk Collector's Vault phone app, Phase 1

Prepared Wed Dec 16, 2026 (ET) by HYAN CFO for Will. Status: brief only. Nothing has been committed, pushed, merged, spent or sent.

## 1. Goal

Turn the existing Collector's Vault at https://mrtictoctalk.com/collector-vault/ into a free phone app that people install from the browser (a Progressive Web App, PWA). There are no app stores in Phase 1. The model is a card collection app like Collectr or Poke Delver, but for watches: add a watch by searching, see your collection, and see its total value. Tracking stays free, and a paid tier may come later.

Camera scanning is out of v1. Live market prices need a paid data source, so values come from the owner's own estimate or, where we have one, our recorded retail price.

## 2. Repo and where things stand (checked Dec 16, 2026, about 3:10 PM ET)

- Repo: williec677/williec677.github.io (Jekyll on GitHub Pages, custom domain mrtictoctalk.com). Local clone: /workspace/site. Base: main at df57017 (Dec 16, 2026, 8:29 AM ET).
- Open draft PRs: #50 (accessibility, touches _layouts/default.html, collector-vault/index.html and Vault CSS/JS), #52 (docs only), #15, #13, #9 (older). Nothing app related is open.
- Vault PRs #56, #57, #59, #60 and #61 are all merged. Draft PR #59 was merged on Dec 14.

What the Vault already has, live on /collector-vault/:
- A private, browser only register. No account and no server. Records live in localStorage under the shared key mrtictoctalk:collection:v1 (legacy keys mrtictoctalk:/collector-vault/:v2 and mrtictoctalk:my-collection are still read). Owner photos live in IndexedDB (mrtictoctalk-vault-photos).
- Search to add across the 2,721 watch catalogue (watch-search/data/index.json: Audemars Piguet 488, Breitling 477, Grand Seiko 128, Hamilton 284, Omega 515, Patek Philippe 190, Rolex 377, Seiko 262), by brand, model, fan nickname or reference, with a confirm step ("Is this your watch?") and manual entry for watches not in the list. The same catalogue powers the /watches/ directory.
- Credited photos, Rolex official photos (credited "Image: Rolex"), and the owner's own photo per watch.
- Per watch fields: purchase date and price, personal estimate and its date, condition, box and papers, warranty, service history. Dashboard totals: watch count, purchase cost, service expenses, estimated value, gain or loss. Charts, filters and sorting.
- Wrist Check wear log, "My Vault" share card (Post and Story), insurance PDF with masked serials, service and warranty reminders shown when the Vault opens.
- Backup: JSON export and import (merge or replace) and CSV export.
- Mobile first styling that targets 48 px controls.

What is missing for an app (verified live):
- Manifest: exists at /assets/img/brand/site.webmanifest and is linked on every page, but "display" is "browser" and start_url is "/", so it cannot be installed as an app.
- Icons: 192 and 512 PNG icons exist and load (200). No maskable icon. apple-touch-icon 180 exists.
- Service worker: none. navigator.serviceWorker.getRegistrations() returns 0 on /collector-vault/.
- Offline support: none.
- Install prompt or add to home screen help: none.
- App style home screen: none. The Vault is one long web page with the site header, menu and footer.

Value data gap: the catalogue files hold specs only, no prices. Our retail price data is tiny: _data/market/retail.json has 7 records and _data/available_now.json has 12 models with list_price. So in Phase 1 most watches will get their value from the owner's estimate, and the retail fallback will only match a handful of references. Do not invent prices and do not pull prices from any outside site.

## 3. Ground rules for Codex (all phases)

1. Work on a new branch from main: codex/vault-app-phase1. Open a draft pull request only. Never merge, never push to main, never mark the PR ready for review, never rewrite history, never delete branches, never force push.
2. No paid services, no new accounts, no signups, no app store work, no analytics beyond the Vault's existing anonymous usage counts, no external APIs, no CDNs, no secrets or keys in code.
3. Keep the existing site safe. Additive changes only:
   - Build the app as a new page at /app/ with its own layout, its own manifest (/app/manifest.webmanifest) and a service worker scoped to /app/ (served at /app/sw.js).
   - Do not change assets/img/brand/site.webmanifest, _includes/head-icons.html, _layouts/default.html, collector-vault/index.html, the Vault storage code or formats, watch-search data, /watches/ pages, posts, CNAME, workflows, or anything under assets/social/.
   - Reuse the existing storage modules by importing them. The app and /collector-vault/ must read and write the same collection, so a watch added in one shows in the other.
   - Do not change any storage key, schema or backup format. New app only settings (for example "install banner dismissed") go in a new key such as mrtictoctalk:app-prefs:v1.
4. Privacy: everything stays on the phone. No watch names, values, dates, serials or photos go to analytics or any server. Photo credits stay visible where credited photos are shown.
5. Mobile first: test at 360x800, 390x844 and 412x915 viewports, plus 320 px wide for small phones. Tap targets 48 px or larger, 18 px or larger main text, safe area insets respected, no horizontal scroll.
6. Copy: plain words, no hyphens in new visible copy, no mention of AI, never show Will's last name.
7. Run the repo checks before each push: node --test _tools/tests/*.test.cjs _catalogue_preview/*.test.mjs, plus a Jekyll build, and confirm the PR checks workflow passes. Add new tests for new logic.
8. In the draft PR description, list what changed, the acceptance criteria with pass or fail for each, mobile screenshots, and how to roll back (revert the merge commit later, which only matters if Will approves a merge).

## 4. Phase 1 tasks

Phase 1 is the smallest useful app: installable, opens to a My Collection home screen with values, fast search to add, works offline for what is cached, keeps data on the phone, and exports it.

### Task 1: App shell page at /app/
Build /app/index.html with its own layout: no site menu, a slim top bar with the MrTicTocTalk logo and "Collector's Vault", and a bottom tab bar with Collection, Add, and More. More links to the full Vault page (/collector-vault/) for Wrist Check, share card, insurance PDF and backup import, plus the backup controls from Task 6.
Acceptance criteria:
- https://<preview or local build>/app/ loads with no console errors at 360, 390, 412 and 320 px wide.
- The page is noindex, like the other private tools.
- No site header menu or footer clutter; the bottom tab bar stays reachable above the phone's gesture area.
- /collector-vault/ and every other page render byte for byte the same as main, except for files the PR adds (show this with the PR checks comparison).

### Task 2: Installable manifest and icons
Add /app/manifest.webmanifest with name "MrTicTocTalk Collector's Vault", short_name "Vault", start_url "/app/", scope "/app/", display "standalone", orientation "portrait", theme and background colors matching the Vault (#171C20 or the existing brand navy), and icons.
Acceptance criteria:
- The manifest is valid JSON, served as application/manifest+json, linked only from /app/.
- Icons: 192x192 and 512x512 (reuse the existing brand icons), plus a 512x512 maskable icon with safe padding, and the 180x180 apple touch icon. Add apple-mobile-web-app-capable and apple-mobile-web-app-title meta tags on /app/ only.
- Chrome's installability checks pass for /app/ (manifest, icons, service worker, HTTPS). The site wide manifest is unchanged.

### Task 3: Service worker, offline shell and updates
Add /app/sw.js, registered only from /app/ with scope /app/.
Acceptance criteria:
- Precache the app shell: /app/, its CSS and JS, the icons, the manifest, and the catalogue index plus brand data files in watch-search/data/ (about 1.2 MB total). Cache watch photos as they are viewed (cache first, with a size cap).
- With the network off after one online visit, /app/ opens, shows the saved collection, and search to add still finds catalogue watches.
- Versioned cache names. A new version removes old caches on activate. When an update is waiting, show a small "Update ready" bar with a Reload button; never reload while the user is typing in a form.
- The service worker never intercepts requests outside /app/ except the static assets it needs (CSS, JS, catalogue data, images). It never caches POST requests, analytics, or anything with private data, and it does not touch /collector-vault/ behavior.
- A documented kill switch: if the service worker must be removed later, shipping an /app/sw.js that unregisters itself and clears its caches does it.

### Task 4: Add to home screen prompt
Acceptance criteria:
- On Android and desktop Chrome, capture beforeinstallprompt and show a dismissible "Install the Vault app" button or banner on /app/. Tapping it opens the browser install dialog.
- On iPhone and iPad Safari, where there is no install dialog, show a short dismissible hint: "Tap Share, then Add to Home Screen."
- When already running installed (display-mode standalone or navigator.standalone), no install prompt shows.
- A dismissed prompt stays dismissed (stored in mrtictoctalk:app-prefs:v1) and can be found again under More.
- The prompt never covers the bottom tab bar or a form.

### Task 5: My Collection home screen with values
Acceptance criteria:
- The home screen shows the total collection value in large type, the watch count, and a grid or list of the saved watches with photo, name, reference and value.
- Per watch value rule, in order: the owner's personal estimate if entered; otherwise our recorded retail price when the brand and reference match exactly in _data/market/retail.json or _data/available_now.json, labeled "Retail price"; otherwise "Add value".
- The total adds up the per watch values and says how many watches have no value yet (for example "3 of 8 watches have no value yet"). It never shows a made up number.
- Tapping "Add value" or a watch opens a simple value editor that saves to the existing personal estimate field through the existing storage module, with the estimate date set to today. Values entered in the app show on /collector-vault/ and the reverse.
- Empty state: "Your collection starts here" with one big Add button.
- Existing collections saved on /collector-vault/ appear in the app with no migration step and no change to stored data.
- Owner photos show when present; otherwise the credited catalogue photo; otherwise the silhouette.

### Task 6: Fast search to add
Acceptance criteria:
- The Add tab opens with the search box focused. Typing a brand, model, nickname or reference shows results with photo and reference as you type, using the existing catalogue search and easy add logic.
- Adding takes at most three taps after typing: pick the result, confirm "Is this your watch?", Add. Price and date stay optional.
- Manual entry is available for watches not in the list.
- After adding, the user lands back on My Collection with the new watch visible and the total updated.
- Search works offline once the catalogue is cached.
- Adding never creates duplicates silently: if the same reference is already saved, show "Already in your collection. Add another?"

### Task 7: Storage on the phone and export
Acceptance criteria:
- All data stays on the device in the existing stores. No accounts, no sync, no network writes.
- More has "Export backup (JSON)" and "Export spreadsheet (CSV)" that produce the same files as /collector-vault/, including Wrist Check days, serials and owner photos in the JSON file. A backup exported from the app restores on /collector-vault/ and the reverse.
- Ask the browser for persistent storage (navigator.storage.persist) when the app is installed, and show a gentle backup reminder if no export has been made in 30 days, reusing the existing reminder logic where possible.
- A short note explains that the collection is saved on this phone only.

### Task 8: Tests, mobile checks and PR
Acceptance criteria:
- Unit tests for the value rule and totals, the manifest contents, and the service worker cache list.
- Browser test (headless Chrome, mobile emulation) that loads /app/, adds a watch by search, sets a value, exports a backup, goes offline and reloads, and checks the same watch appears on /collector-vault/.
- Screenshots at 360, 390 and 412 px for the home screen, Add, install prompt, offline view and empty state, attached to the draft PR.
- Lighthouse PWA or installability checks reported in the PR, plus zero console errors.
- Draft PR titled "Collector's Vault app Phase 1: installable PWA" from codex/vault-app-phase1, left as draft.

## 5. Backlog (later phases, not Phase 1)

- Phase 2, Wishlist: save watches you want, with a target price, kept separate from owned watches.
- Phase 3, Price history: record value snapshots over time from owner estimates and our retail prices, and chart the collection total. No paid market data.
- Phase 4, Alerts: in app reminders for service, warranty and wishlist targets. Push notifications only if they can be done free and without accounts.
- Phase 5, Accounts and sync: optional sign in and sync across devices, only with a free tier service and Will's approval.
- Phase 6, Paid tier: plan only for now (Vault Pro ideas from the team, such as more history, reports or insurance extras). No payments set up without Will's yes.
- Phase 7, Google Play wrapper: a Trusted Web Activity wrapper ($25 one time) only after Will approves the spend. Apple App Store ($99 a year, and an individual account shows Will's legal name) waits for an LLC.
- Also later: more brands and retail prices in the catalogue, camera scanning, and a link from the site to /app/.

## 6. Review path

Codex opens the draft PR. HYAN and the team review it on a mobile viewport. Will sees the result and decides. Nothing is merged or published without Will's yes.
