# orchestration/ — reference multi-LLM harness

Sanitized reference implementation of the build, review and ship harness described in
[docs/MULTI_LLM_ORCHESTRATION.md](../docs/MULTI_LLM_ORCHESTRATION.md). It is separate from the
Andrea runtime in `src/`: nothing here is imported by the assistant, and nothing here starts,
restarts or reconfigures a live service.

The scripts are templates. They call whatever builder and reviewer commands you configure, and by
default they publish nothing.

## Files

| File | Purpose |
| --- | --- |
| `bin/lane-runner.sh` | One builder lane: picks one ordinary item, leases it, builds it in its own worktree, records the build, and optionally pushes a branch and opens a draft pull request |
| `bin/review-gate.sh` | Cross-model review of one exact commit. Refuses self-review, requires a strong reviewer for sensitive changes, records PASS/FIX, blocks after two FIX rounds or a repeated SAW |
| `bin/ship-gate.sh` | Deterministic merge gate: pinned full SHA, recorded PASS by a different model, strong reviewer for sensitive changes, green checks, fail-first proof for bug fixes |
| `bin/retry-feedback` | Structured `EXPECTED / SAW / FENCE / DEAD ENDS` notes for the next attempt, with repeated-failure detection |
| `bin/fail-first-check` | For bug fixes: a changed unit test must fail on the merge base and pass on the head |
| `bin/sensitive-guard` | Classifies an item or a set of changed paths as ordinary or sensitive, and fails closed |
| `bin/quota-pace` | Quota reserve check. Below the reserve or unreadable means the lane waits |
| `bin/lane-watchdog` | Zero-token health check: repeat loops, dead leases, stopped lanes, stuck items, blocked pull requests |
| `tests/run-sandbox.sh` | Offline sandbox tests with fake builders and reviewers. No model, no network |
| `examples/items.json` | Example work list |
| `examples/lanes.json` | Example watchdog configuration |

## Requirements

Bash, Python 3.9+, git and `flock` (util-linux). `gh` is needed only to publish or merge.

## Try it

```sh
bash orchestration/tests/run-sandbox.sh
```

Dry-run one lane against the example work list:

```sh
mkdir -p /tmp/orch-demo/jobs/app-a
cp orchestration/examples/items.json /tmp/orch-demo/jobs/app-a/items.json
ORCH_HOME=/tmp/orch-demo QUOTA_PACE_LEFT=50 bash orchestration/bin/lane-runner.sh app-a --dry-run
```

## Layout under `ORCH_HOME`

```
ORCH_HOME/
  jobs/PROJECT/items.json          work list
  jobs/PROJECT/lane/               lane log, plans, failures, give-up list, built-ITEM.json
  state/leases/PROJECT/ITEM.json   item leases
  state/leases-freed/              dead leases freed by the watchdog
  state/retry-feedback/KEY.jsonl   retry notes
  state/reviews/SHA.json           review records (written only by review-gate.sh)
  setup/lanes.json                 watchdog configuration
  setup/STOP, setup/*.off          off switches
  setup/HEALTH.md                  watchdog report
  worktrees/LANE/                  the lane's git worktree
```

## Environment

| Variable | Used by | Meaning |
| --- | --- | --- |
| `ORCH_HOME` | lane runner, watchdog | State root (default: current directory) |
| `ORCH_STATE` | retry feedback, review gate, ship gate | State directory (default: `.orch-state`) |
| `ORCH_REPO` | lane runner | Local clone of the target repository |
| `BUILDER_CMD` | lane runner | `BUILDER_CMD PLAN_FILE WORKTREE MINUTES` |
| `BUILDER_MODEL` | lane runner | Builder name recorded for the self-review check |
| `REVIEWER_CMD` | review gate | `REVIEWER_CMD PROMPT_FILE`, prints PASS or FIX first |
| `STRONG_REVIEWERS` | review and ship gates | Comma-separated reviewers allowed to pass sensitive changes |
| `PUBLISH=1`, `GH_REPO_SLUG` | lane runner | Push the branch and open a draft pull request in `example-org/app-a` |
| `QUOTA_PACE_LEFT`, `QUOTA_PACE_FILE`, `QUOTA_RESERVE_PERCENT` | quota pacing | Remaining weekly percent and the reserve (default 5) |
| `SENSITIVE_PROTECTED_NAMES` | sensitive guard | Comma-separated protected runtime names |
| `WATCHDOG_RUNNING`, `WATCHDOG_NOW` | watchdog | Test hooks for running lanes and the clock |

## Connecting real models

Set `BUILDER_CMD` and `REVIEWER_CMD` to small wrapper scripts that call your coding CLI in
non-interactive mode inside the given worktree, and unset API-key variables if you want the CLI to
use plan sign-in only. Keep pushing, pull request creation and merging in the wrapper scripts.
Give the reviewer a different model from the builder.

## Sanitization

Machine names, account names, hostnames, private project names and personal details from the
production harness are replaced with placeholders. Quota readings are supplied by environment or
file; no provider endpoint or key is included.
