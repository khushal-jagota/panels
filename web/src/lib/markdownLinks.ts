import { parseMarkdown } from "./markdownPipeline";
import type { MarkdownTreeNode } from "./markdown/contracts";

type Part = { text: string; href?: string; title?: string };

function label(node: MarkdownTreeNode): string {
  return node.value ?? String(node.properties?.alt ?? node.children?.map(label).join("") ?? "");
}

/** Read links from chat's sanitized tree. Keep the surrounding plain text,
 * including punctuation and line breaks. Omit reference definitions. */
export function markdownLinks(source: string): Part[] {
  if (!source.includes("[")) return [{ text: source }];
  const { children, definitions } = parseMarkdown(source);
  const links: MarkdownTreeNode[] = [];
  function collect(node: MarkdownTreeNode) {
    if (node.tagName === "a") links.push(node);
    else node.children?.forEach(collect);
  }
  children.forEach(collect);
  if (!links.length) return [{ text: source }];

  const parts: Part[] = [];
  let cursor = 0;
  const nodes: MarkdownTreeNode[] = definitions.length
    ? [...links, ...definitions].sort((a, b) => (a.position?.start.offset ?? 0) - (b.position?.start.offset ?? 0))
    : links;
  for (const node of nodes) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    if (cursor < start) parts.push({ text: source.slice(cursor, start) });
    if (node.tagName === "a") {
      const { href, title } = node.properties ?? {};
      parts.push({
        text: label(node),
        href: typeof href === "string" ? href : undefined,
        title: typeof title === "string" ? title : undefined
      });
    }
    cursor = end;
  }
  if (cursor < source.length) parts.push({ text: source.slice(cursor) });
  return parts;
}

export function linkLabels(source: string): string {
  return source.includes("[") ? markdownLinks(source).map(part => part.text).join("") : source;
}
