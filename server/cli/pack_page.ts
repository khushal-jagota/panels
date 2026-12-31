/** Pack the page and keep references to the media that its reader can load separately. */
import { picture_attributes, is_picture, type PageFile } from '../files/page_pictures.ts';
import { readFile } from 'node:fs/promises';
import { address_names, replace_references } from '../files/cli/links.ts';
import { read_served_file } from '../files/cli/index.ts';
import { file_inside } from '../files/logic/paths.ts';
import { file_type } from '../files/mime.ts';
import { ARTIFACTS_DIRECTORY } from '../files/logic/ticket_folder.ts';
import type { Invocation } from './contracts.ts';

const DEPTH = 4;

/** A file in this Worker's own `artifacts/`, or a copy from the home. */
export function local_page_file(inv: Invocation, ticket_id: string, address: string) {
  const own = inv.environment.REGULAR_STAFF_TICKET_ARTIFACTS_DIR;
  const [, owner, folder, ...path] = address_names(address);
  return own &&
    address.startsWith('/files/tickets/') &&
    owner === ticket_id &&
    folder === ARTIFACTS_DIRECTORY
    ? file_inside(own, path.join('/'))
    : null;
}
export async function read_page_file(
  inv: Invocation,
  ticket_id: string,
  address: string,
): Promise<Buffer | null> {
  const file = local_page_file(inv, ticket_id, address);
  if (file) return readFile(file);
  return read_served_file(inv, address).catch(() => null);
}

/** How much the files of a page can add, and which files were too large for that. */
export interface PackLimit {
  /** In characters of the packed page, also for a file that the page uses many times. */
  readonly most: number;
  readonly too_large: Set<string>;
}

/** `address` is where the page stands. The addresses in it count from there. */
export async function pack_page(
  /** `most_bytes` is the largest file that still fits. The reader leaves a larger one unread. */
  read: (address: string, most_bytes: number) => Promise<Buffer | 'too_large' | null>,
  address: string,
  html: string,
  missing: Set<string>,
  { most, too_large }: PackLimit = { most: Infinity, too_large: missing },
  film?: (address: string, room: number) => Promise<PageFile | undefined | null | 'too_large'>,
): Promise<string> {
  const packed = new Map<string, string | null>();
  const media = new Map<string, PageFile>();
  let added = 0;
  const pack = (from: string, source: string, depth: number): Promise<string> =>
    replace_references(
      from,
      source,
      async (needed) => {
        if (!packed.has(needed)) {
          // A file can name itself, also through another file. That name stays as it is.
          packed.set(needed, null);
          packed.set(needed, await data_address(needed, depth));
        }
        const content = packed.get(needed)!;
        if (content === null) return null;
        if (added + content.length > most) {
          too_large.add(address_names(needed).at(-1)!);
          return null;
        }
        added += content.length;
        return content;
      },
      (link) => missing.add(link),
      (value, attributes) =>
        media.has(value) ? picture_attributes(attributes, media.get(value)?.picture) : '',
    );
  const data_address = async (needed: string, depth: number) => {
    const name = address_names(needed).at(-1)!;
    if (film && depth === 0 && (is_picture(name) || file_type(name).mime.startsWith('video/'))) {
      const kept = await film(needed, Math.floor((most - added) / 4) * 3);
      if (kept === 'too_large') {
        too_large.add(name);
        return null;
      }
      if (kept === null) {
        missing.add(name);
        return null;
      }
      if (kept) {
        media.set(kept.marker, kept);
        return kept.marker;
      }
    }
    const start = `data:${file_type(needed).mime};base64,`;
    // Base64 writes each three bytes as four characters.
    const room = () => Math.floor((most - added - start.length) / 4) * 3;
    const nests = /\.(?:html?|css)$/i.test(needed) && depth < DEPTH;
    // The size of a file that holds other files is known only after they are in it.
    const bytes = await read(needed, nests ? Infinity : room());
    if (bytes === null) {
      missing.add(name);
      return null;
    }
    const content =
      nests && bytes !== 'too_large'
        ? Buffer.from(await pack(needed, bytes.toString(), depth + 1))
        : bytes;
    if (content === 'too_large' || content.length > room()) {
      too_large.add(name);
      return null;
    }
    return start + content.toString('base64');
  };
  return pack(address, html, 0);
}
