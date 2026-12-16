"""Same-user synthetic macOS smoke test. No launch job or TCP listener."""

import fcntl
import os
from pathlib import Path
import shutil
import signal
import socket

WORKER = """
import { inheritedReaderSocket, readerClient, serveReader }
  from './dist/andrea-reader-link.js';
import assert from 'node:assert/strict';

const socket = inheritedReaderSocket();
const chat = 'bb:iMessage;-;self';
if (process.argv[1] === 'owner') {
  serveReader(socket, async (target, request) => {
    assert.equal(target, chat);
    if (request.op === 'health') return {connected: true, writeConfigured: false};
    if (request.op === 'find_chat')
      return [{chatJid: chat, name: request.query, isGroup: false}];
    return Array.from({length: 30}, (_, i) => ({
      id: 'bb:' + i, timestamp: new Date(i * 1000).toISOString(),
      author: 'Me', text: 'x'.repeat(10000), fromMe: true,
    }));
  });
} else {
  const call = readerClient(socket, chat);
  assert.deepEqual(await call({op:'health'}), {connected:true, writeConfigured:false});
  const hits = await call({op:'find_chat', query:'Fixture'});
  const rows = await call({op:'read_chat', chat:hits[0].chatJid});
  assert.equal(rows.length, 30);
  assert.ok(rows.every((row, i) => row.id === 'bb:' + i));
  await assert.rejects(call({op:'send_text'}));
  await assert.rejects(call({op:'read_chat', chat:'bb:iMessage;+;other'}));
  socket.end();
}
"""


def main():
    node = shutil.which("node")
    if not node or os.getuid() == 0:
        raise SystemExit("Run unprivileged with Node 22 on PATH.")
    os.chdir(Path(__file__).resolve().parents[1])
    pids = []
    left, right = socket.socketpair()
    with left, right:
        for role, endpoint in (("owner", left), ("signer", right)):
            source = fcntl.fcntl(endpoint, fcntl.F_DUPFD_CLOEXEC, 10)
            try:
                pids.append(os.posix_spawn(
                    node, [node, "--input-type=module", "-e", WORKER, role],
                    {"PATH": "/usr/bin:/bin"},
                    file_actions=[(os.POSIX_SPAWN_DUP2, source, 3)],
                ))
            finally:
                os.close(source)
    signal.alarm(25)
    results = [os.waitpid(pid, 0)[1] for pid in pids]
    signal.alarm(0)
    if any(results):
        raise SystemExit("Synthetic link failed.")
    print("Synthetic link passed.")


if __name__ == "__main__":
    main()
