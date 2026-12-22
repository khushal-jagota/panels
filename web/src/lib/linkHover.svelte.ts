import { untrack } from "svelte";
import { isManagedFile, resolvePreview, targetFromHref, targetFromPreviewHref, type FilePreviewKind, type ManagedFileTarget } from "./filePreview";
import { appPreview, panelsOrigin } from "./appPreview";
import { parseShellDestination } from "./shellDestination";

export type LinkDescription = {
  what: string;
  detail: string | null;
  where: string | null;
  address: string | null;
  file: ManagedFileTarget | null;
};

export type LinkNames = {
  ticket: (id: string) => string | null;
  manager: (id: string) => string | null;
};

const KIND_NAMES: Record<FilePreviewKind, string> = {
  markdown: "Markdown document",
  image: "Image",
  video: "Video",
  audio: "Audio",
  html: "HTML page",
  pdf: "PDF",
  text: "Text file",
  download: "File",
  external: "Web page"
};

function fileDescription(file: ManagedFileTarget, names: LinkNames): LinkDescription {
  const resolved = resolvePreview(file);
  const owner = file.kind === "ticket-file"
    ? `Ticket “${names.ticket(file.ticketId) ?? file.ticketId}”`
    : file.kind === "manager-file"
      ? `Manager “${names.manager(file.managerId) ?? file.managerId}”`
      : "the Boss’s home";
  const kind = KIND_NAMES[resolved.kind];
  return {
    what: resolved.label,
    detail: `${kind} in ${owner}`,
    where: resolved.kind === "download" ? "Opens the file in the browser" : null,
    address: null,
    file
  };
}

function screen(what: string, detail: string | null = null): LinkDescription {
  return { what, detail, where: null, address: null, file: null };
}

function screenDescription(hash: string, names: LinkNames): LinkDescription {
  const preview = targetFromPreviewHref(hash);
  if (preview) return fileDescription(preview, names);
  const destination = parseShellDestination(hash);
  const selection = destination.workspace?.selection;
  if (destination.workspace?.openFile?.kind === "app-preview") return screen("App preview");
  if (destination.workspace?.openFile) return fileDescription(destination.workspace.openFile, names);
  if (selection?.kind === "ticket") return screen(names.ticket(selection.id) ?? selection.id, "Ticket");
  if (selection?.kind === "manager") return screen(names.manager(selection.id) ?? selection.id, "Manager");
  if (selection?.kind === "chief") return screen("The Boss");
  if (destination.name === "workspace") return screen("Workspace");
  if (destination.name === "review") return screen("Review");
  if (destination.name === "settings") return screen(destination.params.section === "usage" ? "Usage" : "Settings");
  return screen("Regular Staff");
}

export function describeLink(url: URL, page: { origin: string }, desktop: boolean, names: LinkNames): LinkDescription | null {
  if (url.protocol === "javascript:") return null;
  if (url.protocol === "mailto:") {
    const to = decodeURIComponent(url.pathname);
    return { what: to || "Email", detail: "Email address", where: "Opens the email app", address: null, file: null };
  }
  if (appPreview(url.href, panelsOrigin() || page.origin)) return screen("App preview");
  if (url.origin === page.origin) {
    if (url.pathname.startsWith("/files/")) {
      const target = targetFromHref(url.pathname + url.search + url.hash);
      if (isManagedFile(target)) {
        return fileDescription(target, names);
      }
    }
    if (url.hash.startsWith("#/") && (url.pathname === "/" || url.pathname === "")) return screenDescription(url.hash, names);
    return { what: "Regular Staff", detail: null, where: null, address: url.pathname + url.search + url.hash, file: null };
  }
  if (url.protocol === "http:" || url.protocol === "https:") {
    return {
      what: url.hostname.replace(/^www\./, ""),
      detail: "Outside page",
      where: desktop ? "Opens in the browser" : "Opens in a new tab",
      address: url.href,
      file: null
    };
  }
  const scheme = url.protocol.replace(/:$/, "");
  return { what: `${scheme} link`, detail: "Link to an app", where: "Opens its app", address: url.href, file: null };
}

export function titleInHtmlHead(text: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
  if (!match) return null;
  const title = decodeHtmlText(match[1]).replace(/\s+/g, " ").trim();
  return title || null;
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

function decodeHtmlText(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const HEAD_BYTES = 64 * 1024;
const htmlTitles = new Map<string, Promise<string | null>>();

export function htmlTitleOf(file: ManagedFileTarget): Promise<string | null> {
  const resolved = resolvePreview(file);
  if (resolved.kind !== "html") return Promise.resolve(null);
  const href = resolved.href.replace(/[?#].*$/, "");
  let title = htmlTitles.get(href);
  if (!title) {
    title = readHead(href).then(titleInHtmlHead, () => null);
    htmlTitles.set(href, title);
  }
  return title;
}

async function readHead(href: string): Promise<string> {
  const response = await fetch(href, { credentials: "same-origin" });
  if (!response.ok || !response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (text.length < HEAD_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    if (/<\/title>/i.test(text)) break;
  }
  void reader.cancel().catch(() => undefined);
  return text;
}

export const LINK_HOVER_DELAY_MS = 500;

export type HoveredLink = { url: URL; rect: () => DOMRect; immediate?: boolean };

export const linkHover = $state<{ link: HoveredLink | null }>({ link: null });

function hoverLink(link: HoveredLink): void {
  untrack(() => { linkHover.link = link; });
}

export function focusLink(anchor: HTMLAnchorElement): void {
  if (!anchor.matches(":focus-visible")) return;
  hoverLink({ url: new URL(anchor.href), rect: () => anchor.getBoundingClientRect(), immediate: true });
}

export function leaveLink(): void {
  untrack(() => { if (linkHover.link) linkHover.link = null; });
}

export function linkHoverAvailable(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

export type LinkHoverScope = "every" | "written";

export function watchLinkHover(inside: Window, scope: LinkHoverScope, offset: () => { left: number; top: number } = () => ({ left: 0, top: 0 })): () => void {
  function over(event: PointerEvent): void {
    if (event.pointerType !== "mouse") return;
    const anchor = linkUnder(event.target);
    if (!anchor || !getsLinkHover(anchor, scope)) return;
    let url: URL;
    try { url = new URL(anchor.href); } catch { return; }
    hoverLink({
      url,
      rect: () => {
        const box = anchor.getBoundingClientRect();
        const { left, top } = offset();
        return new DOMRect(box.left + left, box.top + top, box.width, box.height);
      }
    });
  }
  function out(event: PointerEvent): void {
    const anchor = linkUnder(event.target);
    if (!anchor || anchor.contains(event.relatedTarget as Node | null)) return;
    leaveLink();
  }
  const events: Array<[string, EventListener, boolean]> = [
    ["pointerover", over as EventListener, false],
    ["pointerout", out as EventListener, false],
    ["pointerdown", leaveLink, false],
    ["keydown", leaveLink, false],
    ["blur", leaveLink, false],
    // Scroll does not bubble, so it is caught on the way down.
    ["scroll", leaveLink, true]
  ];
  for (const [name, listener, capture] of events) inside.addEventListener(name, listener, capture);
  return () => {
    for (const [name, listener, capture] of events) inside.removeEventListener(name, listener, capture);
  };
}

export function getsLinkHover(anchor: Pick<Element, "closest" | "hasAttribute">, scope: LinkHoverScope): boolean {
  if (scope === "every") return true;
  return anchor.hasAttribute("data-link-hover-on") || anchor.closest(".markdown") !== null;
}

export function linkUnder(target: EventTarget | null): HTMLAnchorElement | HTMLAreaElement | null {
  const element = target as Element | null;
  return (element?.closest?.("a[href], area[href]") as HTMLAnchorElement | HTMLAreaElement | null) ?? null;
}
