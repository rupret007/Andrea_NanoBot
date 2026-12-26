# Multi-LLM Orchestration System

This document describes the multi-model build system that develops and maintains Andrea and
related projects: several coding models working in parallel lanes, a different model reviewing
every change, and deterministic scripts deciding what may merge. The reference implementation
lives in [`orchestration/`](../orchestration/README.md). It is a sanitized, self-contained
version of the harness that runs in production. Names of machines, accounts and projects are
replaced with generic placeholders such as `worker-host`, `account-a` and `example-org/app-a`.

## Where this fits

| Piece | What it is |
| --- | --- |
| **Andrea_NanoBot** (this repository) | The canonical Andrea assistant runtime: the Telegram-first orchestration shell, its channels, memory, approvals and safety rails. It is also the public home of this system blueprint. |
| **Cursor-OpenClaw-Integration** | The companion repository for the OpenClaw gateway integration, the "First Officer" helpers and the Andrea gateway rollout notes. Its root README marks parts of it as legacy. Current Andrea integration work is built there as reviewed draft pull requests. |
| **The live assistant** | The running Andrea service on its host. It is never edited by an automated lane. Wiring a change into the live gateway waits for the owner's approval. |
| **The orchestration harness** | The lane runners, review gate, merge gate and watchdog described here. They sit outside the application repositories and drive work across them. |

The harness does not run inside the Andrea runtime and does not change how Andrea answers.
It is the process that builds, reviews and ships changes to Andrea and the other projects.

## Principles

1. **One front door.** A coordinator plans the work, writes short briefs and reports once at the end. It does not write the code itself.
2. **One item per session.** Each work item says who it is for, what result must be true, and how that result will be proven. A session finishes one item, writes a short checkpoint, and ends, so the next session starts fresh from files.
3. **The builder never judges its own work.** A different model reviews the exact commit. The thing being judged cannot edit its judge: review and check records live outside the repositories and are written only by the tools.
4. **Deterministic steps stay in scripts.** Pushing a branch, opening a draft pull request, recording state and merging are done by wrapper scripts, not by model prompts. Models are told not to push.
5. **Fail closed.** An unfinished review, an unreadable quota reading, an unreadable item or a missing proof is never treated as a pass.
6. **Small, single-purpose changes.** Pull requests stay small. Bug fixes carry a test that fails before the fix and passes after it.
7. **Every mistake becomes a guardrail.** When a pipeline, handoff or setup bug is found, it is fixed in a tool or a check, and a dated note records what happened.

## Roles and models

| Role | Typical model | Does |
| --- | --- | --- |
| Planner and reviewer | A strong model (for example Claude) | Plans items, reviews every draft pull request, handles sensitive work |
| Builder lanes | Cost-efficient coding models (for example MiniMax) and other coding agents (for example Codex on separate accounts) | Build ordinary fixes, features and checks in their own worktrees, and repair their own pull requests after a FIX |
| Fallback reviewer | A coding agent that did not build the change | Reviews ordinary code only when the strong reviewer is out of usage. Never reviews its own branch, never sensitive changes |
| Second reviewer | Another strong model | Required second review for sensitive changes |
| Outside check | A separate checker | Uses the result where people use it, including at phone size, before an item is done |

Sensitive work means sign-in, credentials, private data, money, tenant separation, migrations,
deployments and the live assistant runtime. It is kept for the strong model and always needs the
strong model's review.

## Flow of one item

```mermaid
flowchart LR
  A[Work list items.json] --> B[Lane picks one ordinary item and takes a lease]
  B --> C[Builder works in its own worktree and commits early]
  C --> D{Commit made?}
  D -- no --> E[Record EXPECTED / SAW / FENCE / DEAD ENDS]
  E --> F{Same SAW twice or two failures?}
  F -- no --> C
  F -- yes --> G[Stop retries; leave item for the strong model]
  D -- yes --> H[Wrapper pushes branch and opens a DRAFT pull request]
  H --> I[Review gate: a different model reviews the exact commit]
  I -- FIX --> J[Back to the builder with retry feedback]
  J --> C
  I -- PASS --> K[Ship gate: pinned SHA, recorded PASS, green checks, fail-first for fixes]
  K --> L[Squash-merge pinned to the reviewed SHA]
  L --> M[Deploy and verify where people use it]
```

### 1. Work list and leases

Each project has an `items.json` work list. An item has an `id`, `kind` (`fix`, `feature`,
`check`), `status`, who it is for, the result and the proof. An item without a written result
and proof is not picked.

An item belongs to one lane through a **lease** file. Other lanes skip a leased item. A lease
expires by itself, so a crash cannot hold an item forever. A lane leaves its item on `todo`
while it builds, because a `doing` item makes the merge check demand that item's outside check.
When a build finishes, the lease stays, marked "Built by ... Waiting for review", until the
review and merge are recorded.

### 2. Builder lane

`orchestration/bin/lane-runner.sh` is one builder lane:

- checks the off switches and the quota reserve first;
- picks the first open, ordinary item that is not leased, not given up, and whose dependencies are done;
- asks `sensitive-guard` whether the item is sensitive, and skips it if so (or if the guard fails);
- creates or resets its own git worktree on a fresh branch from the default branch. Leftover
  uncommitted files from a timed-out run are kept in `git stash`, not deleted;
- writes a plan that tells the builder to commit early, run one focused test, and never merge,
  deploy, push, weaken a test, read secrets or send anything. The plan includes retry feedback
  from the previous attempt, if any;
- runs the builder command with a time limit;
- collects commits from the worktree the builder actually used;
- checks the changed paths with `sensitive-guard`, so a change that touches sensitive files is
  flagged even when the item text looked ordinary;
- records the build (`built-ITEM.json`: branch, SHA, builder, kind) and, only when `PUBLISH=1`,
  pushes the branch and opens a draft pull request.

A run with no commit is a failed attempt. After two failed attempts, or when two attempts fail
with the same SAW, the item is left for the strong model.

### 3. Structured retry feedback

`orchestration/bin/retry-feedback` stores what the next attempt needs to know:

```
RETRY FEEDBACK from the previous attempt. Use it. Do not repeat a dead end.
EXPECTED: the item result and proof
SAW: what actually happened
FENCE: the limit the next attempt must stay inside
DEAD ENDS: earlier failures, so they are not repeated
```

SAW is normalized before comparison (lowercase, collapsed whitespace, timestamps and commit-like
hex ids removed). If the last two attempts failed with the same SAW, the prompt adds
`REPEAT SAW` and the lane stops automatic retries of that path. The same record is written for a
failed build, a failed repair and a review FIX.

### 4. Cross-model review gate

`orchestration/bin/review-gate.sh` reviews one exact commit:

- refuses when the reviewer is the builder;
- refuses a sensitive change unless the reviewer is one of the strong reviewers;
- gives the reviewer the diff, the changed files, and any earlier retry feedback, and asks for
  `PASS` or `FIX` on the first line, with `EXPECTED:`, `SAW:` and `FENCE:` when it is FIX;
- treats a missing verdict as FIX, because an unfinished review is not a pass;
- for bug fixes, runs the fail-first check and turns a PASS into FIX when the proof is missing;
- writes the record `reviews/SHA.json` with the verdict, builder, reviewer and sensitivity;
- sends a FIX back to the builder. After two FIX rounds, or a second FIX with the same SAW, the
  change is blocked and left for the coordinator.

When the strong reviewer is out of usage, a fallback reviewer may pass ordinary code only. A
fallback PASS never replaces the strong reviewer's PASS on sensitive changes, and never counts
for a change built by the same account.

### 5. Fail-first proof for bug fixes

`orchestration/bin/fail-first-check REPO SHA fix` finds the unit tests changed by the pull
request, copies them onto the merge base, and runs them on both trees. It passes only when a
test **fails on the base and passes on the head**. No changed test, or a test that already passes
on the base, is FIX. A test that could not run as an assertion (missing dependency, timeout,
unsupported language) is UNPROVEN, and the gates treat UNPROVEN as FIX for a bug fix. Features,
checks, docs and copy changes are skipped.

### 6. Ship gate

`orchestration/bin/ship-gate.sh REPO PR FULL_SHA` merges only when all of these hold:

- the SHA is the full 40-character head of the pull request right now;
- a recorded review of exactly that SHA says PASS, by a reviewer other than the builder;
- a sensitive change was passed by a strong reviewer;
- the pull request checks are green;
- a bug fix passes the fail-first check.

The merge is a squash merge pinned to the reviewed SHA (`--match-head-commit`). No model session
waits on checks, merges or deployments. After a merge, the release is deployed and checked where
people use it. An item is done only after that check.

### 7. Sensitive guard

`orchestration/bin/sensitive-guard` decides whether an item or a change is sensitive.

- An explicit `"sensitive": true` flag is always sensitive.
- Naming a protected runtime (configured with `SENSITIVE_PROTECTED_NAMES`) is sensitive, unless
  the mention is a prohibition such as "never touch ...".
- Only high-precision phrases count, such as "sign-in flow", "api token", "database migration" or
  "deploy to production". Ordinary single words such as "deploy", "private" or "token" do not make
  an item sensitive by themselves, because that skipped ordinary work.
- Changed file paths are checked separately: auth, secrets, billing, payments, workflows,
  migrations, deploy and gateway paths are sensitive. Tests and docs are exempt, except workflows,
  migrations and secrets.
- Unreadable input or an empty path list is sensitive.

### 8. Quota pacing

`orchestration/bin/quota-pace` keeps a reserve of each provider's weekly quota (default 5%) for
the assistant and for work that must not stall. A lane starts only when the remaining quota is at
or above the reserve. An unreadable reading makes the lane wait instead of assuming there is
plenty left. Usage before and after each run is logged so pacing can be checked against evidence.

Provider errors are classified only from structured error events or from stderr on a failed exit,
never by searching raw model output. A session killed by our own runner or watchdog does not put
the model on cooldown.

### 9. Zero-token lane watchdog

`orchestration/bin/lane-watchdog` runs on a timer and uses no model. It never kills a process,
never merges and never edits the work list. It reports:

| Alert | Meaning |
| --- | --- |
| `repeat-loop` | The same item logged "no commit" or "repeat SAW" two or more times in 6 hours |
| `stale-lease` | A building lease older than 30 minutes whose lane is not running. Only these are freed, and they are kept in `leases-freed/` |
| `service-down` | A lane that should be running is not, and no off switch is set |
| `stuck-doing` | An item `doing` with no live lease, unchanged for 60 minutes, with no lane running |
| `stuck-check` | The same review or ship log line repeated five or more times in 60 minutes |
| `pr-blocked` | A pull request blocked by the review gate, for the coordinator |
| `quota-reset` | Optional reminder when weekly quota left drops to a set level and a one-time reset is available |

It writes `setup/health-alerts.json` and `setup/HEALTH.md`. `--dry-run` reports and frees nothing.

## Safety rules the harness enforces

- Never push to the default branch directly, never force-push, never use an admin merge bypass.
- Never change workflow files or borrow another login from a builder lane.
- Never loosen, skip or delete a test to make a change pass. The reviewer is shown every existing test the change touched.
- Never print, commit or send secrets or private data.
- Never send, post, schedule or spend without the owner's approval.
- Builders use only the included plan usage. Paid extras and API-key billing are not used.
- Off switches: a `STOP` file stops everything, and per-lane `.off` files stop one lane.

## Adopting it

See [`orchestration/README.md`](../orchestration/README.md) for the file layout, environment
variables and the sandbox test suite, which runs offline with fake builders and reviewers.
