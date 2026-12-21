# Sending a group text

**Private read pilot.** The group workflow below does not apply to the self-thread pilot. Leave sending disabled and the approval key absent. Follow the [recovery checkpoint](ANDREA_PRIVATE_BRIDGE.md#restored-gateway-checkpoint) before resuming. Reading a summary never grants permission to send.

Andrea sends a group iMessage, SMS, or RCS text only after you approve that exact wording. Approval is a reply in your owner Telegram chat, or a signed call to the private bridge. It is not a dialog on a Mac. One approval sends once, lasts 15 minutes, and does not cover edited wording.

Ordinary one-to-one replies still use the AppleScript send path. This group path is the exception: after approval it asks the local BlueBubbles server to send with its Private API helper, then reads the chat log. It does not fall back to AppleScript, and it does not send a second time when the log does not show the text.

Andrea adds `Andrea, Jeff's personal assistant` on the last line unless the draft already introduces Andrea. Say `as me` to keep your own wording without a signature. Pausing Messages invalidates all pending approvals, even after you resume. Prepare a new draft to get a fresh approval.

## From your phone

In the registered owner Telegram chat, send:

```text
text group Example Group: Running late. Start without me.
```

Andrea replies with the exact text it would send, the service it picked, and an approval id. Nothing has been sent. Reply with only:

```text
send txt-your-approval-id
```

To send without the signature:

```text
text group Example Group as me: Running late. Start without me.
```

Then reply `send` plus the new approval id. A changed sentence needs a new `text group` message. Replying `send` to an old id still sends the old wording, until that approval expires or is used.

The same two messages work while you are on the Mac. You do not have to click a popup on the Mini or the MacBook.

## From the private bridge

The bridge in [ANDREA_PRIVATE_BRIDGE.md](ANDREA_PRIVATE_BRIDGE.md) accepts two more operations when sending is already enabled:

- `prepare_group_send` with `title`, `text`, and optional `asMe`
- `send_group` with `approvalId` and the exact `text` returned by prepare

The bridge still requires the signed request, the send opt-in, and a loopback BlueBubbles server. The group guid must be in both the BlueBubbles allowlist and `ANDREA_BRIDGE_CHATS`.

## Which chat it picks

Andrea loads groups from BlueBubbles and keeps the one whose display name matches in full. Capitalization and repeated spaces do not matter. A shorter or longer name does not match. Direct chats are not candidates. If SMS, RCS, and iMessage groups share that name, Andrea keeps the one with the newest last message. If two of those are equally recent, Andrea does not pick one and does not send.

The approval stores that guid. At send time Andrea looks again. If a different group with the same name is now the most recently active, Andrea does not switch threads.

## After you approve

Andrea posts one message. It then reads that group's recent messages. It returns a message guid only when an outgoing row has that guid and the exact approved text. If the row is missing, or Messages refuses the post before send, Andrea does not post again. Check the thread before you prepare another text. A refusal uses up the approval. A chat-list failure before the post does not.

Unused approvals live in the Andrea process. A restart drops them. Each one expires 15 minutes after it was prepared.

## When a send does not go out

- The reply says the approval expired, was already used, or the wording does not match. Prepare it again. Nothing new was posted for an expired or edited request.
- The reply says Andrea could not find the text in the chat. Look at the group before preparing another copy. The first post may still have arrived.
- The reply says Messages refused it. The Private API helper is the usual cause when it is not installed. Andrea will not show the AppleScript dialog instead. Install the helper on the Mini, then prepare a new approval.
- The reply says the name is missing or two groups are equally recent. Use the group's exact display name. If two threads tie, send a message in the one you want, or rename one, then prepare again.
- The reply says the group is not on the allowlist. Add that group's guid to the BlueBubbles allowlist, and to `ANDREA_BRIDGE_CHATS` when you use the bridge. Prepare again.
- The reply says group send is not available. BlueBubbles has to be enabled for send, limited to an allowlist, and reached at loopback on the same Mac as Andrea.

Optional failure reports use `SENTRY_DSN` in the Mac process environment. The report is the outcome, the service, and the HTTP status. It does not include the message text, the approval id, the chat guid, or the BlueBubbles password. Leave the variable unset to skip reporting.

## Install after review

Rebuild and restart Andrea on the Mini yourself. Do not copy auth files or environment files onto another machine. Enable the BlueBubbles Private API helper before relying on this path. Confirm one prepare and one `send` reply in the owner Telegram chat, then confirm the guid Andrea returns is the message in that group.
