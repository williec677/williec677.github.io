#!/usr/bin/env python3
"""Tests for _tools/update_latest_video.py. Run: python3 -m unittest _tools/tests/test_update_latest_video.py"""
import os, sys, tempfile, unittest
import subprocess
from pathlib import Path
import yaml

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import update_latest_video as u  # noqa: E402


def feed(entries):
    items = "".join(
        f"<entry><yt:videoId>{vid}</yt:videoId><title>{title}</title>"
        f"<published>{pub}</published><link rel='alternate' href='https://www.youtube.com/watch?v={vid}'/></entry>"
        for vid, title, pub in entries)
    return ("<?xml version='1.0'?><feed xmlns='http://www.w3.org/2005/Atom' "
            "xmlns:yt='http://www.youtube.com/xml/schemas/2015'>" + items + "</feed>").encode()


def shorts_page(vid):
    return f'<html><head><link rel="canonical" href="https://www.youtube.com/shorts/{vid}"></head></html>'.encode()


def long_redirect(vid, host="https://www.youtube.com"):
    return 303, f"{host}/watch?v={vid}", b""


class FakeYouTube:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []

    def __call__(self, vid):
        self.calls.append(vid)
        r = self.responses[vid]
        if isinstance(r, Exception):
            raise r
        return r


S1, S2, S3 = "x8v51erJsag", "4JQNK7tZWUk", "E_UyOWA2A0I"
L1, L2 = "mpI9U1YDYE0", "FxmkC8lMI2c"


class ClassifyTests(unittest.TestCase):
    def test_long_only_on_youtube_watch_redirect_with_same_id(self):
        self.assertEqual(u.classify(L1, 303, f"https://www.youtube.com/watch?v={L1}", b""), u.LONG)
        self.assertEqual(u.classify(L1, 302, f"https://www.youtube.com/watch?v={L1}&feature=x", b""), u.LONG)
        self.assertEqual(u.classify(L1, 303, f"https://www.youtube.com/watch?v={L2}", b""), u.UNKNOWN)
        self.assertEqual(u.classify(L1, 303, f"https://evil.example/watch?v={L1}", b""), u.UNKNOWN)
        self.assertEqual(u.classify(L1, 303, f"https://consent.youtube.com/watch?v={L1}", b""), u.UNKNOWN)
        self.assertEqual(u.classify(L1, 303, f"https://www.youtube.com/shorts/{L1}", b""), u.UNKNOWN)
        self.assertEqual(u.classify(L1, 303, "", b""), u.UNKNOWN)

    def test_short_only_on_clear_shorts_page(self):
        self.assertEqual(u.classify(S1, 200, "", shorts_page(S1)), u.SHORT)
        self.assertEqual(u.classify(S1, 200, "", shorts_page(S2)), u.UNKNOWN)

    def test_consent_200_is_unknown(self):
        consent = b'<html><head><title>Before you continue to YouTube</title></head><body>consent.youtube.com</body></html>'
        self.assertEqual(u.classify(S1, 200, "", consent), u.UNKNOWN)

    def test_errors_are_unknown(self):
        for st in (404, 429, 500, 503):
            self.assertEqual(u.classify(L1, st, "", b""), u.UNKNOWN)


class UpdateTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.data = os.path.join(self.dir, "latest_video.yml")
        with open(self.data, "w") as f:
            f.write(u.render({"id": L2, "title": "Old long video", "published": "2026-12-12T15:30:21+00:00"}))

    def read(self):
        return yaml.safe_load(open(self.data).read())

    def run_update(self, entries, responses, dry_run=False):
        fake = FakeYouTube(responses)
        changed, vid = u.update(feed(entries), data_path=self.data, fetch=fake, dry_run=dry_run)
        return changed, vid, fake

    def test_several_shorts_in_a_row_then_long(self):
        entries = [(S1, "short one", "2026-12-17T17:00:06+00:00"),
                   (S2, "short two", "2026-12-17T00:00:04+00:00"),
                   (S3, "short three", "2026-12-16T17:00:23+00:00"),
                   (L1, "The Titanium Rolex", "2026-12-15T12:00:00+00:00"),
                   (L2, "Old long video", "2026-12-12T15:30:21+00:00")]
        resp = {S1: (200, "", shorts_page(S1)), S2: (200, "", shorts_page(S2)), S3: (200, "", shorts_page(S3)),
                L1: long_redirect(L1), L2: long_redirect(L2)}
        changed, vid, fake = self.run_update(entries, resp)
        self.assertTrue(changed)
        self.assertEqual(vid, L1)
        self.assertEqual(fake.calls, [S1, S2, S3, L1])
        d = self.read()
        self.assertEqual(d["id"], L1)
        self.assertEqual(d["url"], f"https://www.youtube.com/watch?v={L1}")
        self.assertEqual(d["thumbnail"], f"https://i.ytimg.com/vi/{L1}/hqdefault.jpg")

    def test_all_shorts_feed_leaves_file_unchanged(self):
        before = open(self.data).read()
        entries = [(S1, "a", "2026-12-17T17:00:06+00:00"), (S2, "b", "2026-12-17T00:00:04+00:00")]
        changed, vid, _ = self.run_update(entries, {S1: (200, "", shorts_page(S1)), S2: (200, "", shorts_page(S2))})
        self.assertFalse(changed)
        self.assertIsNone(vid)
        self.assertEqual(open(self.data).read(), before)

    def test_consent_200_is_skipped_and_no_change_when_nothing_long(self):
        before = open(self.data).read()
        consent = b"<html><title>Before you continue to YouTube</title></html>"
        changed, vid, _ = self.run_update([(L1, "t", "2026-12-17T22:00:12+00:00")], {L1: (200, "", consent)})
        self.assertFalse(changed)
        self.assertEqual(open(self.data).read(), before)

    def test_unknown_newest_aborts_without_change(self):
        before = open(self.data).read()
        entries = [(S1, "maybe", "2026-12-17T23:00:00+00:00"), (L1, "Titanium", "2026-12-17T22:00:12+00:00")]
        changed, vid, fake = self.run_update(entries, {S1: (429, "", b""), L1: long_redirect(L1)})
        self.assertFalse(changed)
        self.assertEqual(fake.calls, [S1])
        self.assertEqual(open(self.data).read(), before)

    def test_404_and_429_and_network_error_leave_file_unchanged(self):
        before = open(self.data).read()
        for resp in ((404, "", b""), (429, "", b""), OSError("network down")):
            changed, vid, _ = self.run_update([(L1, "t", "2026-12-17T22:00:12+00:00")], {L1: resp})
            self.assertFalse(changed)
            self.assertEqual(open(self.data).read(), before)

    def test_malicious_title_is_stored_as_plain_string(self):
        evil = 'x" , url: "https://evil.example\ninjected: true\n- item: !!python/object/apply:os.system ["id"]'
        entries = [(L1, evil.replace("&", "&amp;").replace("<", "&lt;").replace('"', "&quot;"), "2026-12-17T22:00:12+00:00")]
        changed, vid, _ = self.run_update(entries, {L1: long_redirect(L1)})
        self.assertTrue(changed)
        text = open(self.data).read()
        d = yaml.safe_load(text)
        self.assertIsInstance(d, dict)
        self.assertEqual(set(d), {"id", "title", "url", "thumbnail", "published"})
        self.assertEqual(d["title"], " ".join(evil.split()))
        self.assertEqual(d["url"], f"https://www.youtube.com/watch?v={L1}")

    def test_invalid_ids_are_skipped_and_rejected(self):
        before = open(self.data).read()
        bad = "../../evil1"
        changed, vid, fake = self.run_update([(bad, "t", "2026-12-18T00:00:00+00:00")], {})
        self.assertFalse(changed)
        self.assertEqual(fake.calls, [])
        self.assertEqual(open(self.data).read(), before)
        with self.assertRaises(ValueError):
            u.render({"id": "abc", "title": "t", "published": "p"})

    def test_dry_run_does_not_write(self):
        before = open(self.data).read()
        changed, vid, _ = self.run_update([(L1, "Titanium", "2026-12-17T22:00:12+00:00")], {L1: long_redirect(L1)}, dry_run=True)
        self.assertTrue(changed)
        self.assertEqual(open(self.data).read(), before)

    def test_same_video_same_title_is_no_change(self):
        changed, vid, _ = self.run_update([(L2, "Old long video", "2026-12-12T15:30:21+00:00")], {L2: long_redirect(L2)})
        self.assertFalse(changed)


from datetime import datetime, timezone  # noqa: E402

NOW = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)


class RollbackGuardTests(UpdateTests):
    def run_now(self, entries, responses):
        fake = FakeYouTube(responses)
        changed, vid = u.update(feed(entries), data_path=self.data, fetch=fake, now=NOW)
        return changed, vid, fake

    def test_unknown_between_newest_short_and_long_aborts(self):
        before = open(self.data).read()
        entries = [(S1, "short", "2026-12-17T23:00:00+00:00"), (S2, "unclear", "2026-12-17T22:30:00+00:00"),
                   (L1, "Titanium", "2026-12-17T22:00:12+00:00")]
        changed, _, _ = self.run_now(entries, {S1: (200, "", shorts_page(S1)), S2: (200, "", b"consent"),
                                              L1: long_redirect(L1)})
        self.assertFalse(changed)
        self.assertEqual(open(self.data).read(), before)

    def check_cli(self, vid, title, published, *, blocked=False, error=False):
        data = Path(self.data)
        before = data.read_bytes()
        xml = data.with_name("feed.xml")
        xml.write_bytes(feed([(vid, title, published)]))
        # Mock the Shorts page at the HTTP boundary in the actual CLI process.
        data.with_name("sitecustomize.py").write_text("""
import io, os, urllib.request
def page(self, request, **kwargs):
    result = io.BytesIO(b"")
    result.status = int(os.environ["PAGE_STATUS"])
    result.headers = {"Location": "/watch?v=" + request.full_url.split("/")[-1]}
    return result
urllib.request.OpenerDirector.open = page
""")
        result = subprocess.run(
            [sys.executable, u.__file__, "--feed", xml, "--data", data],
            env=dict(os.environ, PYTHONPATH=self.dir, PAGE_STATUS="200" if blocked else "303"),
            text=True, capture_output=True, timeout=10)
        self.assertEqual(data.read_bytes(), before)
        if error:
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertIn("could not determine the latest long video", result.stderr)
            self.assertNotIn("video_id=", result.stdout)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.splitlines(), ["changed=false", f"video_id={vid}"])

    def test_cli_current(self):
        self.check_cli(L2, "Old long video", "2026-12-12T15:30:21+00:00")

    def test_cli_lagging_feed(self):
        self.check_cli(L1, "Earlier upload", "2026-12-11T15:30:21+00:00")

    def test_cli_unresolved(self):
        self.check_cli(L1, "Unknown", "2026-12-13T15:30:21+00:00", blocked=True, error=True)

    def test_cli_invalid_saved_date(self):
        Path(self.data).write_text(f"id: {L2}\npublished: invalid\n")
        self.check_cli(L1, "Long video", "2026-12-13T15:30:21+00:00", error=True)

    def test_older_candidate_never_replaces_newer_current(self):
        with open(self.data, "w") as f:
            f.write(u.render({"id": L1, "title": "Titanium", "published": "2026-12-17T22:00:12+00:00"}))
        before = open(self.data).read()
        # L1 vanished from the feed; the newest long left is the older L2.
        changed, resolved, _ = self.run_now([(L2, "Old long video", "2026-12-12T15:30:21+00:00")], {L2: long_redirect(L2)})
        self.assertFalse(changed)
        self.assertEqual(resolved, L2)
        self.assertEqual(open(self.data).read(), before)

    def test_same_published_different_id_is_not_written(self):
        before = open(self.data).read()
        changed, resolved, _ = self.run_now([(L1, "Same time", "2026-12-12T15:30:21+00:00")], {L1: long_redirect(L1)})
        self.assertFalse(changed)
        self.assertEqual(resolved, L1)
        self.assertEqual(open(self.data).read(), before)

    def test_same_id_title_refresh_allowed(self):
        changed, _, _ = self.run_now([(L2, "Old long video, renamed", "2026-12-12T15:30:21+00:00")], {L2: long_redirect(L2)})
        self.assertTrue(changed)
        self.assertEqual(self.read()["title"], "Old long video, renamed")

    def test_future_premiere_is_skipped(self):
        entries = [(L1, "Premiere", "2026-12-25T22:00:00+00:00"), (S1, "short", "2026-12-17T00:00:00+00:00"),
                   (L2, "Old long video", "2026-12-12T15:30:21+00:00")]
        changed, vid, _ = self.run_now(entries, {L1: long_redirect(L1), S1: (200, "", shorts_page(S1)), L2: long_redirect(L2)})
        self.assertFalse(changed)
        self.assertEqual(vid, L2)

    def test_invalid_published_aborts(self):
        before = open(self.data).read()
        for bad in ("", "yesterday", "2026-12-17", "2026-12-17T22:00:12"):
            changed, _, _ = self.run_now([(L1, "t", bad)], {L1: long_redirect(L1)})
            self.assertFalse(changed)
            self.assertEqual(open(self.data).read(), before)

    def test_expected_output_matches_written_file(self):
        exp = os.path.join(self.dir, "expected.yml")
        fake = FakeYouTube({L1: long_redirect(L1)})
        u.update(feed([(L1, "Titanium", "2026-12-17T22:00:12+00:00")]), data_path=self.data, fetch=fake,
                 now=NOW, expect_output=exp)
        self.assertEqual(self.read()["id"], L2)  # expect-output never writes the data file
        u.update(feed([(L1, "Titanium", "2026-12-17T22:00:12+00:00")]), data_path=self.data, fetch=fake, now=NOW)
        self.assertEqual(open(exp).read(), open(self.data).read())


class RobustDetectionTests(unittest.TestCase):
    def test_missing_or_empty_location(self):
        for loc in ("", "   ", None):
            self.assertEqual(u.classify(L1, 303, loc, b""), u.UNKNOWN)

    def test_canonical_variants(self):
        pages = [
            f'<link href="https://www.youtube.com/shorts/{S1}" rel="canonical">',
            f"<link rel='canonical' href='https://m.youtube.com/shorts/{S1}'>",
            f'<link rel=canonical href=https://youtube.com/shorts/{S1}>',
            f'<meta content="https://m.youtube.com/shorts/{S1}" property="og:url">',
            f'<META PROPERTY="og:url" CONTENT="https://youtube.com/shorts/{S1}/">',
        ]
        for html in pages:
            self.assertEqual(u.classify(S1, 200, "", html.encode()), u.SHORT, html)
        self.assertEqual(u.classify(S1, 200, "", f'<link rel="canonical" href="https://evil.example/shorts/{S1}">'.encode()), u.UNKNOWN)
        self.assertEqual(u.classify(S1, 200, "", f'<link rel="canonical" href="https://www.youtube.com/watch?v={S1}">'.encode()), u.UNKNOWN)

    def test_title_capped_at_200(self):
        text = u.render({"id": L1, "title": "A" * 500, "published": "2026-12-17T22:00:12+00:00"})
        t = yaml.safe_load(text)["title"]
        self.assertLessEqual(len(t), 200)
        self.assertTrue(t.endswith("\u2026"))


if __name__ == "__main__":
    unittest.main()
