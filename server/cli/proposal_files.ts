/** Send the HTML, images and files that a proposal names, before its text. */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ARTIFACTS_DIRECTORY } from '../files/logic/ticket_folder.ts';
import { local_reference } from '../tickets/logic/proposal_parts/addresses.ts';
import type { ProposalStructure } from '../tickets/logic/proposal_parts/contracts.ts';
import { named_files, send_html_apart } from '../tickets/logic/proposal_parts/filing.ts';
import type { Invocation } from './contracts.ts';
import { send } from './http.ts';
import { upload_message_files } from './message_attachments.ts';

/** `artifacts/name` in this folder or in one above it, because a Worker often works in `worktree/`. */
function find_artifact(path: string): string | null {
  if (!path.startsWith(`${ARTIFACTS_DIRECTORY}/`)) return null;
  for (let folder = process.cwd(); ; folder = dirname(folder)) {
    const candidate = join(folder, path);
    if (existsSync(candidate)) return candidate;
    if (dirname(folder) === folder) return null;
  }
}

/** The body to file. Free text goes as it is, and the home checks everything else. */
export async function send_proposal_files(
  inv: Invocation,
  ticket_id: string,
  body: string,
): Promise<{ body: string; files?: Record<string, string> }> {
  if (!/^===\s*[\w-]/m.test(body)) return { body };
  const ticket = await send(inv, 'GET', `/api/tickets/${ticket_id}/worker-self`);
  const stage = ticket.workflow.stages.find((s: { id: string }) => s.id === ticket.stage);
  if (!stage?.structure) return { body };
  const structure = stage.structure as ProposalStructure;
  const apart = send_html_apart(structure, body);
  const files: Record<string, string> = {};
  const temporary = await mkdtemp(join(inv.environment.TMPDIR || tmpdir(), 'panels-proposal-'));
  try {
    for (const reference of named_files(structure, apart.text)) {
      const path = local_reference(ticket_id, reference);
      const html = apart.html.get(path);
      let file = find_artifact(path);
      if (html !== undefined) await writeFile((file = join(temporary, path)), html);
      // The home says which files it does not have, together with every other problem.
      if (file === null) continue;
      [files[path]] = await upload_message_files(
        inv,
        { kind: 'ticket', id: ticket_id },
        randomUUID(),
        [file],
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { body: apart.text, files };
}
