import { LOGS_DIRECTORY } from '../../agent_homes/agent_home.ts';
import {
  ARTIFACTS_DIRECTORY,
  BUILD_CACHE_DIRECTORY,
  WORKTREE_DIRECTORY,
} from '../../files/logic/ticket_folder.ts';

/** The names that the Ticket folder uses itself. */
const TAKEN = [WORKTREE_DIRECTORY, ARTIFACTS_DIRECTORY, BUILD_CACHE_DIRECTORY, LOGS_DIRECTORY];

/** What people call the repository, and its folder in a Ticket. A Mac ignores the case. */
export function repository_folder_name(repository_url: string, others: readonly string[]): string {
  const last = repository_url
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .split(/[/:]/)
    .at(-1)!;
  // A name must not start with a period, because Git and Regular Staff hide such folders.
  const base = last.replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '') || 'repository';
  const taken = new Set([...TAKEN, ...others].map((name) => name.toLowerCase()));
  let name = base;
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix += 1) name = `${base}-${suffix}`;
  return name;
}
