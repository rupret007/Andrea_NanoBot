import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _initTestDatabase, _closeDatabase, storeChatMetadata } from './db.js';
import { andreaSettings, answerAndrea } from './andrea-bridge.js';
import type { BlueBubblesConfig } from './types.js';

const env = {
  ANDREA_BRIDGE_BIND: '100.64.0.1',
  ANDREA_BRIDGE_PEER: '100.80.0.2',
  ANDREA_BRIDGE_ENABLED: '1',
  ANDREA_BRIDGE_KEY: randomBytes(32).toString('hex'),
  ANDREA_BRIDGE_CHATS: 'iMessage;+;fixture',
};
const settings = andreaSettings(env)!;
const channel = { isConnected: () => true, sendMessage: vi.fn() };
const config = () =>
  ({
    enabled: true,
    chatScope: 'allowlist',
    allowedChatGuids: ['iMessage;+;fixture', 'iMessage;+;other'],
    baseUrl: 'http://127.0.0.1:1234',
    password: 'fixture',
    sendEnabled: true,
    webhookSecret: 'fixture',
  }) as BlueBubblesConfig;
function sign(data: string) {
  return createHmac('sha256', settings.key).update(data).digest('hex');
}
function packet(data: unknown = { op: 'health' }, offset = 0) {
  const stamp = String(Math.floor(Date.now() / 1000) + offset);
  const nonce = randomBytes(16).toString('hex');
  const body = JSON.stringify(data);
  return {
    stamp,
    nonce,
    body,
    peer: settings.peer,
    mac: sign(
      ['andrea/request/v1', 'POST', '/v1/texts', stamp, nonce, body].join('\n'),
    ),
  };
}
const run = (p: ReturnType<typeof packet>) =>
  answerAndrea(settings, channel, p, config);
beforeEach(() => {
  _initTestDatabase();
  vi.stubEnv('ANDREA_BRIDGE_SEND', '0');
});
afterEach(() => {
  _closeDatabase();
  vi.unstubAllEnvs();
  expect(channel.sendMessage).not.toHaveBeenCalled();
});
describe('Private text bridge', () => {
  it('matches the Python synthetic request and response vectors', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1800000000000);
      const out = await answerAndrea(
        { ...settings, key: '01'.repeat(32) },
        channel,
        {
          peer: settings.peer,
          stamp: '1800000000',
          nonce: 'ab'.repeat(16),
          body: '{"op":"health"}',
          mac: '04d1c289bb76b5cabd3aa0930cd0877bda8461fb786fef3f7cbb1f865e9d316c',
        },
        config,
      );
      expect(out.mac).toBe(
        '9827480d8f2504d533af61f31451e37828b8b495098eb22a34a0b5f2d71060c9',
      );
    } finally {
      vi.useRealTimers();
    }
  });
  it('requires opt-in and distinct pinned tailnet endpoints and keys', () => {
    expect(andreaSettings({})).toBeNull();
    for (const bad of [
      '0.0.0.0',
      '127.0.0.1',
      '100.128.1.1',
      '100.63.1.1',
      settings.host,
    ]) {
      expect(() =>
        andreaSettings({ ...env, ANDREA_BRIDGE_PEER: bad }),
      ).toThrow();
    }
    expect(() =>
      andreaSettings({ ...env, ANDREA_TEXT_APPROVAL_KEY: settings.key }),
    ).toThrow();
  });
  it('binds response to authenticated request and rejects replay after handler replacement', async () => {
    const p = packet();
    const out = await run(p);
    expect(JSON.parse(out.result)).toEqual({
      value: { connected: true, writeConfigured: false },
    });
    expect(out.mac).toBe(
      sign(['andrea/response/v1', p.mac, out.result].join('\n')),
    );
    await expect(
      answerAndrea({ ...settings }, { ...channel }, p, config),
    ).rejects.toThrow();
  });
  it('fails closed on clock skew, tampering, wrong peer or oversized request', async () => {
    const p = packet();
    for (const bad of [
      packet({}, -31),
      packet({}, 35),
      { ...p, peer: settings.host },
      { ...p, body: '{}' },
      { ...p, mac: '' },
      packet('x'.repeat(32769)),
    ]) {
      await expect(run(bad)).rejects.toThrow();
    }
  });
  it('intersects the existing allowlist with bridge scope', async () => {
    for (const suffix of ['fixture', 'other', 'excluded'])
      storeChatMetadata(
        'bb:iMessage;+;' + suffix,
        new Date().toISOString(),
        'Sample room',
        'bluebubbles',
        true,
      );
    const out = await run(packet({ op: 'find_chat', query: 'Sample room' }));
    expect(
      JSON.parse(out.result).value.map((m: { chatJid: string }) => m.chatJid),
    ).toEqual(['bb:iMessage;+;fixture']);
    await expect(
      run(packet({ op: 'read_chat', chat: 'bb:iMessage;+;other' })),
    ).rejects.toThrow();
  });
  it('has no raw send operation or approval bypass', async () => {
    for (const op of [
      'send',
      'send_text',
      'send_group',
      'prepare_group_send',
      'other',
    ])
      await expect(
        run(packet({ op, payload: '{}', proof: 'fake' })),
      ).rejects.toThrow();
    vi.stubEnv('ANDREA_BRIDGE_SEND', '1');
    vi.stubEnv('ANDREA_TEXT_OWNER', '123456789');
    vi.stubEnv('ANDREA_TEXT_APPROVAL_KEY', randomBytes(32).toString('hex'));
    await expect(
      run(
        packet({
          op: 'send_text',
          payload: '{}',
          proof: sign('andrea/send/v1\n{}'),
        }),
      ),
    ).rejects.toThrow();
  });
});
