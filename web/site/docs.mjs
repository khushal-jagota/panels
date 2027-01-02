/**
 * Reads the pages of the docs from `docs/`. A page is a Markdown file with its short description on
 * top. `[[Review]]` links to a page by its name, and `[[Review|the cards]]` gives the link other words.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toHtml } from "hast-util-to-html";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { GROUPS, HELD, MENU_TITLES } from "./docs/list.mjs";
import { with_services } from "./services.mjs";

const folder = resolve(dirname(fileURLToPath(import.meta.url)), "docs");
const pictures = resolve(folder, "../../../site/pictures/docs");
const LINK = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
// Keep published page and section links when the wording changes.
const publishedSlugs = new Map([
  ["Managers to hire", "packages"],
  ["Hire Coding", "add-coding"],
  ["You can start without hiring a ready Manager", "you-do-not-need-a-package"],
]);
export const slug = (/** @type {string} */ title) => publishedSlugs.get(title) ?? title.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** @typedef {{ title: string, slug: string, group: string, under?: string, menu: string, address: string, description: string, intro: string, sections: { id: string, title: string, html: string }[], text: string, links: string[] }} Page */
/** @param {import("hast").Nodes} node @returns {string} */
const words_in = (node) => "children" in node ? node.children.map(words_in).join("") : "value" in node ? node.value : "";
/** On a phone the cells stand under each other, so a wide table says the name of the column in each cell. */
/** @param {import("hast").Element} table */
function name_cells(table) {
  /** @type {import("hast").Element[]} */
  const rows = [];
  visit(table, "element", (node) => { if (node.tagName === "tr") rows.push(node); });
  const cells = rows.map((row) => /** @type {import("hast").Element[]} */ (row.children.filter((cell) => cell.type === "element")));
  const [head, ...body] = cells;
  if (head.length > 2) for (const row of body) row.forEach((cell, column) => {
    if (!column) return;
    cell.properties.dataColumn = words_in(head[column]);
    if (words_in(cell).length < 5) cell.properties.className = ["short"];
  });
  if (body.some(([first]) => words_in(first).length > 20)) table.properties.className = ["sentences"];
}
/** The size of a WebP file on the page, so the page keeps its place. The file has two pixels for each one, for sharp screens. */
function size(/** @type {Buffer} */ file) {
  const kind = file.toString("latin1", 12, 16);
  if (kind === "VP8X") return { width: (file.readUIntLE(24, 3) + 1) / 2, height: (file.readUIntLE(27, 3) + 1) / 2 };
  if (kind === "VP8 ") return { width: (file.readUInt16LE(26) & 0x3fff) / 2, height: (file.readUInt16LE(28) & 0x3fff) / 2 };
  throw new Error("it is not a lossy WebP file");
}
/** `![What it shows](focus "Focus")` is `focus-light.webp` and `focus-dark.webp`, with "Focus" below. If `focus-light-still.webp`
 * is there too, the picture moves, and a reader who turned motion off gets the still one. */
function picture(/** @type {import("hast").Element} */ image) {
  const { src: name, alt, title } = /** @type {Record<string, string>} */ (image.properties);
  if (!alt) throw new Error("it has no text for a person who cannot see it");
  /** @type {import("hast").Element[]} */
  const looks = ["light", "dark"].map((look) => {
    const src = (/** @type {string} */ end) => `../pictures/docs/${name}-${look}${end}.webp`;
    const img = /** @type {import("hast").Element} */ ({ type: "element", tagName: "img", properties: { src: src(""), alt, ...size(readFileSync(resolve(pictures, `${name}-${look}.webp`))), loading: "lazy", decoding: "async" }, children: [] });
    const still = existsSync(resolve(pictures, `${name}-${look}-still.webp`))
      ? [/** @type {import("hast").Element} */ ({ type: "element", tagName: "source", properties: { media: "(prefers-reduced-motion:reduce)", srcSet: src("-still") }, children: [] })] : [];
    return { type: "element", tagName: "picture", properties: { className: [look] }, children: [...still, img] };
  });
  return /** @type {import("hast").Element} */ ({ type: "element", tagName: "figure", properties: {}, children: [...looks,
    ...(title ? [/** @type {import("hast").Element} */ ({ type: "element", tagName: "figcaption", properties: {}, children: [{ type: "text", value: title }] })] : [])] });
}
/** The first page of the menu is the first page of the docs. All pages stand in one folder. */
const address = (/** @type {string} */ title) => title === GROUPS[0].pages[0] ? "./" : `./${slug(title)}`;

/** @param {boolean} with_held a preview also has the held pages */
export function docs(with_held = false) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Record<string, string>} */
  const menu_titles = MENU_TITLES;
  const names = new Map(GROUPS.flatMap(({ title: group, pages, under = {} }) => {
    const entry = (/** @type {string} */ title, /** @type {string | undefined} */ parent) =>
      /** @type {const} */ ([title, { title, group, under: parent, menu: menu_titles[title] ?? title, slug: slug(title), address: address(title) }]);
    return [...pages.map((title) => entry(title, undefined)), ...Object.entries(under).flatMap(([parent, titles]) => titles.map((title) => entry(title, parent)))];
  }));
  const written = new Map();
  for (const name of HELD) if (!names.has(name)) problems.push(`docs/list.mjs: the held page "${name}" is not in GROUPS`);
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".md"))) {
    const page = [...names.values()].find((one) => `${one.slug}.md` === file);
    const found = /^---\ndescription: (.+)\n---\n([^]+)$/.exec(readFileSync(resolve(folder, file), "utf8"));
    if (!page) problems.push(`${file}: docs/list.mjs has no page with this name`);
    else if (!found) problems.push(`${file}: the first lines must be ---, description: one sentence, ---`);
    else written.set(page.title, { ...page, description: found[1], source: with_services(found[2].trim()) });
  }

  for (const page of names.values()) if (!written.has(page.title)) problems.push(`${page.slug}.md: this page is in docs/list.mjs, but it has no file`);
  if (!with_held) for (const name of HELD) written.delete(name);

  const pages = [...names.keys()].filter((title) => written.has(title)).map((title) => {
    const { source, ...page } = written.get(title);
    /** @type {string[]} */
    const links = [];
    const tree = unified().use(remarkParse).use(remarkGfm).parse(source);
    // A page of the website that is not in the docs, such as /privacy.
    visit(tree, "link", (node) => { if (node.url.startsWith("/")) node.url = `..${node.url}`; });
    visit(tree, "text", (node, index, parent) => {
      /** @type {import("mdast").PhrasingContent[]} */
      const parts = [];
      let end = 0;
      for (const match of node.value.matchAll(LINK)) {
        const [whole, name, words = name] = match, target = written.get(name);
        if (!names.has(name)) problems.push(`${page.slug}.md: [[${name}]] is not a page in docs/list.mjs`);
        const text = /** @type {const} */ ({ type: "text", value: words });
        parts.push({ type: "text", value: node.value.slice(end, match.index) }, target
          ? { type: "link", url: target.address, data: { hProperties: { "aria-description": target.description, dataName: name, dataLine: target.description } }, children: [text] }
          : text);
        if (target) links.push(name);
        end = match.index + whole.length;
      }
      if (!end || !parent || index === undefined) return;
      parts.push({ type: "text", value: node.value.slice(end) });
      parent.children.splice(index, 1, .../** @type {any[]} */ (parts));
      return index + parts.length;
    });
    const root = /** @type {import("hast").Root} */ (unified().use(remarkRehype).runSync(tree));
    visit(root, "element", (node) => { if (node.tagName === "a") node.properties.className = ["w"]; });
    // The pictures of one paragraph stand beside each other.
    visit(root, "element", (node) => {
      const images = /** @type {import("hast").Element[]} */ (node.children.filter((child) => child.type === "element" && child.tagName === "img"));
      if (node.tagName !== "p" || !images.length) return;
      node.tagName = "div";
      node.properties.className = ["pictures"];
      node.children = images.flatMap((image) => {
        try { return [picture(image)]; } catch (error) { problems.push(`${page.slug}.md: the picture "${image.properties.src}": ${/** @type {Error} */ (error).message}`); return []; }
      });
      return SKIP;
    });
    visit(root, "element", (node, index, parent) => {
      if (node.tagName !== "table" || !parent || index === undefined) return;
      name_cells(node);
      parent.children[index] = { type: "element", tagName: "div", properties: { className: ["table"] }, children: [node] };
      return SKIP;
    });
    /** @type {{ title: string, nodes: import("hast").RootContent[] }[]} */
    const parts = [{ title: "", nodes: [] }];
    for (const node of root.children)
      if (node.type === "element" && node.tagName === "h2") parts.push({ title: words_in(node), nodes: [] });
      else parts.at(-1)?.nodes.push(node);
    const [intro, ...sections] = parts.map(({ title: name, nodes }) => ({ id: slug(name.replace(/^\d\. /, "")), title: name, html: toHtml(nodes).trim() }));
    // A table reads `|` first, so a link with its own words arrives there in two halves.
    if ([intro, ...sections].some(({ html }) => html.includes("[["))) problems.push(`${page.slug}.md: a [[link]] is not complete. In a table, write \\| in it`);
    const text = source.replace(LINK, (_, name, words = name) => words).replace(/!\[([^\]]+)\]\([^)]+\)/g, "Picture: $1").replaceAll("](/", "](https://regularstaff.com/");
    return /** @type {Page} */ ({ ...page, intro: intro.html, sections, text, links: [...new Set(links)] });
  });
  if (problems.length) throw new Error(`The docs have mistakes:\n${problems.join("\n")}`);
  return pages;
}
