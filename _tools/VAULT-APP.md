# Vault app

The app uses the same origin and collection stores as the full Vault. Its private
collection view loads the same approved public catalogue thumbnails for everyone.
The app does not send collection data over the network. An installed browser
profile can request persistent storage. Whether it gets that protection is up to
the browser.

Wishlist watches use the app's separate `mrtictoctalk:app-wishlist:v1`
localStorage key. Target prices are stored in integer USD cents. Wishlist
entries stay on this device and are outside the collection totals and full
Vault backups.

Bump the version in `app/sw.js` whenever you release changes to the shell or its
pre-cached shared assets, including the public catalogue, photos metadata, and
retail data rendered into the shell. A waiting update activates when the user
chooses Reload or after all previous clients close.

## Service worker kill switch

If you need to retire the service worker, deploy the following script at the
same URL, `/app/sw.js`, so browsers can fetch it during their normal update
checks. Serve it over HTTPS with a JavaScript content type. This clears only the
app caches and does not delete watch data, owner photos, or the site's other
caches.

```js
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter(key => key.startsWith('mrtictoctalk-vault-app-'))
    .map(key => caches.delete(key)));
  await self.registration.unregister();
})()));
```

Stop registering the worker in the app as part of retirement. Existing open
clients can close or reload once the replacement takes effect. If rolling back
the app entirely, revert the merge commit and keep serving the kill switch at
`/app/sw.js` so previously installed clients can receive it.

## Browser checks

Build the site with Jekyll, then run:

```sh
python _tools/tests/vault-app-browser.py /path/to/built/site --screens /path/to/screens
```

The browser test uses Python Playwright and headless Chromium on a real loopback
HTTP server. The screenshots use synthetic collection records.

## Refresh public prices offline

The app embeds `_data/market/prices.json` in its cached HTML. The directory generator
uses the same rows for the matching article on each reference page. Keep price
data out of `watch-search/data/`. The published row format is in
[`prices.schema.json`](prices.schema.json). A catalogue ID may have many dated rows.

1. Review the public US maker page, authorized dealer product page or public
   listing. Check the site's terms and robots rules first. Skip restricted
   sources, ambiguous options, converted prices, estimates, search results and
   lots without a confirmed selling price. Never substitute a similar reference.
2. Prepare a JSON array outside the published site. For each observation, use
   the published fields plus `reference`, `bracelet` when present in the catalogue,
   `currency` set to `USD`, and `public_page`, `terms_permit` and `robots_permit`
   set to true only after confirming each. The script makes no network requests.
   Its checks depend on the reviewer confirming the facts on the source page.
3. Verify the full product code, case material, dial, bezel and bracelet on
   the listing. Use the exact catalogue strings and include `bezel` whenever
   the record has one. A missing catalogue dial or material blocks publication.
   Use the date the price was observed, even for an older source. Manufacturer
   URLs must equal the catalogue US product URL. Name the source with the maker
   plus ` US`. Use `msrp` only for an explicit MSRP. Use `retail` for other new
   retail quotes, `listing` for asking prices, and `sold` for confirmed sales.
   See the dealer allowlist in `refresh-prices.mjs` for accepted hosts and labels.
4. Run the commands below from the repository root. The first command previews
   the import. Writing validates the whole batch before replacing the file,
   ignores repeated observations and refuses conflicting changes to a dated row.
   Bump `VERSION` in `app/sw.js` before releasing any change to the embedded data.

```sh
node _tools/refresh-prices.mjs ../reviewed.json
node _tools/refresh-prices.mjs ../reviewed.json --write
node _tools/refresh-prices.mjs --check
node _tools/build-browse-pages.mjs
node --test _tools/tests/*.test.cjs _catalogue_preview/*.test.mjs
```

The latest day for each price type sets its range. The history lists earlier
quotes and their sources. Each owned watch contributes its owner's estimate
when available, then the latest daily median of sold, asking, retail or MSRP
observations in that order, then its purchase price. Unknown values are excluded.
Search links remain available independently of tracked prices.

### Evidence for the first observations

The dates and USD amounts come from the following archived maker page checks.
The catalogue confirms the exact product codes and specifications.

| Journal file in `_posts/` | Source checks used |
| --- | --- |
| `2026-11-05-affordable-rolex-gmt-alternatives.md` | Rolex US on November 3, M126710BLNR-0003 |
| `2026-11-18-how-to-set-rolex-gmt-master-ii.md` | Rolex US on November 13, M126710GRNR-0004 |
| `2026-11-19-rolex-explorer-1016-history.md` | Rolex US on November 13, M124270-0001 |
| `2026-11-23-rolex-sea-dweller-vs-submariner.md` | Rolex US specification table checked November 13, M126600-0002, M124060-0001 and M126610LN-0001 |
| `2026-11-06-omega-seamaster-ceramic-yema-senans-gshock-2500-news.md` | Two Omega US ceramic Diver 300M prices on November 6 |
| `2026-11-20-omega-aqua-terra-teak-new-bracelet-atowak-cosmofleet-ascent-news.md` | Four explicitly confirmed steel bracelet Aqua Terra references on Omega US on November 20 |
