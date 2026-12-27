/** The further repositories of a Ticket. Its main one is always the main one of its Project. */
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { ProjectRepository } from '../../projects/contracts.ts';
import { read_project_repositories } from '../../projects/data/repositories.ts';
import type { TicketRepository } from '../contracts.ts';

/**
 * The Tickets whose Worker never started. A started Worker can have a checkout of its project.
 * A start that is taken back leaves its workspace row, and an opener that never left stays prepared.
 */
export const NEVER_STARTED = `NOT EXISTS(SELECT 1 FROM ticket_conversations c WHERE c.ticket_id=tickets.id)
  AND NOT EXISTS(SELECT 1 FROM ticket_workspace_conversations w WHERE w.ticket_id=tickets.id)
  AND NOT EXISTS(SELECT 1 FROM ticket_step_attempts a WHERE a.ticket_id=tickets.id AND a.opener_message_id IS NOT NULL
    AND NOT (a.state='closed' AND a.opener_dispatch='prepared'))`;

export function read_ticket_repositories(sql: ReadSql, ticket_id: string): TicketRepository[] {
  return sql.all<TicketRepository>(
    'SELECT name,repository_url,default_branch,published_branch,published_revision FROM ticket_repositories WHERE ticket_id=? ORDER BY created_at,rowid',
    [ticket_id],
  );
}
/** What the Project has and this Ticket does not. */
export function addable_repositories(
  sql: ReadSql,
  ticket: { id: string; project_id: string | null },
): ProjectRepository[] {
  if (ticket.project_id === null) return [];
  const present = new Set(
    read_ticket_repositories(sql, ticket.id).map(({ name }) => name.toLowerCase()),
  );
  return read_project_repositories(sql, ticket.project_id).filter(
    ({ name, ticket_use }) => ticket_use !== 'main' && !present.has(name.toLowerCase()),
  );
}
/** A new Ticket, or one that never started and gets another Project. */
export function take_project_repositories(
  tx: TransactionSql,
  ticket_id: string,
  project_id: string | null,
  now: number,
): void {
  tx.run('DELETE FROM ticket_repositories WHERE ticket_id=?', [ticket_id]);
  if (project_id === null) return;
  for (const repository of read_project_repositories(tx, project_id))
    if (repository.ticket_use === 'every_ticket') insert(tx, ticket_id, repository, now);
}
/** False when the Ticket has it already. */
export function add_ticket_repository(
  tx: TransactionSql,
  id: string,
  o: { project_id: string | null; name: string; now: number },
): boolean {
  const named = ({ name }: { name: string }) => name.toLowerCase() === o.name.toLowerCase();
  if (read_ticket_repositories(tx, id).some(named)) return false;
  const addable = addable_repositories(tx, { id, project_id: o.project_id });
  const found = addable.find(named);
  if (!found)
    throw new PlannerError('validation', `The Project of this Ticket has no ${o.name} to add.`, {
      repositories: addable.map(({ name }) => name),
    });
  insert(tx, id, found, o.now);
  return true;
}
/** With a repository that cannot be cloned, each start of the Worker fails. */
export function remove_ticket_repository(
  tx: TransactionSql,
  id: string,
  o: { name: string; now: number },
): void {
  tx.run('DELETE FROM ticket_repositories WHERE ticket_id=? AND name=?', [id, o.name]);
}
/** A repository for every Ticket also goes to the Tickets of the Project that never started. */
export function give_repository_to_waiting_tickets(
  tx: TransactionSql,
  project_id: string,
  o: { repository: ProjectRepository; now: number },
): void {
  for (const id of waiting_tickets(tx, project_id)) insert(tx, id, o.repository, o.now);
}
export function take_repository_from_waiting_tickets(
  tx: TransactionSql,
  project_id: string,
  o: { name: string; now: number },
): void {
  for (const id of waiting_tickets(tx, project_id)) remove_ticket_repository(tx, id, o);
}
export function waiting_tickets(sql: ReadSql, project_id: string): string[] {
  return sql
    .all<{ id: string }>(
      `SELECT id FROM tickets WHERE project_id=? AND ${NEVER_STARTED} ORDER BY id`,
      [project_id],
    )
    .map(({ id }) => id);
}
export function write_published_repositories(
  tx: TransactionSql,
  ticket_id: string,
  proofs: readonly { name: string; published_branch: string; published_revision: string }[],
): void {
  for (const { name, published_branch, published_revision } of proofs)
    tx.run(
      'UPDATE ticket_repositories SET published_branch=?,published_revision=? WHERE ticket_id=? AND name=?',
      [published_branch, published_revision, ticket_id, name],
    );
}
/** What the machine of the Ticket last said about its code, as `ticket_workspaces` wrote it. */
export function read_ticket_code(sql: ReadSql, ticket_id: string): string | null {
  return (
    sql.get<{ code_json: string }>('SELECT code_json FROM ticket_code WHERE ticket_id=?', [
      ticket_id,
    ])?.code_json ?? null
  );
}
export function write_ticket_code(
  tx: TransactionSql,
  id: string,
  { code_json }: { code_json: string | null; now: number },
): void {
  if (code_json !== null)
    tx.run(
      'INSERT INTO ticket_code(ticket_id,code_json) VALUES(?,?) ON CONFLICT(ticket_id) DO UPDATE SET code_json=excluded.code_json',
      [id, code_json],
    );
}
function insert(
  tx: TransactionSql,
  ticket_id: string,
  repository: Pick<ProjectRepository, 'name' | 'repository_url' | 'default_branch'>,
  now: number,
): void {
  tx.run(
    'INSERT OR IGNORE INTO ticket_repositories(ticket_id,name,repository_url,default_branch,created_at) VALUES(?,?,?,?,?)',
    [ticket_id, repository.name, repository.repository_url, repository.default_branch, now],
  );
}
