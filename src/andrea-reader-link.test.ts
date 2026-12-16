import { Duplex, PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  readerClient,
  serveReader,
  selfRequest,
  selfResult,
} from './andrea-reader-link.js';

const chat = 'bb:iMessage;-;self';
const health = { op: 'health' } as const;
const history = { op: 'read_chat', chat } as const;
const ok = { connected: true, writeConfigured: false };
const row = {
  id: 'bb:1',
  timestamp: '2026-01-01T00:00:00.000Z',
  fromMe: true,
  author: 'Me',
  text: 'Synthetic',
};
function pair() {
  const a = new PassThrough(),
    b = new PassThrough();
  const client = Duplex.from({ readable: b, writable: a });
  const server = Duplex.from({ readable: a, writable: b });
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'ABORT_ERR') throw err;
  });
  return { client, server, call: readerClient(client, chat) };
}

describe('private inherited reader channel', () => {
  it('sends only a scoped operation, refuses overlapping calls and preserves order', async () => {
    const { client, server, call } = pair();
    const read = vi.fn(async (_chat: string, req: { op: string }) =>
      req.op === 'health' ? ok : [row],
    );
    serveReader(server, read);
    const first = call(health);
    await expect(call(history)).rejects.toThrow();
    expect(await first).toEqual(ok);
    expect(await call(history)).toEqual([row]);
    expect(read.mock.calls).toEqual([
      [chat, health],
      [chat, history],
    ]);
    client.destroy();
    server.destroy();
  });
  it('rejects writes, extra fields, groups and changed targets before IPC', () => {
    for (const request of [
      { op: 'send_text' },
      { ...health, secret: 'fixture' },
      { ...history, chat: chat + '2' },
      { op: 'find_chat', query: ' ' },
      null,
    ])
      expect(() => selfRequest(chat, request)).toThrow();
    expect(() => selfRequest('bb:iMessage;+;group', health)).toThrow();
  });
  it('rejects unsolicited fields, ambiguous results, duplicates and wrong order', () => {
    const find = { op: 'find_chat', query: 'Example' } as const;
    const hit = { chatJid: chat, name: find.query, isGroup: false };
    expect(selfResult(chat, find, [hit])).toEqual([hit]);
    for (const hits of [
      [hit, hit],
      [{ ...hit, chatJid: 'other' }],
      [{ ...hit, isGroup: true }],
      [{ ...hit, extra: 1 }],
    ])
      expect(() => selfResult(chat, find, hits)).toThrow();
    const rows = Array.from({ length: 31 }, (_, i) => ({
      ...row,
      id: 'bb:' + i,
    }));
    expect(selfResult(chat, history, rows.slice(1))).toHaveLength(30);
    for (const bad of [
      rows,
      [row, row],
      [row, { ...row, id: 'bb:2', timestamp: '2025-01-01T00:00:00Z' }],
      [{ ...row, provider: 'private' }],
    ])
      expect(() => selfResult(chat, history, bad)).toThrow();
    expect(() =>
      selfResult(chat, health, { ...ok, writeConfigured: true }),
    ).toThrow();
  });
  it('redacts provider failures and never reuses a previous result', async () => {
    const { client, server, call } = pair();
    serveReader(
      server,
      vi
        .fn()
        .mockRejectedValueOnce(new Error('fixture-provider-detail'))
        .mockResolvedValueOnce(ok),
    );
    await expect(call(health)).rejects.toThrow(
      /^Private reader unavailable\.$/,
    );
    expect(await call(health)).toEqual(ok);
    client.destroy();
    server.destroy();
  });
  it('retires the channel on wrong correlation, malformed or oversized response', async () => {
    for (const bad of [
      '{"id":"stale","value":true}\n',
      '{\n',
      'x'.repeat(525313),
      Buffer.from([255, 10]),
    ]) {
      const { client, server, call } = pair();
      const p = call(health);
      server.write(bad);
      await expect(p).rejects.toThrow();
      expect(client.destroyed).toBe(true);
      server.destroy();
    }
  });
  it('times out closed and never binds late data to a new request', async () => {
    const { server, call } = pair();
    vi.useFakeTimers();
    try {
      const p = expect(call(health)).rejects.toThrow();
      vi.advanceTimersByTime(12001);
      await p;
      await expect(call(health)).rejects.toThrow();
    } finally {
      vi.useRealTimers();
      server.destroy();
    }
  });
});
