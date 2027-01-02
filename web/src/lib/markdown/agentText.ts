/**
 * These steps run only for an agent's words in the conversation: a person's own messages, pages
 * and artifacts keep strict Markdown.
 */
import { TICKET_ID_PATTERN, isTicketId } from "../ticketId";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { isManagedFile, previewHashHref, targetFromHref } from "../filePreview";

type Node = {
  type: string;
  value?: string;
  url?: string;
  children?: Node[];
  position?: { start: { offset?: number; column: number }; end: { offset?: number } };
};

type Edit = { start: number; end: number; value: string };

const parser = unified().use(remarkParse).use(remarkGfm).freeze();

function parse(source: string): Node {
  return parser.parse(source) as unknown as Node;
}

function walk(node: Node, visit: (node: Node, ancestors: readonly Node[]) => boolean | void, ancestors: Node[] = []): void {
  if (visit(node, ancestors) === false) return;
  ancestors.push(node);
  for (const child of node.children ?? []) walk(child, visit, ancestors);
  ancestors.pop();
}

function applyEdits(source: string, edits: Edit[]): string {
  if (edits.length === 0) return source;
  const ordered = [...edits].sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of ordered) {
    if (edit.start > cursor) parts.push(source.slice(cursor, edit.start));
    parts.push(edit.value);
    cursor = edit.end;
  }
  if (cursor < source.length) parts.push(source.slice(cursor));
  return parts.join("");
}

const FENCE = /^ {0,3}(```|~~~)/;
const NUMBERED = /^( {0,3})(\d{1,9}[.)])([ \t]+)/;
const BULLET = /^ {0,3}[-*+][ \t]/;

export function listsAsWritten(source: string): string {
  const out: string[] = [];
  let fenced = false;
  let item: number | null = null;
  let inList = false;
  for (const line of source.split("\n")) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      out.push(line);
      if (fenced) { item = null; inList = false; }
      continue;
    }
    if (fenced) { out.push(line); continue; }
    const previous = out[out.length - 1];
    if (line.trim() === "") { item = null; inList = false; out.push(line); continue; }
    const numbered = NUMBERED.exec(line);
    const bullet = BULLET.test(line);
    if (bullet && item !== null) { out.push(" ".repeat(item) + line.trimStart()); continue; }
    if (numbered) {
      // Strict Markdown lets only a list that starts at 1 interrupt a paragraph.
      const startsAtOne = /^1[.)]$/.test(numbered[2]);
      if (!startsAtOne && !inList && previous !== undefined && previous.trim() !== "" && !/^ {0,3}(#|>|\|)/.test(previous)) out.push("");
      item = numbered[1].length + numbered[2].length + numbered[3].length;
      inList = true;
      out.push(line);
      continue;
    }
    if (bullet) { item = null; inList = true; out.push(line); continue; }
    if (inList && !/^[ \t]/.test(line)) { out.push(""); item = null; inList = false; }
    out.push(line);
  }
  return out.join("\n");
}

const TICKET_IDS = new RegExp(`(?<![\\w/#-])${TICKET_ID_PATTERN}(?![\\w/-])`, "g");
const DISK_FILE = new RegExp(`^(?:file://)?/(?:[^\\s)]*?/)?(?:data/files|Panels/[^/\\s)]+/artifacts)/((?:tickets/${TICKET_ID_PATTERN}/artifacts|managers/[^/\\s)]+/artifacts|chief)/[^\\s)]+)$`);
const TICKET_ADDRESS = new RegExp(`^/tickets/(${TICKET_ID_PATTERN})/?$`);
const BARE_FILE = /(?<![\w/\]("`<])\/files\/(?:tickets|managers|chief)\/[^\s)<>`]*[^\s)<>`.,;:!?'"]/g;
const MAY_HAVE_LINK_REWRITE = new RegExp(`(?:file:|/files/|/tickets/|data/files|Panels/[^/\\s)]+/artifacts|${TICKET_ID_PATTERN})`, "i");
const SINGLE_NEWLINE = /(?<=[^\n])\n(?=[^\n])/;

export function ticketAddress(id: string): string {
  return `#/workspace/${id}`;
}

/** The Regular Staff address of a file that an agent named by its path on disk. */
export function fileAddressOnDisk(address: string): string | null {
  const file = DISK_FILE.exec(address);
  return file ? `/files/${file[1]}` : null;
}

function bareFileHref(path: string): string | null {
  try {
    const target = targetFromHref(path);
    return isManagedFile(target) ? previewHashHref(target) : null;
  } catch {
    return null;
  }
}

function linksThroughRegularStaffWithAst(source: string): { text: string; ast: Node | null } {
  if (!MAY_HAVE_LINK_REWRITE.test(source)) return { text: source, ast: null };
  const ast = parse(source);
  const edits: Edit[] = [];
  walk(ast, (node, ancestors) => {
    const start = node.position?.start.offset, end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    if (node.type === "link" || node.type === "image") {
      const url = node.url ?? "";
      const disk = fileAddressOnDisk(url);
      const ticket = TICKET_ADDRESS.exec(url);
      const token = source.slice(start, end);
      const open = token.lastIndexOf("](");
      if ((disk || ticket) && open >= 0 && token.endsWith(")")) {
        edits.push({ start: start + open + 2, end: end - 1, value: disk ?? ticketAddress(ticket![1]) });
      } else if (node.type === "link" && /^file:/i.test(url)) {
        const words = (node.children ?? []).map((child) => child.value ?? "").join("").replace(/`/g, "");
        if (words) edits.push({ start, end, value: "`" + words + "`" });
      }
      return false;
    }
    if (node.type === "inlineCode" && isTicketId(node.value ?? "") && !ancestors.some((a) => a.type === "link")) {
      edits.push({ start, end, value: `[\`${node.value}\`](${ticketAddress(node.value!)})` });
      return;
    }
    if (node.type !== "text" || ancestors.some((a) => a.type === "link" || a.type === "linkReference")) return;
    const raw = source.slice(start, end);
    // A text node's source is its value only when nothing in it was escaped.
    if (raw !== node.value) return;
    const taken: [number, number][] = [];
    for (const match of raw.matchAll(BARE_FILE)) {
      const at = match.index ?? 0;
      taken.push([at, at + match[0].length]);
      const href = bareFileHref(match[0]);
      if (href) edits.push({ start: start + at, end: start + at + match[0].length, value: `[${match[0]}](${href})` });
    }
    for (const match of raw.matchAll(TICKET_IDS)) {
      const at = match.index ?? 0;
      if (taken.some(([from, to]) => at >= from && at < to)) continue;
      edits.push({ start: start + at, end: start + at + match[0].length, value: `[${match[0]}](${ticketAddress(match[0])})` });
    }
  });
  return edits.length === 0 ? { text: source, ast } : { text: applyEdits(source, edits), ast: null };
}

export function linksThroughRegularStaff(source: string): string {
  return linksThroughRegularStaffWithAst(source).text;
}

function isClosingPunctuation(code: number): boolean {
  return (
    code === 0x22 || // "
    code === 0x27 || // '
    code === 0x201d || // ”
    code === 0x2019 || // ’
    code === 0x29 || // )
    code === 0x5d || // ]
    code === 0x2a || // *
    code === 0x5f || // _
    code === 0x60 // `
  );
}

function endsSentenceBefore(source: string, cut: number): boolean {
  let index = cut - 1;
  while (index >= 0 && isClosingPunctuation(source.charCodeAt(index))) index--;
  if (index < 0) return false;
  const code = source.charCodeAt(index);
  return code === 0x2e || code === 0x21 || code === 0x3f;
}

function lineBreaksKeptWithAst(source: string, preParsed: Node | null): string {
  if (!SINGLE_NEWLINE.test(source)) return source;
  const edits: Edit[] = [];
  walk(preParsed ?? parse(source), (node, ancestors) => {
    if (node.type !== "text" || node.value?.includes("\n") !== true) return;
    const start = node.position?.start.offset, end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const parent = ancestors[ancestors.length - 1];
    const canSplit = parent?.type === "paragraph";
    let item: Node | undefined;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      if (ancestors[i].type === "listItem") { item = ancestors[i]; break; }
    }
    const quoted = ancestors.some((a) => a.type === "blockquote");
    for (let at = start; at < end; at++) {
      if (source.charCodeAt(at) !== 0x0a) continue;
      if (at > 0 && (source.charCodeAt(at - 1) === 0x5c || (at > 1 && source.charCodeAt(at - 1) === 0x20 && source.charCodeAt(at - 2) === 0x20))) continue;
      let cut = at;
      while (cut > 0) {
        const ch = source.charCodeAt(cut - 1);
        if (ch !== 0x20 && ch !== 0x09) break;
        cut--;
      }
      if (canSplit && endsSentenceBefore(source, cut)) {
        let prefix = "";
        if (quoted) {
          let endPrefix = at + 1;
          while (endPrefix < source.length) {
            const ch = source.charCodeAt(endPrefix);
            if (ch !== 0x20 && ch !== 0x09 && ch !== 0x3e) break;
            endPrefix++;
          }
          while (endPrefix > at + 1) {
            const ch = source.charCodeAt(endPrefix - 1);
            if (ch !== 0x20 && ch !== 0x09) break;
            endPrefix--;
          }
          prefix = source.slice(at + 1, endPrefix);
        } else if (item) {
          prefix = " ".repeat(Math.max(0, (item.children?.[0]?.position?.start.column ?? 1) - 1));
        }
        edits.push({ start: cut, end: at, value: "\n" + prefix });
      } else {
        edits.push({ start: cut, end: at, value: "\\" });
      }
    }
  });
  return applyEdits(source, edits);
}

export function lineBreaksKept(source: string): string {
  return lineBreaksKeptWithAst(source, null);
}

export function prepareAgentText(source: string): string {
  const listed = listsAsWritten(source);
  const linked = linksThroughRegularStaffWithAst(listed);
  return lineBreaksKeptWithAst(linked.text, linked.ast);
}

const SHORT_CELL = 16;
const OPENING = /[(\[“"‘']$/;

export function presentAgentText(root: HTMLElement): void {
  for (const cell of root.querySelectorAll<HTMLElement>("td, th")) {
    if ((cell.textContent ?? "").trim().length <= SHORT_CELL) cell.classList.add("cv-cell-short");
  }
  // A :has() rule for this restyles every list item in the thread for each streamed word.
  for (const paragraph of root.querySelectorAll("li > p")) paragraph.parentElement!.parentElement!.classList.add("cv-list-spaced");
  for (const code of root.querySelectorAll<HTMLElement>(":not(pre) > code")) {
    const before = code.previousSibling;
    if (before?.nodeType === Node.TEXT_NODE && OPENING.test(before.textContent ?? "")) code.classList.add("cv-code-after-punctuation");
  }
}
