/** When the page in a frame can be shown, or why it cannot. The browser's own `load` waits for
 *  every picture and font, and says nothing about a page that never came. */
import { unavailableFrameFile } from "./fileUnavailable";

export type FramePage =
  | { state: "ready" }
  /** Regular Staff answered that it does not serve this file. */
  | { state: "unavailable"; name: string }
  /** No page came, or a preview answered with a line of text that says why. */
  | { state: "failed"; reason?: string };

/** Whether words or a picture stand in the first screen of a page that is still on its way. */
function drawsSomething(page: Document, view: Window): boolean {
  if (!page.body) return false;
  const nodes = page.createTreeWalker(page.body, 5 /* elements and text */);
  // The first screen is at the start of the page, so a look at each frame stays short.
  for (let seen = 0, node = nodes.nextNode(); node && seen < 300; seen += 1, node = nodes.nextNode()) {
    const words = node.nodeType === 3;
    const element = words ? node.parentElement! : node as Element;
    if (words ? !node.textContent!.trim() || /^(script|style|template|noscript)$/i.test(element.tagName)
      : !/^(img|svg)$/i.test(element.tagName) || (element as HTMLImageElement).complete === false) continue;
    const box = element.getBoundingClientRect();
    if (box.width > 0 && box.height > 0 && box.top < view.innerHeight && box.bottom > 0 && box.left < view.innerWidth && box.right > 0
      && element.checkVisibility({ checkOpacity: true, visibilityProperty: true })) return true;
  }
  return false;
}

const textOf = (page: Document): string => page.querySelector("pre")?.textContent ?? page.body?.textContent ?? "";

/** The name of the file that Regular Staff does not serve, if that is what a page says. */
function missingFile(page: Document): string | null {
  return page.contentType === "application/json" ? unavailableFrameFile(page.URL, window.location.origin, page.contentType, textOf(page)) : null;
}

/** The first page of a frame whose document this window can read, or null while it is on its way. */
function arrivedPage(frame: HTMLIFrameElement): FramePage | null {
  const page = frame.contentDocument;
  const view = frame.contentWindow;
  if (!page || !view || page.URL === "about:blank") return null;
  const navigation = view.performance.getEntriesByType("navigation")[0] as
    (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
  // An HTML page shows from its first words or picture on. Any other page, and one that draws
  // nothing yet, waits until its text is in and its own scripts ran.
  if (page.readyState !== "complete" && !navigation?.domContentLoadedEventEnd) {
    return page.contentType === "text/html" && drawsSomething(page, view) ? { state: "ready" } : null;
  }
  const name = missingFile(page);
  if (name) return { state: "unavailable", name };
  if ((navigation?.responseStatus ?? 0) >= 400 && page.contentType === "text/plain") return { state: "failed", reason: textOf(page) };
  return { state: "ready" };
}

/** A style sheet on its way. The browser draws nothing before it, so the page waits too. */
function waitsForStyles(frame: HTMLIFrameElement): boolean {
  return [...frame.contentDocument!.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')]
    .some((link) => !link.sheet && !link.disabled && (!link.media || frame.contentWindow!.matchMedia(link.media).matches));
}

/** Whether an address of this window's own server gives a page that this window cannot read: one
 *  of another site, or the sealed page of an agent's HTML. */
async function givesClosedPage(address: string, signal: AbortSignal): Promise<boolean> {
  const answer = await fetch(address, { method: "HEAD", redirect: "manual", signal });
  return answer.type === "opaqueredirect" ||
    (answer.ok && Boolean(answer.headers.get("content-security-policy")?.startsWith("sandbox")));
}

/** Report the first page of a new frame once. Later pages in the same frame are the page's own
 *  moves: of those, only a link to a file that Regular Staff does not serve is reported, and the page
 *  after it. Returns the way to stop. */
export function watchFramePage(frame: HTMLIFrameElement, report: (page: FramePage) => void): () => void {
  let next = 0;
  /** A page of this window's own was in the frame. If it is closed later, it moved itself. */
  let came = false;
  const asking = new AbortController();
  let stopFollowing = () => {};
  function stop(): void {
    asking.abort();
    cancelAnimationFrame(next);
    frame.removeEventListener("load", loaded);
  }
  function settle(page: FramePage): void {
    stop();
    report(page);
    if (page.state === "failed") return;
    let missing = page.state === "unavailable" ? page.name : null;
    stopFollowing = watchFrameDocuments(frame, () => {
      const name = frame.contentDocument && missingFile(frame.contentDocument);
      if (name === missing) return;
      missing = name;
      report(name ? { state: "unavailable", name } : { state: "ready" });
    });
  }
  function look(): void {
    next = requestAnimationFrame(look);
    try {
      came ||= Boolean(frame.contentDocument && frame.contentDocument.URL !== "about:blank");
      const page = arrivedPage(frame);
      if (page && (page.state !== "ready" || !waitsForStyles(frame))) settle(page);
    } catch { /* A page of another site. Its load says when it is there. */ }
  }
  function loaded(): void {
    let readable = false;
    try {
      const page = arrivedPage(frame);
      if (page) return settle(page);
      readable = frame.contentDocument?.URL === "about:blank";
    } catch { /* closed to this window */ }
    // The blank page a frame starts with. The real one is still to come.
    if (readable) return;
    const address = new URL(frame.src, window.location.href);
    if (came || address.origin !== window.location.origin) return settle({ state: "ready" });
    // Closed to this window, so it is the browser's own error page, a sealed page, or a page of
    // another site that the address led to. Only the server knows which.
    const decide = (closed: boolean) => { if (!asking.signal.aborted) settle({ state: closed ? "ready" : "failed" }); };
    void givesClosedPage(address.href, asking.signal).then(decide, () => decide(false));
  }
  frame.addEventListener("load", loaded);
  look();
  return () => { stop(); stopFollowing(); };
}

/** Call `arrived` for the page in a frame now, for each later one as it starts, and again at
 *  its `load`, which comes only once all of it is in. Returns the way to stop. */
export function watchFrameDocuments(frame: HTMLIFrameElement, arrived: () => void): () => void {
  let current: Document | null = null;
  let next = 0;
  function take(): void {
    if (next) cancelAnimationFrame(next);
    next = 0;
    current = frame.contentDocument;
    arrived();
    // A page of another site is closed to this window. Its load says when the next one came.
    if (!current) return;
    if (current.URL === "about:blank") waitForNext();
    else frame.contentWindow?.addEventListener("pagehide", waitForNext);
  }
  function waitForNext(): void {
    if (!next) next = requestAnimationFrame(look);
  }
  function look(): void {
    next = 0;
    if (frame.contentDocument === current) waitForNext();
    else take();
  }
  frame.addEventListener("load", take);
  take();
  return () => {
    frame.removeEventListener("load", take);
    if (next) cancelAnimationFrame(next);
    // The frame can be on a page of another site, which refuses the call.
    try { frame.contentWindow?.removeEventListener("pagehide", waitForNext); } catch { /* its listeners left with it */ }
  };
}
