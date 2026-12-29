#!/usr/bin/env bash
# Offline tests for _tools/run_latest_video_update.sh: local bare remote + a gh stand-in. Touches no GitHub data.
# Run: bash _tools/tests/test_run_latest_video_update.sh
set -uo pipefail
SRC="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d /tmp/lv-wrapper-test-XXXXXX)"
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
cat > "$T/bin/gh" <<'PY'
#!/usr/bin/env python3
import json, os, re, sys, subprocess, tempfile
S = os.environ["FAKEGH_STATE"]; REMOTE = os.environ["FAKEGH_REMOTE"]
st = json.load(open(S)) if os.path.exists(S) else {"prs": [], "next": 1}
def git(*a): return subprocess.run(["git", "-C", REMOTE, *a], capture_output=True, text=True).stdout.strip()
a = sys.argv[1:]
def opt(n, d=None): return a[a.index(n)+1] if n in a else d
out = ""; rc = 0
if a[:2] == ["pr", "list"]:
    head, base, jq = opt("--head"), opt("--base"), opt("--jq", "")
    res = [p for p in st["prs"] if p["state"] == "open" and (head is None or p["head"] == head) and p["base"] == base]
    if "headRefName" in jq:
        m = re.search(r"\.number != (\d+)", jq)
        out = "\n".join(str(p["number"]) for p in res if p["head"].startswith("automation/latest-video-") and (not m or p["number"] != int(m.group(1))))
    else:
        out = str(res[0]["number"]) if res else ""
elif a[:2] == ["pr", "create"]:
    n = st["next"]; st["next"] += 1
    st["prs"].append({"number": n, "head": opt("--head"), "base": opt("--base"), "state": "open"})
elif a[:2] == ["pr", "view"]:
    p = [p for p in st["prs"] if p["number"] == int(a[2])][0]; j = opt("--json")
    if j == "headRefOid": out = git("rev-parse", "refs/heads/" + p["head"])
    elif j == "headRefName": out = p["head"]
    elif j == "mergeable": out = "MERGEABLE"
    elif j == "files":
        mb = git("merge-base", "refs/heads/" + p["base"], "refs/heads/" + p["head"])
        out = git("diff", "--name-only", mb, "refs/heads/" + p["head"])
elif a[0] == "api":
    sha = a[1].split("/commits/")[1].split("/")[0]
    c = st.get("ci_all", st.get("ci", {}).get(sha, "success"))
    if isinstance(c, str):
        c = {"conclusion": c}
    out = json.dumps({"check_runs": [dict({"name": "pr-checks", "app": {"id": 15368}, "head_sha": sha, "status": "completed", "started_at": "2026-12-18T00:00:00Z"}, **c)]})
elif a[:2] == ["pr", "comment"]:
    p = [p for p in st["prs"] if p["number"] == int(a[2])][0]; p.setdefault("comments", []).append(a[-1])
elif a[:2] == ["pr", "merge"]:
    p = [p for p in st["prs"] if p["number"] == int(a[2])][0]
    if opt("--match-head-commit") != git("rev-parse", "refs/heads/" + p["head"]): rc = 1
    else:
        w = tempfile.mkdtemp()
        subprocess.run(["git", "clone", "-q", REMOTE, w], check=True)
        g = lambda *x: subprocess.run(["git", "-C", w, "-c", "user.name=t", "-c", "user.email=t@t", *x], check=True, capture_output=True)
        g("checkout", "-q", p["base"]); g("merge", "--no-ff", "-q", "origin/" + p["head"], "-m", "merge"); g("push", "-q", "origin", p["base"])
        p["state"] = "merged"
else:
    rc = 1
json.dump(st, open(S, "w")); print(out); sys.exit(rc)
PY
chmod +x "$T/bin/gh"

# Exercise urllib without contacting YouTube, including in the fresh recheck clone.
cat > "$T/bin/sitecustomize.py" <<'PY'
import sys
if sys.argv[0].endswith("update_latest_video.py"):
    import io, os, urllib.request, urllib.error
    from pathlib import Path
    from test_latest_video_playlist_fallback import make, u

    mode = os.environ["SCENARIO"]
    calls = Path(os.environ["CALLS"])
    short = ("ShortTest01", "short", "2026-12-20T16:00:00Z")
    other = ("ShortTest02", "short", "2026-12-19T16:00:00Z")
    long = ("mpI9U1YDYE0", "long", "2026-12-18T16:00:00Z")
    if mode == "lagging":
        long = (long[0], "long", "2026-12-11T16:00:00Z")
    future = ("FutureId001", "long", "2099-12-30T16:00:00Z")

    def response(body, status=200, location=""):
        stream = io.BytesIO(body)
        stream.status = status
        stream.headers = {"Location": location}
        return stream

    def http(req, **kwargs):
        url = req.full_url
        with calls.open("a") as log:
            print(url, file=log)
        n = calls.read_text().count(u.FEED)
        if url == u.FEED:
            if mode == "persistent" or (mode == "retry" and n == 1):
                raise urllib.error.HTTPError(url, 429, "limited", {}, None)
            return response(make([future, short, other, long]))
        if "playlist_id=" in url:
            if mode == "missing":
                raise urllib.error.HTTPError(url, 404, "missing", {}, None)
            if url.endswith(u.SHORTS_PLAYLIST):
                return response(make([short, other], u.SHORTS_PLAYLIST))
            if url.endswith(u.LONG_PLAYLIST):
                entries = [short, long] if mode == "conflict" else [long]
                return response(make(entries, u.LONG_PLAYLIST))
        if "/shorts/" in url:
            if url.endswith(long[0]) and mode not in ("unknown", f"unknown{n}"):
                return response(b"", 303, "/watch?v=" + long[0])
            return response(b"confirm you're not a bot")
        raise AssertionError(url)

    urllib.request.urlopen = http
    urllib.request.OpenerDirector.open = lambda self, req, **kw: http(req, **kw)
PY

export PYTHONPATH="$T/bin:$SRC/_tools/tests" CALLS="$T/calls" SCENARIO=success
unset LATEST_VIDEO_FEED LATEST_VIDEO_DRY_RUN
python3 -c 'from test_latest_video_playlist_fallback import make; import sys; sys.stdout.buffer.write(make([("mpI9U1YDYE0", "long", "2026-12-18T16:00:00Z")]))' > "$T/feed.xml"
git init -q --bare -b testbase "$T/remote.git"
WORK="$T/c"
git init -q -b testbase "$WORK"
cd "$WORK" || exit 1
git remote add origin "$T/remote.git"
mkdir _tools _data
cp "$SRC"/_tools/{update_latest_video.py,run_latest_video_update.sh} _tools/
cp "$SRC/_data/latest_video.yml" _data/
git add .
sed -i "s/^id: .*/id: FxmkC8lMI2c/; s/^published: .*/published: '2026-12-12T15:30:21+00:00'/" _data/latest_video.yml
git -c user.name=t -c user.email=t@t commit -qam "testbase older video"
git push -q origin testbase
OLD="$(git rev-parse HEAD)"
cd "$T"

run() {
  : > "$T/calls"
  PATH="$T/bin:$PATH" FAKEGH_STATE="$T/state.json" FAKEGH_REMOTE="$T/remote.git" \
  LATEST_VIDEO_REMOTE="$T/remote.git" LATEST_VIDEO_BASE_BRANCH=testbase LATEST_VIDEO_FEED="${LATEST_VIDEO_FEED:-}" \
  LATEST_VIDEO_CI_TIMEOUT="${LATEST_VIDEO_CI_TIMEOUT:-60}" bash "$SRC/_tools/run_latest_video_update.sh" 2>&1
}
state() { echo "$1" > "$T/state.json"; }
reset_base() { git -C "$T/remote.git" update-ref refs/heads/testbase "$OLD"; }
pass=0; failn=0
check() { if eval "$2"; then echo "ok   $1"; pass=$((pass+1)); else echo "FAIL $1"; failn=$((failn+1)); fi; }
base_id() { git -C "$T/remote.git" show testbase:_data/latest_video.yml | awk '/^id:/{print $2}'; }

before="$(git -C "$T/remote.git" show-ref)"
initial='{"prs":[],"next":1}'
state "$initial"
out="$(SCENARIO=lagging run)"; rc=$?
check "lagging feed exits cleanly without push, PR or merge" '[ "$rc" = 0 ] &&
  grep -q "STATUS: NO_CHANGE" <<<"$out" && grep -qx "video_id=mpI9U1YDYE0" <<<"$out" &&
  [ "$before" = "$(git -C "$T/remote.git" show-ref)" ] && [ "$(cat "$T/state.json")" = "$initial" ]'

for scenario in unknown missing conflict unknown2 persistent local; do
  state "$initial"
  if [ "$scenario" = local ]; then
    out="$(LATEST_VIDEO_FEED="$T/feed.xml" SCENARIO=unknown run)"
  else
    out="$(SCENARIO="$scenario" run)"
  fi
  rc=$?
  check "$scenario fails once without push or PR" '[ "$rc" -ne 0 ] && [ "$(grep -c "STATUS: ERROR" <<<"$out")" = 1 ] && ! grep -Eq "NO_CHANGE|at line 1" <<<"$out" && [ "$before" = "$(git -C "$T/remote.git" show-ref)" ] && [ "$(cat "$T/state.json")" = "$initial" ]'
  if [ "$scenario" = persistent ]; then
    check "bounded 429 retries" 'grep -q "channel_id=.*attempt 3/3: HTTP 429" <<<"$out" && [ "$(wc -l < "$T/calls")" = 3 ]'
  fi
done
out="$(LATEST_VIDEO_DRY_RUN=1 SCENARIO=unknown2 run)"; rc=$?
check "dry run rejects unresolved second check" '[ "$rc" -ne 0 ] && grep -q "STATUS: ERROR" <<<"$out" && ! grep -q NO_CHANGE <<<"$out"'
out="$(LATEST_VIDEO_DRY_RUN=1 SCENARIO=retry run)"; rc=$?
check "dry run retries, skips future page and confirms both Shorts" '[ "$rc" = 0 ] && grep -q "HTTP 429" <<<"$out" && grep -q "DRY_RUN would update to mpI9U1YDYE0" <<<"$out" && ! grep -q FutureId001 "$T/calls" && [ "$(grep -c "public playlists confirm" <<<"$out")" = 4 ]'
check "dry runs never push, create PRs or merge" '[ "$before" = "$(git -C "$T/remote.git" show-ref)" ] && [ "$(cat "$T/state.json")" = "$initial" ]'

state "$initial"
out="$(run)"; check "new branch, PR, CI, merge" 'grep -q "STATUS: MERGED" <<<"$out" && [ "$(base_id)" = mpI9U1YDYE0 ]'
out="$(run)"; rc=$?; check "no change exits 0" '[ "$rc" = 0 ] && grep -q "STATUS: NO_CHANGE" <<<"$out"'

reset_base
cd "$WORK" && git checkout -q -B automation/latest-video-mpI9U1YDYE0 "$OLD" && sed -i 's/^title: .*/title: Stale title/' _data/latest_video.yml && git -c user.name=t -c user.email=t@t commit -qam stale && git push -q origin +automation/latest-video-mpI9U1YDYE0 && cd "$T"
state '{"prs":[{"number":5,"head":"automation/latest-video-mpI9U1YDYE0","base":"testbase","state":"open"}],"next":6}'
out="$(run)"
check "stale reused PR gets a normal refresh commit and merges" 'grep -q "STATUS: MERGED #5" <<<"$out" && git -C "$T/remote.git" log -1 --format=%s automation/latest-video-mpI9U1YDYE0 | grep -q refresh && [ "$(base_id)" = mpI9U1YDYE0 ]'

reset_base
cd "$WORK" && git checkout -q -B automation/latest-video-mpI9U1YDYE0 "$OLD" && sed -i 's/^title: .*/title: Other old content/' _data/latest_video.yml && git -c user.name=t -c user.email=t@t commit -qam other && git push -q origin +automation/latest-video-mpI9U1YDYE0 && cd "$T"
state '{"prs":[],"next":10}'
out="$(run)"
check "existing branch with other content: suffix -2, old branch kept" 'grep -q "on automation/latest-video-mpI9U1YDYE0-2" <<<"$out" && git -C "$T/remote.git" rev-parse -q --verify refs/heads/automation/latest-video-mpI9U1YDYE0 >/dev/null && [ "$(base_id)" = mpI9U1YDYE0 ]'

reset_base
state '{"prs":[],"next":20}'
out="$(run)"
check "existing branch with expected content and no PR: PR opened from it" 'grep -q "STATUS: MERGED #20" <<<"$out" && [ "$(base_id)" = mpI9U1YDYE0 ]'

reset_base
sha="$(git -C "$T/remote.git" rev-parse automation/latest-video-mpI9U1YDYE0-2)"
state "{\"prs\":[{\"number\":20,\"head\":\"automation/latest-video-mpI9U1YDYE0-2\",\"base\":\"testbase\",\"state\":\"open\"}],\"next\":21,\"ci\":{\"$sha\":\"failure\"}}"
out="$(run)"; rc=$?
check "CI failure leaves PR open and base unchanged" 'grep -q "STATUS: REFUSED" <<<"$out" && [ "$(base_id)" = FxmkC8lMI2c ]'

# (1) existing branch with matching YAML plus an extra file must not be reused
reset_base
cd "$WORK" && git checkout -q -B automation/latest-video-mpI9U1YDYE0 "$OLD" && python3 _tools/update_latest_video.py --feed "$T/feed.xml" >/dev/null && echo extra > extra-file.txt && git add -A && git -c user.name=t -c user.email=t@t commit -qm "matching yaml plus extra file" && git push -q origin +automation/latest-video-mpI9U1YDYE0 && cd "$T"
state '{"prs":[],"next":30}'
out="$(run)"
check "branch with matching YAML plus extra file is not reused (moves to -2)" 'grep -q "on automation/latest-video-mpI9U1YDYE0-2" <<<"$out" && [ "$(git -C "$T/remote.git" diff --name-only "$OLD" automation/latest-video-mpI9U1YDYE0 | wc -l)" = 2 ] && [ "$(base_id)" = mpI9U1YDYE0 ]'

# (2) wait_ci app id and conclusion checks
ci_case() {
  reset_base
  state '{"prs":[],"next":40}'
  python3 - "$2" "$T/state.json" <<'PY'
import json, sys
st = json.load(open(sys.argv[2])); st["ci_all"] = json.loads(sys.argv[1]); json.dump(st, open(sys.argv[2], "w"))
PY
  out="$(LATEST_VIDEO_CI_TIMEOUT=2 LATEST_VIDEO_CI_POLL=1 run)"
  check "$1" "$3"
}
ci_case "wait_ci rejects pr-checks from another app id" '{"app":{"id":9999}}' 'grep -q "STATUS: REFUSED" <<<"$out" && [ "$(base_id)" = FxmkC8lMI2c ]'
ci_case "wait_ci rejects neutral conclusion" '{"conclusion":"neutral"}' 'grep -q "STATUS: REFUSED" <<<"$out" && [ "$(base_id)" = FxmkC8lMI2c ]'
ci_case "wait_ci rejects skipped conclusion" '{"conclusion":"skipped"}' 'grep -q "STATUS: REFUSED" <<<"$out" && [ "$(base_id)" = FxmkC8lMI2c ]'
ci_case "wait_ci rejects incomplete run" '{"status":"in_progress","conclusion":null}' 'grep -q "timeout" <<<"$out" && [ "$(base_id)" = FxmkC8lMI2c ]'
ci_case "wait_ci passes app 15368 success" '{"app":{"id":15368},"conclusion":"success"}' 'grep -q "STATUS: MERGED" <<<"$out" && [ "$(base_id)" = mpI9U1YDYE0 ]'

reset_base
state '{"prs":[],"next":50}'
out="$(SCENARIO=unknown3 run)"; rc=$?
check "unresolved fresh recheck prevents merge" '[ "$rc" -ne 0 ] && grep -q "STATUS: ERROR could not recompute" <<<"$out" && ! grep -q NO_CHANGE <<<"$out" && [ "$(base_id)" = FxmkC8lMI2c ]'

echo "passed $pass, failed $failn"
[ "$failn" -eq 0 ]
