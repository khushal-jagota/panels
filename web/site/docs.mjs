/**
 * Reads the pages of the docs from `docs/`. A page is a Markdown file with its short description on
 * top. `[[Review]]` links to a page by its name, and `[[Review|the cards]]` gives the link other words.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toHtml } from "hast-util-to-html";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { GROUPS } from "./docs/list.mjs";

const folder = resolve(dirname(fileURLToPath(import.meta.url)), "docs");
const LINK = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
export const slug = (/** @type {string} */ title) => title.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** @typedef {{ title: string, slug: string, group: string, description: string, html: string, text: string, links: string[] }} Page */
/** @param {(slug: string) => string} address where a link to a page goes */
export function docs(address) {
  /** @type {string[]} */
  const problems = [];
  const names = new Map(GROUPS.flatMap(({ title: group, pages }) => pages.map((title) => [title, { title, group, slug: slug(title) }])));
  const written = new Map();
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".md"))) {
    const page = [...names.values()].find((one) => `${one.slug}.md` === file);
    const found = /^---\ndescription: (.+)\n---\n([^]+)$/.exec(readFileSync(resolve(folder, file), "utf8"));
    if (!page) problems.push(`${file}: docs/list.mjs has no page with this name`);
    else if (!found) problems.push(`${file}: the first lines must be ---, description: one sentence, ---`);
    else written.set(page.title, { ...page, description: found[1], source: found[2].trim() });
  }

  const pages = [...names.keys()].filter((title) => written.has(title)).map((title) => {
    const { source, ...page } = written.get(title);
    /** @type {string[]} */
    const links = [];
    const tree = unified().use(remarkParse).use(remarkGfm).parse(source);
    visit(tree, "text", (node, index, parent) => {
      /** @type {import("mdast").PhrasingContent[]} */
      const parts = [];
      let end = 0;
      for (const match of node.value.matchAll(LINK)) {
        const [whole, name, words = name] = match, target = written.get(name);
        if (!names.has(name)) problems.push(`${page.slug}.md: [[${name}]] is not a page in docs/list.mjs`);
        const text = /** @type {const} */ ({ type: "text", value: words });
        parts.push({ type: "text", value: node.value.slice(end, match.index) }, target
          ? { type: "link", url: address(target.slug), title: target.description, children: [text] }
          : text);
        if (target) links.push(name);
        end = match.index + whole.length;
      }
      if (!end || !parent || index === undefined) return;
      parts.push({ type: "text", value: node.value.slice(end) });
      parent.children.splice(index, 1, .../** @type {any[]} */ (parts));
      return index + parts.length;
    });
    // A table reads `|` first, so a link with its own words arrives there in two halves.
    const html = toHtml(unified().use(remarkRehype).runSync(tree));
    if (html.includes("[[")) problems.push(`${page.slug}.md: a [[link]] is not complete. In a table, write \\| in it`);
    const text = source.replace(LINK, (_, name, words = name) => words);
    return /** @type {Page} */ ({ ...page, html, text, links: [...new Set(links)] });
  });
  if (problems.length) throw new Error(`The docs have mistakes:\n${problems.join("\n")}`);
  return pages;
}
