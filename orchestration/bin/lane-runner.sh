#!/bin/bash
# lane-runner.sh PROJECT [--dry-run]
# One builder lane: picks ONE open, ordinary item, builds it in its own git worktree on a fresh branch,
# and lets the wrapper (not the model) push the branch and open a DRAFT pull request.
# Never merges, never deploys, never takes sensitive items. Two failed attempts: the item is left for the strong model.
#
# Environment:
#   ORCH_HOME        state root (default: current directory). Work list: $ORCH_HOME/jobs/PROJECT/items.json
#   ORCH_REPO        git clone of the target repository (required unless --dry-run)
#   BUILDER_CMD      command run as: BUILDER_CMD PLAN_FILE WORKTREE MINUTES   (required unless --dry-run)
#   BUILDER_MODEL    name recorded as the builder, used later to refuse self-review (default: builder)
#   LANE_MINUTES     time budget per attempt (default 20)
#   LANE_NAME        lane id used in leases and logs (default: builder-PROJECT)
#   PUBLISH=1        push the branch and open a draft PR with gh (default: commit only, nothing leaves the machine)
#   GH_REPO_SLUG     example-org/app-a, needed when PUBLISH=1
# Exit: 0 built or nothing to do, 1 attempt failed, 3 lane already running, 75 quota below reserve or unreadable.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
P=${1:?PROJECT}; DRY=0; [ "${2:-}" = --dry-run ] && DRY=1
H=$(cd "${ORCH_HOME:-.}" && pwd)
J=$H/jobs/$P; L=$J/lane; mkdir -p "$L" "$H/state/leases/$P"
LOG=$L/lane.log; LANE=${LANE_NAME:-builder-$P}; MODEL=${BUILDER_MODEL:-builder}; MIN=${LANE_MINUTES:-20}
say(){ echo "$(date '+%F %T') $*" >> "$LOG"; [ $DRY = 1 ] && echo "$*"; return 0; }
exec 9>"$L/lock"; flock -n 9 || { echo "lane already running"; exit 3; }
if [ -e "$H/setup/STOP" ] || [ -e "$H/setup/all-lanes.off" ] || [ -e "$H/setup/$LANE.off" ]; then say "off switch set; not starting"; exit 0; fi
[ -f "$J/items.json" ] || { echo "missing $J/items.json"; exit 2; }

# Quota reserve: unreadable or below the reserve means wait, never "assume plenty".
"$HERE/quota-pace" allow "$MODEL" >/dev/null 2>&1; q=$?
[ $q = 0 ] || { say "quota-pace exit $q; lane waits"; exit 75; }

lease_held(){ [ -e "$H/state/leases/$P/$1.json" ]; }
lease_take(){ printf '{"lane":"%s","state":"held","until":"%s","why":"building","at":"%s"}\n' "$LANE" "$(date -d '+90 min' '+%FT%T')" "$(date '+%FT%T')" > "$H/state/leases/$P/$1.json"; }
lease_review(){ printf '{"lane":"%s","state":"held","until":"%s","why":"Built by %s. Waiting for review","at":"%s"}\n' "$LANE" "$(date -d '+3 days' '+%FT%T')" "$MODEL" "$(date '+%FT%T')" > "$H/state/leases/$P/$1.json"; }
lease_free(){ rm -f "$H/state/leases/$P/$1.json"; }

pick(){
python3 - "$J" "$H" "$HERE" "$P" <<'PY'
import json, os, sys, subprocess
J, H, HERE, P = sys.argv[1:]
d = json.load(open(J + "/items.json")); items = d["items"]; st = {i["id"]: i.get("status") for i in items}
give_up = set()
try: give_up = {x.strip() for x in open(J + "/lane/give-up") if x.strip()}
except OSError: pass
for i in items:
    if i.get("status") != "todo" or i["id"] in give_up: continue
    if os.path.exists(f"{H}/state/leases/{P}/{i['id']}.json"): continue
    if not all(st.get(n) in ("done", "dropped") for n in i.get("needs") or []): continue
    if i.get("kind") not in ("fix", "feature", "check"): continue
    if not (i.get("result") and i.get("proof")): continue   # an item without a written result and proof is not ready
    g = subprocess.run([HERE + "/sensitive-guard", "item"], input=json.dumps(i), capture_output=True, text=True)
    if g.returncode != 0: continue                          # sensitive, or guard failed: fail closed
    print(i["id"]); break
PY
}

id=$(pick)
if [ -z "$id" ]; then say "no ordinary item left for $LANE"; exit 0; fi
fails=$(grep -c "^$id$" "$L/failures" 2>/dev/null || true); fails=${fails:-0}
n=$((fails + 1))
key="builder/$P/$id"
if [ $DRY = 1 ]; then say "would build $id (attempt $n of 2) with $MODEL"; ORCH_STATE="$H/state" "$HERE/retry-feedback" prompt "$key"; exit 0; fi

REPO=${ORCH_REPO:?ORCH_REPO}; BUILDER=${BUILDER_CMD:?BUILDER_CMD}
lease_held "$id" && { say "$id is leased by another lane"; exit 0; }
lease_take "$id"
stamp=$(date +%m%d-%H%M); br="lane/$LANE/$id-$stamp"; wt="$H/worktrees/$LANE"
git -C "$REPO" fetch -q origin
base=origin/main; git -C "$REPO" rev-parse -q --verify origin/main >/dev/null || base=origin/master
if [ -e "$wt/.git" ]; then
  if git -C "$wt" status --porcelain | grep -q .; then
    git -C "$wt" stash push -q -u -m "leftover before $br $stamp" || { say "worktree has uncommitted work that could not be stashed"; lease_free "$id"; exit 1; }
    say "worktree had uncommitted work; kept in git stash"
  fi
  git -C "$wt" checkout -q -B "$br" "$base"
else
  mkdir -p "$(dirname "$wt")"
  git -C "$REPO" worktree add -q -b "$br" "$wt" "$base" || { lease_free "$id"; exit 1; }
fi

plan="$L/plan-$id-$stamp.md"
{
  echo "You are $MODEL, coding one item. Work only in: $wt"
  echo; echo "ITEM $id"
  python3 -c 'import json,sys
for i in json.load(open(sys.argv[1]))["items"]:
    if i["id"]==sys.argv[2]:
        print("For:", i.get("who","")); print("Result:", i["result"]); print("Proof:", i["proof"]); print("Kind:", i.get("kind",""))' "$J/items.json" "$id"
  echo; echo "DO: make the result true and produce the proof. One focused test per change. Do not rerun what already passed unless its code changed."
  echo "COMMIT EARLY: make the smallest correct change, run one focused test, and commit within the first few steps. You have $MIN minutes."
  echo "NEVER: merge, deploy, push, open pull requests, change .github/workflows, weaken, skip or delete a test, read secrets or private data, send or post anything."
  echo "If this item is a bug fix (kind fix), add a test that fails on the default branch and passes with the fix."
  echo "Attempt $n of 2."
  ORCH_STATE="$H/state" "$HERE/retry-feedback" prompt "$key" || true
} > "$plan"

say "start $id attempt $n branch $br"
ORCH_STATE="$H/state" "$HERE/quota-pace" log "$LANE" "$id" before || true
( cd "$wt" && timeout -k 60 $((MIN * 60 + 120)) "$BUILDER" "$plan" "$wt" "$MIN" ) > "$L/run-$id-$stamp.log" 2>&1
rc=$?
ORCH_STATE="$H/state" "$HERE/quota-pace" log "$LANE" "$id" after "rc=$rc" || true
ahead=$(git -C "$wt" rev-list --count "$base"..HEAD 2>/dev/null || echo 0)
if [ "$ahead" -gt 0 ] && [ -n "$(git -C "$wt" status --porcelain)" ]; then
  git -C "$wt" stash push -q -u -m "leftover after $id $stamp" && say "$id: uncommitted leftovers kept in git stash"
fi
say "end $id rc=$rc commits=$ahead"

if [ "$ahead" -gt 0 ] && [ -z "$(git -C "$wt" status --porcelain)" ]; then
  sens=false
  # The changed paths decide sensitivity too, not only the item text.
  if ! git -C "$wt" diff --name-only "$base"..HEAD | "$HERE/sensitive-guard" paths >/dev/null; then
    sens=true; say "$id: change touches sensitive paths; left as a draft for the strong reviewer"
  fi
  sha=$(git -C "$wt" rev-parse HEAD)
  kind=$(python3 -c 'import json,sys
print(next((i.get("kind","") for i in json.load(open(sys.argv[1]))["items"] if i["id"]==sys.argv[2]), ""))' "$J/items.json" "$id")
  printf '{"item":"%s","branch":"%s","sha":"%s","builder":"%s","kind":"%s","sensitive_paths":%s}\n' "$id" "$br" "$sha" "$MODEL" "$kind" "$sens" > "$L/built-$id.json"
  if [ "${PUBLISH:-0}" = 1 ]; then
    if git -C "$wt" push -q -u origin "$br" && gh pr create --draft -R "${GH_REPO_SLUG:?GH_REPO_SLUG}" --head "$br" --title "Draft: $id" --body "Built by $MODEL. Needs review by a different model." >/dev/null; then
      say "$id: pushed $br and opened a draft pull request"
    else
      say "$id: push or draft pull request failed"
    fi
  fi
  lease_review "$id"
  exit 0
fi

echo "$id" >> "$L/failures"
saw=$(tail -c 400 "$L/run-$id-$stamp.log" | tr '\n' ' ')
ORCH_STATE="$H/state" "$HERE/retry-feedback" record "$key" "$n" "a commit that makes the result true, with its proof" "no commit (builder exit $rc): $saw" "stay in the worktree; commit early" || true
say "$id: no commit from $MODEL"
if ORCH_STATE="$H/state" "$HERE/retry-feedback" repeat "$key"; then say "$id: repeat SAW; stop further automatic retries of this attempt path"; echo "$id" >> "$L/give-up"; fi
if [ "$n" -ge 2 ]; then echo "$id" >> "$L/give-up"; say "$id: failed twice; left for the strong model"; fi
lease_free "$id"
exit 1
