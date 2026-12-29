#!/usr/bin/env bash
# Local scheduled update of the latest long video (homepage and /links/).
#
# 1. Clones the base branch (main) into a fresh mktemp -d directory and verifies HEAD == origin/<base>.
# 2. Runs _tools/update_latest_video.py there. No change: prints a status line and exits 0.
# 3. Picks the branch automation/latest-video-<id> (or -2, -3, ... if an old branch with that name holds
#    different content). If a branch with the expected content exists and has no open PR, opens a PR from it.
# 4. If a PR is reused and its content is stale, pushes a normal new commit (never a force push).
# 5. Waits (max ~20 min) for a check named exactly "pr-checks" on the PR head SHA, and polls mergeable
#    until it is not UNKNOWN (max ~5 min).
# 6. Content guard: the PR may change only _data/latest_video.yml, and that file must equal byte for byte
#    what the updater produces on a fresh copy of the base branch.
# 7. If several automation PRs are open, only the one with the newest video may merge; the others get a comment.
# 8. Merges with --match-head-commit <sha>.
# Never force pushes, never deletes branches, never rewrites history.
#
# Exit codes: 0 done or nothing to do; 1 error; 2 refused (CI failed, timeout, guard) with the PR left open.
# Every exit prints one line: "STATUS: <result> ...".
# Env (testing only): LATEST_VIDEO_BASE_BRANCH (default main), LATEST_VIDEO_REMOTE (clone URL),
#   LATEST_VIDEO_DRY_RUN=1 (stop before any push), LATEST_VIDEO_CI_TIMEOUT (s, default 1200),
#   LATEST_VIDEO_MERGEABLE_TIMEOUT (s, default 300), LATEST_VIDEO_FEED (local feed file).
set -euo pipefail

REPO="williec677/williec677.github.io"
BASE="${LATEST_VIDEO_BASE_BRANCH:-main}"
REMOTE="${LATEST_VIDEO_REMOTE:-https://github.com/$REPO.git}"
DATA="_data/latest_video.yml"
PREFIX="automation/latest-video-"
CI_TIMEOUT="${LATEST_VIDEO_CI_TIMEOUT:-1200}"
MERGEABLE_TIMEOUT="${LATEST_VIDEO_MERGEABLE_TIMEOUT:-300}"

status() { echo "STATUS: $*"; }
REPORTED=0
fail() { REPORTED=1; status "ERROR $*"; exit 1; }
refuse() { status "REFUSED $*"; exit 2; }
trap 'rc=$?; if [ $rc -ne 0 ] && [ $rc -ne 2 ] && [ "$REPORTED" -eq 0 ]; then echo "STATUS: ERROR unexpected failure (exit $rc) (see preceding command output)"; fi; [ -n "${TMP:-}" ] && rm -rf "$TMP"' EXIT

exec 9>"/tmp/latest-video-update.lock"
flock -n 9 || { status "SKIPPED another update is running"; exit 0; }

TMP="$(mktemp -d /tmp/latest-video-XXXXXX)"
WORK="$TMP/repo"
git clone -q --branch "$BASE" "$REMOTE" "$WORK" || fail "could not clone $BASE"
cd "$WORK"
git fetch -q origin "$BASE"
[ "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$BASE")" ] || fail "clone HEAD is not origin/$BASE"
git config user.name "MrTicTocTalk"
git config user.email "mrtictoctalk@gmail.com"

feed_args=()
[ -n "${LATEST_VIDEO_FEED:-}" ] && feed_args=(--feed "$LATEST_VIDEO_FEED")

# Expected content = what the updater produces on this fresh base checkout.
python3 _tools/update_latest_video.py "${feed_args[@]}" --expect-output "$TMP/expected.yml" >"$TMP/expect.out" \
  || fail "updater failed on $BASE"
vid="$(sed -n 's/^video_id=//p' "$TMP/expect.out")"
[[ "$vid" =~ ^[A-Za-z0-9_-]{11}$ ]] || fail "could not determine the latest long video"
out="$(python3 _tools/update_latest_video.py "${feed_args[@]}")" || fail "updater failed"
printf '%s\n' "$out"
[ "$(sed -n 's/^video_id=//p' <<<"$out")" = "$vid" ] || fail "updater did not confirm expected video $vid"
if grep -qx 'changed=false' <<<"$out"; then
  cmp -s "$DATA" "$TMP/expected.yml" || fail "current data differs from expected content"
  status "NO_CHANGE latest long video is current ($vid)"
  exit 0
fi
grep -qx 'changed=true' <<<"$out" || fail "missing updater change status"
cmp -s "$DATA" "$TMP/expected.yml" || fail "updater output differs from expected content"
git checkout -q -- "$DATA"   # keep the tree clean; the expected content is kept in $TMP/expected.yml
[ -z "$(git status --porcelain)" ] || fail "unexpected local changes"
title="$(python3 -c "import yaml,sys;print(yaml.safe_load(open(sys.argv[1]))['title'])" "$TMP/expected.yml")"

if [ "${LATEST_VIDEO_DRY_RUN:-0}" = "1" ]; then
  status "DRY_RUN would update to $vid ($title)"
  exit 0
fi

open_pr_for() { gh pr list --repo "$REPO" --head "$1" --base "$BASE" --state open --json number --jq '.[0].number // empty'; }
branch_exists() { git ls-remote --exit-code --heads origin "$1" >/dev/null 2>&1; }
# Reuse an existing branch only if its full diff against the base touches strictly _data/latest_video.yml
# AND that file's bytes equal the expected YAML.
branch_reusable() {
  git fetch -q origin "+refs/heads/$1:refs/remotes/origin/$1" || return 1
  local files
  files="$(git diff --name-only "origin/$BASE...origin/$1")" || return 1
  [ "$files" = "$DATA" ] || return 1
  git show "origin/$1:$DATA" >"$TMP/branch.yml" 2>/dev/null || return 1
  cmp -s "$TMP/branch.yml" "$TMP/expected.yml"
}

# Choose branch and PR.
BRANCH=""; pr=""
for n in $(seq 1 20); do
  cand="$PREFIX$vid"; [ "$n" -gt 1 ] && cand="$PREFIX$vid-$n"
  p="$(open_pr_for "$cand")"
  if [ -n "$p" ]; then BRANCH="$cand"; pr="$p"; break; fi
  if ! branch_exists "$cand"; then BRANCH="$cand"; break; fi
  if branch_reusable "$cand"; then
    # Branch exists with the expected content and no open PR: open one from it.
    BRANCH="$cand"
    gh pr create --repo "$REPO" --base "$BASE" --head "$BRANCH" --title "Latest long video: ${title}" \
      --body "Update of the latest long video spots (homepage and /links/) to the newest long YouTube upload, Shorts skipped: https://www.youtube.com/watch?v=${vid}. Only ${DATA} changes." >/dev/null
    pr="$(open_pr_for "$BRANCH")"
    break
  fi
  # Branch exists with other content (for example an older title, already merged or closed). Keep it; try the next suffix.
done
[ -n "$BRANCH" ] || fail "no reusable or free automation branch name for $vid after 20 suffixes"

if [ -z "$pr" ]; then
  git switch -q -c "$BRANCH"
  cp "$TMP/expected.yml" "$DATA"
  git add "$DATA"
  git commit -q -m "Latest long video: ${title} (${vid})"
  git push -q origin "refs/heads/$BRANCH:refs/heads/$BRANCH"
  gh pr create --repo "$REPO" --base "$BASE" --head "$BRANCH" --title "Latest long video: ${title}" \
    --body "Update of the latest long video spots (homepage and /links/) to the newest long YouTube upload, Shorts skipped: https://www.youtube.com/watch?v=${vid}. Only ${DATA} changes." >/dev/null
  pr="$(open_pr_for "$BRANCH")"
elif ! branch_reusable "$BRANCH"; then
  # Reused PR is stale (title changed or content differs): add a normal commit on top.
  git switch -q -c "$BRANCH" "origin/$BRANCH"
  cp "$TMP/expected.yml" "$DATA"
  git add "$DATA"
  git commit -q -m "Latest long video: refresh ${title} (${vid})"
  git push -q origin "refs/heads/$BRANCH:refs/heads/$BRANCH"
  git switch -q --detach "origin/$BASE"
fi
[ -n "$pr" ] || fail "could not find the pull request for $BRANCH"
echo "Pull request #$pr on $BRANCH"

wait_ci() {  # $1 = head sha. Passes only on a completed, successful GitHub Actions (app id 15368) run named exactly pr-checks on that SHA.
  local start=$SECONDS res concl
  while :; do
    res="$(gh api "repos/$REPO/commits/$1/check-runs?per_page=100" 2>/dev/null || echo '{}')"
    concl="$(jq -r --arg sha "$1" '
      [ (.check_runs // [])[]
        | select(.name == "pr-checks" and .app.id == 15368 and .head_sha == $sha) ]
      | sort_by(.started_at) | last
      | if . == null then "missing"
        elif .status != "completed" then "pending"
        elif .conclusion == "success" then "success"
        else ("notpassed:" + (.conclusion // "null")) end' <<<"$res" 2>/dev/null || echo apierror)"
    case "$concl" in
      success) return 0 ;;
      pending|missing|apierror) ;;
      *) echo "pr-checks on $1: $concl"; return 1 ;;
    esac
    [ $((SECONDS - start)) -lt "$CI_TIMEOUT" ] || { echo "pr-checks on $1: timeout ($concl)"; return 1; }
    sleep "${LATEST_VIDEO_CI_POLL:-20}"
  done
}

wait_mergeable() {
  local start=$SECONDS m
  while :; do
    m="$(gh pr view "$pr" --repo "$REPO" --json mergeable --jq .mergeable 2>/dev/null || echo UNKNOWN)"
    case "$m" in
      MERGEABLE) return 0 ;;
      CONFLICTING) echo "#$pr is conflicting"; return 1 ;;
    esac
    [ $((SECONDS - start)) -lt "$MERGEABLE_TIMEOUT" ] || { echo "#$pr mergeable stayed $m"; return 1; }
    sleep 10
  done
}

head_sha="$(gh pr view "$pr" --repo "$REPO" --json headRefOid --jq .headRefOid)"
[[ "$head_sha" =~ ^[0-9a-f]{40}$ ]] || refuse "#$pr has no valid head SHA; PR left open"
wait_ci "$head_sha" || refuse "#$pr CI not green on $head_sha; PR left open"
wait_mergeable || refuse "#$pr not mergeable; PR left open"

# Head must not have moved while waiting.
[ "$(gh pr view "$pr" --repo "$REPO" --json headRefOid --jq .headRefOid)" = "$head_sha" ] || refuse "#$pr head changed while waiting; PR left open"

# Content guard.
files="$(gh pr view "$pr" --repo "$REPO" --json files --jq '.files[].path')"
[ "$files" = "$DATA" ] || refuse "#$pr changes more than $DATA; PR left open"
git fetch -q origin "+refs/heads/$BRANCH:refs/remotes/origin/pr-$pr"
[ "$(git rev-parse "origin/pr-$pr")" = "$head_sha" ] || refuse "#$pr head does not match fetched PR head; PR left open"
git show "$head_sha:$DATA" >"$TMP/pr.yml"
rm -rf "$TMP/fresh"
git clone -q --branch "$BASE" "$REMOTE" "$TMP/fresh" || fail "could not re-clone $BASE"
( cd "$TMP/fresh" && git fetch -q origin "$BASE" && [ "$(git rev-parse HEAD)" = "$(git rev-parse "origin/$BASE")" ] \
  && python3 _tools/update_latest_video.py "${feed_args[@]}" --expect-output "$TMP/expected2.yml" >/dev/null ) \
  || fail "could not recompute expected content"
cmp -s "$TMP/pr.yml" "$TMP/expected2.yml" || refuse "#$pr content differs from what the updater produces on fresh $BASE; PR left open"
# The PR must not change anything else relative to the base.
other="$(git diff --name-only "origin/$BASE" "$head_sha" | grep -vx "$DATA" || true)"
[ -z "$other" ] || refuse "#$pr changes other files; PR left open"

# Several automation PRs: only the newest video may merge.
others="$(gh pr list --repo "$REPO" --base "$BASE" --state open --json number,headRefName \
  --jq ".[] | select(.headRefName | startswith(\"$PREFIX\")) | select(.number != $pr) | .number")"
if [ -n "$others" ]; then
  my_pub="$(python3 -c "import yaml,sys;print(yaml.safe_load(open(sys.argv[1]))['published'])" "$TMP/pr.yml")"
  for o in $others; do
    o_branch="$(gh pr view "$o" --repo "$REPO" --json headRefName --jq .headRefName)"
    git fetch -q origin "+refs/heads/$o_branch:refs/remotes/origin/pr-$o"
    o_pub="$(git show "origin/pr-$o:$DATA" | python3 -c "import yaml,sys;print(yaml.safe_load(sys.stdin.read()).get('published',''))")"
    if python3 -c 'import sys; sys.path.insert(0, "_tools"); from update_latest_video import parse_published; o, m = parse_published(sys.argv[1]), parse_published(sys.argv[2]); sys.exit(0 if (o is None or m is None or o > m) else 1)' "$o_pub" "$my_pub"; then
      gh pr comment "$pr" --repo "$REPO" --body "Not merged: newer automation PR #$o is open." >/dev/null || true
      refuse "#$pr is older than automation PR #$o; both left open"
    fi
    gh pr comment "$o" --repo "$REPO" --body "Not merged: superseded by newer automation PR #$pr. Left open for review." >/dev/null || true
  done
fi

gh pr merge "$pr" --repo "$REPO" --merge --match-head-commit "$head_sha" || refuse "merge of #$pr failed; PR left open"
status "MERGED #$pr latest long video is now $vid ($title)"
