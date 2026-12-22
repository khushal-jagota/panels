/** Which written link the pointer is on, for the one link preview of the window (LinkHover.svelte).
 *
 * On the Panels page these are the links in rendered Markdown and links that opt in with
 * `data-link-hover-on`. Panels' own controls that are built as links get no preview. Inside an
 * artifact, every link is written, so every link gets it.
 *
 * Some previews let the pointer in, because they hold buttons. The link then stays while the
 * pointer crosses the gap and while it is on the preview, also when the link is in a frame. */
import { LEAVE_MS } from "./linkPreview/config";
import { lineAt } from "./linkPreview/place";

export type HoveredLink = {
  url: URL;
  anchor: HTMLAnchorElement | HTMLAreaElement;
  /** The line of the link that is under the pointer, on the Panels page. */
  line: () => DOMRect;
};

/** The link under the pointer, or whose preview the pointer is on. */
let current = $state.raw<HoveredLink | null>(null);
export const linkHover = { get link(): HoveredLink | null { return current; } };

let onPreview = false;
let leaving: ReturnType<typeof setTimeout> | undefined;
/** A link whose preview a press, a key or a scroll closed. It stays closed until the pointer leaves. */
let dismissed: Element | null = null;

function show(link: HoveredLink | null): void {
  clearTimeout(leaving);
  leaving = undefined;
  current = link;
}

/** Close the preview now. */
export function leaveLink(): void {
  // From the preview itself, the pointer has left the link already.
  dismissed = onPreview ? null : current?.anchor ?? dismissed;
  onPreview = false;
  show(null);
}

function leaveSoon(): void {
  clearTimeout(leaving);
  leaving = setTimeout(() => show(null), LEAVE_MS);
}

/** The pointer or the focus came onto the preview of this link. On its way it can have crossed
 *  another link, on the next line of the text. */
export function enterLinkPreview(link: HoveredLink): void {
  onPreview = true;
  show(link);
}
export function leaveLinkPreview(): void {
  onPreview = false;
  leaveSoon();
}

/** Whether this screen has a pointer that hovers. A phone or a touch screen does not. */
export function linkHoverAvailable(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

/** Which links in a window get the preview: every link, as in an artifact, or only the
 *  written ones, as on the Panels page. */
export type LinkHoverScope = "every" | "written";

/** Report the links under the pointer in one window. `offset` places that window's content on the
 *  Panels page: nothing for the page itself, the frame's content box for an artifact. Returns the
 *  way to stop. */
export function watchLinkHover(inside: Window, scope: LinkHoverScope, offset: () => { left: number; top: number } = () => ({ left: 0, top: 0 })): () => void {
  // The last place of the pointer on a link, in this window.
  let x = 0;
  let y = 0;
  function at(event: PointerEvent): void { x = event.clientX; y = event.clientY; }
  function over(event: PointerEvent): void {
    // A held button selects text or drags.
    if (event.pointerType !== "mouse" || event.buttons !== 0) return;
    const anchor = linkUnder(event.target);
    if (!anchor || anchor === dismissed || !getsLinkHover(anchor, scope)) return;
    at(event);
    if (anchor === current?.anchor) return show(current);
    let url: URL;
    try { url = new URL(anchor.href); } catch { return; }
    show({
      url,
      anchor,
      line: () => {
        const box = lineAt([...anchor.getClientRects()], x, y) ?? anchor.getBoundingClientRect();
        const { left, top } = offset();
        return new DOMRect(box.left + left, box.top + top, box.width, box.height);
      }
    });
  }
  function out(event: PointerEvent): void {
    const anchor = linkUnder(event.target);
    if (!anchor || anchor.contains(event.relatedTarget as Node | null)) return;
    dismissed = null;
    if (anchor === current?.anchor) leaveSoon();
  }
  function move(event: PointerEvent): void {
    if (current && linkUnder(event.target) === current.anchor) at(event);
  }
  // A press on a button in the preview is not a press on the page, and it takes the focus from the
  // frame that holds the link.
  function pagePress(): void { if (!onPreview) leaveLink(); }
  function blurred(): void { if (!onPreview || !document.hasFocus()) leaveLink(); }
  const events: Array<[string, EventListener, boolean]> = [
    ["pointerover", over as EventListener, false],
    ["pointerout", out as EventListener, false],
    ["pointermove", move as EventListener, false],
    ["pointerdown", pagePress, false],
    ["keydown", leaveLink, false],
    ["blur", blurred, false],
    // Back, or another change of the page under a pointer that rests.
    ["hashchange", leaveLink, false],
    // Scroll does not bubble, so it is caught on the way down.
    ["scroll", pagePress, true]
  ];
  for (const [name, listener, capture] of events) inside.addEventListener(name, listener, capture);
  return () => {
    for (const [name, listener, capture] of events) inside.removeEventListener(name, listener, capture);
  };
}

/** Whether a link gets the preview. On the Panels page, a link gets it only inside rendered
 *  Markdown, whose root is `.markdown`, or when it opts in with `data-link-hover-on`. A link in a
 *  link's own preview gets none, because a new preview would take that one away. */
export function getsLinkHover(anchor: Pick<Element, "closest" | "hasAttribute">, scope: LinkHoverScope): boolean {
  if (anchor.closest("[data-link-hover]") !== null) return false;
  if (scope === "every") return true;
  return anchor.hasAttribute("data-link-hover-on") || anchor.closest(".markdown") !== null;
}

/** The link under a pointer event, or null. */
export function linkUnder(target: EventTarget | null): HTMLAnchorElement | HTMLAreaElement | null {
  const element = target as Element | null;
  return (element?.closest?.("a[href], area[href]") as HTMLAnchorElement | HTMLAreaElement | null) ?? null;
}

/** Open a link as a press on it does, with the same keys held. */
export function pressLink(anchor: HTMLElement, { metaKey, ctrlKey, shiftKey, altKey }: MouseEvent): void {
  anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, metaKey, ctrlKey, shiftKey, altKey }));
}
