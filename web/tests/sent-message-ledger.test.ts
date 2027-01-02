/**
 * Risk: A message shows the wrong state, shows twice, or disappears, because one of its inputs
 * moves it the wrong way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  belongsInQueueTray, hasNoConversation, homeHasTheSend, isInEarlierHistory, reduceSentMessages, sentMessageNote,
  type SentMessage, type SentMessageFate, type SentMessageInput, type SentMessageState
} from '../src/lib/conversation/sentMessages/fate';
import { FILE_GONE_NOTE, SentMessageLedger, UPLOAD_RETRY_WAITS_MILLISECONDS } from '../src/lib/conversation/sentMessages/ledger.svelte';
import { rememberSentAttachments } from '../src/lib/conversation/localSentMedia';
import type { PendingAttachment, AttachmentUploadAdapter, AttachmentUploadStatus } from '../src/lib/conversation/attachmentUploads/contracts';
import { closeDatabases, refuseDatabase, refuseWrites, tabStorage } from "./support/tabStorage";
import { recallSentMessages, saveSentMessages } from './support/outbox';
import { draftPrefix, type Draft } from "../src/lib/outbox/drafts";
import { list, nameOf } from "../src/lib/outbox/storage";
import { moveEntries } from "../src/lib/outbox/move";
import { SEND_DEADLINE_MILLISECONDS } from '../src/lib/conversation/outgoing';
import type { HeldPrompt, OwnerSendOutcome, PendingMessage } from '../src/lib/conversation/wire';
import { readOwnerSend } from '../src/lib/conversation/ownerSend';

vi.mock('../src/lib/conversation/ownerSend', async (original) => ({
  ...(await original<typeof import('../src/lib/conversation/ownerSend')>()), readOwnerSend: vi.fn()
}));

function message(fate: SentMessageFate, extra: Partial<SentMessage> = {}): SentMessage {
  const messageId = extra.messageId ?? 'm';
  return {
    messageId, restored: false, conversationId: 'c', content: [{ piece: 'text', text: 'words' }], senderLabel: 'owner',
    mode: 'queue', sentAtUnixMilliseconds: 1,
    request: { conversation_id: 'c', sender_label: 'owner', mode: 'queue', sender_message_id: messageId, sent_at_unix_milliseconds: 1 },
    fate, ...extra
  };
}
const fateAfter = (start: SentMessageFate, input: SentMessageInput) =>
  reduceSentMessages({ messages: [message(start)], settledIds: [] }, input).messages[0]?.fate ?? null;
const answer = (fate: object): SentMessageInput => ({ kind: 'answer', messageId: 'm', answer: { conversation_id: 'c', ...fate } as never });
const held = (heldPromptId: string | null, position: number, count: number): SentMessageFate =>
  ({ kind: 'held', heldPromptId, position, count, queueReason: null });

describe('one input moves one fate', () => {
  it.each<[string, SentMessageFate, SentMessageInput, unknown]>([
    ['home accepts a send', { kind: 'sending' }, answer({ fate: 'accepted' }), { kind: 'accepted' }],
    ['home queues a send for a busy agent', { kind: 'sending' }, answer({ fate: 'queued', queue_position: 2 }), held(null, 2, 0)],
    ['the agent takes a send', { kind: 'sending' }, answer({ fate: 'started' }), { kind: 'delivered' }],
    ['the server refuses a send', { kind: 'sending' }, answer({ fate: 'refused', refusal_reason: 'conversation_closed' }), expect.objectContaining({ kind: 'refused' })],
    ['nobody confirms a send', { kind: 'sending' }, answer({ fate: 'uncertain' }), { kind: 'accepted' }],
    ['an accept never moves a held message back', held('h', 1, 2), answer({ fate: 'accepted' }), held('h', 1, 2)],
    ['a settled message stays settled', { kind: 'delivered' }, answer({ fate: 'accepted' }), { kind: 'delivered' }],
    ['a request ends with no answer', { kind: 'sending' }, { kind: 'no_answer', messageId: 'm' }, { kind: 'no_answer' }],
    ['home has no record of a checked message', { kind: 'checking' }, { kind: 'owner_send', messageId: 'm', outcome: null }, { kind: 'no_answer', neverArrived: true }],
    ['home has no record of a send that had no answer', { kind: 'no_answer' }, { kind: 'owner_send', messageId: 'm', outcome: null }, { kind: 'no_answer', neverArrived: true }],
    ['home holds a message that had no answer', { kind: 'no_answer' },
      { kind: 'owner_send', messageId: 'm', outcome: { message_id: 'm', conversation_id: 'c', outcome: 'pending', refusal_reason: null, refusal_code: null, reason: null, conversation_removed: false } }, { kind: 'accepted' }],
    ['home dropped a message on purpose', { kind: 'accepted' },
      { kind: 'owner_send', messageId: 'm', outcome: { message_id: 'm', conversation_id: 'c', outcome: 'discarded', refusal_reason: null, refusal_code: null, reason: null, conversation_removed: false } }, null],
    ['the record discarded it', { kind: 'accepted' }, { kind: 'receipts', receipts: [{ sender_message_id: 'm', source_sequence: 1, fate: 'prompt_discarded' }] }, null],
    ['its conversation\'s record was read', { kind: 'checking' }, { kind: 'record_read', conversationId: 'c' }, { kind: 'no_answer', neverArrived: true }],
    ['another conversation\'s record was read', { kind: 'checking' }, { kind: 'record_read', conversationId: 'other' }, { kind: 'checking' }],
    ['a failed upload is tried again', { kind: 'refused', reason: 'Upload failed', local: true }, { kind: 'retry', messageId: 'm' }, { kind: 'waiting' }],
    ['a server refusal is not tried again in place', { kind: 'refused', reason: 'No' }, { kind: 'retry', messageId: 'm' }, { kind: 'refused', reason: 'No' }],
    ['the wait for an answer runs out', { kind: 'sending' }, { kind: 'deadline', now: 1 + SEND_DEADLINE_MILLISECONDS }, { kind: 'no_answer' }],
    ['the wait has time left', { kind: 'sending' }, { kind: 'deadline', now: SEND_DEADLINE_MILLISECONDS }, { kind: 'sending' }],
    ['home has no record yet of a request still on its way', { kind: 'sending' }, { kind: 'owner_send', messageId: 'm', outcome: null }, { kind: 'sending' }]
  ])('%s', (_case, start, input, expected) => {
    expect(fateAfter(start, input)).toEqual(expected);
  });
});

it('a message whose row says refused stays only when home says that its conversation is gone', () => {
  // The first message made the conversation. The second one went into it, and home refused both.
  const first = message({ kind: 'accepted' }, { messageId: 'first' });
  const messages = [{ ...first, request: { ...first.request!, conversation_id: null } }, message({ kind: 'held', heldPromptId: null, position: 1, count: 1, queueReason: null }, { messageId: 'second' })];
  const ids = new Set(['first', 'second']);
  const rows = (state: SentMessageState) => reduceSentMessages(state, { kind: 'rows', conversationId: 'c', drawn: ids, refused: ids, transcript: true });
  const answered = (conversation_removed: boolean | null, outcome: 'refused' | 'pending' = 'refused') => [...ids].reduce((state, id) =>
    reduceSentMessages(state, { kind: 'owner_send', messageId: id, outcome: { message_id: id, conversation_id: 'c', outcome, conversation_removed,
      refusal_reason: 'backend_did_not_start', refusal_code: 'no_agent_installed', reason: 'Codex is not installed on this machine.' } }), rows({ messages, settledIds: [] }));
  const without = answered(true).messages.map(entry => [entry.messageId, entry.conversationId, entry.fate]);
  const fate = { kind: 'refused', reason: 'Not delivered. Codex is not installed on this machine.', code: 'no_agent_installed' };
  expect(without).toEqual([['first', null, fate], ['second', null, fate]]);
  // The next chat of the recipient keeps them, and its own rows do not take them away.
  const next = reduceSentMessages(answered(true), { kind: 'rows', conversationId: 'next', drawn: new Set(['third']), transcript: true });
  expect(next.messages.every(hasNoConversation)).toBe(true);
  // One that goes out again from there stays on screen too.
  expect(hasNoConversation(message({ kind: 'sending' }, { conversationId: null }))).toBe(true);
  // Home did not decide yet. The conversation stays and the row answers, or home holds the message again.
  expect(rows(answered(null)).messages.map(entry => entry.messageId)).toEqual(['first', 'second']);
  expect(answered(false).messages).toEqual([]);
  expect(answered(false, 'pending').messages).toEqual([]);
});

it('a delivered message leaves the end of the thread only when the loaded rows start after its own row', async () => {
  const sent = new SentMessageLedger('earlier-history', { kind: 'chief', id: 'chief' });
  for (const [messageId, fate] of [['old', { kind: 'delivered' }], ['queued', { kind: 'accepted' }], ['failed', { kind: 'refused', reason: 'No' }], ['unsure', { kind: 'uncertain' }]] as const)
    sent.apply({ kind: 'add', message: message(fate, { messageId }) }, false);
  const atTheEnd = (loadedFrom: number | null) => sent.messages.filter(entry => !isInEarlierHistory(entry, loadedFrom)).map(entry => entry.messageId);
  // Home did not say yet where the message is, so it stays and is asked about.
  expect(atTheEnd(900)).toEqual(['old', 'queued', 'failed', 'unsure']);
  expect(sent.receiptCandidates('c')).toEqual(['old', 'queued']);
  await sent.takeReceipts([{ sender_message_id: 'old', source_sequence: 837, fate: 'prompt' }]);
  expect(sent.receiptCandidates('c')).toEqual(['queued']);
  expect(atTheEnd(null)).toContain('old');
  expect(atTheEnd(836)).toContain('old');
  // The page can start with the turn that the message opened, which has the same sequence.
  expect(atTheEnd(837)).toEqual(['queued', 'failed', 'unsure']);
  expect(atTheEnd(900)).toEqual(['queued', 'failed', 'unsure']);
  // A message that home only accepted learns its delivery and its place from the same receipt.
  await sent.takeReceipts([{ sender_message_id: 'queued', source_sequence: 850, fate: 'prompt' }]);
  expect(sent.find('queued')?.fate).toEqual({ kind: 'delivered' });
  expect(atTheEnd(900)).toEqual(['failed', 'unsure']);
});

describe('the server\'s held and pending lists', () => {
  const view = (messages: SentMessage[], heldPrompts: Partial<HeldPrompt>[], pending: Partial<PendingMessage>[] = [], settledIds: string[] = []) =>
    reduceSentMessages({ messages, settledIds }, { kind: 'view', conversationId: 'c', drawn: new Set(), shownInLenses: () => ['focus', 'team', 'full'],
      held: heldPrompts.map((prompt, index) => ({ held_prompt_id: `h${index}`, sender_label: 'owner', sent_at_unix_milliseconds: 5,
        queue_reason: 'requested', requested_mode: 'queue', text: 'held words', ...prompt }) as HeldPrompt),
      pending: pending.map(prompt => ({ requested_mode: 'steer', sender_label: 'Chief', sender: null, recipient: null,
        sent_at_unix_milliseconds: 5, text: 'pending words', ...prompt }) as PendingMessage) }).messages;

  it('places an own accepted message and another sender\'s message in the queue, in the server\'s order', () => {
    const messages = view([message({ kind: 'accepted' })], [{ sender_message_id: 'm' }, { sender_message_id: 'agent', sender_label: 'chief' }]);
    expect(messages.map(entry => [entry.messageId, entry.fate, !!entry.fromServer])).toEqual([
      ['m', { kind: 'held', heldPromptId: 'h0', position: 1, count: 2, queueReason: 'requested' }, false],
      ['agent', { kind: 'held', heldPromptId: 'h1', position: 2, count: 2, queueReason: 'requested' }, true]
    ]);
    expect(messages.every(belongsInQueueTray)).toBe(true);
  });

  it('keeps an old message in history without a warning', () => {
    const [entry] = view([message({ kind: 'uncertain' })], []);
    expect(entry?.fate).toEqual({ kind: 'uncertain' });
    expect(belongsInQueueTray(entry!)).toBe(false);
    expect(sentMessageNote(entry!)).toBeNull();
  });

  it('shows another sender\'s accepted message once, names its pictures, and keeps one without an instant last', () => {
    const own = message({ kind: 'sending' }, { messageId: 'own', sentAtUnixMilliseconds: 9 });
    const messages = view([own], [], [{ sender_message_id: 'steer' },
      { sender_message_id: 'picture', sent_at_unix_milliseconds: null, text: undefined,
        content: [{ piece: 'image', stored_file_id: 'f', media_type: 'image/png' }] }]);
    expect(messages.find(entry => entry.messageId === 'steer')).toMatchObject({ fromServer: true, senderLabel: 'Chief',
      content: [{ piece: 'text', text: 'pending words' }], fate: { kind: 'accepted' } });
    expect(messages.find(entry => entry.messageId === 'picture')).toMatchObject({ content: [{ piece: 'image', stored_file_id: 'f' }], sentAtUnixMilliseconds: 9 });
    expect(view([message({ kind: 'sending' }, { messageId: 'steer' })], [], [{ sender_message_id: 'steer' }]).map(entry => entry.messageId)).toEqual(['steer']);
    expect(view([], [], [{ sender_message_id: 'steer' }], ['steer'])).toEqual([]);
  });

  it('keeps an own message the queue let go as accepted, and drops another sender\'s', () => {
    const before = view([message({ kind: 'accepted' })], [{ sender_message_id: 'm' }, { sender_message_id: 'agent' }]);
    const after = reduceSentMessages({ messages: before, settledIds: [] }, { kind: 'view', conversationId: 'c', drawn: new Set(), held: [], pending: [], shownInLenses: () => ['focus', 'team', 'full'] }).messages;
    expect(after.map(entry => [entry.messageId, entry.fate.kind])).toEqual([['m', 'accepted']]);
  });
});

describe('the wait for an answer', () => {
  it('counts from when the request went out, not from when the message was made', () => {
    const posted = reduceSentMessages({ messages: [message({ kind: 'waiting' }, { sentAtUnixMilliseconds: 1 })], settledIds: [] },
      { kind: 'posting', messageId: 'm', now: 10 * SEND_DEADLINE_MILLISECONDS });
    const later = reduceSentMessages(posted, { kind: 'deadline', now: 10 * SEND_DEADLINE_MILLISECONDS + 1 });
    expect(later.messages[0]?.fate).toEqual({ kind: 'sending' });
  });
});

describe('a server list read before this tab recalled its messages', () => {
  it('gives the place back to the own copy, at the further step', () => {
    const early = reduceSentMessages({ messages: [], settledIds: [] }, { kind: 'view', conversationId: 'c', drawn: new Set(), shownInLenses: () => ['focus', 'team', 'full'], pending: [],
      held: [{ held_prompt_id: 'h', sender_message_id: 'm', sender_label: 'owner', sent_at_unix_milliseconds: 1, queue_reason: 'requested', text: 'words' } as HeldPrompt] });
    const own = message({ kind: 'checking' }, { sentFrom: 'review', restored: true });
    const [merged] = reduceSentMessages(early, { kind: 'recalled', messages: [own] }).messages;
    expect(merged).toMatchObject({ messageId: 'm', sentFrom: 'review', request: own.request, fate: { kind: 'held', heldPromptId: 'h' } });
    expect(merged?.fromServer).toBeUndefined();
  });
});

describe('the rows drawn for a conversation', () => {
  it('lets a message go once its row is drawn, or once delivered with no transcript, and bounds delivered copies', () => {
    const state = { messages: [message({ kind: 'accepted' }), message({ kind: 'delivered' }, { messageId: 'd' }), message({ kind: 'accepted' }, { messageId: 'other', conversationId: 'o' })], settledIds: [] };
    const drawn = reduceSentMessages(state, { kind: 'rows', conversationId: 'c', drawn: new Set(['m']), transcript: true });
    expect(drawn.messages.map(entry => entry.messageId)).toEqual(['d', 'other']);
    expect(drawn.settledIds).toEqual(['m']);
    // The server returned it to the queue: the late list cannot bring it back under its own row,
    // and once that row leaves, the message waits in the tray again.
    const own = (state: SentMessageState) => state.messages.find(entry => entry.messageId === 'm');
    const returned = (rows: string[]) => reduceSentMessages(drawn, { kind: 'view', conversationId: 'c', drawn: new Set(rows), pending: [], shownInLenses: () => ['focus'],
      held: [{ held_prompt_id: 'h', sender_message_id: 'm', sender_label: 'owner', sent_at_unix_milliseconds: 1, queue_reason: 'steer_refused', text: 'words' } as HeldPrompt] });
    expect(own(returned(['m']))).toBeUndefined();
    expect(belongsInQueueTray(own(returned([]))!)).toBe(true);
    // The agent takes it from the queue. It stays on screen until its new row is drawn.
    const taken = reduceSentMessages(returned([]), { kind: 'view', conversationId: 'c', drawn: new Set(), held: [], shownInLenses: () => ['focus'],
      pending: [{ sender_message_id: 'm', sender_label: 'owner', sent_at_unix_milliseconds: 1, requested_mode: 'steer', text: 'words' } as PendingMessage] });
    expect(own(taken)?.fate).toEqual({ kind: 'accepted' });
    const redrawn = reduceSentMessages(taken, { kind: 'rows', conversationId: 'c', drawn: new Set(['m']), transcript: true });
    expect(own(redrawn)).toBeUndefined();
    expect(reduceSentMessages(drawn, { kind: 'rows', conversationId: 'c', drawn: new Set(), transcript: false }).messages.map(entry => entry.messageId)).toEqual(['other']);
    // An address keeps the whole picture in memory: the window holds the last 32 messages, and never drops one that shows elsewhere.
    const dropped = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    for (let i = 0; i < 40; i++) rememberSentAttachments(`p${i}`, [{ phase: 'ready', previewUrl: `blob:${i === 20 ? 1 : i}` } as PendingAttachment]);
    expect(dropped.mock.calls.map(([address]) => address)).toEqual([0, 2, 3, 4, 5, 6, 7].map(i => `blob:${i}`));
    dropped.mockRestore();
    const many = { messages: Array.from({ length: 301 }, (_, index) => message({ kind: 'delivered' }, { messageId: `d${index}`, conversationId: 'o' })), settledIds: [] };
    expect(reduceSentMessages(many, { kind: 'rows', conversationId: 'c', drawn: new Set(), transcript: true }).messages).toHaveLength(300);
  });
});

describe('where and how a message is drawn', () => {
  it('keeps a Queue send behind a running turn in the tray until the agent has it', () => {
    const queued = (fate: SentMessageFate) => message(fate, { queueWhilePending: true });
    expect(belongsInQueueTray(queued({ kind: 'sending' }))).toBe(true);
    expect(belongsInQueueTray(queued({ kind: 'accepted' }))).toBe(true);
    expect(sentMessageNote(queued({ kind: 'accepted' }))).toBeNull();
    expect(homeHasTheSend(queued({ kind: 'accepted' }))).toBe(true);
    expect(belongsInQueueTray(queued({ kind: 'delivered' }))).toBe(false);
    expect(belongsInQueueTray(message({ kind: 'sending' }))).toBe(false);
    expect(belongsInQueueTray(message(held('h', 1, 1), { mode: 'steer' }))).toBe(false);
  });
});

describe('the ledger', () => {
  let stored: Map<string, string>;
  beforeEach(() => { stored = tabStorage(); });
  afterEach(() => vi.useRealTimers());

  it('saves a message before it goes, and says no answer is coming when the wait runs out', async () => {
    const ledger = new SentMessageLedger('saved-first', null);
    let savedWhenSent: SentMessage[] = [];
    ledger.useTransport(async () => { savedWhenSent = await recallSentMessages('saved-first'); return new Promise(() => undefined); });
    vi.useFakeTimers({ now: 1 });
    expect(await ledger.add(message({ kind: 'waiting' }, { sentAtUnixMilliseconds: 1 }))).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(savedWhenSent.map(entry => [entry.messageId, entry.fate.kind])).toEqual([['m', 'sending']]);
    await vi.advanceTimersByTimeAsync(SEND_DEADLINE_MILLISECONDS - 1);
    expect(ledger.find('m')?.fate.kind).toBe('sending');
    await vi.advanceTimersByTimeAsync(1);
    expect(ledger.find('m')?.fate.kind).toBe('no_answer');
  });

  it('checks a lost answer before repeating the same request', async () => {
    for (const arrived of [true, false]) {
      const ledger = new SentMessageLedger('lost-' + arrived, {kind:'chief',id:'chief'});
      const ids: string[] = [];
      ledger.useTransport(async body => {
        ids.push(body.sender_message_id!);
        if (ids.length === 1) throw new Error('answer lost');
        return {fate:'accepted',conversation_id:'c'};
      });
      await ledger.add(message({kind:'waiting'}));
      await vi.waitFor(() => expect(ledger.find('m')?.fate.kind).toBe('no_answer'));
      vi.mocked(readOwnerSend).mockResolvedValueOnce(arrived ? {message_id:'m',conversation_id:'c',outcome:'pending',refusal_reason:null,refusal_code:null,reason:null,conversation_removed:false} : null);
      await ledger.check(['m']);
      await vi.waitFor(() => expect(ledger.find('m')?.fate.kind).toBe('accepted'));
      expect(ids).toEqual(arrived ? ['m'] : ['m','m']);
    }
    vi.mocked(readOwnerSend).mockReset();
  });

  it('never sends a message whose saved copy was refused', async () => {
    vi.resetModules();
    const { SentMessageLedger } = await import('../src/lib/conversation/sentMessages/ledger.svelte');
    const ledger = new SentMessageLedger('refused-save', null);
    expect(await ledger.load()).toBe(true);
    const allow = refuseWrites();
    try {
      const posted: string[] = [];
      ledger.useTransport(async body => { posted.push(body.sender_message_id!); return { fate: 'accepted', conversation_id: 'c' }; });
      const withFile = message({ kind: 'waiting' }, { content: [{ piece: 'file', data: 'AAAA', media_type: 'text/plain', file_name: 'a.txt' }] });
      expect(await ledger.add(withFile)).toBe('The file could not be saved in this browser.');
      await ledger.pump();
      expect(posted).toEqual([]);
      expect(ledger.messages).toEqual([]);
      expect(await ledger.add(message({ kind: 'waiting' }))).toBe('The message could not be saved in this browser. Your draft is still here.');
      expect(ledger.messages).toEqual([]);
      expect(posted).toEqual([]);
    } finally { allow(); }
  });

  it('answers a send that goes now with home\'s answer, not before it, and asks home why a receipt refused one', async () => {
    const ledger = new SentMessageLedger('goes-now', null);
    let answer!: (value: unknown) => void;
    ledger.useTransport(() => new Promise(resolve => { answer = resolve; }) as never);
    await ledger.add(message({ kind: 'sending' }));
    const fate = ledger.post('m');
    // The ledger's own sending does not take it over while home is still answering.
    await ledger.pump();
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(ledger.find('m')?.fate.kind).toBe('sending');
    answer({ fate: 'refused', refusal_reason: 'conversation_closed', conversation_id: 'c' });
    expect((await fate)?.kind).toBe('refused');

    // A receipt says a message was refused, not why. With no transcript row to say it, home is
    // asked, so Try again does not send a second copy that a missing saved session refuses too.
    const refusal = (id: string, missing: boolean): OwnerSendOutcome => ({ message_id: id, conversation_id: 'c', outcome: 'refused',
      refusal_reason: 'backend_did_not_start', refusal_code: null, reason: `Reason for ${id}`, conversation_removed: false, ...(missing ? { saved_session_missing: true as const } : {}) });
    const receipts = (...ids: string[]) => ids.map(id => ({ sender_message_id: id, source_sequence: 1, fate: 'prompt_refused' as const }));
    const owned = new SentMessageLedger('receipts', { kind: 'chief', id: 'chief' });
    for (const id of ['missing', 'ordinary', 'unread', 'arrived']) await owned.add(message({ kind: 'accepted' }, { messageId: id }));
    let answerEarlyRead!: () => void;
    const read = vi.mocked(readOwnerSend).mockImplementation(async (_owner, id) => {
      if (id === 'unread') throw new Error('unreachable');
      return refusal(id, id === 'missing');
    }).mockImplementationOnce(async (_owner, id) => {
      await new Promise<void>(resolve => { answerEarlyRead = resolve; });
      return { message_id: id, conversation_id: 'c', outcome: 'pending', refusal_reason: null, refusal_code: null, reason: null, conversation_removed: false };
    });
    // This read leaves home before the refusal, and its answer comes after the receipt.
    void owned.check(['missing']);
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    await owned.takeReceipts([...receipts('missing', 'ordinary', 'unread', 'another-tab'), { sender_message_id: 'arrived', source_sequence: 1, fate: 'prompt' }]);
    // Only this tab's refused messages are read.
    await vi.waitFor(() => expect(read.mock.calls.map(([, id]) => id)).toEqual(['missing', 'ordinary', 'unread']));
    // A press now does not take the early answer as its own. It asks again, then stops.
    const pressed = owned.checkBeforeSendingAgain('missing');
    await new Promise(resolve => setTimeout(resolve));
    answerEarlyRead();
    expect(await pressed).toBeNull();
    expect(read).toHaveBeenCalledTimes(5);
    const known = { kind: 'refused', reason: expect.stringContaining("Reason for missing"), savedSessionMissing: true };
    expect(owned.find('missing')?.fate).toEqual(known);
    // A late copy of the receipt, or an answer that says less, asks nothing and erases nothing.
    await owned.takeReceipts(receipts('missing', 'ordinary'));
    await owned.apply({ kind: 'owner_send', messageId: 'missing', outcome: refusal('missing', false) });
    expect(read).toHaveBeenCalledTimes(5);
    expect(owned.find('missing')?.fate).toEqual(known);
    expect(owned.find('ordinary')?.fate).toMatchObject({ reason: expect.stringContaining("Reason for ordinary") });
    // The ordinary refusal can still go again. A message home cannot be asked about cannot.
    expect(await owned.checkBeforeSendingAgain('ordinary')).toMatchObject({ messageId: 'ordinary', fate: { kind: 'refused' } });
    expect(await owned.checkBeforeSendingAgain('unread')).toBeNull();
    // The cause can also arrive with the check itself.
    read.mockResolvedValue(refusal('unread', true));
    expect(await owned.checkBeforeSendingAgain('unread')).toBeNull();

    // An agent that cannot read an attachment refuses each copy too. The words and files stay for Edit.
    await owned.add(message({ kind: 'accepted' }, { messageId: 'picture', uploads: [upload(1, { phase: 'ready', uploadId: 'kept' })] }));
    const { content } = owned.find('picture')!;
    read.mockResolvedValue({ ...refusal('picture', false), refusal_reason: 'attachment_not_supported', reason: null });
    await owned.takeReceipts(receipts('picture'));
    await vi.waitFor(() => expect(owned.find('picture')?.fate).toMatchObject({ attachmentNotSupported: true }));
    expect(await owned.checkBeforeSendingAgain('picture')).toBeNull();
    await owned.apply({ kind: 'owner_send', messageId: 'picture', outcome: refusal('picture', false) });
    expect(owned.find('picture')).toMatchObject({ content, fate: { kind: 'refused', attachmentNotSupported: true,
      reason: 'Not delivered. This agent cannot read one or more attachments. Remove the unsupported image or file, then send the message again.' } });
    // A page that has its answer refuses each copy too, so a copy never goes out without its page.
    await owned.add(message({ kind: 'accepted' }, { messageId: 'answer' }));
    read.mockResolvedValue({ ...refusal('answer', false), refusal_reason: 'page_answered', reason: null });
    expect(await owned.checkBeforeSendingAgain('answer')).toBeNull();
    // A reload keeps the cause.
    const reloaded = (await recallSentMessages('receipts')).find(saved => saved.messageId === 'picture');
    expect(reloaded?.fate).toMatchObject({ kind: 'refused', attachmentNotSupported: true });
  });

  function upload(id: number, extra: Partial<PendingAttachment> = {}): PendingAttachment {
    return { id, fileName: `file-${id}.png`, byteCount: 4, mediaType: 'image/png', receivedBytes: 0, phase: 'uploading',
      destination: { kind: 'chief', id: 'chief', expected_conversation_id: 'c' }, file: new File(['abcd'], `file-${id}.png`), ...extra };
  }
  function uploadService(transfer: AttachmentUploadAdapter['transfer']): AttachmentUploadAdapter {
    const ready = (upload_id: string): AttachmentUploadStatus => ({ upload_id, destination: { kind: 'chief', id: 'chief', expected_conversation_id: 'c' },
      filename: 'f', byte_count: 4, received_bytes: 4, state: 'ready', media_type: 'image/png', expires_at: 0, error: null });
    let next = 0;
    return { reserve: vi.fn(async () => ready(`u${++next}`)), transfer: vi.fn(transfer), status: vi.fn(async id => ready(id)), copy: vi.fn(), cancel: vi.fn(async () => undefined) };
  }
  function sending(ledger: SentMessageLedger): string[] {
    const posted: string[] = [];
    ledger.useTransport(async body => { posted.push(body.sender_message_id!); return { fate: 'accepted', conversation_id: 'c' }; });
    return posted;
  }

  it('routes a capture and its note to The Boss, a Manager or a Worker without marking the thread read', async () => {
    for (const [kind, id, manager] of [['chief', 'chief', 'The Boss'], ['manager', 'shop', ''], ['ticket', 'target', 'Shop']] as const) {
      const { answerCapture } = await import('../src/lib/capture/send');
      const { attachmentUploadAdapter } = await import('../src/lib/conversation/attachmentUploads/adapter');
      const { sentMessageLedgerFor } = await import('../src/lib/conversation/sentMessages/ledger.svelte');
      const person = { id, kind, title: 'Sales', manager, conversation: 'c' };
      const request = { kind: 'send' as const, send: { worker: person, png: 'data:image/png;base64,AQID', note: 'Check the total' } };
      const ledger = sentMessageLedgerFor({ kind, id });
      const service = uploadService(async id => service.status(id));
      const reserve = vi.spyOn(attachmentUploadAdapter, 'reserve').mockImplementation(service.reserve);
      reserve.mockClear();
      vi.spyOn(attachmentUploadAdapter, 'transfer').mockImplementation(service.transfer);
      const send = vi.fn(async () => ({ fate: 'accepted' as const, conversation_id: 'c' }));
      const stop = ledger.useTransport(send);
      try {
        expect(await answerCapture(request, () => [{ ...person, conversation: 'changed' }]))
          .toMatchObject({ status: 'error', reason: expect.stringContaining('conversation changed') });
        expect(await answerCapture({ kind: 'send', send: { ...request.send, png: 'data:,' } }, () => [person]))
          .toMatchObject({ status: 'error' });
        expect(reserve).not.toHaveBeenCalled();
        expect(await answerCapture(request, () => [person])).toEqual({ status: 'sent' });
        expect(reserve).toHaveBeenCalledTimes(1);
        const file = reserve.mock.calls[0][1];
        expect(file.type).toBe('image/png');
        expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3]);
        expect(reserve.mock.calls[0][0]).toEqual({ kind, id, expected_conversation_id: 'c' });
        expect(send).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
          conversation_id: 'c', owner_read_through_sequence: 0,
          content: [{ piece: 'text', text: 'Check the total' }, expect.objectContaining({ piece: 'attachment_upload', upload_id: 'u1' })]
        }));
      } finally { stop(); }
    }
  });

  it('sends every screen\'s messages in one line: a file on its way keeps its place, a paused message steps aside', async () => {
    let finish!: () => void;
    const service = uploadService(async id => {
      if (id === 'u1') await new Promise<void>(resolve => { finish = resolve; });
      return service.status(id);
    });
    const ledger = new SentMessageLedger('order', null, service);
    const posted = sending(ledger);
    await ledger.add(message({ kind: 'waiting', paused: 'Kept' }, { messageId: 'aside', sentAtUnixMilliseconds: 1 }));
    const picture = upload(2, { phase: 'local' });
    expect(service.reserve).not.toHaveBeenCalled();
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'file', sentAtUnixMilliseconds: 2, uploads: [upload(1), picture] }));
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'words', sentAtUnixMilliseconds: 3 }));
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'reply', sentFrom: 'review', sentAtUnixMilliseconds: 4 }));
    await vi.waitFor(() => expect(service.transfer).toHaveBeenCalled());
    expect(posted).toEqual([]);
    expect(ledger.lineIsBusy).toBe(true);
    finish();
    await vi.waitFor(() => expect(posted).toEqual(['file', 'words', 'reply']));
    expect(service.reserve).toHaveBeenCalledTimes(2);
    expect(service.transfer).toHaveBeenCalledTimes(2);
    expect(picture.phase).toBe('ready');
    expect(ledger.find('aside')?.fate.kind).toBe('waiting');
    await ledger.retry('aside');
    await vi.waitFor(() => expect(posted).toEqual(['file', 'words', 'reply', 'aside']));
  });

  it('tries a dropped upload again after each wait, then lets its message step out so the line goes on', async () => {
    vi.useFakeTimers({ now: 1 });
    const service = uploadService(async () => { throw new Error('The file upload was interrupted.'); });
    const ledger = new SentMessageLedger('dropped', null, service);
    const posted = sending(ledger);
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'file', sentAtUnixMilliseconds: 1, uploads: [upload(1)] }));
    await ledger.add(message({ kind: 'waiting' }, { messageId: 'words', sentAtUnixMilliseconds: 2 }));
    for (const wait of [0, ...UPLOAD_RETRY_WAITS_MILLISECONDS]) await vi.advanceTimersByTimeAsync(wait);
    expect(service.transfer).toHaveBeenCalledTimes(1 + UPLOAD_RETRY_WAITS_MILLISECONDS.length);
    await vi.waitFor(() => expect(posted).toEqual(['words']));
    expect(ledger.find('file')?.fate).toEqual({ kind: 'refused', reason: 'The file upload was interrupted.', local: true });
    expect(await ledger.retry('file')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.transfer).toHaveBeenCalledTimes(2 + UPLOAD_RETRY_WAITS_MILLISECONDS.length);
    expect(ledger.find('file')?.fate.kind).toBe('waiting');
  });

  it('lets a message whose file bytes are gone step out at once; Try Again leaves it to Edit', async () => {
    const ledger = new SentMessageLedger('gone', null, uploadService(async () => { throw new Error('unused'); }));
    const posted = sending(ledger);
    await ledger.apply({ kind: 'recalled', messages: [
      message({ kind: 'waiting' }, { messageId: 'file', sentAtUnixMilliseconds: 1, restored: true, uploads: [upload(1, { phase: 'interrupted', file: undefined })] }),
      message({ kind: 'waiting' }, { messageId: 'words', sentAtUnixMilliseconds: 2, restored: true })] });
    await vi.waitFor(() => expect(posted).toEqual(['words']));
    expect(ledger.find('file')?.fate).toEqual({ kind: 'refused', reason: FILE_GONE_NOTE, local: true });
    expect(await ledger.retry('file')).toBe(false);
    await ledger.discard('file');
    expect(ledger.messages.map(entry => entry.messageId)).toEqual(['words']);
  });

  it('brings a send back after a reload as checking, and an unsent message takes its place in the line again', async () => {
    await moveEntries([['panels.sent-messages.reload', JSON.stringify([
      message({ kind: 'sending' }, { messageId: 'in-flight' }),
      message({ kind: 'waiting' }, { messageId: 'unsent' }),
      message({ kind: 'waiting' }, { messageId: 'reply', sentFrom: 'review' })
    ])]]);
    const recalled = await recallSentMessages('reload');
    expect(recalled.map(entry => [entry.messageId, entry.fate, entry.restored])).toEqual(expect.arrayContaining([
      ['in-flight', { kind: 'checking' }, true],
      ['unsent', { kind: 'waiting' }, true],
      ['reply', { kind: 'waiting' }, true]
    ]));
  });

  // A chat can feed the list it moves to before that list has read its saved copy. The browser
  // can also refuse one read. This uses the browser's own store, which opens again after that.
  it('keeps a saved message and its file when a chat feeds the list before it is read, or a read fails', async () => {
    vi.resetModules();
    const store = () => import('./support/outbox');
    const file = { piece: 'file' as const, data: 'aGVsbG8=', media_type: 'text/plain', file_name: 'notes.txt' };
    expect(await (await store()).saveSentMessages('early', [message({ kind: 'waiting' }, { content: [file] })])).toBe(true);
    // The browser can also close the store while the page has it open. One use fails, not each.
    closeDatabases();
    await expect((await store()).recallSentMessages('early')).rejects.toThrow('could not be read');
    expect(await (await store()).recallSentMessages('early')).toHaveLength(1);
    vi.resetModules();
    const { NOT_READ_NOTE, SentMessageLedger } = await import('../src/lib/conversation/sentMessages/ledger.svelte');
    const allow = refuseDatabase();
    const ledger = new SentMessageLedger('early', null);
    // Nothing replaces the saved copy, and no new message is taken over it.
    expect(await ledger.apply({ kind: 'rows', conversationId: 'other', drawn: new Set(['drawn']), transcript: true })).toBe(false);
    expect(ledger.messages).toEqual([]);
    expect(await ledger.add(message({ kind: 'waiting' }, { messageId: 'new' }))).toBe(NOT_READ_NOTE);
    allow();
    // The next use opens the store again and reads it.
    await ledger.apply({ kind: 'rows', conversationId: 'other', drawn: new Set(['another']), transcript: true });
    expect(ledger.messages.map(entry => entry.messageId)).toEqual(['m']);
    expect((await (await store()).recallSentMessages('early')).map(entry => entry.content)).toEqual([[file]]);
  });

  // A save asked for while a new message is being saved must not write the list from before it.
  it('keeps a new message when another save is asked for while it is being saved', async () => {
    const ledger = new SentMessageLedger('overlap', null);
    await ledger.load();
    const adding = ledger.add(message({ kind: 'waiting' }));
    const other = ledger.save();
    expect(await adding).toBeNull();
    await other;
    expect((await recallSentMessages('overlap')).map(entry => entry.messageId)).toEqual(['m']);
  });

  // Both tabs read waiting before either obtains the claim. The second must read the answer.
  it('posts one waiting message once across two tabs', async () => {
    await saveSentMessages('tabs', [message({kind:'waiting'})]);
    const one = new SentMessageLedger('tabs', null), two = new SentMessageLedger('tabs', null);
    await Promise.all([one.load(), two.load()]);
    const send = vi.fn(async () => ({ fate:'accepted', conversation_id:'c' } as const));
    await Promise.all([one.post('m', send), two.post('m', send)]);
    expect(send).toHaveBeenCalledOnce();
    expect(two.find('m')?.fate.kind).toBe('accepted');

    // Each tab sees the other upload without a live transfer. Only its sender
    // can save progress. Overwriting the other row used to lose both files.
    const left = upload(1), right = upload(2);
    await one.add(message({kind:'waiting'}, {messageId:'left', uploads:[left]}));
    await two.add(message({kind:'waiting'}, {messageId:'right', uploads:[right]}));
    await Promise.all([one.refresh(['right']), two.refresh(['left'])]);
    left.phase = right.phase = 'ready';
    left.uploadId = 'file-one';
    right.uploadId = 'file-two';
    one.touch();
    two.touch();
    await Promise.all([one.save(), two.save()]);
    await Promise.all([one.post('left', send), two.post('right', send)]);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({sender_message_id:'left',
      content:expect.arrayContaining([{piece:'attachment_upload', upload_id:'file-one'}])}));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({sender_message_id:'right',
      content:expect.arrayContaining([{piece:'attachment_upload', upload_id:'file-two'}])}));
  });

  // A crash leaves the source in place. A duplicated tab can restore it even after delivery.
  it('finishes an interrupted move without bringing back a settled message', async () => {
    const source: [string,string][] = [['panels.sent-messages.move', JSON.stringify([
      { messageId:'bad', words:'keep this unreadable record' },
      message({kind:'waiting'}, {postedAtUnixMilliseconds: 10}),
      message({kind:'waiting', paused:'Kept'}, {messageId:'p'})
    ])]];
    await moveEntries(source);
    await moveEntries(source);
    expect(await list(nameOf("unreadable"))).toEqual([
      { key:"panels.sent-messages.move", text:JSON.stringify({messageId:'bad', words:'keep this unreadable record'}) }
    ]);
    const ledger = new SentMessageLedger('move', null);
    await ledger.load();
    expect(ledger.find('m')?.fate.kind).toBe('checking');
    expect(ledger.find('p')?.fate).toEqual({kind:'waiting', paused:'Kept'});
    await ledger.apply(answer({fate:'started'}));
    await ledger.discard('p');
    await moveEntries(source);
    expect(await recallSentMessages('move')).toEqual([]);

    const edits: [string, string][] = ['first', 'second'].map(conversationId => [
      'panels.held-edit:' + JSON.stringify(['owner:chief', conversationId]),
      JSON.stringify({conversationId, operationId:'op-' + conversationId, words:conversationId, files:[]})
    ]);
    await moveEntries(edits);
    await moveEntries(edits);
    const drafts = await list<Draft>(draftPrefix('owner:chief'));
    expect(drafts.map(draft => draft.edit?.words).sort()).toEqual(['first', 'second']);
  });
});
