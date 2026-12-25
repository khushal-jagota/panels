import { conversationFileAddress, SEALED_PAGE_QUERY } from "../../../server/conversation/logic/file_address";
import {
  conversationFileMediaType,
  isSafeConversationFileName
} from "./conversation/pendingFiles";
import type { AppPreview } from "./appPreview";
import { fileOpening, type FileOpening } from "../../../server/shared/fileTypes.ts";
import { FILED_FOLDER } from "../../../server/tickets/logic/proposal_parts/addresses.ts";
import { isTicketId } from "./ticketId";

export type ConversationViewerTarget = Extract<FilePreviewTarget, { kind: "conversation-file" }> & { fileName: string };

/** A file that a #/preview address can name. */
export type ViewerFile = ManagedFileTarget | ConversationViewerTarget;

export type ViewerTarget = ViewerFile | AppPreview;

export type FilePreviewTarget =
  | { kind: "ticket-file"; ticketId: string; path: string; htmlSearch?: string; htmlHash?: string }
  | { kind: "manager-file"; managerId: string; path: string; htmlSearch?: string; htmlHash?: string }
  | { kind: "chief-file"; path: string; htmlSearch?: string; htmlHash?: string }
  | { kind: "conversation-file"; href: string; fileName?: string; mediaKind?: "image" | "video" | null }
  | { kind: "external-link"; href: string; label?: string };

export type ManagedFileTarget = Extract<
  FilePreviewTarget,
  { kind: "ticket-file" | "manager-file" | "chief-file" }
>;

export function isManagedFile(target: FilePreviewTarget): target is ManagedFileTarget {
  return target.kind !== "external-link" && target.kind !== "conversation-file";
}

export type FilePreviewKind = FileOpening | "external";

export type ResolvedPreview = {
  kind: FilePreviewKind;
  target: FilePreviewTarget;
  href: string;
  label: string;
  previewHref?: string;
  displayHref?: string;
};

export const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;

const KINDS_RENDERED_FROM_URL = new Set<FilePreviewKind>(["image", "video", "audio"]);
const RESIDUAL_UNSAFE_RE = /%(?:25|2e|2f|5c)/i;
const MAX_MARKDOWN_EMBED_DEPTH = 2;

/** Whether the server always seals this page: a file of a message, or a copy that a proposal kept.
 *  Any other page could say by itself that a person pressed. */
export const opensSealed = (target: ViewerTarget): boolean =>
  target.kind === "conversation-file" || (target.kind === "ticket-file" && target.path.startsWith(`${FILED_FOLDER}/`));

export function resolvePreview(target: FilePreviewTarget): ResolvedPreview {
  if (target.kind === "external-link") {
    const label = target.label || target.href;
    const kind = fileOpening(filenameLabel(rawPathnameFromHref(target.href)));
    if (KINDS_RENDERED_FROM_URL.has(kind)) {
      return { kind, target, href: target.href, label };
    }
    return {
      kind: "external",
      target,
      href: target.href,
      label,
      displayHref: displayHrefForExternal(target.href)
    };
  }

  if (target.kind === "conversation-file") {
    if (!conversationFileTarget(target.href, target.fileName)) {
      throw new Error("unsafe conversation file target");
    }
    if (target.fileName === undefined) {
      return { kind: target.mediaKind ?? "download", target, href: target.href, label: "Conversation file" };
    }
    const kind = conversationFileOpening(target.fileName);
    return {
      kind,
      target,
      // An HTML file opens as a page that cannot reach Regular Staff.
      href: kind === "html" ? `${target.href}?${SEALED_PAGE_QUERY}` : target.href,
      label: filenameLabel(target.fileName)
    };
  }

  if (target.kind === "ticket-file" && !ticketFileTarget(target.ticketId, target.path)) {
    throw new Error("unsafe ticket file target");
  }
  if (
    target.kind === "manager-file" &&
    !managerFileTarget(target.managerId, target.path)
  ) {
    throw new Error("unsafe Manager file target");
  }
  if (target.kind === "chief-file" && !chiefFileTarget(target.path)) {
    throw new Error("Unsafe file target for The Boss");
  }
  return {
    kind: openingHere(fileOpening(filenameLabel(target.path))),
    target,
    href: managedFileHref(target) + (target.htmlSearch || "") + (target.htmlHash || ""),
    label: filenameLabel(target.path),
    previewHref: previewHashHref(target)
  };
}

/** A browser with no PDF viewer, such as the Mac app, can only download a PDF. */
function openingHere(opens: FileOpening): FileOpening {
  return opens === "pdf" && navigator.pdfViewerEnabled === false ? "download" : opens;
}

/** The server sends a sound from chat only as a download. */
function conversationFileOpening(fileName: string): FileOpening {
  const opens = openingHere(fileOpening(fileName));
  return opens === "audio" ? "download" : opens;
}

/** Reads no more than the limit, so a very large file never fills the memory of the tab. */
export async function readTextPreview(response: Response): Promise<{ text: string; cut: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: "", cut: false };
  const kept = new Uint8Array(MAX_TEXT_PREVIEW_BYTES);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { text: new TextDecoder().decode(kept.subarray(0, size)), cut: false };
    const room = kept.length - size;
    kept.set(value.subarray(0, room), size);
    if (value.length > room) {
      void reader.cancel().catch(() => undefined);
      // The decoder holds back a character that the limit cuts in two.
      return { text: new TextDecoder().decode(kept, { stream: true }), cut: true };
    }
    size += value.length;
  }
}

export function conversationFileTarget(
  href: string,
  fileName?: string
): Extract<FilePreviewTarget, { kind: "conversation-file" }> | null {
  if (fileName !== undefined && !isSafeConversationFileName(fileName)) return null;
  const dataMatch = /^data:([^;,]+);base64,[a-z0-9+/]*={0,2}$/i.exec(href);
  if (dataMatch !== null) {
    if (!fileName || conversationFileMediaType(fileName) !== dataMatch[1]?.toLowerCase()) return null;
    return { kind: "conversation-file", href, fileName };
  }
  if (!conversationFileAddress(rawPathnameFromHref(href)) || !isSameOriginHref(href)) return null;
  return { kind: "conversation-file", href, fileName };
}

export function markdownExpansionFor(
  resolved: ResolvedPreview,
  depth: number,
  visited: string[]
): { expandable: boolean; nextDepth: number; nextVisited: string[] } {
  if (resolved.kind !== "markdown") {
    return { expandable: false, nextDepth: depth, nextVisited: visited };
  }
  if (depth >= MAX_MARKDOWN_EMBED_DEPTH || visited.includes(resolved.href)) {
    return { expandable: false, nextDepth: depth, nextVisited: visited };
  }
  return { expandable: true, nextDepth: depth + 1, nextVisited: [...visited, resolved.href] };
}

export function resolveMarkdownHref(href: string, baseHref?: string): string {
  if (!baseHref || /^(?:[/#]|[a-z][a-z0-9+.-]*:)/i.test(href)) return href;
  try {
    return new URL(href, new URL(baseHref, appAddress())).href;
  } catch {
    return href;
  }
}

export function targetFromHref(href: string, label = ""): FilePreviewTarget {
  const managed = managedFileFromHref(href);
  if (managed) return htmlLocation(managed, href);
  return conversationFileTarget(href) ?? { kind: "external-link", href, label: label || href };
}

function htmlLocation(target: ManagedFileTarget, href: string): ManagedFileTarget {
  if (!/\.html?$/i.test(target.path)) return target;
  const url = new URL(href, appAddress());
  return { ...target, ...(url.search ? {htmlSearch: url.search} : {}), ...(url.hash ? {htmlHash: url.hash} : {}) };
}

export function ticketFileTarget(
  ticketId: string,
  path: string
): Extract<FilePreviewTarget, { kind: "ticket-file" }> | null {
  if (!isTicketId(ticketId) || !safeManagedPath(path)) return null;
  return { kind: "ticket-file", ticketId, path };
}

export function managerFileTarget(
  managerId: string,
  path: string
): Extract<FilePreviewTarget, { kind: "manager-file" }> | null {
  if (!/^(?:si|m)_[a-z0-9]+$/.test(managerId) || !safeManagedPath(path)) return null;
  return { kind: "manager-file", managerId, path };
}

export function chiefFileTarget(
  path: string
): Extract<FilePreviewTarget, { kind: "chief-file" }> | null {
  if (!safeManagedPath(path)) return null;
  return { kind: "chief-file", path };
}

export function previewQuery(target: ViewerTarget): string {
  if (target.kind === "app-preview") return `source=app&url=${encodeURIComponent(target.href)}`;
  if (target.kind === "conversation-file") {
    return `source=conversation&href=${encodeURIComponent(target.href)}&name=${encodeURIComponent(target.fileName)}`;
  }
  const suffix = (target.htmlSearch ? `&htmlSearch=${encodeURIComponent(target.htmlSearch)}` : "") +
    (target.htmlHash ? `&htmlHash=${encodeURIComponent(target.htmlHash)}` : "");
  if (target.kind === "chief-file") {
    return "source=chief" + `&path=${encodeURIComponent(target.path)}` + suffix;
  }
  if (target.kind === "manager-file") {
    return (
      "source=manager" +
      `&manager=${encodeURIComponent(target.managerId)}` +
      `&path=${encodeURIComponent(target.path)}` + suffix
    );
  }
  return (
    "source=ticket" +
    `&ticket=${encodeURIComponent(target.ticketId)}` +
    `&path=${encodeURIComponent(target.path)}` + suffix
  );
}

export function targetFromPreviewQuery(params: URLSearchParams): ViewerFile | null {
  if (params.get("source") === "conversation") {
    const href = params.get("href") || "", fileName = params.get("name") || "";
    if (href.startsWith("data:")) return null;
    const file = conversationFileTarget(href, fileName);
    return file && { ...file, fileName };
  }
  const target = baseTargetFromPreviewQuery(params);
  if (!target || !/\.html?$/i.test(target.path)) return target;
  const search = params.get("htmlSearch") || "";
  const hash = params.get("htmlHash") || "";
  if ((search && !search.startsWith("?")) || (hash && !hash.startsWith("#"))) return null;
  return { ...target, ...(search ? {htmlSearch: search} : {}), ...(hash ? {htmlHash: hash} : {}) };
}

function baseTargetFromPreviewQuery(params: URLSearchParams): ManagedFileTarget | null {
  const path = params.get("path") || "";
  if (params.get("source") === "chief") {
    return chiefFileTarget(path);
  }
  if (params.get("source") === "ticket") {
    return ticketFileTarget(params.get("ticket") || "", path);
  }
  if (params.get("source") === "manager") {
    return managerFileTarget(params.get("manager") || "", path);
  }
  if (params.get("source") === "sprint-item") {
    return managerFileTarget(params.get("item") || "", path);
  }
  return null;
}

export function previewHashHref(target: ViewerTarget): string {
  return `#/preview?${previewQuery(target)}`;
}

/**
 * The server also builds #/preview hrefs, so this vocabulary must change together with the
 * server.
 */
export function targetFromPreviewHref(href: string | null | undefined): ViewerFile | null {
  if (!href) return null;
  // The server builds both `#/preview…` and `/#/preview…`.
  const hash = href.startsWith("/#") ? href.slice(1) : href;
  if (!hash.startsWith("#")) return null;
  const text = hash.slice(1);
  const queryIndex = text.indexOf("?");
  if (queryIndex < 0) return null;
  if (text.slice(0, queryIndex).replace(/\/+$/, "") !== "/preview") return null;
  return targetFromPreviewQuery(new URLSearchParams(text.slice(queryIndex + 1)));
}

function managedFileHref(target: ManagedFileTarget): string {
  if (target.kind === "chief-file") return `/files/chief/${encodedManagedPath(target.path)}`;
  return target.kind === "ticket-file" ? ticketFileHref(target) : managerFileHref(target);
}

export function ticketFileHref(target: Extract<FilePreviewTarget, { kind: "ticket-file" }>): string {
  const path = encodedManagedPath(target.path);
  return `/files/tickets/${encodeURIComponent(target.ticketId)}/${path}`;
}

export function managerFileHref(
  target: Extract<FilePreviewTarget, { kind: "manager-file" }>
): string {
  const path = encodedManagedPath(target.path);
  return `/files/managers/${encodeURIComponent(target.managerId)}/${path}`;
}

function appAddress(): string {
  return typeof window === "undefined" ? "http://planner.local" : window.location.href;
}

function isSameOriginHref(href: string): boolean {
  try {
    // Custom schemes such as panels:// can share the opaque origin 'null'.
    const local = new URL(appAddress());
    const url = new URL(href, local);
    return url.protocol === local.protocol && url.host === local.host;
  } catch {
    return false;
  }
}

/** Read the original segments before URL normalization can erase an unsafe path. */
function managedFileFromHref(href: string): ManagedFileTarget | null {
  const path = rawPathnameFromHref(href);
  if (!path.startsWith("/files/") || !isSameOriginHref(href)) return null;
  const [, , folder, ...parts] = path.split("/");
  try {
    if (folder === "chief") return chiefFileTarget(decodeURIComponent(parts.join("/")));
    const owner = decodeURIComponent(parts.shift() ?? "");
    const file = decodeURIComponent(parts.join("/"));
    if (folder === "tickets") return ticketFileTarget(owner, file);
    if (folder === "managers" || folder === "sprint-items") return managerFileTarget(owner, file);
  } catch {
    return null;
  }
  return null;
}

function safeManagedPath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\") || RESIDUAL_UNSAFE_RE.test(path)) {
    return false;
  }
  return !path.split("/").some((segment) => !segment || segment === "." || segment === "..");
}

function encodedManagedPath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function rawPathnameFromHref(href: string): string {
  const withoutFragment = href.split("#", 1)[0];
  const withoutQuery = withoutFragment.split("?", 1)[0];
  if (withoutQuery.startsWith("//")) {
    const pathStart = withoutQuery.indexOf("/", 2);
    return pathStart < 0 ? "/" : withoutQuery.slice(pathStart);
  }
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(withoutQuery);
  if (scheme) {
    const pathStart = withoutQuery.indexOf("/", scheme[0].length);
    return pathStart < 0 ? "/" : withoutQuery.slice(pathStart);
  }
  return withoutQuery;
}

function filenameLabel(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

function displayHrefForExternal(href: string): string {
  try {
    const url = new URL(href);
    return url.hostname || href;
  } catch {
    return href;
  }
}
