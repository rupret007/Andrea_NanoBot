import { createHmac } from 'node:crypto';
import { reserveAndreaApproval } from './db.js';
import { secureEqual } from './secure-equal.js';
import { isRegisteredTelegramFrontDoorJid } from './trusted-owner-review-surface.js';
import type { MessageActionRecord, SendMessageOptions } from './types.js';

const signature = "– Andrea, Jeff's personal assistant";

interface Instruction {
  approval: string;
  owner: string;
  chat: string;
  title: string;
  text: string;
  expires: number;
  approvedAt: number;
  card: number;
  message: number;
  command: 'send';
  asMe: boolean;
}

// Only a consumed, signed request has an entry. Copying a grant, including
// through JSON or a tool argument, cannot authorize either dispatch step.
export interface AndreaApproval {
  readonly instruction: Readonly<Instruction>;
}
const grants = new WeakMap<
  AndreaApproval,
  { action?: string; until: number }
>();

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Private text approval refused.');
}

function positive(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

export function consumeAndreaApproval(
  payload: string,
  proof: string,
): AndreaApproval {
  const secret = process.env.ANDREA_TEXT_APPROVAL_KEY;
  check(
    secret &&
      secret.length >= 32 &&
      payload.length <= 16384 &&
      /^[0-9a-f]{64}$/.test(proof),
  );
  const expected = createHmac('sha256', secret)
    .update('andrea/send/v1\n')
    .update(payload)
    .digest('hex');
  check(secureEqual(expected, proof));
  const item: Instruction = JSON.parse(payload);
  const now = Date.now();
  check(
    item &&
      typeof item.owner === 'string' &&
      /^[1-9]\d{0,15}$/.test(item.owner) &&
      item.owner === process.env.ANDREA_TEXT_OWNER &&
      isRegisteredTelegramFrontDoorJid('tg:' + item.owner),
  );
  check(
    typeof item.approval === 'string' &&
      /^txt-[0-9a-f]{32}$/.test(item.approval) &&
      item.command === 'send' &&
      positive(item.card) &&
      positive(item.message) &&
      item.message > item.card,
  );
  check(
    typeof item.chat === 'string' &&
      /^bb:iMessage;[+-];[^;\s/\\]+$/.test(item.chat) &&
      typeof item.title === 'string' &&
      !!item.title.trim() &&
      !/[\r\n]/.test(item.title) &&
      typeof item.text === 'string' &&
      item.text.trim() === item.text &&
      item.text.length > 0 &&
      Buffer.byteLength(item.text) <= 3000 &&
      !item.text.includes('\r') &&
      !item.text.includes('\0') &&
      typeof item.asMe === 'boolean' &&
      (item.asMe
        ? !item.text.includes(signature)
        : item.text.endsWith('\n' + signature)),
  );
  check(
    positive(item.approvedAt) &&
      positive(item.expires) &&
      item.approvedAt >= item.expires - 900 &&
      item.approvedAt * 1000 <= now,
  );
  const until = Math.min(item.expires, item.approvedAt + 60) * 1000;
  check(now < until);
  check(
    reserveAndreaApproval(item.approval, item.owner, item.card, item.message),
  );
  const approval = Object.freeze({ instruction: Object.freeze(item) });
  grants.set(approval, { until });
  return approval;
}

export function bindAndreaAction(
  grant: AndreaApproval,
  action: MessageActionRecord,
  jid: string,
  target: string,
): boolean {
  const state = grants.get(grant);
  if (!state || state.action || Date.now() >= state.until) return false;
  const item = grant.instruction;
  if (
    action.sourceKey !== 'andrea:inbound:' + item.approval ||
    jid !== 'tg:' + item.owner ||
    action.presentationChatJid !== jid ||
    action.targetChannel !== 'bluebubbles' ||
    action.targetKind !== 'external_thread' ||
    action.sendStatus !== 'drafted' ||
    action.draftText !== item.text ||
    target !== item.chat
  )
    return false;
  state.action = action.messageActionId;
  return true;
}

export function takeAndreaDispatch(
  grant: AndreaApproval,
  jid: string,
  text: string,
  options?: SendMessageOptions,
): number {
  const state = grants.get(grant);
  grants.delete(grant);
  check(
    state?.action &&
      state.action === options?.idempotencyKey &&
      options.suppressSenderLabel === true &&
      !options.replyToMessageId &&
      !options.blueBubblesCreateChatAddress &&
      !options.threadId &&
      grant.instruction.chat === jid &&
      grant.instruction.text === text &&
      Date.now() < state.until &&
      isRegisteredTelegramFrontDoorJid('tg:' + grant.instruction.owner),
  );
  return state.until;
}
