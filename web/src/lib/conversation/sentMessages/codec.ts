import { mediaSizeOf } from "../../mediaFrame";
import { conversationFileMediaType } from "../pendingFiles";
import { hydrateAttachmentFile } from "../../outbox/files";
import type { PendingAttachment } from "../attachmentUploads/contracts";
import type { MessagePiece, PromptDeliveryMode, SentMessagePiece } from "../wire";

import { completeMessage, messageUploads, type MessagePart } from "./parts";
import type { SentMessage, SentMessageFate } from "./fate";
import type { RunSelection } from "../composer";


const LOCAL_ONLY = new Set(["file", "previewUrl", "localVideoUrl"]);

function serializable(value: unknown): SentMessage {
  return JSON.parse(JSON.stringify(value, (name, entry) => LOCAL_ONLY.has(name) ? undefined : entry));
}

export function saved(message: SentMessage): SentMessage {
  const { composerAttempt, ...rest } = completeMessage(message);
  return serializable({
    ...rest,
    ...(composerAttempt ? { composerAttempt: { ...composerAttempt,
      draftBeforeSend: { ...composerAttempt.draftBeforeSend, pendingUploads: undefined } } } : {})
  });
}

export function recalled(message: SentMessage): SentMessage {
  // A file still on its way comes back with the bytes this tab kept, when it kept them. The
  // ledger starts it again, or lets its message step out when the bytes are gone.
  const complete = completeMessage(message);
  const fate = message.fate;
  const content = complete.content.map(part => {
    const upload = part.transfer;
    if (!upload) return part;
    // A repeat uses the exact submitted token, even when the update handoff is validating a draft.
    if (fate.kind !== "waiting" && upload.phase === "ready" && upload.uploadId) return part;
    return { ...part, transfer: hydrateAttachmentFile({ ...upload,
      phase: upload.phase === "ready" ? "ready" : "interrupted",
      error: upload.phase === "ready" ? undefined : "Select the file again, then press Send." }) };
  });
  const result = { ...complete, content, restored: true, fate };
  const attempt = message.composerAttempt;
  if (attempt) result.composerAttempt = { ...attempt, draftBeforeSend: { ...attempt.draftBeforeSend,
    pendingUploads: messageUploads(result) } };
  return result;
}

// --- reading a saved message back ------------------------------------------------------------

const MODES: readonly PromptDeliveryMode[] = ["queue", "send_now", "steer"];
const FATES = ["waiting", "sending", "checking", "no_answer", "accepted", "held", "delivered", "refused", "uncertain"];

function fateFrom(value: unknown): SentMessageFate | null {
  if (!value || typeof value !== "object") return null;
  const fate = value as Record<string, unknown>;
  if (typeof fate.kind !== "string" || !FATES.includes(fate.kind)) return null;
  if (fate.kind === "refused") return { kind: "refused", reason: typeof fate.reason === "string" ? fate.reason : "The message was not sent.",
    ...(typeof fate.detail === "string" ? { detail: fate.detail } : {}), ...(fate.machineOffline === true ? { machineOffline: true } : {}),
    ...(fate.local === true ? { local: true } : {}), ...(fate.rowOnly === true ? { rowOnly: true } : {}),
    ...(fate.code === "agent_not_installed" || fate.code === "no_agent_installed" ? { code: fate.code } : {}),
    ...(fate.savedSessionMissing === true ? { savedSessionMissing: true } : {}),
    ...(fate.attachmentNotSupported === true ? { attachmentNotSupported: true } : {}),
    ...(fate.pageAnswered === true ? { pageAnswered: true } : {}) };
  if (fate.kind === "held") return { kind: "held", heldPromptId: typeof fate.heldPromptId === "string" ? fate.heldPromptId : null,
    position: typeof fate.position === "number" ? fate.position : 0, count: typeof fate.count === "number" ? fate.count : 0,
    queueReason: typeof fate.queueReason === "string" ? fate.queueReason as never : null };
  if (fate.kind === "waiting") return typeof fate.paused === "string" ? { kind: "waiting", paused: fate.paused } : { kind: "waiting" };
  if (fate.kind === "no_answer") return fate.neverArrived === true ? { kind: "no_answer", neverArrived: true } : { kind: "no_answer" };
  return { kind: fate.kind } as SentMessageFate;
}

/** A saved message, or null when it cannot be read. A pick or extra that cannot be read is
 *  dropped: the words a person handed over survive a stored value nobody can make sense of. */
export function sentMessageFrom(entry: unknown): SentMessage | null {
  if (!entry || typeof entry !== "object") return null;
  const held = entry as Record<string, unknown>;
  const fate = fateFrom(held.fate);
  if (typeof held.messageId !== "string" || held.messageId === "" || fate === null) return null;
  if (!Array.isArray(held.content)) return null;
  const content = held.content.flatMap((part): MessagePart[] => {
    if (part?.piece === "attachment_upload" && part.transfer?.destination && typeof part.transfer.fileName === "string")
      return [part];
    const read = sentMessagePieceFrom(part);
    return read ? [{ ...read, ...(part.stored?.stored_file_id ? { stored: part.stored } : {}) }] : [];
  });
  if (content.length !== held.content.length) return null;
  if (typeof held.senderLabel !== "string" || typeof held.sentAtUnixMilliseconds !== "number") return null;
  const mode = held.mode === "run_when_free" ? "queue" : held.mode;
  if (!MODES.includes(mode as PromptDeliveryMode)) return null;
  const request = held.request && typeof held.request === "object" ? held.request as SentMessage["request"] : undefined;
  return {
    messageId: held.messageId,
    ...(held.retryLostAnswer === true ? { retryLostAnswer: true } : {}),
    restored: true,
    conversationId: typeof held.conversationId === "string" ? held.conversationId : null,
    content, senderLabel: held.senderLabel, mode: mode as PromptDeliveryMode,
    sentAtUnixMilliseconds: held.sentAtUnixMilliseconds, fate,
    ...(request ? { request } : {}),
    ...(typeof held.postedAtUnixMilliseconds === "number" ? { postedAtUnixMilliseconds: held.postedAtUnixMilliseconds } : {}),
    ...(typeof held.displayMessageId === "string" ? { displayMessageId: held.displayMessageId } : {}),
    ...(typeof held.sentFrom === "string" ? { sentFrom: held.sentFrom } : {}),
    ...(held.queueWhilePending === true ? { queueWhilePending: true } : {}),
    ...runSelectionEntry(held),
    ...(Array.isArray(held.uploads) ? { uploads: held.uploads as PendingAttachment[] } : {}),
    ...(held.composerAttempt && typeof held.composerAttempt === "object" ? { composerAttempt: held.composerAttempt as SentMessage["composerAttempt"] } : {})
  };
}

/** A stored pick, whole, or none. Earlier builds stored it as `picks` or as loose
 *  `picked*` fields. Only a stored backend and model together make a pick; anything less
 *  sends no pick, so the conversation keeps what it runs. */
function storedRunSelection(held: Record<string, unknown>): RunSelection | null {
  const picks = (held.picks ?? {}) as Record<string, unknown>;
  const stored = (held.runSelection ?? {
    backendKey: picks.backendKey ?? held.pickedBackend,
    model: picks.model ?? held.pickedModel,
    reasoningEffort: picks.reasoningEffort ?? held.pickedReasoningEffort ?? null
  }) as Record<string, unknown>;
  const { backendKey, accountId, model, reasoningEffort } = stored;
  if (typeof backendKey !== "string" || backendKey === "" || typeof model !== "string") return null;
  if (reasoningEffort !== null && typeof reasoningEffort !== "string") return null;
  return { backendKey, ...(typeof accountId === "string" ? { accountId } : {}), model, reasoningEffort };
}
export function runSelectionEntry(held: Record<string, unknown>): { runSelection?: RunSelection } {
  const runSelection = storedRunSelection(held);
  return runSelection === null ? {} : { runSelection };
}

export function sentMessagePieceFrom(value: unknown): SentMessagePiece | null {
  if (value === null || typeof value !== "object") return null;
  const piece = value as Record<string, unknown>;
  if ((piece.piece === "video_upload" || piece.piece === "attachment_upload") && typeof piece.upload_id === "string" && piece.upload_id !== "") {
    // A picture's or video's measured size stays with it, so a message sent after a restore keeps its box.
    return { piece: "attachment_upload", upload_id: piece.upload_id, ...(mediaSizeOf(piece as { width?: number; height?: number }) ?? {}) };
  }
  if (piece.piece === "text") return typeof piece.text === "string" ? { piece: "text", text: piece.text } : null;
  if (piece.piece === "file" && typeof piece.data === "string" && piece.data !== "" && typeof piece.media_type === "string"
    && typeof piece.file_name === "string" && piece.file_name !== "" && conversationFileMediaType(piece.file_name) === piece.media_type) {
    return { piece: "file", data: piece.data, media_type: piece.media_type, file_name: piece.file_name };
  }
  if (piece.piece !== "image" || typeof piece.data !== "string" || piece.data === "" || typeof piece.media_type !== "string"
    || !piece.media_type.toLowerCase().startsWith("image/") || (piece.file_name !== undefined && typeof piece.file_name !== "string")) return null;
  return { piece: "image", data: piece.data, media_type: piece.media_type, ...(piece.file_name === undefined ? {} : { file_name: piece.file_name }) };
}
