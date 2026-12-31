/** Send the HTML, images and files that a proposal names, before its text. */
import { constants } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { file_inside } from '../files/logic/paths.ts';
import { ARTIFACTS_DIRECTORY } from '../files/logic/ticket_folder.ts';
import { FILE_PART_BYTES } from '../files/contracts.ts';
import { address_names, file_address, is_of_another } from '../files/cli/links.ts';
import {
  filed_reference,
  local_reference,
  whole_reference,
} from '../tickets/logic/proposal_parts/addresses.ts';
import { holds_content, LONG_TEXT, shown_kind } from '../tickets/logic/proposal_parts/content.ts';
import {
  ANYTHING,
  shape_of,
  type ProposalStructure,
} from '../tickets/logic/proposal_parts/contracts.ts';
import { change_references } from '../tickets/logic/proposal_parts/filing.ts';
import type { Invocation } from './contracts.ts';
import { send } from './http.ts';
import { upload_message_files } from './message_attachments.ts';
import { upload_films } from './page_films.ts';
import { pack_page, read_page_file, local_page_file } from './pack_page.ts';
import { write_temporary_file } from './temporary_file.ts';

/**
 * `artifacts/name` in the Worker's own folder, else in this folder or in one above it, but not in
 * the folder of another agent: that file has a link. The real file must be in that `artifacts/`.
 */
export function find_artifact(inv: Invocation, ticket_id: string, path: string): string | null {
  if (!path.startsWith(`${ARTIFACTS_DIRECTORY}/`)) return null;
  const own = inv.environment.REGULAR_STAFF_TICKET_ARTIFACTS_DIR;
  const name = path.slice(ARTIFACTS_DIRECTORY.length + 1);
  const in_own = own && file_inside(own, name);
  if (in_own) return in_own;
  for (let folder = process.cwd(); ; folder = dirname(folder)) {
    const candidate = file_inside(join(folder, ARTIFACTS_DIRECTORY), name);
    if (candidate) return is_of_another(candidate, `tickets/${ticket_id}/`) ? null : candidate;
    if (dirname(folder) === folder) return null;
  }
}

export interface ProposalToFile {
  readonly body: string;
  /** An upload ID for each path, or null for a file that was not found. */
  readonly files?: Record<string, string | null>;
  /** Files that a page names and that did not go into it. */
  readonly missing?: readonly string[];
}
/**
 * The body to file, after the files that it needs. The text then names each one by its path, so it
 * stays small on its way from another machine. The home checks everything else.
 */
export async function send_proposal_files(
  inv: Invocation,
  ticket_id: string,
  body: string,
  /** The parts of the card that comes with this text. The home checks them. */
  new_parts?: ProposalStructure,
): Promise<ProposalToFile> {
  const written = new Map<string, string>();
  const named = new Set<string>();
  let text = body;
  // Words alone need no file, whatever the shape is.
  if (/^\s*===/m.test(body) || holds_content(body)) {
    const ticket = await send(inv, 'GET', `/api/tickets/${ticket_id}/worker-self`);
    const stage = ticket.workflow.stages.find((s: { id: string }) => s.id === ticket.stage);
    // The Worker can go back from its own parts to one text, which has no headings.
    const structure =
      new_parts ?? (stage.structure && /^===/m.test(body) ? shape_of(stage) : ANYTHING);
    text = change_references(structure, body, {
      html(html, path) {
        written.set(path, html);
        return path;
      },
      file(reference, { kind }) {
        const path = local_reference(ticket_id, reference);
        if (!filed_reference(path) && (kind !== 'anything' || shown_kind(path))) named.add(path);
        return null;
      },
    });
  }
  const long = Buffer.byteLength(text) > FILE_PART_BYTES;
  if (!written.size && !named.size && !long) return { body };
  const files: Record<string, string | null> = {};
  const missing = new Set<string>();
  const read_page = (address: string) => read_page_file(inv, ticket_id, address);
  const temporary = await mkdtemp(join(inv.environment.TMPDIR || tmpdir(), 'panels-proposal-'));
  const films = (page: string) =>
    upload_films(inv, { kind: 'ticket', id: ticket_id }, temporary, page, files, (needed) =>
      local_page_file(inv, ticket_id, needed),
    );
  const send_file = async (path: string, file: string) => {
    [files[path]] = (await upload_message_files(
      inv,
      { kind: 'ticket', id: ticket_id },
      randomUUID(),
      [file],
      true,
    )) as [string];
  };
  const send_bytes = async (path: string, name: string, content: string | Buffer) => {
    await send_file(path, await write_temporary_file(temporary, 'file-', name, content));
  };
  try {
    if (long) await send_bytes(LONG_TEXT, 'proposal.md', text);
    for (const [path, html] of written) {
      const address = `/files/tickets/${ticket_id}/${path}`;
      await send_bytes(
        path,
        path,
        await pack_page(read_page, address, html, missing, undefined, films(path)),
      );
    }
    for (const path of named) {
      const own = find_artifact(inv, ticket_id, path);
      const address = file_address(whole_reference(ticket_id, path));
      const is_page = shown_kind(path) === 'HTML';
      if (own && !is_page) {
        await send_file(path, own);
        continue;
      }
      const bytes = own ? await readFile(own) : address && (await read_page(address));
      // The home names it together with every other problem.
      if (!bytes) {
        if (address) files[path] = null;
        continue;
      }
      // A longer text does not fit in memory here. Such a page goes as it is.
      const packs = is_page && address && bytes.length <= constants.MAX_STRING_LENGTH;
      await send_bytes(
        path,
        basename(own ?? address_names(address!).at(-1)!),
        packs
          ? await pack_page(
              read_page,
              address,
              bytes.toString('utf8'),
              missing,
              undefined,
              films(path),
            )
          : bytes,
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { body: long ? 'The text is in a file.' : text, files, missing: [...missing] };
}
