import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _closeDatabase,
  _initTestDatabase,
  setRegisteredGroup,
  storeChatMetadata,
} from './db.js';
import {
  consumeAndreaApproval,
  takeAndreaDispatch,
  type AndreaApproval,
} from './andrea-approval.js';
import { dispatchAndreaApproval } from './andrea-dispatch.js';
import type { BlueBubblesConfig, SendMessageOptions } from './types.js';

const secret = randomBytes(32).toString('hex');
const guid = 'iMessage;+;fixture';
const owner = '123456789';
const config = {
  enabled: true,
  chatScope: 'allowlist',
  allowedChatGuids: [guid],
  baseUrl: 'http://127.0.0.1:1234',
  password: 'fixture',
} as BlueBubblesConfig;
const text = "Good morning!\n– Andrea, Jeff's personal assistant";
function signed(change: Record<string, unknown> = {}): [string, string] {
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({
    owner,
    approval: 'txt-' + 'a'.repeat(32),
    chat: 'bb:' + guid,
    title: 'Test room',
    text,
    expires: now + 899,
    approvedAt: now,
    card: 2,
    message: 3,
    command: 'send',
    asMe: false,
    ...change,
  });
  return [
    body,
    createHmac('sha256', secret)
      .update('andrea/send/v1\n')
      .update(body)
      .digest('hex'),
  ];
}
beforeEach(() => {
  _initTestDatabase();
  vi.stubEnv('ANDREA_TEXT_APPROVAL_KEY', secret);
  vi.stubEnv('ANDREA_TEXT_OWNER', owner);
  setRegisteredGroup('tg:' + owner, {
    name: 'Owner main chat',
    folder: 'main',
    trigger: '@Andrea',
    added_at: new Date().toISOString(),
    isMain: true,
  });
  storeChatMetadata(
    'bb:' + guid,
    new Date().toISOString(),
    'Test room',
    'bluebubbles',
    true,
  );
});
afterEach(() => {
  _closeDatabase();
  vi.unstubAllEnvs();
});
describe('Andrea private owner approvals', () => {
  it.each([
    { command: 'send it' },
    { card: 3 },
    { message: 1 },
    { owner: '123456788' },
    { text: 'changed' },
    { expires: 1 },
    { approvedAt: 1 },
    { expires: Math.floor(Date.now() / 1000) + 1800 },
  ])('refuses invalid signed payload %#', (patch) => {
    expect(() => consumeAndreaApproval(...signed(patch))).toThrow();
  });
  it('rejects tampering, unauthorized identities and replay with a new nonce', () => {
    const [payload, proof] = signed();
    expect(() =>
      consumeAndreaApproval(payload.replace('morning', 'evening'), proof),
    ).toThrow();
    vi.stubEnv('ANDREA_TEXT_OWNER', '123456788');
    expect(() =>
      consumeAndreaApproval(...signed({ owner: '123456788' })),
    ).toThrow();
    vi.stubEnv('ANDREA_TEXT_OWNER', owner);
    const grant = consumeAndreaApproval(payload, proof);
    expect(() =>
      takeAndreaDispatch({ ...grant }, 'bb:' + guid, text),
    ).toThrow();
    expect(() => consumeAndreaApproval(payload, proof)).toThrow();
    expect(() =>
      consumeAndreaApproval(...signed({ approval: 'txt-' + 'b'.repeat(32) })),
    ).toThrow();
  });
  it('binds one group dispatch to the exact target and text through the existing action engine', async () => {
    const sendMessage = vi.fn(
      async (
        jid: string,
        value: string,
        options?: SendMessageOptions,
        grant?: AndreaApproval,
      ) => {
        if (!grant) throw Error('No grant');
        takeAndreaDispatch(grant, jid, value, options);
        return { platformMessageId: 'bb:fixture-receipt' };
      },
    );
    const request = signed();
    const result = await dispatchAndreaApproval(
      config,
      { sendMessage },
      ...request,
    );
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(result).toBe('bb:fixture-receipt');
    const [jid, body, options, grant] = sendMessage.mock.calls[0];
    expect([jid, body]).toEqual(['bb:' + guid, text]);
    expect(() => takeAndreaDispatch(grant!, jid, body, options)).toThrow();
    await expect(
      dispatchAndreaApproval(config, { sendMessage }, ...request),
    ).rejects.toThrow();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
  it('burns a stale target without attempting delivery', async () => {
    const sendMessage = vi.fn();
    await expect(
      dispatchAndreaApproval(
        config,
        { sendMessage },
        ...signed({ title: 'Wrong room' }),
      ),
    ).rejects.toThrow();
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it('burns concurrent duplicate requests even if the provider outcome is uncertain', async () => {
    const sendMessage = vi.fn(async () => {
      throw new Error('unknown delivery');
    });
    const request = signed();
    const attempt = () =>
      dispatchAndreaApproval(config, { sendMessage }, ...request);
    await Promise.allSettled([attempt(), attempt()]);
    await expect(attempt()).rejects.toThrow();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
  it('requires signed opt-out for an unsigned body', () => {
    expect(() =>
      consumeAndreaApproval(...signed({ text: 'Good morning!' })),
    ).toThrow();
    expect(
      consumeAndreaApproval(...signed({ text: 'Good morning!', asMe: true }))
        .instruction.text,
    ).toBe('Good morning!');
  });
});
