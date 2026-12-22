/** The HTML of a part or a design. Its address never gets other content, so one read is enough. */
import { clientFetch } from "../clientIdentity";
import { fetchJson } from "../api";
import { FILE_PART_QUERY, type FilePart } from "../../../../server/files/contracts.ts";

const KEPT = 12;
const reads = new Map<string, Promise<string>>();

function bytesOf(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0));
}

const dataOf = (address: string): string => decodeURIComponent(address.slice(address.indexOf(",") + 1));

async function readWhole(address: string): Promise<string> {
  // The sample of a part that nobody filed yet holds its own content.
  if (address.startsWith("data:")) return dataOf(address);
  const pieces: Uint8Array[] = [];
  for (let from = 0, size = 1; from < size;) {
    const part: FilePart = await fetchJson<FilePart>(`${address}?${FILE_PART_QUERY}=${from}`);
    const piece = bytesOf(part.base64);
    pieces.push(piece);
    from += piece.length;
    // An empty piece would never end the read.
    size = piece.length ? part.size : 0;
  }
  return new Blob(pieces as BlobPart[]).text();
}

export function filedHtml(address: string): Promise<string> {
  const kept = reads.get(address);
  if (kept) return kept;
  const read = readWhole(address);
  reads.set(address, read);
  read.catch(() => reads.delete(address));
  for (const old of reads.keys()) if (reads.size > KEPT) reads.delete(old);
  return read;
}

/** A sealed page cannot load a picture of Panels, so the card gives it the bytes. */
export async function pictureData(address: string): Promise<string> {
  if (address.startsWith("data:")) return address;
  const answer = await clientFetch(address);
  if (!answer.ok) throw new Error(`file fetch failed: ${answer.status}`);
  const bytes = await answer.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(bytes);
  });
}
