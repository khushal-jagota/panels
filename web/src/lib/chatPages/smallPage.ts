/** Finds the HTML of a message that is small enough to stand in the bubble, before it shows. A frame
 *  that runs no script and loads nothing gives the size, because the live frame says it too late. */
import { frameFont, frameThemeCss, isWholePage, SMALL_PAGE_CSS } from "../proposalCard/frame";
import { keepHeight, lastHeight } from "../proposalCard/htmlHeights";
import baseCss from "../proposalCard/insideFrame.css?raw";
import partsCss from "../proposalCard/frameParts.css?raw";
import foldCss from "../proposalCard/fold.css?raw";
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
    page.write(`<!doctype html><html data-regular-staff-parts><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
      `<style id="theme"></style><style>@layer regular-staff{${baseCss + foldCss + partsCss}}</style><body></body>`);
    page.close();
    if (font) page.fonts.add(font);
  }
  return frame.contentDocument!;
}

function measured<Result>(html: string, width: number, read: (page: Document, view: Window) => Result, small = true): Result {
  const page = measuringPage();
  frame!.style.width = `${width}px`;
  page.getElementById("theme")!.textContent = frameThemeCss(appearance.theme) + (small ? SMALL_PAGE_CSS : "");
  const written = new DOMParser().parseFromString(html, "text/html");
  for (const one of written.querySelectorAll("*")) for (const { name } of [...one.attributes]) if (name.startsWith("on")) one.removeAttribute(name);
  for (const one of written.scripts) one.type = "text/plain";
  page.body.replaceChildren(...written.head.querySelectorAll("style,script"), ...written.body.childNodes);
  try { return read(page, frame!.contentWindow!); } finally { page.body.replaceChildren(); }
}

/** The height at this width. Undefined for a page with its own document, and for one that gets its size later. */
export const pageHeight = (html: string, width: number, small: boolean): number | undefined =>
  isWholePage(html) ? undefined : measured(html, width, ({ body }) => {
    if (!small && isLater(body)) return undefined;
    return Math.ceil(body.getBoundingClientRect().height) || undefined;
  }, small);
const isLater = (body: HTMLElement): boolean => body.querySelector(LARGER) !== null
  || (body.querySelector("script") !== null && [...body.querySelectorAll(TO_FILL)].some((one) => !one.textContent!.trim()));

// A form that wraps on a phone can fit on a wider screen.
const grew = (html: string, room: number): string => `${pageName(html)}:grew:${room}`;
/** A script made this HTML large. This device then knows it at the next opening. */
export const rememberLarge = (html: string, room: number, height: number): void => keepHeight(grew(html, room), height);

/** The width that small HTML needs in a bubble with this room, or null for HTML that keeps its own space. */
export function smallPageWidth(html: string, room: number): number | null {
  if (isWholePage(html) || lastHeight(grew(html, room)) !== null) return null;
  return measured(html, room, (page, view) => {
    const { body } = page;
    if (isLater(body)) return null;
    const { height } = body.getBoundingClientRect();
    if (!height || height > SMALL_PAGE_HEIGHT || page.documentElement.scrollWidth > room) return null;
    for (const one of body.querySelectorAll<HTMLElement>(`:not(${CONTROLS},script,style)`)) {
      const { backgroundColor, backgroundImage } = view.getComputedStyle(one);
      if (backgroundImage === "none" && /^(?:transparent|rgba\(.*, 0\))$/.test(backgroundColor)) continue;
      // A mark behind some words is no look of its own.
      const box = one.getBoundingClientRect();
      if (box.width >= room * 0.9 && box.height >= height / 2) return null;
    }
    body.style.width = "max-content";
    const own = Math.ceil(body.getBoundingClientRect().width);
    body.style.width = "";
    return Math.min(room, body.querySelector("input,select,textarea,table") ? Math.max(own, FIELDS_WIDTH) : own);
  });
}
