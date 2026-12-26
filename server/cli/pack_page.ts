/** Put the files that a page names into the page, because a sealed page cannot load them. */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { address_names, replace_references } from '../files/cli/links.ts';
import { read_served_file } from '../files/cli/index.ts';
import { file_type } from '../files/mime.ts';
import { ARTIFACTS_DIRECTORY } from '../files/logic/ticket_folder.ts';
import type { Invocation } from './contracts.ts';

const DEPTH = 4;

/** A file in this Worker's own `artifacts/`, or a copy from the home. */
export async function read_page_file(
  inv: Invocation,
  ticket_id: string,
  address: string,
): Promise<Buffer | null> {
  const own = inv.environment.PLAN_TICKET_ARTIFACTS_DIR;
  const [, owner, folder, ...path] = address_names(address);
  if (own && address.startsWith('/files/tickets/') && owner === ticket_id) {
    const file = join(own, ...path);
    if (folder === ARTIFACTS_DIRECTORY && existsSync(file)) return readFile(file);
  }
  return read_served_file(inv, address).catch(() => null);
}

/** `address` is where the page stands. The addresses in it count from there. */
export async function pack_page(
  read: (address: string) => Promise<Buffer | null>,
  address: string,
  html: string,
  missing: Set<string>,
  /** The most characters that the files can add, also for a file that the page uses many times. */
  most = Infinity,
): Promise<string> {
  const packed = new Map<string, string | null>();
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
          missing.add(address_names(needed).at(-1)!);
          return null;
        }
        added += content.length;
        return content;
      },
      (link) => missing.add(link),
    );
  const data_address = async (needed: string, depth: number) => {
    const bytes = await read(needed);
    if (bytes === null) {
      missing.add(address_names(needed).at(-1)!);
      return null;
    }
    const nests = /\.(?:html?|css)$/i.test(needed) && depth < DEPTH;
    const content = nests ? Buffer.from(await pack(needed, bytes.toString(), depth + 1)) : bytes;
    return `data:${file_type(needed).mime};base64,${content.toString('base64')}`;
  };
  return pack(address, html, 0);
}
