import { tabStorage } from './support/tabStorage';
import { expect, it, vi } from 'vitest';

const posted = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async (_path: string, body: Record<string, unknown>) => { posted.push(body); throw new Error('stop after the post'); })
}));

import { ReviewReplyComposer } from '../src/lib/review/replyComposer.svelte';
import { sendAnswers } from '../src/lib/sendAnswers';
import { watchQueue } from '../src/lib/review/queueWatch';
import { sentMessageLedgerFor } from '../src/lib/conversation/sentMessages/ledger.svelte';

it('posts a review reply as a steer that never waits on the running turn', async () => {
  tabStorage();
  const composer = new ReviewReplyComposer({
    draftKey: 'review-mode-test', attachmentDraftId: 'review-mode-test', owner: { kind: 'chief', id: 'chief' },
    destination: () => 'conversation-1'
  });
  composer.ready = true;
  composer.text = 'Use Postgres, please.';
  await composer.send(3, [3]);
  await vi.waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toMatchObject({ mode: 'steer', owner_read_through_sequence: 3, owner_finished_sequences: [3] });
  expect(composer.replies[0]?.queueWhilePending).toBe(false);

  // Risk: the answers of one message end every message of the agent.
  const owner = { kind: 'manager', id: 'answers' } as const;
  void sendAnswers(owner, 'Size: Small', { conversationId: 'conversation-1', sequence: 5, page: { sequence: 5, place: 0, fields: [['Size', ['Small']]] } });
  await vi.waitFor(() => expect(posted).toHaveLength(2));
  expect(posted[1]).toMatchObject({ owner_read_through_sequence: 0, owner_finished_sequences: [5] });

  // Risk: each of 30 unread messages opens a live feed of the same conversation.
  vi.stubGlobal('fetch', () => new Promise(() => undefined));
  const ledger = sentMessageLedgerFor({ kind: 'chief', id: 'chief' });
  const watch = () => watchQueue('shared', ledger);
  const first = watch(), second = watch();
  expect(second.refresh).toBe(first.refresh);
  first.close();
  const third = watch();
  expect(third.refresh, 'the feed stays while a box is open').toBe(second.refresh);
  second.close();
  third.close();
  const later = watch();
  expect(later.refresh, 'a closed feed is not used again').not.toBe(first.refresh);
  later.close();
  vi.unstubAllGlobals();
});
