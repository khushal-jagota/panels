import { constants } from 'node:fs';
import { unlink, open, lstat, readdir, rmdir, readFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { path_is_within } from '../../core/path_containment.ts';
import { OWNERSHIP_FILE } from '../contracts.ts';
import { BUILD_CACHE_DIRECTORY, ticket_worktree } from '../../files/logic/ticket_folder.ts';
import type {
  CheckoutHeads,
  OriginCommits,
  TicketHeads,
  WorkspaceMarker,
  WorkspaceOptions,
  WorkspaceState,
  WorkspaceSafetyInspection,
} from '../contracts.ts';
import { remove_darwin_workspace } from './darwin_removal.ts';
import { further_checkouts } from './further_folders.ts';
import { LOGS_DIRECTORY } from '../../agent_homes/agent_home.ts';
import {
  admit,
  checkouts,
  entry_stat,
  git,
  json,
  ticket_match,
  ticket_mentions,
} from './shared.ts';
export async function recorded_checkout_problem(
  root: string,
  options: WorkspaceOptions,
): Promise<string | null> {
  const marker_path = join(root, OWNERSHIP_FILE);
  const info = await entry_stat(marker_path);
  if (info === null) return null;
  try {
    if (info.isSymbolicLink() || !info.isFile()) return 'workspace ownership evidence is invalid';
    const marker = await json<WorkspaceMarker>(marker_path);
    if (
      (marker.checkout_kind !== 'clone' && marker.repository == null) ||
      marker.worktree === undefined
    )
      return null;
    const checkout = ticket_worktree(root),
      metadata = await entry_stat(join(checkout, '.git'));
    if ((await entry_stat(checkout))?.isSymbolicLink() || !metadata || metadata.isSymbolicLink())
      return 'recorded Git checkout or its metadata is missing or invalid';
    const top = await git(checkout, ['rev-parse', '--show-toplevel'], options);
    if (top.returncode || resolve(top.stdout.trim()) !== resolve(checkout))
      return 'recorded Git checkout or its metadata is missing or invalid';
  } catch (error) {
    return `cannot inspect recorded Git checkout ownership: ${String(error)}`;
  }
  return null;
}
export async function workspace_ticket_owners(
  root: string,
  options: WorkspaceOptions = {},
): Promise<string[]> {
  root = admit(root, options);
  const owners = new Set<string>();
  for (const checkout of await checkouts(root)) {
    for (const part of [basename(root), ...relative(root, checkout).split(sep)]) {
      const match = ticket_match.exec(part);
      if (match) owners.add(match[1]!);
    }
    const branch = await git(checkout, ['symbolic-ref', '--short', 'HEAD'], options);
    for (const match of branch.stdout.matchAll(ticket_mentions)) owners.add(match[0]);
  }
  return [...owners].sort();
}
export type OwnWork = 'protect' | 'discard' | 'cache';
export async function reason_to_keep(
  root: string,
  states?: ReadonlyMap<string, WorkspaceState>,
  active_ticket_ids: ReadonlySet<string> = new Set(),
  options: WorkspaceOptions = {},
  own_work: OwnWork = 'protect',
): Promise<string | null> {
  return (await inspect_workspace_safety(root, states, active_ticket_ids, options, own_work))
    .reason;
}

export async function inspect_workspace_safety(
  root: string,
  states?: ReadonlyMap<string, WorkspaceState>,
  active_ticket_ids: ReadonlySet<string> = new Set(),
  options: WorkspaceOptions = {},
  own_work: OwnWork = 'protect',
): Promise<WorkspaceSafetyInspection> {
  const origin_commits = new Map<string, OriginCommits>();
  const reason = await workspace_safety_problem(
    root,
    states,
    active_ticket_ids,
    options,
    origin_commits,
    own_work,
  );
  return { reason, origin_commits };
}

async function workspace_safety_problem(
  root: string,
  states: ReadonlyMap<string, WorkspaceState> | undefined,
  active_ticket_ids: ReadonlySet<string>,
  options: WorkspaceOptions,
  origin_commits: Map<string, OriginCommits>,
  own_work: OwnWork,
): Promise<string | null> {
  const protect = own_work === 'protect';
  root = admit(root, options);
  if (process.platform !== 'linux' && process.platform !== 'darwin')
    return 'safe removal is not supported on this platform yet';
  if (
    (await entry_stat(root))?.isSymbolicLink() ||
    (await entry_stat(dirname(root)))?.isSymbolicLink()
  )
    return 'workspace path is a symlink';
  const recorded = protect ? await recorded_checkout_problem(root, options) : null;
  if (recorded) return recorded;
  let found: string[];
  try {
    found = await checkouts(root);
  } catch (error) {
    return `cannot inspect workspace: ${String(error)}`;
  }
  // During backlog even a clean repository can hold unpublished side branches.
  // checkouts() already excludes generated package copies inside DerivedData.
  if (own_work === 'cache' && found.length) return 'build cache contains a checkout';
  const owner_root = basename(root) === BUILD_CACHE_DIRECTORY ? dirname(root) : root;
  const match = ticket_match.exec(basename(owner_root));
  // A checkout that names another Ticket can be that Ticket's work, live on another machine.
  if (match)
    try {
      if ((await workspace_ticket_owners(root, options)).some((owner) => owner !== match[1]))
        return 'mixed Ticket ownership requires User review';
    } catch (error) {
      return `cannot inspect workspace ownership: ${String(error)}`;
    }
  for (const checkout of found)
    try {
      if (protect) {
        const tracked = await git(checkout, ['ls-files', '--stage'], options);
        if (tracked.returncode) return `Git cannot inspect tracked work in ${checkout}`;
        if (tracked.stdout.split('\n').some((line) => line.startsWith('160000 ')))
          return `submodules require User review before cleanup: ${checkout}`;
      }
      if (states) {
        const owners: string[] = [];
        for (const part of [basename(root), ...relative(root, checkout).split(sep)]) {
          const match = ticket_match.exec(part);
          if (match) owners.push(match[1]!);
        }
        const branch = await git(checkout, ['symbolic-ref', '--short', 'HEAD'], options);
        owners.push(...[...branch.stdout.matchAll(ticket_mentions)].map((match) => match[0]));
        if (
          owners.some((owner) => {
            const state = states.get(owner);
            return active_ticket_ids.has(owner) || (state?.done_at === null && !state.deleted);
          })
        )
          return `holds a live Ticket worktree in ${checkout}`;
      }
      if (protect) {
        const status = await git(
          checkout,
          ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'],
          options,
        );
        if (status.returncode) return `Git cannot read ${checkout}`;
        if (status.stdout.trim()) return `uncommitted work in ${checkout}`;
      }
      const main = (await entry_stat(checkout + '/.git'))?.isDirectory();
      if (main) {
        const linked = await git(checkout, ['worktree', 'list', '--porcelain'], options);
        if (linked.returncode) return `Git cannot inspect linked worktrees for ${checkout}`;
        for (const line of linked.stdout.split('\n'))
          if (line.startsWith('worktree ') && !path_is_within(root, line.slice(9)))
            return `repository still owns an external worktree: ${line.slice(9)}`;
      }
      if (!protect) continue;
      const remotes = await git(checkout, ['remote'], options);
      if (remotes.returncode || !remotes.stdout.trim().split('\n').includes('origin'))
        return `no origin copy can be verified for ${checkout}`;
      const advertised = await advertised_commits(checkout, options);
      if (advertised === null) return `remote verification failed for ${checkout}`;
      const hashes = await remote_commits(checkout, [...advertised.branches_and_tags], options);
      if (typeof hashes === 'string') return hashes;
      if (!hashes.size) return `no remote copy can be verified for ${checkout}`;
      const published = { ...advertised, branches_and_tags: hashes };
      origin_commits.set(checkout, published);
      const head = await git(checkout, ['rev-parse', '--verify', 'HEAD^{commit}'], options);
      const unpublished =
        head.returncode === 0
          ? await has_unpublished_commits(checkout, [head.stdout.trim()], published, options)
          : null;
      if (unpublished === null) return `Git cannot compare remote work for ${checkout}`;
      if (unpublished) return `unpushed work in ${checkout}`;
    } catch (error) {
      return `Git inspection failed for ${checkout}: ${String(error)}`;
    }
  return null;
}

/** GitHub keeps refs/pull/<n>/head after it deletes a merged branch. */
async function advertised_commits(
  checkout: string,
  options: WorkspaceOptions,
): Promise<OriginCommits | null> {
  const advertised = await git(
    checkout,
    ['ls-remote', 'origin', 'refs/heads/*', 'refs/tags/*', 'refs/pull/*/head'],
    options,
  );
  if (advertised.returncode) return null;
  const pull_requests = new Set<string>(),
    branches_and_tags = new Set<string>();
  for (const line of advertised.stdout.trim().split('\n').filter(Boolean)) {
    const [revision, ref] = line.split(/\s+/);
    if (!revision || !ref) continue;
    (ref.startsWith('refs/pull/') ? pull_requests : branches_and_tags).add(revision);
  }
  return { branches_and_tags, pull_requests };
}
/** Null when Git cannot compare. */
export async function has_unpublished_commits(
  checkout: string,
  tips: readonly string[],
  { branches_and_tags, pull_requests }: OriginCommits,
  options: WorkspaceOptions,
): Promise<boolean | null> {
  const remaining = tips.filter((tip) => !pull_requests.has(tip) && !branches_and_tags.has(tip));
  if (!remaining.length) return false;
  const unpublished = await git(
    checkout,
    ['rev-list', '-n', '1', ...remaining, '--not', ...[...branches_and_tags].sort()],
    options,
  );
  return unpublished.returncode ? null : unpublished.stdout.trim() !== '';
}
/** A linked worktree shares its branches with its source repository, so they stay there. */
export async function unpushed_branches(
  checkout: string,
  published: OriginCommits | undefined,
  options: WorkspaceOptions,
): Promise<string | null> {
  if (!(await entry_stat(join(checkout, '.git')))?.isDirectory()) return null;
  const refs = await git(
    checkout,
    ['for-each-ref', '--format=%(objectname)', 'refs/heads'],
    options,
  );
  const tips = [...new Set(refs.stdout.split('\n').filter(Boolean))];
  const unpublished =
    refs.returncode || !published
      ? null
      : await has_unpublished_commits(checkout, tips, published, options);
  if (unpublished === null) return `Git cannot compare remote work for ${checkout}`;
  return unpublished ? `unpushed work in ${checkout}` : null;
}

export async function remote_commits(
  checkout: string,
  revisions: readonly string[],
  options: WorkspaceOptions,
): Promise<Set<string> | string> {
  const hashes = new Set<string>();
  if (!revisions.length) return hashes;
  // In a single-branch partial clone, fetch the advertised commits together before object
  // inspection, so cat-file does not lazily fetch each missing ref.
  const fetched = await git(
    checkout,
    ['fetch', '--filter=blob:none', '--no-tags', 'origin', ...revisions],
    options,
  );
  if (fetched.returncode) return `remote object verification failed for ${checkout}`;
  const checked = await git(
    checkout,
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    options,
    revisions.map((revision) => `${revision}^{commit}\n`).join(''),
  );
  const objects = checked.stdout.trim().split('\n');
  if (checked.returncode || objects.length !== revisions.length)
    return `remote object verification failed for ${checkout}`;
  for (const [index, line] of objects.entries())
    if (/^[0-9a-f]{40,64} commit$/.test(line)) hashes.add(revisions[index]!);
  return hashes;
}

// Read the current branch and every local tip together. A side branch can
// change between the remote proof and the final check under the start lock.
export async function checkout_heads(
  checkout: string,
  options: WorkspaceOptions,
): Promise<CheckoutHeads | null> {
  const refs = await git(
    checkout,
    ['for-each-ref', '--format=%(HEAD)%(objectname) %(refname)', 'refs/heads'],
    options,
  );
  if (refs.returncode) return null;
  const lines = refs.stdout.split('\n').filter(Boolean);
  const current = lines.find((line) => line.startsWith('*'));
  if (!current) return null;
  const [revision, ref] = current.slice(1).split(' ');
  if (!revision || !ref?.startsWith('refs/heads/')) return null;
  const tips = [...new Set(lines.map((line) => line.slice(1).split(' ')[0]!))];
  return { branch: ref.slice('refs/heads/'.length), revision, tips };
}

/** Null when Git cannot tell. `readable` leaves out a further checkout that has no answer. */
export async function ticket_heads(
  root: string,
  options: WorkspaceOptions,
  scope: 'every' | 'readable' = 'every',
): Promise<TicketHeads | null> {
  const main = await checkout_heads(ticket_worktree(root), options);
  if (main === null) return null;
  const further: Record<string, CheckoutHeads> = {};
  for (const [name, checkout] of await further_checkouts(root)) {
    const heads = await checkout_heads(checkout, options);
    if (heads !== null) further[name] = heads;
    else if (scope === 'every') return null;
  }
  return { ...main, further };
}
/** What cleanup can take: every checkout of the Ticket, or a reason to keep them all. */
export async function published_checkouts(
  root: string,
  options: WorkspaceOptions = {},
): Promise<string | TicketHeads> {
  root = admit(root, options);
  const recorded = await recorded_checkout_problem(root, options);
  if (recorded) return recorded;
  const main = await published_checkout(ticket_worktree(root), options);
  if (typeof main === 'string') return main;
  const further: Record<string, CheckoutHeads> = {};
  for (const [name, checkout] of await further_checkouts(root)) {
    const heads = await published_checkout(checkout, options);
    if (typeof heads === 'string') return heads;
    further[name] = heads;
  }
  return { ...main, further };
}
/** A linked worktree shares its stash with its source repository, so nothing is lost with it. */
export async function stashed_work(
  checkout: string,
  options: WorkspaceOptions,
): Promise<string | null> {
  if (!(await entry_stat(join(checkout, '.git')))?.isDirectory()) return null;
  const stash = await git(checkout, ['stash', 'list'], options);
  if (stash.returncode) return `Git cannot read the stash of ${checkout}`;
  return stash.stdout.trim() ? `stashed work in ${checkout}` : null;
}
async function published_checkout(
  checkout: string,
  options: WorkspaceOptions,
): Promise<string | CheckoutHeads> {
  try {
    const tracked = await git(checkout, ['ls-files', '--stage'], options);
    if (tracked.returncode) return `Git cannot inspect tracked work in ${checkout}`;
    if (tracked.stdout.split('\n').some((line) => line.startsWith('160000 ')))
      return `submodules require User review before cleanup: ${checkout}`;
    const stashed = await stashed_work(checkout, options);
    if (stashed) return stashed;
    const remotes = await git(checkout, ['remote'], options);
    if (remotes.returncode || !remotes.stdout.trim().split('\n').includes('origin'))
      return `no origin copy can be verified for ${checkout}`;
    const advertised = await advertised_commits(checkout, options);
    if (advertised === null) return `remote verification failed for ${checkout}`;
    const { branches_and_tags, pull_requests } = advertised;
    const published = await checkout_heads(checkout, options);
    if (!published) return `Git cannot identify the current branch in ${checkout}`;
    const { tips } = published;
    // A tip that origin advertises is published with all of its history. A pull request head
    // is checked only this way, so the check never downloads every pull request.
    const remaining = tips.filter((tip) => !pull_requests.has(tip) && !branches_and_tags.has(tip));
    if (!remaining.length) return published;
    const hashes = await remote_commits(checkout, [...branches_and_tags], options);
    if (typeof hashes === 'string') return hashes;
    if (!hashes.size) return `no remote copy can be verified for ${checkout}`;
    const unpublished = await git(
      checkout,
      ['rev-list', '-n', '1', ...remaining, '--not', ...[...hashes].sort()],
      options,
    );
    if (unpublished.returncode) return `Git cannot compare remote work for ${checkout}`;
    return unpublished.stdout.trim() ? `unpushed work in ${checkout}` : published;
  } catch (error) {
    return `Git inspection failed for ${checkout}: ${String(error)}`;
  }
}

export async function remove_throwaway_files(
  checkout: string,
  options: WorkspaceOptions = {},
): Promise<void> {
  await git(admit(checkout, options), ['clean', '-ffdxq'], options);
}

export async function clear_served_files(
  root: string,
  options: WorkspaceOptions = {},
): Promise<string | null> {
  root = admit(root, options);
  const root_identity = await lstat(root);
  if (!root_identity.isDirectory() || root_identity.isSymbolicLink())
    return 'Ticket folder is not a directory';
  if (await entry_stat(join(root, OWNERSHIP_FILE)))
    return 'the folder gained a workspace marker before removal';
  if ((await checkouts(root)).length)
    return 'a folder without a workspace marker holds a Git checkout';
  const names = await readdir(root);
  for (const name of names) {
    if (name === LOGS_DIRECTORY) continue;
    const path = join(root, name);
    const { dev, ino } = await lstat(path);
    await remove_anchored(path, options.signal, { dev, ino }, root_identity);
  }
  if (!names.includes(LOGS_DIRECTORY))
    await remove_anchored(root, options.signal, root_identity, await lstat(dirname(root)));
  return null;
}

/** Linux procfs supplies fd-relative names without another native binding. */
export async function remove_anchored(
  root: string,
  signal?: AbortSignal,
  identity?: { dev: number; ino: number },
  parent_identity?: { dev: number; ino: number },
  ancestors?: ReadonlyMap<string, { dev: number; ino: number }>,
): Promise<void> {
  if (process.platform === 'darwin') {
    await remove_darwin_workspace(root, signal, identity, parent_identity, ancestors);
    return;
  }
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const fd_path = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;
  let parent = await open('/', flags);
  try {
    let cursor = '/';
    for (const part of dirname(resolve(root)).split('/').filter(Boolean)) {
      signal?.throwIfAborted();
      const next = await open(`${fd_path(parent)}/${part}`, flags);
      await parent.close();
      parent = next;
      cursor = join(cursor, part);
      const expected = ancestors?.get(cursor);
      if (expected) {
        const actual = await parent.stat();
        if (actual.dev !== expected.dev || actual.ino !== expected.ino)
          throw new Error('Workspace ancestor directory changed before removal');
      }
    }
    const attached_parent = await parent.stat();
    async function remove_entry(
      parent: FileHandle,
      name: string,
      identity?: { dev: number; ino: number },
    ): Promise<void> {
      signal?.throwIfAborted();
      const path = `${fd_path(parent)}/${name}`;
      const expected = await lstat(path);
      if (expected.dev !== attached_parent.dev)
        throw new Error('Workspace removal cannot cross a filesystem boundary');
      if (identity && (expected.dev !== identity.dev || expected.ino !== identity.ino))
        throw new Error('Workspace directory identity changed before removal');
      if (!expected.isDirectory()) {
        // unlink never follows the final component, including a replacement link.
        await unlink(path);
        return;
      }
      const directory = await open(path, flags);
      try {
        const opened = await directory.stat();
        if (opened.dev !== expected.dev || opened.ino !== expected.ino)
          throw new Error('Workspace directory changed before removal');
        for (const child of await readdir(fd_path(directory))) await remove_entry(directory, child);
        const attached = await lstat(path);
        if (!attached.isDirectory() || attached.dev !== opened.dev || attached.ino !== opened.ino)
          throw new Error('Workspace directory changed during removal');
        // rmdir does not follow a final symlink or recurse into a replacement.
        await rmdir(path);
      } finally {
        await directory.close();
      }
    }
    if (parent_identity) {
      if (
        attached_parent.dev !== parent_identity.dev ||
        attached_parent.ino !== parent_identity.ino
      )
        throw new Error('Workspace parent directory changed before removal');
    }
    await remove_entry(parent, basename(root), identity);
  } finally {
    await parent.close();
  }
}

export async function cleanup_ticket_folder(
  root: string,
  options: WorkspaceOptions & {
    states?: ReadonlyMap<string, WorkspaceState>;
    active_ticket_ids?: ReadonlySet<string>;
    before_remove?: (path: string) => string | null | Promise<string | null>;
    own_work?: OwnWork;
  } = {},
): Promise<string | null> {
  root = admit(root, options);
  const root_identity = await lstat(root),
    parent_identity = await lstat(dirname(root));
  const reason = await reason_to_keep(
    root,
    options.states,
    options.active_ticket_ids,
    options,
    options.own_work,
  );
  if (reason !== null) return reason;
  if (options.before_remove) {
    const reason = await options.before_remove(root);
    if (reason !== null) return reason;
  }
  const attached_root = await lstat(root),
    attached_parent = await lstat(dirname(root));
  if (
    attached_root.dev !== root_identity.dev ||
    attached_root.ino !== root_identity.ino ||
    attached_parent.dev !== parent_identity.dev ||
    attached_parent.ino !== parent_identity.ino
  )
    return 'Workspace directory changed before removal';
  const custody = new Map([
    [root, root_identity],
    [dirname(root), parent_identity],
  ]);
  for (const checkout of (await checkouts(root)).reverse())
    if ((await entry_stat(checkout + '/.git'))?.isFile()) {
      const common = await git(
        checkout,
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        options,
      );
      if (common.returncode) return `Git cannot locate the repository for ${checkout}`;
      const metadata = await git(checkout, ['rev-parse', '--absolute-git-dir'], options);
      if (metadata.returncode) return `Git cannot locate worktree metadata for ${checkout}`;
      const admin = resolve(metadata.stdout.trim()),
        common_root = resolve(common.stdout.trim());
      if (dirname(admin) !== join(common_root, 'worktrees'))
        return `Git cannot verify worktree metadata for ${checkout}`;
      if (await entry_stat(join(admin, 'locked'))) return `Git worktree is locked: ${checkout}`;
      const admin_identity = await lstat(admin);
      const backlink = await readFile(join(admin, 'gitdir'), 'utf8');
      if (!admin_identity.isDirectory() || resolve(backlink.trim()) !== resolve(checkout, '.git'))
        return `Git cannot verify worktree metadata for ${checkout}`;
      const checkout_identity = await lstat(checkout);
      // Git's own worktree remove recursively deletes by pathname.
      await remove_anchored(checkout, options.signal, checkout_identity, undefined, custody);
      await remove_anchored(admin, options.signal, admin_identity);
    }
  await remove_anchored(root, options.signal, root_identity, parent_identity);
  return null;
}
