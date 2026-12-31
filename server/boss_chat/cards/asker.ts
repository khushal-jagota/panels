import { canonical_principal } from '../../agent_identity/data.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { CHIEF_ID } from '../../managers/supervisors.ts';

interface Page {
  readonly name: string;
  readonly path: string;
}
const page_url = (origin: string, { path }: Page) => `${origin}/#/workspace/${path}`;
const link = (origin: string | null, page: Page): string =>
  origin === null
    ? page.name
    : `[${page.name.replace(/[[\]]/g, '\\$&')}](${page_url(origin, page)})`;

export const ticket_link = (origin: string | null, ticket: { id: string; title: string }): string =>
  link(origin, { name: `Worker “${ticket.title}”`, path: ticket.id });

function page_of(sql: ReadSql, conversation_id: string): Page {
  const who = canonical_principal(sql, conversation_id);
  const title = (table: 'tickets' | 'managers') =>
    sql.get<{ title: string }>(`SELECT title FROM ${table} WHERE id=?`, [who!.id])!.title;
  if (who?.kind === 'ticket') return { name: `Worker “${title('tickets')}”`, path: who.id };
  if (who?.kind === 'manager' && who.id !== CHIEF_ID)
    return { name: `Manager “${title('managers')}”`, path: `manager/${who.id}` };
  return { name: 'The Boss', path: 'chief-of-staff' };
}
/** Who asks in this conversation, as a link to its page. */
export function asker(sql: ReadSql, conversation_id: string, origin: string | null): string {
  return link(origin, page_of(sql, conversation_id));
}
export const asker_url = (sql: ReadSql, conversation_id: string, origin: string): string =>
  page_url(origin, page_of(sql, conversation_id));
