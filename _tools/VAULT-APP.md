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

The weekly queue in `_data/market/priority_seed.json` samples popular model
families across brands. It is an editorial proxy, not measured traffic. Queue
membership never qualifies a price. Hold records missing any variant field.

The app embeds a summary from `_data/market/prices.json`. The generator uses
the same summary for the reference pages. Reviewed evidence lives in
`data/market/<id>.json` and follows [the observation schema](prices.schema.json).
Never store a price in `watch-search/data/`.

Prepare a local JSON array of observations. Add `currency` equal to `USD` and
`public_page`, `terms_permit`, `robots_permit` equal to true only after review.
Use the catalogue maker as `brand`. Require the exact full reference, product
code, case size in mm, metal, dial, bracelet and any bezel. Verify these
against the page. No currency conversions, inferred sales or estimates.

* Use `retail` or `msrp` for an official US quote with condition `unworn`.
  Use the catalogue US URL and maker name followed by ` US`.
* Use `listing` for an approved dealer and `sold` for a public auction result.
  Include the original `title`, direct URL and exact source name from the
  allowlist. Use `unworn`, `full_set`, `watch_only` or `unknown`. Confirm
  `completed: true` for each lot, set `buyer_premium` to `included` or
  `excluded` and use the sale date. Do not refresh old lots by redating them.
* To report failed sources pass an object such as
  `{"observations": [], "failed": ["Rolex US"]}`. Failures persist until
  reviewed evidence arrives for that source. An empty array renews the
  snapshot date without inventing any quotes.

Preview the import, write it and validate the regenerated summaries. Bump
`VERSION` in `app/sw.js` before releasing changes to the embedded data.

```sh
node _tools/refresh-prices.mjs ../reviewed.json
node _tools/refresh-prices.mjs ../reviewed.json --write
node _tools/refresh-prices.mjs --check
node _tools/build-browse-pages.mjs
node --test _tools/tests/*.test.cjs _catalogue_preview/*.test.mjs
```

Amounts in summaries use integer cents except the original `price_usd`.
Weekly comparisons use the same condition and fee basis seven days earlier.
Vault values use the personal estimate, then exact official retail, then the
purchase price. Asking and sold prices are shown separately.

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
