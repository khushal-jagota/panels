/** The repository a Ticket's workspace is prepared from, as machine code receives it. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { WireValue } from '../executor/contracts.ts';
import type { Project } from '../projects/contracts.ts';
import { readProject } from '../projects/data/index.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { read_ticket_repositories } from '../tickets/data/repositories.ts';

export function main_repository_name(project: Project): string | undefined {
  return project.repositories.find(({ ticket_use }) => ticket_use === 'main')?.name;
}
export function read_ticket_workspace_repository(
  sql: ReadSql,
  ticket_id: string,
): WireValue<'WorkspaceRepository'> {
  const ticket = read_ticket(sql, ticket_id);
  if (ticket.project_id === null) return { repository_url: null, default_branch: null };
  const project = readProject(sql, ticket.project_id);
  const further = read_ticket_repositories(sql, ticket_id);
  return {
    repository_url: project.repository_url,
    default_branch: project.default_branch,
    starting_branch: ticket.starting_branch,
    ...sql.get<{ published_branch: string | null; published_revision: string | null }>(
      'SELECT published_branch,published_revision FROM tickets WHERE id=?',
      [ticket.id],
    ),
    ...(further.length ? { name: main_repository_name(project), further } : {}),
  };
}
