"""Print text from public HTTPS maker pages for local evidence review."""

import argparse
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from time import monotonic, sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


AGENT = "MrTicTocTalkCatalogueReader"
DELAY = 2
MAX_BYTES = 8 * 1024 * 1024


class StopRead(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class PageText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.ignored = []

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "noscript", "template"} or any(
            name == "hidden" or (name, value) == ("aria-hidden", "true") for name, value in attrs
        ):
            self.ignored.append(tag)
        elif not self.ignored:
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if self.ignored and tag == self.ignored[-1]:
            self.ignored.pop()
        elif not self.ignored:
            self.parts.append(" ")

    def handle_data(self, value):
        if not self.ignored:
            self.parts.append(value)


def robots_rules(document):
    groups = []
    names, rules = [], []
    for line in document.splitlines():
        field, sep, value = line.partition("#")[0].partition(":")
        if not sep:
            continue
        field, value = field.strip().lower(), value.strip()
        if field == "user-agent":
            if rules:
                groups.append((names, rules))
                names, rules = [], []
            names.append(value.lower())
        elif names and field in {"allow", "disallow", "crawl-delay"}:
            rules.append((field, value))
    groups.append((names, rules))
    active = [(len(name), rules) for names, rules in groups for name in names
              if name and name != "*" and name in AGENT.lower()]
    if not active:
        return [rule for names, rules in groups if "*" in names for rule in rules]
    longest = max(size for size, _ in active)
    return [rule for size, rules in active if size == longest for rule in rules]


def robots_path(path):
    def decode(match):
        value = chr(int(match[0][1:], 16))
        return value if value.isascii() and (value.isalnum() or value in "-._~") else match[0].upper()

    path = re.sub(r"%[0-9a-fA-F]{2}", decode, path)
    return "".join(char if char.isascii() else "".join(f"%{byte:02X}" for byte in char.encode())
                   for char in path)


def permitted(rules, target):
    best = (0, True)
    for field, rule in rules:
        if field not in {"allow", "disallow"} or not rule:
            continue
        rule = robots_path(rule)
        if not rule.startswith("/"):
            raise StopRead("Invalid robots path")
        path, anchor = (rule[:-1], "$") if rule.endswith("$") else (rule, "")
        pattern = ".*".join(map(re.escape, path.split("*"))) + anchor
        if re.match(pattern, robots_path(target)):
            best = max(best, (len(path.encode()), field == "allow"))
    return best[1]


class Reader:
    def __init__(self):
        self.opener = build_opener(NoRedirect())
        self.last_finished = None
        self.wait = DELAY

    def fetch(self, address, accept, missing_ok=False):
        if self.last_finished is not None:
            sleep(max(0, self.last_finished + self.wait - monotonic()))
        req = Request(address, headers={
            "User-Agent": AGENT + "/1.0 (+https://mrtictoctalk.com/)",
            "Accept": accept,
            "Cache-Control": "no-store",
        })
        try:
            with self.opener.open(req, timeout=25) as response:
                if response.status != 200 or response.headers.get_content_type() not in accept.split(", "):
                    raise StopRead("Unexpected response type or status")
                data = response.read(MAX_BYTES + 1)
                if len(data) > MAX_BYTES:
                    raise StopRead("Response exceeds the local reading limit")
                return data.decode(response.headers.get_content_charset() or "utf-8")
        except HTTPError as error:
            if missing_ok and error.code in {404, 410}:
                return ""
            raise StopRead(f"HTTP {error.code}") from error
        except (URLError, ValueError, OSError) as error:
            raise StopRead(str(error)) from error
        finally:
            self.last_finished = monotonic()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("brand")
    parser.add_argument("urls", nargs="+")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    hosts = json.loads((root / "brand_sources.json").read_text()).get(args.brand, [])
    reader = Reader()
    site_rules = {}
    for address in args.urls:
        target = address
        try:
            page = urlsplit(address)
            if page.scheme != "https" or page.netloc not in hosts or page.fragment:
                raise StopRead("Expected a public HTTPS page on the maker allowlist")
            if page.netloc not in site_rules:
                target = f"https://{page.netloc}/robots.txt"
                site_rules[page.netloc] = robots_rules(reader.fetch(target, "text/plain", missing_ok=True))
            rules = site_rules[page.netloc]
            target = address
            path = (page.path or "/") + (f"?{page.query}" if page.query else "")
            if not permitted(rules, path):
                raise StopRead("Disallowed by robots.txt")
            if re.search(r"(?:^|/)(?:log[-_]?in|sign[-_]?in|account)(?:/|$)", page.path, re.I):
                raise StopRead("Sign in address")
            reader.wait = max([DELAY] + [float(value) for field, value in rules if field == "crawl-delay"])
            html = reader.fetch(address, "text/html, application/xhtml+xml")
            if re.search(r"cf-chl-|captcha-delivery|<title>\s*(?:access denied|just a moment|sign in|log in|verify)", html, re.I):
                raise StopRead("Access challenge or sign in page")
            text = PageText()
            text.feed(html)
            print(json.dumps({"source_url": address, "method": "automated read of the page text",
                              "page_text": " ".join("".join(text.parts).split())}, ensure_ascii=False))
        except (StopRead, ValueError) as error:
            print(f"Stopped at {target}. {error}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
