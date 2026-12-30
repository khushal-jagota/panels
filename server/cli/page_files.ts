/** Send the HTML files that a page shows, before the page. */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { file_address, is_of_another } from '../files/cli/links.ts';
import { read_served_file } from '../files/cli/index.ts';
import { ARTIFACTS_DIRECTORY } from '../files/logic/ticket_folder.ts';
import { filed_reference } from '../tickets/logic/proposal_parts/addresses.ts';
import type { Invocation } from './contracts.ts';
import { upload_message_files } from './message_attachments.ts';
import { upload_films } from './page_films.ts';
import { pack_page } from './pack_page.ts';
import { write_temporary_file } from './temporary_file.ts';

/**
 * A path on this machine. `artifacts/name` stands in this folder or in one above it, but not in the
 * folder of another agent: that file has a link.
 */
function local_file(holder: Holder, file: string): string | null {
  if (file.startsWith('/files/')) return null;
  if (isAbsolute(file)) return existsSync(file) ? file : null;
  if (!file.startsWith(`${ARTIFACTS_DIRECTORY}/`)) return null;
  for (let folder = process.cwd(); ; folder = dirname(folder)) {
    const found = join(folder, file);
    if (existsSync(found))
      return is_of_another(found, files_prefix(holder).slice('/files/'.length)) ? null : found;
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
type Holder = { kind: 'chief' | 'manager'; id: string };
const files_prefix = (holder: Holder) =>
  holder.kind === 'chief' ? '/files/chief/' : `/files/managers/${holder.id}/`;

/** The HTML with the pictures, styles and scripts that it names, or null for no such file. */
export async function packed_page(
  inv: Invocation,
  holder: Holder,
  file: string,
  missing: Set<string>,
  filing?: { temporary: string; files: Record<string, string | null> },
): Promise<{ name: string; html: string } | null> {
  const local = local_file(holder, file);
  const address = address_of(holder, file, local);
  if (!address) return null;
  /** A file beside the page comes from this machine, because the home can have an older one. */
  const beside_page = (needed: string) => {
    const beside = address.slice(0, address.lastIndexOf('/') + 1);
    if (local && needed.startsWith(beside)) {
      const names = needed.slice(beside.length).split('/').map(decodeURIComponent);
      const path = join(dirname(local), ...names);
      if (existsSync(path)) return path;
    }
    return null;
  };
  const read = async (needed: string) => {
    const path = beside_page(needed);
    if (path) return readFile(path);
    return read_served_file(inv, needed).catch(() => null);
  };
  const html = await (local ? readFile(local) : read(address));
  if (!html) return null;
  return {
    name: basename(local ?? decodeURIComponent(address)),
    html: await pack_page(
      read,
      address,
      html.toString('utf8'),
      missing,
      undefined,
      filing && upload_films(inv, holder, filing.temporary, file, filing.files, beside_page),
    ),
  };
}

const address_of = (holder: Holder, file: string, local: string | null) =>
  file_address(local ? resolve(local) : file) ??
  (local && files_prefix(holder) + `${ARTIFACTS_DIRECTORY}/${encodeURIComponent(basename(local))}`);

export async function send_page_files(
  inv: Invocation,
  holder: Holder,
  page: unknown,
): Promise<SentPageFiles> {
  const prefix = files_prefix(holder);
  const files: Record<string, string | null> = {};
  const missing = new Set<string>();
  const temporary = await mkdtemp(join(inv.environment.TMPDIR || tmpdir(), 'panels-page-'));
  try {
    for (const file of html_files(page)) {
      const address = address_of(holder, file, local_file(holder, file));
      // The home has this copy already.
      if (address?.startsWith(prefix) && filed_reference(address.slice(prefix.length))) continue;
      const packed = await packed_page(inv, holder, file, missing, { temporary, files });
      if (!packed) {
        files[file] = null;
        continue;
      }
      const path = await write_temporary_file(temporary, 'file-', packed.name, packed.html);
      [files[file]] = (await upload_message_files(inv, holder, randomUUID(), [path])) as [string];
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { ...(Object.keys(files).length && { files }), missing: [...missing] };
}
