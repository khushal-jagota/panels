import { join } from 'node:path';
import { ticket_worktree, WORKTREE_DIRECTORY } from '../../files/logic/ticket_folder.ts';
import type { ProjectRepository, WorkspaceOptions } from '../contracts.ts';
import { first_on_origin } from './further_checkouts.ts';
import { further_checkouts } from './further_folders.ts';
import { admit, entry_stat, git } from './shared.ts';

/** How many files of each checkout of a Ticket differ from what origin has of its branch. */
export async function unpushed_files(
  root: string,
  repository: ProjectRepository,
  options: WorkspaceOptions,
): Promise<{ name: string; unpushed_files: number }[]> {
  root = admit(root, options);
  const main = ticket_worktree(root);
  const further = await further_checkouts(root);
  const checkouts = further.map(([name, path]) => ({
    name,
    path,
    default_branch: repository.further?.find((item) => item.name === name)?.default_branch,
  }));
  if (await entry_stat(join(main, '.git')))
    checkouts.unshift({
      name: repository.name ?? WORKTREE_DIRECTORY,
      path: main,
      default_branch: repository.default_branch,
    });
  return Promise.all(
    checkouts.map(async ({ name, path, default_branch }) => {
      const lines = async (args: string[]) => {
        const answer = await git(path, args, options);
        if (answer.returncode) throw new Error(`Cannot read the changes in ${name}`);
        return answer.stdout.split('\0').filter(Boolean);
      };
      const branch = await git(path, ['symbolic-ref', '--short', 'HEAD'], options);
      const pushed = await first_on_origin(
        path,
        [
          branch.returncode ? null : branch.stdout.trim(),
          repository.starting_branch,
          default_branch,
          'HEAD',
        ],
        options,
      );
      const base =
        pushed === null ? null : await git(path, ['merge-base', 'HEAD', pushed], options);
      const files = [
        ...(await lines([
          ...['diff', '--name-only', '-z'],
          base === null || base.returncode ? 'HEAD' : base.stdout.trim(),
        ])),
        ...(await lines(['ls-files', '-o', '-z', '--exclude-standard'])),
      ];
      return { name, unpushed_files: new Set(files).size };
    }),
  );
}
