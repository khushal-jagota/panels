/** Loads the HTML pages that a person is likely to open next, before the click. The Mac app keeps
 *  each file that it loads, so the click then only asks whether the page changed. An early load
 *  downloads the page and never runs it. */
import { isAppProtocol } from "../../../server/shared/appAddress";
import { managedFileTargetFromLinkHref } from "./artifactStrip";
import { eitherName } from "../../../server/shared/renamedHeaders";
import { clientFetch } from "./clientIdentity";
import { resolveMarkdownHref, resolvePreview } from "./filePreview";
import { linkUnder } from "./linkHover.svelte";
import { FILE_READ_LIMIT_MS } from "./requestLimit/config";
import { RAIL_HOVER_ENTER_MS } from "./workspaceRailInteraction";

const PAGE_BYTES_HEADER = "x-regular-staff-file-bytes";
const LARGEST_PAGE_ON_SCREEN_BYTES = 5_000_000;
/** After a key or a press, the line stays free this long for what it sends. */
const QUIET_MS = 1_000;
const LINK_SCAN_MS = 250;
/** A press can open no page, for example when it starts a drag. */
const OPENING_MS = 1_000;

type PageLink = HTMLAnchorElement | HTMLAreaElement;
/** `opening` starts with the press on the link and `open` when the viewer shows its page. */
type Load = { link: PageLink; address: string; stop: AbortController; click?: "opening" | "open" };

const inTheMacApp = (): boolean => isAppProtocol(location.protocol);

function pageAddress(href: string | null): string | null {
  const target = managedFileTargetFromLinkHref(href);
  const page = target && resolvePreview(target);
  return page?.kind === "html" ? page.href.split("#")[0] : null;
}

/** A link inside an open page is often relative to that page. */
const addressOf = (link: Element | null): string | null =>
  link && pageAddress(resolveMarkdownHref(link.getAttribute("href") ?? "", link.baseURI));

/** The links of the open proposal and of the messages. */
function likelyLinks(): PageLink[] {
  const messages = [...document.querySelectorAll("[data-conversation-thread]")]
    .map((thread) => [...thread.querySelectorAll('[data-conversation-row="agent_message"]')].at(-1));
  const places = [...document.querySelectorAll('[data-artifact-origin="proposal"], .review-message-run'), ...messages];
  return places.flatMap((place) => [...place?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []]).filter((link) => addressOf(link));
}

let likely: PageLink[] = [];
const onScreen = new Set<Element>();
/** Links that load no more on their own. The pointer still loads a page that is too large or failed. */
const settled = new WeakMap<Element, "loaded" | "too large" | "failed">();
let pointed: PageLink | null = null;
/** The pointed link, once the pointer rested on it. */
let resting: PageLink | null = null;
let restTimer: ReturnType<typeof setTimeout> | undefined;
let quietTimer: ReturnType<typeof setTimeout> | undefined;
let openingTimer: ReturnType<typeof setTimeout> | undefined;
let current: Load | null = null;

/** Whether the viewer shows this page. A frame that is still blank is on its way to its `src`. */
function isOpen(address: string): boolean {
  const wanted = new URL(address, location.href).href;
  return [...document.querySelectorAll<HTMLIFrameElement>("[data-ticket-artifact] iframe")].some((frame) => {
    const shown = frame.contentDocument?.URL;
    return new URL(shown && shown !== "about:blank" ? shown : frame.src, location.href).href.split("#")[0] === wanted;
  });
}

function wanted(): PageLink | null {
  if (quietTimer) return null;
  // A link in a closed frame stays connected to its document, but that document has no window.
  if (resting?.isConnected && resting.ownerDocument.defaultView && settled.get(resting) !== "loaded") return resting;
  // An open page covers the links, and its own download goes first.
  if (document.querySelector("[data-ticket-artifact]")) return null;
  // One press can send a text that stands ready, and a stop then comes too late for the line.
  if ([...document.querySelectorAll("textarea")].some((box) => box.value.trim())) return null;
  return likely.find((link) => link.isConnected && onScreen.has(link) && !settled.has(link)) ?? null;
}

function choose(): void {
  if (current?.click) {
    // The opened page reads along with its early load. A stop here starts its download again.
    if (isOpen(current.address)) current.click = "open";
    else if (current.click === "open") current.click = undefined;
    if (current.click) return;
  }
  const link = wanted();
  const address = addressOf(link);
  if (current && current.address === address) { current.link = link!; return; }
  current?.stop.abort();
  current = null;
  if (link && address) void load(current = { link, address, stop: new AbortController() });
}

async function load(page: Load): Promise<void> {
  try {
    const answer = await clientFetch(page.address, { signal: page.stop.signal }, FILE_READ_LIMIT_MS);
    if (!answer.ok) throw new Error(`early load failed: ${answer.status}`);
    const bytes = Number(eitherName((name) => answer.headers.get(name), PAGE_BYTES_HEADER) ?? Infinity);
    if (current === page && bytes > LARGEST_PAGE_ON_SCREEN_BYTES) {
      settled.set(page.link, "too large");
      choose();
    }
    await answer.body?.pipeTo(new WritableStream(), { signal: page.stop.signal });
    if (current === page) settled.set(page.link, "loaded");
  } catch {
    // The click says what went wrong. The pointer must come back to the link to ask again.
    if (current === page) { settled.set(page.link, "failed"); resting = null; }
    page.stop.abort();
  }
  if (current !== page) return;
  current = null;
  choose();
}

/** A message that the person sends must not share the line with an early load. */
function quiet(): void {
  // A pointer that lies still on a link must not load its page at each pause. Its next move can.
  clearTimeout(restTimer);
  pointed = resting = null;
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => { quietTimer = undefined; choose(); }, QUIET_MS);
  choose();
}

/** The press on the link of the running load, until its page shows. */
function opening(): void {
  clearTimeout(openingTimer);
  current!.click ??= "opening";
  openingTimer = setTimeout(notOpening, OPENING_MS);
}

function notOpening(): void {
  choose();
  if (current?.click !== "opening") return;
  current.click = undefined;
  choose();
}

function rest(link: PageLink | null): void {
  clearTimeout(restTimer);
  pointed = link;
  resting = null;
  if (link) restTimer = setTimeout(() => { resting = link; choose(); }, RAIL_HOVER_ENTER_MS);
  else choose();
}

/** Watch the pointer and the keys of one window: the app's own, or that of an open page. */
export function watchPagesAhead(inside: Window): () => void {
  if (!inTheMacApp()) return () => {};
  // Text that moves under a still pointer gives a `pointerover`, but no `pointermove`.
  const move = (event: PointerEvent): void => {
    const link = linkUnder(event.target);
    if (link !== pointed && !event.buttons && addressOf(link)) rest(link);
  };
  const out = (event: PointerEvent): void => {
    if (pointed && linkUnder(event.target) === pointed && !pointed.contains(event.relatedTarget as Node | null)) rest(null);
  };
  const press = (event: PointerEvent | KeyboardEvent): void => {
    const plain = !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    const opens = plain && ("key" in event ? event.key === "Enter" : event.button === 0);
    if (current && opens && addressOf(linkUnder(event.target)) === current.address) return opening();
    notOpening();
    quiet();
  };
  inside.addEventListener("pointermove", move);
  inside.addEventListener("pointerout", out);
  inside.addEventListener("pointerdown", press, true);
  inside.addEventListener("keydown", press, true);
  inside.addEventListener("input", quiet, true);
  return () => {
    inside.removeEventListener("pointermove", move);
    inside.removeEventListener("pointerout", out);
    inside.removeEventListener("pointerdown", press, true);
    inside.removeEventListener("keydown", press, true);
    inside.removeEventListener("input", quiet, true);
    const window = pointed?.ownerDocument.defaultView;
    if (!window || window === inside) rest(null);
    else choose();
  };
}

/** Start in the app's own window. A browser files a page in a frame apart from an early load, so
 *  only the Mac app does this. */
export function startPagesAhead(): () => void {
  if (!inTheMacApp()) return () => {};
  const stopWatching = watchPagesAhead(window);
  const seen = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) isIntersecting ? onScreen.add(target) : onScreen.delete(target);
    choose();
  });
  let scanTimer: ReturnType<typeof setTimeout> | undefined;
  function scan(): void {
    scanTimer = undefined;
    const links = likelyLinks();
    for (const link of likely) if (!links.includes(link)) { seen.unobserve(link); onScreen.delete(link); }
    for (const link of links) if (!likely.includes(link)) seen.observe(link);
    likely = links;
    choose();
  }
  const changes = new MutationObserver(() => { scanTimer ??= setTimeout(scan, LINK_SCAN_MS); });
  changes.observe(document.body, { childList: true, subtree: true });
  scan();
  return () => {
    stopWatching();
    changes.disconnect();
    seen.disconnect();
    clearTimeout(scanTimer);
    clearTimeout(restTimer);
    clearTimeout(quietTimer);
    clearTimeout(openingTimer);
    quietTimer = undefined;
    pointed = resting = null; likely = []; onScreen.clear();
    current?.stop.abort();
    current = null;
  };
}
