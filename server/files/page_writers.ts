/** Who wrote the HTML that an agent shows. It can be the file of another agent. */
import { key_of, place_of, type PageWriter } from '../agent_access/pages.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { filed_reference } from '../tickets/logic/proposal_parts/addresses.ts';

/** The names under which a Worker filed this copy. */
const filed_names = (sql: ReadSql, ticket_id: string, stored_id: string): string[] =>
  sql
    .all<{ path: string }>(
      `SELECT path FROM ticket_filed_html WHERE ticket_id=? AND sha256=?
       UNION SELECT path FROM ticket_filed_files WHERE ticket_id=? AND stored_file_id=?`,
      [ticket_id, stored_id, ticket_id, stored_id],
    )
    .map(({ path }) => path);

const page_html_writers = (sql: ReadSql, { kind, id }: PageWriter, sha256: string) => {
  const row = sql.get<{ writers: string | null }>(
    'SELECT writers FROM manager_page_html WHERE manager_id=? AND sha256=?',
    [kind === 'chief' ? kind : id, sha256],
  );
  // A copy from before this was kept names nobody else.
  return row && (JSON.parse(row.writers ?? '[]') as (PageWriter | null)[]);
};

/** All writers of a kept copy, with the agent that shows it. */
export function copy_writers(
  sql: ReadSql,
  holder: PageWriter,
  stored_id: string,
  seen = new Set<string>(),
): (PageWriter | null)[] {
  const key = `${key_of(holder)} ${stored_id}`;
  if (seen.has(key)) return [];
  seen.add(key);
  if (holder.kind !== 'ticket')
    return [holder, ...(page_html_writers(sql, holder, stored_id) ?? [null])];
  const names = filed_names(sql, holder.id, stored_id);
  return names.length
    ? [holder, ...names.flatMap((name) => named_writers(sql, holder, name, seen))]
    : [holder, null];
}

/** The writers of the file that `holder` names. Null is a writer that nobody knows. */
export function named_writers(
  sql: ReadSql,
  holder: PageWriter,
  name: string,
  seen?: Set<string>,
): (PageWriter | null)[] {
  const place = place_of(name, holder);
  if (place === null) return [null];
  const stored_id = filed_reference(place.path);
  return stored_id === null ? [place.writer] : copy_writers(sql, place.writer, stored_id, seen);
}
