# Private iMessage bridge

This listener is off by default. It belongs to the Mac process. No endpoint is added to the model control server. Never publish it through a proxy or tunnel. Require a Tailscale ACL from bobserver to this Mini only on TCP 38741. Use a private service environment file outside the checkout with mode 0600. Keep keys out of model environments and shell history.

| Setting                                        | Purpose                                                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ANDREA_BRIDGE_ENABLED                          | Set to 1 only after approval for installation                                                                                                          |
| ANDREA_BRIDGE_BIND and ANDREA_BRIDGE_PEER      | Numeric Tailscale IPv4 of the Mini and bobserver respectively. The Mini address must belong to a utun or tailscale interface                           |
| ANDREA_BRIDGE_CHATS                            | Comma-separated iMessage, SMS, or RCS GUIDs also present in the existing BlueBubbles allowlist. Start with Jeff's self-thread alone                    |
| ANDREA_BRIDGE_KEY                              | Dedicated random 32 bytes encoded as lowercase hex, provisioned securely to both services                                                              |
| ANDREA_BRIDGE_SEND                             | Leave unset for reads. 1 enables the separate approval gate                                                                                            |
| ANDREA_TEXT_OWNER and ANDREA_TEXT_APPROVAL_KEY | Registered owner Telegram ID and a second independently generated 32-byte hex key. Only the trusted owner handler and Mac verifier may access this key |

## Restored gateway checkpoint

On December 16, 2026 the Linux operator restored the previous Telegram gateway
before transferring the checkpoint. The Mac provider and receipt inbox were
running. The separate Mini pilot was unloaded and the private port was closed.
No completed pairing or scope receipt was observed. Recheck those facts locally.
The existence of installed helpers does not prove a successful live read.

- Leave the original services running. Do not pair against the expired window,
  repeat credential provisioning or delete pending key material.
- Inspect the protected Mini state through the trusted local operator path.
  Preserve any partial pair, audit trail, nonce ledger and receipt history.
  A missing public receipt alone cannot rule out a staged key.
- Wait for a verified Linux re-entry path that preserves both encrypted slots.
  The prior maintenance hold ended. Starting Mini pairing now could strand
  a partial pair. Never probe the one-shot pairing listener.
- Before activation require independent matching fingerprints for pairing
  and scope, exact self-thread binding, effective peer restrictions, a
  supervised read-only launch and separate live acceptance. Do not add
  a send credential to the pilot or start both bridge implementations.

See the [cross-host handoff](https://github.com/rupret007/Cursor-OpenClaw-Integration/blob/main/docs/ANDREA_RESTORED_GATEWAY.md)
for evidence, recovery limits and remaining work. The following instructions
describe subsequent authorized operation.

## Check and rollback

Before an approved change, snapshot the current release and config locally. Rehearse restoring the previous release in isolation with sending disabled. Check the BlueBubbles loopback service and the existing pause controls. Enable reads first. Use the signed health operation from bobserver. Expect connected true and writeConfigured false. This checks channel and configuration only. Verify a self-thread lookup and history read separately. Confirm an unrelated peer cannot connect. Do not enable sending until Jeff approves the self-thread test.

On failure disable the listener, restart only the affected Mac bot and confirm the signed probe cannot connect. Restore the previous release and configuration from the local snapshot if needed. Preserve both SQLite ledgers and the audit chain across rollback. Never restore a pending approval or retry an uncertain send. Check Messages manually for the original text.

## Protocol

POST /v1/texts with application/json, fixed length up to 32 KiB. Send X-Andrea-Time (Unix seconds within 30 seconds), X-Andrea-Nonce (16 random bytes as lowercase hex) and X-Andrea-Mac. HMAC-SHA256 uses the hex key as UTF-8 text and returns lowercase hex. Join andrea/request/v1, POST, /v1/texts, time, nonce and exact UTF-8 body with LF, without a trailing LF. The success MAC joins andrea/response/v1, request MAC and exact response body. Discard any unsigned result. Never log headers, bodies or provider diagnostics.

Operations are health, find_chat with query, read_chat with chat, and send_text with payload and proof. The proof signs andrea/send/v1, LF and the complete serialized owner instruction with the separate approval key. A provider ID alone does not confirm delivery. Only an exact outgoing history match counts.

`prepare_group_send` (`title`, `text`, optional `asMe`) and `send_group` (`approvalId`, exact `text`) are the phone-approved group path in [SENDING.md](SENDING.md). Both stay behind the same send opt-in. One approval sends once. A missing chat-log match does not send again.

## Separate self-thread pilot (requires explicit deployment approval)

Use the standalone entry point for first acceptance. Leave Andrea, the receipt
inbox and the existing SSH reader running unchanged. Never run the integrated
bridge and the pilot together. Review the exact built revision and Node 22
dependencies first. Verify the effective tailnet policy permits only the intended
bobserver identity to reach the Mini on TCP 38741, including a negative test
from another tailnet peer. Do not expose the port through Serve or Funnel.

Use a dedicated launch job with a clean environment, an owner-only 0700
working directory outside both checkouts and a regular 0600 .env there.
Keep the job disabled pending approval. Set ANDREA_BRIDGE_BIND to the Mini
tailnet IP, ANDREA_BRIDGE_PEER to bobserver, ANDREA_BRIDGE_CHATS to only
the existing canonical self GUID, ANDREA_BRIDGE_SEND=0, no ANDREA_TEXT_OWNER
or ANDREA_TEXT_APPROVAL_KEY. Provision a dedicated ANDREA_BRIDGE_KEY privately.
Only set ANDREA_BRIDGE_ENABLED=1 when approved. Never put values in a model
environment, launch arguments, logs or Git.

The standalone pilot now requires two Node 22 processes and an anonymous
Unix socketpair. The old single-process command must stay disabled. Run
`dist/andrea-read-pilot.js` with no arguments as a separate non-login UID
in the private directory above. Only this UID may access the signing file
and read-nonces.sqlite. Run `dist/andrea-owner-reader.js` as the existing
Andrea owner in a separate clean directory with the original configuration
directory as its only argument. It rechecks the canonical self thread and
provider allowlist per request. Never grant the signing UID access to
the original configuration or pass the bridge key to the reader.

A trusted supervisor is required before deployment. It must verify both
distinct non-root identities, use immutable reviewed executable and dependency
paths, drop supplementary groups and privileges before executing either
worker, and give each worker only its own connected socket endpoint on FD 3
in addition to sanitized standard streams. Duplicate from a descriptor above
3 to avoid retaining close-on-exec on the target. Close all supervisor
copies. Never accept a socket supplied by a user, model or network client.
The supervisor establishes peer identity. Node's descriptor check alone
cannot authenticate the other UID. This change does not install a supervisor.

The private link admits one operation at a time. It accepts only health,
exact direct self lookup and read, correlates each response, rejects unexpected
fields, and closes on timeout or framing loss. A supervisor must retire the
pair on failure, retain the nonce ledger and avoid automatic request replay.
On macOS after building, run `python3 scripts/check-andrea-link.py` with
Node 22 on PATH for a same-user, synthetic socketpair smoke test. This
does not verify production privileges, provider access or networking.

### Mac process supervisor (review only)

`scripts/andrea-mac-pair.c` is a separate macOS launcher. Nothing installs
or starts it automatically. Run `bash scripts/test-andrea-mac-pair.sh` as
an ordinary Mac user with the Command Line Tools. This compiles both builds,
checks that the production build refuses the ordinary user, and exercises
the fixture's environment, descriptor filtering across both execs, file
permissions, bidirectional probe and failed-worker cleanup. The test leaves
its private build directory under TMPDIR. Never install a PAIR_FIXTURE build.

Before authorizing the administrator probe, review and independently verify
the exact production source and binary. The expected layout is a root-owned
`/Library/AndreaPilot` with a root-owned executable `pair` (0755, never
setuid), a separate `release` tree and a 0700 `state` owned by the dedicated
non-login user and group `_andreapilot` (both numeric IDs 489). Check for
ID conflicts locally. The state directory must contain a zero-byte 0600
`empty-canary` owned by that user. The administrator supplies the verified
Andrea owner's numeric UID. Never derive it from model input.

The administrator-only `probe <owner-uid>` mode does not load Node, parse
configuration, bind any port or send a message. Both children drop groups,
GID and UID. They check access to the original provider file by metadata
only. Only the owner should be able to read it. Only the signer should be
able to read the canary. The probe re-executes the same binary without
privileges, rechecks IDs, checks a deliberately excluded descriptor, and
exchanges one fixed byte each way over the inherited socket. Require exit
zero. Stop on any failure and preserve state. Never loosen permissions to
pass the probe.

Live operation requires separate authorization. Use only a reviewed system
launchd job with `run <owner-uid>`, no automatic restart and no inherited
secrets. The release must contain a verified Node 22 at `bin/node`, the
two compiled workers under `dist`, and their local dependencies. Package
regular files and directories only, omitting development tools and bin
links. The launcher rejects symlinks, hard-linked files, extended ACLs,
non-root ownership and group/world writes there. Independently verify
the manifest, parent paths, native libraries and loader search paths.
Mode checks do not verify signed provenance or external libraries.
Keep the operator probe and live launch decisions separate. If either
worker exits, the supervisor retires the sibling and exits without retry.

Expect no interruption to existing jobs. Require signed connected=true and
writeConfigured=false, then verify one exact self match, ordered history
(up to 30), rejection outside scope and existing service health. Record only
pass/fail and counts. On failure stop only the approved pilot job, disable
its activation, verify the port is closed and recheck Andrea, receipt inbox
and the existing reader. Retain the nonce ledger across stops and upgrades.
Never revert production databases, restore old approval state or retry sends.
