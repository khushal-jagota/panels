import { LEAVE_MS } from "./linkPreview/config";
import { lineAt } from "./linkPreview/place";

export type HoveredLink = {
  url: URL;
  anchor: HTMLAnchorElement | HTMLAreaElement;
  line: () => DOMRect;
};

let current = $state.raw<HoveredLink | null>(null);
export const linkHover = { get link(): HoveredLink | null { return current; } };

let onPreview = false;
let leaving: ReturnType<typeof setTimeout> | undefined;
let dismissed: Element | null = null;

function show(link: HoveredLink | null): void {
  clearTimeout(leaving);
  leaving = undefined;
  current = link;
}

export function leaveLink(): void {
  // On the preview, or just after it left the link, the pointer sends no other pointerout to clear this.
  dismissed = onPreview || leaving ? null : current?.anchor ?? dismissed;
  onPreview = false;
  show(null);
}

let pageSlides = false;
/** A page that slides under a still pointer brings its links past it. */
export function pauseLinkHover(slides: boolean): void {
  if (slides) leaveLink();
  pageSlides = slides;
}

function leaveSoon(): void {
  clearTimeout(leaving);
  leaving = setTimeout(() => show(null), LEAVE_MS);
}

// On its way here, the pointer can have crossed another link.
export function enterLinkPreview(link: HoveredLink): void {
  onPreview = true;
  show(link);
}
export function leaveLinkPreview(): void {
  onPreview = false;
  leaveSoon();
}

export function linkHoverAvailable(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

export type LinkHoverScope = "every" | "written";

export function watchLinkHover(inside: Window, scope: LinkHoverScope, offset: () => { left: number; top: number } = () => ({ left: 0, top: 0 })): () => void {
  let x = 0;
  let y = 0;
  function at(event: PointerEvent): void { x = event.clientX; y = event.clientY; }
  function over(event: PointerEvent): void {
    if (pageSlides || event.pointerType !== "mouse" || event.buttons !== 0) return;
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
  function pagePress(): void { if (!onPreview) leaveLink(); }
  // A press in the preview takes the focus from the frame that holds the link.
  function blurred(): void { if (!onPreview || !document.hasFocus()) leaveLink(); }
  const events: Array<[string, EventListener, boolean]> = [
    ["pointerover", over as EventListener, false],
    ["pointerout", out as EventListener, false],
    ["pointermove", move as EventListener, false],
    ["pointerdown", pagePress, false],
    ["keydown", leaveLink, false],
    ["blur", blurred, false],
    ["hashchange", leaveLink, false],
    // Scroll does not bubble.
    ["scroll", pagePress, true]
  ];
  for (const [name, listener, capture] of events) inside.addEventListener(name, listener, capture);
  return () => {
    for (const [name, listener, capture] of events) inside.removeEventListener(name, listener, capture);
  };
}

export function getsLinkHover(anchor: Pick<Element, "closest" | "hasAttribute">, scope: LinkHoverScope): boolean {
  if (anchor.closest("[data-link-hover]") !== null) return false;
  if (scope === "every") return true;
  return anchor.hasAttribute("data-link-hover-on") || anchor.closest(".markdown") !== null;
}

export function linkUnder(target: EventTarget | null): HTMLAnchorElement | HTMLAreaElement | null {
  const element = target as Element | null;
  return (element?.closest?.("a[href], area[href]") as HTMLAnchorElement | HTMLAreaElement | null) ?? null;
}

export function pressLink(anchor: HTMLElement, { metaKey, ctrlKey, shiftKey, altKey }: MouseEvent): void {
  anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, metaKey, ctrlKey, shiftKey, altKey }));
}
