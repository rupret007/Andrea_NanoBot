import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const source = readFileSync('src/index.ts', 'utf8');

it('rejects a send inferred from an interpreted paraphrase', () => {
  const handler = source
    .split('const tryHandleMessageActionFollowup = async')[1]
    ?.split('const messageAction = resolveMessageActionForFollowup')[0];
  expect(handler).toBeDefined();
  expect(handler).toMatch(
    /operation = interpretMessageActionFollowup\(interpretedCommandText\);[\s\S]*?if \(operation\?\.kind === 'send'\) return false;/,
  );
});

it('checks the queued authorization fence before group dispatch', () => {
  const handler = source
    .split('const tryHandleApprovedGroupSend = async')[1]
    ?.split('const tryHandleMessageActionFollowup = async')[0];
  expect(handler).toBeDefined();
  expect(handler).toMatch(
    /if \(\s*!.?validateMessagingOutboundAuthorizationFence\(\s*queuedMessagingAuthorizationFence,\s*\)\.ok\s*\) \{[\s\S]*?return true;[\s\S]*?runOwnerGroupSend\(/,
  );
});
