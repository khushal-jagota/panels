import { expect, test } from 'vitest';
import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
import { scratch_owner } from './worker_launch.ts';

const start = (identity: [string, string][]) =>
  ({
    conversation_id: 'conv_1',
    role_materials: { identity_environment_variables: identity },
  }) as unknown as ResolvedConversationStart;

// Risk: a Manager launches without a TMPDIR, or a conversation without its own tmux folder.
test('each conversation of staff names its own scratch folder', () => {
  expect(
    scratch_owner(
      start([
        ['PLAN_ACTOR', 'worker'],
        ['PLAN_TICKET_ID', 't_1'],
      ]),
    ),
  ).toBe('t_1');
  expect(
    scratch_owner(
      start([
        ['PLAN_ACTOR', 'manager'],
        ['PLAN_MANAGER_ID', 'm_1'],
      ]),
    ),
  ).toBe('m_1');
  expect(scratch_owner(start([['PLAN_ACTOR', 'chief']]))).toBe('conv_1');
  expect(
    scratch_owner(
      start([
        ['PLAN_ACTOR', 'reviewer'],
        ['PLAN_TICKET_ID', 't_1'],
      ]),
    ),
  ).toBe('conv_1');
  expect(
    scratch_owner(
      start([
        ['PLAN_ACTOR', 'subagent'],
        ['PLAN_TICKET_ID', 't_1'],
        ['PLAN_SUBAGENT_ID', 'subagent_1'],
      ]),
    ),
  ).toBe('subagent_1');
});
