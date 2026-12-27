/** What the User saw of each proposal. Panels clears these files after seven days. */
import { clean_text } from '../secrets.ts';
import { readdirSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LAUNCH_TOKEN_ENVIRONMENT_NAME,
  UNIDENTIFIED_LAUNCH_TOKEN,
} from '../../agent_identity/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import { resolveFile } from '../../files/logic/paths.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../../lifecycle/owned_processes.ts';
import { read_filed_texts } from '../../tickets/data/filed_texts.ts';
import { linked_files } from '../../tickets/logic/proposal_parts/linked_files.ts';
import { read_filed_file } from '../../tickets/proposal_files.ts';
import type { WorkProposal } from './contracts.ts';

const PICTURES = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const TEXTS = new Set(['.html', '.md', '.txt', '.svg']);
const PICTURE_LIMIT_SECONDS = 120;

export interface ProposalFiles {
  readonly texts: readonly { readonly path: string; readonly text: string }[];
  readonly pictures: readonly { readonly name: string; readonly bytes: Uint8Array }[];
}
export interface ProposalFilesContext {
  readonly database: Database;
  readonly db_path: string;
  /** Where this server answers, for the command that takes a picture of a card. */
  readonly server_url: string;
  readonly one_shot_children: OwnedOneShotChildren;
}
export async function read_proposal_files(
  context: ProposalFilesContext,
  ticket_id: string,
  { field, text }: WorkProposal,
): Promise<ProposalFiles> {
  const { database, db_path } = context;
  const texts: { path: string; text: string }[] = [];
  const pictures: { name: string; bytes: Uint8Array }[] = [];
  let changed = false;
  const add = (path: string, read: () => Buffer) => {
    const kind = extname(path).toLowerCase();
    try {
      if (TEXTS.has(kind)) {
        const original = read().toString('utf8');
        const text = clean_text(original);
        changed ||= text !== original;
        texts.push({ path: clean_text(path), text });
      } else if (PICTURES.has(kind))
        pictures.push({ name: `${field}-${basename(path)}`, bytes: read() });
    } catch {
      // The file is gone. An old Ticket has only its text.
    }
  };
  const filed = database.read((sql) => read_filed_texts(sql, ticket_id).get(field));
  for (const { path, id } of [
    ...(filed?.html ?? []).map(({ path, sha256 }) => ({ path, id: sha256 })),
    ...(filed?.files ?? []).map(({ path, stored_file_id }) => ({ path, id: stored_file_id })),
  ]) {
    const found = database.read((sql) => read_filed_file(sql, db_path, ticket_id, id));
    if (found)
      add('html' in found && !extname(path) ? `${path}.html` : path, () =>
        'html' in found ? Buffer.from(found.html) : readFileSync(found.file),
      );
  }
  for (const path of linked_files(ticket_id, text))
    add(path, () => readFileSync(resolveFile(db_path, 'ticket', ticket_id, path, 'artifacts')));
  if (filed && !changed && clean_text(filed.text) === filed.text)
    pictures.push(...(await card_pictures(context, ticket_id, field)));
  return { texts, pictures };
}

/** Only a machine with the browser for previews can take one. Elsewhere the text is enough. */
async function card_pictures(
  { server_url, one_shot_children }: ProposalFilesContext,
  ticket_id: string,
  field: string,
): Promise<ProposalFiles['pictures']> {
  const out = mkdtempSync(join(tmpdir(), 'proposal-picture-'));
  try {
    const cli = fileURLToPath(new URL('../../cli/main.ts', import.meta.url));
    const child = one_shot_children.spawn(
      process.execPath,
      [cli, 'ticket', 'preview', ticket_id, '--field', field, '--out', out],
      {
        env: {
          ...process.env,
          PLAN_SERVER_URL: server_url,
          [LAUNCH_TOKEN_ENVIRONMENT_NAME]: UNIDENTIFIED_LAUNCH_TOKEN,
        },
        stdio: 'ignore',
      },
    );
    const timer = setTimeout(() => signal_child(child, 'SIGKILL'), PICTURE_LIMIT_SECONDS * 1000);
    await child_lifetime(child).exited;
    clearTimeout(timer);
    if (child.exitCode !== 0) return [];
    return readdirSync(out)
      .filter((name) => PICTURES.has(extname(name)))
      .map((name) => ({ name: `${field}-${name}`, bytes: readFileSync(join(out, name)) }));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
