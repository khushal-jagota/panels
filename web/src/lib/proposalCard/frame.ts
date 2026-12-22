/** The sealed page that holds HTML of an agent or an author. It has no login, no storage and no
 *  view of Panels. All that it says is a message, which the page reads with care. */
import baseCss from "./insideFrame.css?raw";
import script from "./insideFrame.js?raw";

export const FRAME_SEAL = "allow-scripts allow-forms";
export const FRAME_HEIGHT_LIMIT = 20_000;

const TOKENS = {
  strong: "--tone-strong", text: "--tone-primary", quiet: "--tone-tertiary", line: "--border-color",
  fill: "--surface-input-hover", page: "--page-card-fill", accent: "--tone-strong",
  good: "--accent-done", bad: "--accent-error",
  "series-1": "--chart-series-sky", "series-2": "--chart-series-orange",
  "series-3": "--chart-series-teal", "series-4": "--chart-series-violet",
} as const;

/** The colours of the page as a style rule. The names are the ones that the guide gives a writer. */
export function frameThemeCss(theme: "light" | "dark", root: Element = document.documentElement): string {
  const page = getComputedStyle(root);
  const colours = Object.entries(TOKENS).map(([name, token]) => `--${name}:${page.getPropertyValue(token).trim()};`);
  const knob = theme === "light" ? "#fff" : "var(--strong)";
  return `@layer panels{:root{color-scheme:${theme}!important;--panels-knob:${knob};${colours.join("")}}}`;
}

export function frameDocument(html: string, themeCss: string, holds: "part" | "design"): string {
  return `<!doctype html><html${holds === "design" ? " data-panels-design" : ""}><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<style id="panels-theme">${themeCss}</style><style>@layer panels{${baseCss}}</style><script>${script}</script>${html}`;
}

export type FrameMessage =
  | { kind: "start" }
  | { kind: "ready" }
  | { kind: "close" }
  | { kind: "height"; height: number };
/** What a frame said, or null for anything else. The writer of the HTML can send any message. */
export function readFrameMessage(data: unknown): FrameMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const { panels, height } = data as Record<string, unknown>;
  if (panels === "start" || panels === "ready" || panels === "close") return { kind: panels };
  if (panels === "height" && typeof height === "number" && height > 0)
    return { kind: "height", height: Math.min(Math.ceil(height), FRAME_HEIGHT_LIMIT) };
  return null;
}

/** What a press on a link in a frame opens. HTML can lead to other sites. A file of Panels opens
 *  only if the text of the proposal has the same link, because a file is not always sealed. */
export function frameLink(href: string, own: { origins: readonly string[]; links: ReadonlySet<string> }):
  { kind: "outside" | "file"; href: string } | null {
  if (own.links.has(href)) return { kind: "file", href };
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  if (!["http:", "https:"].includes(url.protocol) || own.origins.includes(url.origin)) return null;
  return { kind: "outside", href: url.href };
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
