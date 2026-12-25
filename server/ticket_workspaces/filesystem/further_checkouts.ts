/** The checkouts of a Ticket beside `worktree`, one for each further repository of its Project. */
import { rename, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ticket_worktree, WORKTREE_DIRECTORY } from '../../files/logic/ticket_folder.ts';
import { OWNERSHIP_FILE } from '../contracts.ts';
import type {
  FurtherCheckout,
  FurtherRepository,
  ProjectRepository,
  WorkspaceMarker,
  WorkspaceOptions,
} from '../contracts.ts';
import { CHECKOUT_RECORD, read_checkout_record } from './checkout_record.ts';
import { clone_from_origin } from './clone.ts';
import { fill_missing_mirror } from './mirror.ts';
import {
  fetch_published_revision,
  pending_move,
  recover_published_checkout,
  validate_clone,
} from './checkout_recovery.ts';
import { admit, entry_stat, git, json, token, workspace_identity, write_json } from './shared.ts';

/** The record goes when the main checkout is back, so the marker takes the further ones first. */
export async function keep_recorded_further(root: string): Promise<void> {
  const path = join(root, OWNERSHIP_FILE);
  if (await entry_stat(ticket_worktree(root))) return;
  if (!(await entry_stat(join(root, CHECKOUT_RECORD)))) return;
  // The clean-up after seven days leaves the record without a marker.
  workspace_identity(root);
  const marker = await json<WorkspaceMarker>(path);
  const record = await read_checkout_record(root, marker);
  if (!record?.further) return;
  await write_json(path, { ...marker, further: { ...record.further, ...marker.further } });
}

/** So that a clone under a lock finds its mirror. A failure shows in that clone. */
export async function fill_further_mirrors(
  root: string,
  repository: ProjectRepository | null | undefined,
  options: WorkspaceOptions,
): Promise<void> {
  for (const { name, repository_url } of repository?.further ?? [])
    if (!(await entry_stat(join(root, name)))) await fill_missing_mirror(repository_url, options);
}

/** Returns the names of the ones that it made. */
export async function prepare_further_checkouts(
  root: string,
  ticket_id: string,
  repository: ProjectRepository | null,
  options: WorkspaceOptions = {},
): Promise<string[]> {
  const made: string[] = [];
  if (!repository?.further?.length) return made;
  root = admit(root, options);
  const path = join(root, OWNERSHIP_FILE);
  for (const item of repository.further) {
    options.signal?.throwIfAborted();
    const marker = await json<WorkspaceMarker>(path);
    if (!(await entry_stat(join(root, item.name)))) made.push(item.name);
    const checkout = await prepare(root, ticket_id, marker, item, repository, options);
    if (checkout !== null)
      await write_json(path, { ...marker, further: { ...marker.further, [item.name]: checkout } });
  }
  // Code that names its neighbor by its repository name, such as `../shop-app`, finds it.
  const link = repository.name === undefined ? null : join(root, repository.name);
  if (link !== null && !(await entry_stat(link))) await symlink(WORKTREE_DIRECTORY, link);
  return made;
}

/** What the marker must hold now, or null when nothing changed. */
async function prepare(
  root: string,
  ticket_id: string,
  marker: WorkspaceMarker,
  item: FurtherRepository,
  repository: ProjectRepository,
  options: WorkspaceOptions,
): Promise<FurtherCheckout | null> {
  const destination = join(root, item.name);
  const known = marker.further?.[item.name];
  if (await entry_stat(destination)) {
    // A Worker can have made this checkout itself before the Ticket got the repository.
    if (!(await entry_stat(join(destination, '.git'))))
      throw new Error(`The Ticket folder has other files at ${item.name}`);
    await validate_clone(destination, null, options);
    if (known !== undefined) {
      const changed = await recover_published_checkout(root, known, destination, item, options);
      return changed ? known : null;
    }
    const head = await git(destination, ['symbolic-ref', '--short', 'HEAD'], options);
    if (head.returncode) throw new Error(`The checkout ${item.name} is not on a branch`);
    // A stop can also fall between a finished clone and its place in the marker.
    return { branch: head.stdout.trim(), ...taken_move(item, known) };
  }
  const restore = pending_move(item, known ?? {}) ?? (known?.revision ? known : null);
  const branch =
    restore?.branch ??
    known?.branch ??
    marker.branch ??
    `ticket/${ticket_id}-workspace-${marker.workspace_id.slice(0, 12)}`;
  const temporary = join(root, `.clone-${token()}`);
  try {
    await clone_from_origin(
      root,
      item.repository_url,
      temporary,
      ['--no-checkout'],
      item.repository_url,
      options,
    );
    let start: string | null = restore?.revision ?? null;
    if (start !== null) await fetch_published_revision(temporary, start, options);
    else start = await first_on_origin(temporary, [branch], options);
    if (start === null) {
      start = await first_on_origin(
        temporary,
        [repository.starting_branch, item.default_branch, 'HEAD'],
        options,
      );
      if (start === null)
        throw new Error(`Cannot start ${item.name}: ${item.repository_url} has no default branch`);
      if (known !== undefined)
        await options.tell_worker?.(
          `The checkout ${item.name} was lost, and origin does not have its branch ${branch}. It is a fresh copy. Check the work against the artifacts.`,
        );
    }
    const switched = await git(
      temporary,
      ['switch', '--no-track', '--discard-changes', '-C', branch, start],
      options,
    );
    if (switched.returncode) throw new Error(`Cannot create the Ticket branch in ${item.name}`);
    await validate_clone(temporary, branch, options);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { branch, ...taken_move(item, known) };
}
/** The move that this checkout holds already, so that no later start takes it again. */
function taken_move(item: FurtherRepository, known: FurtherCheckout | undefined) {
  return {
    recovered_published_revision: item.published_revision ?? known?.recovered_published_revision,
    recovered_published_branch: item.published_branch ?? known?.recovered_published_branch,
  };
}
/** A clone brings every branch of origin, so this asks nobody. */
export async function first_on_origin(
  checkout: string,
  branches: readonly (string | null | undefined)[],
  options: WorkspaceOptions,
): Promise<string | null> {
  for (const branch of branches) {
    if (branch == null) continue;
    const ref = `refs/remotes/origin/${branch}`;
    const found = await git(checkout, ['rev-parse', '--verify', '--quiet', ref], options);
    if (found.returncode === 0) return ref;
  }
  return null;
}
