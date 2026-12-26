import { readFile, stat } from 'node:fs/promises';
import { pack_page } from '../../cli/pack_page.ts';
import { is_playlist } from '../mime.ts';
import { PACKED_BYTES } from './configuration.ts';
import type { ClosedPage } from './index.ts';

/** Put the files that a page names into it. `path_of` finds a file that the reader can open. */
export async function packed_page(
  address: string,
  html: string,
  path_of: (address: string) => string,
): Promise<ClosedPage> {
  const missing = new Set<string>();
  let room = PACKED_BYTES;
  const read = async (needed: string) => {
    if (is_playlist(needed)) return null;
    try {
      const path = path_of(needed);
      const { size } = await stat(path);
      if (size > room) return null;
      room -= size;
      return await readFile(path);
    } catch {
      return null;
    }
  };
  return { html: await pack_page(read, address, html, missing), misses: missing.size > 0 };
}
