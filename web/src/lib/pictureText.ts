import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { previewHashHref, isManagedFile, resolvePreview, targetFromHref } from "./filePreview";

type Node = {
  type: string;
  alt?: string | null;
  url?: string;
  identifier?: string;
  children?: Node[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
type Span = { start: number; end: number };
type Written = Span & { alt: string; url: string; linked: Span | null };
type Edit = Span & { text: string };

export type LiftedText<Item> = { text: string; items: Item[] };
export type LiftOptions<Item> = {
  /** The item for a picture address, or null for an address that is no picture. */
  item: (address: string, alt: string) => Item | null;
  /** What to call a picture without a name of its own, from its place in the strip. */
  unnamed: (item: Item, place: number) => string;
  /** The words of the message go on before or after this text. */
  wordsBefore?: boolean;
  wordsAfter?: boolean;
  /** How many items the strip has before this text. */
  firstPlace?: number;
};

const parser = unified().use(remarkParse).use(remarkGfm);
const WORD = /[\p{L}\p{N}]/u;
const DEFINITION = /^ {0,3}\[[^\]]+\]:/;

const spanOf = (node: Node): Span => ({ start: node.position?.start.offset ?? 0, end: node.position?.end.offset ?? 0 });
const linkTo = (label: string, url: string) => `[${label}](<${url}>)`;
const hasWords = (text: string) => text.split("\n").some(line => line.trim() && !DEFINITION.test(line));

/** Where the words name the picture last, as whole words. */
function lastName(source: string, plain: readonly Span[], name: string, { start, end }: Span): Span | null {
  if (!name) return null;
  for (const span of [...plain].reverse()) {
    if (span.start < start || span.end > end) continue;
    const text = source.slice(span.start, span.end);
    // A letter can change its length in another case, and then the offsets do not fit.
    const folded = text.toLowerCase().length === text.length ? text.toLowerCase() : text;
    for (let at = folded.lastIndexOf(name.toLowerCase()); at >= 0; at = at === 0 ? -1 : folded.lastIndexOf(name.toLowerCase(), at - 1)) {
      const after = at + name.length;
      if (!WORD.test(text[at - 1] ?? "") && !WORD.test(text[after] ?? "")) return { start: span.start + at, end: span.start + after };
    }
  }
  return null;
}

/** Take the pictures and films out of a Markdown text. Where one stood between words, the words keep
 *  a link to it: on its name if the words just before say it, and in its place if they do not. */
export function liftPictures<Item>(source: string, { item, unnamed, wordsBefore = false, wordsAfter = false, firstPlace = 0 }: LiftOptions<Item>): LiftedText<Item> {
  if (!source.includes("![")) return { text: source, items: [] };
  const root = parser.parse(source) as unknown as Node;
  const definitions = new Map<string, string>();
  const plain: Span[] = [];
  const written: Written[] = [];
  const references: (Span & { alt: string; identifier: string; linked: Span | null })[] = [];
  (function walk(node: Node, linked: Span | null): void {
    if (node.type === "definition" && node.identifier && node.url) definitions.set(node.identifier, node.url);
    if (node.type === "text" && !linked) plain.push(spanOf(node));
    if (node.type === "image") written.push({ ...spanOf(node), alt: node.alt ?? "", url: node.url ?? "", linked });
    if (node.type === "imageReference" && node.identifier) references.push({ ...spanOf(node), alt: node.alt ?? "", identifier: node.identifier, linked });
    const inside = node.type === "link" || node.type === "linkReference" ? spanOf(node) : linked;
    for (const child of node.children ?? []) walk(child, inside);
  })(root, null);
  for (const { identifier, ...reference } of references) {
    const url = definitions.get(identifier);
    if (url) written.push({ ...reference, url });
  }
  written.sort((a, b) => a.start - b.start);

  const items: Item[] = [];
  const lifted: (Written & { name: string; label: string })[] = [];
  for (const each of written) {
    const found = item(each.url, each.alt);
    if (!found) continue;
    items.push(found);
    const name = each.alt.trim();
    lifted.push({ ...each, name, label: name.replace(/[\\[\]]/g, "\\$&") || unnamed(found, firstPlace + items.length) });
  }
  if (!items.length) return { text: source, items };

  const edits: Edit[] = [];
  const own: { line: Span; pictures: typeof lifted }[] = [];
  for (const picture of lifted) {
    const line: Span = { start: source.lastIndexOf("\n", picture.start - 1) + 1, end: source.indexOf("\n", picture.end) };
    if (picture.start === 0) line.start = 0;
    if (line.end < 0) line.end = source.length;
    const same = own.find(each => picture.start >= each.line.start && picture.end <= each.line.end);
    if (same) { same.pictures.push(picture); continue; }
    const others = lifted.filter(each => each.start >= line.start && each.end <= line.end);
    let rest = source.slice(line.start, line.end);
    for (const each of others) rest = rest.replace(source.slice(each.start, each.end), "");
    const before = own.at(-1);
    if (!rest.trim() && before && !source.slice(before.line.end, line.start).trim()) {
      before.line.end = line.end;
      before.pictures.push(picture);
    } else if (!rest.trim()) own.push({ line, pictures: [picture] });
    else edits.push({ start: picture.start, end: picture.end, text: picture.linked ? picture.label : linkTo(picture.label, picture.url) });
  }
  // A line inside a sentence, a list or a table took its link above. Each of these holds pictures only.
  const isOwn = (at: number) => own.some(({ line }) => at >= line.start && at < line.end);
  const wordsIn = (from: number, to: number) => {
    let at = from;
    return source.slice(from, to).split("\n").some(line => {
      const start = at;
      at += line.length + 1;
      return !isOwn(start) && hasWords(line);
    });
  };
  for (const { line, pictures } of own) {
    const above = source.slice(0, line.start).replace(/\s+$/, "");
    const paragraph: Span = { start: Math.max(0, above.lastIndexOf("\n\n") + 1), end: above.length };
    const between = (wordsBefore || wordsIn(0, line.start)) && (wordsAfter || wordsIn(line.end, source.length));
    const links: string[] = [];
    for (const picture of pictures) {
      const named = lastName(source, plain, picture.name, paragraph);
      if (named && !edits.some(edit => edit.start < named.end && named.start < edit.end)) {
        edits.push({ ...named, text: linkTo(source.slice(named.start, named.end), picture.url) });
      } else if (between) links.push(linkTo(picture.label, picture.url));
    }
    const gap = /^(?:[ \t]*\n)*/.exec(source.slice(line.end))![0].length;
    edits.push({ start: above.length, end: line.end + gap, text: links.length ? `\n\n${links.join(" · ")}\n\n` : "\n\n" });
  }
  edits.sort((a, b) => b.start - a.start);
  let text = source;
  for (const edit of edits) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  text = hasWords(text) ? text.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "") : "";
  return { text, items };
}

const PICTURE = /!\[(?:\\.|[^\]\\])*\]\((?:<([^<>]*)>|([^\s()<>]+))(?:\s+(?:"[^"]*"|'[^']*'))?\)/g;

/** The words of a text, without the lines of pictures alone before and after them. The three pieces
 *  together are the text, to the letter. */
export function wordsBetweenPictures(source: string, isPicture: (address: string) => boolean): { before: string; words: string; after: string } {
  const lines = source.split(/(?<=\n)/);
  const isApart = (line: string) => !/^(?: {4}|\t)/.test(line)
    && !line.replace(PICTURE, (whole, bracketed?: string, bare?: string) => isPicture(bracketed ?? bare ?? "") ? "" : whole).trim();
  let first = 0, last = lines.length;
  while (last > 0 && isApart(lines[last - 1]!)) last -= 1;
  while (first < last && isApart(lines[first]!)) first += 1;
  const before = lines.slice(0, first).join("");
  const words = lines.slice(first, last).join("").trimEnd();
  return { before, words, after: source.slice(before.length + words.length) };
}

/** Pictures do not go away with the words around them: one that an edit took out stands at the end. */
export function withEveryPicture(edited: string, words: string, isPicture: (address: string) => boolean): string {
  let rest = edited;
  const gone: string[] = [];
  for (const [picture, bracketed, bare] of words.matchAll(PICTURE)) {
    if (!isPicture(bracketed ?? bare ?? "")) continue;
    if (rest.includes(picture)) rest = rest.replace(picture, () => "");
    else gone.push(picture);
  }
  return [edited, ...gone].filter(Boolean).join("\n\n");
}

type OpenedMedia = { href: string; downloadName: string };

/** The place in the strip of the picture that a pressed link names, or -1. */
export function pictureOfLink(event: MouseEvent, items: readonly OpenedMedia[]): number {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !(event.target instanceof Element)) return -1;
  const address = event.target.closest("a[href]")?.getAttribute("href");
  if (!address) return -1;
  return items.findIndex(({ href, downloadName }) => {
    if ([href, downloadName, encodeURI(downloadName), encodeURIComponent(downloadName)].includes(address)) return true;
    const target = targetFromHref(href);
    return target.kind !== "external-link" && (address === resolvePreview(target).previewHref || (isManagedFile(target) && address === previewHashHref(target)));
  });
}
