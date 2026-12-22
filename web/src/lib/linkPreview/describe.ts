/** What a link opens, as its preview shows it: a small object, a name and what it is.
 *
 * These are plain functions, so every kind is testable without a browser. A name that the app
 * does not hold is late (`title: null`), and `reads.ts` finds it. Nothing here comes from inside
 * the target, and an outside page is never read (docs/desktop.md). */
import { appPreview, panelsOrigin } from "../appPreview";
import { isManagedFile, resolvePreview, targetFromHref, targetFromPreviewHref, type ManagedFileTarget } from "../filePreview";
import { linkLabels } from "../markdownLinks";
import { settingsSectionLabel, type SettingsSection } from "../settings/address";
import { parseShellDestination } from "../shellDestination";

/** The small object that says what kind of thing is behind the link (objects.ts). */
export type LinkObject =
  | "html" | "doc" | "table" | "pdf" | "sound" | "image" | "zip" | "app"
  | "review" | "usage" | "settings" | "screen" | "site" | "pr" | "mail" | "link" | "gone";

export type LinkRow = {
  object: LinkObject;
  /** The name of the thing, or null while it is late. */
  title: string | null;
  /** What it is, in one or two words. */
  line: string;
  /** The path of an outside page, in place of the line. The start gives way before the end. */
  path?: { start: string; end: string };
  /** An image or a video shows its picture in place of the object. */
  picture?: "image" | "video";
  /** Where a press goes when it leaves Panels. */
  out?: string;
  gone?: boolean;
};

/** A thing that has the sidebar's own preview. */
export type PreviewHolder = { kind: "ticket" | "manager" | "chief"; id: string };

/** What must still be read about a link. */
export type LinkRead =
  | { kind: "html-title" | "markdown-heading" | "picture" | "original-picture" | "presence"; href: string }
  | { kind: "sent-file"; href: string }
  | { kind: "ticket-title"; ticketId: string };

export type LinkPreview =
  | { kind: "holder"; holder: PreviewHolder }
  /** `name` stands in for a title that the read does not find. */
  | { kind: "row"; row: LinkRow; name: string; read: LinkRead | null };

export type LinkContext = {
  page: { origin: string };
  /** The desktop app, where an outside page opens in the default browser. */
  desktop: boolean;
  /** The words of the link. They stand in for the name of a Ticket that the app cannot find. */
  words: string;
  /** The page that the link stands on, whose title needs no read. */
  openPage: { path: string; title: string };
  ticketTitle: (id: string) => string | null;
  /** How many wait in Review, or null before the app knows. */
  reviewCount: number | null;
};

const OPENS_IN_BROWSER = "Opens the file in the browser";

function row(fields: LinkRow, read: LinkRead | null = null, name = fields.title ?? ""): LinkPreview {
  return { kind: "row", row: fields, name, read };
}

function screen(title: string): LinkPreview {
  return row({ object: "screen", title, line: "Screen" });
}

/** Whether an ID is a Manager's. The app holds only some Managers, so its lists cannot say. */
function isManagerId(id: string): boolean {
  return /^(?:si|m)_/.test(id);
}

/** A file or a Ticket that does not exist. */
export function goneRow(name: string, what: "file" | "Ticket" | "Manager"): LinkRow {
  return { object: "gone", title: name, line: `This ${what} is not available`, gone: true };
}

function fileRow(file: ManagedFileTarget, { openPage }: LinkContext): LinkPreview {
  const { kind, label: name, href: address } = resolvePreview(file);
  const href = address.replace(/[?#].*$/, "");
  const extension = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? "";
  if (kind === "html" && href === openPage.path) return row({ object: "html", title: openPage.title || name, line: "HTML page" });
  if (kind === "html") return row({ object: "html", title: null, line: "HTML page" }, { kind: "html-title", href }, name);
  if (kind === "markdown") return row({ object: "doc", title: null, line: "Document" }, { kind: "markdown-heading", href }, name);
  if (kind === "image" || kind === "video") {
    // Panels makes no small picture of these two, so they show themselves.
    const read = extension === "gif" || extension === "svg" ? "original-picture" : "picture";
    return row({ object: "image", title: name, line: kind === "image" ? "Image" : "Video", picture: kind }, { kind: read, href });
  }
  const presence: LinkRead = { kind: "presence", href };
  if (kind === "audio") return row({ object: "sound", title: name, line: "Sound" }, presence);
  const object = extension === "csv" || extension === "tsv" ? "table" : extension === "pdf" ? "pdf" : extension === "zip" ? "zip" : "doc";
  const line = extension === "pdf" ? "PDF" : extension ? `${extension.toUpperCase()} file` : "File";
  return row({ object, title: name, line, out: OPENS_IN_BROWSER }, presence);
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
  if (workspace?.openFile) {
    return workspace.openFile.kind === "app-preview" ? appRow(workspace.openFile.href, context) : fileRow(workspace.openFile, context);
  }
  const selection = workspace?.selection;
  if (selection?.kind === "chief") return { kind: "holder", holder: { kind: "chief", id: "chief" } };
  if (selection?.kind === "ticket" || selection?.kind === "manager") {
    // An address of the shape #/workspace/<id> is read as a Ticket, and it can hold a Manager.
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

/** A file that was sent in a conversation. Its address carries no name, and only the server knows
 *  its kind. The preview opens once that is known, so that it opens in its own size. */
export function sentFileRow(href: string, contentType: string | null): LinkPreview {
  const title = "Sent in a conversation";
  const picture = /^(image|video)\//.exec(contentType ?? "")?.[1] as "image" | "video" | undefined;
  if (picture) return row({ object: "image", title, line: picture === "image" ? "Image" : "Video", picture }, { kind: "picture", href });
  return row({ object: "doc", title, line: "File" }, contentType === null ? { kind: "sent-file", href } : null);
}

/** Text of an address as a person reads it. */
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

/** What a link opens, or null for a link with no preview, such as a script. */
export function describeLink(url: URL, context: LinkContext): LinkPreview | null {
  if (url.protocol === "javascript:") return null;
  if (url.protocol === "mailto:") {
    return row({ object: "mail", title: decoded(url.pathname) || "Email", line: "Email", out: "Opens the email app" });
  }
  const app = appPreview(url.href, panelsOrigin() || context.page.origin);
  if (app) return appRow(app.href, context);
  if (url.origin === context.page.origin) {
    const target = targetFromHref(url.pathname + url.search + url.hash);
    if (isManagedFile(target)) return fileRow(target, context);
    if (target.kind === "conversation-file") {
      return sentFileRow(url.pathname, null);
    }
    if (url.hash.startsWith("#/") && (url.pathname === "/" || url.pathname === "")) return screenPreview(url.hash, context);
    if (url.pathname === "/" || url.pathname === "") return screen("Regular Staff");
    return siteRow(url, "Regular Staff", context.desktop);
  }
  if (url.protocol === "http:" || url.protocol === "https:") return siteRow(url, url.hostname.replace(/^www\./, ""), context.desktop);
  const scheme = url.protocol.replace(/:$/, "");
  return row({ object: "link", title: `${scheme[0].toUpperCase()}${scheme.slice(1)} link`, line: "Link to an app", out: "Opens its app" });
}
