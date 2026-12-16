// One inherited socketpair, never a pathname or a listening port.
// Exactly one request in flight. Retire the link on timeout or framing loss.
import { Socket } from 'node:net';
import { fstatSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import type { Duplex } from 'node:stream';

function check(value: unknown): asserts value {
  if (!value) throw new Error('Private reader unavailable.');
}

export function inheritedReaderSocket() {
  check(fstatSync(3).isSocket());
  const socket = new Socket({ fd: 3, readable: true, writable: true });
  check(!socket.remoteAddress && !socket.localAddress);
  return socket;
}

function record(
  value: unknown,
  keys: string[],
): asserts value is Record<string, unknown> {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((k) => Object.hasOwn(value, k)),
  );
}

export function selfRequest(chat: string, data: unknown) {
  check(/^bb:iMessage;-;[^,;\s/\\]+$/.test(chat));
  check(data && typeof data === 'object' && 'op' in data);
  switch (data.op) {
    case 'health':
      record(data, ['op']);
      return { op: 'health' } as const;
    case 'find_chat':
      record(data, ['op', 'query']);
      check(
        'query' in data &&
          typeof data.query === 'string' &&
          data.query.trim() &&
          data.query.length <= 256,
      );
      return { op: 'find_chat', query: data.query } as const;
    case 'read_chat':
      record(data, ['op', 'chat']);
      check('chat' in data && data.chat === chat);
      return { op: 'read_chat', chat } as const;
    default:
      throw new Error('Private reader unavailable.');
  }
}

type Request = ReturnType<typeof selfRequest>;
export function selfResult(chat: string, request: Request, value: unknown) {
  if (request.op === 'health') {
    record(value, ['connected', 'writeConfigured']);
    check(
      typeof value.connected === 'boolean' && value.writeConfigured === false,
    );
    return value;
  }
  check(Array.isArray(value));
  if (request.op === 'find_chat') {
    check(value.length <= 1);
    for (const hit of value) {
      record(hit, ['chatJid', 'name', 'isGroup']);
      check(
        hit.chatJid === chat &&
          hit.name === request.query &&
          hit.isGroup === false,
      );
    }
  } else {
    check(value.length <= 30);
    const seen = new Set<string>();
    let previous = -Infinity;
    for (const row of value) {
      record(row, ['id', 'timestamp', 'author', 'fromMe', 'text']);
      check(
        typeof row.id === 'string' &&
          row.id.startsWith('bb:') &&
          row.id.length > 3 &&
          !seen.has(row.id) &&
          typeof row.timestamp === 'string' &&
          /Z$/.test(row.timestamp) &&
          Date.parse(row.timestamp) >= previous &&
          typeof row.author === 'string' &&
          row.author.trim() &&
          typeof row.fromMe === 'boolean' &&
          typeof row.text === 'string',
      );
      seen.add(row.id);
      previous = Date.parse(row.timestamp);
    }
  }
  return value;
}

function frames(
  link: Duplex,
  limit: number,
  receive: (value: unknown) => void,
) {
  let buffer = Buffer.alloc(0);
  link.on('error', () => link.destroy());
  link.on('end', () => link.destroy());
  link.on('data', (bytes: Buffer) => {
    try {
      check(buffer.length + bytes.length <= limit);
      buffer = Buffer.concat([buffer, bytes]);
      const end = buffer.indexOf(10);
      if (end < 0) return;
      check(end === buffer.length - 1);
      const value = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(buffer),
      );
      buffer = Buffer.alloc(0);
      receive(value);
    } catch {
      link.destroy();
    }
  });
}

export function readerClient(link: Duplex, chat: string) {
  let pending:
    | undefined
    | { id: string; finish: (value: unknown) => void; fail: () => void };
  frames(link, 525312, (reply) => {
    record(reply, ['id', 'value']);
    check(pending && reply.id === pending.id);
    pending.finish(reply.value);
  });
  link.once('close', () => pending?.fail());
  return async (data: unknown) => {
    const request = selfRequest(chat, data);
    check(!pending && !link.destroyed);
    const id = randomBytes(16).toString('hex');
    const value = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending?.fail();
        link.destroy();
      }, 12000);
      const clear = () => {
        clearTimeout(timer);
        pending = undefined;
      };
      pending = {
        id,
        finish: (v) => {
          clear();
          resolve(v);
        },
        fail: () => {
          clear();
          reject(new Error('Private reader unavailable.'));
        },
      };
      try {
        link.write(JSON.stringify({ id, chat, request }) + '\n');
      } catch {
        pending.fail();
        link.destroy();
      }
    });
    return selfResult(chat, request, value);
  };
}

export function serveReader(
  link: Duplex,
  read: (chat: string, request: Request) => Promise<unknown>,
) {
  let busy = false;
  frames(link, 32768, (message) => {
    record(message, ['id', 'chat', 'request']);
    const { id, chat } = message;
    check(
      !busy &&
        typeof id === 'string' &&
        /^[a-f0-9]{32}$/.test(id) &&
        typeof chat === 'string',
    );
    const request = selfRequest(chat, message.request);
    busy = true;
    void (async () => {
      let frame: string;
      try {
        const value = selfResult(chat, request, await read(chat, request));
        frame = JSON.stringify({ id, value });
        check(Buffer.byteLength(frame) <= 525311);
      } catch {
        frame = JSON.stringify({ id, value: null });
      }
      busy = false;
      if (!link.destroyed) link.write(frame + '\n');
    })().catch(() => link.destroy());
  });
}
