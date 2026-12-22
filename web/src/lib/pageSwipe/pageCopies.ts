import type { ConversationState } from "../conversation/conversationState";
import { COPIES_KEPT } from "./config";

/** A still copy of a page as the reader left it, for the swipe to show before the live page is
 *  there. It holds only what was on screen: a long conversation has thousands of elements, and
 *  a copy of them all takes long enough to feel. */
export type PageCopy = {
  node: HTMLElement;
  /** Puts the copy's own scroll areas where they were. Only a copy in the document can scroll. */
  placeScrolls: () => void;
  /** Where the live page goes back to. */
  pageScroll: number;
  conversation: ConversationState | null;
};

export const PAGE_SCROLL = "[data-page-scroll]";
const DOCK = "[data-conversation-dock-state]";

/** The page's conversation, open or at rest, or null for a page without one. */
function conversationOf(page: HTMLElement): ConversationState | null {
  const state = page.querySelector(DOCK)?.getAttribute("data-conversation-dock-state");
  return state === "opened" || state === "rest" ? state : null;
}

/** An element out of sight keeps its exact box and loses its content. Whole pixels would add up
 *  over many paragraphs, and the page would step as it takes its copy's place. Inline text and table parts
 *  stay whole, because their neighbours on screen take their places from them. */
function emptied(element: HTMLElement, box: DOMRect): HTMLElement | null {
  if (box.height === 0 || /^(inline|contents|none|table-)/.test(getComputedStyle(element).display)) return null;
  const copy = element.cloneNode(false) as HTMLElement;
  Object.assign(copy.style, { boxSizing: "border-box", flex: "none", minHeight: "0",
    width: `${box.width}px`, height: `${box.height}px` });
  return copy;
}

/** A picture on a canvas, or a video's frame, does not come along with its element. */
function painted(source: HTMLCanvasElement | HTMLVideoElement): HTMLCanvasElement {
  let copy: HTMLCanvasElement;
  if (source instanceof HTMLCanvasElement) copy = source.cloneNode(false) as HTMLCanvasElement;
  else {
    copy = document.createElement("canvas");
    copy.className = source.className;
    copy.style.cssText = source.style.cssText;
    copy.width = source.clientWidth;
    copy.height = source.clientHeight;
  }
  if (copy.width && copy.height) copy.getContext("2d")?.drawImage(source, 0, 0, copy.width, copy.height);
  return copy;
}

/** Null for a page that a copy cannot show as it will be on return: a file in a frame cannot be
 *  copied, and Review always opens on its summary. */
export function copyPage(page: HTMLElement): PageCopy | null {
  if (page.querySelector("iframe, [data-screen='review']")) return null;
  const pane = page.getBoundingClientRect();
  const scrolled: [copy: Element, top: number, left: number][] = [];

  function copyOf(source: Node): Node {
    if (!(source instanceof Element)) return source.cloneNode(false);
    if (source instanceof HTMLElement && source !== page) {
      const box = source.getBoundingClientRect();
      const empty = box.bottom < pane.top || box.top > pane.bottom ? emptied(source, box) : null;
      if (empty) return empty;
    }
    if (source instanceof HTMLCanvasElement || source instanceof HTMLVideoElement) return painted(source);
    const copy = source.cloneNode(false) as Element;
    // A copied radio button must not take the live one's choice, and a copied field not its focus.
    copy.removeAttribute("name");
    copy.removeAttribute("autofocus");
    for (const child of source.childNodes) copy.append(copyOf(child));
    if (source.scrollTop || source.scrollLeft) scrolled.push([copy, source.scrollTop, source.scrollLeft]);
    return copy;
  }

  const node = copyOf(page) as HTMLElement;
  node.removeAttribute("style");
  node.setAttribute("data-page-copy", "");
  node.setAttribute("aria-hidden", "true");
  node.inert = true;
  return {
    node,
    placeScrolls: () => { for (const [copy, top, left] of scrolled) copy.scrollTo({ top, left, behavior: "instant" }); },
    pageScroll: page.querySelector(PAGE_SCROLL)?.scrollTop ?? 0,
    conversation: conversationOf(page),
  };
}

/** The last pages' copies, by the key of their place in the window's history. */
export function createPageCopies() {
  const copies = new Map<string, PageCopy>();
  return {
    get: (key: string): PageCopy | undefined => copies.get(key),
    keep(key: string, copy: PageCopy | null): void {
      copies.delete(key);
      if (copy) copies.set(key, copy);
      if (copies.size > COPIES_KEPT) copies.delete(copies.keys().next().value!);
    },
  };
}

let returning: ConversationState | null = null;

/** The state that a swipe brings its page's conversation back to, or null after any other
 *  arrival. A page reads it once, as it starts. */
export function returningConversationState(): ConversationState | null {
  return returning;
}

export function setReturningConversation(state: ConversationState | null): void {
  returning = state;
}
