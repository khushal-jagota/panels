import { PlannerError } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { connected_accounts } from '../connections/connected.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { read_machine } from '../machines/data.ts';
import type { ChoiceFacts } from './account_choice.ts';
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
function is_project_repository(sql: ReadSql, repository: string): boolean {
  return rows_of(sql, repository).length > 0;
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
/** What the home knows for the choice of an account. */
export function choice_facts(database: Database): ChoiceFacts {
  const project = (sql: ReadSql, ticket_id: string | null) =>
    ticket_id && project_of_ticket(sql, ticket_id);
  return {
    accounts: () => database.read((sql) => connected_accounts(sql, 'github')),
    project_account: (ticket_id) =>
      database.read((sql) => {
        const [main] = ticket_id ? repositories_of_ticket(sql, ticket_id) : [];
        return main ? account_of_repository(sql, main, project(sql, ticket_id)) : null;
      }),
    repository: (name, ticket_id) =>
      database.read((sql) => ({
        account_id: account_of_repository(sql, name, project(sql, ticket_id)),
        in_project: is_project_repository(sql, name),
      })),
    keep: (name, account_id) =>
      database.write((tx) => keep_account_of_repository(tx, name, account_id)),
  };
}
