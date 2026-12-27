import { friendlyFileType } from "../../../../../server/shared/fileTypes.ts";
import type { PendingAttachment } from "../../../lib/conversation/attachmentUploads/contracts";

export type ComposerAttachment = PendingAttachment;

export function attachmentKindLabel(fileName: string, mediaType = ""): string {
  return friendlyFileType(fileName, mediaType);
}

export function attachmentDisplayName(name: string, longest = 26): string {
  const characters = Array.from(name);
  if (characters.length <= longest) return name;
  const dot = name.lastIndexOf(".");
  const tailLength = Math.min(Math.max(dot < 0 ? 0 : characters.length - Array.from(name.slice(0, dot)).length, 0) + 4, Math.floor(longest / 2));
  const headLength = longest - tailLength - 1;
  return `${characters.slice(0, headLength).join("")}…${characters.slice(characters.length - tailLength).join("")}`;
}
