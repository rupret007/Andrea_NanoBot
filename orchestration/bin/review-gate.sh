#!/bin/bash
# review-gate.sh REPO_DIR BASE_SHA HEAD_SHA --builder NAME --reviewer NAME [--kind fix|feature|check] [--pr N] [--sensitive]
# Cross-model review gate. A model never reviews its own work.
#   REVIEWER_CMD   command run as: REVIEWER_CMD PROMPT_FILE   (prints PASS or FIX on its first verdict line)
# Records the verdict in $ORCH_STATE/reviews/HEAD_SHA.json. Two FIX rounds block the change.
# A second FIX with the same SAW as the first blocks it early (repeat SAW).
# Bug fixes (--kind fix) must pass fail-first-check; FIX or UNPROVEN turns a PASS into FIX.
# Sensitive changes (--sensitive, or changed paths flagged by sensitive-guard) need a reviewer named in
# $STRONG_REVIEWERS (comma-separated, default: strong-reviewer).
# Exit: 0 PASS, 1 FIX, 3 blocked, 2 usage/refused.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=${1:?REPO_DIR}; BASE=${2:?BASE_SHA}; HEAD=${3:?HEAD_SHA}; shift 3
BUILDER=""; REVIEWER=""; KIND=""; PR=""; SENS=0
while [ $# -gt 0 ]; do case $1 in
  --builder) BUILDER=$2; shift;; --reviewer) REVIEWER=$2; shift;; --kind) KIND=$2; shift;;
  --pr) PR=$2; shift;; --sensitive) SENS=1;; *) echo "unknown arg $1"; exit 2;; esac; shift; done
[ -n "$BUILDER" ] && [ -n "$REVIEWER" ] || { echo "need --builder and --reviewer"; exit 2; }
ST=${ORCH_STATE:-.orch-state}; R=$ST/reviews; mkdir -p "$R"
HEAD=$(git -C "$REPO" rev-parse "$HEAD"); BASE=$(git -C "$REPO" rev-parse "$BASE")
KEY="review/${PR:-$HEAD}"

if [ "$BUILDER" = "$REVIEWER" ]; then echo "refused: $REVIEWER built this change and cannot review it"; exit 2; fi
if [ -e "$R/$HEAD.blocked" ]; then echo "blocked: already blocked after FIX rounds; left for the coordinator"; exit 3; fi

paths=$(git -C "$REPO" diff --name-only "$BASE" "$HEAD")
if [ $SENS = 0 ] && ! printf '%s\n' "$paths" | "$HERE/sensitive-guard" paths >/dev/null; then SENS=1; fi
if [ $SENS = 1 ]; then
  case ",${STRONG_REVIEWERS:-strong-reviewer}," in *",$REVIEWER,"*) ;; *)
    echo "refused: sensitive change needs a strong reviewer (${STRONG_REVIEWERS:-strong-reviewer}), not $REVIEWER"; exit 2;; esac
fi

rounds=$(cat "$R/$HEAD.rounds" 2>/dev/null || echo 0)
prompt=$(mktemp)
{
  echo "Review this exact commit $HEAD against $BASE. You did not write it."
  echo "Answer PASS or FIX on the first line, then EXPECTED:, SAW: and FENCE: lines if FIX."
  echo "Check: the result and proof of the item, that no existing test was loosened, skipped or deleted, and that no secret is added."
  echo "Reproduce a finding before reporting it. An unfinished review is not a pass."
  [ "$KIND" = fix ] && echo "FAIL-FIRST: a bug fix must include a test that fails on the base and passes with the fix."
  echo; echo "Changed files:"; printf '%s\n' "$paths"
  echo; git -C "$REPO" diff "$BASE" "$HEAD" | head -c 200000
  echo; "$HERE/retry-feedback" prompt "$KEY" || true
} > "$prompt"

out=$(mktemp)
if [ -n "${REVIEWER_CMD:-}" ]; then "$REVIEWER_CMD" "$prompt" > "$out" 2>&1; else echo "REVIEWER_CMD not set" > "$out"; fi
verdict=$(grep -m1 -oE '\b(PASS|FIX)\b' "$out" || echo NONE)
[ "$verdict" = NONE ] && verdict=FIX   # an unfinished review is not a pass

ff=""
if [ "$KIND" = fix ]; then
  ff=$("$HERE/fail-first-check" "$REPO" "$HEAD" fix 2>&1 || true)
  case $ff in FIX*|UNPROVEN*) [ "$verdict" = PASS ] && verdict=FIX;; esac
fi

python3 - "$R/$HEAD.json" "$verdict" "$BUILDER" "$REVIEWER" "$HEAD" "$SENS" "$ff" "$out" <<'PY'
import json, sys
p, v, b, r, h, s, ff, out = sys.argv[1:]
json.dump({"sha": h, "verdict": v, "builder": b, "reviewer": r, "sensitive": s == "1",
           "fail_first": ff, "answer": open(out, errors="replace").read()[-4000:]}, open(p, "w"), indent=1)
PY

if [ "$verdict" = PASS ]; then echo "PASS $HEAD by $REVIEWER"; rm -f "$prompt" "$out"; exit 0; fi
rounds=$((rounds + 1)); echo "$rounds" > "$R/$HEAD.rounds"
saw=$(grep -m1 '^SAW:' "$out" | sed 's/^SAW: *//'); [ -n "$saw" ] || saw=$(head -c 300 "$out" | tr '\n' ' ')
[ -n "$ff" ] && saw="$saw | $ff"
exp=$(grep -m1 '^EXPECTED:' "$out" | sed 's/^EXPECTED: *//')
"$HERE/retry-feedback" record "$KEY" "$rounds" "${exp:-the item result and proof}" "$saw" "review round $rounds by $REVIEWER" || true
if [ "$rounds" -ge 2 ] || "$HERE/retry-feedback" repeat "$KEY"; then
  echo "$REVIEWER FIX" > "$R/$HEAD.blocked"; echo "FIX $HEAD (round $rounds); blocked for the coordinator"; rm -f "$prompt" "$out"; exit 3
fi
echo "FIX $HEAD (round $rounds); back to the builder with retry feedback"; rm -f "$prompt" "$out"; exit 1
