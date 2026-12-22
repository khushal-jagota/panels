import type { SentMessagePiece } from "./wire";

/** A picture inside a message that a tab saved before every file went through uploads. */
export type PendingConversationImage = {
  id: number;
  fileName: string;
  mediaType: string;
  byteCount: number;
  data: string;
  previewUrl: string;
  previewUrlNeedsRevoking: boolean;
};

export function pendingImagesAsPieces(
  images: readonly PendingConversationImage[]
): SentMessagePiece[] {
  return images.map((image) => ({
    piece: "image",
    data: image.data,
    media_type: image.mediaType,
    ...(image.fileName === "" ? {} : { file_name: image.fileName })
  }));
}

export function restoredPendingImages(
  pieces: readonly SentMessagePiece[],
  firstId: number
): { images: PendingConversationImage[]; nextId: number } {
  const imagePieces = pieces.filter(
    (piece): piece is Extract<SentMessagePiece, { piece: "image" }> => piece.piece === "image"
  );
  return {
    images: imagePieces.map((piece, index) => ({
      id: firstId + index,
      fileName: piece.file_name ?? "",
      mediaType: piece.media_type,
      byteCount: base64DecodedByteCount(piece.data),
      data: piece.data,
      previewUrl: `data:${piece.media_type};base64,${piece.data}`,
      previewUrlNeedsRevoking: false
    })),
    nextId: firstId + imagePieces.length
  };
}

function base64DecodedByteCount(data: string): number {
  if (data === "") return 0;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor(data.length / 4) * 3 - padding;
}

export function releasePendingImages(
  images: readonly PendingConversationImage[],
  revokeObjectURL: (url: string) => void = URL.revokeObjectURL
): void {
  for (const image of images) {
    if (image.previewUrlNeedsRevoking) revokeObjectURL(image.previewUrl);
  }
}
