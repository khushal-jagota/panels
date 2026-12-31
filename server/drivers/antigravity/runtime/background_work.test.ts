import { expect, test } from 'vitest';
import { antigravity_background_task_description } from './background_work.ts';

// Risk: a subagent launch acknowledgment or ordinary shell tool becomes a false background task.
test('only an explicit async command supplies a background candidate', () => {
  const update = {
    sessionUpdate: 'tool_call' as const,
    toolCallId: 'async-command',
    title: 'sleep 45; echo REGULAR_STAFF_ASYNC_DONE',
    status: 'in_progress' as const,
    kind: 'execute' as const,
  };
  expect(
    antigravity_background_task_description({
      ...update,
      rawInput: { CommandLine: update.title, WaitMsBeforeAsync: 500 },
    }),
  ).toBe(update.title);
  expect(
    antigravity_background_task_description({
      ...update,
      rawInput: { CommandLine: 'echo foreground' },
    }),
  ).toBeNull();
  expect(
    antigravity_background_task_description({
      ...update,
      kind: 'other',
      rawInput: { Prompt: 'SUBAGENT_DONE', Role: 'Probe', TypeName: 'self' },
    }),
  ).toBeNull();
});
