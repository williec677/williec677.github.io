#!/usr/bin/env bash
# Local scheduled update of the latest long video (homepage and /links/).
# 1. Runs _tools/update_latest_video.py against a fresh checkout of origin/main.
# 2. If _data/latest_video.yml changed, pushes branch automation/latest-video-<id> and opens a PR.
# 3. Waits for pr-checks. Merges only if CI is green and the PR changes nothing but _data/latest_video.yml.
# Never force pushes, never deletes branches, never rewrites history.
# Exit codes: 0 done or nothing to do; 1 error; 2 CI failed or diff guard refused (PR left open).
# Env: LATEST_VIDEO_DRY_RUN=1 stops after updating the local data file (no push, no PR, no merge).
set -euo pipefail

REPO="williec677/williec677.github.io"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${LATEST_VIDEO_WORKDIR:-/tmp/latest-video-update}"
DATA="_data/latest_video.yml"

log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S %Z')" "$*"; }

exec 9>"/tmp/latest-video-update.lock"
flock -n 9 || { log "Another update is running; exiting."; exit 0; }

rm -rf "$WORK"
git clone -q --branch "${LATEST_VIDEO_BASE_BRANCH:-main}" "https://github.com/$REPO.git" "$WORK"
cd "$WORK"
git config user.name "MrTicTocTalk"
git config user.email "mrtictoctalk@gmail.com"

out="$(python3 _tools/update_latest_video.py)"
printf '%s\n' "$out"
if ! grep -qx 'changed=true' <<<"$out"; then
  log "No change; nothing to do."
  exit 0
fi
vid="$(grep -E '^video_id=' <<<"$out" | tail -n1 | cut -d= -f2)"
if ! [[ "$vid" =~ ^[A-Za-z0-9_-]{11}$ ]]; then
  log "Bad video id '$vid'."; exit 1
fi
changed_files="$(git status --porcelain | awk '{print $2}')"
if [ "$changed_files" != "$DATA" ]; then
  log "Unexpected local changes: $changed_files"; exit 1
fi
if [ "${LATEST_VIDEO_DRY_RUN:-0}" = "1" ]; then
  log "Dry run: stopping before push."; exit 0
fi

BRANCH="automation/latest-video-$vid"
title="$(python3 -c "import yaml,sys;print(yaml.safe_load(open(sys.argv[1]))['title'])" "$DATA")"

# If a PR for this video is already open, reuse it instead of pushing again.
pr="$(gh pr list --repo "$REPO" --head "$BRANCH" --base main --state open --json number --jq '.[0].number // empty')"
if [ -z "$pr" ]; then
  if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
    log "Branch $BRANCH already exists on origin and has no open PR (already merged or closed). Not pushing."
    exit 0
  fi
  git switch -c "$BRANCH"
  git add "$DATA"
  git commit -q -m "Latest long video: ${title} (${vid})"
  git push -q origin "refs/heads/$BRANCH:refs/heads/$BRANCH"
  gh pr create --repo "$REPO" --base main --head "$BRANCH" \
    --title "Latest long video: ${title}" \
    --body "Automatic update of the latest long video spots (homepage and /links/) to the newest long YouTube upload, Shorts skipped: https://www.youtube.com/watch?v=${vid}. Only ${DATA} changes." >/dev/null
  pr="$(gh pr list --repo "$REPO" --head "$BRANCH" --base main --state open --json number --jq '.[0].number // empty')"
fi
[ -n "$pr" ] || { log "Could not find the pull request."; exit 1; }
log "Pull request #$pr"

# Wait for CI (up to about 45 minutes).
for i in $(seq 1 30); do
  n="$(gh pr checks "$pr" --repo "$REPO" --json name --jq 'length' 2>/dev/null || echo 0)"
  [ "${n:-0}" -gt 0 ] && break
  sleep 10
done
if ! gh pr checks "$pr" --repo "$REPO" --watch --fail-fast >/dev/null 2>&1; then
  log "CI did not pass on #$pr; leaving it open."; gh pr checks "$pr" --repo "$REPO" || true; exit 2
fi
if ! gh pr checks "$pr" --repo "$REPO" --json name,bucket --jq '.[] | select(.name=="pr-checks") | .bucket' | grep -qx pass; then
  log "Required check pr-checks is not green on #$pr; leaving it open."; exit 2
fi

files="$(gh pr view "$pr" --repo "$REPO" --json files --jq '.files[].path')"
if [ "$files" != "$DATA" ]; then
  log "Diff guard: #$pr changes more than $DATA:"
  printf '%s\n' "$files"
  exit 2
fi
state="$(gh pr view "$pr" --repo "$REPO" --json mergeable,baseRefName --jq '.mergeable + " " + .baseRefName')"
if [ "$state" != "MERGEABLE main" ]; then
  log "#$pr is not mergeable into main ($state); leaving it open."; exit 2
fi

gh pr merge "$pr" --repo "$REPO" --merge
log "Merged #$pr: latest long video is now ${title} (${vid})."
