/** Writes the timings into assets/tokens.css, between its timings markers.
 *  Run from the checkout root: node web/scripts/write-timing-tokens.ts */
import { readFileSync, writeFileSync } from "node:fs";
import { timingTokens } from "../src/lib/motion/timings.ts";

export const TOKENS_PATH = new URL("../../assets/tokens.css", import.meta.url);
export const BEGIN = "  /* timings: begin (written by web/scripts/write-timing-tokens.ts) */";
export const END = "  /* timings: end */";

export function withTimingTokens(css: string): string {
  const start = css.indexOf(BEGIN);
  const end = css.indexOf(END);
  if (start < 0 || end < start) throw new Error("assets/tokens.css has no timings markers");
  return `${css.slice(0, start)}${BEGIN}\n${timingTokens()}\n${css.slice(end)}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  writeFileSync(TOKENS_PATH, withTimingTokens(readFileSync(TOKENS_PATH, "utf8")));
}
