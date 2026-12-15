import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as DatabaseModule from './db.js';
import { findAndreaChat, readAndreaChat } from './channels/bluebubbles.js';

const group = 'iMessage;+;fixture';
const phone = '+12025550123';
const direct = 'iMessage;-;' + phone;
const config = {
  enabled: true,
  baseUrl: 'http://127.0.0.1:1234',
  password: 'fixture',
  chatScope: 'allowlist' as const,
  allowedChatGuids: [group, direct],
};
vi.mock('./db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof DatabaseModule>()),
  getAllChats: () => [
    { jid: 'bb:iMessage;+;fixture', name: 'Breakfast club' },
    { jid: 'bb:iMessage;+;another', name: 'Breakfast club' },
    { jid: 'bb:iMessage;-;+12025550123', name: 'Wrong cached name' },
  ],
}));
const contacts = [
  { displayName: 'Avery Example', phoneNumbers: [{ address: phone }] },
];
afterEach(() => vi.unstubAllGlobals());
describe('private Andrea reader', () => {
  it('resolves only exact approved groups and preserves ambiguous titles', async () => {
    const onlyGroups = { ...config, allowedChatGuids: [group] };
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await findAndreaChat(onlyGroups, 'Breakfast')).toEqual([]);
    expect(await findAndreaChat(onlyGroups, 'Breakfast club')).toEqual([
      { chatJid: 'bb:' + group, name: 'Breakfast club', isGroup: true },
    ]);
    expect(
      await findAndreaChat(
        { ...onlyGroups, allowedChatGuids: [group, 'iMessage;+;another'] },
        'Breakfast club',
      ),
    ).toHaveLength(2);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('resolves contact names from approved handles and never picks one of multiple matches', async () => {
    const second = '+12025550124';
    const fetch = vi.fn(async (_url, init) => {
      expect(JSON.parse(init.body).addresses).toEqual([phone, second]);
      expect(init.redirect).toBe('error');
      return Response.json({
        data: [
          ...contacts,
          { displayName: 'Avery Example', phoneNumbers: [second] },
        ],
      });
    });
    vi.stubGlobal('fetch', fetch);
    const opts = {
      ...config,
      allowedChatGuids: [direct, 'iMessage;-;' + second],
    };
    expect(await findAndreaChat(opts, 'Avery Example')).toHaveLength(2);
    expect(await findAndreaChat(opts, 'Wrong cached name')).toEqual([]);
    expect(await findAndreaChat(opts, phone)).toEqual([]);
  });
  it.each([29, 30, 31])(
    'keeps at most 30 of %i messages with names and no contact records',
    async (total) => {
      const fetch = vi.fn(async (url, init) => {
        expect(init.redirect).toBe('error');
        if (url.pathname === '/api/v1/contact/query')
          return Response.json({ data: contacts });
        expect(url.searchParams.get('limit')).toBe('30');
        expect(url.searchParams.get('sort')).toBe('DESC');
        expect(url.pathname).toBe(
          '/api/v1/chat/' + encodeURIComponent(group) + '/message',
        );
        return Response.json({
          data: Array.from({ length: total }, (_, n) => ({
            guid: 'fixture-' + n,
            chatGuid: group,
            dateCreated: 1800000000000 - n * 1000,
            text: 'Line ' + n,
            isFromMe: n === 0,
            handle: { address: phone },
            chats: [{ guid: group }],
          })),
        });
      });
      vi.stubGlobal('fetch', fetch);
      const rows = await readAndreaChat(config, 'bb:' + group);
      expect(rows).toHaveLength(Math.min(30, total));
      expect(rows[0]).toMatchObject({
        author: 'Avery Example',
        text: 'Line ' + Math.min(total - 1, 29),
      });
      expect(rows.at(-1)).toMatchObject({ author: 'Me', text: 'Line 0' });
      expect(JSON.stringify(rows)).not.toContain(phone);
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );
  it('refuses disabled, remote, broad and out-of-scope reads before transport', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const patch of [
      { enabled: false },
      { chatScope: 'all_synced' as const },
      { baseUrl: 'https://example.invalid' },
      { allowedChatGuids: [] },
    ]) {
      await expect(
        readAndreaChat({ ...config, ...patch }, 'bb:' + group),
      ).rejects.toThrow();
    }
    await expect(
      readAndreaChat(config, 'bb:iMessage;+;unknown'),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('refuses mixed threads and sanitizes transport errors', async () => {
    for (const payload of [
      { data: [{ chatGuid: direct, text: 'private', isFromMe: true }] },
      {
        data: [
          { chats: [{ chatGuid: direct }], text: 'private', isFromMe: false },
        ],
      },
      { error: 'private' },
    ]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(payload)),
      );
      await expect(readAndreaChat(config, 'bb:' + group)).rejects.toThrow(
        'Private iMessage history unavailable.',
      );
    }
  });

  it('removes transport diagnostics even when a provider throws after headers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        text: async () => {
          throw new Error('fixture private URL');
        },
      })),
    );
    for (const request of [
      () => findAndreaChat(config, 'Avery'),
      () => readAndreaChat(config, 'bb:' + group),
    ]) {
      const failure = await request().catch((error: Error) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).not.toContain('fixture private');
      expect(failure).not.toHaveProperty('cause');
    }
  });
  it('does not guess between two names for one address', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) =>
        Response.json({
          data:
            url.pathname === '/api/v1/contact/query'
              ? [
                  ...contacts,
                  { displayName: 'Another Example', phoneNumbers: [phone] },
                ]
              : [
                  {
                    guid: 'fixture-one',
                    text: 'one',
                    dateCreated: 1800000000000,
                    isFromMe: false,
                    handle: { address: phone },
                  },
                ],
        }),
      ),
    );
    const rows = await readAndreaChat(config, 'bb:' + group);
    expect(rows[0].author).toBe('Unknown sender');
  });
  it('keeps exact outgoing whitespace and refuses synthetic confirmation IDs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          data: [
            {
              guid: 'real-guid',
              text: ' Morning!\n',
              isFromMe: true,
              dateCreated: 1800000000000,
            },
            {
              messageGuid: 'alternate',
              body: 'Morning!',
              isFromMe: true,
              dateCreated: 1800000001000,
            },
          ],
        }),
      ),
    );
    const rows = await readAndreaChat(config, 'bb:' + group);
    expect(rows[0]).toMatchObject({
      id: 'bb:real-guid',
      text: ' Morning!\n',
      fromMe: true,
    });
    expect(rows[1].id).toBe('');
  });
});
