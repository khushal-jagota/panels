import { MEDIA_TYPES } from "../../../../server/shared/conversation";

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase();
}

export function conversationFileMediaType(fileName: string): string | null {
  return MEDIA_TYPES["." + extensionOf(fileName)] ?? null;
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
