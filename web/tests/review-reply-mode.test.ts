import { tabStorage } from './support/tabStorage';
import { expect, it, vi } from 'vitest';

const posted = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async (_path: string, body: Record<string, unknown>) => { posted.push(body); throw new Error('stop after the post'); })
}));

import { ReviewReplyComposer } from '../src/lib/review/replyComposer.svelte';
import { hearAnswers } from '../src/lib/htmlAnswersKept.svelte';
import { offerAnswers, replyAnswers } from '../src/lib/replyAnswers.svelte';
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

  // The direct press above does not cover a typed reply with answers from two messages.
  const pair = new ReviewReplyComposer({
    draftKey: 'both', attachmentDraftId: 'both', owner: { kind: 'ticket', id: 'both' },
    destination: () => 'both', legacyConversationId: 'both'
  });
  for (const sequence of [4, 8]) {
    const scope = 'form-' + sequence;
    offerAnswers({conversationId:'both', sequence, place:0, scope, page:'size'});
    hearAnswers(scope, 'size', '', {panels:'answers', title:'', fields:[['Size',[String(sequence)]]],
      initial:[], form:1, hidden:[]}, () => {});
  }
  pair.ready = true;
  // A read mark or a reply in words can finish a message with a blank form.
  // Sending just one form must leave the other form and any draft in reach.
  const work = pair.work;
  const [four, eight] = [4, 8].map(sequence => ({ sequence, place: 0 }));
  const form = (page: typeof four, edited: boolean) => work.forms.set(String(page!.sequence), { ...page!, edited });
  form(four!, false);
  form(eight!, false);
  expect(work.waitsAfter([])).toBe(false);
  expect(work.waitsAfter([four!])).toBe(true);
  expect(work.waitsAfter([four!], false, 4), 'the first message has no other form').toBe(false);
  expect(work.waitsAfter([four!], true)).toBe(false);
  form(eight!, true);
  expect(work.waitsAfter([four!], true)).toBe(true);
  expect(work.waitsAfter([four!, eight!])).toBe(false);
  pair.text = 'Print both.';
  expect(work.waitsAfter([four!, eight!])).toBe(true);
  expect(work.waitsAfter([four!, eight!], true)).toBe(false);
  form(eight!, false);
  await pair.send(8, [2, 4, 8], replyAnswers('both', [2, 4, 8]));
  await vi.waitFor(() => expect(posted).toHaveLength(3));
  expect(posted[2]).toMatchObject({
    owner_finished_sequences:[2,4,8], owner_read_through_sequence:0,
    answers_pages:[{sequence:4,place:0,fields:[['Size',['4']]]},{sequence:8,place:0,fields:[['Size',['8']]]}],
    content:[{piece:'text',text:'Print both.\n\nAnswers:\n- Size: 4\n\nAnswers:\n- Size: 8'}]
  });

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
