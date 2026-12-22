import type { SentMessagePiece } from "./wire";

const MEDIA_TYPE_BY_EXTENSION = new Map<string, string>([
  ["pdf", "application/pdf"],
  ["txt", "text/plain"],
  // A log is plain text under another name, read and checked exactly like a .txt.
  ["log", "text/plain"],
  ["md", "text/markdown"],
  ["markdown", "text/markdown"],
  ["csv", "text/csv"],
  ["tsv", "text/tab-separated-values"],
  ["json", "application/json"],
  ["jsonl", "application/x-ndjson"]
]);

/** A file inside a message that a tab saved before every file went through uploads. */
export type PendingConversationFile = {
  id: number;
  fileName: string;
  mediaType: string;
  byteCount: number;
  data: string;
};

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase();
}

export function conversationFileMediaType(fileName: string): string | null {
  return MEDIA_TYPE_BY_EXTENSION.get(extensionOf(fileName)) ?? null;
}

export function isSafeConversationFileName(fileName: string): boolean {
  return (
    fileName !== ""
    && fileName.length <= 255
    && fileName.trim() === fileName
    && !fileName.includes("/")
    && !fileName.includes("\\")
    && !/[\u0000-\u001f\u007f]/.test(fileName)
  );
}

export function pendingFilesAsPieces(
  files: readonly PendingConversationFile[]
): SentMessagePiece[] {
  return files.map((file) => ({
    piece: "file",
    data: file.data,
    media_type: file.mediaType,
    file_name: file.fileName
  }));
}

export function restoredPendingFiles(
  pieces: readonly SentMessagePiece[],
  firstId: number
): { files: PendingConversationFile[]; nextId: number } {
  const filePieces = pieces.filter(
    (piece): piece is Extract<SentMessagePiece, { piece: "file" }> => piece.piece === "file"
  );
  return {
    files: filePieces.map((piece, index) => ({
      id: firstId + index,
      fileName: piece.file_name,
      mediaType: piece.media_type,
      byteCount: base64DecodedByteCount(piece.data),
      data: piece.data
    })),
    nextId: firstId + filePieces.length
  };
}

export function base64DecodedByteCount(data: string): number {
  if (data === "") return 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor(data.length / 4) * 3 - padding;
}
