// @ts-expect-error -- the tests' type check has no Node types; vitest runs in Node.
import { readFileSync, readdirSync } from "node:fs";
import postcss, { type AtRule, type ChildNode, type Container, type Rule } from "postcss";
import { describe, expect, it } from "vitest";
import { HELD } from "../src/lib/keyPress";

// On desktop one rule in app.css ("The key") lights a thing under the pointer. A component that
// paints its own hover fill there would show two hovers at once, or a second design.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8") as string;
const files = (dir: string): string[] => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
  .flatMap((entry: { name: string; isDirectory(): boolean }) => entry.isDirectory() ? files(`${dir}${entry.name}/`) : [`${dir}${entry.name}`]);
const sources = files("../src/").filter((path) => /\.(svelte|css)$/.test(path));
const styles = (path: string) => path.endsWith(".svelte") ? [...read(path).matchAll(/<style>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join("\n") : read(path);
const app = postcss.parse(read("../../assets/app.css"));
const sheets: [string, postcss.Root][] = [["app.css", app], ...sources.map((path): [string, postcss.Root] => [path, postcss.parse(styles(path))])];
const DESKTOP = "(hover:hover) and (pointer:fine) and (min-width:721px)";
const PHONE = [`not all and ${DESKTOP}`, "(max-width:720px)", "(hover:hover) and (max-width:720px)"];

const media = (node: ChildNode): string[] => {
  const found: string[] = [];
  for (let up = node.parent as Container | undefined; up; up = up.parent as Container | undefined)
    if (up.type === "atrule" && (up as AtRule).name === "media") found.push((up as AtRule).params);
  return found;
};
const keys = app.nodes.find((node): node is AtRule => node.type === "atrule" && node.params === DESKTOP && node.toString().includes("#key"))!;
const inside = (node: ChildNode) => { for (let up: unknown = node; up; up = (up as ChildNode).parent) if (up === keys) return true; return false; };

/** These keep their own hover on desktop, each for a reason. */
const STAYS: Record<string, RegExp> = {
  "toggles and switches": /\.focus-switch|\.segmented-option|\.snapshot-legend|\.settings-switch/,
  "links in text": /\.markdown a:not|^a:hover$/,
  "text that a person edits in place": /input\.stage-name|\.question:hover|\.part-field:hover/,
  "tables and scrollbars": /tbody tr|::-webkit-scrollbar-thumb/,
  "a part of a card, which a person picks up": /\.paper :global\(\[data-path\]/,
  "a day in the small month, as in the approved calendar": /\.days button:hover span/,
  "an event in the calendar, in the color of its calendar": /^\.dot:hover$|^\.join:hover$/,
  "images and media": /\.file-preview-play/,
  "a mark, not a control": /\.cv-ask-key|\.rail-grip/,
  "a bright color of its own": /\.stage-review\b|\.stage-place|\.stage-sidebar-button|\.stage-reviewer|\.c2-rest-control|\[data-accept\]|\[data-review-mark-read\]|\.foot :global\(\.button|\.button--primary|\.cv-button--primary|\.cv-btn--primary|\.chat-send|\.chat-ask-send|^&\.main:hover$/,
  "a recap in its recessed box, in a preview": /\.popover-panel\) \.recap \.action/,
  "old rows that no screen draws": /\.scope-select|\.board-workspace|\.ticket-row|\.artifact-chip|\.artifact-strip-more/,
};
const isFill = (value: string) => !/^(none|transparent)$/.test(value) && value !== "var(--cv-ask-well)";

describe("the desktop key", () => {
  it("is the only gray hover fill on desktop", () => {
    const own: string[] = [];
    for (const [path, sheet] of sheets) sheet.walkRules((rule: Rule) => {
      if (inside(rule) || media(rule).some((params) => PHONE.includes(params))) return;
      if (!rule.nodes.some((node) => node.type === "decl" && /^background(-color|-image)?$/.test(node.prop) && isFill(node.value))) return;
      for (const selector of rule.selectors)
        if (selector.includes(":hover") && !Object.values(STAYS).some((stays) => stays.test(selector))) own.push(`${path}: ${selector}`);
    });
    expect(own).toEqual([]);
  });

  it("leaves a row alone because its content is open", () => {
    const lit: string[] = [];
    app.walkRules((rule: Rule) => {
      if (!inside(rule) && rule.selector.includes(".disclosure-row") && rule.nodes.some((node) => node.type === "decl" && node.prop.startsWith("background")))
        lit.push(`${media(rule).join(" / ")} ${rule.selector}`);
    });
    expect(lit).toEqual([`${PHONE[0]} / (hover: hover) :root .disclosure-row:hover`]);

    // The classes that name such a row in its own component's styles.
    const rowClasses = new Set(["disclosure-row"]);
    for (const path of sources.filter((path) => path.endsWith(".svelte")))
      for (const [, names] of read(path).matchAll(/class="([^"{]*\bdisclosure-row\b[^"{]*)"/g))
        for (const name of names.split(/\s+/)) rowClasses.add(name);
    expect([...rowClasses]).toEqual(expect.arrayContaining(["page-line", "cv-item-row", "card-line", "step-title", "group-toggle", "checklist-header"]));
    const open = /\.(open|is-open|expanded)\b|\[aria-expanded=["']?true["']?\]|\[open\]/;
    const namesRow = (selector: string) => [...(selector.split(/[\s>+~]+/).at(-1) ?? "").matchAll(/\.([\w-]+)/g)].some(([, name]) => rowClasses.has(name));
    const resting: string[] = [];
    for (const [path, sheet] of sheets) sheet.walkRules((rule: Rule) => {
      if (!rule.nodes.some((node) => node.type === "decl" && /^(background(-color|-image)?|color)$/.test(node.prop))) return;
      for (const selector of rule.selectors)
        if (open.test(selector) && namesRow(selector) && !/:hover|:focus-visible/.test(selector)) resting.push(`${path}: ${selector}`);
    });
    expect(resting).toEqual([]);
  });

  it("holds the same things down for a press as for a hover", () => {
    const scope = keys.nodes!.find((node): node is Rule => node.type === "rule" && node.selector.includes('[data-key="down"], :not('))!;
    expect(scope.selector).toBe(`:where([data-key="down"], :not(:disabled, [aria-disabled="true"], ${HELD}))`);
  });
});
