import { onDestroy, tick, untrack } from 'svelte';
import { get } from 'svelte/store';
import { connectionStatus, LIVE_FEED_RETRY_MS, onConnected } from '../liveSocket';
import { isPanelsUnreachable, NOT_SENT_UNREACHABLE, reachPanels } from '../connectionSign';
import { messageDraftKey, textDraft } from '../conversation/composerDraft';
import { mintSentMessageId } from '../conversation/outgoing';
import { watchReplyRecovery } from './replyRecovery.svelte';
import { messageUploads } from "../conversation/sentMessages/parts";
import type { SentMessage } from '../conversation/sentMessages/fate';
import { sentMessageLedgerFor, type SentMessageLedger } from '../conversation/sentMessages/ledger.svelte';
import { heldPromptLenses } from '../conversation/lens';
import { rememberSentAttachments } from '../conversation/localSentMedia';
import type { SendOwner } from '../conversation/ownerSend';
import { attachmentTransfersFor, openAttachmentDraft, publishAttachmentDraft, removeDraftUploads } from '../conversation/attachmentUploads/uploads';
import { editUploads, importMessageFiles, resumeDraftUploads } from '../conversation/attachmentUploads/messageDraft';
import { saveAttachmentFiles } from '../conversation/attachmentUploads/updateHandoff';
import { attachmentUploadAdapter } from '../conversation/attachmentUploads/adapter';
import type { PendingAttachment, UploadDestination } from '../conversation/attachmentUploads/contracts';
import { messageContentText, openConversationTail, readConversation, type SentMessagePiece } from '../conversation/wire';


/** A reply home has taken: accepted, held for a busy agent, or delivered. */
function homeHasIt(reply: SentMessage): boolean {
  return reply.fate.kind === 'accepted' || reply.fate.kind === 'held' || reply.fate.kind === 'delivered';
}

type Options = {
  draftKey: string;
  attachmentDraftId: string;
  owner: SendOwner;
  destination: () => string | null | Promise<string | null>;
  /** Where the build before the sent-message ledger kept this composer's replies. Read once. */
  attemptKey: string;
  attemptMetadataKey: string;
  legacyConversationId?: string;
};

// A card and its bar beneath an open artifact edit one draft and send from one list.
const mounted = new Map<string, { composer: ReviewReplyComposer; references: number; mounts: number }>();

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
  #refreshQueue?: () => Promise<void>;
  #draft: ReturnType<typeof textDraft>;
  returnedNote = $state<string>();
  uploadDestination: UploadDestination = $state({ kind: 'chief', id: 'chief', expected_conversation_id: null });
  attachmentReady = $state(false);
  /** The saved draft could not be read yet, so nothing may replace it. */
  #savedDraftUnread = false;
  #notReturned = $state.raw<readonly string[]>([]);
  ready = $state(false);
  intakeBusy = $state(false);
  error = $state<unknown>(null);
  /** The newest reply home accepted, and the read boundary it was sent with. */
  accepted = $state<{ through: number | undefined } | null>(null);
  /** The IDs of replies home accepted in this visit. Only the queue read below says which are still held. */
  #acceptedIds = $state.raw<string[]>([]);

  constructor(options: Options) {
    this.#options = options;
    this.#key = options.draftKey;
    this.#draft = textDraft(messageDraftKey(options.owner));
    this.uploadDestination = { ...options.owner, expected_conversation_id: options.legacyConversationId ?? null };
    this.#ledger = sentMessageLedgerFor(options.owner);
    // A reply home takes now shows as sent. One it had taken before this composer heard of it
    // does not show again.
    this.#stopHearing = this.#ledger.onFateMoved((message, before) => {
      if (message.sentFrom === this.#key && !['accepted', 'held', 'delivered'].includes(before) && homeHasIt(message)) this.#accepted(message);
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
    return this.#ledger.messages.filter(message => !message.fromServer && (message.sentFrom === this.#key ? this.couldNotReturn(message) && !homeHasIt(message)
      : message.fate.kind === 'waiting' || (message.fate.kind === 'refused' && message.fate.local === true)));
  }
  /** The box could not be saved with this reply in it, so the reply stays out until Edit. */
  couldNotReturn(reply: SentMessage): boolean {
    return this.#notReturned.includes(reply.messageId);
  }
  /** Try Again on a message that stepped out of the line. A file that has to be attached again
   *  brings it into this box instead. */
  async retryInLine(message: SentMessage): Promise<void> {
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
    return this.#editing || this.replies.some(reply => reply.fate.kind === 'sending');
  }

  get draftKey() { return this.#key; }
  /** Home holds a reply this visit sent, because the agent is busy. */
  get hasHeldReply() {
    return this.#ledger.messages.some(message => this.#acceptedIds.includes(message.messageId)
      && message.fate.kind === 'held' && message.fate.heldPromptId !== null);
  }
  /** The note under a box that stays on screen while a reply is held. */
  get heldNote(): string | undefined {
    if (!this.hasHeldReply) return undefined;
    const recipient = { chief: 'the Boss', manager: 'the Manager', ticket: 'the Worker' }[this.#options.owner.kind];
    return `Queued. It goes when ${recipient} finishes its turn.`;
  }
  get hasUnsettled() { return this.#saving > 0 || this.replies.length > 0; }
  get canAttach() {
    return this.attachmentReady && (this.uploadDestination.expected_conversation_id !== null || (this.#saving === 0
      && !this.replies.some(reply => reply.fate.kind === 'waiting' || reply.fate.kind === 'sending')));
  }
  get #transfers() { return attachmentTransfersFor(this.textKey, attachmentUploadAdapter); }
  /** The draft that this reply shares with the conversation, so a voice note is shared too. */
  get textKey() { return messageDraftKey(this.#options.owner); }
  get text() { return this.#draft.text; }
  set text(value: string) {
    this.#draft.text = value;
  }
  get uploads() { return openAttachmentDraft(this.textKey); }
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
            for (const upload of messageUploads(reply)) {
              // File transfer ownership stays with the draft registry; the
              // same reactive handles now belong to this outgoing message.
              void upload.phase;
              void upload.uploadId;
            }
          }
          untrack(() => this.#ledger.touch(false));
        });
      });
      this.#watchQueue = $effect.root(() => {
        $effect(() => {
          const id = this.uploadDestination.expected_conversation_id;
          return untrack(() => this.#observeQueue(id));
        });
      });
      if (!this.ready) void this.#restore(scope.signal);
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
      this.#disposeIfIdle();
    };
  }

  #observeQueue(id: string | null): (() => void) | undefined {
    if (id === null) return;

    const scope = new AbortController();
    let closeTail: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopWaitingForSocket: (() => void) | undefined;
    let reading = false;
    let requested = false;
    const refresh = async () => {
      requested = true;
      if (reading || scope.signal.aborted) return;
      reading = true;
      try {
        while (requested && !scope.signal.aborted) {
          requested = false;
          const view = await readConversation(id);
          if (scope.signal.aborted) return;
          // The queue tells the ledger which replies the agent's queue holds.
          void this.#ledger.apply({ kind: 'view', conversationId: id, drawn: new Set(), held: view.held_prompts, pending: view.pending_messages,
            shownInLenses: prompt => heldPromptLenses(prompt, 'owner') });
          closeTail ??= openConversationTail(id, view.latest_sequence, {
            onLiveFrame: frame => { if (frame.frame === 'held_prompts_changed') void refresh(); },
            onCommittedEvent: event => {
              if (event.kind === 'prompt' || event.kind === 'turn_ended'
                || event.kind === 'prompt_delivery_refused' || event.kind === 'prompt_delivery_uncertain'
                || event.kind === 'prompt_discarded') void refresh();
            },
            // A dropped socket reads again when the next socket is ready, from where the record is then.
            onTrouble: dropped => { closeTail = undefined; if (dropped) readWhenConnected(); else scheduleRetry(); }
          });
        }
      } catch {
        scheduleRetry();
      } finally {
        reading = false;
      }
    };
    const readWhenConnected = () => {
      if (scope.signal.aborted || stopWaitingForSocket !== undefined) return;
      stopWaitingForSocket = onConnected(() => {
        stopWaitingForSocket?.();
        stopWaitingForSocket = undefined;
        void refresh();
      });
    };
    const scheduleRetry = () => {
      if (scope.signal.aborted || retry !== undefined) return;
      retry = setTimeout(() => {
        retry = undefined;
        void refresh();
      }, LIVE_FEED_RETRY_MS);
    };

    this.#refreshQueue = refresh;
    void refresh();
    return () => {
      this.#refreshQueue = undefined;
      scope.abort();
      clearTimeout(retry);
      stopWaitingForSocket?.();
      closeTail?.();
    };
  }

  #disposeIfIdle(): void {
    const entry = mounted.get(this.#key);
    if (entry?.references !== 0 || entry.mounts !== 0 || this.#editing || this.sending) return;
    this.#watchReplies?.();
    this.#stopHearing();
    mounted.delete(this.#key);
  }

  #content(attachments: SentMessagePiece[] = []): SentMessagePiece[] {
    const text = this.text.trim();
    return [...(text ? [{ piece: 'text' as const, text }] : []), ...attachments];
  }

  async #importFiles(): Promise<SentMessagePiece[]> {
    const pieces = await importMessageFiles(this.textKey, this.uploadDestination, this.#options.attachmentDraftId);
    this.#savedDraftUnread = false;
    return pieces;
  }

  async #restore(signal: AbortSignal): Promise<void> {
    try {
      const openedText = this.text;
      try { this.#updateUploadDestination(await this.#options.destination()); } catch { /* Retry at reconnect or Send. */ }
      if (signal.aborted) return;
      let attachments: SentMessagePiece[] | null = null;
      try { attachments = await this.#importFiles(); }
      catch (problem) {
        this.#savedDraftUnread = true;
        this.error = problem;
      }
      if (signal.aborted) return;
      await this.#ledger.importLegacy({ review: { payloadKey: this.#options.attemptKey, metadataKey: this.#options.attemptMetadataKey,
        legacyConversationId: this.#options.legacyConversationId, sentFrom: this.#key } });
      if (signal.aborted) return;
      // Older Review stored the very same text and attachments as both draft and send.
      // Preserve anything that differs, including a draft typed on this mount.
      const savedDraft = attachments && this.#content(attachments);
      const unrecordedUpload = this.uploads.some(upload => !savedDraft?.some(piece =>
        (piece.piece === 'attachment_upload' || piece.piece === 'video_upload') && piece.upload_id === upload.uploadId));
      if (savedDraft && !unrecordedUpload && openedText === this.text
        && this.replies.some(reply => !messageUploads(reply).length && JSON.stringify(reply.content) === JSON.stringify(savedDraft))) {
        this.text = '';
        removeDraftUploads(this.uploads);
      }
    } catch (problem) {
      if (!signal.aborted) this.error = problem;
    } finally {
      if (!signal.aborted) this.ready = true;
    }
    if (signal.aborted) return;
    for (const reply of this.replies) {
      for (const attachment of messageUploads(reply)) {
        if (attachment.uploadId && attachment.phase === 'ready') {
          attachment.phase = 'validating';
          void this.#transfers.validate(attachment);
        }
      }
    }
    this.#ledger.touch(false);
    await this.reconcile();
  }

  /** A reply home took now: it is sent, so the card can finish, and the queue is read so a
   *  held reply shows its note. */
  #accepted(reply: SentMessage): void {
    const through = reply.request?.owner_read_through_sequence;
    if (this.accepted?.through === undefined || (through !== undefined && through >= this.accepted.through)) {
      this.accepted = { through };
    }
    this.#acceptedIds = [...this.#acceptedIds, reply.messageId];
    if (this.#options.legacyConversationId === undefined && !this.uploads.length
      && reply.conversationId !== this.uploadDestination.expected_conversation_id
      && reply.request?.conversation_id === this.uploadDestination.expected_conversation_id) {
      this.#updateUploadDestination(reply.conversationId);
    }
    void this.#refreshQueue?.();
    this.#disposeIfIdle();
  }

  /** Ask home what became of replies that have no settled answer. */
  async reconcile(): Promise<void> {
    if (!this.ready) return;
    if (!this.attachmentReady) void Promise.resolve().then(() => this.#options.destination()).then(id => this.#updateUploadDestination(id), () => {});
    await this.#ledger.check();
  }

  #updateUploadDestination(conversationId: string | null) {
    this.uploadDestination = { ...this.#options.owner, expected_conversation_id: conversationId };
    this.attachmentReady = true;
  }

  async send(through?: number): Promise<void> {
    if (!this.ready || !this.hasDraft) return;
    this.error = null;
    if (this.returnedNote === NOT_SENT_UNREACHABLE) this.returnedNote = undefined;
    // In the first seconds of a drop the reply waits, and goes if the connection is back in time.
    // Once the page shows the drop, it stays in the box with a note.
    this.#saving += 1;
    let reached = true;
    try { await reachPanels(NOT_SENT_UNREACHABLE); }
    catch (problem) {
      if (!isPanelsUnreachable(problem)) throw problem;
      reached = false;
      this.returnedNote = problem.message;
    } finally { this.#saving -= 1; }
    // Review can close while the reply waits.
    if (!reached) { this.#disposeIfIdle(); return; }
    // Chief can start a new conversation after Review opened, so ask where the reply goes now.
    // The box is locked while it asks, and keeps the draft if it cannot find out.
    try {
      const destination = await this.#options.destination();
      if (destination !== this.uploadDestination.expected_conversation_id) this.#updateUploadDestination(destination);
    } catch (problem) {
      this.error = problem;
      return;
    }
    const uploads = this.uploads;
    const originalText = this.text;
    const content = this.#content();
    if (!uploads.length && !content.length) return;
    const conversationId = uploads.length ? uploads[0].destination.expected_conversation_id : this.uploadDestination.expected_conversation_id;
    const sentAtUnixMilliseconds = Date.now();
    const messageId = mintSentMessageId(sentAtUnixMilliseconds);
    rememberSentAttachments(messageId, uploads);
    const reply: SentMessage = {
      messageId, restored: true, sentFrom: this.#key, conversationId, content, senderLabel: 'owner', mode: 'steer',
      sentAtUnixMilliseconds, queueWhilePending: false, ...(uploads.length ? { uploads } : {}),
      request: { conversation_id: conversationId, sender_label: 'owner', mode: 'steer', sender_message_id: messageId,
        sent_at_unix_milliseconds: sentAtUnixMilliseconds, ...(through === undefined ? {} : { owner_read_through_sequence: through }) },
      fate: { kind: 'waiting' }
    };
    removeDraftUploads(uploads);
    this.#saving += 1;
    // A reply with nothing ahead of it in the destination's line goes now, and the send waits for
    // home's answer, as the box does. One behind another, or with files, waits its turn.
    const goesNow = !uploads.length && !this.#ledger.lineIsBusy;
    if (goesNow) Object.assign(reply, { fate: { kind: 'sending' }, postedAtUnixMilliseconds: sentAtUnixMilliseconds });
    const refusal = await this.#ledger.add(reply, { pump: !goesNow });
    this.#saving -= 1;
    // The ledger or the refusal below now owns these words. Keep any later edits.
    this.#draft.clearSubmitted(originalText);
    if (refusal) {
      // Nothing was kept, so the reply comes back to the box with the reason, as a refused one does.
      await this.#ledger.apply({ kind: 'add', message: { ...reply, fate: { kind: 'refused', reason: refusal, local: true } } }, false);
      await tick();
      this.#disposeIfIdle();
      return;
    }
    if (goesNow) {
      await this.#ledger.post(messageId);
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
      await this.#ledger.apply({ kind: 'remove', messageId: reply.messageId });
      resumeDraftUploads(this.textKey, added);
      return true;
    } catch (problem) {
      this.error = problem;
      if (reply.sentFrom === this.#key && !this.couldNotReturn(reply)) this.#notReturned = [...this.#notReturned, reply.messageId];
      return false;
    } finally {
      this.#editing = false;
      this.#disposeIfIdle();
    }
  }
}
