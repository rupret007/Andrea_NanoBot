import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { secureEqual } from './secure-equal.js';
import { reserveAndreaNonce } from './db.js';
import { dispatchAndreaApproval } from './andrea-dispatch.js';
import {
  bridgeGroupSend,
  groupSendDepsFrom,
  type GroupSendFailure,
  type GroupSendStore,
  type GroupSendTransport,
} from './andrea-group-send.js';
import {
  findAndreaChat,
  readAndreaChat,
  resolveBlueBubblesConfig,
  type BlueBubblesChannel,
} from './channels/bluebubbles.js';
import type { BlueBubblesConfig } from './types.js';

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error('Private bridge unavailable.');
}

function tailAddress(ip: string) {
  const [a, b] = ip.split('.').map(Number);
  return isIPv4(ip) && a === 100 && b >= 64 && b <= 127;
}

export function andreaSettings(env: NodeJS.ProcessEnv) {
  if (env.ANDREA_BRIDGE_ENABLED !== '1') return null;
  const {
    ANDREA_BRIDGE_BIND: host = '',
    ANDREA_BRIDGE_PEER: peer = '',
    ANDREA_BRIDGE_KEY: key = '',
    ANDREA_TEXT_APPROVAL_KEY: approval = '',
    ANDREA_BRIDGE_CHATS: scope = '',
  } = env;
  const chats = scope.split(',').map((x) => x.trim());
  requireValid(
    tailAddress(host) &&
      tailAddress(peer) &&
      host !== peer &&
      /^[a-f0-9]{64}$/.test(key) &&
      key !== approval &&
      chats.every((x) => /^(iMessage|SMS|RCS);[+-];[^;\s/\\]+$/.test(x)),
  );
  return { host, peer, key, chats };
}

type Settings = NonNullable<ReturnType<typeof andreaSettings>>;
type Channel =
  | Pick<BlueBubblesChannel, 'isConnected' | 'sendMessage'>
  | {
      isConnected(): Promise<boolean>;
      sendMessage?: never;
    };
type ReadPilot = {
  settings: Settings;
  resolve?: () => BlueBubblesConfig;
  reader?: (data: unknown) => Promise<unknown>;
  reserve: (nonce: string, now: number) => boolean;
};
type GroupOptions = {
  store?: GroupSendStore;
  transport?: GroupSendTransport;
  now?: () => number;
  report?: (failure: GroupSendFailure) => Promise<void>;
};
type Packet = {
  peer: string;
  stamp: string;
  nonce: string;
  mac: string;
  body: string;
};

export async function answerAndrea(
  settings: Settings,
  channel: Channel,
  packet: Packet,
  resolve: () => BlueBubblesConfig = resolveBlueBubblesConfig,
  reserve = reserveAndreaNonce,
  groupSend?: GroupOptions,
  reader?: ReadPilot['reader'],
) {
  const { peer, stamp, nonce, mac, body } = packet;
  const now = Math.floor(Date.now() / 1000);
  requireValid(
    peer === settings.peer &&
      /^\d{10}$/.test(stamp) &&
      Math.abs(now - Number(stamp)) <= 30 &&
      /^[a-f0-9]{32}$/.test(nonce) &&
      Buffer.byteLength(body) <= 32768,
  );
  const sign = (data: string) =>
    createHmac('sha256', settings.key).update(data).digest('hex');
  const expected = sign(
    ['andrea/request/v1', 'POST', '/v1/texts', stamp, nonce, body].join('\n'),
  );
  requireValid(secureEqual(expected, mac) && reserve(nonce, now));
  requireValid(!reader || (!channel.sendMessage && !groupSend));
  const data = JSON.parse(body);
  const value = reader
    ? await reader(data)
    : await providerOperation(settings, channel, resolve, data, groupSend);
  const result = JSON.stringify({ value });
  requireValid(Buffer.byteLength(result) <= 524288);
  return {
    result,
    mac: sign(['andrea/response/v1', expected, result].join('\n')),
  };
}

async function providerOperation(
  settings: Settings,
  channel: Channel,
  resolve: () => BlueBubblesConfig,
  data: Record<string, unknown>,
  groupSend?: GroupOptions,
) {
  const config = resolve();
  requireValid(
    config.enabled &&
      config.chatScope === 'allowlist' &&
      config.password &&
      /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?\/?$/.test(
        config.baseUrl ?? '',
      ),
  );
  const scoped: BlueBubblesConfig = {
    ...config,
    allowedChatGuids: config.allowedChatGuids.filter((guid) =>
      settings.chats.includes(guid),
    ),
  };
  requireValid(scoped.allowedChatGuids.length);
  const writable =
    !!channel.sendMessage &&
    process.env.ANDREA_BRIDGE_SEND === '1' &&
    !!config.sendEnabled &&
    !!config.webhookSecret &&
    !!process.env.ANDREA_TEXT_OWNER &&
    /^[a-f0-9]{64}$/.test(process.env.ANDREA_TEXT_APPROVAL_KEY ?? '') &&
    settings.key !== process.env.ANDREA_TEXT_APPROVAL_KEY;
  let value: unknown;
  switch (data.op) {
    case 'health':
      value = {
        connected: await channel.isConnected(),
        writeConfigured: writable,
      };
      break;
    case 'find_chat':
      requireValid(typeof data.query === 'string' && data.query.length <= 256);
      value = await findAndreaChat(scoped, data.query);
      break;
    case 'read_chat':
      requireValid(typeof data.chat === 'string');
      value = await readAndreaChat(scoped, data.chat);
      break;
    case 'send_text':
      requireValid(
        writable &&
          channel.isConnected() &&
          typeof data.payload === 'string' &&
          typeof data.proof === 'string',
      );
      value = await dispatchAndreaApproval(
        scoped,
        channel,
        data.payload,
        data.proof,
      );
      break;
    case 'prepare_group_send':
    case 'send_group':
      requireValid(writable && (await channel.isConnected()));
      requireValid(data && typeof data === 'object' && !Array.isArray(data));
      value = await bridgeGroupSend(
        data as Record<string, unknown>,
        scoped,
        groupSendDepsFrom(scoped, {
          store: groupSend?.store,
          transport: groupSend?.transport,
          now: groupSend?.now?.(),
          report: groupSend?.report,
        }),
      );
      break;
    default:
      throw new Error('Unsupported operation.');
  }
  return value;
}

export function startAndreaBridge(channel?: Channel, pilot?: ReadPilot) {
  const settings = pilot?.settings ?? andreaSettings(process.env);
  requireValid(
    !pilot || (!channel?.sendMessage && !!pilot.resolve !== !!pilot.reader),
  );
  if (!settings || !channel) return null;
  requireValid(
    Object.entries(networkInterfaces()).some(
      ([name, entries]) =>
        /^(utun\d+|tailscale\d*)$/.test(name) &&
        entries?.some((e) => e.address === settings.host),
    ),
  );
  const server = createServer(
    {
      maxHeaderSize: 4096,
      requestTimeout: 10000,
      headersTimeout: 5000,
      keepAliveTimeout: 1000,
    },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Connection', 'close');
      try {
        const peer = req.socket.remoteAddress;
        requireValid(
          peer === settings.peer &&
            req.socket.localAddress === settings.host &&
            req.method === 'POST' &&
            req.url === '/v1/texts' &&
            req.headers['content-type'] === 'application/json' &&
            !req.headers['transfer-encoding'],
        );
        const size = Number(req.headers['content-length']);
        requireValid(size > 0 && size <= 32768);
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        requireValid(bytes.length === size && req.complete);
        const header = (name: string) =>
          String(req.headers['x-andrea-' + name] ?? '');
        const { result, mac } = await answerAndrea(
          settings,
          channel,
          {
            peer,
            stamp: header('time'),
            nonce: header('nonce'),
            mac: header('mac'),
            body: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
          },
          pilot?.resolve,
          pilot?.reserve,
          undefined,
          pilot?.reader,
        );
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'X-Andrea-Mac': mac,
        });
        res.end(result);
      } catch {
        res.writeHead(403);
        res.end();
      }
    },
  );
  server.maxConnections = 8;
  server.setTimeout(20000, (socket) => socket.destroy());
  server.on('error', () => {
    console.error('Private text bridge unavailable.');
  });
  return server.listen(38741, settings.host);
}
