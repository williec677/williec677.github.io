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
