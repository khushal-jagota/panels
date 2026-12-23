import type { PendingAttachment } from "../../../lib/conversation/attachmentUploads/contracts";
import type { RunSelection } from "../../../lib/conversation/composer";
import type { ComposerRunSelection } from "../../../lib/conversation/runControls/contracts";
import type { SentMessagePiece } from "../../../lib/conversation/wire";
import { uploadPiece } from "../../../lib/conversation/attachmentUploads/pieces";

export type ComposerDraft = Readonly<{
  text: string;
  pendingUploads?: readonly PendingAttachment[];
  runSelection: ComposerRunSelection;
  compositionRevision: number;
}>;

export type ComposerSendAttempt = Readonly<{
  content: readonly SentMessagePiece[];
  carriedRunSelection: RunSelection | null;
  draftBeforeSend: ComposerDraft;
  draftAfterSend: ComposerDraft;
}>;

export type RefusedComposerSendRestoration = Readonly<{
  restored: boolean;
  draft: ComposerDraft;
}>;

function snapshotDraft(draft: ComposerDraft): ComposerDraft {
  return {
    text: draft.text,
    pendingUploads: [...(draft.pendingUploads ?? [])],
    runSelection: draft.runSelection,
    compositionRevision: draft.compositionRevision
  };
}

function draftEquals(one: ComposerDraft, other: ComposerDraft): boolean {
  return (
    one.compositionRevision === other.compositionRevision
    && one.text === other.text
    && (one.pendingUploads ?? []).length === (other.pendingUploads ?? []).length
    && (one.pendingUploads ?? []).every((upload, index) => upload === other.pendingUploads?.[index])
    && one.runSelection === other.runSelection
  );
}

function sentText(content: readonly SentMessagePiece[]): string {
  return content
    .filter((piece): piece is Extract<SentMessagePiece, { piece: "text" }> =>
      piece.piece === "text"
    )
    .map((piece) => piece.text)
    .join("");
}

export function beginComposerSend(
  draft: ComposerDraft,
  carriedRunSelection: RunSelection | null
): ComposerSendAttempt {
  const draftBeforeSend = snapshotDraft(draft);
  const trimmedText = draftBeforeSend.text.trim();
  const content: SentMessagePiece[] = [
    ...(trimmedText === "" ? [] : [{ piece: "text" as const, text: trimmedText }]),
    ...(draftBeforeSend.pendingUploads ?? []).flatMap(upload => upload.phase === "ready" && upload.uploadId
      ? [uploadPiece(upload)] : [])
  ];
  const draftAfterSend: ComposerDraft = {
    text: "",
    pendingUploads: [],
    runSelection: null,
    compositionRevision: draftBeforeSend.compositionRevision
  };
  return {
    content,
    carriedRunSelection,
    draftBeforeSend,
    draftAfterSend
  };
}

export function restoreRefusedComposerSend(
  currentDraft: ComposerDraft,
  attempt: ComposerSendAttempt,
  attachmentIntakesInFlight: number
): RefusedComposerSendRestoration {
  if (
    attachmentIntakesInFlight !== 0
    || !draftEquals(currentDraft, attempt.draftAfterSend)
  ) {
    return { restored: false, draft: currentDraft };
  }
  return {
    restored: true,
    draft: { ...attempt.draftBeforeSend, text: sentText(attempt.content) }
  };
}
