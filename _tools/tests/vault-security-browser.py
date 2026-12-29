"""Browser security and privacy checks for Collector's Vault (/app/) with synthetic data.

Usage: python _tools/tests/vault-security-browser.py <built-site-dir>
Requires Python Playwright and Chrome/Chromium (CHROME_PATH, default /usr/bin/google-chrome).
"""
import functools
import http.server
import json
import os
import socketserver
import sys
import threading
from urllib.parse import unquote, urlsplit

from playwright.sync_api import sync_playwright

site = sys.argv[1]
MARKS = {"title": "SYNTHTITLE5B1E", "notes": "SYNTHNOTES9C2D", "serial": "SYNTHSERIAL3A7F"}
LOCAL_HOSTS = {"127.0.0.1", "localhost"}


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


socketserver.TCPServer.allow_reuse_address = True
server = socketserver.TCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=site))
threading.Thread(target=server.serve_forever, daemon=True).start()
base = "http://127.0.0.1:%d" % server.server_address[1]

requests = []
violations = []
problems = []


def visible_click(page, selector):
    for item in page.locator(selector).all():
        if item.is_visible():
            item.click()
            return
    raise AssertionError("no visible " + selector)


def vault_storage(page):
    return page.evaluate("""() => {
      const out = { local: {}, session: {} };
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); out.local[k] = localStorage.getItem(k); }
      for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); out.session[k] = sessionStorage.getItem(k); }
      return out;
    }""")


def leftover(storage):
    keys = []
    for area in ("local", "session"):
        for key in storage[area]:
            if key == "mrtictoctalk:vault-analytics-optout":
                continue
            if key.startswith(("mrtictoctalk:", "mrtictoctalk.", "mrtictoctalk-", "mtt:")):
                keys.append(area + ":" + key)
    text = json.dumps(storage)
    markers = [name for name, mark in MARKS.items() if mark in text]
    return keys, markers


def photo_records(page):
    return page.evaluate("""() => indexedDB.databases().then(list => Promise.all(list.map(info => new Promise(resolve => {
      const open = indexedDB.open(info.name);
      open.onsuccess = () => {
        const db = open.result;
        const stores = [...db.objectStoreNames];
        if (!stores.length) { db.close(); resolve([info.name, 0]); return; }
        const tx = db.transaction(stores, 'readonly');
        let total = 0;
        for (const store of stores) { const c = tx.objectStore(store).count(); c.onsuccess = () => { total += c.result; }; }
        tx.oncomplete = () => { db.close(); resolve([info.name, total]); };
      };
      open.onerror = () => resolve([info.name, -1]);
    }))))""")


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROME_PATH", "/usr/bin/google-chrome"))
    context = browser.new_context(viewport={"width": 412, "height": 892}, service_workers="allow")
    context.add_init_script("document.addEventListener('securitypolicyviolation', e => console.log('CSPV ' + e.violatedDirective + ' ' + e.blockedURI))")
    page = context.new_page()
    page.on("request", lambda r: requests.append((r.url, r.post_data or "", dict(r.headers))))
    page.on("console", lambda m: violations.append(m.text) if "CSPV" in m.text else None)
    page.on("dialog", lambda d: d.accept())

    page.goto(base + "/app/")
    page.wait_for_load_state("networkidle")
    if page.locator('script[src*="googletagmanager"]').count() or "gtag(" in page.content():
        problems.append("/app/ loaded Google Analytics")
    if not page.locator('meta[http-equiv="Content-Security-Policy"]').count():
        problems.append("/app/ has no meta CSP")
    if any(c["name"].startswith("_ga") for c in context.cookies()):
        problems.append("/app/ set a _ga cookie")
    try:
        if page.locator("#onboarding-skip").is_visible():
            page.click("#onboarding-skip")
    except Exception:
        pass

    # Synthetic watch with a marker in brand/model/reference (titles).
    visible_click(page, '[data-open="add"]')
    page.click("#manual")
    page.fill('#add-form input[name="brand"]', "SynthBrand " + MARKS["title"])
    page.fill('#add-form input[name="model"]', "SynthModel " + MARKS["title"])
    page.fill('#add-form input[name="reference"]', "REF" + MARKS["title"])
    page.fill('#add-form input[name="price"]', "1234")
    page.click("#save-watch")
    page.wait_for_timeout(1500)

    # Synthetic notes and serial markers written into the same local records the app reads.
    page.evaluate("""marks => {
      const key = 'mrtictoctalk:collection:v1';
      const data = JSON.parse(localStorage.getItem(key));
      data.watches[0].notes = 'Private note ' + marks.notes;
      localStorage.setItem(key, JSON.stringify(data));
      const extrasKey = 'mrtictoctalk:vault-extras:v1';
      const extras = JSON.parse(localStorage.getItem(extrasKey) || '{"format":"mrtictoctalk.vault-extras","version":1,"wear":{},"serials":{}}');
      extras.serials = extras.serials || {};
      extras.serials[data.watches[0].id] = marks.serial;
      localStorage.setItem(extrasKey, JSON.stringify(extras));
      localStorage.setItem('mrtictoctalk:app-wishlist:v1', JSON.stringify([]));
    }""", MARKS)
    page.reload()
    page.wait_for_load_state("networkidle")
    for tab in ("collection", "wishlist", "more", "home", "collection"):
        visible_click(page, '[data-open="%s"]' % tab)
        page.wait_for_timeout(900)
    if MARKS["title"] not in page.content():
        problems.append("synthetic watch was not shown after reload")

    # Legacy, recovery and opt-out keys, plus a session calculator key.
    page.evaluate("""() => {
      localStorage.setItem('mrtictoctalk:/collector-vault/:v2', 'legacy');
      localStorage.setItem('mrtictoctalk:/collector-vault/:v1:old', 'legacy');
      localStorage.setItem('mrtictoctalk:my-collection', 'legacy');
      localStorage.setItem('mrtictoctalk:app-before-replace:v1', 'recovery');
      localStorage.setItem('mrtictoctalk:collection:v1:legacy-backup', '2026-01-01');
      localStorage.setItem('mrtictoctalk:app-binders:v1', '{"binders":[]}');
      localStorage.setItem('mrtictoctalk:vault-analytics-optout', '1');
      sessionStorage.setItem('mtt:calculator:collector-vault', 'calc');
    }""")
    page.wait_for_function("navigator.serviceWorker.controller !== null", timeout=20000)

    visible_click(page, '[data-open="more"]')
    page.wait_for_timeout(800)
    page.click("#erase-all")
    try:
        page.wait_for_selector("#erase-dialog[open]", timeout=10000)
    except Exception:
        pass
    if not page.locator("#erase-dialog[open]").count():
        problems.append("erase dialog did not open")
    # A filled Vault keeps Continue disabled until a Full Vault backup is verified.
    # This privacy check erases through the explicit "Erase without a backup" choice.
    page.click("#erase-without-backup")
    if not page.is_disabled("#erase-confirm"):
        problems.append("final erase button enabled before typing ERASE")
    page.fill("#erase-confirm-text", "erase")
    page.click("#erase-confirm")
    page.wait_for_timeout(3500)
    page.wait_for_load_state("networkidle")

    for label, target in (("after erase", page),):
        keys, markers = leftover(vault_storage(target))
        if keys or markers:
            problems.append("%s: leftover keys %s markers %s" % (label, keys, markers))
    page.reload()
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(1500)
    keys, markers = leftover(vault_storage(page))
    if keys or markers or MARKS["title"] in page.content():
        problems.append("after reload: leftover keys %s markers %s" % (keys, markers))
    reopened = context.new_page()
    reopened.goto(base + "/app/")
    reopened.wait_for_load_state("networkidle")
    reopened.wait_for_timeout(1500)
    keys, markers = leftover(vault_storage(reopened))
    if keys or markers or MARKS["title"] in reopened.content():
        problems.append("after reopen: leftover keys %s markers %s" % (keys, markers))
    if page.evaluate("localStorage.getItem('mrtictoctalk:vault-analytics-optout')") != "1":
        problems.append("analytics opt-out was not preserved")
    remaining_db = [(name, count) for name, count in photo_records(reopened) if count != 0]
    if remaining_db:
        problems.append("IndexedDB still holds records: %s" % remaining_db)
    if any(c["name"].startswith("_ga") for c in context.cookies()):
        problems.append("_ga cookie present")
    browser.close()

server.shutdown()

for url, body, headers in requests:
    host = urlsplit(url).hostname
    haystack = unquote(url + " " + body + " " + json.dumps(headers)).upper()
    for name, mark in MARKS.items():
        if mark in haystack:
            problems.append("synthetic %s marker sent in request %s" % (name, url))
    if host not in LOCAL_HOSTS:
        problems.append("third-party request: " + url)
    if "google" in (host or "") and "fonts" not in (host or ""):
        problems.append("Google request: " + url)
if violations:
    problems.append("CSP violations: %s" % violations)

print(json.dumps({"requests": len(requests), "problems": problems}, indent=1))
if problems:
    sys.exit(1)
print("PASS vault security browser checks")
