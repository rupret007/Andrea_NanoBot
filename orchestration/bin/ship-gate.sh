#!/bin/bash
# ship-gate.sh REPO_DIR PR FULL_SHA [--kind fix] [--sensitive] [--dry-run]
# Deterministic merge gate. Merges only when ALL hold:
#   - FULL_SHA is the 40-character head of the pull request right now (pinned)
#   - a recorded review of exactly that SHA says PASS, by a reviewer other than the builder
#   - a sensitive change has a PASS from a strong reviewer ($STRONG_REVIEWERS)
#   - the pull request checks are green (when gh and $GH_REPO_SLUG are available)
#   - bug fixes (--kind fix) pass fail-first-check
# Records live in $ORCH_STATE/reviews/SHA.json, written by review-gate.sh, never by hand.
# --dry-run reports the decision and merges nothing. Exit 0 merged/would merge, 1 refused, 2 usage.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=${1:?REPO_DIR}; PR=${2:?PR}; SHA=${3:?FULL_SHA}; shift 3
KIND=""; DRY=0; SENS=0
while [ $# -gt 0 ]; do case $1 in --kind) KIND=$2; shift;; --dry-run) DRY=1;; --sensitive) SENS=1;; esac; shift; done
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "ship-gate: need the full 40-character SHA"; exit 2; }
ST=${ORCH_STATE:-.orch-state}; rec=$ST/reviews/$SHA.json
refuse(){ echo "ship-gate refused: $*"; exit 1; }
[ -f "$rec" ] || refuse "no review record for $SHA"
[ -e "$ST/reviews/$SHA.blocked" ] && refuse "review blocked this change"
read -r verdict builder reviewer sensitive < <(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("verdict"), d.get("builder"), d.get("reviewer"), int(bool(d.get("sensitive"))))' "$rec") || refuse "unreadable review record"
[ "$verdict" = PASS ] || refuse "recorded verdict is $verdict"
[ "$builder" != "$reviewer" ] || refuse "reviewer $reviewer built this change"
if [ $SENS = 1 ]; then sensitive=1; fi
if [ "$sensitive" = 1 ]; then
  case ",${STRONG_REVIEWERS:-strong-reviewer}," in *",$reviewer,"*) ;; *) refuse "sensitive change was not passed by a strong reviewer";; esac
fi
if command -v gh >/dev/null && [ -n "${GH_REPO_SLUG:-}" ]; then
  head=$(gh pr view "$PR" -R "$GH_REPO_SLUG" --json headRefOid --jq .headRefOid) || refuse "cannot read pull request"
  [ "$head" = "$SHA" ] || refuse "pull request head $head is not the reviewed $SHA"
  gh pr checks "$PR" -R "$GH_REPO_SLUG" >/dev/null 2>&1 || refuse "checks are not green"
fi
if [ "$KIND" = fix ]; then
  ff=$("$HERE/fail-first-check" "$REPO" "$SHA" fix 2>&1 || true)
  case $ff in PASS*) ;; *) refuse "fail-first: $ff";; esac
fi
if [ $DRY = 1 ]; then echo "ship-gate: would squash-merge PR $PR pinned to $SHA"; exit 0; fi
gh pr merge "$PR" -R "${GH_REPO_SLUG:?GH_REPO_SLUG}" --squash --match-head-commit "$SHA" && echo "ship-gate: merged PR $PR at $SHA"
