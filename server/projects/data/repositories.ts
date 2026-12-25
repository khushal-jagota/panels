/** The repositories of a Project. The main one is the code that each Ticket has in `worktree`. */
import { randomUUID } from 'node:crypto';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type {
  AddRepositoryBody,
  ProjectRepository,
  RepositoryTicketUse,
  UpdateRepositoryBody,
} from '../contracts.ts';
import { normalizeDefaultBranch, normalizeRepositoryUrl } from '../logic/index.ts';
import { repository_folder_name } from '../logic/repository_name.ts';
import { github_repository, same_repository } from '../../github/logic/repository.ts';

export function read_project_repositories(sql: ReadSql, project_id: string): ProjectRepository[] {
  return sql.all<ProjectRepository>(
    "SELECT id,name,repository_url,default_branch,ticket_use FROM project_repositories WHERE project_id=? ORDER BY ticket_use<>'main',created_at,rowid",
    [project_id],
  );
}
/** Whether two addresses name one repository. GitHub has several forms of one address. */
export function same_repository_url(left: string, right: string): boolean {
  const [a, b] = [github_repository(left), github_repository(right)];
  return a !== null && b !== null ? same_repository(a, b) : left === right;
}
/** The project that has this repository, main or not. */
export function project_with_repository(sql: ReadSql, repository_url: string): string | null {
  return (
    sql
      .all<{ project_id: string; repository_url: string }>(
        'SELECT project_id,repository_url FROM project_repositories ORDER BY rowid',
      )
      .find((item) => same_repository_url(item.repository_url, repository_url))?.project_id ?? null
  );
}
export function write_main_repository(
  tx: TransactionSql,
  project_id: string,
  next: {
    repository_url: string | null;
    default_branch: string | null;
    github_account_id?: string;
  },
  now: number,
): void {
  const repositories = read_project_repositories(tx, project_id);
  const main = repositories.find(({ ticket_use }) => ticket_use === 'main');
  const others = repositories.filter((item) => item !== main);
  if (next.repository_url === null) {
    if (others.length)
      throw new PlannerError(
        'validation',
        'Remove the other repositories of this Project before its main one.',
      );
    if (main) tx.run('DELETE FROM project_repositories WHERE id=?', [main.id]);
    return;
  }
  if (!main) {
    insert(tx, project_id, { ...next, repository_url: next.repository_url }, 'main', now);
    return;
  }
  if (main.repository_url !== next.repository_url) require_new(others, next.repository_url);
  if (
    next.github_account_id !== undefined ||
    !same_repository_url(main.repository_url, next.repository_url)
  )
    tx.run('UPDATE project_repositories SET github_account_id=? WHERE id=?', [
      next.github_account_id ?? null,
      main.id,
    ]);
  tx.run('UPDATE project_repositories SET name=?,repository_url=?,default_branch=? WHERE id=?', [
    main.repository_url === next.repository_url
      ? main.name
      : repository_folder_name(
          next.repository_url,
          others.map(({ name }) => name),
        ),
    next.repository_url,
    next.default_branch,
    main.id,
  ]);
}
/** The first repository of a Project is its main one. */
export function add_project_repository(
  tx: TransactionSql,
  project_id: string,
  body: AddRepositoryBody,
  now: number,
): ProjectRepository {
  const repositories = read_project_repositories(tx, project_id);
  const repository_url = normalizeRepositoryUrl(body.repository_url)!;
  require_new(repositories, repository_url);
  return insert(
    tx,
    project_id,
    {
      repository_url,
      default_branch: normalizeDefaultBranch(body.default_branch ?? null),
      github_account_id: body.github_account_id,
    },
    repositories.length ? (body.ticket_use ?? 'every_ticket') : 'main',
    now,
  );
}
export function update_project_repository(
  tx: TransactionSql,
  project_id: string,
  id: string,
  body: UpdateRepositoryBody,
): ProjectRepository {
  const current = require_repository(tx, project_id, id);
  if (body.ticket_use !== undefined && current.ticket_use === 'main')
    throw new PlannerError('validation', 'The main repository is in every Ticket.');
  tx.run('UPDATE project_repositories SET default_branch=?,ticket_use=? WHERE id=?', [
    body.default_branch === undefined
      ? current.default_branch
      : normalizeDefaultBranch(body.default_branch),
    body.ticket_use ?? current.ticket_use,
    id,
  ]);
  return require_repository(tx, project_id, id);
}
export function remove_project_repository(
  tx: TransactionSql,
  project_id: string,
  id: string,
  now: number,
): ProjectRepository {
  const removed = require_repository(tx, project_id, id);
  const { ticket_use } = removed;
  if (ticket_use === 'main')
    write_main_repository(tx, project_id, { repository_url: null, default_branch: null }, now);
  else tx.run('DELETE FROM project_repositories WHERE id=?', [id]);
  return removed;
}

function require_repository(sql: ReadSql, project_id: string, id: string): ProjectRepository {
  const found = read_project_repositories(sql, project_id).find((item) => item.id === id);
  if (!found)
    throw new PlannerError('not_found', 'The Project does not have this repository.', {
      repository_id: id,
    });
  return found;
}
function require_new(repositories: readonly ProjectRepository[], repository_url: string): void {
  if (repositories.some((item) => same_repository_url(item.repository_url, repository_url)))
    throw new PlannerError('validation', 'The Project has this repository already.', {
      repository_url,
    });
}
function insert(
  tx: TransactionSql,
  project_id: string,
  body: { repository_url: string; default_branch: string | null; github_account_id?: string },
  ticket_use: RepositoryTicketUse,
  now: number,
): ProjectRepository {
  const id = `repo_${randomUUID().replaceAll('-', '')}`;
  tx.run(
    'INSERT INTO project_repositories(id,project_id,name,repository_url,default_branch,ticket_use,created_at,github_account_id) VALUES(?,?,?,?,?,?,?,?)',
    [
      id,
      project_id,
      repository_folder_name(
        body.repository_url,
        read_project_repositories(tx, project_id).map(({ name }) => name),
      ),
      body.repository_url,
      body.default_branch,
      ticket_use,
      now,
      body.github_account_id ?? null,
    ],
  );
  return require_repository(tx, project_id, id);
}
