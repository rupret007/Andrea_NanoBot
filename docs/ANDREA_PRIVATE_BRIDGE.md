# Private iMessage bridge

This listener is off by default. It belongs to the Mac process. No endpoint is added to the model control server. Never publish it through a proxy or tunnel. Require a Tailscale ACL from bobserver to this Mini only on TCP 38741. Use a private service environment file outside the checkout with mode 0600. Keep keys out of model environments and shell history.

| Setting                                        | Purpose                                                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ANDREA_BRIDGE_ENABLED                          | Set to 1 only after approval for installation                                                                                                          |
| ANDREA_BRIDGE_BIND and ANDREA_BRIDGE_PEER      | Numeric Tailscale IPv4 of the Mini and bobserver respectively. The Mini address must belong to a utun or tailscale interface                           |
| ANDREA_BRIDGE_CHATS                            | Comma-separated iMessage GUIDs also present in the existing BlueBubbles allowlist. Start with Jeff's self-thread alone                                 |
| ANDREA_BRIDGE_KEY                              | Dedicated random 32 bytes encoded as lowercase hex, provisioned securely to both services                                                              |
| ANDREA_BRIDGE_SEND                             | Leave unset for reads. 1 enables the separate approval gate                                                                                            |
| ANDREA_TEXT_OWNER and ANDREA_TEXT_APPROVAL_KEY | Registered owner Telegram ID and a second independently generated 32-byte hex key. Only the trusted owner handler and Mac verifier may access this key |

## Check and rollback

Before an approved change, snapshot the current release and config locally. Rehearse restoring the previous release in isolation with sending disabled. Check the BlueBubbles loopback service and the existing pause controls. Enable reads first. Use the signed health operation from bobserver. Expect connected true and writeConfigured false. This checks channel and configuration only. Verify a self-thread lookup and history read separately. Confirm an unrelated peer cannot connect. Do not enable sending until Jeff approves the self-thread test.

On failure disable the listener, restart only the affected Mac bot and confirm the signed probe cannot connect. Restore the previous release and configuration from the local snapshot if needed. Preserve both SQLite ledgers and the audit chain across rollback. Never restore a pending approval or retry an uncertain send. Check Messages manually for the original text.

## Protocol

POST /v1/texts with application/json, fixed length up to 32 KiB. Send X-Andrea-Time (Unix seconds within 30 seconds), X-Andrea-Nonce (16 random bytes as lowercase hex) and X-Andrea-Mac. HMAC-SHA256 uses the hex key as UTF-8 text and returns lowercase hex. Join andrea/request/v1, POST, /v1/texts, time, nonce and exact UTF-8 body with LF, without a trailing LF. The success MAC joins andrea/response/v1, request MAC and exact response body. Discard any unsigned result. Never log headers, bodies or provider diagnostics.

Operations are health, find_chat with query, read_chat with chat, and send_text with payload and proof. The proof signs andrea/send/v1, LF and the complete serialized owner instruction with the separate approval key. A provider ID alone does not confirm delivery. Only an exact outgoing history match counts.
