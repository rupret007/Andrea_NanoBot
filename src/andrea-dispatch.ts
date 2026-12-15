import { consumeAndreaApproval } from './andrea-approval.js';
import {
  findAndreaChat,
  type BlueBubblesChannel,
} from './channels/bluebubbles.js';
import {
  createOrRefreshMessageActionFromDraft,
  executeExplicitlyAuthorizedMessageAction,
} from './message-actions.js';
import type { BlueBubblesConfig } from './types.js';

export async function dispatchAndreaApproval(
  config: BlueBubblesConfig,
  channel: Pick<BlueBubblesChannel, 'sendMessage'>,
  payload: string,
  proof: string,
) {
  const approval = consumeAndreaApproval(payload, proof);
  const item = approval.instruction;
  // Recheck directory and allowlist after review. Never redirect a stale card
  // to a similarly named thread or initiate a first-contact chat.
  const candidates = await findAndreaChat(config, item.title);
  const target = candidates.find(
    (c) => c.chatJid === item.chat && c.name === item.title,
  );
  if (!target) throw new Error('The selected thread changed.');
  const owner = 'tg:' + item.owner;
  const action = createOrRefreshMessageActionFromDraft({
    groupFolder: 'andrea-private',
    presentationChannel: 'telegram',
    presentationChatJid: owner,
    sourceType: 'manual_prompt',
    sourceKey: 'andrea:inbound:' + item.approval,
    draftProvenance: 'assistant_authored',
    draftText: item.text,
    forceApproval: true,
    targetChannelOverride: 'bluebubbles',
    targetOverride: {
      kind: 'external_thread',
      chatJid: item.chat,
      isGroup: target.isGroup,
    },
  });
  const result = await executeExplicitlyAuthorizedMessageAction(
    action.messageActionId,
    {
      groupFolder: 'andrea-private',
      channel: 'telegram',
      chatJid: owner,
      ownerAuthorizationAt: new Date(item.approvedAt * 1000).toISOString(),
      andreaApproval: approval,
      sendToTarget: async (surface, jid, text, options) => {
        if (
          surface !== 'bluebubbles' ||
          jid !== item.chat ||
          text !== item.text ||
          !options?.idempotencyKey
        )
          throw new Error('Approved text changed.');
        return channel.sendMessage(jid, text, options, approval);
      },
    },
  );
  // Return only a provider identifier. The caller must still read it back.
  if (result.action?.sendStatus !== 'sent' || !result.action.platformMessageId)
    return null;
  return result.action.platformMessageId;
}
