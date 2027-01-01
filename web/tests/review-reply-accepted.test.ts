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
import { postOwnerSend } from '../src/lib/conversation/ownerSend';
import { lateDraftKey } from '../src/lib/outbox/drafts';
import { gatherLateDrafts } from '../src/lib/review/lateDrafts';
import { ReviewReplyComposer, reviewReplyComposer } from '../src/lib/review/replyComposer.svelte';
import { sentMessageLedgerFor } from '../src/lib/conversation/sentMessages/ledger.svelte';

// Reads of the queue and the record find no server here.
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); })); });

it('ends a queued reply at acceptance and keeps it as held in the ledger', async () => {
  tabStorage();
  const composer = new ReviewReplyComposer({
    draftKey: 'review-accepted-test', attachmentDraftId: 'review-accepted-test', owner: { kind: 'chief', id: 'chief' },
    destination: () => 'conversation-1'
  });
  composer.ready = true;
  const page = textDraft(messageDraftKey({ kind: 'chief', id: 'chief' }));
  page.text = 'Use Postgres, please.';
  expect(composer.text).toBe(page.text);
  await composer.send(0, [3]);
  await vi.waitFor(() => expect(composer.accepted).toEqual({ through: 0, finished: [3] }));
  expect(page.text).toBe('');
  expect(composer.replies).toEqual([]);
  expect(composer.sending).toBe(false);
  expect(sentMessageLedgerFor({ kind: 'chief', id: 'chief' }).messages.map(message => [message.sentFrom, message.fate.kind]))
    .toEqual([['review-accepted-test', 'held']]);

  // Risk: the box of a new message joins the one box while its reply is on its way. The reply must
  // still arrive, its words must not stand in the one box too, and a refusal must bring them back there.
  const owner = { kind: 'manager' as const, id: 'joins' };
  const box = async (sequence?: number) => {
    const draftKey = 'review-draft:joins' + (sequence === undefined ? '' : `:${sequence}`);
    const composer = reviewReplyComposer({ draftKey, attachmentDraftId: draftKey, owner, destination: () => 'conversation-1',
      legacyConversationId: 'conversation-1', ...(sequence === undefined ? {} : { textKey: lateDraftKey(messageDraftKey(owner), sequence) }) });
    const close = composer.mount();
    await vi.waitFor(() => expect(composer.ready).toBe(true));
    return { composer, close };
  };
  const { composer: one, close } = await box();
  one.text = 'Half a reply';
  const joinsWhileSending = async (sequence: number, words: string) => {
    let answer!: (sent: unknown) => void;
    vi.mocked(postOwnerSend).mockReturnValueOnce(new Promise(resolve => { answer = resolve as typeof answer; }));
    const late = await box(sequence);
    late.composer.text = words;
    void late.composer.send(0, [sequence]);
    late.close();
    await gatherLateDrafts(owner, []);
    await vi.waitFor(() => expect(one.sentFromOwnBoxes([sequence]).map(({ content }) => content)).toEqual([[{ piece: 'text', text: words }]]));
    expect(one.text).toBe('Half a reply');
    return answer;
  };
  (await joinsWhileSending(6, 'On its way.'))({ fate: 'queued', queue_position: 1, conversation_id: 'conversation-1' });
  await vi.waitFor(() => expect(one.finishedByLateBoxes).toEqual([6]));
  expect([one.text, one.accepted]).toEqual(['Half a reply', null]);
  (await joinsWhileSending(7, 'Comes back.'))({ fate: 'refused', refusal_reason: 'x', reason: 'busy', conversation_id: 'conversation-1' });
  await vi.waitFor(() => expect(one.returnedNote).toContain('Busy'));
  expect(one.text).toBe('Half a reply\n\nComes back.');
  expect(one.finishedByLateBoxes).toEqual([6]);
  close();
});

// A saved draft that could not be read is still there, so the box cannot be saved. A refused reply
// then stays above the box, once, and a later save of the box brings the saved file back.
it('keeps an unread draft file and a refused reply, and brings both back when the browser can read', async () => {
  tabStorage(true);
  const options = {
    draftKey: 'review-unread-test', attachmentDraftId: 'review-unread-test', owner: { kind: 'chief' as const, id: 'chief' },
    destination: () => 'conversation-1'
  };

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
  const { attachmentUploadAdapter } = await import('../src/lib/conversation/attachmentUploads/adapter');
  const status = (filename: string) => ({ upload_id: filename, filename, state: 'ready' as const, destination: composer.uploadDestination,
    byte_count: 5, received_bytes: 5, media_type: 'text/plain', expires_at: 999999, error: null });
  vi.spyOn(attachmentUploadAdapter, 'reserve').mockImplementation(async (_, file) => status(file.name));
  const transfer = vi.spyOn(attachmentUploadAdapter, 'transfer').mockImplementation(async id => status(id));
  const reply = composer.messagesAboveTheBox[0]!;
  // An older refused message can still carry inline image bytes.
  reply.content = [...reply.content, { piece: 'image', data: 'aGVsbG8=', media_type: 'image/png', file_name: 'proof.png' }];
  expect(await composer.edit(reply)).toBe(true);
  await vi.waitFor(() => expect(composer.uploads.map(file => file.phase)).toEqual(['ready', 'ready']));
  expect(await readReviewDraft(options.attachmentDraftId)).toEqual([]);
  expect([composer.text, composer.messagesAboveTheBox.length]).toEqual(['hello', 0]);
  await (await import('../src/lib/outbox/drafts')).flushDrafts();
  close();
  window.dispatchEvent(new Event('pagehide'));
  vi.resetModules();
  await (await import('../src/lib/outbox/drafts')).openDraft(composer.textKey);
  const { openAttachmentDraft } = await import('../src/lib/conversation/attachmentUploads/uploads');
  expect(openAttachmentDraft(composer.textKey).map(file => file.uploadId)).toEqual(['kept.txt', 'proof.png']);
  expect(transfer).toHaveBeenCalledTimes(2);

  // Risk: a late message has a box of its own. A reload leaves no card with that box, so its words
  // and files would stay in the browser unseen.
  const { textDraft: draftOf } = await import('../src/lib/conversation/composerDraft');
  const { lateDraftKey, flushDrafts } = await import('../src/lib/outbox/drafts');
  const { publishAttachmentDraft } = await import('../src/lib/conversation/attachmentUploads/uploads');
  const late = lateDraftKey(composer.textKey, 7), live = lateDraftKey(composer.textKey, 9);
  draftOf(late).text = 'late words';
  draftOf(live).text = 'still typing';
  publishAttachmentDraft(late, [{ ...openAttachmentDraft(composer.textKey)[0]!, id: 1, fileKey: 'late', uploadId: 'late.txt' }]);
  await flushDrafts();
  window.dispatchEvent(new Event('pagehide'));
  vi.resetModules();
  const { gatherLateDrafts } = await import('../src/lib/review/lateDrafts');
  const again = await import('../src/lib/conversation/composerDraft');
  await gatherLateDrafts(options.owner, [9]);
  await gatherLateDrafts(options.owner, [9]);
  expect(again.textDraft(composer.textKey).text).toBe('hello\n\nlate words');
  expect((await import('../src/lib/conversation/attachmentUploads/uploads')).openAttachmentDraft(composer.textKey).map(file => file.uploadId))
    .toEqual(['kept.txt', 'proof.png', 'late.txt']);
  expect([again.textDraft(late).text, again.textDraft(live).text]).toEqual(['', '']);
  await (await import('../src/lib/outbox/drafts')).openDraft(live);
  expect(again.textDraft(live).text).toBe('still typing');

  // After a reload the chat can open before Review. Another tab still holds its own reply.
  const main = composer.textKey;
  const saved = await import('../src/lib/outbox/drafts');
  const photo = { ...openAttachmentDraft(main)[1]!, fileKey: 'new', fileName: 'new.png', uploadId: 'new.png', mediaType: 'image/png' };
  await saved.saveDraft(late, { words: 'new reply', files: [photo] });
  await (await import('../src/lib/outbox/draftPieces')).saveVoiceRecording(late,
    { blob: new Blob(['sound']), mediaType: 'audio/webm', keptMs: 1500 });
  await saved.flushDrafts();
  window.dispatchEvent(new Event('pagehide'));
  vi.resetModules();
  const other = await import('../src/lib/conversation/composerDraft');
  await (await import('../src/lib/outbox/drafts')).openDraft(live);
  vi.resetModules();
  vi.doUnmock('svelte');
  const { mount, unmount } = await import('svelte');
  const { default: Chat } = await import('./fixtures/ComposerWithQueryClient.svelte');
  const { attachmentUploadAdapter: adapter } = await import('../src/lib/conversation/attachmentUploads/adapter');
  vi.spyOn(adapter, 'status').mockImplementation(async id => ({ ...status(id), media_type: id.endsWith('.png') ? 'image/png' : 'text/plain' }));
  for (let visit = 0; visit < 2; visit++) {
    const chat = mount(Chat, { target: document.body, props: { draftKey: main, onSend: async () => 'accepted' as const } });
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLTextAreaElement>('[data-conversation-input]')?.value).toBe('hello\n\nlate words\n\nnew reply');
      expect([...document.querySelectorAll('.chat-att-name')].map(tile => tile.textContent))
        .toEqual(['kept.txt', 'proof.png', 'late.txt', 'new.png']);
      expect(document.querySelectorAll('[data-voice-retry]')).toHaveLength(1);
    });
    expect(other.textDraft(live).text).toBe('still typing');
    await unmount(chat);
  }

  // Risk: the send of a late card left its words saved in that card's draft, so a reload before the
  // answer gave them back to send again.
  {
    tabStorage();
    vi.resetModules();
    const { ReviewReplyComposer } = await import('../src/lib/review/replyComposer.svelte');
    const { postOwnerSend } = await import('../src/lib/conversation/ownerSend');
    const { lateDraftKey, flushDrafts, draftPrefix } = await import('../src/lib/outbox/drafts');
    const { list } = await import('../src/lib/outbox/storage');
    const { sentMessageLedgerFor: ledgerFor } = await import('../src/lib/conversation/sentMessages/ledger.svelte');
    const owner = { kind: 'chief' as const, id: 'chief' }, main = messageDraftKey(owner), late = lateDraftKey(main, 7);
    vi.mocked(postOwnerSend).mockReset().mockReturnValue(new Promise(() => undefined));
    const composer = new ReviewReplyComposer({ draftKey: 'review-late-test', attachmentDraftId: 'review-late-test', owner,
      destination: () => 'conversation-1', textKey: late });
    composer.ready = true;
    // The first takes the empty line. The second waits behind it, which is another way in.
    for (const [index, words] of ['First reply.', 'Second reply.'].entries()) {
      composer.text = words;
      await flushDrafts();
      expect(await list(draftPrefix(late))).toHaveLength(1);
      // The last keys are still on their way to the disk at the press.
      for (let key = 0; key < 50; key++) composer.text = words + ' '.repeat(key % 2);
      composer.text = words;
      void composer.send(3);
      await vi.waitFor(() => expect(ledgerFor(owner).messages).toHaveLength(index + 1));
      await flushDrafts();
      expect(await list(draftPrefix(late)), words).toEqual([]);
    }
    window.dispatchEvent(new Event('pagehide'));
    vi.resetModules();
    await (await import('../src/lib/review/lateDrafts')).gatherLateDrafts(owner, []);
    expect((await import('../src/lib/conversation/composerDraft')).textDraft(main).text).toBe('');
  }
  await comparesWithTheField();
});

// Risk: a second copy covers words that are back, or the only copy of words that are not back goes away.
async function comparesWithTheField(): Promise<void> {
  const { flushSync, mount, unmount } = await import("svelte");
  const { default: UpdatePause } = await import("../src/components/UpdatePause.svelte");
  const { recoveredDrafts } = await import("../src/lib/updates/handoff");
  const words = "Order the ferns.\nAsk Alex ☕";
  // The public app saved the entry like this. The picture stands before the field only after the restart.
  const saved = { id: "#/chat:#app > div:nth-child(1) > textarea:nth-child(1)", route: "#/chat",
    selector: "#app > div:nth-child(1) > textarea:nth-child(1)", label: "Write a message", value: words };
  const box = () => document.querySelector<HTMLTextAreaElement>("[data-update-recovered-drafts] textarea")?.value;
  vi.useFakeTimers();
  try {
    for (const [field, route, copy] of [[words, "#/chat", undefined], ["", "#/chat", words], [words + ".", "#/chat", words],
      [words + " ", "#/chat", words], [words, "#/other", words]] as const) {
      location.hash = route;
      document.body.innerHTML = `<div id="app"><div><img alt=""><textarea placeholder="Write a message"></textarea></div></div>`;
      recoveredDrafts.set([saved]);
      const page = mount(UpdatePause, { target: document.body });
      flushSync();
      // The words come back after the first look.
      vi.advanceTimersByTime(400);
      document.querySelector<HTMLTextAreaElement>("#app textarea")!.value = field;
      vi.advanceTimersByTime(2_000);
      flushSync();
      expect(box(), "no copy flashes before the words can be back").toBeUndefined();
      vi.advanceTimersByTime(1_000);
      flushSync();
      expect(box()).toBe(copy);
      let kept: unknown[] = [];
      recoveredDrafts.subscribe(drafts => { kept = drafts; })();
      expect(kept).toEqual(copy === undefined ? [] : [saved]);
      await unmount(page);
    }
  } finally {
    vi.useRealTimers();
    document.body.innerHTML = "";
    location.hash = "";
    vi.resetModules();
  }
}
