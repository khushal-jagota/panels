import { film_key, film_marker, film_name } from '../files/film_copies.ts';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { copy_served_file } from '../files/cli/index.ts';
import { upload_message_files } from './message_attachments.ts';
import type { Invocation } from './contracts.ts';

/** A page and its films travel in the same filing. Only the files on its own list go with it. */
export function upload_films(
  inv: Invocation,
  holder: { kind: string; id: string },
  temporary: string,
  page: string,
  files: Record<string, string | null>,
  local: (needed: string) => string | null,
) {
  return async (needed: string) => {
    let path = local(needed);
    if (!path) {
      const folder = await mkdtemp(join(temporary, 'film-'));
      try {
        path = (await copy_served_file(inv, needed, folder, Infinity)).path;
      } catch {
        return null;
      }
    }
    const name = film_name(needed);
    const [id] = await upload_message_files(
      inv,
      holder,
      randomUUID(),
      [path],
      holder.kind === 'ticket',
    );
    files[film_key(page) + name] = id;
    return film_marker(name);
  };
}
