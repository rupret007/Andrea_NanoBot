// Standalone, self-thread-only entry point. No Andrea main process, model,
// message action dispatcher, webhook registration or production DB startup.
import Database from 'better-sqlite3';
import { lstatSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { andreaSettings, startAndreaBridge } from './andrea-bridge.js';
import { inheritedReaderSocket, readerClient } from './andrea-reader-link.js';
import { reserveAndreaNonce } from './db.js';
import { readEnvFile } from './env.js';

function check(value: unknown): asserts value {
  if (!value) throw new Error('Private self-thread pilot unavailable.');
}

export function runReadPilot() {
  process.umask(0o077);
  const state = process.cwd();
  const owner = process.getuid?.();
  const folder = lstatSync(state);
  check(
    owner !== undefined &&
      owner !== 0 &&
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
  check(
    settings.chats.length === 1 && settings.chats[0].startsWith('iMessage;-;'),
  );
  const link = inheritedReaderSocket();
  const reader = readerClient(link, 'bb:' + settings.chats[0]);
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
        isConnected: async () => false,
      },
      {
        settings,
        reader,
        reserve: (n, t) => reserveAndreaNonce(n, t, ledger),
      },
    );
    check(server);
    link.once('close', () => server.close());
    server.once('close', () => {
      link.destroy();
      ledger.close();
    });
    return server;
  } catch (error) {
    link.destroy();
    ledger.close();
    throw error;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    check(process.argv.length === 2);
    runReadPilot();
  } catch {
    console.error('Private self-thread pilot unavailable.');
    process.exitCode = 1;
  }
}
