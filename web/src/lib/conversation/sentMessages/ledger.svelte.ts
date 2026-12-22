/** The sent-message ledger: the one owner of every message this browser sends.
 *
 * There is one ledger per destination (the Chief, a Manager, a Ticket), shared by the
 * conversation pane, its composer and Review. Every input goes through `apply`, which runs
 * the one reducer in fate.ts. The ledger saves itself after each change, runs the uploads of
 * the messages it holds, sends waiting messages in one line and in order, asks home about
 * messages without an answer, and gives up on a request that never answers. It lives as long
 * as the tab, so leaving a page stops none of this. Screens only read `messages`. */
import { ownerSendPath, postOwnerSend, readOwnerSend, type SendOwner } from "../ownerSend";
import { theMachineIsOfflineRefusal, theServerRefusedTheSend } from "../outgoing";
import { messageUploads, requestContent } from "./parts";
import { saveAttachmentFiles } from "../videoUploads/updateHandoff";
import { AttachmentTransfers, attachmentIsTransferring, handOverAttachment, releaseAttachment } from "../videoUploads/uploads";
import { videoUploadAdapter } from "../videoUploads/adapter";
import type { AttachmentUploadAdapter, PendingAttachment } from "../videoUploads/contracts";
import type { DeliveredMessage, OwnerSendBody } from "../wire";
import { importLegacySentMessages } from "./legacy";
import { holdsTheLine, nextSendDeadline, reduceSentMessages, refusedByHome, savedSessionIsMissing, type SentMessage, type SentMessageFate, type SentMessageInput,
  type SentMessageState } from "./fate";
import { recallSentMessages, releaseBytes, reserveBytes, saveSentMessages } from "./store";

export type SentMessageTransport = (body: OwnerSendBody) => Promise<DeliveredMessage>;
type Answered = (message: SentMessage, answer: DeliveredMessage) => void;
type FateMoved = (message: SentMessage, before: SentMessageFate["kind"]) => void;

const ledgers = new Map<string, SentMessageLedger>();

export function sentMessageLedgerKey(owner: SendOwner): string {
  return owner.kind === "chief" ? "owner:chief" : `owner:${owner.kind}:${owner.id}`;
}

/** The ledger for one destination. Every screen that sends there gets the same one. */
export function sentMessageLedger(key: string, owner: SendOwner | null = null): SentMessageLedger {
  let ledger = ledgers.get(key);
  if (!ledger) { ledger = new SentMessageLedger(key, owner); ledgers.set(key, ledger); }
  return ledger;
}

export function sentMessageLedgerFor(owner: SendOwner): SentMessageLedger {
  return sentMessageLedger(sentMessageLedgerKey(owner), owner);
}

/** The words for a limit a message passes. */
export const BYTE_LIMIT_NOTES = {
  images: "Wait for an outstanding image message to reach the conversation.",
  files: "Wait for an outstanding file message to reach the conversation."
} as const;
export const NOT_SAVED_NOTE = "The file could not be saved in this browser. It was returned to the composer.";
/** How long the ledger waits before each new try of a dropped upload. Once these are used up,
 *  the message steps out of the line. */
export const UPLOAD_RETRY_WAITS_MILLISECONDS = [2_000, 5_000, 10_000, 20_000] as const;
const ASK_AFTER_NO_ANSWER_MILLISECONDS = 5_000;
/** Try Again on a message whose file is gone: only Edit can bring the file back. */
export const SELECT_THE_FILE_AGAIN_NOTE = "The file has to be selected again. Press Edit, attach the file, then send.";
export const FILE_GONE_NOTE = "The file was not kept after the page closed. Edit the message to attach it again.";

export class SentMessageLedger {
  readonly key: string;
  readonly owner: SendOwner | null;
  messages = $state.raw<readonly SentMessage[]>([]);
  /** Whether what this tab saved before has been read back. */
  ready = $state(false);
  #state: SentMessageState = { messages: [], settledIds: [] };
  #loading: Promise<void> | null = null;
  #transports: SentMessageTransport[] = [];
  #answered = new Set<Answered>();
  #fateMoved = new Set<FateMoved>();
  #checking = new Map<string, Promise<boolean>>();
  #posting = new Set<string>();
  #pumping = false;
  #deadline: ReturnType<typeof setTimeout> | undefined;
  /** Messages being added whose saved copy is not confirmed yet. Nothing sends them. */
  #saving = 0;
  #uploadAdapter: AttachmentUploadAdapter;
  #transfers: AttachmentTransfers | null = null;
  /** How many times each file was started again, and the wait before its next try. */
  #uploadTries = new WeakMap<PendingAttachment, number>();
  #uploadWaits = new Map<PendingAttachment, ReturnType<typeof setTimeout>>();

  constructor(key: string, owner: SendOwner | null, uploadAdapter: AttachmentUploadAdapter = videoUploadAdapter) {
    this.key = key;
    this.owner = owner;
    this.#uploadAdapter = uploadAdapter;
    if (owner) this.#transports.push(body => postOwnerSend(ownerSendPath(owner), body));
  }

  #uploads(): AttachmentTransfers {
    this.#transfers ??= new AttachmentTransfers(this.#uploadAdapter, () => this.touch());
    return this.#transfers;
  }

  /** Read back what this tab saved, once. Later callers wait for the same read. */
  load(): Promise<void> {
    this.#loading ??= (async () => {
      const saved = await recallSentMessages(this.key);
      this.apply({ kind: "recalled", messages: saved }, false);
      this.ready = true;
    })();
    return this.#loading;
  }

  /** Bring in what the build before the ledger saved under its old keys. */
  async importLegacy(sources: Parameters<typeof importLegacySentMessages>[0]): Promise<void> {
    await this.load();
    const { messages, forget } = await importLegacySentMessages(sources);
    if (messages.length === 0) { forget(); return; }
    for (const message of messages) reserveBytes(message);
    if (await this.apply({ kind: "recalled", messages })) forget();
  }

  /** Feed one input. Hands back whether the saved copy holds the result. */
  apply(input: SentMessageInput, save = true): Promise<boolean> {
    return this.#apply(input, save, true);
  }

  #apply(input: SentMessageInput, save: boolean, pump: boolean): Promise<boolean> {
    const next = reduceSentMessages(this.#state, input);
    if (next === this.#state) return Promise.resolve(true);
    for (const message of next.messages) for (const upload of messageUploads(message)) handOverAttachment(upload, () => this.touch());
    const kept = new Set(next.messages.map(message => message.messageId));
    for (const message of this.#state.messages) if (!kept.has(message.messageId)) {
      releaseBytes(message.messageId);
      for (const upload of messageUploads(message)) {
        clearTimeout(this.#uploadWaits.get(upload));
        this.#uploadWaits.delete(upload);
        releaseAttachment(upload);
      }
    }
    const before = new Map(this.#state.messages.map(message => [message.messageId, message.fate.kind]));
    this.#state = next;
    this.messages = this.#state.messages;
    for (const message of next.messages) {
      const was = before.get(message.messageId);
      if (was !== undefined && was !== message.fate.kind) for (const listener of this.#fateMoved) listener(message, was);
    }
    this.#scheduleDeadline();
    const saved = save ? this.save() : Promise.resolve(true);
    if (pump) void saved.then(() => this.pump());
    return saved;
  }

  #localMessages(): SentMessage[] {
    return this.#state.messages.filter(message => !message.fromServer && message.fate.kind !== "delivered");
  }

  save(): Promise<boolean> {
    return saveSentMessages(this.key, () => this.#localMessages());
  }

  find(messageId: string): SentMessage | undefined {
    return this.#state.messages.find(message => message.messageId === messageId);
  }

  /** Take a new message, saved before it goes. Hands back why it could not be taken, or null. */
  async add(message: SentMessage, { pump = true } = {}): Promise<string | null> {
    // Reserve a place before the first await. A second screen cannot overtake the file save.
    this.#saving++;
    try {
      if (!this.ready) await this.load();
      const pendingFiles = messageUploads(message).filter(file => file.file);
      if (pendingFiles.length) {
        try { await saveAttachmentFiles(pendingFiles); }
        catch { return NOT_SAVED_NOTE; }
      }
      const limit = reserveBytes(message);
      if (limit) return BYTE_LIMIT_NOTES[limit];
      // Publish only after commit, inside the same write queue. A concurrent progress
      // update cannot persist an unconfirmed send or omit an admitted one.
      const saved = await saveSentMessages(this.key,
        () => [...this.#localMessages().filter(other => other.messageId !== message.messageId), message],
        () => void this.#apply({ kind: "add", message }, false, false));
      if (!saved) {
        releaseBytes(message.messageId);
        return messageUploads(message).length || message.content.some(part => part.piece !== "text")
          ? NOT_SAVED_NOTE : "The message could not be saved in this browser. Your draft is still here.";
      }
      return null;
    } finally {
      this.#saving--;
      if (pump || this.#state.messages.some(other => other.fate.kind === "waiting")) void this.pump();
    }
  }

  /** The way out for messages this ledger sends by itself. The newest screen's way is used. */
  useTransport(transport: SentMessageTransport): () => void {
    this.#transports.push(transport);
    void this.pump();
    return () => { this.#transports = this.#transports.filter(candidate => candidate !== transport); };
  }

  /** Hear each message whose fate moves, with the fate it had. A message just added has none. */
  onFateMoved(listener: FateMoved): () => void {
    this.#fateMoved.add(listener);
    return () => this.#fateMoved.delete(listener);
  }

  onAnswered(listener: Answered): () => void {
    this.#answered.add(listener);
    return () => this.#answered.delete(listener);
  }

  /** Send one message now, and hand back its fate once home answered or did not. */
  async post(messageId: string, transport = this.#transports.at(-1)): Promise<SentMessageFate | null> {
    const message = this.find(messageId);
    if (!message?.request || !transport || this.#posting.has(messageId)) return message?.fate ?? null;
    const body: OwnerSendBody = { ...message.request, content: requestContent(message) };
    this.#posting.add(messageId);
    try {
      return await this.#post(messageId, message, body, transport);
    } finally {
      this.#posting.delete(messageId);
    }
  }

  async #post(messageId: string, message: SentMessage, body: OwnerSendBody, transport: SentMessageTransport): Promise<SentMessageFate | null> {
    if (!await this.apply({ kind: "posting", messageId, now: Date.now() })) {
      this.#stepOut(message, "This browser could not save the send. Try again.");
      return this.find(messageId)?.fate ?? null;
    }
    if (this.find(messageId)?.fate.kind !== "sending") {
      // It left, or something settled it, while its sending was being saved.
      return this.find(messageId)?.fate ?? null;
    }
    try {
      const answer = await transport(body);
      await this.apply({ kind: "answer", messageId, answer });
      const answered = this.find(messageId) ?? message;
      for (const listener of this.#answered) listener(answered, answer);
    } catch (error) {
      if (theServerRefusedTheSend(error)) {
        const offline = theMachineIsOfflineRefusal(error);
        await this.apply({ kind: "refused", messageId, reason: offline?.reason ?? (error as Error).message,
          ...(offline ? { detail: offline.detail, machineOffline: true } : {}) });
      } else {
        // No answer came back, so the message may or may not be there. Home is asked, after a
        // moment, so a request the server is still taking is not counted as lost.
        await this.apply({ kind: "no_answer", messageId });
        setTimeout(() => void this.check([messageId]), ASK_AFTER_NO_ANSWER_MILLISECONDS);
      }
    }
    return this.find(messageId)?.fate ?? null;
  }

  /** Send waiting messages in the order they were made, one line for the destination, whichever
   *  screen sent them. The first message that holds the line goes once its files are ready;
   *  everything behind it waits. A message that failed for good has stepped out of the line. */
  async pump(): Promise<void> {
    if (this.#pumping || this.#saving) return;
    this.#pumping = true;
    try {
      while (!this.#saving) {
        this.#tendUploads();
        const head = [...this.#state.messages].sort((one, other) => one.sentAtUnixMilliseconds - other.sentAtUnixMilliseconds)
          .find(message => this.#inLine(message));
        if (!head || head.fate.kind !== "waiting" || this.#transports.length === 0) return;
        if (!messageUploads(head).every(upload => upload.phase === "ready" && upload.uploadId)) return;
        const fate = await this.post(head.messageId);
        if (fate?.kind === "waiting") return;
      }
    } finally {
      this.#pumping = false;
    }
  }

  /** Keep the files of waiting messages moving. A file the page left behind, or one brought back
   *  after a reload, starts again from its saved bytes. A dropped one is tried again after a
   *  wait. A message whose file cannot go steps out of the line, so the rest goes on. */
  #tendUploads(): void {
    for (const message of this.#state.messages) {
      if (message.fromServer || message.fate.kind !== "waiting" || message.fate.paused) continue;
      for (const upload of messageUploads(message)) {
        if (attachmentIsTransferring(upload) || this.#uploadWaits.has(upload) || upload.phase === "ready") continue;
        if (upload.phase === "validating") {
          if (upload.uploadId) void this.#uploads().validate(upload);
          continue;
        }
        if (!upload.file) { this.#stepOut(message, upload.phase === "failed" && upload.error ? upload.error : FILE_GONE_NOTE); break; }
        const tries = this.#uploadTries.get(upload) ?? 0;
        if (upload.phase === "failed" && tries >= UPLOAD_RETRY_WAITS_MILLISECONDS.length) {
          this.#stepOut(message, upload.error ?? "The file could not be uploaded.");
          break;
        }
        // A file that failed waits before its next try. One the page left behind starts now.
        const failed = upload.phase === "failed";
        if (failed) this.#uploadTries.set(upload, tries + 1);
        const wait = failed ? UPLOAD_RETRY_WAITS_MILLISECONDS[tries]! : 0;
        this.#uploadWaits.set(upload, setTimeout(() => {
          this.#uploadWaits.delete(upload);
          if (this.#holds(upload)) void this.#uploads().start(upload);
        }, wait));
      }
    }
  }

  #holds(upload: PendingAttachment): boolean {
    return this.#state.messages.some(message => message.fate.kind === "waiting" && !message.fate.paused && messageUploads(message).includes(upload));
  }

  /** In the line, as `holdsTheLine` says. A ledger with no owner cannot ask home about a send
   *  without an answer, so such a send does not hold its line. */
  #inLine(message: SentMessage): boolean {
    return holdsTheLine(message) && (this.owner !== null || message.fate.kind !== "no_answer");
  }

  #stepOut(message: SentMessage, reason: string): void {
    void this.apply({ kind: "refused", messageId: message.messageId, reason, local: true });
  }

  /** Try again a message that stepped out of the line. Hands back false when a file has to be
   *  attached again, which only Edit can do. */
  async retry(messageId: string): Promise<boolean> {
    const message = this.find(messageId);
    if (!message) return false;
    const uploads = messageUploads(message);
    if (uploads.some(upload => upload.phase !== "ready" && !upload.file)) return false;
    for (const upload of uploads) {
      this.#uploadTries.delete(upload);
      clearTimeout(this.#uploadWaits.get(upload));
      this.#uploadWaits.delete(upload);
      if (upload.phase === "failed" || upload.phase === "interrupted") void this.#uploads().start(upload);
    }
    await this.apply({ kind: "retry", messageId });
    return true;
  }

  /** Take a message that has not gone out of the line, and stop its uploads. */
  async discard(messageId: string): Promise<void> {
    const message = this.find(messageId);
    if (!message) return;
    await this.apply({ kind: "remove", messageId });
    for (const upload of messageUploads(message)) this.#uploads().remove(upload);
  }

  /** Whether a new send has to wait behind one already in the line. */
  get lineIsBusy(): boolean {
    return this.#saving > 0 || this.#state.messages.some(message => this.#inLine(message));
  }

  /** Upload handles moved. Their messages are saved and sent if they can go. Plain handles
   *  are not reactive, so their messages are drawn again unless the caller's handles are. */
  touch(redraw = true): void {
    if (redraw && this.#state.messages.some(message => messageUploads(message).length)) {
      this.#state = { ...this.#state, messages: this.#state.messages.map(message => messageUploads(message).length ? { ...message } : message) };
      this.messages = this.#state.messages;
    }
    void this.save();
    void this.pump();
  }

  /** Ask home what became of messages that have no settled answer. */
  async check(ids?: readonly string[]): Promise<boolean> {
    const owner = this.owner;
    if (!owner) return false;
    await this.load();
    const asking = this.#state.messages.filter(message => !message.fromServer && message.request
      && !this.#posting.has(message.messageId)
      && (ids ? ids.includes(message.messageId)
        : !this.#checking.has(message.messageId) && ["checking", "no_answer", "accepted", "held"].includes(message.fate.kind)));
    const checked = await Promise.all(asking.map(message => this.#ask(owner, message.messageId)));
    return (!ids || ids.length === asking.length) && checked.every(Boolean);
  }

  /** One read at a time for one message. A read already on its way may have left home before the
   *  fact that raised this question, so it is waited for and never taken as the answer. */
  #ask(owner: SendOwner, messageId: string): Promise<boolean> {
    const earlier = this.#checking.get(messageId);
    const read: Promise<boolean> = (async () => {
      await earlier;
      try {
        const outcome = await readOwnerSend(owner, messageId);
        // A request that went out again while home was asked answers for itself.
        if (this.#posting.has(messageId)) return false;
        await this.apply({ kind: "owner_send", messageId, outcome });
        return true;
      } catch {
        // Unreachable: the next connection or a retry asks again.
        return false;
      }
    })().finally(() => { if (this.#checking.get(messageId) === read) this.#checking.delete(messageId); });
    this.#checking.set(messageId, read);
    return read;
  }

  /** Ask home about a message before it goes again, and hand it back as home left it. Null: home
   *  did not answer, the message left, or its saved session is missing, so no copy can arrive. */
  async checkBeforeSendingAgain(messageId: string): Promise<SentMessage | null> {
    if (!await this.check([messageId])) return null;
    const message = this.find(messageId);
    return message && !savedSessionIsMissing(message) ? message : null;
  }

  /** Take the record's receipts. One that settles this tab's message as refused does not say why,
   *  so home is asked about that message. Nothing waits for the read. */
  async takeReceipts(receipts: Extract<SentMessageInput, { kind: "receipts" }>["receipts"]): Promise<void> {
    const unexplained = receipts.filter(receipt => receipt.fate === "prompt_refused").map(receipt => receipt.sender_message_id)
      .filter(id => { const message = this.find(id); return message && !message.fromServer && !refusedByHome(message); });
    await this.apply({ kind: "receipts", receipts });
    const refused = unexplained.filter(id => { const message = this.find(id); return message && refusedByHome(message) && !savedSessionIsMissing(message); });
    if (refused.length) void this.check(refused);
  }

  /** Messages in one conversation that no row has answered for yet. */
  receiptCandidates(conversationId: string): string[] {
    return this.#state.messages.filter(message => !message.fromServer && message.conversationId === conversationId
      && ["sending", "checking", "no_answer", "accepted", "held"].includes(message.fate.kind)).map(message => message.messageId);
  }

  #scheduleDeadline(): void {
    clearTimeout(this.#deadline);
    const at = nextSendDeadline(this.#state.messages);
    if (at === null) return;
    // A send that ran out of time is asked about, so the line knows whether it arrived.
    this.#deadline = setTimeout(() => void this.apply({ kind: "deadline", now: Math.max(Date.now(), at) }).then(() => this.check()),
      Math.max(0, at - Date.now()));
  }

}

