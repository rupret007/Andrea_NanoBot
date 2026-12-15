// Standalone, self-thread-only entry point. No Andrea main process, model,
// message action dispatcher, webhook registration or production DB startup.
import Database from 'better-sqlite3';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { andreaSettings, startAndreaBridge } from './andrea-bridge.js';
import { resolveBlueBubblesConfig } from './channels/bluebubbles.js';
import {
  resolveBlueBubblesSelfThreadConfig,
  isConfiguredBlueBubblesSelfThreadAliasJid,
} from './bluebubbles-self-thread.js';
import { reserveAndreaNonce } from './db.js';
import { readEnvFile } from './env.js';

function check(value: unknown): asserts value {
  if (!value) throw new Error('Private self-thread pilot unavailable.');
}

export function pilotScope(
  settings: NonNullable<ReturnType<typeof andreaSettings>>,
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
      signal: AbortSignal.timeout(2500),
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

export function runReadPilot(root: string) {
  process.umask(0o077);
  const state = process.cwd();
  const owner = process.getuid?.();
  const folder = lstatSync(state);
  check(
    root &&
      realpathSync(root) !== realpathSync(state) &&
      folder.uid === owner &&
      (folder.mode & 0o077) === 0,
  );
  const file = lstatSync(join(state, '.env'));
  check(
    file.isFile() &&
      file.nlink === 1 &&
      file.uid === owner &&
      (file.mode & 0o777) === 0o600,
  );
  check(
    !Object.keys(process.env).some(
      (k) =>
        k.startsWith('BLUEBUBBLES_') ||
        k.startsWith('ANDREA_BRIDGE_') ||
        k.startsWith('ANDREA_TEXT_'),
    ),
  );
  const vars = readEnvFile([
    'ANDREA_BRIDGE_ENABLED',
    'ANDREA_BRIDGE_BIND',
    'ANDREA_BRIDGE_PEER',
    'ANDREA_BRIDGE_CHATS',
    'ANDREA_BRIDGE_KEY',
    'ANDREA_BRIDGE_SEND',
    'ANDREA_TEXT_APPROVAL_KEY',
    'ANDREA_TEXT_OWNER',
  ]);
  check(
    !vars.ANDREA_TEXT_APPROVAL_KEY &&
      !vars.ANDREA_TEXT_OWNER &&
      (!vars.ANDREA_BRIDGE_SEND || vars.ANDREA_BRIDGE_SEND === '0'),
  );
  const settings = andreaSettings(vars);
  if (!settings) return null;
  const load = () =>
    pilotScope(
      settings,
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
  load();
  const filename = join(state, 'read-nonces.sqlite');
  const existing = lstatSync(filename, { throwIfNoEntry: false });
  if (existing) {
    check(
      existing.isFile() &&
        existing.nlink === 1 &&
        existing.uid === owner &&
        (existing.mode & 0o077) === 0,
    );
  }
  const ledger = new Database(filename);
  ledger.pragma('synchronous = FULL');
  try {
    const server = startAndreaBridge(
      {
        isConnected: () =>
          pilotConnected(
            readEnvFile(
              ['BLUEBUBBLES_CONTROL_PORT', 'BLUEBUBBLES_CONTROL_TOKEN'],
              root,
            ),
          ),
      },
      {
        settings,
        resolve: load,
        reserve: (n, t) => reserveAndreaNonce(n, t, ledger),
      },
    );
    check(server);
    server.once('close', () => ledger.close());
    return server;
  } catch (error) {
    ledger.close();
    throw error;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    runReadPilot(process.argv[2]);
  } catch {
    console.error('Private self-thread pilot unavailable.');
    process.exitCode = 1;
  }
}
