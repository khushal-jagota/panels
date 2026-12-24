/** Send the HTML, images and files that a proposal names, before its text. */
import { constants } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ARTIFACTS_DIRECTORY } from '../files/logic/ticket_folder.ts';
import { FILE_PART_BYTES } from '../files/contracts.ts';
import { address_names, file_address } from '../files/cli/links.ts';
import { filed_reference, local_reference } from '../tickets/logic/proposal_parts/addresses.ts';
import type { ProposalStructure } from '../tickets/logic/proposal_parts/contracts.ts';
import { named_files, send_html_apart } from '../tickets/logic/proposal_parts/filing.ts';
import {
  image_line,
  is_shown_file,
  LONG_TEXT,
  map_shown_content,
  page_name,
} from '../tickets/logic/proposal_parts/shown_content.ts';
import type { Invocation } from './contracts.ts';
import { fail_validation, send } from './http.ts';
import { upload_message_files } from './message_attachments.ts';
import { pack_page, read_page_file } from './pack_page.ts';

/** `artifacts/name` in the Worker's own folder, else in this folder or in one above it. */
function find_artifact(inv: Invocation, path: string): string | null {
  if (!path.startsWith(`${ARTIFACTS_DIRECTORY}/`)) return null;
  const own = inv.environment.PLAN_TICKET_ARTIFACTS_DIR;
  const in_own = own && join(own, path.slice(ARTIFACTS_DIRECTORY.length + 1));
  if (in_own && existsSync(in_own)) return in_own;
  for (let folder = process.cwd(); ; folder = dirname(folder)) {
    const candidate = join(folder, path);
    if (existsSync(candidate)) return candidate;
    if (dirname(folder) === folder) return null;
  }
}

export interface ProposalToFile {
  readonly body: string;
  readonly files?: Record<string, string>;
  /** Files that a page names and that did not go into it. */
  readonly missing?: readonly string[];
}
/** The body to file, after the files that it needs. The home checks everything else. */
export async function send_proposal_files(
  inv: Invocation,
  ticket_id: string,
  body: string,
): Promise<ProposalToFile> {
  if (!/^===\s*[\w-]/m.test(body)) return send_shown_content(inv, ticket_id, body);
  const ticket = await send(inv, 'GET', `/api/tickets/${ticket_id}/worker-self`);
  const stage = ticket.workflow.stages.find((s: { id: string }) => s.id === ticket.stage);
  if (!stage?.structure) return send_shown_content(inv, ticket_id, body);
  const structure = stage.structure as ProposalStructure;
  const apart = send_html_apart(structure, body);
  const files: Record<string, string> = {};
  const temporary = await mkdtemp(join(inv.environment.TMPDIR || tmpdir(), 'panels-proposal-'));
  try {
    for (const reference of named_files(structure, apart.text)) {
      const path = local_reference(ticket_id, reference);
      const html = apart.html.get(path);
      let file = find_artifact(inv, path);
      if (html !== undefined) await writeFile((file = join(temporary, path)), html);
      // The home says which files it does not have, together with every other problem.
      if (file === null) continue;
      [files[path]] = await upload_message_files(
        inv,
        { kind: 'ticket', id: ticket_id },
        randomUUID(),
        [file],
        true,
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { body: apart.text, files };
}

/**
 * Send what a free text shows: its HTML, and the files on an image line. The text then names each
 * one by its path, so it stays small on its way from another machine.
 */
async function send_shown_content(
  inv: Invocation,
  ticket_id: string,
  body: string,
): Promise<ProposalToFile> {
  const written: string[] = [];
  const named = new Map<string, string>();
  const text = map_shown_content(body, {
    html(html) {
      written.push(html);
      return image_line(page_name(html), written_path(written.length));
    },
    file(reference, _name, line) {
      const local = local_reference(ticket_id, reference);
      if (is_shown_file(local) && !filed_reference(local)) {
        const address = /^artifacts\//.test(local)
          ? file_address(`/files/tickets/${ticket_id}/${local}`)
          : file_address(reference);
        if (address) named.set(local, address);
      }
      return line;
    },
  });
  const long = Buffer.byteLength(text) > FILE_PART_BYTES;
  if (!written.length && !named.size && !long) return { body };
  const files: Record<string, string> = {};
  const missing = new Set<string>();
  const temporary = await mkdtemp(join(inv.environment.TMPDIR || tmpdir(), 'panels-proposal-'));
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
    const folder = await mkdtemp(join(temporary, 'file-'));
    await writeFile(join(folder, name), content);
    await send_file(path, join(folder, name));
  };
  try {
    if (long) await send_bytes(LONG_TEXT, 'proposal.md', text);
    for (const [index, html] of written.entries()) {
      const path = written_path(index + 1);
      const page = await pack_page(
        inv,
        ticket_id,
        `/files/tickets/${ticket_id}/${path}`,
        html,
        missing,
      );
      await send_bytes(path, path, page);
    }
    for (const [path, address] of named) {
      const own = find_artifact(inv, path);
      const name = address_names(address).at(-1)!;
      if (own && !/\.html?$/i.test(path)) {
        await send_file(path, own);
        continue;
      }
      const bytes = own ? await readFile(own) : await read_page_file(inv, ticket_id, address);
      if (!bytes)
        fail_validation(
          inv,
          `Not filed. ${path} was not found. Save the file in artifacts/ first, then file the text again.`,
        );
      await send_bytes(path, name, await packed_bytes(inv, ticket_id, address, bytes, missing));
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { body: long ? 'The text is in a file.' : text, files, missing: [...missing] };
}
const written_path = (number: number) => `written-html-${number}.html`;
async function packed_bytes(
  inv: Invocation,
  ticket_id: string,
  address: string,
  bytes: Buffer,
  missing: Set<string>,
): Promise<string | Buffer> {
  // A longer text does not fit in memory here. Such a page goes as it is.
  if (!/\.html?$/i.test(address) || bytes.length > constants.MAX_STRING_LENGTH) return bytes;
  return pack_page(inv, ticket_id, address, bytes.toString('utf8'), missing);
}
