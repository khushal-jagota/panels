import { tabStorage } from './support/tabStorage';
import { expect, it, vi } from 'vitest';

const posted = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async (_path: string, body: Record<string, unknown>) => { posted.push(body); throw new Error('stop after the post'); })
}));

import { ReviewReplyComposer } from '../src/lib/review/replyComposer.svelte';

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
});
