#!/usr/bin/env python3
"""Update _data/latest_video.yml to the newest long (non-Short) upload on the MrTicTocTalk YouTube channel.

Run locally on a schedule by _tools/run_latest_video_update.sh. Uses only public, keyless endpoints:
  * the channel RSS feed  https://www.youtube.com/feeds/videos.xml?channel_id=...
  * https://www.youtube.com/shorts/<id>, requested WITHOUT following redirects:
      LONG     a 3xx with a non-empty Location that parses to https on youtube.com or www.youtube.com,
               path /watch, query v=<id>
      SHORT    a 200 whose canonical link or og:url is (www.|m.)youtube.com/shorts/<id>
      UNKNOWN  anything else (consent or bot page, 404, 429, 5xx, network error, missing or odd redirect)

Rollback guard:
  * Entries are checked newest first. If any entry newer than the first definitely-LONG entry is UNKNOWN
    (including the newest entry), nothing is written.
  * Entries with an invalid id or an invalid published date are UNKNOWN. Future published dates (premieres)
    are skipped like Shorts.
  * A video whose published time is older than or equal to the current file's is never written,
    unless it is the same id (title refresh only).
The url and thumbnail are always rebuilt from the validated id. Titles are capped at 200 characters.
The file is written with yaml.safe_dump.

Usage: update_latest_video.py [--feed FILE] [--data FILE] [--dry-run] [--expect-output FILE]
  --expect-output FILE  write the content the updater would produce to FILE without touching the data file
                        (used by the wrapper's content guard).
Prints changed=true|false and video_id=<id>. Exit codes: 0 ok (changed or not), 1 error.
"""
import sys, os, re, argparse, urllib.request, urllib.error
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.client import IncompleteRead
from html.parser import HTMLParser
from urllib.parse import urlsplit, parse_qs, urljoin
import xml.etree.ElementTree as ET
import yaml

CHANNEL_ID = "UCg1L8ujPIAQz4OB1pCV5erg"  # @MrTicTocTalk
FEED = f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL_ID}"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "_data", "latest_video.yml")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9"}
NS = {"a": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015"}
ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
REDIRECT_HOSTS = {"youtube.com", "www.youtube.com"}
PAGE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com"}
MAX_TITLE = 200
FEED_ATTEMPTS = 3
HEADER = (
    '# Latest long YouTube video (Shorts excluded). Shown in the "Latest long video" spots on the homepage and /links/.\n'
    "# Updated by _tools/run_latest_video_update.sh from the channel's public RSS feed.\n"
    "# The url and thumbnail are rebuilt from the id.\n"
)

SHORTS_PLAYLIST = "UUSH" + CHANNEL_ID[2:]
LONG_PLAYLIST = "UULF" + CHANNEL_ID[2:]

LONG, SHORT, UNKNOWN = "long", "short", "unknown"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow redirects; the 3xx response itself is returned to the caller."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_shorts(video_id, timeout=30):
    """Return (status, location, body) for https://www.youtube.com/shorts/<id> without following redirects."""
    opener = urllib.request.build_opener(NoRedirect)
    req = urllib.request.Request(f"https://www.youtube.com/shorts/{video_id}", headers=UA)
    try:
        with opener.open(req, timeout=timeout) as r:
            return r.status, r.headers.get("Location") or "", r.read(3_000_000)
    except urllib.error.HTTPError as e:
        body = b""
        try:
            body = e.read(3_000_000)
        except Exception:
            pass
        return e.code, (e.headers.get("Location") if e.headers else None) or "", body


class _MetaLinks(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.urls = []

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag == "link" and "canonical" in a.get("rel", "").lower().split():
            self.urls.append(a.get("href", ""))
        elif tag == "meta" and a.get("property", "").lower() == "og:url":
            self.urls.append(a.get("content", ""))


def is_shorts_page(video_id, body):
    text = body.decode("utf-8", "replace") if isinstance(body, bytes) else (body or "")
    p = _MetaLinks()
    try:
        p.feed(text)
    except Exception:
        return False
    for u in p.urls:
        try:
            s = urlsplit(u.strip())
        except ValueError:
            continue
        if s.scheme in ("http", "https") and (s.hostname or "").lower() in PAGE_HOSTS \
                and s.path.rstrip("/") == f"/shorts/{video_id}":
            return True
    return False


def classify(video_id, status, location, body):
    if not ID_RE.match(video_id or ""):
        return UNKNOWN
    if status in (301, 302, 303, 307, 308):
        if not location or not location.strip():
            return UNKNOWN
        try:
            target = urlsplit(urljoin(f"https://www.youtube.com/shorts/{video_id}", location.strip()))
            host = (target.hostname or "").lower()
            query = parse_qs(target.query)
        except ValueError:
            return UNKNOWN
        if target.scheme == "https" and host in REDIRECT_HOSTS and target.path == "/watch" \
                and query.get("v") == [video_id]:
            return LONG
        return UNKNOWN
    if status == 200:
        return SHORT if is_shorts_page(video_id, body) else UNKNOWN
    return UNKNOWN


def retry_delay(value, attempt):
    delay = 2 ** (attempt - 1)
    if value:
        try:
            seconds = int(value) if value.isdigit() else parsedate_to_datetime(value).timestamp() - time.time()
            delay = max(delay, seconds)
        except (TypeError, ValueError, OverflowError):
            pass
    return min(delay, 30)


def fetch_feed(url):
    request = urllib.request.Request(url, headers=UA)
    for attempt in range(1, FEED_ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.read()
        except (OSError, IncompleteRead) as exc:
            retry_after = None
            if isinstance(exc, urllib.error.HTTPError):
                reason = f"HTTP {exc.code}"
                transient = exc.code in (429, 500, 502, 503, 504)
                retry_after = (exc.headers or {}).get("Retry-After")
                exc.close()
            else:
                reason = type(exc).__name__
                transient = True
            message = f"{url} attempt {attempt}/{FEED_ATTEMPTS}: {reason}"
            if not transient or attempt == FEED_ATTEMPTS:
                raise RuntimeError(message) from exc
            delay = retry_delay(retry_after, attempt)
            print(f"{message}, retrying in {delay:g}s", file=sys.stderr)
            time.sleep(delay)


def validate_channel(root, required=False):
    if root.tag != "{%s}feed" % NS["a"]:
        raise ValueError("invalid Atom feed")
    # YouTube omits UC at the channel feed root, but not on entries or playlists.
    root_id = root.findtext("yt:channelId", namespaces=NS)
    allowed = (CHANNEL_ID,) if root.find("yt:playlistId", NS) is not None else (CHANNEL_ID, CHANNEL_ID[2:])
    if (required or root_id is not None) and root_id not in allowed:
        raise ValueError("unexpected YouTube channel")
    for node in root.findall("a:entry", NS):
        channel = node.findtext("yt:channelId", namespaces=NS)
        if (required or channel is not None) and channel != CHANNEL_ID:
            raise ValueError("unexpected YouTube channel")


def playlist_ids(feed_xml, playlist):
    """Validate a public channel playlist feed and return its video IDs."""
    root = ET.fromstring(feed_xml)
    validate_channel(root, required=True)
    if root.findtext("yt:playlistId", namespaces=NS) != playlist:
        raise ValueError("unexpected YouTube playlist feed")
    ids = set()
    for e in root.findall("a:entry", NS):
        vid = (e.findtext("yt:videoId", namespaces=NS) or "").strip()
        if not ID_RE.match(vid):
            raise ValueError("invalid entry in YouTube playlist feed")
        ids.add(vid)
    return ids


def with_playlist_fallback(feed_xml, fetch=None, get_feed=None):
    """Confirm Shorts through public playlists when their pages lack identifying metadata.

    Long videos still require the existing strict redirect to the matching watch page.
    """
    fetch = fetch or fetch_shorts
    get_feed = get_feed or fetch_feed
    root = ET.fromstring(feed_xml)
    validate_channel(root, required=True)
    links = {}
    for e in root.findall("a:entry", NS):
        vid = (e.findtext("yt:videoId", namespaces=NS) or "").strip()
        if e.findtext("yt:channelId", namespaces=NS) == CHANNEL_ID:
            links[vid] = [l.get("href", "") for l in e.findall("a:link", NS) if l.get("rel") == "alternate"]
    cache = {}

    def playlist(name):
        if name not in cache:
            try:
                cache[name] = playlist_ids(get_feed(
                    "https://www.youtube.com/feeds/videos.xml?playlist_id=" + name), name)
            except Exception as e:
                print(f"playlist fallback unavailable for {name} ({e})", file=sys.stderr)
                cache[name] = None
        return cache[name]

    def checked(vid):
        response = fetch(vid)
        if classify(vid, *response) != UNKNOWN or response[0] != 200:
            return response
        if links.get(vid) != [f"https://www.youtube.com/shorts/{vid}"]:
            return response
        shorts = playlist(SHORTS_PLAYLIST)
        longs = playlist(LONG_PLAYLIST)
        if shorts is not None and longs is not None and vid in shorts and vid not in longs:
            print(f"public playlists confirm Short {vid}", file=sys.stderr)
            body = f'<link rel="canonical" href="https://www.youtube.com/shorts/{vid}">'.encode()
            return 200, "", body
        return response

    return checked


def parse_published(value):
    """Return an aware datetime, or None if the value is not a valid ISO 8601 timestamp with a zone."""
    if isinstance(value, datetime):
        return value if value.tzinfo else None
    if not isinstance(value, str):
        return None
    s = value.strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})", s):
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def parse_feed(feed_xml):
    root = ET.fromstring(feed_xml)
    validate_channel(root)
    entries = []
    for e in root.findall("a:entry", NS):
        vid_el = e.find("yt:videoId", NS)
        entries.append({
            "id": (vid_el.text or "").strip() if vid_el is not None else "",
            "title": (e.findtext("a:title", default="", namespaces=NS) or "").strip(),
            "published": (e.findtext("a:published", default="", namespaces=NS) or "").strip(),
        })
    # Sort by parsed time; entries with an invalid date go first so they are treated as UNKNOWN early.
    far_future = datetime.max.replace(tzinfo=timezone.utc)
    entries.sort(key=lambda x: parse_published(x["published"]) or far_future, reverse=True)
    return entries


def clean_title(title):
    t = " ".join(str(title).split())
    return t if len(t) <= MAX_TITLE else t[:MAX_TITLE - 1].rstrip() + "\u2026"


def newest_long_video(entries, fetch=fetch_shorts, now=None, log=sys.stderr):
    """Newest definitely-LONG, already-published entry, or None if the answer is unclear (abort)."""
    now = now or datetime.now(timezone.utc)
    for x in entries:
        vid = x["id"]
        if not ID_RE.match(vid):
            print(f"abort: invalid video id {vid!r} in the feed", file=log)
            return None
        pub = parse_published(x["published"])
        if pub is None:
            print(f"abort: invalid published date {x['published']!r} for {vid}", file=log)
            return None
        if pub > now:
            print(f"skip {vid}: published in the future ({x['published']}), probably a premiere", file=log)
            continue
        try:
            status, location, body = fetch(vid)
        except Exception as e:
            print(f"abort: Shorts check for {vid} failed ({type(e).__name__})", file=log)
            return None
        kind = classify(vid, status, location, body)
        if kind == UNKNOWN:
            print(f"abort: Shorts check unclear for {vid} (status {status}); a newer entry is unresolved", file=log)
            return None
        if kind == SHORT:
            continue
        return x
    return None


def render(v):
    vid = v["id"]
    if not ID_RE.match(vid):
        raise ValueError(f"bad video id {vid!r}")
    data = {
        "id": vid,
        "title": clean_title(v["title"]),
        "url": f"https://www.youtube.com/watch?v={vid}",
        "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
        "published": str(v["published"]),
    }
    return HEADER + yaml.safe_dump(data, allow_unicode=True, default_flow_style=False, sort_keys=False, width=1000)


def read_text(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return ""


def read_current(path):
    try:
        loaded = yaml.safe_load(read_text(path))
        return loaded if isinstance(loaded, dict) else {}
    except yaml.YAMLError:
        return {}


def expected_content(feed_xml, data_path=DATA, fetch=fetch_shorts, now=None, out=sys.stdout):
    """Return (changed, video_id, content) where content is what the data file should contain."""
    old_text = read_text(data_path)
    entries = parse_feed(feed_xml)
    v = newest_long_video(entries, fetch=fetch, now=now)
    if not v:
        print("No definite newer long video; leaving the data file unchanged.", file=sys.stderr)
        return False, None, old_text
    cur = read_current(data_path)
    new = render(v)
    if cur.get("id") == v["id"]:
        changed = not (cur.get("title") == clean_title(v["title"])
                       and cur.get("url") == f"https://www.youtube.com/watch?v={v['id']}"
                       and cur.get("thumbnail") == f"https://i.ytimg.com/vi/{v['id']}/hqdefault.jpg")
        return changed, v["id"], (new if changed else old_text)
    cur_pub = parse_published(cur.get("published"))
    new_pub = parse_published(v["published"])
    if old_text and cur_pub is None:
        print("Current data file has no valid published date; leaving it unchanged.", file=sys.stderr)
        return False, None, old_text
    if cur_pub is not None and new_pub <= cur_pub:
        print(f"Newest long video {v['id']} is not newer than the current one ({cur.get('id')}); no change.",
              file=sys.stderr)
        return False, v["id"], old_text
    return True, v["id"], new


def update(feed_xml, data_path=DATA, fetch=fetch_shorts, dry_run=False, expect_output=None, now=None, out=sys.stdout):
    changed, vid, content = expected_content(feed_xml, data_path, fetch=fetch, now=now)
    if expect_output:
        with open(expect_output, "w", encoding="utf-8") as f:
            f.write(content)
        changed = False
    elif changed and not dry_run:
        tmp = data_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(content)
        os.replace(tmp, data_path)
    print("changed=true" if changed else "changed=false", file=out)
    if vid:
        print(f"video_id={vid}", file=out)
    return changed, vid


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("feed_file", nargs="?", help="optional local feed file (testing)")
    ap.add_argument("--feed")
    ap.add_argument("--data", default=DATA)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--expect-output")
    a = ap.parse_args(argv)
    feed_file = a.feed or a.feed_file
    if feed_file:
        with open(feed_file, "rb") as f:
            feed = f.read()
        fetch = fetch_shorts
    else:
        feed = fetch_feed(FEED)
        fetch = with_playlist_fallback(feed)
    _, vid = update(feed, data_path=a.data, fetch=fetch, dry_run=a.dry_run, expect_output=a.expect_output)
    if not vid:
        raise RuntimeError("could not determine the latest long video; data left unchanged")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print(f"error: {e}", file=sys.stderr)
        sys.exit(1)
