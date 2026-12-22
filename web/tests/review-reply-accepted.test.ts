// @vitest-environment happy-dom
import { refuseDatabase, tabStorage } from './support/tabStorage';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async () => ({ fate: 'queued', queue_position: 1, conversation_id: 'conversation-1' }))
}));

// The composer lives in a card. No card is drawn here.
vi.mock('svelte', async (original) => ({ ...(await original<typeof import('svelte')>()), onDestroy: () => undefined }));

import { messageDraftKey, textDraft } from '../src/lib/conversation/composerDraft';
import { ReviewReplyComposer } from '../src/lib/review/replyComposer.svelte';
import { sentMessageLedgerFor } from '../src/lib/conversation/sentMessages/ledger.svelte';

// Reads of the queue and the record find no server here.
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); })); });

// A reply that home holds for a busy agent is done at acceptance: the composer counts it as
// sent, and the ledger keeps it as held for the conversation, not as a reply still going.
it('ends a queued reply at acceptance and keeps it as held in the ledger', async () => {
  tabStorage();
  const composer = new ReviewReplyComposer({
    draftKey: 'review-accepted-test', attachmentDraftId: 'review-accepted-test', owner: { kind: 'chief', id: 'chief' },
    destination: () => 'conversation-1', attemptKey: 'review-accepted-attempts', attemptMetadataKey: 'review-accepted-meta'
  });
  composer.ready = true;
  const page = textDraft(messageDraftKey({ kind: 'chief', id: 'chief' }));
  page.text = 'Use Postgres, please.';
  expect(composer.text).toBe(page.text);
  await composer.send(3);
  await vi.waitFor(() => expect(composer.accepted).toEqual({ through: 3 }));
  expect(page.text).toBe('');
  expect(composer.replies).toEqual([]);
  expect(composer.sending).toBe(false);
  expect(sentMessageLedgerFor({ kind: 'chief', id: 'chief' }).messages.map(message => [message.sentFrom, message.fate.kind]))
    .toEqual([['review-accepted-test', 'held']]);
});

// A saved draft that could not be read is still there, so the box cannot be saved. A refused reply
// then stays above the box, once, and a later save of the box brings the saved file back.
it('keeps an unread draft file and a refused reply, and brings both back when the browser can read', async () => {
  tabStorage();
  const options = {
    draftKey: 'review-unread-test', attachmentDraftId: 'review-unread-test', owner: { kind: 'chief' as const, id: 'chief' },
    destination: () => 'conversation-1', attemptKey: 'review-unread-attempts', attemptMetadataKey: 'review-unread-meta'
  };
  const pending = (id: number, fileName: string) => ({ id, fileName, mediaType: 'text/plain', byteCount: 5, data: 'aGVsbG8=' });
  const { saveReviewDraft } = await import('../src/lib/review/messages');
  expect(await saveReviewDraft(options.attachmentDraftId,
    [{ piece: 'file', data: 'aGVsbG8=', media_type: 'text/plain', file_name: 'kept.txt' }])).toBe(true);
  vi.resetModules();
  const { reviewReplyComposer } = await import('../src/lib/review/replyComposer.svelte');
  const { readReviewDraft } = await import('../src/lib/review/messages');
  const { postOwnerSend } = await import('../src/lib/conversation/ownerSend');
  const allow = refuseDatabase();
  const composer = reviewReplyComposer(options);
  const close = composer.mount();
  await vi.waitFor(() => expect(composer.ready).toBe(true));

  vi.mocked(postOwnerSend).mockResolvedValueOnce({ fate: 'refused', refusal_reason: 'x', reason: 'busy', conversation_id: 'conversation-1' } as never);
  composer.text = 'hello';
  await composer.send(3);
  await vi.waitFor(() => expect(composer.messagesAboveTheBox).toHaveLength(1));
  const opens = vi.mocked(indexedDB.open).mock.calls.length;
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(vi.mocked(indexedDB.open).mock.calls.length).toBe(opens);
  expect([composer.text, composer.messagesAboveTheBox.length]).toEqual(['', 1]);
  expect(String(composer.error)).toContain('could not be read');

  allow();
  composer.files = [pending(9, 'one.txt')];
  composer.files = [...composer.files, pending(10, 'two.txt')];
  const names = ['kept.txt', 'one.txt', 'two.txt'];
  await vi.waitFor(() => expect(composer.files.map(entry => entry.fileName)).toEqual(names));
  await vi.waitFor(async () => expect((await readReviewDraft(options.attachmentDraftId)).map(piece => 'file_name' in piece && piece.file_name)).toEqual(names));
  expect(await composer.edit(composer.messagesAboveTheBox[0]!)).toBe(true);
  expect([composer.text, composer.messagesAboveTheBox.length]).toEqual(['hello', 0]);
  close();
});
