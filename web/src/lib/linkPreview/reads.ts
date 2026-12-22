/** The one read that a link preview can need. It starts when the preview opens, so a link that the
 *  pointer only crosses costs nothing. An outside page is never read, and an HTML page is never
 *  loaded. */
import { PlannerFetchError } from "../api";
import { chatMediaPreviewHref } from "../chatMediaPreview";
import type { MarkdownTreeNode } from "../markdown/contracts";
import { linkLabels } from "../markdownLinks";
import { parseMarkdown } from "../markdownPipeline";
import { queries } from "../queryCatalogue";
import { queryClient } from "../queryClient";
import { BUSY_RETRY_MS, HTML_HEAD_CHARACTERS, MARKDOWN_HEAD_CHARACTERS, ORIGINAL_PICTURE_BYTES } from "./config";
import { sentFileRow, type LinkPreview, type LinkRead } from "./describe";
import { showsWhole } from "./place";

/** A picture that is loaded, and whether it shows whole. */
export type LinkPicture = { src: string; whole: boolean };

/** What the read found. A part that it did not find is absent. */
export type LinkFacts = {
  /** The target does not exist. */
  gone?: boolean;
  title?: string;
  picture?: LinkPicture;
};

const GONE: LinkFacts = { gone: true };

/** The `<title>` at the top of an HTML file, or null. */
export function titleInHtmlHead(text: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
  return match ? oneLine(decodeHtmlText(match[1])) : null;
}

/** The first heading of a Markdown file, or null. */
export function headingInMarkdown(text: string): string | null {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const heading = parseMarkdown(body).children.find((node) => /^h[1-6]$/.test(node.tagName ?? ""));
  return heading ? oneLine(wordsOf(heading)) : null;
}

function wordsOf(node: MarkdownTreeNode): string {
  return node.value ?? node.children?.map(wordsOf).join("") ?? "";
}

function oneLine(text: string): string | null {
  return text.replace(/\s+/g, " ").trim() || null;
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

/** The text of a title, with its character references read. */
function decodeHtmlText(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** The titles found so far. The next visit shows one at once, and reads it again. */
const titles = new Map<string, string>();
export function knownTitle(read: LinkRead | null): string | undefined {
  return read && "href" in read ? titles.get(read.href) : undefined;
}

export async function readLink(read: Exclude<LinkRead, { kind: "sent-file" }>, signal: AbortSignal): Promise<LinkFacts> {
  try {
    switch (read.kind) {
      case "html-title": return await fileTitle(read.href, signal, HTML_HEAD_CHARACTERS, titleInHtmlHead, /<\/title>/i);
      case "markdown-heading": return await fileTitle(read.href, signal, MARKDOWN_HEAD_CHARACTERS, headingInMarkdown);
      case "picture": return await smallPicture(read.href, signal);
      case "original-picture": return await originalPicture(read.href, signal);
      case "presence": return await presence(read.href, signal);
      case "ticket-title":
        return { title: linkLabels((await queryClient.fetchQuery({ ...queries.ticketTitle(read.ticketId), retry: false })).body.title) };
    }
  } catch (error) {
    // A lost connection says nothing about the target.
    return error instanceof PlannerFetchError && error.status === 404 ? GONE : {};
  }
}

async function presence(href: string, signal: AbortSignal): Promise<LinkFacts> {
  return (await fetch(href, { method: "HEAD", signal })).status === 404 ? GONE : {};
}

/** Read the start of a file, and stop as soon as `enough` is in it. */
async function fileTitle(href: string, signal: AbortSignal, characters: number, find: (head: string) => string | null, enough?: RegExp): Promise<LinkFacts> {
  const response = await fetch(href, { signal });
  if (response.status === 404) return GONE;
  if (!response.ok || !response.body) return {};
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let head = "";
  while (head.length < characters && !enough?.test(head)) {
    const { done, value } = await reader.read();
    if (done) break;
    head += decoder.decode(value, { stream: true });
  }
  void reader.cancel().catch(() => undefined);
  const title = find(head.slice(0, characters));
  if (!title) return {};
  titles.set(href, title);
  return { title };
}

/** The small picture that Panels makes for a conversation. */
async function smallPicture(href: string, signal: AbortSignal): Promise<LinkFacts> {
  const address = chatMediaPreviewHref(href);
  if (!address) return {};
  let response = await fetch(address, { signal });
  if (response.status === 503) {
    await new Promise((done) => setTimeout(done, BUSY_RETRY_MS));
    response = await fetch(address, { signal });
  }
  if (response.status === 404) return GONE;
  if (!response.ok) return {};
  const src = URL.createObjectURL(await response.blob());
  if (signal.aborted) URL.revokeObjectURL(src);
  else signal.addEventListener("abort", () => URL.revokeObjectURL(src), { once: true });
  return { picture: await loadedPicture(src) };
}

/** The picture once the browser has it, or nothing if it cannot show it. */
async function loadedPicture(src: string): Promise<LinkPicture | undefined> {
  const image = new Image();
  const loaded = new Promise<boolean>((done) => { image.onload = () => done(true); image.onerror = () => done(false); });
  image.src = src;
  return await loaded ? { src, whole: showsWhole({ width: image.naturalWidth, height: image.naturalHeight }) } : undefined;
}

async function originalPicture(href: string, signal: AbortSignal): Promise<LinkFacts> {
  const response = await fetch(href, { method: "HEAD", signal });
  if (response.status === 404) return GONE;
  const bytes = Number(response.headers.get("content-length") ?? Infinity);
  return response.ok && bytes <= ORIGINAL_PICTURE_BYTES ? { picture: await loadedPicture(href) } : {};
}

/** The preview of a file that was sent in a conversation, or null when it does not exist. */
export async function readSentFile(href: string, signal: AbortSignal): Promise<LinkPreview | null> {
  try {
    const response = await fetch(href, { method: "HEAD", signal });
    return response.status === 404 ? null : sentFileRow(href, response.headers.get("content-type") ?? "");
  } catch {
    return sentFileRow(href, "");
  }
}
