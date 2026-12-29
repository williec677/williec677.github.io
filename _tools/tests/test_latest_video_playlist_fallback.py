import os, sys, tempfile, unittest
from datetime import datetime, timezone, timedelta
from io import BytesIO
from urllib.error import HTTPError, URLError
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import update_latest_video as u

S = "aeG8rEie0FQ"
L = "4fjzze4S2-4"
O = "B8u0G48c2a8"
F = "FutureId001"
BLOCKED = (200, "", b'<html><link rel="canonical" href="undefined"></html>')

def make(entries, playlist=None, channel=None, root_channel=None):
    channel = channel or u.CHANNEL_ID
    root_channel = root_channel or (channel if playlist else "g1L8ujPIAQz4OB1pCV5erg")
    meta = f"<yt:channelId>{root_channel}</yt:channelId>"
    if playlist:
        meta = f"<yt:playlistId>{playlist}</yt:playlistId>{meta}"
    body = ""
    for vid, kind, date in entries:
        link = f"https://www.youtube.com/shorts/{vid}" if kind == "short" else f"https://www.youtube.com/watch?v={vid}"
        body += (f"<entry><yt:videoId>{vid}</yt:videoId><yt:channelId>{channel}</yt:channelId>"
                 f"<title>Video {vid}</title><published>{date}</published>"
                 f"<link rel='alternate' href='{link}'/></entry>")
    return ("<feed xmlns='http://www.w3.org/2005/Atom' "
            "xmlns:yt='http://www.youtube.com/xml/schemas/2015'>" + meta + body + "</feed>").encode()

SHORT = (S, "short", "2026-12-28T21:00:00+00:00")
LONG = (L, "long", "2026-12-28T16:00:14+00:00")
OLD = (O, "long", "2026-12-26T15:00:17+00:00")
FUTURE = (F, "long", "2026-12-30T16:00:00+00:00")
NOW = datetime(2026, 12, 29, 2, 0, tzinfo=timezone.utc)

class PlaylistFallbackTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data = os.path.join(self.tmp.name, "latest.yml")
        with open(self.data, "w") as f:
            f.write(u.render({"id": O, "title": "Old", "published": OLD[2]}))
        self.calls = []

    def run_case(self, entries=None, shorts=None, longs=None, unavailable=False, status=200):
        entries = entries or [FUTURE, SHORT, LONG, OLD]
        main = make(entries)
        def get(url):
            if unavailable:
                raise OSError("unavailable")
            if url.endswith(u.SHORTS_PLAYLIST):
                return shorts if shorts is not None else make([SHORT], u.SHORTS_PLAYLIST)
            return longs if longs is not None else make([LONG, OLD], u.LONG_PLAYLIST)
        def page(vid):
            self.calls.append(vid)
            if vid == S:
                return status, "", BLOCKED[2]
            return 303, f"https://www.youtube.com/watch?v={vid}", b""
        return u.update(main, data_path=self.data, fetch=u.with_playlist_fallback(main, page, get), now=NOW)

    def test_release_boundary(self):
        release = datetime.fromisoformat(FUTURE[2])
        entries = u.parse_feed(make([FUTURE, LONG]))

        def page(vid):
            self.calls.append(vid)
            return 302, "/watch?v=" + vid, b""

        before = release - timedelta(microseconds=1)
        self.assertEqual(u.newest_long_video(entries, page, before)["id"], L)
        self.assertEqual(self.calls, [L])
        self.assertEqual(u.newest_long_video(entries, page, release)["id"], F)

    def test_channel_feed_accepts_both_root_formats(self):
        for root in ("g1L8ujPIAQz4OB1pCV5erg", u.CHANNEL_ID):
            with self.subTest(root=root):
                feed = make([OLD, LONG], root_channel=root)
                fetch = u.with_playlist_fallback(feed, lambda vid: (303, "/watch?v=" + vid, b""))
                changed, vid, _ = u.expected_content(feed, self.data, fetch=fetch, now=NOW)
                self.assertEqual((changed, vid), (True, L))

    def test_wrong_root_rejected_even_with_valid_entries(self):
        for root in ("UCother", "other"):
            with self.subTest(root=root), self.assertRaisesRegex(ValueError, "unexpected YouTube channel"):
                u.with_playlist_fallback(make([LONG], root_channel=root))

    def test_entries_and_playlist_roots_require_full_channel_id(self):
        bare = u.CHANNEL_ID[2:]
        with self.assertRaises(ValueError):
            u.with_playlist_fallback(make([LONG], channel=bare))
        with self.assertRaises(ValueError):
            u.playlist_ids(make([SHORT], u.SHORTS_PLAYLIST, root_channel=bare), u.SHORTS_PLAYLIST)

    def test_invalid_channel_or_malformed_feed(self):
        for feed in (make([LONG], channel="other"), b"<feed>"):
            with self.assertRaises((ValueError, u.ET.ParseError)):
                u.with_playlist_fallback(feed)

    @patch("time.sleep")
    @patch("urllib.request.urlopen")
    def test_transient_feed_errors(self, get, sleep):
        for error in (TimeoutError(), URLError("reset"), HTTPError(u.FEED, 503, "", {}, None)):
            with self.subTest(error=error):
                sleep.reset_mock()
                get.side_effect = [error, ConnectionResetError(), BytesIO(b"ok")]
                self.assertEqual(u.fetch_feed(u.FEED), b"ok")
                self.assertEqual([call.args[0] for call in sleep.call_args_list], [1, 2])

    @patch("time.sleep")
    @patch("urllib.request.urlopen")
    def test_retry_after_and_permanent_error(self, get, sleep):
        get.side_effect = [HTTPError(u.FEED, 429, "", {"Retry-After": "600"}, None), BytesIO(b"ok")]
        self.assertEqual(u.fetch_feed(u.FEED), b"ok")
        sleep.assert_called_once_with(30)
        get.side_effect = HTTPError(u.FEED, 404, "", {}, None)
        with self.assertRaisesRegex(RuntimeError, "attempt 1/3: HTTP 404"):
            u.fetch_feed(u.FEED)
        sleep.assert_called_once()

    def test_confirmed_short_and_future_video(self):
        self.assertEqual(self.run_case(), (True, L))
        self.assertEqual(u.read_current(self.data)["id"], L)
        self.assertNotIn(F, self.calls)

    def assert_unchanged(self, result):
        self.assertEqual(result, (False, None))
        self.assertEqual(u.read_current(self.data)["id"], O)

    def test_missing_conflicting_or_wrong_channel_fails_closed(self):
        self.assert_unchanged(self.run_case(unavailable=True))
        self.assert_unchanged(self.run_case(shorts=make([], u.SHORTS_PLAYLIST)))
        self.assert_unchanged(self.run_case(longs=make([SHORT, LONG], u.LONG_PLAYLIST)))
        self.assert_unchanged(self.run_case(shorts=make([SHORT], u.SHORTS_PLAYLIST, channel="UCother")))
        self.assert_unchanged(self.run_case(status=429))
        self.assert_unchanged(self.run_case(entries=[(S, "long", SHORT[2]), LONG]))

    def test_unresolved_live_cli_returns_error(self):
        with patch.object(u, "fetch_feed", return_value=make([SHORT])), \
                patch.object(u, "fetch_shorts", return_value=BLOCKED):
            with self.assertRaises(RuntimeError):
                u.main(["--data", self.data, "--dry-run"])
        self.assertEqual(u.read_current(self.data)["id"], O)

if __name__ == "__main__":
    unittest.main()
