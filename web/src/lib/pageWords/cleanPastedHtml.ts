import { page_definition, type PageThings } from "../../../../server/shared/page_blocks/index.ts";

const blocks = "address, article, aside, blockquote, caption, dd, details, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, summary, table, tbody, td, tfoot, th, thead, tr, ul";

/** Takes the element away and leaves what stands in it. */
function unwrap(element: Element): void { element.replaceWith(...element.childNodes); }
function wrapContent(element: Element, tag: string): void {
  const wrapper = document.createElement(tag);
  wrapper.append(...element.childNodes);
  element.append(wrapper);
}

/** A cell holds one paragraph, so its blocks become lines of it. */
function joinCell(cell: HTMLElement): void {
  const edge = () => { const mark = document.createElement("br"); mark.dataset.edge = ""; return mark; };
  for (const block of [...cell.querySelectorAll(blocks)].reverse()) { block.before(edge()); block.after(edge()); unwrap(block); }
  const walker = document.createTreeWalker(cell, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const pieces: ChildNode[] = [];
  while (walker.nextNode()) {
    const piece = walker.currentNode as ChildNode;
    if (piece instanceof Element ? piece.matches("br, [data-thing]") : piece.textContent!.trim()) pieces.push(piece);
  }
  let hasWords = false;
  let ends: HTMLElement[] = [];
  for (const piece of pieces) {
    if (!(piece instanceof HTMLElement && piece.matches("br"))) { hasWords = true; ends = []; continue; }
    const isEdge = piece.dataset.edge !== undefined;
    if (!hasWords || (isEdge && ends.length)) { piece.remove(); continue; }
    ends.push(piece);
  }
  for (const end of ends) end.remove();
  for (const edge of cell.querySelectorAll<HTMLElement>("br[data-edge]")) delete edge.dataset.edge;
}

/** A page has no merged cells, so empty ones keep the columns in line. */
function splitMergedCells(table: HTMLTableElement): void {
  const rows = [...table.rows];
  rows.forEach((row, index) => {
    for (const cell of [...row.cells]) {
      const { colSpan, rowSpan, cellIndex } = cell;
      const empty = () => document.createElement(cell.localName);
      for (let more = 1; more < colSpan; more++) cell.after(empty());
      for (const next of rows.slice(index + 1, index + rowSpan))
        for (let more = 0; more < colSpan; more++) next.insertBefore(empty(), next.cells[cellIndex] ?? null);
      cell.removeAttribute("colspan");
      cell.removeAttribute("rowspan");
    }
  });
}

/** Checks of other apps, such as GitHub and Notion, become to-dos. */
function readChecks(root: DocumentFragment): void {
  for (const check of root.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')) {
    const item = check.closest("li")!;
    const list = item.parentElement;
    if (list?.matches("ul") && !item.hasAttribute("data-type")) {
      list.dataset.type = "taskList";
      for (const each of list.children) if (each.matches("li") && !each.hasAttribute("data-type")) each.setAttribute("data-type", "taskItem");
      item.dataset.checked = String(check.hasAttribute("checked"));
    }
    check.remove();
  }
}

/** Google Docs writes bold words as a style, and puts all in a `b` that is not bold. */
function readStyles(root: DocumentFragment): void {
  for (const element of root.querySelectorAll<HTMLElement>("b[style]")) if (/^(normal|400)$/.test(element.style.fontWeight)) unwrap(element);
  for (const element of root.querySelectorAll<HTMLElement>("span[style]")) {
    const { fontWeight, fontStyle, textDecoration, textDecorationLine } = element.style;
    if (fontWeight === "bold" || Number(fontWeight) >= 600) wrapContent(element, "strong");
    if (fontStyle === "italic") wrapContent(element, "em");
    if (`${textDecoration} ${textDecorationLine}`.includes("line-through")) wrapContent(element, "s");
  }
}

/** A page holds no picture of another site, so it becomes a link, as in Markdown. */
function readPictures(root: DocumentFragment): void {
  for (const picture of root.querySelectorAll("img")) {
    const address = picture.getAttribute("src") ?? "";
    const isOutside = /^https?:/i.test(address);
    const words = picture.alt.trim() || (isOutside ? address : "");
    if (!isOutside || picture.closest("a")) { picture.replaceWith(words); continue; }
    const link = document.createElement("a");
    link.href = address;
    link.textContent = words;
    picture.replaceWith(link);
  }
}

/** A link with the name of a thing shows the live name. Other words stay. */
function readThings(root: DocumentFragment, things: PageThings): void {
  for (const link of root.querySelectorAll("a[href]:not([data-thing])")) {
    const thing = things.read_address(link.getAttribute("href")!);
    if (!thing || things.name_of(thing) !== link.textContent!.trim()) continue;
    const [, attributes] = page_definition.nodes.thing_link.toDOM!({ attrs: { kind: thing.kind, thing: thing.id, part: thing.part } });
    const label = document.createElement("a");
    for (const [name, value] of Object.entries(attributes as Record<string, string>)) label.setAttribute(name, value);
    link.replaceWith(label);
  }
}

/** Turns the HTML of another app into the HTML that a page can read, and loses no word of it. */
export function cleanPastedHtml(html: string, things: PageThings): string {
  // A template keeps cells that stand without their table.
  const { content } = Object.assign(document.createElement("template"), { innerHTML: html });
  if (content.querySelector("[data-pm-slice]")) return html;
  readStyles(content);
  readChecks(content);
  readPictures(content);
  readThings(content, things);
  for (const cell of content.querySelectorAll<HTMLElement>("td, th")) if (!cell.parentElement?.closest("td, th")) joinCell(cell);
  for (const table of content.querySelectorAll("table")) splitMergedCells(table);
  const holder = document.createElement("template");
  holder.content.append(content);
  return holder.innerHTML;
}

/** Whether the HTML says more than the picture that was copied with it. */
export function hasWords(html: string): boolean {
  const { content } = Object.assign(document.createElement("template"), { innerHTML: html });
  for (const element of content.querySelectorAll("style, title")) element.remove();
  return Boolean(content.textContent!.trim());
}
