/** When the page in a frame can be shown, or why it cannot. The browser's own `load` waits for
 *  every picture and font, and says nothing about a page that never came. */
import { unavailableFrameFile } from "./fileUnavailable";

export type FramePage =
  | { state: "ready" }
  /** Panels answered that it does not serve this file. */
  | { state: "unavailable"; name: string }
  /** No page came, or a preview answered with a line of text that says why. */
  | { state: "failed"; reason?: string };

/** The first page of a frame whose document this window can read, or null while it is on its way. */
function arrivedPage(frame: HTMLIFrameElement): FramePage | null {
  const page = frame.contentDocument;
  const view = frame.contentWindow;
  if (!page || !view || page.URL === "about:blank") return null;
  const navigation = view.performance.getEntriesByType("navigation")[0] as
    (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
  // The page's text is in and its own scripts ran.
  if (page.readyState !== "complete" && !navigation?.domContentLoadedEventEnd) return null;
  const text = () => page.querySelector("pre")?.textContent ?? page.body?.textContent ?? "";
  const name = unavailableFrameFile(page.URL, window.location.origin, page.contentType, text());
  if (name) return { state: "unavailable", name };
  if ((navigation?.responseStatus ?? 0) >= 400 && page.contentType === "text/plain") return { state: "failed", reason: text() };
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
 *  moves. Returns the way to stop. */
export function watchFramePage(frame: HTMLIFrameElement, report: (page: FramePage) => void): () => void {
  let next = 0;
  /** A page of this window's own was in the frame. If it is closed later, it moved itself. */
  let came = false;
  const asking = new AbortController();
  function stop(): void {
    asking.abort();
    cancelAnimationFrame(next);
    frame.removeEventListener("load", loaded);
  }
  function settle(page: FramePage): void {
    stop();
    report(page);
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
  return stop;
}
