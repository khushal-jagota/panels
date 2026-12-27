import type { ProposalMessage } from "../../../../server/proposal_editor/contracts.ts";
import { liveAttachmentDrafts, pendingUploadsAsPieces, publishAttachmentDraft } from "../conversation/attachmentUploads/uploads";
import type { PendingAttachment } from "../conversation/attachmentUploads/contracts";
import { textDraft } from "../conversation/composerDraft";
import { rememberSentAttachments } from "../conversation/localSentMedia";
import { mintSentMessageId } from "../conversation/outgoing";
import type { SentMessage } from "../conversation/sentMessages/fate";
import { sentMessageLedgerFor } from "../conversation/sentMessages/ledger.svelte";
import { messageUploads } from "../conversation/sentMessages/parts";
import { messageContentText, type SentMessagePiece } from "../conversation/wire";
import { fetchJson } from "../api";
import { queries } from "../queryCatalogue";
import { queryClient } from "../queryClient";
import { readChiefPointer } from "../review/chiefMessage";
import { endsOnly } from "../sendAnswers";
import type { ProposalEditor } from "./proposalEditor.svelte";

/** One message on the page: still in this browser, or with a row on the server. */
export type TalkLine = { id: string; words: string; sentAt: number; state: "waiting" | "failed" | "no_answer"; error?: string };
export type TalkAnswer = ProposalMessage & { answer: string };

/** What the person tells The Boss about the proposal of a stage. The message goes out in the one
 *  line of messages to The Boss, so it waits there when The Boss works. */
export class ProposalTalk {
  readonly draftKey: string;
  error = $state<string | null>(null);
  conversationId = $state<string | null>(null);
  #type: string;
  #editor: ProposalEditor;
  #rows: () => readonly ProposalMessage[];
  #ledger = sentMessageLedgerFor({ kind: "chief", id: "chief" });
  #draft: ReturnType<typeof textDraft>;
  /** Messages that the person let go, until the server forgets them too. */
  #gone = $state.raw<ReadonlySet<string>>(new Set());
  /** Messages that the server has, and the list of the server does not show yet. */
  #arriving = $state.raw<ReadonlySet<string>>(new Set());

  constructor(type: string, editor: ProposalEditor, rows: () => readonly ProposalMessage[]) {
    this.#type = type;
    this.#editor = editor;
    this.#rows = rows;
    this.draftKey = `proposal:${type}`;
    this.#draft = textDraft(this.draftKey);
  }

  mount(): () => void {
    void this.#ledger.load();
    readChiefPointer().then((id) => { this.conversationId = id; }, () => undefined);
    return this.#ledger.onFateMoved((message, before) => {
      if (message.sentFrom !== this.draftKey || !["accepted", "held", "delivered"].includes(message.fate.kind)) return;
      if (["accepted", "held", "delivered"].includes(before)) return;
      this.#arriving = new Set([...this.#arriving, message.messageId]);
      void this.#read().finally(() => { this.#arriving = new Set([...this.#arriving].filter((id) => id !== message.messageId)); });
    });
  }
  #read(): Promise<void> {
    return queryClient.invalidateQueries({ queryKey: queries.proposalMessages(this.#type).queryKey, exact: true });
  }

  get text(): string { return this.#draft.text; }
  set text(value: string) { this.#draft.text = value; }

  get #here(): ProposalMessage[] {
    return this.#rows().filter((row) => row.stage === this.#editor.stage && !this.#gone.has(row.message_id));
  }
  get lines(): TalkLine[] {
    const rows = this.#here;
    const known = new Set(this.#rows().map((row) => row.message_id));
    const local = this.#ledger.messages.filter((message) => message.sentFrom === this.draftKey && message.request?.proposal_stage?.stage === this.#editor.stage && !this.#gone.has(message.messageId));
    const lines = rows.flatMap((row): TalkLine[] => {
      if (row.state === "answered") return [];
      const failed = row.state === "not_sent" || local.some((message) => message.messageId === row.message_id && message.fate.kind === "refused");
      return [{ id: row.message_id, words: row.words || "Attachment", sentAt: row.sent_at, state: failed ? "failed" : row.state === "no_answer" ? "no_answer" : "waiting" }];
    });
    for (const message of local) {
      if (known.has(message.messageId)) continue;
      const { fate } = message;
      const failed = fate.kind === "refused" || (fate.kind === "no_answer" && fate.neverArrived === true) || (fate.kind === "waiting" && fate.paused !== undefined);
      if (!failed && !this.#arriving.has(message.messageId) && !["waiting", "sending", "checking", "no_answer"].includes(fate.kind)) continue;
      const words = messageContentText(message.content as SentMessagePiece[]) || "Attachment";
      lines.push({ id: message.messageId, words, sentAt: message.sentAtUnixMilliseconds / 1000, state: failed ? "failed" : "waiting", ...(fate.kind === "refused" ? { error: fate.reason } : {}) });
    }
    return lines.sort((one, other) => one.sentAt - other.sentAt);
  }
  get answers(): TalkAnswer[] {
    return this.#here.filter((row): row is TalkAnswer => row.answer !== null).sort((one, other) => one.answered_at! - other.answered_at!);
  }
  /** Undo stands beside the answer, and not at the top of the card. */
  get canUndo(): boolean {
    return this.answers.some((answer) => answer.change !== null);
  }

  async send(uploads: readonly PendingAttachment[]): Promise<void> {
    const words = this.text.trim();
    if (!words && !uploads.length) return;
    if (!this.lines.some((line) => line.state === "waiting")) this.letAnswersGo();
    const files = [...uploads];
    const pieces: SentMessagePiece[] = [...(words ? [{ piece: "text" as const, text: words }] : []), ...pendingUploadsAsPieces(files)];
    this.text = "";
    publishAttachmentDraft(this.draftKey, []);
    if (!await this.#send(pieces, files)) return;
    // Nothing was kept, so the words come back to the field.
    this.text = [words, this.text].filter(Boolean).join("\n\n");
    publishAttachmentDraft(this.draftKey, [...files, ...(liveAttachmentDrafts.get(this.draftKey) ?? [])]);
  }
  /** Hands back why this browser could not take the message, or null. */
  async #send(content: SentMessagePiece[], uploads: PendingAttachment[]): Promise<string | null> {
    const stage = this.#editor.stage;
    if (stage === null) return null;
    this.error = null;
    try { this.conversationId = await readChiefPointer(); }
    catch { /* The last known conversation serves. The server says when it is a wrong one. */ }
    const sentAt = Date.now(), messageId = mintSentMessageId(sentAt);
    const conversationId = uploads[0]?.destination.expected_conversation_id ?? this.conversationId;
    if (uploads.length) rememberSentAttachments(messageId, uploads);
    const message: SentMessage = {
      messageId, restored: true, sentFrom: this.draftKey, conversationId, content, senderLabel: "owner", mode: "queue",
      sentAtUnixMilliseconds: sentAt, queueWhilePending: false, ...(uploads.length ? { uploads } : {}),
      request: { conversation_id: conversationId, sender_label: "owner", mode: "queue", sender_message_id: messageId,
        sent_at_unix_milliseconds: sentAt, ...endsOnly(), proposal_stage: { worker_type: this.#type, stage } },
      fate: { kind: "waiting" }
    };
    this.error = await this.#ledger.add(message);
    return this.error;
  }

  async again(line: TalkLine): Promise<void> {
    const message = this.#ledger.find(line.id);
    // Home refused this message ID for good, or never saw it, so the same words go out with a new one.
    if (message && (message.fate.kind === "waiting" || (message.fate.kind === "refused" && message.fate.local))) { if (!await this.#ledger.retry(line.id)) await this.edit(line); return; }
    const uploads = message ? [...messageUploads(message)] : [];
    const content = (message?.content.filter((part) => part.piece === "text") ?? [{ piece: "text", text: line.words }]) as SentMessagePiece[];
    if (!await this.#send([...content, ...pendingUploadsAsPieces(uploads)], uploads)) await this.#forget(line.id);
  }
  async edit(line: TalkLine): Promise<void> {
    const message = this.#ledger.find(line.id);
    const uploads = message ? [...messageUploads(message)] : [];
    this.text = [message ? messageContentText(message.content as SentMessagePiece[]) : line.words, this.text].filter(Boolean).join("\n\n");
    if (uploads.length) publishAttachmentDraft(this.draftKey, [...uploads, ...(liveAttachmentDrafts.get(this.draftKey) ?? [])]);
    await this.#forget(line.id);
  }
  async remove(line: TalkLine): Promise<void> {
    const message = this.#ledger.find(line.id);
    if (message && !["accepted", "held", "delivered"].includes(message.fate.kind)) await this.#ledger.discard(line.id);
    await this.#forget(line.id);
  }
  async #forget(id: string): Promise<void> {
    this.#gone = new Set([...this.#gone, id]);
    if (this.#ledger.find(id)) await this.#ledger.apply({ kind: "remove", messageId: id });
    // The row can come back only after a reload of the page, and the person can remove it again then.
    await fetchJson(`/api/proposal-messages/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => undefined);
  }

  undo(): void {
    const { answers } = this, { stage } = this.#editor;
    this.letAnswersGo();
    // Each change of The Boss is a step now, and the newest goes first.
    if (stage !== null) for (const answer of answers) if (answer.change) this.#editor.undo();
  }
  /** The person went on, so the words of The Boss leave. Undo at the top of the card keeps their changes. */
  letAnswersGo(): void {
    for (const { message_id, stage, change } of this.answers) {
      if (change) this.#editor.keepStep({ stage, was: change.before, is: change.after });
      void this.#forget(message_id);
    }
  }
  /** Before a change by hand. An answer that changed nothing, such as a question, stays. */
  beforeStep(): void {
    if (this.canUndo) this.letAnswersGo();
  }
}
