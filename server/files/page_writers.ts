/** Who wrote a file. It can stand in the folder of another agent. */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { PageWriter, Writers } from '../agent_access/contracts.ts';
import { key_of, place_of, type NamedPlace } from '../agent_access/pages.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { current_manager_id } from '../managers/id_replacements.ts';
import { reviewedStage } from '../shared/agentReviewer.ts';
import type { Principal } from '../shared/identity.ts';
import { filed_reference } from '../tickets/logic/proposal_parts/addresses.ts';
import { resolveFile } from './logic/paths.ts';

/** The agent behind a command. The User is no agent. */
export function agent_of({ kind, id }: Principal): Writers {
  if (kind === 'owner') return [];
  if (kind === 'chief') return [{ kind, id: '' }];
  if (kind === 'ticket' || kind === 'manager') return [{ kind, id }];
  return [kind === 'reviewer' ? { kind: 'ticket', id: reviewedStage(id).ticket_id } : null];
}

/**
 * Remember who wrote a content into the folder of `holder`. `content_id` is the SHA-256 of it, or
 * the ID of a kept copy. Another content in the same file is the holder's own again.
 */
export function keep_writers(
  tx: TransactionSql,
  holder: PageWriter,
  content_id: string,
  byte_count: number,
  writers: Writers,
): void {
  for (const writer of writers)
    if (writer === null || key_of(writer) !== key_of(holder))
      tx.run('INSERT OR IGNORE INTO file_writers VALUES(?,?,?,?)', [
        key_of(holder),
        content_id,
        byte_count,
        JSON.stringify(writer),
      ]);
}

/** A second name of a kept copy has the same writers. */
export const copy_file_writers = (
  tx: TransactionSql,
  holder: PageWriter,
  content_id: string,
  next_id: string,
): void =>
  void tx.run(
    `INSERT OR IGNORE INTO file_writers
     SELECT folder,?,byte_count,writer FROM file_writers WHERE folder=? AND content_id=?`,
    [next_id, key_of(holder), content_id],
  );

const other_writers = (sql: ReadSql, holder: PageWriter, content_id: string) =>
  sql
    .all<{ writer: string }>('SELECT writer FROM file_writers WHERE folder=? AND content_id=?', [
      key_of(holder),
      content_id,
    ])
    .map(({ writer }) => JSON.parse(writer) as PageWriter | null);

/** All writers of a file as it is now, with the owner of its folder. */
export function file_writers(
  sql: ReadSql,
  db_path: string,
  { writer: holder, path }: NamedPlace,
): Writers {
  const sizes = sql.all<{ byte_count: number }>(
    'SELECT DISTINCT byte_count FROM file_writers WHERE folder=?',
    [key_of(holder)],
  );
  // No command writes into the folder of The Boss.
  if (!sizes.length || holder.kind === 'chief') return [holder];
  try {
    const file = resolveFile(db_path, holder.kind, holder.id, path);
    const { size } = statSync(file);
    if (!sizes.some(({ byte_count }) => byte_count === size)) return [holder];
    const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
    return [holder, ...other_writers(sql, holder, sha256)];
  } catch {
    // There is no such file.
    return [holder];
  }
}

/** All writers of a copy of a page in a message. `holder` is the agent that sent the message. */
export const message_page_writers = (
  sql: ReadSql,
  holder: PageWriter,
  copy_id: string,
): Writers => [holder, ...other_writers(sql, holder, copy_id)];

/** The names under which a Worker filed this copy. */
const filed_names = (sql: ReadSql, ticket_id: string, stored_id: string): string[] =>
  sql
    .all<{ path: string }>(
      `SELECT path FROM ticket_filed_html WHERE ticket_id=? AND sha256=?
       UNION SELECT path FROM ticket_filed_files WHERE ticket_id=? AND stored_file_id=?`,
      [ticket_id, stored_id, ticket_id, stored_id],
    )
    .map(({ path }) => path);

const holds_page_html = (sql: ReadSql, { kind, id }: PageWriter, sha256: string) =>
  sql.get('SELECT 1 FROM manager_page_html WHERE manager_id=? AND sha256=?', [
    kind === 'chief' ? kind : id,
    sha256,
  ]);

/** All writers of a kept copy, with the agent that shows it. */
export function copy_writers(
  sql: ReadSql,
  holder: PageWriter,
  stored_id: string,
  seen = new Set<string>(),
): Writers {
  const key = `${key_of(holder)} ${stored_id}`;
  if (seen.has(key)) return [];
  seen.add(key);
  const writers = [holder, ...other_writers(sql, holder, stored_id)];
  if (holder.kind !== 'ticket')
    return holds_page_html(sql, holder, stored_id) ? writers : [...writers, null];
  const names = filed_names(sql, holder.id, stored_id);
  if (!names.length) return [...writers, null];
  // An older copy has only its name.
  return [...writers, ...names.flatMap((name) => named_writers(sql, null, holder, name, seen))];
}

/** The writers of the file that `holder` names. */
export function named_writers(
  sql: ReadSql,
  /** Null for a name from before: its file can be another one now. */
  db_path: string | null,
  holder: PageWriter,
  name: string,
  seen?: Set<string>,
): Writers {
  const place = place_of(name, holder);
  if (place === null) return [null];
  const { kind, id } = place.writer;
  const writer = kind === 'manager' ? { kind, id: current_manager_id(sql, id) } : place.writer;
  const stored_id = filed_reference(place.path);
  if (stored_id !== null) return copy_writers(sql, writer, stored_id, seen);
  return db_path === null ? [writer] : file_writers(sql, db_path, { writer, path: place.path });
}
