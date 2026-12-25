import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { AccountState } from '../shared/connections.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { read_machine } from '../machines/data.ts';
import { github_repository } from './logic/repository.ts';

export interface GitHubAccount {
  readonly account_id: string;
  /** The name of the person or the company at GitHub. Null before the first sign-in. */
  readonly name: string | null;
  readonly state: AccountState;
}
/** The first account that the person connected stands first. */
export function github_accounts(sql: ReadSql): GitHubAccount[] {
  return sql.all<GitHubAccount>(
    "SELECT account_id,name,state FROM connection_accounts WHERE service='github' ORDER BY created_at,account_id",
  );
}
const key = (repository: string): string => repository.toLowerCase();

export function account_of_repository(sql: ReadSql, repository: string): string | null {
  return (
    sql.get<{ account_id: string | null }>(
      'SELECT account_id FROM github_repositories WHERE repository=?',
      [key(repository)],
    )?.account_id ?? null
  );
}
export function keep_account_of_repository(
  tx: TransactionSql,
  repository: string,
  account_id: string,
): void {
  tx.run(
    `INSERT INTO github_repositories(repository,account_id) VALUES(?,?)
    ON CONFLICT(repository) DO UPDATE SET account_id=excluded.account_id,needs_sign_in=0`,
    [key(repository), account_id],
  );
}
/** GitHub did not open this repository without a login. */
export function repository_needs_sign_in(tx: TransactionSql, repository: string): void {
  tx.run(
    `INSERT INTO github_repositories(repository,needs_sign_in) VALUES(?,1)
    ON CONFLICT(repository) DO UPDATE SET needs_sign_in=1`,
    [key(repository)],
  );
}
/** The repository of the Project that a Ticket belongs to, when it is on GitHub. */
export function repository_of_ticket(sql: ReadSql, ticket_id: string): string | null {
  const address = sql.get<{ repository_url: string | null }>(
    'SELECT p.repository_url FROM tickets t JOIN projects p ON p.id=t.project_id WHERE t.id=?',
    [ticket_id],
  )?.repository_url;
  return address ? github_repository(address) : null;
}
/** Why a step of this Ticket waits for GitHub, or null. The step starts by itself after that. */
export function github_blocker(sql: ReadSql, ticket_id: string, machine_id: string): string | null {
  const repository = repository_of_ticket(sql, ticket_id);
  if (repository === null) return null;
  // Older machine code would use the login of a person on that machine.
  if (read_presence(sql, machine_id)?.lease?.github_relay !== true)
    return `Waiting for ${read_machine(sql, machine_id).name}: it needs an update before it works with GitHub`;
  const known = sql.get<{ account_id: string | null; needs_sign_in: number }>(
    'SELECT account_id,needs_sign_in FROM github_repositories WHERE repository=?',
    [key(repository)],
  );
  if (known?.needs_sign_in !== 1) return null;
  const accounts = github_accounts(sql).filter(
    ({ account_id }) => known.account_id === null || account_id === known.account_id,
  );
  return accounts.some(({ state }) => state === 'active')
    ? null
    : 'Waiting for GitHub: the User must sign in to it in Connections';
}
