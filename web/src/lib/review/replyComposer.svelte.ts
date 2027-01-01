import { ReviewMessageWork } from "./work";
import type { ReplyAnswers } from "../replyAnswers.svelte";
import { noteWithAnswers } from "../htmlAnswers";
import { onDestroy, tick, untrack } from 'svelte';
import { flushDrafts } from "../outbox/drafts";
import { recoverChatDraft } from "./lateDrafts";
import { canPost } from "../outbox/messageSender";
import { get } from 'svelte/store';
import { connectionStatus, onConnected } from '../liveSocket';
import { NOT_SENT_UNREACHABLE } from '../connectionSign';
import { messageDraftKey, textDraft } from '../conversation/composerDraft';
import { mintSentMessageId } from '../conversation/outgoing';
import { watchReplyRecovery } from './replyRecovery.svelte';
import { watchQueue, type QueueWatch } from './queueWatch';
import { messageUploads } from "../conversation/sentMessages/parts";
import type { SentMessage } from '../conversation/sentMessages/fate';
import { sentMessageLedgerFor, type SentMessageLedger } from '../conversation/sentMessages/ledger.svelte';
import { rememberSentAttachments } from '../conversation/localSentMedia';
import type { SendOwner } from '../conversation/ownerSend';
import { attachmentTransfersFor, openAttachmentDraft, publishAttachmentDraft, removeDraftUploads } from '../conversation/attachmentUploads/uploads';
import { editUploads, importMessageFiles, resumeDraftUploads } from '../conversation/attachmentUploads/messageDraft';
import { saveAttachmentFiles } from '../outbox/files';
import { attachmentUploadAdapter } from '../conversation/attachmentUploads/adapter';
import type { PendingAttachment, UploadDestination } from '../conversation/attachmentUploads/contracts';
import { messageContentText, type SentMessagePiece } from '../conversation/wire';

/** A reply home has taken: accepted, held for a busy agent, or delivered. */
function homeHasIt(reply: SentMessage): boolean {
  return reply.fate.kind === 'accepted' || reply.fate.kind === 'held' || reply.fate.kind === 'delivered';
}

type Options = {
  draftKey: string;
  attachmentDraftId: string;
  owner: SendOwner;
  destination: () => string | null | Promise<string | null>;
  legacyConversationId?: string;
  /** The draft of a late message card. Without it the reply shares the owner's draft. */
  textKey?: string;
};

// A card and its bar beneath an open artifact edit one draft and send from one list.
const mounted = new Map<string, { composer: ReviewReplyComposer; references: number; mounts: number }>();

const boxOf = (textKey: string) => [...mounted.values()].find(({ composer, mounts }) => mounts && composer.textKey === textKey)?.composer;

/** A box shows this draft, or its words are on their way into a reply or back out of one. */
export function isReviewReplyOpen(textKey: string): boolean {
  return [...mounted.values()].some(({ composer, mounts }) => composer.textKey === textKey && (mounts > 0 || composer.moving));
}

export function reviewReplyComposer(options: Options): ReviewReplyComposer {
  let entry = mounted.get(options.draftKey);
  if (!entry) {
    entry = { composer: new ReviewReplyComposer(options), references: 0, mounts: 0 };
    mounted.set(options.draftKey, entry);
  }
  entry.composer.retain();
  return entry.composer;
}

export class ReviewReplyComposer {
  #options: Options;
  #key: string;
  #mountsAbort: AbortController | null = null;
  #unsubscribe: (() => void) | null = null;
  /** The destination's sent-message ledger. Each reply lives there, as every other send does. */
  #ledger: SentMessageLedger;
  /** Stops hearing the ledger once this composer is let go. */
  #stopHearing: () => void;
  #editing = $state(false);
  #saving = $state(0);
  #watchReplies: (() => void) | null = null;
  #watchQueue: (() => void) | null = null;
  #queue?: QueueWatch;
  #draft: ReturnType<typeof textDraft>;
  returnedNote = $state<string>();
  /** The words in the box when that note came. */
  returnedText = "";
  uploadDestination: UploadDestination = $state({ kind: 'chief', id: 'chief', expected_conversation_id: null });
  #destinationKnown = false;
  #restoring?: Promise<void>;
  /** The saved draft could not be read yet, so nothing may replace it. */
  #savedDraftUnread = false;
  #notReturned = $state.raw<readonly string[]>([]);
  ready = $state(false);
  intakeBusy = $state(false);
  recording = $state(false);
  error = $state<unknown>(null);
  /** The newest reply home accepted, the read boundary it was sent with, and the messages that home
   *  finished with each accepted reply. */
  accepted = $state<{ through: number | undefined; finished: readonly number[] } | null>(null);
  /** The messages that home finished with the replies of late boxes, which can have joined this box. */
  finishedByLateBoxes = $state.raw<readonly number[]>([]);
  /** The IDs of replies home accepted in this visit. Only the queue read below says which are still held. */
  #acceptedIds = $state.raw<string[]>([]);

  constructor(options: Options) {
    this.#options = options;
    this.#key = options.draftKey;
    this.#draft = textDraft(this.textKey);
    this.uploadDestination = { ...options.owner, expected_conversation_id: options.legacyConversationId ?? null };
    this.#ledger = sentMessageLedgerFor(options.owner);
    // A reply home takes now shows as sent. One it had taken before this composer heard of it
    // does not show again.
    this.#stopHearing = this.#ledger.onFateMoved((message, before) => {
      if (['accepted', 'held', 'delivered'].includes(before) || !homeHasIt(message)) return;
      if (message.sentFrom === this.#key) this.#accepted(message);
      else if (this.#options.textKey === undefined && message.sentFrom?.startsWith(`${this.#key}:`))
        this.finishedByLateBoxes = [...this.finishedByLateBoxes, ...message.request?.owner_finished_sequences ?? []];
    });
  }

  /** This composer's replies that home has not taken: on their way, or come back. */
  get replies(): SentMessage[] {
    return this.#ledger.messages.filter(message => message.sentFrom === this.#key && !homeHasIt(message));
  }
  /** The messages that Review shows above the box: this composer's replies that could not come
   *  back into it, and those another screen sent that still wait in the destination's one line
   *  or stepped out of it. */
  get messagesAboveTheBox(): SentMessage[] {
    return this.#ledger.messages.filter(message => !message.fromServer
      // The first card shows what other screens sent.
      && (this.#options.textKey === undefined || message.sentFrom === this.#key) && (
      message.fate.kind === 'waiting' || message.fate.kind === 'uncertain' || message.fate.kind === 'checking'
      || message.fate.kind === 'no_answer' || (message.fate.kind === 'refused' && (message.request?.answers_page || message.request?.answers_pages || message.restored || this.couldNotReturn(message) || message.sentFrom !== this.#key))));
  }

  /** Replies that left the own boxes of these messages before the boxes joined this one. */
  sentFromOwnBoxes(sequences: readonly number[]): SentMessage[] {
    return this.#ledger.messages.filter(({ fate, sentFrom }) => fate.kind === 'sending' && sequences.some(sequence => sentFrom === `${this.#key}:${sequence}`));
  }

  async sendAgain(message: SentMessage): Promise<void> {
    const checked = await this.#ledger.checkBeforeSendingAgain(message.messageId);
    if (!checked?.request) return;
    if (checked.fate.kind === 'no_answer' || checked.fate.kind === 'checking') {
      await this.#ledger.post(message.messageId);
    } else if (checked.fate.kind === 'uncertain' || checked.fate.kind === 'refused') {
      const now = Date.now();
      const id = mintSentMessageId(now);
      const error = await this.#ledger.add({ ...checked, messageId: id, restored: false, sentAtUnixMilliseconds: now,
        request: { ...checked.request, sender_message_id: id, sent_at_unix_milliseconds: now }, fate: { kind: 'waiting' } });
      if (error) this.error = error;
      else await this.#ledger.apply({kind: 'remove', messageId: message.messageId});
    }
  }
  /** The box could not be saved with this reply in it, so the reply stays out until Edit. */
  couldNotReturn(reply: SentMessage): boolean {
    return this.#notReturned.includes(reply.messageId);
  }
  /** Try Again on a message that stepped out of the line. A file that has to be attached again
   *  brings it into this box instead. */
  async retryInLine(message: SentMessage): Promise<void> {
    if (message.fate.kind === 'no_answer' || (message.fate.kind === 'refused' && !message.fate.local)) return this.sendAgain(message);
    if (!await this.#ledger.retry(message.messageId)) await this.edit(message);
  }
  removeFromLine(message: SentMessage): Promise<void> {
    return this.#ledger.discard(message.messageId);
  }
  /** A reply is being saved, uploaded, waiting its turn, on its way, or being checked. */
  get sending(): boolean {
    return this.#saving > 0 || this.replies.some(reply => reply.fate.kind === 'waiting' || reply.fate.kind === 'sending' || reply.fate.kind === 'checking');
  }
  get submitting(): boolean {
    return this.#saving > 0 || this.#editing || this.replies.some(reply => reply.fate.kind === 'sending');
  }

  /** The words are leaving the box for a reply, or come back from one. */
  get moving(): boolean { return this.#saving > 0 || this.#editing; }

  get draftKey() { return this.#key; }
  /** Home holds a reply this visit sent, because the agent is busy. */
  get hasHeldReply() {
    return this.#ledger.messages.some(message => this.#acceptedIds.includes(message.messageId)
      && message.fate.kind === 'held' && message.fate.heldPromptId !== null);
  }
  /** The note under a box that stays on screen while a reply is held. */
  get heldNote(): string | undefined {
    if (!this.hasHeldReply) return undefined;
    const recipient = { chief: 'the Boss', manager: 'the Manager', ticket: 'the task' }[this.#options.owner.kind];
    return `Queued. It goes when ${recipient} finishes its turn.`;
  }
  get hasUnsettled() { return this.#saving > 0 || this.replies.length > 0; }
  get #transfers() { return attachmentTransfersFor(this.textKey, attachmentUploadAdapter); }
  /** The draft that this reply shares with the conversation, so a voice note is shared too. A late card has its own. */
  get textKey() { return this.#options.textKey ?? messageDraftKey(this.#options.owner); }
  get text() { return this.#draft.text; }
  set text(value: string) {
    this.#draft.text = value;
  }
  get uploads() { return openAttachmentDraft(this.textKey); }
  readonly work = new ReviewMessageWork(() => this.hasDraft || this.recording || this.intakeBusy);
  get hasDraft() { return Boolean(this.text.trim() || this.uploads.length); }

  retain(): void {
    const entry = mounted.get(this.#key)!;
    // The replacement card can acquire this composer during setup, before
    // the old card's cleanup and the replacement's onMount run.
    entry.references += 1;
    onDestroy(() => {
      entry.references -= 1;
      this.#disposeIfIdle();
    });
  }

  mount(): () => void {
    const entry = mounted.get(this.#key)!;
    entry.mounts += 1;
    if (entry.mounts === 1) {
      const scope = this.#mountsAbort = new AbortController();
      // A send can finish after the card closes. Its recovery lives with the composer.
      if (!this.#watchReplies) this.#watchReplies = $effect.root(() => {
        watchReplyRecovery(this);
        $effect(() => {
          for (const reply of this.replies) {
            if (reply.restored) continue;
            for (const upload of messageUploads(reply)) {
              // File transfer ownership stays with the draft registry; the
              // same reactive handles now belong to this outgoing message.
              void upload.phase;
              void upload.uploadId;
            }
          }
          if (this.replies.some(reply => !reply.restored && messageUploads(reply).length))
            untrack(() => this.#ledger.touch(false));
        });
      });
      this.#watchQueue = $effect.root(() => {
        $effect(() => {
          const id = this.uploadDestination.expected_conversation_id;
          if (id === null) return;
          const queue = this.#queue = untrack(() => watchQueue(id, this.#ledger));
          return () => { this.#queue = undefined; queue.close(); };
        });
      });
      if (!this.ready) this.#restoring = this.#restore(scope.signal);
      if (get(connectionStatus) === 'connected') void this.reconcile();
      this.#unsubscribe = onConnected(() => {
        if (this.returnedNote === NOT_SENT_UNREACHABLE) this.returnedNote = undefined;
        void this.reconcile();
      });
    }
    return () => {
      entry.mounts -= 1;
      if (entry.mounts > 0) return;
      this.#mountsAbort?.abort();
      this.#unsubscribe?.();
      this.#watchQueue?.();
      // A late box that joined the one box leaves its files and its recording there.
      if (this.#options.textKey !== undefined) this.intakeBusy = this.recording = false;
      this.#disposeIfIdle();
    };
  }

  /** The box of a late message can be gone when its words come back. They then go to the one box. */
  async #joinOneBox(): Promise<void> {
    if (this.#options.textKey !== undefined && !isReviewReplyOpen(this.textKey))
      await recoverChatDraft(messageDraftKey(this.#options.owner)).catch(() => undefined);
  }

  /** The words of a reply are back in a box, and the note says why. */
  cameBack(note: string): void {
    const box = boxOf(this.textKey) ?? boxOf(messageDraftKey(this.#options.owner)) ?? this;
    box.returnedText = box.text;
    box.returnedNote = note;
  }

  #disposeIfIdle(): void {
    const entry = mounted.get(this.#key);
    if (entry?.references !== 0 || entry.mounts !== 0 || this.#editing || this.sending) return;
    this.#watchReplies?.();
    this.#stopHearing();
    mounted.delete(this.#key);
  }


  async #importFiles(): Promise<SentMessagePiece[]> {
    const pieces = await importMessageFiles(this.textKey, this.uploadDestination, this.#options.attachmentDraftId);
    this.#savedDraftUnread = false;
    return pieces;
  }

  async #restore(signal: AbortSignal): Promise<void> {
    try {
      try { this.#updateUploadDestination(await this.#options.destination()); } catch { /* Retry at reconnect or Send. */ }
      if (signal.aborted) return;
      try { await this.#importFiles(); }
      catch (problem) {
        this.#savedDraftUnread = true;
        this.error = problem;
      }
      if (signal.aborted) return;
      await this.#ledger.load();
      if (signal.aborted) return;
    } catch (problem) {
      if (!signal.aborted) this.error = problem;
    } finally {
      if (!signal.aborted) this.ready = true;
    }
    if (signal.aborted) return;
    void this.#ledger.pump().then(() => this.reconcile());
  }

  /** A reply home took now: it is sent, so the card can finish, and the queue is read so a
   *  held reply shows its note. */
  #accepted(reply: SentMessage): void {
    const through = reply.request?.owner_read_through_sequence;
    const newest = this.accepted?.through === undefined || (through !== undefined && through >= this.accepted.through);
    this.accepted = { through: newest ? through : this.accepted!.through,
      finished: [...this.accepted?.finished ?? [], ...reply.request?.owner_finished_sequences ?? []] };
    this.#acceptedIds = [...this.#acceptedIds, reply.messageId];
    if (this.#options.legacyConversationId === undefined && !this.uploads.length
      && reply.conversationId !== this.uploadDestination.expected_conversation_id
      && reply.request?.conversation_id === this.uploadDestination.expected_conversation_id) {
      this.#updateUploadDestination(reply.conversationId);
    }
    this.#queue?.refresh();
    this.#disposeIfIdle();
  }

  /** Ask home what became of replies that have no settled answer. */
  async reconcile(): Promise<void> {
    if (!this.ready) return;
    if (!this.#destinationKnown) void Promise.resolve().then(() => this.#options.destination()).then(id => this.#updateUploadDestination(id), () => {});
    await this.#ledger.check();
  }

  #updateUploadDestination(conversationId: string | null) {
    this.uploadDestination = { ...this.#options.owner, expected_conversation_id: conversationId };
    this.#destinationKnown = true;
  }

  /** `through` finishes every message up to it, and `finished` only the messages that it names. */
  async send(through?: number, finished?: readonly number[], answers?: ReplyAnswers): Promise<void> {
    if (!this.ready) {
      const files = this.uploads;
      const text = this.text;
      await this.#restoring;
      if (!this.ready) return;
      if (text !== this.text || files.length !== this.uploads.length || files.some((file, i) => file !== this.uploads[i])) {
        this.error = "The saved draft changed this reply. Check the words and files before sending.";
        return;
      }
    }
    if (answers?.waits || (!this.hasDraft && !answers?.text)) return;
    this.error = null;
    if (this.returnedNote === NOT_SENT_UNREACHABLE) this.returnedNote = undefined;
    // Chief can start a new conversation after Review opened, so ask where the reply goes now.
    // The box is locked while it asks, and keeps the draft if it cannot find out.
    try {
      const destination = canPost() ? await this.#options.destination() : this.uploadDestination.expected_conversation_id;
      if (destination !== this.uploadDestination.expected_conversation_id) this.#updateUploadDestination(destination);
    } catch (problem) {
      this.error = problem;
      return;
    }
    const uploads = this.uploads;
    const originalText = this.text;
    const text = noteWithAnswers(originalText.trim(), answers?.text ?? "");
    const submitted = answers?.tiles.flatMap(({ sequence, place }) => sequence === undefined || place === undefined ? [] : [{ sequence, place }]) ?? [];
    const partial = finished && this.work.waitsAfter(submitted, Boolean(originalText.trim() || uploads.length));
    const content: SentMessagePiece[] = text ? [{piece:"text", text}] : [];
    if (!uploads.length && !content.length) return;
    const conversationId = uploads[0]?.destination.expected_conversation_id ?? this.uploadDestination.expected_conversation_id;
    const sentAtUnixMilliseconds = Date.now();
    const messageId = mintSentMessageId(sentAtUnixMilliseconds);
    rememberSentAttachments(messageId, uploads);
    const reply: SentMessage = {
      messageId, restored: false, sentFrom: this.#key, conversationId, content, senderLabel: 'owner', mode: 'steer',
      sentAtUnixMilliseconds, queueWhilePending: false, ...(uploads.length ? { uploads } : {}),
      request: { conversation_id: conversationId, sender_label: 'owner', mode: 'steer', sender_message_id: messageId,
        sent_at_unix_milliseconds: sentAtUnixMilliseconds, ...(through === undefined ? {} : { owner_read_through_sequence: through }),
        ...answers?.request,
        // Answers alone finish only their own messages while another form in the box waits.
        ...(finished && { owner_finished_sequences: partial
          ? finished.filter(sequence => submitted.some(page => page.sequence === sequence) && !this.work.waitsAfter(submitted, false, sequence)) : finished }),
        ...(partial && { owner_read_through_sequence: 0 }) },
      fate: { kind: 'waiting' }
    };
    this.#saving += 1;
    const refusal = await this.#ledger.submit(reply, true, undefined, this.textKey);
    if (!refusal) { answers?.sent(); removeDraftUploads(uploads); }
    // Recovery must not prepend the refused reply to its own submitted words.
    this.#draft.clearSubmitted(originalText);
    this.#saving -= 1;
    void this.#joinOneBox();
    if (refusal) {
      // Nothing was kept, so the reply comes back to the box with the reason, as a refused one does.
      await this.#ledger.apply({ kind: 'add', message: { ...reply, fate: { kind: 'refused', reason: refusal, local: true } } }, false);
      await tick();
      this.#disposeIfIdle();
      return;
    }
    {
      // A refused or unsure reply is back in the box before the send ends, so the box keeps its size.
      await tick();
    }
  }

  /** Put a reply that came back into the box, before anything already written there. If the box
   *  cannot be saved with it, the box is as it was and the reply stays above it. */
  async edit(reply: SentMessage): Promise<boolean> {
    const pausedInLine = reply.fate.kind === 'waiting' && !!reply.fate.paused;
    if (this.submitting || this.intakeBusy || (!pausedInLine && !['refused', 'no_answer', 'uncertain'].includes(reply.fate.kind))) return false;
    const pieces = reply.content as SentMessagePiece[];
    this.#editing = true;
    this.error = null;
    try {
      if (this.#savedDraftUnread) await this.#importFiles();
      const destination = { ...this.#options.owner, expected_conversation_id: reply.request?.conversation_id ?? reply.conversationId };
      const before = this.uploads;
      const uploads = editUploads(this.textKey, destination, pieces, messageUploads(reply));
      const added = uploads.filter(file => !before.includes(file));
      const bytes = added.filter(file => file.file);
      if (bytes.length) await saveAttachmentFiles(bytes);
      const current = this.uploads;
      if (!publishAttachmentDraft(this.textKey, [...current, ...added])) {
        publishAttachmentDraft(this.textKey, current);
        throw new Error('The attachments could not be saved in this browser.');
      }
      this.text = [messageContentText(pieces), this.text].filter(Boolean).join('\n\n');
      await flushDrafts();
      await this.#ledger.apply({ kind: 'remove', messageId: reply.messageId });
      resumeDraftUploads(this.textKey, added);
      return true;
    } catch (problem) {
      this.error = problem;
      if (reply.sentFrom === this.#key && !this.couldNotReturn(reply)) this.#notReturned = [...this.#notReturned, reply.messageId];
      return false;
    } finally {
      this.#editing = false;
      await this.#joinOneBox();
      this.#disposeIfIdle();
    }
  }
}
