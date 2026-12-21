import { randomBytes, randomUUID } from 'node:crypto';
import { formatOutboundProse } from './outbound-prose.js';
import {
  captureMessagingOutboundAuthorizationFence,
  validateMessagingOutboundAuthorizationFence,
  type MessagingOutboundAuthorizationFence,
} from './messaging-outbound-pause.js';
import type { BlueBubblesConfig } from './types.js';
import { isRegisteredTelegramFrontDoorJid } from './trusted-owner-review-surface.js';

export const ANDREA_TEXT_SIGNATURE = "Andrea, Jeff's personal assistant";
export const GROUP_SEND_TTL_MS = 15 * 60 * 1000;
const MAX_TEXT_BYTES = 3000;
const MAX_PENDING_PER_OWNER = 20;
const GROUP_GUID = /^(iMessage|SMS|RCS);\+;[^;\s/\\]+$/;
const APPROVAL_ID = /^txt-[0-9a-f]{32}$/;
const LOOPBACK =
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/?$/;
const DEFINITE_REJECTION = new Set([
  400, 401, 403, 404, 405, 413, 415, 422, 429,
]);

export type GroupService = 'iMessage' | 'SMS' | 'RCS';

export interface NamedGroupChat {
  guid: string;
  displayName: string;
  service: GroupService;
  lastActiveAt: number;
}

export interface GroupSendConfig {
  enabled: boolean;
  baseUrl: string | null;
  password: string | null;
  chatScope: string;
  allowedChatGuids: readonly string[];
  sendEnabled: boolean;
}

export interface StoredGroupApproval {
  id: string;
  owner: string;
  title: string;
  chatGuid: string;
  text: string;
  tempGuid: string;
  fence: MessagingOutboundAuthorizationFence;
  issuedAt: number;
  expiresAt: number;
  consumed: boolean;
}

export interface GroupSendStore {
  save(row: StoredGroupApproval): void;
  read(id: string): StoredGroupApproval | undefined;
  take(id: string): boolean;
  pendingCount(owner: string, now: number): number;
}

export interface GroupSendTransport {
  listGroups(): Promise<NamedGroupChat[]>;
  sendOnce(input: {
    chatGuid: string;
    text: string;
    tempGuid: string;
  }): Promise<
    | { accepted: true; guid: string }
    | { accepted: false; status: number | null; uncertain: boolean }
  >;
  messageInLog(input: {
    chatGuid: string;
    guid: string;
    text: string;
  }): Promise<boolean>;
}

export interface GroupSendFailure {
  outcome: 'rejected' | 'unverified';
  service: GroupService | null;
  status: number | null;
}

export type GroupSendOutcome =
  | {
      kind: 'prepared';
      approvalId: string;
      expiresAt: number;
      text: string;
      service: GroupService;
      title: string;
    }
  | { kind: 'verified'; guid: string }
  | { kind: 'unverified' }
  | { kind: 'rejected' }
  | { kind: 'expired' }
  | { kind: 'edited' }
  | { kind: 'used' }
  | { kind: 'unknown' }
  | { kind: 'missing' }
  | { kind: 'ambiguous' }
  | { kind: 'not_allowlisted' }
  | { kind: 'unavailable' }
  | { kind: 'stale' }
  | { kind: 'busy' };

export function canonicalDisplayName(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function sameDisplayName(left: string, right: string): boolean {
  const a = canonicalDisplayName(left);
  const b = canonicalDisplayName(right);
  return a.length > 0 && a.toLocaleLowerCase() === b.toLocaleLowerCase();
}

export function blueBubblesActivityMs(value: unknown): number {
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value > 1e16) {
    return Math.round(value / 1e6) + Date.UTC(2001, 0, 1);
  }
  return value > 10_000_000_000 ? value : value * 1000;
}

export function selectActiveGroupChat(
  chats: readonly NamedGroupChat[],
  title: string,
):
  | { status: 'one'; chat: NamedGroupChat }
  | { status: 'none' }
  | { status: 'tie' } {
  const wanted = canonicalDisplayName(title);
  if (!wanted || wanted.length > 256) return { status: 'none' };
  const matches = chats.filter(
    (chat) =>
      GROUP_GUID.test(chat.guid) &&
      chat.service &&
      sameDisplayName(chat.displayName, wanted),
  );
  if (matches.length === 0) return { status: 'none' };
  if (matches.length === 1) return { status: 'one', chat: matches[0]! };
  const newest = matches.reduce(
    (best, chat) => (chat.lastActiveAt > best ? chat.lastActiveAt : best),
    0,
  );
  const leaders = matches.filter((chat) => chat.lastActiveAt === newest);
  if (leaders.length !== 1) return { status: 'tie' };
  return { status: 'one', chat: leaders[0]! };
}

export function composeGroupText(body: string, asMe: boolean): string | null {
  const text = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (
    !text ||
    text !== text.trim() ||
    text.includes('\0') ||
    Buffer.byteLength(text) > MAX_TEXT_BYTES
  ) {
    return null;
  }
  if (asMe) {
    return text.includes(ANDREA_TEXT_SIGNATURE) ? null : text;
  }
  const unsigned = text.replace(
    /(?:\n(?:[–—] )?Andrea, Jeff's personal assistant)+$/,
    '',
  );
  const prose = formatOutboundProse(unsigned);
  const signed =
    /^(?:Andrea:|(?:Hi[,!]?\s+)?(?:I'm|I’m|This is) Andrea\b|Andrea here\b)/i.test(
      prose,
    )
      ? prose
      : `${prose}\n${ANDREA_TEXT_SIGNATURE}`;
  return Buffer.byteLength(signed) <= MAX_TEXT_BYTES ? signed : null;
}

export function parseGroupTextRequest(
  raw: string,
): { title: string; body: string; asMe: boolean } | null {
  const text = raw.trim().replace(/^@andrea\b[:,]?\s+/i, '');
  const asMe = text.match(/^text group\s+(.+?)\s+as me:\s*([\s\S]+)$/i);
  if (asMe) {
    const title = canonicalDisplayName(asMe[1] ?? '');
    const body = (asMe[2] ?? '').trim();
    return title && body ? { title, body, asMe: true } : null;
  }
  const plain = text.match(/^text group\s+(.+?):\s*([\s\S]+)$/i);
  if (!plain) return null;
  const title = canonicalDisplayName(plain[1] ?? '');
  const body = (plain[2] ?? '').trim();
  return title && body ? { title, body, asMe: false } : null;
}

export function parseGroupSendReply(raw: string): string | null {
  const text = raw.trim().replace(/^@andrea\b[:,]?\s+/i, '');
  const match = text.match(/^send\s+(txt-[0-9a-f]{32})\.?$/i);
  if (!match?.[1]) return null;
  return `txt-${match[1].slice(4).toLowerCase()}`;
}

export function createGroupSendStore(): GroupSendStore {
  const rows = new Map<string, StoredGroupApproval>();
  return {
    save(row) {
      rows.set(row.id, row);
    },
    read(id) {
      return rows.get(id);
    },
    take(id) {
      const row = rows.get(id);
      if (!row || row.consumed) return false;
      row.consumed = true;
      return true;
    },
    pendingCount(owner, now) {
      let count = 0;
      for (const row of rows.values()) {
        if (!row.consumed && row.owner === owner && row.expiresAt > now) {
          count += 1;
        }
      }
      return count;
    },
  };
}

const processStore = createGroupSendStore();

export function getGroupSendStore(): GroupSendStore {
  return processStore;
}

export function groupSendUnavailable(config: GroupSendConfig): boolean {
  return !(
    config.enabled &&
    config.sendEnabled &&
    config.chatScope === 'allowlist' &&
    !!config.password &&
    !!config.baseUrl &&
    LOOPBACK.test(config.baseUrl)
  );
}

function allowlisted(config: GroupSendConfig, guid: string): boolean {
  return config.allowedChatGuids.includes(guid);
}

export function formatGroupSendReply(outcome: GroupSendOutcome): string {
  switch (outcome.kind) {
    case 'prepared':
      return [
        `Andrea: I can text "${outcome.title}" (${outcome.service}, the most recently active match). I have not sent it.`,
        '',
        outcome.text,
        '',
        `From your phone, reply: send ${outcome.approvalId}`,
        'That approval works once and expires in 15 minutes. Different wording needs a new approval.',
      ].join('\n');
    case 'verified':
      return `Andrea: Sent. Message guid: ${outcome.guid}`;
    case 'unverified':
      return 'Andrea: I sent once and could not find that text in the chat yet. I did not send it again. Check the thread before preparing another text.';
    case 'rejected':
      return 'Andrea: Messages refused that text before it went out. I did not try again. That approval is used.';
    case 'expired':
      return 'Andrea: That approval expired. I did not send it.';
    case 'edited':
      return 'Andrea: That wording does not match the approval. I did not send it. Prepare the new wording again.';
    case 'used':
      return 'Andrea: That approval was already used. I did not send it again.';
    case 'unknown':
      return 'Andrea: I do not have that approval. I did not send anything.';
    case 'missing':
      return 'Andrea: I could not find a group with that exact display name. I did not send anything.';
    case 'ambiguous':
      return 'Andrea: More than one group with that exact name is equally recent. I did not pick one or send anything.';
    case 'not_allowlisted':
      return 'Andrea: That group is not on the BlueBubbles allowlist. I did not send anything.';
    case 'stale':
      return 'Andrea: The most recently active group with that name changed after approval. I did not send it. That approval is used.';
    case 'busy':
      return 'Andrea: There are too many open text approvals. I did not send anything.';
    case 'unavailable':
      return 'Andrea: Group send is not available from here. I did not send anything.';
  }
}

export async function prepareGroupSend(input: {
  owner: string;
  title: string;
  body: string;
  asMe: boolean;
  config: GroupSendConfig;
  store: GroupSendStore;
  transport: GroupSendTransport;
  now: number;
}): Promise<GroupSendOutcome> {
  if (!/^[1-9]\d{0,15}$/.test(input.owner)) return { kind: 'unavailable' };
  if (groupSendUnavailable(input.config)) return { kind: 'unavailable' };
  if (
    input.store.pendingCount(input.owner, input.now) >= MAX_PENDING_PER_OWNER
  ) {
    return { kind: 'busy' };
  }
  if (
    !Number.isSafeInteger(input.now) ||
    !Number.isFinite(new Date(input.now).getTime())
  )
    return { kind: 'unavailable' };
  const fence = captureMessagingOutboundAuthorizationFence(
    new Date(input.now).toISOString(),
  );
  if (!validateMessagingOutboundAuthorizationFence(fence).ok)
    return { kind: 'unavailable' };
  const text = composeGroupText(input.body, input.asMe);
  if (!text) return { kind: 'unavailable' };
  let chats: NamedGroupChat[];
  try {
    chats = await input.transport.listGroups();
  } catch {
    return { kind: 'unavailable' };
  }
  const selected = selectActiveGroupChat(chats, input.title);
  if (selected.status === 'none') return { kind: 'missing' };
  if (selected.status === 'tie') return { kind: 'ambiguous' };
  if (!allowlisted(input.config, selected.chat.guid)) {
    return { kind: 'not_allowlisted' };
  }
  if (!validateMessagingOutboundAuthorizationFence(fence).ok)
    return { kind: 'unavailable' };
  const row: StoredGroupApproval = {
    id: `txt-${randomBytes(16).toString('hex')}`,
    owner: input.owner,
    title: selected.chat.displayName,
    chatGuid: selected.chat.guid,
    text,
    tempGuid: randomUUID(),
    fence,
    issuedAt: input.now,
    expiresAt: input.now + GROUP_SEND_TTL_MS,
    consumed: false,
  };
  input.store.save(row);
  return {
    kind: 'prepared',
    approvalId: row.id,
    expiresAt: row.expiresAt,
    text: row.text,
    service: selected.chat.service,
    title: row.title,
  };
}

export async function deliverGroupSend(input: {
  owner: string;
  approvalId: string;
  text: string;
  config: GroupSendConfig;
  store: GroupSendStore;
  transport: GroupSendTransport;
  now: number;
  beforeSend?: () => void;
  report?: (failure: GroupSendFailure) => Promise<void>;
}): Promise<GroupSendOutcome> {
  const startedAt = Date.now();
  if (!APPROVAL_ID.test(input.approvalId)) return { kind: 'unknown' };
  const row = input.store.read(input.approvalId);
  if (!row || row.owner !== input.owner) return { kind: 'unknown' };
  if (row.consumed) return { kind: 'used' };
  if (
    !Number.isSafeInteger(input.now) ||
    input.now < row.issuedAt ||
    input.now >= row.expiresAt
  )
    return { kind: 'expired' };
  if (!validateMessagingOutboundAuthorizationFence(row.fence).ok)
    return { kind: 'unavailable' };
  if (input.text !== row.text) return { kind: 'edited' };
  if (groupSendUnavailable(input.config)) return { kind: 'unavailable' };

  let chats: NamedGroupChat[];
  try {
    chats = await input.transport.listGroups();
  } catch {
    return { kind: 'unavailable' };
  }
  const selected = selectActiveGroupChat(chats, row.title);
  if (selected.status !== 'one' || selected.chat.guid !== row.chatGuid) {
    input.store.take(row.id);
    return { kind: 'stale' };
  }
  if (!allowlisted(input.config, row.chatGuid)) {
    return { kind: 'not_allowlisted' };
  }
  if (!input.store.take(row.id)) return { kind: 'used' };

  // Group resolution awaited I/O. Recheck expiry and the generation before
  // reporting a commitment, even if the owner has already resumed.
  const elapsed = Date.now() - startedAt;
  if (elapsed < 0 || input.now + elapsed >= row.expiresAt)
    return { kind: 'expired' };
  if (!validateMessagingOutboundAuthorizationFence(row.fence).ok)
    return { kind: 'unavailable' };
  input.beforeSend?.();
  // The callback can synchronously change pause state.
  if (!validateMessagingOutboundAuthorizationFence(row.fence).ok)
    return { kind: 'unavailable' };
  let sent:
    | { accepted: true; guid: string }
    | { accepted: false; status: number | null; uncertain: boolean };
  try {
    sent = await input.transport.sendOnce({
      chatGuid: row.chatGuid,
      text: row.text,
      tempGuid: row.tempGuid,
    });
  } catch {
    await input.report?.({
      outcome: 'unverified',
      service: selected.chat.service,
      status: null,
    });
    return { kind: 'unverified' };
  }
  if (!sent.accepted) {
    await input.report?.({
      outcome: sent.uncertain ? 'unverified' : 'rejected',
      service: selected.chat.service,
      status: sent.status,
    });
    return { kind: sent.uncertain ? 'unverified' : 'rejected' };
  }
  let visible = false;
  try {
    visible = await input.transport.messageInLog({
      chatGuid: row.chatGuid,
      guid: sent.guid,
      text: row.text,
    });
  } catch {
    visible = false;
  }
  if (!visible) {
    await input.report?.({
      outcome: 'unverified',
      service: selected.chat.service,
      status: null,
    });
    return { kind: 'unverified' };
  }
  return { kind: 'verified', guid: sent.guid };
}

export async function runOwnerGroupSend(input: {
  chatJid: string;
  text: string;
  config: GroupSendConfig;
  store: GroupSendStore;
  now: number;
  transport?: GroupSendTransport;
  beforeSend?: () => void;
  report?: (failure: GroupSendFailure) => Promise<void>;
}): Promise<{ handled: false } | { handled: true; reply: string }> {
  const request = parseGroupTextRequest(input.text);
  const approvalId = parseGroupSendReply(input.text);
  if (!request && !approvalId) return { handled: false };
  if (!isRegisteredTelegramFrontDoorJid(input.chatJid))
    return { handled: false };
  if (input.chatJid !== `tg:${process.env.ANDREA_TEXT_OWNER ?? ''}`) {
    return {
      handled: true,
      reply: formatGroupSendReply({ kind: 'unavailable' }),
    };
  }
  const owner = input.chatJid.slice(3);
  const transport =
    input.transport ??
    (groupSendUnavailable(input.config)
      ? null
      : createBlueBubblesGroupTransport(input.config));
  if (!transport) {
    return {
      handled: true,
      reply: formatGroupSendReply({ kind: 'unavailable' }),
    };
  }
  const outcome = request
    ? await prepareGroupSend({
        owner,
        title: request.title,
        body: request.body,
        asMe: request.asMe,
        config: input.config,
        store: input.store,
        transport,
        now: input.now,
      })
    : await deliverGroupSend({
        owner,
        approvalId: approvalId!,
        text: input.store.read(approvalId!)?.text ?? '',
        config: input.config,
        store: input.store,
        transport,
        now: input.now,
        beforeSend: input.beforeSend,
        report: input.report ?? reportGroupSendFailure,
      });
  return { handled: true, reply: formatGroupSendReply(outcome) };
}

export async function bridgeGroupSend(
  data: Record<string, unknown>,
  config: GroupSendConfig,
  deps: {
    store: GroupSendStore;
    transport: GroupSendTransport;
    now: number;
    report?: (failure: GroupSendFailure) => Promise<void>;
  },
): Promise<GroupSendOutcome> {
  const owner = process.env.ANDREA_TEXT_OWNER ?? '';
  if (data.op === 'prepare_group_send') {
    if (typeof data.title !== 'string' || typeof data.text !== 'string') {
      return { kind: 'unavailable' };
    }
    if (data.asMe !== undefined && typeof data.asMe !== 'boolean') {
      return { kind: 'unavailable' };
    }
    return prepareGroupSend({
      owner,
      title: data.title,
      body: data.text,
      asMe: data.asMe === true,
      config,
      store: deps.store,
      transport: deps.transport,
      now: deps.now,
    });
  }
  if (data.op === 'send_group') {
    if (typeof data.approvalId !== 'string' || typeof data.text !== 'string') {
      return { kind: 'unknown' };
    }
    return deliverGroupSend({
      owner,
      approvalId: data.approvalId,
      text: data.text,
      config,
      store: deps.store,
      transport: deps.transport,
      now: deps.now,
      report: deps.report ?? reportGroupSendFailure,
    });
  }
  return { kind: 'unavailable' };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

export function namedGroupsFromPayload(payload: unknown): NamedGroupChat[] {
  const root = asRecord(payload);
  const rows = Array.isArray(root.data)
    ? root.data
    : Array.isArray(payload)
      ? payload
      : [];
  const chats: NamedGroupChat[] = [];
  for (const item of rows) {
    const chat = asRecord(item);
    const guid = firstString(chat.guid, chat.chatGuid);
    if (!guid || !GROUP_GUID.test(guid)) continue;
    const displayName = firstString(chat.displayName);
    if (!displayName || displayName.length > 256) continue;
    const service = guid.slice(0, guid.indexOf(';')) as GroupService;
    const last = asRecord(chat.lastMessage ?? chat.lastmessage);
    chats.push({
      guid,
      displayName,
      service,
      lastActiveAt: blueBubblesActivityMs(
        last.dateCreated ?? last.date ?? chat.lastMessageDate,
      ),
    });
  }
  return chats;
}

function authParams(password: string): URLSearchParams {
  const params = new URLSearchParams();
  params.set('guid', password);
  params.set('password', password);
  params.set('token', password);
  return params;
}

function sanitizedTransportError(error: unknown): Error {
  const timedOut = error instanceof Error && error.name === 'AbortError';
  // Provider failures can quote the request URL, which carries the password.
  // eslint-disable-next-line preserve-caught-error -- request URLs embed the password
  return new Error(
    timedOut
      ? 'Group send transport timed out.'
      : 'Group send transport is unavailable.',
  );
}

async function providerRequest(
  config: GroupSendConfig,
  path: string,
  init: RequestInit,
): Promise<{ status: number; payload: unknown }> {
  if (groupSendUnavailable(config) || !config.baseUrl || !config.password) {
    throw new Error('Group send transport is unavailable.');
  }
  const url = new URL(path, config.baseUrl);
  for (const [key, value] of authParams(config.password).entries()) {
    url.searchParams.set(key, value);
  }
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw sanitizedTransportError(error);
  }
  let text = '';
  try {
    text = await response.text();
  } catch (error) {
    throw sanitizedTransportError(error);
  }
  if (Buffer.byteLength(text) > 2 * 1024 * 1024) {
    throw new Error('Group send transport is unavailable.');
  }
  try {
    return { status: response.status, payload: JSON.parse(text) };
  } catch {
    return { status: response.status, payload: undefined };
  }
}

function receiptGuid(payload: unknown): string | null {
  const root = asRecord(payload);
  const data = asRecord(root.data);
  const message = asRecord(data.message ?? root.message);
  const guid = firstString(
    data.guid,
    data.messageGuid,
    message.guid,
    message.messageGuid,
    root.guid,
    root.messageGuid,
  );
  if (!guid || guid.length > 128 || /\s/.test(guid)) return null;
  return guid;
}

function queuedUncertainty(payload: unknown): boolean {
  const root = asRecord(payload);
  const data = asRecord(root.data);
  const blob = [root.error, root.message, data.error, data.message]
    .filter((item): item is string => typeof item === 'string')
    .join(' ');
  return /already (?:queued|being sent)|temp(?:orary)?\s*guid.*queued/i.test(
    blob,
  );
}

export function createBlueBubblesGroupTransport(
  config: GroupSendConfig,
): GroupSendTransport {
  return {
    async listGroups() {
      const { status, payload } = await providerRequest(
        config,
        '/api/v1/chat/query',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            limit: 1000,
            offset: 0,
            with: ['lastmessage'],
            sort: 'lastmessage',
          }),
        },
      );
      if (status < 200 || status >= 300) {
        throw new Error('Group send transport is unavailable.');
      }
      return namedGroupsFromPayload(payload);
    },
    async sendOnce(request) {
      let status = 0;
      let payload: unknown;
      try {
        ({ status, payload } = await providerRequest(
          config,
          '/api/v1/message/text',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chatGuid: request.chatGuid,
              message: request.text,
              tempGuid: request.tempGuid,
              method: 'private-api',
            }),
          },
        ));
      } catch {
        return { accepted: false, status: null, uncertain: true };
      }
      const guid = receiptGuid(payload);
      if (status >= 200 && status < 300 && guid) {
        return { accepted: true, guid };
      }
      const uncertain =
        !DEFINITE_REJECTION.has(status) ||
        Boolean(guid) ||
        queuedUncertainty(payload);
      return { accepted: false, status, uncertain };
    },
    async messageInLog(request) {
      const { status, payload } = await providerRequest(
        config,
        `/api/v1/chat/${encodeURIComponent(request.chatGuid)}/message?limit=30&sort=DESC&offset=0`,
        { method: 'GET' },
      );
      if (status < 200 || status >= 300) return false;
      const root = asRecord(payload);
      const rows = Array.isArray(root.data)
        ? root.data
        : Array.isArray(root.messages)
          ? root.messages
          : [];
      return rows.some((item) => {
        const row = asRecord(item);
        const guid = firstString(row.guid, row.messageGuid);
        const text =
          typeof row.text === 'string'
            ? row.text
            : typeof row.message === 'string'
              ? row.message
              : null;
        const fromMe = row.isFromMe === true || row.is_from_me === true;
        return fromMe && guid === request.guid && text === request.text;
      });
    },
  };
}

export function parseSentryDsn(
  dsn: string | undefined,
): { key: string; host: string; project: string } | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    const key = decodeURIComponent(url.username);
    const project = url.pathname.replace(/^\//, '');
    if (!key || !url.host || !/^\d+$/.test(project)) return null;
    return { key, host: url.host, project };
  } catch {
    return null;
  }
}

export async function reportGroupSendFailure(
  failure: GroupSendFailure,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const parsed = parseSentryDsn(env.SENTRY_DSN);
  if (!parsed) return;
  const eventId = randomBytes(16).toString('hex');
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
  });
  const item = JSON.stringify({ type: 'event' });
  const event = JSON.stringify({
    event_id: eventId,
    timestamp: new Date().toISOString(),
    platform: 'node',
    level: 'error',
    logger: 'andrea.group-send',
    message: { formatted: 'Andrea group send failed' },
    tags: {
      outcome: failure.outcome,
      service: failure.service ?? 'unknown',
      status: failure.status == null ? 'none' : String(failure.status),
    },
  });
  const body = `${header}\n${item}\n${event}`;
  try {
    await fetchImpl(`https://${parsed.host}/api/${parsed.project}/envelope/`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${parsed.key}, sentry_client=andrea-group-send/1.0`,
      },
      body,
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Failure reporting must not change the send result or retry the text.
  }
}

export function groupSendDepsFrom(
  config: BlueBubblesConfig,
  overrides?: {
    store?: GroupSendStore;
    transport?: GroupSendTransport;
    now?: number;
    report?: (failure: GroupSendFailure) => Promise<void>;
  },
): {
  store: GroupSendStore;
  transport: GroupSendTransport;
  now: number;
  report?: (failure: GroupSendFailure) => Promise<void>;
} {
  return {
    store: overrides?.store ?? getGroupSendStore(),
    transport: overrides?.transport ?? createBlueBubblesGroupTransport(config),
    now: overrides?.now ?? Date.now(),
    report: overrides?.report,
  };
}
