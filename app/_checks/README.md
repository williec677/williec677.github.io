# Vault launch checks

From the repository root, build the site with its normal Jekyll setup. Run the
launch checks and the existing regression suites with Python Playwright,
Chromium on PATH, and Node.

```sh
bundle exec jekyll build --destination /path/to/build
python app/_checks/launch.py /path/to/build --screens /path/to/screens
python _tools/tests/vault-app-browser.py /path/to/build
node --test _tools/tests/*.test.cjs _catalogue_preview/*.test.mjs
```

The launch script reports each check independently. It uses a 412 × 892 CSS
pixel Android Chrome viewport at device pixel ratio 3.5, and checks a shorter
viewport to exercise the keyboard layout. Chromium verifies manifest, icons,
install eligibility and desktop registration. The Android prompt callback and
menu fallback are tested in emulation. Physical Android installation and the
OS install sheet require a device.

Pass `--axe /path/to/axe.min.js` to also run axe-core's WCAG A and AA checks
on Collection, the Wishlist editor, and the Backups screen. The script injects
the local test asset into Chromium. The app has no axe-core dependency.

The startup budget is 3 seconds for cold first contentful paint, 300 KiB of
page transfers, and 1.5 seconds for cached first contentful paint. The loopback
test uses simulated 4G with 150 ms latency, 1.6 Mbps download, and fourfold CPU
throttling. The service worker may cache catalogue assets in the background.

Collection JSON remains compatible with the full Vault. Wishlist JSON has its
own format and uses the same Restore control. Import merges local and backup
records by watch ID. A damaged collection is recovered only after confirmation,
and the original damaged data is retained for recovery. Photos and Wrist Check
data use their existing browser stores.

The launch checks also cover purchase price fallback, browser history for tabs
and dialogs, wrapped Wishlist model names, older backup conflict dismissal,
and the offline route to existing collection management.

The owned watch checks edit all six fields and confirm deletion while offline,
then reload to verify the record or its removal and the collection total. The
dialog checks cover a discarded or retained draft and 15 immediate reloads
triggered by Wishlist saves and removals.
