import { expect, test, vi } from 'vitest';
import type { ConversationRecord } from '../record/contracts.ts';
import type { Message } from './contracts.ts';
import { ConversationState } from './state.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import { update_interrupted_work } from './update_preparation.ts';

test('interruption filters active and background work by the stored destination', () => {
  const changed = new ConversationState({ backend_key: 'codex' } as ConversationRecord, {
    queue: () => [],
    whole_queue: () => [],
    awaits_steer_answer: () => false,
  });
  const unchanged = new ConversationState({ backend_key: 'codex' } as ConversationRecord, {
    queue: () => [],
    whole_queue: () => [],
    awaits_steer_answer: () => false,
  });
  const background = new ConversationState({ backend_key: 'codex' } as ConversationRecord, {
    queue: () => [],
    whole_queue: () => [],
    awaits_steer_answer: () => false,
  });
  // A home knows thousands of idle conversations, so none of them may cost a read of its own.
  const read_queue = vi.fn(() => []);
  const idle = new ConversationState({ backend_key: 'codex' } as ConversationRecord, {
    queue: read_queue,
    whole_queue: read_queue,
    awaits_steer_answer: () => read_queue().length > 0,
  });
  const queued = new ConversationState({ backend_key: 'codex' } as ConversationRecord, {
    queue: () => [{} as Message],
    whole_queue: () => [],
    awaits_steer_answer: () => false,
  });
  const steered = new ConversationState({ backend_key: 'codex' } as ConversationRecord, {
    queue: () => [],
    whole_queue: () => [],
    awaits_steer_answer: () => true,
  });
  changed.phase = 'starting';
  unchanged.phase = 'starting';
  const conversations = new Map([
    ['changed', changed],
    ['unchanged', unchanged],
    ['background', background],
    ['idle', idle],
    ['queued', queued],
    ['steered', steered],
  ]);
  const host = {
    conversations,
    options: {
      store: {
        start_admission_database: { read: () => ['queued', 'steered'] },
        read_live_background_task_ids: () => new Set(['background']),
        update_work_metadata: () =>
          new Map([
            ['changed', ['Changed agent', 'linux']],
            ['unchanged', ['Unchanged agent', 'darwin']],
            ['background', ['Background agent', 'linux']],
            ['queued', ['Changed agent', 'linux']],
            ['steered', ['Steered agent', 'darwin']],
          ]),
      },
    },
  } as unknown as SqliteProcessConversationSystem;
  expect(update_interrupted_work(host, ['linux'])).toEqual([
    'Changed agent',
    'Background agent',
    'Changed agent',
  ]);
  expect(update_interrupted_work(host)).toEqual([
    'Changed agent',
    'Unchanged agent',
    'Background agent',
    'Changed agent',
    'Steered agent',
  ]);
  expect(read_queue).not.toHaveBeenCalled();
});
