import Database from 'better-sqlite3';
import { createHmac, randomBytes } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { pilotConnected, pilotScope } from './andrea-read-pilot.js';
import {
  answerAndrea,
  andreaSettings,
  startAndreaBridge,
} from './andrea-bridge.js';
import { reserveAndreaNonce } from './db.js';

const phone = '+12025550123';
const self = 'iMessage;-;' + phone;
const env = {
  BLUEBUBBLES_ENABLED: 'true',
  BLUEBUBBLES_CHAT_SCOPE: 'allowlist',
  BLUEBUBBLES_BASE_URL: 'http://127.0.0.1:1234',
  BLUEBUBBLES_PASSWORD: 'fixture',
  BLUEBUBBLES_CANONICAL_SELF_THREAD_JID: 'bb:' + self,
  BLUEBUBBLES_ALLOWED_CHAT_GUIDS: self + ',iMessage;+;other',
};
const settings = andreaSettings({
  ANDREA_BRIDGE_ENABLED: '1',
  ANDREA_BRIDGE_KEY: randomBytes(32).toString('hex'),
  ANDREA_BRIDGE_BIND: '100.64.0.1',
  ANDREA_BRIDGE_PEER: '100.64.0.2',
  ANDREA_BRIDGE_CHATS: self,
})!;
const make = (data: unknown) => {
  const body = JSON.stringify(data),
    stamp = String(Math.floor(Date.now() / 1000)),
    nonce = randomBytes(16).toString('hex');
  const mac = createHmac('sha256', settings.key)
    .update(
      ['andrea/request/v1', 'POST', '/v1/texts', stamp, nonce, body].join('\n'),
    )
    .digest('hex');
  return { peer: settings.peer, stamp, nonce, mac, body };
};
beforeEach(() => {
  // Production refuses inherited overrides. Remove the global Vitest placeholder.
  for (const key of Object.keys(process.env))
    if (key.startsWith('BLUEBUBBLES_')) vi.stubEnv(key, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe('Andrea self-thread pilot', () => {
  it('requires the canonical configured direct thread and intersects the existing allowlist', () => {
    expect(pilotScope(settings, env).allowedChatGuids).toEqual([self]);
    for (const chats of [
      [self, 'iMessage;+;other'],
      ['iMessage;+;other'],
      ['iMessage;-;+12025550124'],
    ])
      expect(() => pilotScope({ ...settings, chats }, env)).toThrow();
    for (const patch of [
      { BLUEBUBBLES_CANONICAL_SELF_THREAD_JID: '' },
      { BLUEBUBBLES_ALLOWED_CHAT_GUIDS: 'iMessage;+;other' },
      { BLUEBUBBLES_BASE_URL: 'https://example.invalid' },
      { BLUEBUBBLES_ENABLED: 'false' },
    ])
      expect(() => pilotScope(settings, { ...env, ...patch })).toThrow();
  });
  it('probes only the original loopback control service without redirects', async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        ok: true,
        service: 'bluebubbles-control',
        connected: true,
      }),
    );
    vi.stubGlobal('fetch', fetch);
    expect(await pilotConnected({ BLUEBUBBLES_CONTROL_TOKEN: 'fixture' })).toBe(
      true,
    );
    expect(fetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4315/health',
      expect.objectContaining({ redirect: 'error' }),
    );
    fetch.mockResolvedValueOnce(Response.json({ ok: true, connected: true }));
    expect(await pilotConnected({ BLUEBUBBLES_CONTROL_TOKEN: 'fixture' })).toBe(
      false,
    );
  });
  it('resolves and reads with no main database, rejects replay and has no send channel', async () => {
    const ledger = new Database(':memory:');
    const reserve = (n: string, t: number) => reserveAndreaNonce(n, t, ledger);
    const channel = { isConnected: async () => true };
    const resolve = () => pilotScope(settings, env);
    const run = (p: ReturnType<typeof make>) =>
      answerAndrea(settings, channel, p, resolve, reserve);
    vi.stubEnv('ANDREA_BRIDGE_SEND', '1');
    vi.stubEnv('ANDREA_TEXT_APPROVAL_KEY', randomBytes(32).toString('hex'));
    vi.stubEnv('ANDREA_TEXT_OWNER', '123456789');
    const fetch = vi.fn(async (url: URL) =>
      Response.json({
        data:
          url.pathname === '/api/v1/contact/query'
            ? [{ displayName: 'Avery Example', phoneNumbers: [phone] }]
            : [
                {
                  guid: 'row',
                  isFromMe: true,
                  dateCreated: 1800000000000,
                  text: 'Fixture',
                },
              ],
      }),
    );
    vi.stubGlobal('fetch', fetch);
    try {
      const p = make({ op: 'health' });
      expect(JSON.parse((await run(p)).result).value).toEqual({
        connected: true,
        writeConfigured: false,
      });
      await expect(run(p)).rejects.toThrow();
      const hits = JSON.parse(
        (await run(make({ op: 'find_chat', query: 'Avery Example' }))).result,
      ).value;
      expect(hits).toEqual([
        { chatJid: 'bb:' + self, isGroup: false, name: 'Avery Example' },
      ]);
      const history = JSON.parse(
        (await run(make({ op: 'read_chat', chat: hits[0].chatJid }))).result,
      ).value;
      expect(history[0].id).toBe('bb:row');
      await expect(
        run(make({ op: 'read_chat', chat: 'bb:iMessage;+;other' })),
      ).rejects.toThrow();
      await expect(
        run(make({ op: 'send_text', payload: '{}', proof: 'fixture' })),
      ).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(() =>
        startAndreaBridge(
          { isConnected: () => true, sendMessage: vi.fn() },
          { settings, resolve, reserve },
        ),
      ).toThrow();
    } finally {
      ledger.close();
    }
  });
});
