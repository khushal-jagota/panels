import { readFile, stat } from 'node:fs/promises';
import { admitCommand } from '../core/authority/intake.ts';
import type { Principal } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { page_html } from '../managers/page_html.ts';
import { filed_reference } from '../tickets/logic/proposal_parts/addresses.ts';
import { read_filed_file } from '../tickets/proposal_files.ts';
import { address_names } from './cli/links.ts';
import { ARTIFACTS_DIRECTORY } from './logic/ticket_folder.ts';
import { resolveChiefFile, resolveFile } from './logic/paths.ts';

/** A file below `/files/` that this agent can read, or null. A file above `most_bytes` stays unread. */
export async function read_file_for_agent(
  database: Database,
  db_path: string,
  agent: Principal,
  address: string,
  most_bytes = Infinity,
): Promise<Buffer | 'too_large' | null> {
  const found = file_for_agent(database, db_path, agent, address);
  if (!found) return null;
  if ('html' in found) return Buffer.from(found.html);
  const read = async (path: string) =>
    (await stat(path)).size > most_bytes ? 'too_large' : readFile(path);
  try {
    return await read(found.file);
  } catch {
    return null;
  }
}
export function file_for_agent(
  database: Database,
  db_path: string,
  agent: Principal,
  address: string,
) {
  const [family, ...names] = address_names(address);
  try {
    if (family === 'chief') return { file: resolveChiefFile(db_path, names.join('/')) };
    const [owner, ...rest] = names;
    const path = rest.join('/');
    const kind = family === 'tickets' ? 'ticket' : 'manager';
    const stored_id = filed_reference(path);
    const kept = database.read((sql) => {
      admitCommand(
        sql,
        agent,
        'GET',
        `/files/${family}/:${kind}_id/*`,
        {
          [`${kind}_id`]: owner!,
          '*': path,
        },
        {},
      );
      if (kind === 'manager') {
        const html = page_html(sql, owner!, path);
        return html === null ? null : { html };
      }
      return stored_id && read_filed_file(sql, db_path, owner!, stored_id);
    });
    return (
      kept || {
        file: resolveFile(
          db_path,
          kind,
          owner!,
          path,
          kind === 'manager' && agent.kind === 'ticket' ? ARTIFACTS_DIRECTORY : '',
        ),
      }
    );
  } catch {
    return null;
  }
}
