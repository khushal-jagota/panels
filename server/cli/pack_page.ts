/** Put the files that a page names into the page, because a sealed page cannot load them. */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { address_names, replace_references } from '../files/cli/links.ts';
import { read_served_file } from '../files/cli/index.ts';
import { file_type } from '../files/mime.ts';
import { ARTIFACTS_DIRECTORY } from '../files/logic/ticket_folder.ts';
import type { Invocation } from './contracts.ts';

/** A page can name a page that names it again. */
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
  inv: Invocation,
  ticket_id: string,
  address: string,
  html: string,
  missing: Set<string>,
): Promise<string> {
  const packed = new Map<string, Promise<string | null>>();
  const pack = (from: string, source: string, depth: number): Promise<string> =>
    replace_references(
      from,
      source,
      (needed) => {
        if (!packed.has(needed)) packed.set(needed, data_address(needed, depth));
        return packed.get(needed)!;
      },
      (link) => missing.add(link),
    );
  const data_address = async (needed: string, depth: number) => {
    const bytes = await read_page_file(inv, ticket_id, needed);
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
