import { PRIVATE_PLACES } from "../privatePlaces";
import { pictureOf } from "./framePictures";

/** A still copy of a page as the reader left it, for the swipe to show before the live page is
 *  there. It holds only what was on screen: a long conversation has thousands of elements, and
 *  a copy of them all takes long enough to feel. */
export type PageCopy = {
  node: HTMLElement;
  /** Puts the copy's own scroll areas where they were. Only a copy in the document can scroll. */
  placeScrolls: () => void;
};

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

/** An empty page, for a page that was never here or that no copy can hold. */
export function emptyPage(page: HTMLElement): PageCopy {
  const node = page.cloneNode(false) as HTMLElement;
  stands(node);
  return { node, placeScrolls: () => {} };
}

function stands(node: HTMLElement): void {
  node.removeAttribute("style");
  node.setAttribute("data-page-copy", "");
  node.setAttribute("aria-hidden", "true");
  node.inert = true;
}

/** Elements whose on-screen subtrees can be cloned whole in one native call when they contain no
 *  special nodes or scroll offsets. Layout containers stay on the recursive path so inner scrollers
 *  and off-screen descendants are always handled. */
const CLONE_WHOLE_TAGS = new Set([
  "P", "SPAN", "A", "CODE", "STRONG", "EM", "B", "I", "U", "S", "SMALL", "MARK",
  "SUB", "SUP", "KBD", "SAMP", "VAR", "ABBR", "CITE", "Q", "TIME", "LABEL",
  "BUTTON", "SUMMARY", "H1", "H2", "H3", "H4", "H5", "H6",
  "LI", "TR", "TD", "TH", "DT", "DD", "BLOCKQUOTE", "CAPTION", "FIGCAPTION",
  "IMG", "PICTURE", "BR", "HR",
]);

function shallowClone(source: HTMLElement): HTMLElement {
  const copy = source.cloneNode(false) as HTMLElement;
  copy.removeAttribute("name");
  copy.removeAttribute("autofocus");
  return copy;
}

/** Null for a page with a secret: a copied field keeps what was typed in it, so the secret would stay
 *  in memory and show again. */
export function copyPage(page: HTMLElement, fileIsEmpty = false): PageCopy | null {
  if (page.querySelector(PRIVATE_PLACES)) return null;
  const pane = page.getBoundingClientRect();
  const scrolled: [copy: Element, top: number, left: number][] = [];

  // HTML from a chat or a card that is open in the viewer stays in its place in the document, and is only fixed
  // over the viewer. The copy has it in the viewer, because nothing around its place is on screen.
  const slot = page.querySelector(".live-page-slot"), large = slot && page.querySelector("[data-in-viewer]");
  let inSlot = false;

  // Ancestors of any node that needs custom handling cannot take the whole-subtree cloneNode(true) fast path.
  const special = new Set<Node>();
  const markSpecial = (node: Node | null) => {
    for (let cur: Node | null = node; cur && cur !== page; cur = cur.parentNode) {
      if (special.has(cur)) break;
      special.add(cur);
    }
  };
  const specialSelector = fileIsEmpty
    ? "iframe, canvas, video, [data-in-viewer], [data-artifact-file], [name], [autofocus], [hidden], pre"
    : "iframe, canvas, video, [data-in-viewer], [name], [autofocus], [hidden], pre";
  for (const el of page.querySelectorAll(specialSelector)) markSpecial(el);
  if (large) {
    markSpecial(slot);
    markSpecial(large);
  }

  function copyOf(source: Node): Node {
    if (!(source instanceof Element)) return source.cloneNode(false);
    if (source instanceof SVGElement && !special.has(source)) return source.cloneNode(true);
    if (source instanceof HTMLElement && source !== page) {
      if (source.hidden) return shallowClone(source);
      const box = source.getBoundingClientRect();
      if (
        box.width === 0 && box.height === 0
        && source.getClientRects().length === 0
        && source !== slot && source !== large
        && getComputedStyle(source).display !== "contents"
      ) {
        return shallowClone(source);
      }
      const empty = box.bottom < pane.top || box.top > pane.bottom ? emptied(source, box) : null;
      if (empty) return empty;
      if (
        box.height > 0 && box.top >= pane.top && box.bottom <= pane.bottom
        && !special.has(source)
        && CLONE_WHOLE_TAGS.has(source.tagName)
        && !source.scrollTop && !source.scrollLeft
        && source.scrollHeight <= source.clientHeight && source.scrollWidth <= source.clientWidth
      ) {
        return source.cloneNode(true);
      }
    }
    if (source === large && !inSlot) return document.createElement("div");
    if (fileIsEmpty && source instanceof HTMLElement && source.hasAttribute("data-artifact-file")) return document.createElement("div");
    if (source instanceof HTMLIFrameElement) return pictureOf(source);
    if (source instanceof HTMLCanvasElement || source instanceof HTMLVideoElement) return painted(source);
    const copy = source.cloneNode(false) as Element;
    // A copied radio button must not take the live one's choice, and a copied field not its focus.
    copy.removeAttribute("name");
    copy.removeAttribute("autofocus");
    if (source === large) Object.assign((copy as HTMLElement).style, { position: "relative", left: "0", top: "0", width: "100%", height: "100%" });
    if (source === slot && large) {
      inSlot = true;
      copy.append(copyOf(large));
      inSlot = false;
    } else for (const child of source.childNodes) copy.append(copyOf(child));
    if (source.scrollTop || source.scrollLeft) scrolled.push([copy, source.scrollTop, source.scrollLeft]);
    return copy;
  }

  const node = copyOf(page) as HTMLElement;
  stands(node);
  return {
    node,
    placeScrolls: () => { for (const [copy, top, left] of scrolled) copy.scrollTo({ top, left, behavior: "instant" }); },
  };
}
