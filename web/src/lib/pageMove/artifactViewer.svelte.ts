import { ARRIVAL_WAIT_MS } from "../pageSwipe/config";
import { backInWindow } from "./visit";
import { COMPACT_LAYOUT_MEDIA_QUERY } from "../compactLayout";
import { isDesktopWindow } from "../stage/frame.svelte";
import { frameScroll, pageSwipeScroll, stepOfKey, type FrameScroll } from "./pageSwipe";
import { sendCardKey } from "../keyboard/pageBox";
import { isChord, isMacPlatform } from "../keyboard/shortcuts";
import { tick } from "svelte";
import { isPlainLinkClick, type LinkClick } from "../linkClick";
import { appPageHash, regularStaffOrigin } from "../appPreview";
import { watchFrameDocuments } from "../framePage";
import { managedFileTargetFromLinkHref } from "../artifactStrip";
import { previewHashHref } from "../filePreview";
import { askOutside } from "../outsideLink.svelte";
import { frameFont, frameLink, readFrameMessage, type FramePress } from "../proposalCard/frame";
import { frameSays, frameWord } from "../proposalCard/frameWords";
import { leaveLink, linkHoverAvailable, watchLinkHover } from "../linkHover.svelte";
import { watchPagesAhead } from "../pagesAhead";

/* --- Opening and closing ----------------------------------------------------------------
 * The file covers the page at once, and the page returns the conversation to rest under it. How a page
 * moves on the way back is not here: `pageSwipe.ts` moves every page. */

/** While this mark is on the root, layout changes jump to their end: the sidebar's slide,
 *  the reading column's insets and the conversation dock's motion. */
const LAYOUT_JUMP = "data-artifact-viewer-swap";
let layoutJumpHolds = 0;

/** The sidebar's colors and marks jump too. A rule that stops their transitions would name each
 *  element of the sidebar, and the browser would style all of them again, twice for each file. */
function endSidebarTransitions(event?: Event): void {
  const sidebar = document.querySelector(".workspace-rail");
  const changed = event ? event.target as Element : sidebar;
  if (!sidebar?.contains(changed)) return;
  for (const animation of changed!.getAnimations({ subtree: true })) if (animation instanceof CSSTransition) animation.finish();
}

function holdLayoutJump(): () => void {
  if (typeof document === "undefined") return () => undefined;
  if (layoutJumpHolds === 0) document.addEventListener("transitionrun", endSidebarTransitions);
  layoutJumpHolds += 1;
  document.documentElement.setAttribute(LAYOUT_JUMP, "");
  let released = false;
  return () => {
    if (released) return;
    released = true;
    layoutJumpHolds -= 1;
    if (layoutJumpHolds > 0) return;
    document.documentElement.removeAttribute(LAYOUT_JUMP);
    document.removeEventListener("transitionrun", endSidebarTransitions);
  };
}

export function layoutChangesJump(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute(LAYOUT_JUMP);
}

function wide(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && !window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY).matches;
}

/** Call `ready` once the file drawn in `content` can be seen: an HTML page once it is
 *  ready or failed (ManagedHtmlDocument). Markdown once it is drawn, and a file that cannot be read once it says so.
 *  The browser draws anything else as it comes, so it is ready at once. Returns the way to
 *  stop. */
export function watchFileReady(content: HTMLElement, kind: string, ready: () => void): () => void {
  let done = false;
  function loaded(): void {
    done = true;
    watcher.disconnect();
    ready();
  }
  function look(): void {
    if (done) return;
    if (content.querySelector("[data-file-unavailable], [data-visible-content-failed]")) return loaded();
    if (kind === "markdown" || kind === "text" || kind === "table") {
      if (content.querySelector("[data-file-preview-markdown], [data-file-text]")) loaded();
      return;
    }
    if (kind !== "html" || content.querySelector("[data-file-ready]")) loaded();
  }
  const watcher = new MutationObserver(look);
  watcher.observe(content, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-file-ready", "data-visible-content-failed"] });
  // Ready before anything watched it: told once the caller has finished starting.
  queueMicrotask(look);
  return () => {
    done = true;
    watcher.disconnect();
  };
}

/** Runs `update`, which puts the page in the layout for an open or a closed file, in one step. */
export function changeLayoutAtOnce(update: () => void): void {
  const release = wide() ? holdLayoutJump() : null;
  update();
  void tick().finally(() => { if (release) endSidebarTransitions(); release?.(); });
}

export type FrameLink = { url: URL; target: string; isDownload: boolean };

/** What the viewer does with a press on a link inside the artifact, or null to leave it to
 *  the browser.
 *
 * - `outside`: an outside web page asked to replace the artifact. Outside pages open
 *   outside for now: Chrome on desktop, a new tab on the web. On desktop an app link
 *   (`slack:`, `vscode:`) goes the same way, so the app opens it.
 * - `inside`: a Regular Staff file asked to leave the frame, for the whole window or (on desktop)
 *   for a new window. It loads in the frame instead, where Back returns from it.
 * - `app`: a link to a page of the app. The app opens it, as for a link in a conversation,
 *   so it never loads in the frame. A press for a new tab or window stays the browser's.
 *
 * A plain press on a Regular Staff file comes here only when the host did not open it as a step of its
 * own (`openPreview`). The browser then loads it in the frame.
 */
export function frameLinkAction(
  link: FrameLink,
  press: LinkClick,
  page: { protocol: string; host: string },
  desktop: boolean,
  server = ""
): "outside" | "inside" | "app" | null {
  if (link.isDownload || (press.button !== undefined && press.button !== 0)) return null;
  const modified = Boolean(press.metaKey || press.ctrlKey || press.shiftKey || press.altKey);
  const target = link.target.toLowerCase();
  const leavesFrame = target === "_top" || target === "_parent";
  const replacesFrame = !modified && (target === "" || target === "_self" || leavesFrame);
  if (replacesFrame && appPageHash(link.url, page, server) !== null) return "app";
  if (link.url.protocol === page.protocol && link.url.host === page.host) {
    if (leavesFrame && !modified) return "inside";
    if (!/^\/files\//.test(link.url.pathname)) return null;
    return desktop && (modified || target === "_blank") ? "inside" : null;
  }
  if (link.url.protocol === "javascript:") return null;
  const web = link.url.protocol === "http:" || link.url.protocol === "https:";
  return replacesFrame && (web || desktop) ? "outside" : null;
}

/** Whether a key that was pressed in the frame belongs to the Regular Staff page around it: Escape
 *  outside a text field, which closes the viewer, the app's ⌘ keys (lib/keyboard/shortcuts.ts), and on
 *  desktop the keys for Back and Forward. A key pressed inside the frame never reaches that page by
 *  itself, and a key the artifact answers itself (it calls preventDefault) stays with the artifact. */
export function isPageKey(
  key: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented">,
  editable: boolean,
  desktop: boolean,
  mac = isMacPlatform()
): boolean {
  if (key.defaultPrevented) return false;
  if (key.altKey && key.shiftKey && !key.ctrlKey && !key.metaKey && "code" in key && key.code === "KeyS") return true;
  // Escape in a text field belongs to the field, as it does on the Regular Staff page.
  if (key.key === "Escape" && !key.metaKey && !key.ctrlKey && !key.altKey && !key.shiftKey) return !editable;
  return isChord(key, mac) || desktop && stepOfKey(key, editable) !== null;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.closest !== "function") return false;
  return element.isContentEditable || element.closest("input, textarea, select") !== null;
}

export function framePageLabel(opened: URL, current: URL | null): string | null {
  if (!current || current.pathname === opened.pathname && current.host === opened.host) return null;
  if (current.protocol !== opened.protocol || current.host !== opened.host) return current.host || current.href;
  const name = current.pathname.split("/").filter(Boolean).at(-1) ?? current.pathname;
  try { return decodeURIComponent(name); } catch { return name; }
}

/** The frame's own history and the page it is on.
 *
 * `outside` is a page the viewer cannot read: another site that the frame reached through a
 * form, a redirect or a script. The viewer then knows only `lastKnownUrl`, the last page it
 * could read, and that Back leads toward it. */
export type FrameState = {
  url: URL | null;
  canGoBack: boolean;
  canGoForward: boolean;
  outside: boolean;
  lastKnownUrl: URL | null;
};

export const EMPTY_FRAME_STATE: FrameState = { url: null, canGoBack: false, canGoForward: false, outside: false, lastKnownUrl: null };

export type FrameReading =
  | { readable: true; url: URL | null; canGoBack: boolean; canGoForward: boolean }
  | { readable: false };

/** The frame's state after a move. A page the viewer cannot read keeps Back live when the
 *  viewer knew a page before it, because the frame's history still holds that page. */
export function nextFrameState(previous: FrameState, reading: FrameReading): FrameState {
  if (reading.readable) {
    return { url: reading.url, canGoBack: reading.canGoBack, canGoForward: reading.canGoForward,
      outside: false, lastKnownUrl: reading.url ?? previous.lastKnownUrl };
  }
  const known = previous.lastKnownUrl;
  return { url: null, canGoBack: known !== null, canGoForward: false, outside: true, lastKnownUrl: known };
}

/** The Navigation API of the frame's page. The browser closes it for a page of another
 *  site, and a browser without the API has none. */
type FrameNavigation = EventTarget & { canGoBack: boolean; canGoForward: boolean; back(): unknown; forward(): unknown };

function navigationOf(frame: HTMLIFrameElement): FrameNavigation | null {
  try {
    return ((frame.contentWindow as (Window & { navigation?: FrameNavigation }) | null)?.navigation) ?? null;
  } catch {
    return null;
  }
}

function readFrame(frame: HTMLIFrameElement): FrameReading {
  let href: string | undefined;
  try {
    href = frame.contentWindow?.location.href;
  } catch {
    return { readable: false };
  }
  const navigation = navigationOf(frame);
  return {
    readable: true,
    url: href && href !== "about:blank" ? new URL(href) : null,
    canGoBack: navigation?.canGoBack ?? false,
    canGoForward: navigation?.canGoForward ?? false
  };
}

/**
 * A page of another site keeps its history to itself, so the step goes through the window's
 * history.
 */
export function frameBack(frame: HTMLIFrameElement, state: FrameState): void {
  if (state.outside) backInWindow();
  else void navigationOf(frame)?.back();
}

export function frameForward(frame: HTMLIFrameElement): void {
  void navigationOf(frame)?.forward();
}

/** A scroll or a key inside a frame never reaches the page around it. This passes on the ones that belong to
 *  that page: the swipe, Escape and the app's keys. A sealed page says its own (`hearFileLinks`). */
export function hearFrame(
  frame: HTMLIFrameElement,
  desktop = isDesktopWindow(),
  key: (event: KeyboardEvent) => void = ({ key, code, repeat, metaKey, ctrlKey, altKey, shiftKey }) => sendPageKey({ key, code, repeat, metaKey, ctrlKey, altKey, shiftKey }),
  scroll: (scroll: FrameScroll) => void = (moved) => pageSwipeScroll(moved, frame)
): () => void {
  let inside: Window | null = null;
  function keydown(event: KeyboardEvent): void {
    if (!isPageKey(event, isEditableTarget(event.target), desktop)) return;
    event.preventDefault();
    key(event);
  }
  function wheel(event: WheelEvent): void {
    const moved = frameScroll(event);
    if (moved) scroll(moved);
  }
  function detach(): void {
    // The frame can have moved to a page of another site, which refuses the call. Its listeners left with the page
    // they were on.
    try {
      inside?.removeEventListener("keydown", keydown);
      inside?.removeEventListener("wheel", wheel);
    } catch { /* nothing left to remove */ }
    inside = null;
  }
  const stop = watchFrameDocuments(frame, () => {
    detach();
    if (!frame.contentDocument) return;
    inside = frame.contentWindow;
    // At the page's load it is registered again, after the page's own listeners, so a page that answers the key itself
    // (a lightbox closing on Escape) keeps it.
    inside?.addEventListener("keydown", keydown);
    if (desktop) inside?.addEventListener("wheel", wheel, { passive: true });
  });
  return () => { stop(); detach(); };
}

export function watchArtifactFrame(
  frame: HTMLIFrameElement,
  handlers: {
    changed: (state: FrameState) => void;
    openPreview?: (url: URL) => boolean;
    link: (action: "outside" | "inside" | "app", url: URL) => void;
    desktop: boolean;
  }
): () => void {
  let detach: (() => void) | null = null;
  let state = EMPTY_FRAME_STATE;
  function report(): void {
    state = nextFrameState(state, readFrame(frame));
    handlers.changed(state);
  }
  function click(event: MouseEvent): void {
    if (event.defaultPrevented) return;
    const anchor = (event.target as Element | null)?.closest?.("a[href], area[href]") as HTMLAnchorElement | null;
    if (!anchor) return;
    let url: URL;
    // The attribute, because an SVG link's `href` property is not a string.
    try { url = new URL(anchor.getAttribute("href")!, anchor.baseURI); } catch { return; }
    const isDownload = anchor.hasAttribute("download");
    if (!isDownload && isPlainLinkClick({ href: url.href }, event) && handlers.openPreview?.(url)) {
      event.preventDefault();
      return;
    }
    const action = frameLinkAction(
      { url, target: anchor.getAttribute("target") ?? anchor.ownerDocument.querySelector("base[target]")?.getAttribute("target") ?? "", isDownload },
      event,
      window.location,
      handlers.desktop,
      regularStaffOrigin()
    );
    if (!action) return;
    event.preventDefault();
    handlers.link(action, url);
  }
  function attach(): void {
    detach?.();
    detach = null;
    report();
    let inside: Window | null = null;
    try {
      inside = frame.contentWindow;
      // A page of another site throws here.
      void inside?.document;
    } catch {
      return;
    }
    if (!inside) return;
    const navigation = navigationOf(frame);
    // At the page's load it is registered again, after the page's own listeners, so a page that answers the press
    // itself keeps it.
    inside.addEventListener("click", click);
    navigation?.addEventListener("currententrychange", report);
    const stopHover = linkHoverAvailable() ? watchLinkHover(inside, "every", () => {
      const box = frame.getBoundingClientRect();
      return { left: box.left + frame.clientLeft, top: box.top + frame.clientTop };
    }) : null;
    const stopPagesAhead = watchPagesAhead(inside);
    const page = inside;
    detach = () => {
      leaveLink();
      // The frame can have moved to a page of another site, which refuses the call. Its
      // listeners left with the page they were on.
      try {
        page.removeEventListener("click", click);
        navigation?.removeEventListener("currententrychange", report);
        stopHover?.();
        stopPagesAhead();
      } catch { /* nothing left to remove */ }
    };
  }
  const stopWatching = watchFrameDocuments(frame, attach);
  return () => {
    stopWatching();
    detach?.();
    detach = null;
  };
}

/** Gives the page around a frame a key that was pressed in the frame. */
export const sendPageKey = (key: KeyboardEventInit): void => sendCardKey(() => window.dispatchEvent(new KeyboardEvent("keydown", { ...key, bubbles: true, cancelable: true })));

/** The first message port in a sealed HTML file carries its link presses, its scrolls and the keys it
 *  has no use for. */
export function hearFileLinks(frame: HTMLIFrameElement, open: (hash: string) => void, openFile: (preview: string) => void): () => void {
  let presses: MessagePort | null = null;
  let isClosed = false;
  function hear({ source, origin, data, ports }: MessageEvent): void {
    // Only a sealed page has no origin. Any other page could say by itself that a person pressed.
    if (origin !== "null" || source !== frame.contentWindow) return;
    // Our script speaks first in each sealed page. A closed page has one around it, which can open
    // the page again.
    if (!presses && frameWord(data) === "closed") {
      isClosed = true;
      // The line over the page has the font of the app.
      void frameFont().then((bytes) => { if (bytes) frame.contentWindow?.postMessage(frameSays("font", { bytes }), "*"); });
    }
    if (isClosed && frameWord(data) === "again") { presses?.close(); presses = null; }
    if (presses || readFrameMessage(data)?.kind !== "start" || !ports[0]) return;
    presses = ports[0];
    presses.onmessage = ({ data: press }: MessageEvent<FramePress>) => {
      if (press.scroll) return pageSwipeScroll(press.scroll, frame);
      if (press.key) return sendPageKey(press.key);
      if (press.close) return sendPageKey({ key: "Escape" });
      if (press.href === undefined || !press.direct || navigator.userActivation?.isActive === false) return;
      const home = regularStaffOrigin();
      const link = frameLink(press.href, home);
      if (!link) return;
      const follow = () => {
        if (link.kind === "page") return open(link.href);
        const file = link.kind === "file" && managedFileTargetFromLinkHref(link.href);
        if (file) return openFile(previewHashHref(file));
        window.open(new URL(link.href, home).href, "_blank", "noopener,noreferrer");
      };
      if (isClosed) askOutside(new URL(link.href, home).href, follow);
      else follow();
    };
  }
  addEventListener("message", hear);
  return () => { removeEventListener("message", hear); presses?.close(); };
}

export function showFileBody(element: HTMLElement, body: { first: boolean; kind: string }, onReveal: () => void, replaceTheOthers: () => void) {
  const content = element.firstElementChild as HTMLElement;
  let arrived = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function arrive(): void {
    if (arrived) return;
    arrived = true;
    clearTimeout(timer);
    element.removeAttribute("data-artifact-file-coming");
    element.style.removeProperty("visibility");
    if (body.first) onReveal();
    else replaceTheOthers();
  }
  // From its arrival on, a file still on its way shows its own wait (FileWait). The file before it stays until then.
  element.setAttribute("data-artifact-file-coming", "");
  if (!body.first) element.style.visibility = "hidden";
  const stopWatching = body.first ? null : watchFileReady(content, body.kind, arrive);
  if (body.first) arrive();
  else if (!arrived) timer = setTimeout(arrive, ARRIVAL_WAIT_MS);
  return { destroy: () => { clearTimeout(timer); stopWatching?.(); } };
}
