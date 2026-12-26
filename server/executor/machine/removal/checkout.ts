/** What only this checkout has. The move of a Ticket needs less: it asks for one branch. */
import { basename } from 'node:path';
import { BUILD_CACHE_DIRECTORY } from '../../../files/logic/ticket_folder.ts';
import type { WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import { remote_commits } from '../../../ticket_workspaces/filesystem/safety.ts';
import { entry_stat, git } from '../../../ticket_workspaces/filesystem/shared.ts';
import { path_is_within } from '../../../core/path_containment.ts';

/** Tools make these again. Each other ignored file can be the only copy, such as `.env`. */
const REBUILT = new Set([
  BUILD_CACHE_DIRECTORY,
  'node_modules',
  'dist',
  'build',
  'target',
  'coverage',
  'test-results',
  'playwright-report',
  'DerivedData',
  '__pycache__',
  '.cache',
  '.turbo',
  '.next',
  '.svelte-kit',
  '.parcel-cache',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.gradle',
  '.venv',
  'venv',
  '.DS_Store',
]);
export function is_rebuilt(relative_path: string): boolean {
  return (
    relative_path.split('/').some((part) => REBUILT.has(part)) ||
    /\.(?:tsbuildinfo|pyc)$/.test(basename(relative_path))
  );
}
const NOT_CHECKED = (what: string) => `work that nobody could check: ${what}`;

/** Empty when origin has all of it. */
export async function checkout_only_here(
  checkout: string,
  folder: string,
  options: WorkspaceOptions,
): Promise<string[]> {
  const found: string[] = [];
  const run = (...args: string[]) => git(checkout, args, options);
  const lines = (text: string) => text.split('\n').filter(Boolean);
  try {
    const status = await run('status', '--porcelain', '-z', '-unormal', '--ignored=matching');
    if (status.returncode) return [NOT_CHECKED('Git cannot read it')];
    const entries = status.stdout.split('\0').filter(Boolean);
    if (entries.some((entry) => !entry.startsWith('!! ')))
      found.push('changes that are not committed');
    const ignored = entries
      .filter((entry) => entry.startsWith('!! '))
      .map((entry) => entry.slice(3).replace(/\/$/, ''))
      .filter((path) => !is_rebuilt(path));
    if (ignored.length)
      found.push(
        `files that Git ignores: ${ignored.slice(0, 3).join(', ')}${ignored.length > 3 ? ` and ${ignored.length - 3} more` : ''}`,
      );
    const stash = await run('stash', 'list');
    if (stash.returncode) found.push(NOT_CHECKED('Git cannot read its stash'));
    else if (stash.stdout.trim()) found.push('a stash');
    const staged = await run('ls-files', '--stage');
    if (staged.returncode || lines(staged.stdout).some((line) => line.startsWith('160000 ')))
      found.push(NOT_CHECKED('it has submodules'));
    if ((await entry_stat(checkout + '/.git'))?.isDirectory()) {
      const linked = await run('worktree', 'list', '--porcelain');
      if (
        linked.returncode ||
        lines(linked.stdout).some(
          (line) => line.startsWith('worktree ') && !path_is_within(folder, line.slice(9)),
        )
      )
        found.push('the repository of a checkout in another folder');
    }
    const branches = await run(
      'for-each-ref',
      '--format=%(objectname) %(refname:short)',
      'refs/heads',
    );
    const head = await run('rev-parse', '--verify', '--quiet', 'HEAD');
    // Without a first commit, it ends with 1.
    if (branches.returncode || ![0, 1].includes(head.returncode))
      return [...found, NOT_CHECKED('Git cannot read its branches')];
    const tips = new Map(
      lines(branches.stdout).map((line): [string, string] => {
        const at = line.indexOf(' ');
        return [line.slice(at + 1), line.slice(0, at)];
      }),
    );
    if (head.stdout.trim() && ![...tips.values()].includes(head.stdout.trim()))
      tips.set('HEAD', head.stdout.trim());
    if (!tips.size) return found;
    const remotes = await run('remote');
    if (remotes.returncode || !lines(remotes.stdout).includes('origin'))
      return [...found, 'commits of a repository without an origin'];
    // GitHub keeps the head of a pull request after its branch is gone.
    const listed = await run(
      'ls-remote',
      'origin',
      'refs/heads/*',
      'refs/tags/*',
      'refs/pull/*/head',
    );
    if (listed.returncode) return [...found, NOT_CHECKED('origin does not answer')];
    const kept = new Set<string>();
    const pull_requests = new Set<string>();
    for (const line of lines(listed.stdout)) {
      const [commit, ref] = line.split(/\s+/);
      if (commit && ref) (ref.startsWith('refs/pull/') ? pull_requests : kept).add(commit);
    }
    const open = [...tips].filter(([, tip]) => !kept.has(tip) && !pull_requests.has(tip));
    if (!open.length) return found;
    const commits = await remote_commits(checkout, [...kept], options);
    if (typeof commits === 'string') return [...found, NOT_CHECKED('origin does not answer')];
    const unpushed: string[] = [];
    for (const [branch, tip] of open) {
      const left = await run('rev-list', '-n', '1', tip, '--not', ...commits);
      if (left.returncode || left.stdout.trim()) unpushed.push(branch);
    }
    if (unpushed.length) found.push(`commits that are not pushed: ${unpushed.join(', ')}`);
    return found;
  } catch (error) {
    options.signal?.throwIfAborted();
    return [NOT_CHECKED(error instanceof Error ? error.message : String(error))];
  }
}
