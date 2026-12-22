import { refuseDatabase, tabStorage } from './support/tabStorage';
import { expect, it, vi } from 'vitest';

vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()),
  postOwnerSend: vi.fn(async () => ({ fate: 'queued', queue_position: 1, conversation_id: 'conversation-1' }))
}));

// The composer lives in a card. No card is drawn here.
vi.mock('svelte', async (original) => ({ ...(await original<typeof import('svelte')>()), onDestroy: () => undefined }));

import { messageDraftKey, textDraft } from '../src/lib/conversation/composerDraft';
import { ReviewReplyComposer } from '../src/lib/review/replyComposer.svelte';
import { sentMessageLedgerFor } from '../src/lib/conversation/sentMessages/ledger.svelte';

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

// A saved draft that could not be read is still there. A later save of the box must not replace it.
it('keeps a saved draft file that it could not read, and brings it back with the next change', async () => {
  tabStorage();
  const options = {
    draftKey: 'review-unread-test', attachmentDraftId: 'review-unread-test', owner: { kind: 'chief' as const, id: 'chief' },
    destination: () => 'conversation-1', attemptKey: 'review-unread-attempts', attemptMetadataKey: 'review-unread-meta'
  };
  const file = (file_name: string) => ({ piece: 'file' as const, data: 'aGVsbG8=', media_type: 'text/plain', file_name });
  const { saveReviewDraft } = await import('../src/lib/review/messages');
  expect(await saveReviewDraft(options.attachmentDraftId, [file('kept.txt')])).toBe(true);
  vi.resetModules();
  const { reviewReplyComposer } = await import('../src/lib/review/replyComposer.svelte');
  const { readReviewDraft } = await import('../src/lib/review/messages');
  const allow = refuseDatabase();
  const composer = reviewReplyComposer(options);
  const close = composer.mount();
  await vi.waitFor(() => expect(composer.ready).toBe(true));
  expect(String(composer.error)).toContain('could not be read');
  allow();
  composer.files = [{ id: 9, fileName: 'new.txt', mediaType: 'text/plain', byteCount: 5, data: 'aGVsbG8=' }];
  await vi.waitFor(() => expect(composer.files.map(entry => entry.fileName)).toEqual(['kept.txt', 'new.txt']));
  await vi.waitFor(async () => expect((await readReviewDraft(options.attachmentDraftId)).map(piece => 'file_name' in piece && piece.file_name))
    .toEqual(['kept.txt', 'new.txt']));
  close();
});
