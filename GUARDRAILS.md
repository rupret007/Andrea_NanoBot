# Permanent NanoBot guardrails

Keep each incident covered by a regression test. Add new rows without reusing IDs. Run `npm test` to check the registry and its tests.

| ID | Failure class | Incident | Guardrail | Test/CI location |
| --- | --- | --- | --- | --- |
| GR-NB-001 | Send authority | A review surface attempts to approve Bob’s draft | Require the registered owner and an explicit send command | src/send-authorization-fence.test.ts |
| GR-NB-002 | Send path drift | A transport change widens the send fence | Pin reviewed blobs and check the three permitted commands | src/send-path-blob-identity.test.ts |
| GR-NB-003 | Pause replay | A delayed callback arrives after resume | Retain the stop boundary and validate the immutable ingress time and generation | src/messaging-outbound-pause.test.ts |
| GR-NB-004 | Preflight | A write request has an ambiguous object | Require a clear target before acting | src/action-preflight.test.ts |
| GR-NB-005 | Deadline | A group approval reaches its 15 minute expiry | Reject expired cards before posting | src/andrea-group-send.test.ts |
| GR-NB-006 | Deadline inference | A commitment lacks a stated deadline | Leave missing deadlines unspecified | src/messages-commitment-summary.test.ts |
| GR-NB-015 | Approval replay and outbound style | Generic agreement, a stop during lookup, or duplicated draft introductions | Require explicit confirmation and a current generation through dispatch. Clean prose before preview and preserve literal content | src/send-authorization-fence.test.ts, src/andrea-group-send.test.ts, src/formatting.test.ts, src/guardrails-registry.test.ts, src/index-send-guards.test.ts |
