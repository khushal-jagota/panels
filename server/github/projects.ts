import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Project } from '../projects/contracts.ts';
import { createProject, listProjects } from '../projects/data/index.ts';
import type { AccountRepository } from './contracts.ts';
import { github_accounts, keep_account_of_repository } from './data.ts';
import { github_repository, same_repository } from './logic/repository.ts';

function project_of(projects: readonly Project[], full_name: string): Project | undefined {
  return projects.find((project) => {
    const repository =
      project.repository_url === null ? null : github_repository(project.repository_url);
    return repository !== null && same_repository(repository, full_name);
  });
}
export function with_projects(sql: ReadSql, repositories: readonly AccountRepository[]) {
  const projects = listProjects(sql);
  return repositories.map((repository) => ({
    ...repository,
    project_id: project_of(projects, repository.full_name)?.id ?? null,
  }));
}
export function create_chosen_projects(
  tx: TransactionSql,
  chosen: readonly AccountRepository[],
  now: number,
): Project[] {
  const made: Project[] = [];
  const accounts = new Set(github_accounts(tx).map(({ account_id }) => account_id));
  for (const { full_name, default_branch, account_id } of chosen) {
    const repository_url = `https://github.com/${full_name}.git`;
    if (github_repository(repository_url) !== full_name)
      throw new PlannerError('validation', 'invalid GitHub repository', { full_name });
    if (!accounts.has(account_id))
      throw new PlannerError('not_found', 'This GitHub account is not connected.', { account_id });
    keep_account_of_repository(tx, full_name, account_id);
    const projects = listProjects(tx);
    if (project_of(projects, full_name)) continue;
    const short = full_name.slice(full_name.indexOf('/') + 1);
    const taken = projects.some(({ name }) => name.toLowerCase() === short.toLowerCase());
    made.push(
      createProject(
        tx,
        { name: taken ? full_name : short, summary: '', repository_url, default_branch },
        now,
      ),
    );
  }
  return made;
}
