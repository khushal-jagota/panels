import { isKnownCodeLanguage } from "../markdown/codeBlocks";
import type { MarkdownTreeNode } from "../markdown/contracts";
import { parseMarkdown } from "../markdownPipeline";

/* An agent gets the source of a text, and a person sees the formatted text. A stranger wrote it, so a
   part that the format would hide, such as the address of a link, a note that nothing uses or a
   picture, shows as its source. This also loads no picture from another server. */

export type TextPiece = { source: string; formatted: boolean };

const WORDS = /[^\p{L}\p{M}\p{N}\p{So}]+/gu;
const LIST_NUMBER = /^([\s>*+-]*)\d{1,9}[.)](?=\s)/gm;
const FENCE = /^([\s>*+-]*(?:\d{1,9}[.)]\s+)?(?:`{3,}|~{3,}))[ \t]*([\w+#.-]+)[ \t]*$/gm;

const words = (text: string): string => text.replace(WORDS, "");
const shownText = (node: MarkdownTreeNode): string => (node.type === "text" ? node.value ?? "" : (node.children ?? []).map(shownText).join(" "));
const hasPicture = (node: MarkdownTreeNode): boolean => node.tagName === "img" || node.chart !== undefined || (node.children ?? []).some(hasPicture);

function showsAll(source: string, nodes: readonly MarkdownTreeNode[]): boolean {
  if (nodes.some(hasPicture)) return false;
  const written = source
    .replace(FENCE, (line, fence: string, language: string) => (isKnownCodeLanguage(language) ? fence : line))
    .replace(LIST_NUMBER, "$1");
  return words(written) === words(nodes.map(shownText).join(" "));
}

export function wholeText(source: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  const add = (from: number, to: number, formatted: boolean) => {
    const text = source.slice(from, to);
    const last = pieces.at(-1);
    if (last && (last.formatted === formatted || !text.trim())) last.source += text;
    else if (text.trim()) pieces.push({ source: text, formatted });
  };
  let at = 0;
  for (const node of parseMarkdown(source).children) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined || start < at) continue;
    add(at, start, false);
    add(start, end, showsAll(source.slice(start, end), [node]));
    at = end;
  }
  add(at, source.length, false);
  // A part alone can mean something else than in its place.
  return pieces.map((piece) => ({ ...piece, formatted: piece.formatted && showsAll(piece.source, parseMarkdown(piece.source).children) }));
}
