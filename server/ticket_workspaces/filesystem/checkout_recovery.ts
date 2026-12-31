/** What the main checkout and each further one share when they come back from origin. */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ARRIVED_MOVE } from '../../executor/logic/arrival_names.ts';
import type { ProjectRepository, RecoveredMove, WorkspaceOptions } from '../contracts.ts';
import { has_unpublished_commits, inspect_workspace_safety } from './safety.ts';
import { entry_stat, git, missing } from './shared.ts';

export async function validate_clone(
  destination: string,
  branch: string | null | undefined,
  options: WorkspaceOptions,
): Promise<void> {
  const metadata = await entry_stat(join(destination, '.git'));
  if (!metadata?.isDirectory() || metadata.isSymbolicLink())
    throw new Error('Ticket workspace is not its independent Git checkout');
  const actual = await git(destination, ['rev-parse', '--show-toplevel'], options);
  if (actual.returncode || resolve(actual.stdout.trim()) !== destination)
    throw new Error('Ticket workspace belongs to another repository or path');
  if (branch != null) {
    const current = await git(destination, ['symbolic-ref', '--short', 'HEAD'], options);
    if (current.returncode || current.stdout.trim() !== branch)
      throw new Error('Interrupted Ticket checkout branch changed; User review required');
  }
}

export async function fetch_published_revision(
  destination: string,
  revision: string,
  options: WorkspaceOptions,
): Promise<void> {
  if (!/^[0-9a-f]{40,64}$/.test(revision)) throw new Error('Published Ticket revision is invalid.');
  const fetched = await git(destination, ['fetch', 'origin', revision], options);
  const recovered = await git(destination, ['rev-parse', 'FETCH_HEAD^{commit}'], options);
  if (fetched.returncode || recovered.returncode || recovered.stdout.trim() !== revision)
    throw new Error('The recorded Ticket revision is unavailable on origin.');
}

export async function with_arrived_move(
  root: string,
  options: WorkspaceOptions,
): Promise<WorkspaceOptions> {
  try {
    return { ...options, arrived_move: await readFile(join(root, ARRIVED_MOVE), 'utf8') };
  } catch (error) {
    if (missing(error)) return options;
    throw error;
  }
}

// Compare with the last move, never with the branch or commit the Worker subsequently checked
// out.
type PublishedWork = Pick<ProjectRepository, 'published_branch' | 'published_revision'>;
export function pending_move(
  repository: PublishedWork | null,
  previous: RecoveredMove & { branch?: string | null },
  { arrived_move, after_move }: Pick<WorkspaceOptions, 'arrived_move' | 'after_move'>,
) {
  const branch = repository?.published_branch;
  const revision = repository?.published_revision;
  if (branch == null && revision == null) return null;
  if (!branch || !revision || !/^[0-9a-f]{40,64}$/.test(revision))
    throw new Error('Published Ticket checkout identity is invalid.');
  // Without a recorded ID, only the first start after a move can tell that this move is new.
  const is_new_move =
    arrived_move !== undefined &&
    (previous.recovered_move_id === undefined
      ? after_move === true
      : previous.recovered_move_id !== arrived_move);
  if (
    !is_new_move &&
    previous.recovered_published_revision === revision &&
    (previous.recovered_published_branch ?? previous.branch) === branch
  )
    return null;
  return { branch, revision };
}

/** Brings a checkout that is here already to what the Ticket published on another machine. */
export async function recover_published_checkout(
  root: string,
  record: RecoveredMove & { branch?: string | null },
  destination: string,
  repository: PublishedWork | null,
  options: WorkspaceOptions,
): Promise<boolean> {
  const move = pending_move(repository, record, options);
  if (!move) return false;
  const { branch, revision } = move;
  if ((await git(destination, ['check-ref-format', '--branch', branch], options)).returncode)
    throw new Error('Published Ticket branch is invalid.');
  const { reason, origin_commits } = await inspect_workspace_safety(
    root,
    undefined,
    new Set(),
    options,
  );
  if (reason) throw new Error(`Cannot recover published work: ${reason}`);
  await fetch_published_revision(destination, revision, options);
  const local = await git(
    destination,
    ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
    options,
  );
  if (local.returncode === 0) {
    const published = origin_commits.get(destination);
    if (!published) throw new Error('Cannot verify the destination Ticket branch.');
    const tip = await git(destination, ['rev-parse', `refs/heads/${branch}`], options);
    if (
      tip.returncode ||
      (await has_unpublished_commits(destination, [tip.stdout.trim()], published, options)) !==
        false
    )
      throw new Error('The destination has unpublished work on the Ticket branch.');
  }
  if ((await git(destination, ['switch', '-C', branch, revision], options)).returncode)
    throw new Error('Cannot recover the published Ticket branch.');
  record.recovered_published_revision = revision;
  record.recovered_published_branch = branch;
  record.recovered_move_id = options.arrived_move;
  record.branch = branch;
  return true;
}
