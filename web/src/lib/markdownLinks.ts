import { parseMarkdown } from "./markdownPipeline";
import type { MarkdownTreeNode } from "./markdown/contracts";

type Part = { text: string; href?: string; title?: string };

function label(node: MarkdownTreeNode): string {
  return node.value ?? String(node.properties?.alt ?? node.children?.map(label).join("") ?? "");
}

const LINK_CACHE_LIMIT = 512;
const AUTOLINK_PATTERN = /https?:\/\/|www\.|@/i;
const linksCache = new Map<string, readonly Part[]>();
const labelsCache = new Map<string, string>();

function mayContainMarkdownLink(source: string): boolean {
  if (!source.includes("[")) return false;
  return (
    source.includes("](") ||
    source.includes("][") ||
    source.includes("]:") ||
    source.includes("<") ||
    AUTOLINK_PATTERN.test(source)
  );
}

function cacheSet<V>(cache: Map<string, V>, key: string, value: V): void {
  if (cache.size >= LINK_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
}

export function markdownLinks(source: string): Part[] {
  if (!mayContainMarkdownLink(source)) return [{ text: source }];
  const cached = linksCache.get(source);
  if (cached) return cached.slice();
  const { children, definitions } = parseMarkdown(source);
  const links: MarkdownTreeNode[] = [];
  function collect(node: MarkdownTreeNode) {
    if (node.tagName === "a") links.push(node);
    else node.children?.forEach(collect);
  }
  children.forEach(collect);
  if (!links.length) {
    const plain: readonly Part[] = [{ text: source }];
    cacheSet(linksCache, source, plain);
    return plain.slice();
  }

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
  cacheSet(linksCache, source, parts);
  return parts.slice();
}

export function linkLabels(source: string): string {
  if (!mayContainMarkdownLink(source)) return source;
  const cached = labelsCache.get(source);
  if (cached !== undefined) return cached;
  const result = markdownLinks(source).map(part => part.text).join("");
  cacheSet(labelsCache, source, result);
  return result;
}
