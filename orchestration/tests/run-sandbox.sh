#!/bin/bash
# Sandbox tests for the reference orchestration harness. Uses throwaway directories only,
# calls no model and no network. Run: bash orchestration/tests/run-sandbox.sh
set -u
BIN=$(cd "$(dirname "$0")/../bin" && pwd)
SB=$(mktemp -d /tmp/orch-sb-XXXX); trap 'rm -rf "$SB"' EXIT
pass=0; fail=0
ok(){ echo "PASS $*"; pass=$((pass+1)); }
bad(){ echo "FAIL $*"; fail=$((fail+1)); }
check(){ local want=$1; shift; "$@" >/dev/null 2>&1; local rc=$?; [ "$rc" = "$want" ] && ok "$* -> $rc" || bad "$* -> $rc (wanted $want)"; }
export ORCH_STATE=$SB/state

echo "== retry-feedback"
F=$BIN/retry-feedback
check 1 $F repeat k
$F record k 1 "tests pass" "TypeError at 2026-12-26 13:20 in abcdef1234"
check 1 $F repeat k
$F record k 2 "tests pass" "typeerror at 2026-12-26 14:05 in 9999aaaa11"
check 0 $F repeat k
$F prompt k | grep -q 'REPEAT SAW' && ok "prompt flags repeat SAW" || bad "prompt missing REPEAT SAW"
$F prompt k | grep -q '^DEAD ENDS: TypeError' && ok "dead ends carry earlier SAW" || bad "dead ends missing"
$F record k 3 "tests pass" "AssertionError: expected 3"
check 1 $F repeat k

echo "== sensitive-guard"
G=$BIN/sensitive-guard
g(){ printf '%s' "$1" | $G item >/dev/null; echo $?; }
[ "$(g '{"id":"a","result":"deploy the fix to the button label"}')" = 0 ] && ok "ordinary word 'deploy' stays ordinary" || bad "deploy flagged"
[ "$(g '{"id":"b","result":"fix the sign-in flow redirect"}')" = 1 ] && ok "sign-in flow is sensitive" || bad "sign-in flow missed"
[ "$(g '{"id":"c","result":"tidy copy; never touch live-assistant-runtime"}')" = 0 ] && ok "prohibition is not sensitive" || bad "prohibition flagged"
[ "$(g '{"id":"d","result":"update live-assistant-runtime config"}')" = 1 ] && ok "protected runtime is sensitive" || bad "protected runtime missed"
[ "$(g '{"id":"h","sensitive":true}')" = 1 ] && ok "explicit flag is sensitive" || bad "explicit flag missed"
[ "$(g 'not json')" = 1 ] && ok "unreadable item fails closed" || bad "unreadable item not closed"
p(){ printf "$1" | $G paths >/dev/null; echo $?; }
[ "$(p 'src/auth/login.ts\n')" = 1 ] && ok "auth path sensitive" || bad "auth path missed"
[ "$(p 'tests/auth.test.ts\n')" = 0 ] && ok "auth test path ordinary" || bad "auth test flagged"
[ "$(p '.github/workflows/ci.yml\n')" = 1 ] && ok "workflow path sensitive" || bad "workflow missed"
[ "$(p '')" = 1 ] && ok "no paths fails closed" || bad "empty paths not closed"

echo "== quota-pace"
Q=$BIN/quota-pace
check 0 env QUOTA_PACE_LEFT=40 $Q allow
check 1 env QUOTA_PACE_LEFT=4 $Q allow
check 0 env QUOTA_PACE_LEFT=5 $Q allow
check 2 env QUOTA_PACE_LEFT=bad $Q allow
check 2 env -u QUOTA_PACE_LEFT $Q allow

echo "== fail-first-check"
R=$SB/repo; mkdir -p $R/tests; cd $R
git init -q -b main; git config user.email dev@example.com; git config user.name dev
cat > calc.py <<'PY'
def add(a, b):
    return a - b
PY
git add .; git commit -qm base
git checkout -qb fix-good
sed -i 's/return a - b/return a + b/' calc.py
cat > tests/test_calc.py <<'PY'
import sys, os, unittest
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from calc import add
class T(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(2, 3), 5)
if __name__ == "__main__":
    unittest.main()
PY
git add .; git commit -qm "fix add"; GOOD=$(git rev-parse HEAD)
git checkout -q main; git checkout -qb fix-notest
sed -i 's/return a - b/return a + b/' calc.py; git commit -qam "fix without test"; NOTEST=$(git rev-parse HEAD)
git checkout -q main; git checkout -qb fix-weak; mkdir -p tests
cat > tests/test_calc.py <<'PY'
import unittest
class T(unittest.TestCase):
    def test_trivial(self):
        self.assertTrue(True)
if __name__ == "__main__":
    unittest.main()
PY
git add .; git commit -qm "test that passes anyway"; WEAK=$(git rev-parse HEAD)
FF=$BIN/fail-first-check
out=$($FF $R $GOOD fix); rc=$?; [[ $out == PASS* && $rc = 0 ]] && ok "fail-first proven: $out" || bad "good fix: $out rc=$rc"
out=$($FF $R $NOTEST fix); rc=$?; [[ $out == FIX* && $rc = 1 ]] && ok "fix without test refused" || bad "no-test fix: $out rc=$rc"
out=$($FF $R $WEAK fix); rc=$?; [[ $out == FIX* && $rc = 1 ]] && ok "test already passing on base refused" || bad "weak fix: $out rc=$rc"
out=$($FF $R $NOTEST feature); [[ $out == SKIP* ]] && ok "feature skipped" || bad "feature: $out"
git worktree list | grep -q ff- && bad "leftover worktrees" || ok "temporary worktrees cleaned"

echo "== review-gate and ship-gate"
BASE=$(git -C $R rev-parse main)
printf '#!/bin/sh\necho PASS\n' > $SB/pass.sh; printf '#!/bin/sh\nprintf "FIX\nEXPECTED: add works\nSAW: add(2,3) is -1\n"\n' > $SB/fix.sh
printf '#!/bin/sh\necho "I think it is fine"\n' > $SB/none.sh; chmod +x $SB/*.sh
RG=$BIN/review-gate.sh
check 2 env REVIEWER_CMD=$SB/pass.sh bash $RG $R $BASE $GOOD --builder model-a --reviewer model-a --kind fix
check 0 env REVIEWER_CMD=$SB/pass.sh bash $RG $R $BASE $GOOD --builder model-a --reviewer strong-reviewer --kind fix
check 0 env GH_REPO_SLUG= bash $BIN/ship-gate.sh $R 1 $GOOD --kind fix --dry-run
check 1 env REVIEWER_CMD=$SB/pass.sh bash $RG $R $BASE $NOTEST --builder model-a --reviewer strong-reviewer --kind fix
check 1 env GH_REPO_SLUG= bash $BIN/ship-gate.sh $R 2 $NOTEST --kind fix --dry-run
check 1 env REVIEWER_CMD=$SB/none.sh bash $RG $R $BASE $WEAK --builder model-a --reviewer strong-reviewer
check 2 bash $BIN/ship-gate.sh $R 3 abc123 --dry-run
git -C $R checkout -q main; git -C $R checkout -qb sens; mkdir -p $R/src/auth; echo x > $R/src/auth/login.ts; git -C $R add .; git -C $R commit -qm auth; SA=$(git -C $R rev-parse HEAD)
check 2 env REVIEWER_CMD=$SB/pass.sh bash $RG $R $BASE $SA --builder model-a --reviewer model-b
check 0 env REVIEWER_CMD=$SB/pass.sh bash $RG $R $BASE $SA --builder model-a --reviewer strong-reviewer
git -C $R checkout -q main; git -C $R checkout -qb rounds; echo y > $R/y.txt; git -C $R add .; git -C $R commit -qm y; SY=$(git -C $R rev-parse HEAD)
check 1 env REVIEWER_CMD=$SB/fix.sh bash $RG $R $BASE $SY --builder model-a --reviewer strong-reviewer --pr 9
check 3 env REVIEWER_CMD=$SB/fix.sh bash $RG $R $BASE $SY --builder model-a --reviewer strong-reviewer --pr 9
check 3 env REVIEWER_CMD=$SB/pass.sh bash $RG $R $BASE $SY --builder model-a --reviewer strong-reviewer --pr 9
$BIN/retry-feedback prompt review/9 | grep -q 'EXPECTED: add works' && ok "review FIX recorded EXPECTED/SAW" || bad "review feedback missing"

echo "== lane-runner"
H=$SB/home; mkdir -p $H/jobs/app-a $H/setup
cat > $H/jobs/app-a/items.json <<'J'
{"items":[
 {"id":"needs-login","kind":"fix","status":"todo","result":"fix the sign-in flow redirect","proof":"test"},
 {"id":"leased","kind":"fix","status":"todo","result":"tidy footer","proof":"screenshot"},
 {"id":"copy-typo","kind":"fix","status":"todo","result":"fix a typo in the footer","proof":"screenshot"},
 {"id":"no-proof","kind":"feature","status":"todo","result":"something"}
]}
J
mkdir -p $H/state/leases/app-a; echo '{"lane":"other","state":"held","until":"2099-01-01T00:00:00","why":"building","at":"2026-12-26T13:00:00"}' > $H/state/leases/app-a/leased.json
LR=$BIN/lane-runner.sh
out=$(ORCH_HOME=$H QUOTA_PACE_LEFT=50 bash $LR app-a --dry-run); echo "$out" | grep -q 'would build copy-typo' && ok "lane skips sensitive and leased items" || bad "lane pick: $out"
out=$(ORCH_HOME=$H QUOTA_PACE_LEFT=2 bash $LR app-a --dry-run; echo rc=$?); echo "$out" | grep -q rc=75 && ok "lane waits below quota reserve" || bad "quota: $out"
cat > $SB/builder.sh <<'B'
#!/bin/bash
# fake builder: fixes calc.py and adds the failing-first test, then commits
cd "$2"; sed -i 's/return a - b/return a + b/' calc.py
mkdir -p tests; cat > tests/test_calc.py <<'PY'
import sys, os, unittest
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from calc import add
class T(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(2, 3), 5)
if __name__ == "__main__":
    unittest.main()
PY
git add .; git -c user.email=dev@example.com -c user.name=dev commit -qm "fix add"
B
chmod +x $SB/builder.sh
printf '#!/bin/sh\necho nothing done\n' > $SB/lazy.sh; chmod +x $SB/lazy.sh
C=$SB/clone-src; git clone -q --bare $R $SB/origin.git; git clone -q $SB/origin.git $C 2>/dev/null; git -C $C checkout -q main
ORCH_HOME=$H QUOTA_PACE_LEFT=50 ORCH_REPO=$C BUILDER_CMD=$SB/builder.sh BUILDER_MODEL=model-a bash $LR app-a >/dev/null 2>&1; rc=$?
[ $rc = 0 ] && [ -f $H/jobs/app-a/lane/built-copy-typo.json ] && ok "lane built and recorded copy-typo" || bad "lane build rc=$rc"
grep -q 'Waiting for review' $H/state/leases/app-a/copy-typo.json 2>/dev/null && ok "built item lease kept for review" || bad "review lease missing"
BS=$(python3 -c "import json;print(json.load(open('$H/jobs/app-a/lane/built-copy-typo.json'))['sha'])" 2>/dev/null)
BB=$(git -C $C rev-parse origin/main)
[ -n "$BS" ] && check 0 env REVIEWER_CMD=$SB/pass.sh ORCH_STATE=$H/state bash $RG $H/worktrees/builder-app-a $BB $BS --builder model-a --reviewer strong-reviewer --kind fix
# failing builder twice with the same output
python3 - $H/jobs/app-a/items.json <<'PY'
import json,sys
p=sys.argv[1]; d=json.load(open(p))
for i in d["items"]:
    if i["id"]=="copy-typo": i["status"]="done"
d["items"].append({"id":"lazy-item","kind":"fix","status":"todo","result":"fix heading spacing","proof":"screenshot"})
json.dump(d,open(p,"w"))
PY
for n in 1 2; do ORCH_HOME=$H QUOTA_PACE_LEFT=50 ORCH_REPO=$C BUILDER_CMD=$SB/lazy.sh bash $LR app-a >/dev/null 2>&1; done
grep -q 'lazy-item' $H/jobs/app-a/lane/give-up 2>/dev/null && ok "two failed attempts leave the item for the strong model" || bad "give-up missing"
grep -q 'repeat SAW' $H/jobs/app-a/lane/lane.log && ok "repeat SAW logged" || bad "repeat SAW not logged"
[ ! -e $H/state/leases/app-a/lazy-item.json ] && ok "failed item lease freed" || bad "failed lease kept"

echo "== lane-watchdog"
W=$SB/watch; mkdir -p $W/setup $W/state/leases/app-a $W/lanes/builder-a $W/jobs/app-a
cat > $W/setup/lanes.json <<'J'
{"lanes":{"builder-a":{"log":"lanes/builder-a/lane.log"},"builder-b":{"log":"lanes/builder-b/lane.log"}},
 "projects":{"app-a":{"items":"jobs/app-a/items.json","lanes":["builder-a","builder-b"]}}}
J
echo '{"items":[]}' > $W/jobs/app-a/items.json
lease(){ echo "{\"lane\":\"$2\",\"state\":\"held\",\"until\":\"$3\",\"why\":\"$4\",\"at\":\"$5\"}" > $W/state/leases/app-a/$1.json; }
lease dead-build builder-a 2026-12-26T15:30:00 "working on it" 2026-12-26T13:00:00
lease live-build builder-b 2026-12-26T15:30:00 "building" 2026-12-26T13:00:00
lease waiting builder-a 2026-12-28T11:00:00 "Built by model-a. Waiting for review" 2026-12-26T11:00:00
lease fresh builder-a 2026-12-26T15:20:00 "building" 2026-12-26T13:50:00
for n in 1 2; do echo "2026-12-26 13:0$n:00 loop-item: no commit from builder" >> $W/lanes/builder-a/lane.log; done
runw(){ ORCH_HOME=$W WATCHDOG_RUNNING=builder-b WATCHDOG_NOW=2026-12-26T14:00:00 python3 $BIN/lane-watchdog "$@"; }
runw --dry-run > $SB/dry.json
[ -e $W/state/leases/app-a/dead-build.json ] && ok "dry-run freed nothing" || bad "dry-run freed a lease"
runw > $SB/w.json
has(){ python3 -c "import json,sys; d=json.load(open('$SB/w.json')); sys.exit(0 if any(a['kind']=='$1' and '$2' in a['where']+' '+a['message'] for a in d['alerts']) else 1)"; }
[ ! -e $W/state/leases/app-a/dead-build.json ] && ls $W/state/leases-freed | grep -q dead-build && ok "dead building lease freed and kept" || bad "dead lease not freed"
[ -e $W/state/leases/app-a/live-build.json ] && ok "lease of a running lane kept" || bad "live lease freed"
[ -e $W/state/leases/app-a/waiting.json ] && ok "waiting-for-review lease kept" || bad "review lease freed"
[ -e $W/state/leases/app-a/fresh.json ] && ok "fresh building lease kept" || bad "fresh lease freed"
has repeat-loop loop-item && ok "repeat loop detected" || bad "repeat loop missed"
has service-down builder-a && ok "stopped lane detected" || bad "stopped lane missed"
[ -f $W/setup/HEALTH.md ] && ok "HEALTH.md written" || bad "HEALTH.md missing"

echo; echo "sandbox: $pass passed, $fail failed"
[ $fail = 0 ]
