import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Project } from '../projects/contracts.ts';
import { createProject, listProjects, readProject } from '../projects/data/index.ts';
import { add_project_repository, project_with_repository } from '../projects/data/repositories.ts';
import type { AccountRepository, GitHubRepository } from './contracts.ts';
import { keep_account_of_repository, require_github_account } from './data.ts';
import { github_repository } from './logic/repository.ts';

type Chosen = Pick<GitHubRepository, 'full_name' | 'default_branch'> &
  Partial<Pick<AccountRepository, 'account_id'>>;
function address({ full_name }: Pick<GitHubRepository, 'full_name'>): string {
  const repository_url = `https://github.com/${full_name}.git`;
  if (github_repository(repository_url) !== full_name)
    throw new PlannerError('validation', 'invalid GitHub repository', { full_name });
  return repository_url;
}
export function with_projects(sql: ReadSql, repositories: readonly AccountRepository[]) {
  return repositories.map((repository) => ({
    ...repository,
    project_id: project_with_repository(sql, address(repository)),
  }));
}
export function create_chosen_projects(
  tx: TransactionSql,
  chosen: readonly Chosen[],
  now: number,
): Project[] {
  const made: Project[] = [];
  for (const { full_name, default_branch, account_id } of chosen) {
    const repository_url = address({ full_name });
    require_github_account(tx, account_id);
    if (project_with_repository(tx, repository_url) !== null) {
      // An older Project of this repository can be without an account.
      if (account_id) keep_account_of_repository(tx, full_name, account_id);
      continue;
    }
    const short = full_name.slice(full_name.indexOf('/') + 1);
    const taken = listProjects(tx).some(({ name }) => name.toLowerCase() === short.toLowerCase());
    made.push(
      createProject(
        tx,
        {
          name: taken ? full_name : short,
          summary: '',
          repository_url,
          default_branch,
          github_account_id: account_id,
        },
        now,
      ),
    );
  }
  return made;
}
/** One project with all of them. The first is its main one, and each Ticket gets the others too. */
export function create_project_together(
  tx: TransactionSql,
  name: string,
  chosen: readonly Chosen[],
  now: number,
): Project {
  const [main, ...others] = chosen;
  if (main === undefined) throw new PlannerError('validation', 'choose at least one repository');
  for (const { account_id } of chosen) require_github_account(tx, account_id);
  const { id } = createProject(
    tx,
    {
      name,
      summary: '',
      repository_url: address(main),
      default_branch: main.default_branch,
      github_account_id: main.account_id,
    },
    now,
  );
  for (const repository of others)
    add_project_repository(
      tx,
      id,
      {
        repository_url: address(repository),
        default_branch: repository.default_branch,
        github_account_id: repository.account_id,
      },
      now,
    );
  return readProject(tx, id);
}
