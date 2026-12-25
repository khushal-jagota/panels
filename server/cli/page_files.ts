/** Send the HTML files that a page shows, before the page. */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { file_address } from '../files/cli/links.ts';
import { read_served_file } from '../files/cli/index.ts';
import { ARTIFACTS_DIRECTORY } from '../files/logic/ticket_folder.ts';
import { filed_reference } from '../tickets/logic/proposal_parts/addresses.ts';
import type { Invocation } from './contracts.ts';
import { upload_message_files } from './message_attachments.ts';
import { pack_page } from './pack_page.ts';

/** A path on this machine. `artifacts/name` stands in this folder or in one above it. */
function local_file(file: string): string | null {
  if (file.startsWith('/files/')) return null;
  if (isAbsolute(file)) return existsSync(file) ? file : null;
  if (!file.startsWith(`${ARTIFACTS_DIRECTORY}/`)) return null;
  for (let folder = process.cwd(); ; folder = dirname(folder)) {
    if (existsSync(join(folder, file))) return join(folder, file);
    if (dirname(folder) === folder) return null;
  }
}

/** The files of the html and buttons blocks, also of those in sections, grids and views. */
function html_files(holder: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(holder)) for (const item of holder) html_files(item, found);
  else if (holder && typeof holder === 'object') {
    const { type, file, blocks, views } = holder as Record<string, unknown>;
    if ((type === 'html' || type === 'buttons') && typeof file === 'string') found.add(file);
    html_files(blocks, found);
    html_files(views, found);
  }
  return found;
}

export interface SentPageFiles {
  /** An upload ID for each path, or null for a file that was not found. */
  readonly files?: Record<string, string | null>;
  /** Files that the HTML names and that did not go into it. */
  readonly missing: readonly string[];
}
export async function send_page_files(
  inv: Invocation,
  holder: { kind: 'chief' | 'manager'; id: string },
  page: unknown,
): Promise<SentPageFiles> {
  const prefix = holder.kind === 'chief' ? '/files/chief/' : `/files/managers/${holder.id}/`;
  const files: Record<string, string | null> = {};
  const missing = new Set<string>();
  const temporary = await mkdtemp(join(inv.environment.TMPDIR || tmpdir(), 'panels-page-'));
  try {
    for (const file of html_files(page)) {
      const local = local_file(file);
      const address =
        file_address(local ? resolve(local) : file) ??
        (local && prefix + `${ARTIFACTS_DIRECTORY}/${encodeURIComponent(basename(local))}`);
      // The home has this copy already.
      if (address?.startsWith(prefix) && filed_reference(address.slice(prefix.length))) continue;
      /** A file beside the page comes from this machine, because the home can have an older one. */
      const read = async (needed: string): Promise<Buffer | null> => {
        const beside = address!.slice(0, address!.lastIndexOf('/') + 1);
        if (local && needed.startsWith(beside)) {
          const names = needed.slice(beside.length).split('/').map(decodeURIComponent);
          const path = join(dirname(local), ...names);
          if (existsSync(path)) return readFile(path);
        }
        return read_served_file(inv, needed).catch(() => null);
      };
      const html = address && (local ? await readFile(local) : await read(address));
      if (!html) {
        files[file] = null;
        continue;
      }
      const folder = await mkdtemp(join(temporary, 'file-'));
      const packed = join(folder, basename(local ?? decodeURIComponent(address)));
      await writeFile(packed, await pack_page(read, address, html.toString('utf8'), missing));
      [files[file]] = (await upload_message_files(inv, holder, randomUUID(), [packed])) as [string];
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { ...(Object.keys(files).length && { files }), missing: [...missing] };
}
