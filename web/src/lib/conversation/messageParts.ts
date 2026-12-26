import { line_reference, split_message_lines } from "../../../../server/shared/message_lines";
import { is_page, message_pages, split_message_pages } from "../../../../server/shared/message_pages";
import { open_html_start } from "../../../../server/tickets/logic/proposal_parts/content";
import { appPageHash, appPreview, panelsOrigin } from "../appPreview";
import { base64DecodedByteCount } from "../encoding";
import type { ChatPage } from "../chatPages/chatPage";
import { byteSizeText } from "../byteSize";
import { conversationFileTarget, isManagedFile, previewHashHref, resolvePreview, targetFromHref } from "../filePreview";
import { friendlyFileType } from "../../../../server/shared/fileTypes.ts";
import { fileAddressOnDisk } from "../markdown/agentText";
import { linkLabels } from "../markdownLinks";
import { mediaSizeOf, type MediaSize } from "../mediaFrame";
import type { ViewedMedia } from "../mediaViewer.svelte";
import type { LocalMediaPiece } from "./localSentMedia";
import type { LinkedMedia } from "./view/contracts";
import { conversationFileHref, type MessagePiece, type SentMessagePiece } from "./wire";

export type DrawnPiece = MessagePiece | SentMessagePiece | LocalMediaPiece;

export type MediaItem = ViewedMedia & {
  /** The place of the piece in the message, or null for a picture that the text links. */
  at: number | null;
  size: MediaSize | null;
  /** The file name of an attached file. */
  fileName: string | null;
  outgoing: boolean;
  /** The upload of this browser that this item draws. */
  sending: { progress: number | null } | null;
};
export type CardItem = {
  icon: "file" | "page" | "web";
  title: string;
  detail: string;
  /** What a press on the card opens. */
  open: string | null;
  download: { href: string; fileName: string } | null;
  fileName: string | null;
};
export type WordsPart = { part: "words"; texts: { at: number; text: string }[] };
export type MessagePart =
  | WordsPart
  | { part: "media"; items: MediaItem[] }
  | { part: "card"; card: CardItem }
  | { part: "page"; page: ChatPage }
  /** HTML that the agent still writes. */
  | { part: "coming" }
  | { part: "upload" }
  | { part: "unfinished" };

type Links = (path: string) => LinkedMedia[string] | undefined;

const CARD_START = /^(?:!?\[|<?https?:\/\/|\/files\/)/i;
/** The last line of a reply can still become a card or a picture. */
const UNFINISHED = /^(?:!(?:\[.*)?|\[[^\]]*(?:\](?:\([^)]*\)?\s*)?)?|<?https?:\/\/\S*|\/files\/\S*)$/i;
/** Punctuation that Markdown leaves out of a bare address. */
const SENTENCE_END = /[?!.,:*_~]+$/;
const DEFINITION = /^ {0,3}\[[^\]]+\]:/;

function media(href: string, kind: "image" | "video", label: string, size: MediaSize | null): MediaItem {
  return { href, kind, label, downloadName: label, size, at: null, fileName: null, outgoing: false, sending: null };
}

function plainLabel(label: string): string {
  return (/[*_`~\\&<[]/.test(label) ? linkLabels(`[${label}](x)`) : label).trim();
}

/** The path of a link to a file of a conversation, as the linked media of a message names it. */
export function conversationFilePath(href: string): string {
  return new URL(href, typeof window === "undefined" ? "http://planner.local" : window.location.href).pathname;
}

function linkedPart(address: string, written: string, image: boolean, links: Links): MessagePart | null {
  const href = fileAddressOnDisk(address) ?? address;
  const label = plainLabel(written);
  const target = targetFromHref(href, label);
  if (target.kind === "conversation-file") {
    const known = links(conversationFilePath(href));
    const kind = known?.kind ?? (image ? "image" : null);
    if (kind) return { part: "media", items: [media(href, kind, label || "Conversation file", known ? mediaSizeOf(known) : null)] };
    const title = label || "Conversation file";
    return { part: "card", card: { icon: "file", title, detail: friendlyFileType(title), open: href, download: null, fileName: null } };
  }
  const resolved = resolvePreview(target);
  if (isManagedFile(target)) {
    const { kind } = resolved;
    if (kind === "audio") return null;
    if (kind === "image" || kind === "video") return { part: "media", items: [{ ...media(resolved.href, kind, label || resolved.label, null), downloadName: resolved.label }] };
    const page = kind === "html";
    return { part: "card", card: {
      icon: page ? "page" : "file", title: label || resolved.label, detail: page ? "Page" : friendlyFileType(resolved.label),
      open: kind === "download" ? resolved.href : previewHashHref(target), download: null, fileName: null
    } };
  }
  const preview = appPreview(href, panelsOrigin());
  if (preview) return { part: "card", card: { icon: "page", title: label || "Page", detail: "Page", open: preview.href, download: null, fileName: null } };
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (image || resolved.kind === "image" || resolved.kind === "video") {
    return { part: "media", items: [media(href, resolved.kind === "video" ? "video" : "image", label || url.pathname.split("/").at(-1) || url.hostname, null)] };
  }
  if (resolved.kind === "audio") return null;
  if (typeof window !== "undefined" && appPageHash(url, window.location, panelsOrigin()) !== null) return null;
  return { part: "card", card: { icon: "web", title: label && label !== href ? label : href, detail: url.hostname, open: href, download: null, fileName: null } };
}

function linePart(line: string, links: Links): MessagePart | null {
  if (!CARD_START.test(line)) return null;
  if (line.startsWith("![")) {
    const only = line_reference(line);
    const file = only?.image ? linkedPart(only.address, only.label, true, links) : null;
    if (file?.part === "card" && file.card.icon === "page") return file;
    const items: MediaItem[] = [];
    // One line can hold several pictures, and they make one grid.
    for (const written of line.split(/(?<=\))\s*(?=!\[)/)) {
      const picture = line_reference(written);
      const part = picture?.image ? linkedPart(picture.address, picture.label, true, links) : null;
      if (part?.part !== "media") return null;
      items.push(...part.items);
    }
    return { part: "media", items };
  }
  const link = line_reference(line);
  // A label with a picture in it is a linked picture, and it stays in the words.
  if (link) return link.label.includes("](") ? null : linkedPart(link.address, link.label, false, links);
  const bare = /^<([^\s<>]+)>$/.exec(line)?.[1] ?? line.replace(SENTENCE_END, "");
  return /^[^\s<>[\]]+$/.test(bare) ? linkedPart(bare, "", false, links) : null;
}

type TextOptions = { links: Links; growing: boolean; pages?: PageOptions; firstPlace: number };
function textParts(source: string, at: number, { links, growing, pages, firstPlace }: TextOptions): MessagePart[] {
  const text = growing && pages ? source.slice(0, open_html_start(source)) : source;
  const coming = text.length < source.length;
  const claim = (line: string, last: boolean): MessagePart | null =>
    growing && !coming && last && UNFINISHED.test(line) ? { part: "unfinished" } : linePart(line, links);
  const split = pages ? split_message_pages(text, claim, firstPlace).map((each) => {
    if (typeof each === "string" || !is_page(each)) return each;
    const { page, place } = each;
    const name = plainLabel(page.label);
    if ("html" in page) return { part: "page" as const, page: { name, place, html: page.html } };
    if (growing || pages.kept.includes(place)) return { part: "page" as const, page: { name, place } };
    return linkedPart(page.address, page.label, true, links) ?? `![${page.label}](${page.address})`;
  }) : split_message_lines<MessagePart>(text, claim);
  if (coming) split.push({ part: "coming" });
  if (split.length === 0) return [];
  // The words of a message that does not split keep their exact text, so a saved reading place stays valid.
  if (split.length === 1 && typeof split[0] === "string") return [{ part: "words", texts: [{ at, text }] }];
  const definitions = text.includes("]:") ? text.split("\n").filter(line => DEFINITION.test(line)) : [];
  return split.flatMap((each): MessagePart[] => {
    if (typeof each !== "string") return [each];
    if (!definitions.length) return [{ part: "words", texts: [{ at, text: each }] }];
    const lines = each.split("\n");
    if (lines.every(line => !line.trim() || DEFINITION.test(line))) return [];
    const missing = definitions.filter(line => !lines.includes(line));
    return [{ part: "words", texts: [{ at, text: missing.length ? `${each}\n\n${missing.join("\n")}` : each }] }];
  });
}

function filePart(piece: Extract<DrawnPiece, { piece: "file" }>, at: number, conversationId: string): MessagePart {
  const sent = "data" in piece;
  const href = sent ? `data:${piece.media_type};base64,${piece.data}` : conversationFileHref(conversationId, piece.stored_file_id);
  const target = conversationFileTarget(href, piece.file_name);
  const kind = target ? resolvePreview(target).kind : "download";
  if (kind === "image" || kind === "video") {
    return { part: "media", items: [{ ...media(href, kind, piece.file_name, sent ? null : mediaSizeOf(piece)), at, fileName: piece.file_name,
      chatSvg: !sent && /\.svg$/i.test(piece.file_name) }] };
  }
  return { part: "card", card: {
    icon: "file", title: piece.file_name, fileName: piece.file_name,
    detail: `${friendlyFileType(piece.file_name, piece.media_type)}, ${byteSizeText(sent ? base64DecodedByteCount(piece.data) : piece.byte_count)}`,
    open: kind === "download" || sent ? null : previewHashHref({ kind: "conversation-file", href, fileName: piece.file_name }),
    download: { href, fileName: piece.file_name }
  } };
}

function piecePart(piece: Exclude<DrawnPiece, { piece: "text" }>, at: number, conversationId: string): MessagePart {
  if (piece.piece === "file") return filePart(piece, at, conversationId);
  if (piece.piece === "local_media") {
    return { part: "media", items: [{ ...media(piece.url, piece.kind, piece.name, piece.size), at,
      fileName: piece.kind === "video" ? piece.name : null, outgoing: true, sending: { progress: piece.progress } }] };
  }
  if (piece.piece === "image") {
    const label = piece.file_name ?? "an image in this message";
    return { part: "media", items: [{
      ...media("data" in piece ? `data:${piece.media_type};base64,${piece.data}` : conversationFileHref(conversationId, piece.stored_file_id),
        "image", label, "data" in piece ? null : mediaSizeOf(piece)),
      at, outgoing: "data" in piece
    }] };
  }
  return { part: "upload" };
}

export type PageOptions = {
  /** The places of the pages that have a kept copy. Another link to an HTML file stays a link. */
  kept: readonly number[];
};
export type PartsOptions = {
  conversationId: string;
  /** The live pages of a message of an agent. In any other message, HTML stays text. */
  pages?: PageOptions;
  links: Links;
  /** The User's own message: its attachments stand above its words. */
  attachmentsFirst?: boolean;
  /** The text is still arriving, so its last line can be incomplete. */
  growing?: boolean;
};

export function messageParts(content: readonly DrawnPiece[], { conversationId, links, pages, attachmentsFirst = false, growing = false }: PartsOptions): MessagePart[] {
  const attached: MessagePart[] = [];
  const written: MessagePart[] = [];
  let firstPlace = 0;
  content.forEach((piece, at) => {
    if (piece.piece === "text") {
      written.push(...textParts(piece.text, at, { links, pages, growing: growing && at === content.length - 1, firstPlace }));
      if (pages && content.length > 1) firstPlace += message_pages([piece.text]).length;
    } else (attachmentsFirst ? attached : written).push(piecePart(piece, at, conversationId));
  });
  const joined: MessagePart[] = [];
  for (const part of [...attached, ...written]) {
    const before = joined.at(-1);
    if (part.part === "media" && before?.part === "media") before.items.push(...part.items);
    else if (part.part === "words" && before?.part === "words") before.texts.push(...part.texts);
    else joined.push(part);
  }
  return joined;
}

/** Reuse each part that did not change, so a new chunk of a reply draws only the part that grew. */
export function keepUnchangedParts(before: readonly MessagePart[], next: MessagePart[]): MessagePart[] {
  return next.map((part, index) => before[index] && samePart(before[index], part) ? before[index] : part);
}

function samePart(a: MessagePart, b: MessagePart): boolean {
  if (a.part === "words" && b.part === "words") {
    return a.texts.length === b.texts.length && a.texts.every(({ at, text }, index) => at === b.texts[index].at && text === b.texts[index].text);
  }
  return a.part === b.part && JSON.stringify(a) === JSON.stringify(b);
}
