import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  runActionPreflight,
  type ActionPreflightInput,
} from './action-preflight.js';
import { _closeDatabase, _initTestDatabase } from './db.js';

function preflight(
  actionSummary: string,
  overrides: Partial<ActionPreflightInput> = {},
) {
  return runActionPreflight({
    actionSummary,
    actionType: 'calendar_write',
    channel: 'telegram',
    persist: false,
    ...overrides,
  });
}

describe('action preflight object clarity', () => {
  beforeAll(() => _initTestDatabase());
  afterAll(() => _closeDatabase());

  it.each([
    'add it at 3pm',
    'add it at 11:30 AM',
    'add it on Fri',
    'move it to on monday',
    'move it to Friday',
    'move it to friday',
    'schedule it Tomorrow',
    'schedule it TODAY',
    'move it to tonight',
    'schedule it for March 21st, 2027',
    'schedule it for 3/21/27',
    'schedule it for 2027-03-21',
    'rename it "Band practice"',
    'rename it “Band practice”',
    'move it ("Band practice")',
    'move that meeting',
    'cancel this event',
  ])(
    'recognizes the object but still requires calendar approval for %s',
    (summary) => {
      const result = preflight(summary);
      expect(result.checks).toContainEqual(
        expect.objectContaining({ checkId: 'object_clarity', status: 'pass' }),
      );
      expect(result.verdict).toBe('request_approval');
    },
  );

  it.each([
    'remind me that the gig is at 8',
    'remind me that the gig starts soon',
    'tell them that practice was cancelled',
    'it is time to practice',
    "it's raining outside",
    'It’s late',
  ])('allows a reminder with no unresolved referent for %s', (summary) => {
    const result = preflight(summary, { actionType: 'reminder' });
    expect(result.checks).toContainEqual(
      expect.objectContaining({ checkId: 'object_clarity', status: 'pass' }),
    );
    expect(result.verdict).toBe('proceed');
  });

  it.each([
    'add that to my calendar',
    'move it to the calendar',
    'move this event there',
    'remind me that I need it',
    'it is time to move those',
  ])('still asks for clarification for %s', (summary) => {
    const result = preflight(summary);
    expect(result.checks).toContainEqual(
      expect.objectContaining({ checkId: 'object_clarity', status: 'fail' }),
    );
    expect(result.verdict).toBe('clarify');
  });

  it('requires approval for a specific message_send without approval', () => {
    expect(
      preflight('send it to Mom', { actionType: 'message_send' }).verdict,
    ).toBe('request_approval');
  });

  it('clarifies an ambiguous message_send before requesting approval', () => {
    expect(preflight('send it', { actionType: 'message_send' }).verdict).toBe(
      'clarify',
    );
    const afterApproval = preflight('send it', {
      actionType: 'message_send',
      hasExplicitUserApproval: true,
      approvedCapability: 'messages.send.telegram',
    });
    expect(afterApproval.verdict).toBe('clarify');
  });

  it('respects an explicit clarity override in either direction', () => {
    const unclear = preflight('add it at 3pm', { objectClear: false });
    expect(unclear.checks).toContainEqual(
      expect.objectContaining({ checkId: 'object_clarity', status: 'fail' }),
    );
    expect(unclear.verdict).toBe('clarify');
    expect(preflight('add that', { objectClear: true }).verdict).toBe(
      'request_approval',
    );
  });
});
