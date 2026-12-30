import { messageUploads } from "./parts";
import type { BackendModel } from "../wire";
import type { SentMessage } from "./fate";

export const TRANSCRIPT_SEND_ACTIONS = Symbol("transcript-send-actions");
export type TranscriptSendActions = {
  running(): boolean;
  canSteer(): boolean;
  models(): readonly BackendModel[];
  accountName?(id: string): string | undefined;
  discard(heldPromptId: string): Promise<unknown> | void;
  promote(heldPromptId: string, mode: "send_now" | "steer"): Promise<unknown> | void;
  editHeld(message: SentMessage): Promise<unknown> | void;
  canEditHeld(): boolean;
  editUpload?(id: string): Promise<unknown> | void;
  retryUpload?(id: string): Promise<unknown> | void;
  removeUpload?(id: string): Promise<unknown> | void;
};

export type UploadPresentation = {
  failed: boolean;
  note: string;
  files: readonly { name: string; progress: number | null; note: string; failed: boolean }[];
};

export function uploadPresentation(message: SentMessage): UploadPresentation | null {
  const waiting = message.fate.kind === "waiting";
  const inTab = waiting || (message.fate.kind === "refused" && message.fate.local === true);
  if (!inTab || (!messageUploads(message).length && !message.composerAttempt && !message.sentFrom)) return null;
  const failed = !waiting || (message.fate.kind === "waiting" && !!message.fate.paused);
  const files = messageUploads(message).map(file => {
    const dropped = file.phase === "failed" || file.phase === "interrupted";
    return {
      name: file.fileName,
      progress: file.phase === "uploading" && file.byteCount > 0 ? Math.min(100, Math.floor(file.receivedBytes * 100 / file.byteCount)) : null,
      note: file.phase === "ready" ? "Uploaded"
        : dropped ? (failed ? file.error ?? "Attach again" : "Trying again…")
        : file.phase === "validating" ? "Checking file…" : "Uploading…",
      failed: failed && dropped
    };
  });
  const note = message.fate.kind === "refused" ? message.fate.reason
    : message.fate.kind === "waiting" && message.fate.paused ? message.fate.paused
    : files.some(file => file.note !== "Uploaded") ? "Uploading…" : "Waiting…";
  return { failed, note, files };
}
