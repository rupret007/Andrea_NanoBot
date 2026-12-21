import { setMessagingOutboundPaused } from './messaging-outbound-pause.js';
import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _closeDatabase, _initTestDatabase, setRegisteredGroup } from './db.js';
import { andreaSettings, answerAndrea } from './andrea-bridge.js';
import {
  ANDREA_TEXT_SIGNATURE,
  blueBubblesActivityMs,
  composeGroupText,
  createBlueBubblesGroupTransport,
  createGroupSendStore,
  deliverGroupSend,
  GROUP_SEND_TTL_MS,
  namedGroupsFromPayload,
  prepareGroupSend,
  reportGroupSendFailure,
  runOwnerGroupSend,
  selectActiveGroupChat,
  type GroupSendTransport,
  type NamedGroupChat,
} from './andrea-group-send.js';
import type { BlueBubblesConfig } from './types.js';

const owner = '123456789';
const signature = `\n${ANDREA_TEXT_SIGNATURE}`;
const config = {
  enabled: true,
  sendEnabled: true,
  chatScope: 'allowlist' as const,
  baseUrl: 'http://127.0.0.1:1234',
  password: 'fixture-password',
  allowedChatGuids: ['RCS;+;new', 'iMessage;+;old', 'SMS;+;older'],
};
const groups: NamedGroupChat[] = [
  {
    guid: 'iMessage;+;old',
    displayName: 'North Room',
    service: 'iMessage',
    lastActiveAt: 1_000,
  },
  {
    guid: 'SMS;+;older',
    displayName: 'North Room',
    service: 'SMS',
    lastActiveAt: 500,
  },
  {
    guid: 'RCS;+;new',
    displayName: 'North Room',
    service: 'RCS',
    lastActiveAt: 2_000,
  },
  {
    guid: 'iMessage;+;club',
    displayName: 'North Room club',
    service: 'iMessage',
    lastActiveAt: 9_000,
  },
  {
    guid: 'RCS;-;+15551212',
    displayName: 'North Room',
    service: 'RCS',
    lastActiveAt: 9_000,
  },
];

function transport(overrides?: Partial<GroupSendTransport>): {
  transport: GroupSendTransport;
  sendOnce: ReturnType<typeof vi.fn>;
  messageInLog: ReturnType<typeof vi.fn>;
  listGroups: ReturnType<typeof vi.fn>;
} {
  const listGroups = vi.fn(async () => groups);
  const sendOnce = vi.fn(async () => ({
    accepted: true as const,
    guid: 'GUID-123',
  }));
  const messageInLog = vi.fn(async () => true);
  return {
    listGroups,
    sendOnce,
    messageInLog,
    transport: { listGroups, sendOnce, messageInLog, ...overrides },
  };
}

beforeEach(() => {
  _initTestDatabase();
  vi.stubEnv('ANDREA_TEXT_OWNER', owner);
  setRegisteredGroup('tg:' + owner, {
    name: 'Owner main chat',
    folder: 'main',
    trigger: '@Andrea',
    added_at: new Date().toISOString(),
    isMain: true,
  });
});
afterEach(() => {
  _closeDatabase();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('group chat resolution', () => {
  it('prefers the most recently active exact group across SMS, RCS, and iMessage', () => {
    expect(selectActiveGroupChat(groups, 'North Room')).toEqual({
      status: 'one',
      chat: groups[2],
    });
    expect(selectActiveGroupChat(groups, 'north   room').status).toBe('one');
    expect(selectActiveGroupChat(groups, 'North').status).toBe('none');
    expect(selectActiveGroupChat(groups, 'North Room club').status).toBe('one');
    expect(
      selectActiveGroupChat(
        [
          { ...groups[0]!, lastActiveAt: 2_000 },
          { ...groups[2]!, lastActiveAt: 2_000 },
        ],
        'North Room',
      ).status,
    ).toBe('tie');
    expect(
      namedGroupsFromPayload({
        data: [
          {
            guid: 'RCS;+;new',
            displayName: 'North Room',
            lastMessage: { dateCreated: 2_000 },
          },
          {
            guid: 'iMessage;-;+15551212',
            displayName: 'North Room',
            lastMessage: { dateCreated: 9_000 },
          },
        ],
      }).map((chat) => chat.guid),
    ).toEqual(['RCS;+;new']);
    expect(blueBubblesActivityMs(2_000)).toBeLessThan(
      blueBubblesActivityMs(3_000),
    );
  });
});

describe('approved group send', () => {
  it.each(['yes', 'go ahead', 'looks good'])(
    'never accepts %s as a group command',
    async (text) => {
      const fake = transport();
      expect(
        await runOwnerGroupSend({
          chatJid: 'tg:' + owner,
          text,
          config,
          store: createGroupSendStore(),
          transport: fake.transport,
          now: 5000,
        }),
      ).toEqual({ handled: false });
      expect(fake.sendOnce).not.toHaveBeenCalled();
    },
  );

  it.each(['paused', 'resumed', 'during lookup'])(
    'revokes a card when %s even with a backdated stop',
    async (phase) => {
      const store = createGroupSendStore();
      const fake = transport();
      const common = { owner, config, store, transport: fake.transport };
      const draft = {
        ...common,
        title: 'North Room',
        body: 'Hello',
        asMe: false,
      };
      const card = await prepareGroupSend({ ...draft, now: 5000 });
      if (card.kind !== 'prepared') throw new Error(card.kind);
      const change = (paused: boolean) =>
        setMessagingOutboundPaused({
          paused,
          changedByChatJid: 'tg:' + owner,
          reason: 'test',
          now: new Date(paused ? 3000 : 4000),
        });
      if (phase === 'during lookup') {
        fake.listGroups.mockImplementationOnce(async () => {
          change(true);
          change(false);
          return groups;
        });
      } else {
        change(true);
        if (phase === 'resumed') change(false);
      }
      const deliver = (approvalId: string) =>
        deliverGroupSend({ ...common, approvalId, text: card.text, now: 7000 });
      expect((await deliver(card.approvalId)).kind).toBe('unavailable');
      expect(fake.sendOnce).not.toHaveBeenCalled();
      if (phase === 'paused') change(false);
      expect((await deliver(card.approvalId)).kind).not.toBe('verified');
      expect(fake.sendOnce).not.toHaveBeenCalled();
      const fresh = await prepareGroupSend({ ...draft, now: 6000 });
      if (fresh.kind !== 'prepared') throw new Error(fresh.kind);
      expect((await deliver(fresh.approvalId)).kind).toBe('verified');
      expect(fake.sendOnce).toHaveBeenCalledTimes(1);
    },
  );

  it('formats the draft once before approval and keeps literal content', () => {
    const body = 'Hello—ready – see https://example.org/a-b and `job-id`';
    const draft = composeGroupText(body, false);
    expect(draft).toBe(
      'Hello, ready, see https://example.org/a-b and `job-id`' + signature,
    );
    expect(draft).not.toMatch(/[—–]/);
    expect(composeGroupText(draft!, false)).toBe(draft);
    expect(composeGroupText("Andrea: I'm Andrea—hello", false)).toBe(
      "I'm Andrea, hello",
    );
    expect(composeGroupText(body, true)).toBe(body);
  });

  it('does not commit a card that expires while resolving the group', async () => {
    const fake = transport();
    const common = {
      owner,
      config,
      store: createGroupSendStore(),
      transport: fake.transport,
    };
    const card = await prepareGroupSend({
      ...common,
      title: 'North Room',
      body: 'Hello',
      asMe: false,
      now: 5000,
    });
    if (card.kind !== 'prepared') throw new Error(card.kind);
    const beforeSend = vi.fn();
    vi.useFakeTimers();
    try {
      fake.listGroups.mockImplementationOnce(async () => {
        vi.advanceTimersByTime(1000);
        return groups;
      });
      expect(
        await deliverGroupSend({
          ...common,
          approvalId: card.approvalId,
          text: card.text,
          now: card.expiresAt - 1000,
          beforeSend,
        }),
      ).toEqual({ kind: 'expired' });
      expect(beforeSend).not.toHaveBeenCalled();
      expect(fake.sendOnce).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not send without an approval', async () => {
    const fake = transport();
    const store = createGroupSendStore();
    const missing = await deliverGroupSend({
      owner,
      approvalId: 'txt-' + 'a'.repeat(32),
      text: 'Hello' + signature,
      config,
      store,
      transport: fake.transport,
      now: 1_000,
    });
    expect(missing.kind).toBe('unknown');
    expect(fake.sendOnce).not.toHaveBeenCalled();
    const reply = await runOwnerGroupSend({
      chatJid: 'tg:' + owner,
      text: 'send txt-' + 'b'.repeat(32),
      config,
      store,
      now: 1_000,
      transport: fake.transport,
    });
    expect(reply).toEqual({
      handled: true,
      reply: 'Andrea: I do not have that approval. I did not send anything.',
    });
    expect(fake.sendOnce).not.toHaveBeenCalled();
  });

  it('refuses an expired approval and does not post', async () => {
    const fake = transport();
    const store = createGroupSendStore();
    const prepared = await prepareGroupSend({
      owner,
      title: 'North Room',
      body: 'Hello',
      asMe: false,
      config,
      store,
      transport: fake.transport,
      now: 5_000,
    });
    expect(prepared.kind).toBe('prepared');
    if (prepared.kind !== 'prepared') return;
    const expired = await deliverGroupSend({
      owner,
      approvalId: prepared.approvalId,
      text: prepared.text,
      config,
      store,
      transport: fake.transport,
      now: 5_000 + GROUP_SEND_TTL_MS,
    });
    expect(expired.kind).toBe('expired');
    expect(fake.sendOnce).not.toHaveBeenCalled();
  });

  it('does not resend when the chat log does not show the text', async () => {
    const fake = transport();
    fake.messageInLog.mockResolvedValue(false);
    const store = createGroupSendStore();
    const reports: string[] = [];
    const prepared = await prepareGroupSend({
      owner,
      title: 'North Room',
      body: 'Hello',
      asMe: false,
      config,
      store,
      transport: fake.transport,
      now: 5_000,
    });
    if (prepared.kind !== 'prepared') throw new Error('expected approval');
    const first = await deliverGroupSend({
      owner,
      approvalId: prepared.approvalId,
      text: prepared.text,
      config,
      store,
      transport: fake.transport,
      now: 6_000,
      report: async (failure) => {
        reports.push(JSON.stringify(failure));
      },
    });
    const second = await deliverGroupSend({
      owner,
      approvalId: prepared.approvalId,
      text: prepared.text,
      config,
      store,
      transport: fake.transport,
      now: 7_000,
    });
    expect(first).toEqual({ kind: 'unverified' });
    expect(second.kind).toBe('used');
    expect(fake.sendOnce).toHaveBeenCalledTimes(1);
    expect(reports.join()).not.toContain('Hello');
    expect(reports.join()).not.toContain('fixture-password');
    expect(fake.sendOnce.mock.calls[0]?.[0]).toMatchObject({
      chatGuid: 'RCS;+;new',
      text: 'Hello' + signature,
    });
  });

  it('returns the guid only after the outgoing text is in the chat log', async () => {
    const fake = transport();
    const store = createGroupSendStore();
    const prepared = await prepareGroupSend({
      owner,
      title: 'North Room',
      body: 'Hello',
      asMe: false,
      config,
      store,
      transport: fake.transport,
      now: 5_000,
    });
    if (prepared.kind !== 'prepared') throw new Error('expected approval');
    expect(prepared.text.endsWith(signature)).toBe(true);
    const sent = await deliverGroupSend({
      owner,
      approvalId: prepared.approvalId,
      text: prepared.text,
      config,
      store,
      transport: fake.transport,
      now: 6_000,
    });
    expect(sent).toEqual({ kind: 'verified', guid: 'GUID-123' });
    expect(fake.sendOnce).toHaveBeenCalledTimes(1);
    expect(fake.messageInLog).toHaveBeenCalledWith({
      chatGuid: 'RCS;+;new',
      guid: 'GUID-123',
      text: prepared.text,
    });
  });

  it('requires a new approval for edited text and omits the signature when sending as me', async () => {
    expect(composeGroupText('Hello', true)).toBe('Hello');
    expect(
      composeGroupText('Hello\n' + ANDREA_TEXT_SIGNATURE, true),
    ).toBeNull();
    const fake = transport();
    const store = createGroupSendStore();
    const prepared = await prepareGroupSend({
      owner,
      title: 'North Room',
      body: 'Hello',
      asMe: true,
      config,
      store,
      transport: fake.transport,
      now: 5_000,
    });
    if (prepared.kind !== 'prepared') throw new Error('expected approval');
    expect(prepared.text).toBe('Hello');
    const edited = await deliverGroupSend({
      owner,
      approvalId: prepared.approvalId,
      text: 'Hello there',
      config,
      store,
      transport: fake.transport,
      now: 6_000,
    });
    expect(edited.kind).toBe('edited');
    expect(fake.sendOnce).not.toHaveBeenCalled();
    const sent = await deliverGroupSend({
      owner,
      approvalId: prepared.approvalId,
      text: 'Hello',
      config,
      store,
      transport: fake.transport,
      now: 6_000,
    });
    expect(sent).toEqual({ kind: 'verified', guid: 'GUID-123' });
    expect(fake.sendOnce).toHaveBeenCalledTimes(1);
  });

  it('posts private-api once and does not repeat when the log misses the message', async () => {
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL | string, init?: RequestInit) => {
        const href = String(url);
        expect(href).not.toContain('Hello there');
        if (href.includes('/api/v1/chat/query')) {
          return Response.json({
            data: [
              {
                guid: 'RCS;+;new',
                displayName: 'North Room',
                lastMessage: { dateCreated: 1_700_000_000_000 },
              },
            ],
          });
        }
        if (href.includes('/api/v1/message/text')) {
          posts += 1;
          expect(JSON.parse(String(init?.body)).method).toBe('private-api');
          return Response.json({ data: { guid: 'LOG-GUID' } }, { status: 201 });
        }
        return Response.json({ data: [] });
      }),
    );
    const live = createBlueBubblesGroupTransport(config);
    const store = createGroupSendStore();
    const prepared = await prepareGroupSend({
      owner,
      title: 'North Room',
      body: 'Hello there',
      asMe: true,
      config,
      store,
      transport: live,
      now: 5_000,
    });
    if (prepared.kind !== 'prepared') throw new Error('expected approval');
    const unverified = await deliverGroupSend({
      owner,
      approvalId: prepared.approvalId,
      text: prepared.text,
      config,
      store,
      transport: live,
      now: 6_000,
      report: async () => undefined,
    });
    expect(unverified.kind).toBe('unverified');
    expect(posts).toBe(1);
    await deliverGroupSend({
      owner,
      approvalId: prepared.approvalId,
      text: prepared.text,
      config,
      store,
      transport: live,
      now: 7_000,
    });
    expect(posts).toBe(1);
  });

  it('hides provider secrets when the chat query fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('password=fixture-password');
      }),
    );
    const live = createBlueBubblesGroupTransport(config);
    await expect(live.listGroups()).rejects.toThrow(
      'Group send transport is unavailable.',
    );
  });

  it('reports a send failure to Sentry without the text or password', async () => {
    const bodies: string[] = [];
    await reportGroupSendFailure(
      { outcome: 'unverified', service: 'RCS', status: null },
      { SENTRY_DSN: 'https://publickey@o123.ingest.us.sentry.io/456' },
      vi.fn(async (_url: string, init?: RequestInit) => {
        bodies.push(String(init?.body));
        expect(String(init?.headers && JSON.stringify(init.headers))).toContain(
          'publickey',
        );
        return new Response('{}');
      }) as typeof fetch,
    );
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('unverified');
    expect(bodies[0]).toContain('RCS');
    expect(bodies[0]).not.toContain('Hello');
    expect(bodies[0]).not.toContain('fixture-password');
    expect(bodies[0]).not.toContain('publickey');
  });
});

describe('owner reply and bridge approval', () => {
  it('prepares from Telegram and sends once on the send reply', async () => {
    const fake = transport();
    const store = createGroupSendStore();
    const prepared = await runOwnerGroupSend({
      chatJid: 'tg:' + owner,
      text: 'text group North Room: Hello',
      config,
      store,
      now: 5_000,
      transport: fake.transport,
    });
    expect(prepared.handled).toBe(true);
    if (!prepared.handled) return;
    expect(prepared.reply).toContain(signature.trim());
    expect(fake.sendOnce).not.toHaveBeenCalled();
    const approvalId = prepared.reply.match(/txt-[0-9a-f]{32}/)?.[0];
    expect(approvalId).toBeTruthy();
    const sent = await runOwnerGroupSend({
      chatJid: 'tg:' + owner,
      text: `send ${approvalId}`,
      config,
      store,
      now: 6_000,
      transport: fake.transport,
    });
    expect(sent).toEqual({
      handled: true,
      reply: 'Andrea: Sent. Message guid: GUID-123',
    });
    expect(fake.sendOnce).toHaveBeenCalledTimes(1);
    const stranger = await runOwnerGroupSend({
      chatJid: 'tg:123456780',
      text: 'text group North Room: Hello',
      config,
      store,
      now: 6_000,
      transport: fake.transport,
    });
    expect(stranger.handled).toBe(false);
    expect(fake.sendOnce).toHaveBeenCalledTimes(1);
  });

  it('accepts one signed bridge approval and does not use the channel send', async () => {
    const key = randomBytes(32).toString('hex');
    const env = {
      ANDREA_BRIDGE_BIND: '100.64.0.1',
      ANDREA_BRIDGE_PEER: '100.80.0.2',
      ANDREA_BRIDGE_ENABLED: '1',
      ANDREA_BRIDGE_KEY: key,
      ANDREA_BRIDGE_CHATS: 'RCS;+;new,iMessage;+;old',
    };
    const settings = andreaSettings(env)!;
    const channel = { isConnected: () => true, sendMessage: vi.fn() };
    const resolved = () =>
      ({
        ...config,
        allowedChatGuids: ['RCS;+;new', 'iMessage;+;old', 'SMS;+;left-out'],
        webhookSecret: 'fixture',
      }) as BlueBubblesConfig;
    const fake = transport();
    const store = createGroupSendStore();
    vi.stubEnv('ANDREA_BRIDGE_SEND', '1');
    vi.stubEnv('ANDREA_TEXT_APPROVAL_KEY', randomBytes(32).toString('hex'));
    const sign = (data: string) =>
      createHmac('sha256', settings.key).update(data).digest('hex');
    const packet = (data: unknown) => {
      const stamp = String(Math.floor(Date.now() / 1000));
      const nonce = randomBytes(16).toString('hex');
      const body = JSON.stringify(data);
      return {
        stamp,
        nonce,
        body,
        peer: settings.peer,
        mac: sign(
          ['andrea/request/v1', 'POST', '/v1/texts', stamp, nonce, body].join(
            '\n',
          ),
        ),
      };
    };
    const deps = {
      store,
      transport: fake.transport,
      now: () => 5_000,
    };
    const prepared = await answerAndrea(
      settings,
      channel,
      packet({
        op: 'prepare_group_send',
        title: 'North Room',
        text: 'Hello',
      }),
      resolved,
      undefined,
      deps,
    );
    const approval = JSON.parse(prepared.result).value;
    expect(approval.kind).toBe('prepared');
    expect(approval.service).toBe('RCS');
    expect(channel.sendMessage).not.toHaveBeenCalled();
    const edited = await answerAndrea(
      settings,
      channel,
      packet({
        op: 'send_group',
        approvalId: approval.approvalId,
        text: 'Hello there',
      }),
      resolved,
      undefined,
      { ...deps, now: () => 6_000 },
    );
    expect(JSON.parse(edited.result).value.kind).toBe('edited');
    expect(fake.sendOnce).not.toHaveBeenCalled();
    const sent = await answerAndrea(
      settings,
      channel,
      packet({
        op: 'send_group',
        approvalId: approval.approvalId,
        text: approval.text,
      }),
      resolved,
      undefined,
      { ...deps, now: () => 6_000 },
    );
    expect(JSON.parse(sent.result).value).toEqual({
      kind: 'verified',
      guid: 'GUID-123',
    });
    expect(fake.sendOnce).toHaveBeenCalledTimes(1);
    expect(channel.sendMessage).not.toHaveBeenCalled();
  });
});
