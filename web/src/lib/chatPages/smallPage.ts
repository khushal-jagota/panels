/** Finds the HTML of a message that is small enough to stand in the bubble, before it shows. A frame
 *  that runs no script and loads nothing gives the size, because the live frame says it too late. */
import { frameFont, frameStart, frameThemeCss, isWholePage, SMALL_PAGE_CSS } from "../proposalCard/frame";
import { keepHeight, lastHeight } from "../proposalCard/htmlHeights";
import { appearance } from "../appearance.svelte";
import { pageName } from "./chatPage";

export const SMALL_PAGE_HEIGHT = 480;
/** Fields and tables take the width that they get, so their own width says little. */
const FIELDS_WIDTH = 240;
/** What a person can want to see larger, and what has no size before it loads. */
const LARGER = "img,picture,video,canvas,iframe,object,embed";
const CONTROLS = "button,input,select,textarea,progress,meter,option";
/** A script fills it later, so its size is not known. */
const TO_FILL = ":is(div,section,article,main,figure,ul,ol,table,tbody,svg,pre,p):not(:has(*))";

/** The app loads this module at its start, so the font is there before the first chat opens. */
let font: FontFace | null = null;
if (typeof FontFace !== "undefined") void frameFont().then(async (bytes) => {
  if (!bytes) return;
  font = await new FontFace("Inter", bytes, { weight: "100 900" }).load();
  frame?.contentDocument?.fonts.add(font);
}).catch(() => { /* The next font of the list gives nearly the same size. */ });

let frame: HTMLIFrameElement | null = null;
function measuringPage(): Document {
  if (!frame?.contentDocument?.body) {
    frame?.remove();
    frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-same-origin");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:fixed;left:0;top:0;height:120px;border:0;visibility:hidden;pointer-events:none";
    document.body.append(frame);
    const page = frame.contentDocument!;
    page.open();
    page.write(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><body></body>`);
    page.close();
    if (font) page.fonts.add(font);
  }
  return frame.contentDocument!;
}

function measured<Result>(html: string, width: number, read: (page: Document, view: Window) => Result, small = true): Result {
  const page = measuringPage();
  frame!.style.width = `${width}px`;
  const whole = isWholePage(html);
  const theme = frameThemeCss(appearance.theme, whole) + (small ? SMALL_PAGE_CSS : "");
  const { styles } = frameStart(theme, whole ? "page" : "part");
  const written = new DOMParser().parseFromString(html, "text/html");
  for (const one of written.querySelectorAll("*")) for (const { name } of [...one.attributes]) if (name.startsWith("on")) one.removeAttribute(name);
  for (const one of written.scripts) one.type = "text/plain";
  // Keep the measuring frame's sandbox and policy. Only the writer's styles and body affect layout.
  const root = page.documentElement;
  const head = page.createElement("head");
  head.innerHTML = styles;
  head.append(...written.head.querySelectorAll("style,script"));
  if (whole) for (const attr of [...written.documentElement.attributes]) root.setAttributeNode(page.importNode(attr, true));
  root.setAttribute(whole ? "data-regular-staff-page" : "data-regular-staff-parts", "");
  root.replaceChildren(head, written.body);
  try { return read(page, frame!.contentWindow!); } finally {
    for (const attr of [...root.attributes]) root.removeAttributeNode(attr);
    root.replaceChildren(page.createElement("head"), page.createElement("body"));
  }
}

// Match the running frame, including a whole document's body margins.
function contentHeight(body: HTMLElement, view: Window): number {
  const style = view.getComputedStyle(body);
  const margins = body.ownerDocument.documentElement.hasAttribute("data-regular-staff-page")
    ? parseFloat(style.marginTop) + parseFloat(style.marginBottom) : 0;
  return Math.ceil(Math.max(body.getBoundingClientRect().height, body.scrollHeight) + margins);
}

export const pageHeight = (html: string, width: number, small: boolean): number | undefined =>
  measured(html, width, ({ body }, view) => {
    if (!small && isLater(body)) return undefined;
    return contentHeight(body, view) || undefined;
  }, small);
function isLater(body: HTMLElement): boolean {
  if (body.querySelector(LARGER)) return true;
  if (!body.querySelector("script")) return false;
  // A working form can have an empty summary until the first answer.
  if ([...body.querySelectorAll("form :is(button,input,select,textarea)")].some(field => field.getClientRects().length)) return false;
  return [...body.querySelectorAll(TO_FILL)].some(one => !one.textContent!.trim());
}

// A form that wraps on a phone can fit on a wider screen.
const grew = (html: string, room: number): string => `${pageName(html)}:grew:${room}`;
/** A script made this HTML large. This device then knows it at the next opening. */
export const rememberLarge = (html: string, room: number, height: number): void => keepHeight(grew(html, room), height);

/** The width that small HTML needs in a bubble with this room, or null for HTML that keeps its own space. */
export function smallPageWidth(html: string, room: number): number | null {
  if (lastHeight(grew(html, room)) !== null) return null;
  return measured(html, room, (page, view) => {
    const { body } = page;
    if (isLater(body)) return null;
    const height = contentHeight(body, view);
    if (!height || height > SMALL_PAGE_HEIGHT || page.documentElement.scrollWidth > room) return null;
    for (const one of page.querySelectorAll<HTMLElement>(`:not(head,head *,${CONTROLS},script,style)`)) {
      const { backgroundColor, backgroundImage } = view.getComputedStyle(one);
      if (backgroundImage === "none" && /^(?:transparent|rgba\(.*, 0\))$/.test(backgroundColor)) continue;
      // A plain sheet behind a form does not need a separate viewer.
      if ((one === body || one === page.documentElement) && backgroundImage === "none" && body.querySelector("form")) continue;
      // A mark behind some words is no look of its own.
      const box = one.getBoundingClientRect();
      if (box.width >= room * 0.9 && box.height >= height / 2) return null;
    }
    if (isWholePage(html)) return room;
    body.style.width = "max-content";
    const own = Math.ceil(body.getBoundingClientRect().width);
    body.style.width = "";
    return Math.min(room, body.querySelector("input,select,textarea,table") ? Math.max(own, FIELDS_WIDTH) : own);
  });
}
