import { PlannerError } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { connected_accounts } from '../connections/connected.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { read_machine } from '../machines/data.ts';
import { choice_facts } from './account_choice.ts';
import type { ChoiceFacts, ProjectFacts } from './account_choice.ts';
import { work_on_machine } from '../work_moves/removed_machine.ts';
import { github_repository, same_repository } from './logic/repository.ts';

export function require_github_account(sql: ReadSql, account_id: string | undefined): void {
  if (account_id === undefined) return;
  if (!connected_accounts(sql, 'github').some((account) => account.account_id === account_id))
    throw new PlannerError('not_found', 'This GitHub account is not connected.', { account_id });
}

interface RepositoryRow {
  readonly id: string;
  readonly project_id: string;
  readonly repository_url: string;
  readonly github_account_id: string | null;
}
function rows_of(sql: ReadSql, repository: string): RepositoryRow[] {
  return sql
    .all<RepositoryRow>(
      'SELECT id,project_id,repository_url,github_account_id FROM project_repositories ORDER BY rowid',
    )
    .filter(({ repository_url }) => {
      const found = github_repository(repository_url);
      return found !== null && same_repository(found, repository);
    });
}
/** The account that a Project keeps for this repository. The caller's own Project goes first. */
export function account_of_repository(
  sql: ReadSql,
  repository: string,
  project_id: string | null = null,
): string | null {
  const kept = rows_of(sql, repository).filter((row) => row.github_account_id !== null);
  return (kept.find((row) => row.project_id === project_id) ?? kept[0])?.github_account_id ?? null;
}
/** Each Project that has this repository without an account keeps this one. */
export function keep_account_of_repository(
  tx: TransactionSql,
  repository: string,
  account_id: string,
): void {
  for (const { id } of rows_of(tx, repository))
    tx.run(
      'UPDATE project_repositories SET github_account_id=? WHERE id=? AND github_account_id IS NULL',
      [account_id, id],
    );
}
/** GitHub did not open this repository without a login. */
export function repository_needs_sign_in(tx: TransactionSql, repository: string): void {
  tx.run('INSERT OR IGNORE INTO private_github_repositories(repository) VALUES(?)', [
    repository.toLowerCase(),
  ]);
}
export function project_of_ticket(sql: ReadSql, ticket_id: string): string | null {
  return (
    sql.get<{ project_id: string | null }>('SELECT project_id FROM tickets WHERE id=?', [ticket_id])
      ?.project_id ?? null
  );
}
/** On GitHub, the main one of the Project first. */
export function repositories_of_ticket(sql: ReadSql, ticket_id: string): string[] {
  return sql
    .all<{ repository_url: string }>(
      `SELECT repository_url FROM (
        SELECT 0 AS place,p.repository_url FROM tickets t
          JOIN project_repositories p ON p.project_id=t.project_id AND p.ticket_use='main' WHERE t.id=?
        UNION ALL SELECT rowid,repository_url FROM ticket_repositories WHERE ticket_id=?
      ) ORDER BY place`,
      [ticket_id, ticket_id],
    )
    .flatMap(({ repository_url }) => github_repository(repository_url) ?? []);
}
/** The work of a cloud computer: its Ticket, also a finished one, or else its Manager. */
export function work_of_cloud_computer(
  sql: ReadSql,
  machine_id: string,
): {
  readonly ticket_id: string | null;
  readonly repository: string | null;
  readonly account_id: string | null;
} {
  const found = (
    ticket_id: string | null,
    project_id: string | null,
    repository = null as string | null,
  ) => ({
    ...{ ticket_id, repository },
    account_id: repository && account_of_repository(sql, repository, project_id),
  });
  const ticket = sql.get<{ id: string }>('SELECT id FROM tickets WHERE machine_id=?', [machine_id]);
  if (ticket)
    return found(
      ticket.id,
      project_of_ticket(sql, ticket.id),
      repositories_of_ticket(sql, ticket.id)[0],
    );
  const manager = work_on_machine(sql, machine_id).find((owner) => owner.kind === 'manager');
  const main =
    manager &&
    sql.get<{ project_id: string; repository_url: string }>(
      `SELECT project_id,repository_url FROM managers JOIN project_repositories USING(project_id)
       WHERE managers.id=? AND ticket_use='main'`,
      [manager.id],
    );
  return main
    ? found(null, main.project_id, github_repository(main.repository_url))
    : found(null, null);
}
/** Why a step of this Ticket waits for GitHub, or null. The step starts by itself after that. */
export function github_blocker(sql: ReadSql, ticket_id: string, machine_id: string): string | null {
  const repositories = repositories_of_ticket(sql, ticket_id);
  if (repositories.length === 0) return null;
  // Older machine code would use the login of a person on that machine. A cloud computer that is not
  // made yet has no report, and it is made only for a step that is due.
  const lease = read_presence(sql, machine_id)?.lease;
  if (lease != null && lease.github_relay !== true)
    return `Waiting for ${read_machine(sql, machine_id).name}: it needs an update before it works with GitHub`;
  const accounts = connected_accounts(sql, 'github').filter(({ state }) => state === 'active');
  const project_id = project_of_ticket(sql, ticket_id);
  const closed = repositories.find((repository) => {
    const is_private = sql.get('SELECT 1 FROM private_github_repositories WHERE repository=?', [
      repository.toLowerCase(),
    ]);
    if (!is_private) return false;
    const kept = account_of_repository(sql, repository, project_id);
    return !accounts.some(({ account_id }) => kept === null || account_id === kept);
  });
  return closed === undefined ? null : `Waiting for a sign-in to GitHub, to get ${closed}`;
}
/** What a choice needs of the Projects. Without `ticket_ids`, no Ticket is in it. */
export function read_project_facts(sql: ReadSql, ticket_ids: readonly string[]): ProjectFacts {
  return {
    repositories: sql
      .all<RepositoryRow>(
        'SELECT id,project_id,repository_url,github_account_id FROM project_repositories ORDER BY rowid',
      )
      .flatMap(({ project_id, repository_url, github_account_id }) => {
        const name = github_repository(repository_url);
        return name === null ? [] : [{ project_id, name, account_id: github_account_id }];
      }),
    tickets: Object.fromEntries(
      ticket_ids.map((ticket_id) => [
        ticket_id,
        {
          project_id: project_of_ticket(sql, ticket_id),
          repository: repositories_of_ticket(sql, ticket_id)[0] ?? null,
        },
      ]),
    ),
  };
}
export const home_choice_facts = (database: Database): ChoiceFacts =>
  choice_facts({
    accounts: () => database.read((sql) => connected_accounts(sql, 'github')),
    projects: (ticket_id) =>
      database.read((sql) => read_project_facts(sql, ticket_id === null ? [] : [ticket_id])),
    keep: (name, account_id) =>
      database.write((tx) => keep_account_of_repository(tx, name, account_id)),
  });
/** For the copy of a machine: its own open Tickets. */
export const facts_for_machine = (sql: ReadSql, machine_id: string): ProjectFacts =>
  read_project_facts(
    sql,
    work_on_machine(sql, machine_id).flatMap((owner) =>
      owner.kind === 'ticket' ? [owner.id] : [],
    ),
  );

/** The startup audit and subsequent validated writes guarantee that only done is terminal. */
export function facts_after_ticket_audit(sql: ReadSql, machine_id: string): ProjectFacts {
  // The list index can skip finished Workers before SQLite opens their long rows for the machine ID.
  const tickets = sql.all<{ id: string }>(
    `SELECT id FROM tickets INDEXED BY idx_tickets_list
     WHERE (stage!='done' OR integrity_error_reason IS NOT NULL) AND machine_id=? AND
       CASE WHEN integrity_error_reason IS NULL THEN 1
       ELSE NOT EXISTS (
         SELECT 1 FROM json_each(workflow_json,'$.stages') s
         WHERE json_extract(s.value,'$.id')=stage AND json_extract(s.value,'$.is_terminal')
       ) END
     ORDER BY id`,
    [machine_id],
  );
  return read_project_facts(
    sql,
    tickets.map(({ id }) => id),
  );
}
