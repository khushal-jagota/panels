import { appPageHash, appPreview, regularStaffOrigin } from "../appPreview";
import { isManagedFile, resolvePreview, targetFromHref, targetFromPreviewHref, type ViewerFile } from "../filePreview";
import { linkLabels } from "../markdownLinks";
import { settingsSectionLabel, type SettingsSection } from "../settings/address";
import { parseShellDestination } from "../shellDestination";

export type LinkObject =
  | "html" | "doc" | "table" | "pdf" | "sound" | "image" | "zip" | "app"
  | "review" | "usage" | "settings" | "screen" | "site" | "pr" | "mail" | "link" | "gone";

export type LinkRow = {
  object: LinkObject;
  title: string | null;
  line: string;
  path?: { start: string; end: string };
  picture?: "image" | "video";
  out?: string;
  gone?: boolean;
};

export type PreviewHolder = { kind: "ticket" | "manager" | "chief"; id: string };

export type LinkRead =
  | { kind: "html-title" | "markdown-heading" | "picture" | "original-picture" | "presence"; href: string }
  | { kind: "sent-file"; href: string }
  | { kind: "ticket-title"; ticketId: string };

export type LinkPreview =
  | { kind: "holder"; holder: PreviewHolder }
  | { kind: "row"; row: LinkRow; name: string; read: LinkRead | null };

export type LinkContext = {
  page: { origin: string; protocol: string; host: string };
  desktop: boolean;
  words: string;
  openPage: { path: string; title: string };
  ticketTitle: (id: string) => string | null;
  reviewCount: number | null;
};

const OPENS_IN_BROWSER = "Opens the file in the browser";

function row(fields: LinkRow, read: LinkRead | null = null, name = fields.title ?? ""): LinkPreview {
  return { kind: "row", row: fields, name, read };
}

function screen(title: string): LinkPreview {
  return row({ object: "screen", title, line: "Screen" });
}

// The app holds only some Managers, so its lists cannot say.
function isManagerId(id: string): boolean {
  return /^(?:si|m)_/.test(id);
}

export function goneRow(name: string, what: "file" | "task" | "Manager"): LinkRow {
  return { object: "gone", title: name, line: `This ${what} is not available`, gone: true };
}

function fileRow(file: ViewerFile, { openPage }: LinkContext): LinkPreview {
  const { kind, label: name, href: address } = resolvePreview(file);
  const href = address.replace(/[?#].*$/, "");
  const extension = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "";
  if (kind === "html" && href === openPage.path) return row({ object: "html", title: openPage.title || name, line: "HTML page" });
  if (kind === "html") return row({ object: "html", title: null, line: "HTML page" }, { kind: "html-title", href }, name);
  if (kind === "markdown") return row({ object: "doc", title: null, line: "Document" }, { kind: "markdown-heading", href }, name);
  if (kind === "image" || kind === "video") {
    const read = extension === "gif" || extension === "svg" ? "original-picture" : "picture";
    return row({ object: "image", title: name, line: kind === "image" ? "Image" : "Video", picture: kind }, { kind: read, href });
  }
  const presence: LinkRead = { kind: "presence", href };
  if (kind === "audio") return row({ object: "sound", title: name, line: "Sound" }, presence);
  const object = extension === "csv" || extension === "tsv" ? "table" : extension === "pdf" ? "pdf" : extension === "zip" ? "zip" : "doc";
  const line = extension === "pdf" ? "PDF" : extension ? `${extension.toUpperCase()} file` : "File";
  return row({ object, title: name, line, ...(kind === "download" ? { out: OPENS_IN_BROWSER } : {}) }, presence);
}

function appRow(href: string, context: LinkContext): LinkPreview {
  const id = new URL(href).pathname.split("/")[3];
  const title = context.ticketTitle(id);
  return row({ object: "app", title: title === null ? null : linkLabels(title), line: "App preview" },
    title === null ? { kind: "ticket-title", ticketId: id } : null, context.words || "App preview");
}

function screenPreview(hash: string, context: LinkContext): LinkPreview {
  const file = targetFromPreviewHref(hash);
  if (file) return fileRow(file, context);
  const { name, params, workspace } = parseShellDestination(hash);
  if (workspace?.openFile && workspace.openFile.kind !== "live-page") {
    return workspace.openFile.kind === "app-preview" ? appRow(workspace.openFile.href, context) : fileRow(workspace.openFile, context);
  }
  const selection = workspace?.selection;
  if (selection?.kind === "chief") return { kind: "holder", holder: { kind: "chief", id: "chief" } };
  if (selection?.kind === "ticket" || selection?.kind === "manager") {
    // #/workspace/<id> reads as a Ticket, and can hold a Manager.
    const kind = isManagerId(selection.id) ? "manager" : selection.kind;
    return { kind: "holder", holder: { kind, id: selection.id } };
  }
  if (name === "review") {
    const count = context.reviewCount;
    return row({ object: "review", title: "Review", line: count === null ? "Screen" : count > 0 ? `${count} to review` : "Nothing to review" });
  }
  if (name === "settings") {
    return params.section === "usage"
      ? row({ object: "usage", title: "Usage", line: "Limits and tokens" })
      : row({ object: "settings", title: settingsSectionLabel(params.section as SettingsSection), line: "Settings" });
  }
  return screen(name === "workspace" ? "Workspace" : "Regular Staff");
}

// Only the server knows the kind, so the preview waits for it and opens in its own size.
export function sentFileRow(href: string, contentType: string | null): LinkPreview {
  const title = "Sent in a conversation";
  const picture = /^(image|video)\//.exec(contentType ?? "")?.[1] as "image" | "video" | undefined;
  if (picture) return row({ object: "image", title, line: picture === "image" ? "Image" : "Video", picture }, { kind: "picture", href });
  return row({ object: "doc", title, line: "File" }, contentType === null ? { kind: "sent-file", href } : null);
}

function decoded(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}

function siteRow(url: URL, title: string, desktop: boolean): LinkPreview {
  const out = desktop ? "Opens in the browser" : "Opens in a new tab";
  const pull = url.hostname.replace(/^www\./, "") === "github.com" ? /^\/([^/]+\/[^/]+)\/pull\/(\d+)(?:\/|$)/.exec(url.pathname) : null;
  if (pull) return row({ object: "pr", title: `Pull request ${pull[2]}`, line: `${pull[1]} on GitHub`, out });
  const path = decoded(url.pathname.replace(/^\/|\/$/g, ""));
  const lastPart = path.lastIndexOf("/") + 1;
  return row({
    object: "site", title, line: "Website", out,
    ...(path ? { path: { start: path.slice(0, lastPart), end: path.slice(lastPart) } } : {})
  });
}

export function describeLink(url: URL, context: LinkContext): LinkPreview | null {
  if (url.protocol === "javascript:") return null;
  if (url.protocol === "mailto:") {
    return row({ object: "mail", title: decoded(url.pathname) || "Email", line: "Email", out: "Opens the email app" });
  }
  const app = appPreview(url.href, regularStaffOrigin() || context.page.origin);
  if (app) return appRow(app.href, context);
  const hash = appPageHash(url, context.page, regularStaffOrigin() || context.page.origin);
  if (hash !== null) return hash ? screenPreview(hash, context) : screen("Regular Staff");
  if (url.origin === context.page.origin) {
    const target = targetFromHref(url.pathname + url.search + url.hash);
    if (isManagedFile(target)) return fileRow(target, context);
    if (target.kind === "conversation-file") {
      return sentFileRow(url.pathname, null);
    }
    return siteRow(url, "Regular Staff", context.desktop);
  }
  if (url.protocol === "http:" || url.protocol === "https:") return siteRow(url, url.hostname.replace(/^www\./, ""), context.desktop);
  const scheme = url.protocol.replace(/:$/, "");
  return row({ object: "link", title: `${scheme[0].toUpperCase()}${scheme.slice(1)} link`, line: "Link to an app", out: "Opens its app" });
}
