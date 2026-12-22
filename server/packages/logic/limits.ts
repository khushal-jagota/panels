/** Shared by Panels and the list service, so it imports no server code. */

/** Checked before Publish and again by the service. */
export const PACKAGE_MAX_BYTES = 256 * 1024;
export const PACKAGE_MAX_TICKET_TYPES = 20;
/** Of a type, a skill or an instruction file. */
export const NAME_MAX_LENGTH = 64;
/** Titles and lines have little room on a card and on the page. */
export const TEXT_LIMITS = {
  title: 40,
  line: 100,
  how_it_works: 200,
  responsible_for: 200,
  ticket_type_label: 40,
  ticket_type_line: 100,
  instruction_title: 40,
} as const;
/** No part of a package is nested as deep as this. */
const MAX_DEPTH = 32;

/** Very deep JSON parses, but it breaks each function that walks it. This one keeps its own list. */
export function is_nested_too_deep(value: unknown): boolean {
  let level: unknown[] = [value];
  for (let depth = 0; level.length; depth++) {
    if (depth > MAX_DEPTH) return true;
    level = level.flatMap((item) =>
      typeof item === 'object' && item !== null ? Object.values(item) : [],
    );
  }
  return false;
}
/**
 * One line that a card can show. A control character or half a character takes six bytes in JSON,
 * so this also keeps the size of the list within what its limits promise.
 */
export function is_plain_line(value: string): boolean {
  return !/[\p{Cc}\u2028\u2029]/u.test(value) && value.isWellFormed();
}
/** The text of a body, or null if it is larger than the limit, whatever its header says. */
export async function limited_text(
  body: ReadableStream<Uint8Array> | null,
  max_bytes: number,
): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  if (body)
    for (const reader = body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max_bytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  return new Blob(chunks as BlobPart[]).text();
}
