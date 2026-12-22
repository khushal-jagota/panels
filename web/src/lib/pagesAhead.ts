/** Loads the HTML pages that a person is likely to open next, before the click. The Mac app keeps
 *  each file that it loads, so the click then only asks whether the page changed. An early load
 *  downloads the page and never runs it. */
import { managedFileTargetFromLinkHref } from "./artifactStrip";
import { clientFetch } from "./clientIdentity";
import { resolvePreview } from "./filePreview";
import { linkUnder } from "./linkHover.svelte";
import { FILE_READ_LIMIT_MS } from "./requestLimit/config";
import { RAIL_HOVER_ENTER_MS } from "./workspaceRailInteraction";

const PAGE_BYTES_HEADER = "x-panels-file-bytes";
const LARGEST_PAGE_ON_SCREEN_BYTES = 5_000_000;
/** After a key or a press, the line stays free this long for what it sends. */
const QUIET_MS = 1_000;
const LINK_SCAN_MS = 250;

type PageLink = HTMLAnchorElement | HTMLAreaElement;
/** `opening` starts with the press on the link and `open` when the viewer shows. */
type Load = { link: PageLink; address: string; stop: AbortController; click?: "opening" | "open" };

const inTheMacApp = (): boolean => location.protocol === "panels:";

function pageAddress(href: string | null): string | null {
  const target = managedFileTargetFromLinkHref(href);
  const page = target && resolvePreview(target);
  return page?.kind === "html" ? page.href.split("#")[0] : null;
}

const addressOf = (link: Element | null): string | null => link && pageAddress(link.getAttribute("href"));

/** The links of the open proposal and of the newest message. */
function likelyLinks(): PageLink[] {
  const messages = [...document.querySelectorAll("[data-conversation-thread]")]
    .map((thread) => [...thread.querySelectorAll('[data-conversation-row="agent_message"]')].at(-1));
  const places = [...document.querySelectorAll('[data-artifact-origin="proposal"], .review-message-said:last-child'), ...messages];
  return places.flatMap((place) => [...place?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? []]).filter((link) => addressOf(link));
}

let likely: PageLink[] = [];
const onScreen = new Set<Element>();
/** Links whose page is loaded, or is too large to load before the pointer rests on it. */
const settled = new WeakMap<Element, "loaded" | "too large">();
let resting: PageLink | null = null;
let restTimer: ReturnType<typeof setTimeout> | undefined;
let quietTimer: ReturnType<typeof setTimeout> | undefined;
let current: Load | null = null;

function wanted(): PageLink | null {
  if (quietTimer) return null;
  if (resting?.isConnected && settled.get(resting) !== "loaded") return resting;
  // An open page covers the links, and its own download goes first.
  if (document.querySelector("[data-ticket-artifact]")) return null;
  // One press can send a text that stands ready, and a stop then comes too late for the line.
  if ([...document.querySelectorAll("textarea")].some((box) => box.value.trim())) return null;
  return likely.find((link) => link.isConnected && onScreen.has(link) && !settled.has(link)) ?? null;
}

function choose(): void {
  if (current?.click) {
    // The opened page reads along with its early load. A stop here starts its download again.
    const open = document.querySelector("[data-ticket-artifact]") !== null;
    if (open) current.click = "open";
    if (open || current.click === "opening") return;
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
    const bytes = Number(answer.headers.get(PAGE_BYTES_HEADER) ?? Infinity);
    if (current === page && bytes > LARGEST_PAGE_ON_SCREEN_BYTES) {
      settled.set(page.link, "too large");
      choose();
    }
    await answer.body?.pipeTo(new WritableStream(), { signal: page.stop.signal });
  } catch { /* The click loads the page and says what went wrong. */ }
  if (current !== page) return;
  settled.set(page.link, "loaded");
  current = null;
  choose();
}

/** A message that the person sends must not share the line with an early load. */
function quiet(): void {
  clearTimeout(quietTimer);
  quietTimer = setTimeout(() => { quietTimer = undefined; choose(); }, QUIET_MS);
  choose();
}

function rest(link: PageLink | null): void {
  clearTimeout(restTimer);
  resting = null;
  if (link) restTimer = setTimeout(() => { resting = link; choose(); }, RAIL_HOVER_ENTER_MS);
  else choose();
}

/** Watch the pointer and the keys of one window: the app's own, or that of an open page. */
export function watchPagesAhead(inside: Window): () => void {
  if (!inTheMacApp()) return () => {};
  const over = (event: PointerEvent): void => {
    const link = linkUnder(event.target);
    if (link && !link.contains(event.relatedTarget as Node | null) && addressOf(link)) rest(link);
  };
  const out = (event: PointerEvent): void => {
    if (linkUnder(event.target)?.contains(event.relatedTarget as Node | null) === false) rest(null);
  };
  const press = (event: PointerEvent | KeyboardEvent): void => {
    const opens = !("key" in event) || event.key === "Enter";
    if (current && opens && addressOf(linkUnder(event.target)) === current.address) current.click ??= "opening";
    else quiet();
  };
  inside.addEventListener("pointerover", over);
  inside.addEventListener("pointerout", out);
  inside.addEventListener("pointerdown", press, true);
  inside.addEventListener("keydown", press, true);
  inside.addEventListener("input", quiet, true);
  return () => {
    inside.removeEventListener("pointerover", over);
    inside.removeEventListener("pointerout", out);
    inside.removeEventListener("pointerdown", press, true);
    inside.removeEventListener("keydown", press, true);
    inside.removeEventListener("input", quiet, true);
    if (resting?.ownerDocument.defaultView === inside) rest(null);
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
    quietTimer = undefined;
    resting = null; likely = []; onScreen.clear();
    current?.stop.abort();
    current = null;
  };
}
