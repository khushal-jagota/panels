/** The HTML of a part, a text or a design. Its address never gets other content, so one read is enough. */
import { isProxyAnswer } from "../repeatedReads";
import { base64ToBytes } from "../encoding";
import { clientFetch } from "../clientIdentity";
import { fetchJson } from "../api";
import { file_part_query, type FilePart, type FilmLinks } from "../../../../server/files/contracts.ts";

/** Texts that stay in memory, in characters. */
const KEPT = 40_000_000;
/** A browser can hold no text that is much longer. */
export const LONGEST_HTML = 500_000_000;
const kept = new Map<string, { html: string; size: number }>();
/** The pages of agents that ask first, by address, as the last read said. */
// Two frames can read different copies of the same address at once.
const filmPages = new Map<string, {address: string; links: FilmLinks}>();
export function pageFilms(address: string, html: string): FilmLinks | undefined {
  for (const match of html.matchAll(/\/files\/page-(?:films|pictures)\/([a-f0-9-]{36})\//g)) {
    const page = filmPages.get(match[1]);
    if (page?.address === address) return page.links;
  }
}
const closed = new Set<string>();
export const isClosedPage = (address: string): boolean => closed.has(address);
/** It goes up when the access of an agent program changed. */
let version = 0;
/** Each page then asks the home again before it shows, also one that waits for its turn. */
export function forgetHtml(): void {
  kept.clear();
  filmPages.clear();
  version += 1;
}

const dataOf = (address: string): string => decodeURIComponent(address.slice(address.indexOf(",") + 1));

function keep(address: string, html: string, size: number): void {
  kept.delete(address);
  kept.set(address, { html, size });
  let total = 0;
  for (const text of kept.values()) total += text.html.length;
  for (const [old, text] of kept) {
    if (total <= KEPT) return;
    kept.delete(old);
    total -= text.html.length;
  }
}

/** One read in parts, so that a large file does not hold back a small one. */
export class HtmlRead {
  /** Bytes. The first part says it. */
  size: number | null = null;
  private text: string | null;
  private version = version;
  private pieces: Uint8Array[] = [];
  private from = 0;
  private films?: FilmLinks;
  constructor(readonly address: string) {
    // The sample of a part that nobody filed yet holds its own content.
    const cached = kept.get(address);
    this.text = address.startsWith("data:") ? dataOf(address) : cached?.html ?? null;
    this.size = cached?.size ?? this.text?.length ?? null;
  }
  /** Null until all of it is here, and again after a change of the access. */
  get html(): string | null {
    if (this.version !== version && !this.address.startsWith("data:")) {
      this.version = version;
      this.text = null;
      this.pieces = [];
      this.from = 0;
    }
    return this.text;
  }
  get tooLong(): boolean { return this.size !== null && this.size > LONGEST_HTML; }
  async more(): Promise<void> {
    if (this.html !== null) return;
    const asked = version;
    const part: FilePart = await fetchJson<FilePart>(`${this.address}?${new URLSearchParams({ page_films: "1", ...file_part_query(this.from) })}`);
    if (asked !== version) return;
    if (!this.from) this.films = part.films;
    this.size = part.size;
    if (part.closed) closed.add(this.address);
    else closed.delete(this.address);
    if (this.tooLong) return;
    const piece = base64ToBytes(part.base64);
    this.pieces.push(piece);
    this.from += piece.length;
    // An empty piece would never end the read.
    if (piece.length && this.from < part.size) return;
    const html = await new Blob(this.pieces as BlobPart[]).text();
    if (asked !== version) return;
    this.pieces = [];
    if (this.films) {
      const links = this.films;
      filmPages.set(links.id, { address: this.address, links });
      setTimeout(() => filmPages.delete(links.id), 6 * 60 * 60 * 1000);
      this.text=html.replace(/(?:panels|regular-staff)-film:([a-f0-9-]{36}\.[a-z0-9]+)/g,(marker,name)=>links.urls["panels-film:"+name]??links.urls["regular-staff-film:"+name]??marker);
    } else {
      this.text = html;
      keep(this.address, html, part.size);
    }
  }
}

export async function filedHtml(address: string, onSize?: (bytes: number) => void): Promise<string> {
  const read = new HtmlRead(address);
  for (;;) {
    const { html } = read;
    if (onSize && read.size !== null) {
      onSize(read.size);
      onSize = undefined;
    }
    if (html !== null) return html;
    if (read.tooLong) throw new Error("This HTML is too long to stand in a design.");
    await read.more();
  }
}

/** A sealed page cannot load a picture of Regular Staff, so the card gives it the bytes. */
export async function pictureData(address: string, signal: AbortSignal): Promise<string> {
  if (address.startsWith("data:")) return address;
  const answer = await clientFetch(address, { signal });
  if (!answer.ok) throw Object.assign(new Error(`file fetch failed: ${answer.status}`), isProxyAnswer(answer.status) && { code: "network" });
  return blobData(await answer.blob());
}

export function blobData(bytes: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(bytes);
  });
}
