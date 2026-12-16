// Owner-side worker. No network listener, signing key or write dispatcher.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findAndreaChat,
  readAndreaChat,
  resolveBlueBubblesConfig,
} from './channels/bluebubbles.js';
import {
  resolveBlueBubblesSelfThreadConfig,
  isConfiguredBlueBubblesSelfThreadAliasJid,
} from './bluebubbles-self-thread.js';
import { readEnvFile } from './env.js';
import { inheritedReaderSocket, serveReader } from './andrea-reader-link.js';
import type { Duplex } from 'node:stream';

function check(value: unknown): asserts value {
  if (!value) throw new Error('Private reader unavailable.');
}

export function pilotScope(
  settings: { chats: string[] },
  env: Record<string, string>,
) {
  const canonical = resolveBlueBubblesSelfThreadConfig(env).canonicalJid;
  const config = resolveBlueBubblesConfig(env);
  check(
    config.enabled &&
      config.chatScope === 'allowlist' &&
      config.password &&
      config.baseUrl &&
      /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/?$/.test(
        config.baseUrl,
      ) &&
      settings.chats.length === 1 &&
      canonical === 'bb:' + settings.chats[0] &&
      isConfiguredBlueBubblesSelfThreadAliasJid(canonical, env) &&
      config.allowedChatGuids.includes(settings.chats[0]),
  );
  return {
    ...config,
    sendEnabled: false,
    allowedChatGuid: settings.chats[0],
    allowedChatGuids: [settings.chats[0]],
  };
}

export async function pilotConnected(control: Record<string, string>) {
  const port = Number(control.BLUEBUBBLES_CONTROL_PORT || 4315);
  const token = control.BLUEBUBBLES_CONTROL_TOKEN;
  if (!token || !Number.isInteger(port) || port < 1 || port > 65535)
    return false;
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/health', {
      redirect: 'error',
      // Control health builds operator diagnostics synchronously. Leave
      // headroom for a slow response within the reader link's 12s limit.
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + token },
    });
    if (!response.ok) return false;
    const info = (await response.json()) as Record<string, unknown> | null;
    return (
      info?.service === 'bluebubbles-control' &&
      info.ok === true &&
      info.connected === true
    );
  } catch {
    return false;
  }
}

export function ownerReader(link: Duplex, root: string) {
  serveReader(link, async (chat, request) => {
    const config = pilotScope(
      { chats: [chat.slice(3)] },
      readEnvFile(
        [
          'BLUEBUBBLES_ENABLED',
          'BLUEBUBBLES_BASE_URL',
          'BLUEBUBBLES_PASSWORD',
          'BLUEBUBBLES_CHAT_SCOPE',
          'BLUEBUBBLES_ALLOWED_CHAT_GUIDS',
          'BLUEBUBBLES_ALLOWED_CHAT_GUID',
          'BLUEBUBBLES_CANONICAL_SELF_THREAD_JID',
        ],
        root,
      ),
    );
    switch (request.op) {
      case 'health':
        return {
          connected: await pilotConnected(
            readEnvFile(
              ['BLUEBUBBLES_CONTROL_PORT', 'BLUEBUBBLES_CONTROL_TOKEN'],
              root,
            ),
          ),
          writeConfigured: false,
        };
      case 'find_chat':
        return findAndreaChat(config, request.query);
      case 'read_chat':
        return readAndreaChat(config, request.chat);
    }
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.umask(0o077);
    check(
      process.getuid &&
        process.getuid() !== 0 &&
        process.argv.length === 3 &&
        !Object.keys(process.env).some((k) =>
          /^(BLUEBUBBLES_|ANDREA_BRIDGE_|ANDREA_TEXT_)/.test(k),
        ),
    );
    ownerReader(inheritedReaderSocket(), process.argv[2]);
  } catch {
    console.error('Private reader unavailable.');
    process.exitCode = 1;
  }
}
