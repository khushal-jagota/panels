/** The sealed page that holds HTML of an agent or an author. It has no login, no storage and no
 *  view of Regular Staff. All that it says is a message, which the page reads with care. */
import type { FrameScroll } from "../pageMove/pageSwipe";
import { frameWord } from "./frameWords";
import { isAppProtocol } from "../../../../server/shared/appAddress";
import baseCss from "./insideFrame.css?raw";
import partsCss from "./frameParts.css?raw";
import foldCss from "./fold.css?raw";
import names from "./frameNames.json";
import script from "./insideFrame.js?raw";
import type { AnswerPress } from "../htmlAnswers";
import { appPageHash } from "../appPreview";
import answersScript from "../../../../assets/htmlAnswers.js?raw";
import staysStillScript from "../../../../assets/htmlStaysStill.js?raw";

export const FRAME_SEAL = "allow-scripts allow-forms";
/** HTML on a card loads only from https, and it sends no form. */
const FRAME_POLICY = "default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src https: wss: data: blob:; form-action 'none'";
export const FRAME_HEIGHT_LIMIT = 20_000;

/** The app tokens that the styles of the parts use. */
const PART_TOKENS = [...new Set([...(partsCss + foldCss).matchAll(/var\((--[\w-]+)/g)].map(([, token]) => token!))]
  .filter((token) => token !== "--at" && !(token.slice(2) in names));

/** The colours of the page as a style rule. The names are the ones that the guide gives a writer. */
export function frameThemeCss(theme: "light" | "dark", wholePage = false, root: Element = document.documentElement): string {
  const page = getComputedStyle(root);
  const given = [...Object.entries(names).map(([name, token]) => [`--${name}`, token] as const),
    ...(wholePage ? [] : PART_TOKENS.map((token) => [token, token] as const))];
  const colours = given.map(([name, token]) => `${name}:${page.getPropertyValue(token).trim()};`);
  const knob = theme === "light" ? "#fff" : "var(--strong)";
  return `@layer regular-staff{:root{${wholePage ? "" : `color-scheme:${theme}!important;`}--regular-staff-knob:${knob};${colours.join("")}}}`;
}

/** A page with its own document keeps the look that its writer saw when it opened alone. */
export const isWholePage = (html: string): boolean => /^\s*(?:<!--(?:(?!-->)[^])*-->\s*)*<(?:!doctype|html)\b/i.test(html);
/** The height of a whole page counts the margin of its last element. */
const WHOLE_PAGE_CSS = "body{display:flow-root}";

/** HTML in a bubble ends where its last element ends, and the bubble has the space around it. */
const LAST = ":nth-last-child(1 of :not(script,style))";
export const SMALL_PAGE_CSS = `@layer regular-staff{body>${LAST},body>${LAST}>${LAST}{margin-bottom:0}}`;

/** What stands before the HTML of the writer. */
export const frameStart = (themeCss: string, holds: "part" | "design" | "page"): { attributes: string; styles: string } => ({
  attributes: (holds === "part" ? "" : ` data-regular-staff-${holds}`) + (holds === "page" ? "" : " data-regular-staff-parts"),
  styles: `<style id="regular-staff-theme">${themeCss}</style><style>@layer regular-staff{${holds === "page" ? WHOLE_PAGE_CSS : baseCss + foldCss + partsCss}}</style>`,
});

export function frameDocument(html: string, themeCss: string, holds: "part" | "design" | "page", films: string[] = []): string {
  const pictures = films.filter(url => url.includes("/page-pictures/"));
  const videos = films.filter(url => url.includes("/page-films/"));
  const media = (videos.length ? "; media-src https: blob: data: " + videos.join(" ") : "") +
    (pictures.length ? "; img-src https: blob: data: " + pictures.join(" ") : "");
  const { attributes, styles } = frameStart(themeCss, holds);
  return `<!doctype html><html${attributes}><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}${media}"><meta name="viewport" content="width=device-width">` +
    `${styles}<script>${script}\n${staysStillScript}\n${answersScript}</script>${html}`;
}

export type FrameMessage =
  | { kind: "start" }
  | { kind: "ready" }
  | { kind: "height"; height: number }
  | { kind: "field"; end: number };
/** What a frame said, or null for anything else. The writer of the HTML can send any message. */
export function readFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const about = frameWord(data), { height, end } = data as Record<string, unknown>;
  if (about === "start" || about === "ready") return { kind: about };
  if (about === "height" && typeof height === "number" && height > 0)
    return { kind: "height", height: Math.min(Math.ceil(height), FRAME_HEIGHT_LIMIT) };
  if (about === "field" && typeof end === "number" && end >= 0) return { kind: "field", end };
  return null;
}

/** What the page hears when a person presses in a frame. Only our own script in the frame says it. */
export type FramePress = {
  /** The person pressed Escape. Then nothing else is here. */
  close?: true;
  /** Two fingers scroll in the HTML. Then nothing else is here. */
  scroll?: FrameScroll;
  /** ⌘ or Ctrl went down or up. Then nothing else is here. */
  hold?: { key: "Meta" | "Control"; type: "keydown" | "keyup" };
  /** A key that the card had no use for. Then nothing else is here. */
  key?: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; repeat: boolean };
  /** How long ago the press was, in milliseconds. */
  age: number;
  /** The link under the press. `direct` then says that a pointer went down and up on that link. */
  href?: string;
  /** In a design: the picture of the card under the press. */
  picture?: number;
  /** A pointer went down and up on this button of a question. */
  answer?: AnswerPress;
  review?: true;
} & Partial<FrameAct>;

/** A press on a button that names an action, `<button data-regular-staff="name">`. The HTML wrote all but
 *  `direct`, so the page finds the name in its own saved actions and checks the words. */
export type FrameAct = {
  /** The name in `data-regular-staff`. */
  act: string;
  /** The `value` of the button. */
  value: string;
  /** The words that the button shows. */
  words: string;
  /** True only if a pointer went down and up on this button. Enter, Space and a label can come from
   *  a focus that the HTML moved, so an action that creates or sends something asks first. */
  direct: boolean;
  /** The page of an agent that asks first. The page around the frame says it. */
  closed?: boolean;
  /** The place of the button in the frame. */
  at: { left: number; top: number; width: number; height: number };
};

const plainWords = (text: string) => text.replace(/…|\.{3}/g, "").replace(/\s+/g, " ").trim().toLowerCase();
/** The saved action that a press names, if its button shows the saved words. */
export function pressedAction<Action extends { name: string; label: string }>(saved: readonly Action[], press: FrameAct): Action | null {
  const action = saved.find((one) => one.name === press.act);
  return action && plainWords(press.words).includes(plainWords(action.label)) ? action : null;
}

/** Resolve against the home, including when the app window has its own Mac address. */
export function frameLink(href: string, home: string, page: Pick<Location, "protocol" | "host"> = location) {
  let url: URL;
  try { url = new URL(href, home); } catch { return null; }
  if (isAppProtocol(url.protocol) && url.protocol === page.protocol && url.host === page.host)
    url = new URL(home + url.pathname + url.search + url.hash);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const hash = appPageHash(url, page, home);
  if (hash !== null) return { kind: "page", href: hash || "#/" } as const;
  if (url.origin === home && url.pathname.startsWith("/files/"))
    return { kind: "file", href: url.pathname + url.search + url.hash } as const;
  return { kind: "outside", href: url.href } as const;
}

let interFont: Promise<ArrayBuffer | null> | null = null;
/** Macs and iPhones have the font of the page. Elsewhere it is Inter, which a sealed page cannot
 *  load, so it gets the bytes. */
export function frameFont(): Promise<ArrayBuffer | null> {
  if (/Mac|iPhone|iPad/.test(navigator.platform)) return Promise.resolve(null);
  return (interFont ??= fetch("/assets/fonts/InterVariable.woff2")
    .then((answer) => (answer.ok ? answer.arrayBuffer() : null))
    .catch(() => null));
}
