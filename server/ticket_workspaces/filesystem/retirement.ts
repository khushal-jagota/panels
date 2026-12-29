import { constants, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { constants as os_constants } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { open, mkdir, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { LOGS_DIRECTORY } from '../../agent_homes/agent_home.ts';
import { basename, dirname, join } from 'node:path';
import { record_checkout } from './checkout_record.ts';
import { open_closed_folders } from './closed_folders.ts';
import { clean_mirrors } from './mirror.ts';
import { further_checkouts } from './further_folders.ts';
import { clean_npm_dependency_cache } from '../npm_dependency_cache.ts';
import { flock } from '../../core/locks/flock.ts';
import {
  snapshot_ticket_scratch,
  prune_ticket_scratch,
} from '../../conversation/worker_scratch.ts';
import { OWNERSHIP_FILE, RETENTION_SECONDS } from '../contracts.ts';
import {
  BUILD_CACHE_DIRECTORY,
  WORKTREE_DIRECTORY,
  retired_ticket_folders,
  ticket_worktree,
} from '../../files/logic/ticket_folder.ts';
import type {
  CleanupResult,
  TicketHeads,
  DirectoryIdentity,
  WorkspaceIdentity,
  MaybePromise,
  RetirementOptions,
  RetirementRecord,
  RetirementTarget,
  WorkspaceCleanupOptions,
  WorkspaceOptions,
  WorkspaceState,
  WorkspaceMarker,
} from '../contracts.ts';
import {
  admit,
  checkouts,
  entry_stat,
  git,
  json,
  read_workspace_identity,
  stat_sync,
  ticket_match,
  ticket_mentions,
  token,
  workspace_identity,
  write_json,
  write_json_sync,
  write_marker,
} from './shared.ts';
import {
  cleanup_ticket_folder,
  clear_served_files,
  reason_to_keep,
  remove_throwaway_files,
  remove_anchored,
  published_checkouts,
  stashed_work,
  ticket_heads,
  workspace_ticket_owners,
} from './safety.ts';

function clear_checkout(path: string): void {
  const marker_path = join(path, OWNERSHIP_FILE);
  const marker = JSON.parse(readFileSync(marker_path, 'utf8')) as WorkspaceMarker;
  for (const key of [
    'worktree',
    'repository',
    'branch',
    'preparing',
    'initial_commit',
    'checkout_kind',
    'fresh_copy_notice',
    'temporary',
    'further',
  ] as const)
    delete marker[key];
  write_marker(marker_path, { ...marker, workspace_id: token() });
}
export function detach_workspace(path: string, target: string, checkout_only: boolean): void {
  if (!checkout_only) {
    renameSync(path, target);
    return;
  }
  const marker = JSON.parse(readFileSync(join(path, OWNERSHIP_FILE), 'utf8')) as WorkspaceMarker;
  // The main one goes last. A stop in between leaves it, and the next start clones the others again.
  const names = [
    ...Object.keys(marker.further ?? {}).filter((name) => stat_sync(join(path, name))),
    WORKTREE_DIRECTORY,
  ];
  const moved: string[] = [];
  try {
    for (const name of names) {
      renameSync(join(path, name), join(target, name));
      moved.push(name);
    }
    clear_checkout(path);
  } catch (error) {
    for (const name of moved.reverse()) renameSync(join(target, name), join(path, name));
    throw error;
  }
}
async function discard_preparation(target: string, checkout_only: boolean): Promise<void> {
  if (
    checkout_only &&
    (await entry_stat(target))?.isDirectory() &&
    !(await entry_stat(ticket_worktree(target)))
  ) {
    await unlink(join(target, OWNERSHIP_FILE)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    await rmdir(target);
  }
  const id = basename(target).split('-').at(-1)!;
  await unlink(join(dirname(target), id + '.json')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

export async function prepare_workspace_retirement(
  path: string,
  state: WorkspaceState,
  options: RetirementOptions = {},
): Promise<RetirementTarget> {
  path = admit(path, options);
  if (
    (await entry_stat(path))?.isSymbolicLink() ||
    (await entry_stat(dirname(path)))?.isSymbolicLink()
  )
    return { reason: 'workspace path is a symlink' };
  const identity = options.identity ?? read_workspace_identity(path),
    actual = read_workspace_identity(path);
  if (actual.machine_id !== identity.machine_id || actual.workspace_id !== identity.workspace_id)
    return { reason: 'physical workspace identity changed' };
  const retired = admit(options.retired_root ?? retired_ticket_folders(dirname(path)), options);
  if ((await entry_stat(retired))?.isSymbolicLink())
    return { reason: 'retirement directory is a symlink' };
  await mkdir(retired, { recursive: true });
  const scratch_names = await (options.snapshot_ticket_scratch ?? snapshot_ticket_scratch)(
    state.ticket_id,
  );
  return {
    path: record_retirement(path, retired, state, identity, scratch_names, options.checkout_only),
  };
}

/** Write the recovery record only after admission, just before the move. */
function record_retirement(
  source: string,
  retired: string,
  state: WorkspaceState,
  identity: WorkspaceIdentity,
  scratch_names: readonly string[],
  checkout_only = false,
  build_cache?: DirectoryIdentity,
): string {
  const id = token();
  const target = join(
    retired,
    `${state.ticket_id}-${build_cache ? 'cache' : identity.workspace_id}-${id}`,
  );
  mkdirSync(retired, { recursive: true });
  if (!stat_sync(retired)?.isDirectory()) throw new Error('Invalid retirement directory');
  if (checkout_only) {
    mkdirSync(target);
    write_json_sync(
      join(target, OWNERSHIP_FILE),
      JSON.parse(readFileSync(join(source, OWNERSHIP_FILE), 'utf8')),
    );
  }
  write_json_sync(join(retired, id + '.json'), {
    source,
    target,
    ticket_id: state.ticket_id,
    ...identity,
    scratch_names,
    checkout_only,
    build_cache,
  } satisfies RetirementRecord);
  return target;
}
export async function retire_workspace(
  path: string,
  state: WorkspaceState,
  options: RetirementOptions = {},
): Promise<RetirementTarget> {
  const target = await prepare_workspace_retirement(path, state, options);
  if ('path' in target) {
    try {
      detach_workspace(path, target.path, options.checkout_only ?? false);
    } catch (error) {
      await discard_preparation(target.path, options.checkout_only ?? false);
      throw error;
    }
  }
  return target;
}
function same_directory(path: string, expected: DirectoryIdentity): boolean {
  const actual = stat_sync(path);
  return !!actual?.isDirectory() && actual.dev === expected.dev && actual.ino === expected.ino;
}

/** Only the moved directory is disposable. A retry never consults the live cache path. */
function detach_cache(
  source: string,
  retired: string,
  state: WorkspaceState,
  identity: WorkspaceIdentity,
  cache: DirectoryIdentity,
): string {
  const { dev, ino } = cache;
  const target = record_retirement(source, retired, state, identity, [], false, {
    dev,
    ino,
  });
  if (!same_directory(source, cache)) throw new Error('Build cache changed before removal');
  renameSync(source, target);
  return target;
}

async function remove_retired(path: string, options: WorkspaceOptions): Promise<string | null> {
  if (process.platform !== 'linux' && process.platform !== 'darwin')
    return 'safe removal is not supported on this platform yet';
  const id = basename(path).split('-').at(-1)!,
    record = await json<RetirementRecord>(join(dirname(path), id + '.json'));
  if (record.target !== path) return 'retirement target differs from its record';
  if (record.build_cache || basename(path).includes('-cache-')) {
    if (
      !record.build_cache ||
      basename(path) !== `${record.ticket_id}-cache-${id}` ||
      !same_directory(path, record.build_cache)
    )
      return 'Retired build cache changed before removal';
    await remove_anchored(path, options.signal, record.build_cache);
    return null;
  }
  for (const checkout of await checkouts(path))
    if ((await entry_stat(join(checkout, '.git')))?.isFile()) {
      const result = await git(checkout, ['worktree', 'repair', checkout], options);
      if (result.returncode) return `cannot repair retired worktree: ${result.stderr.trim()}`;
    }
  if (
    record.checkout_only &&
    (await entry_stat(record.source))?.isDirectory() &&
    !(await entry_stat(ticket_worktree(record.source)))
  ) {
    try {
      const identity = read_workspace_identity(record.source);
      if (
        identity.machine_id === record.machine_id &&
        identity.workspace_id === record.workspace_id
      )
        clear_checkout(record.source);
    } catch (error) {
      return `cannot recover retained Ticket folder ownership: ${String(error)}`;
    }
  }
  // Return the logs to the Ticket folder. A newer file with the same name stays.
  const logs = join(path, LOGS_DIRECTORY);
  if (!record.checkout_only && (await entry_stat(logs))?.isDirectory()) {
    const kept = join(record.source, LOGS_DIRECTORY);
    await mkdir(kept, { recursive: true });
    for (const name of await readdir(logs))
      if (!(await entry_stat(join(kept, name)))) await rename(join(logs, name), join(kept, name));
  }
  const names = record.scratch_names ?? [];
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string'))
    return 'invalid retirement scratch snapshot';
  if (!(await (options.prune_ticket_scratch ?? prune_ticket_scratch)(record.ticket_id, names)))
    return 'Worker scratch is busy or not an owned real directory';
  return cleanup_ticket_folder(path, {
    signal: options.signal,
    admit_path: options.admit_path,
    git_execution: options.git_execution,
    own_work: 'discard',
  });
}
/**
 * The clean waits while the checkout is on another Ticket's branch, holds a live Ticket's
 * worktree, or a Worker is busy.
 */
async function remove_own_throwaway_files(
  path: string,
  ticket_id: string,
  states: ReadonlyMap<string, WorkspaceState>,
  active: ReadonlySet<string>,
  options: WorkspaceCleanupOptions,
): Promise<void> {
  if (options.apply === false) return;
  for (const checkout of await managed_checkouts(path))
    await remove_throwaway_files_of(checkout, ticket_id, states, active, options);
}
async function managed_checkouts(path: string): Promise<string[]> {
  const main = ticket_worktree(path);
  return [
    ...((await entry_stat(join(main, '.git'))) ? [main] : []),
    ...(await further_checkouts(path)).map(([, checkout]) => checkout),
  ];
}
async function remove_throwaway_files_of(
  checkout: string,
  ticket_id: string,
  states: ReadonlyMap<string, WorkspaceState>,
  active: ReadonlySet<string>,
  options: WorkspaceCleanupOptions,
): Promise<void> {
  try {
    const branch = await git(checkout, ['symbolic-ref', '--short', 'HEAD'], options);
    if ([...branch.stdout.matchAll(ticket_mentions)].some((match) => match[0] !== ticket_id))
      return;
    if (await reason_to_keep(checkout, states, active, options, 'discard')) return;
    await in_place(ticket_id, () => remove_throwaway_files(checkout, options), options);
  } catch (error) {
    options.signal?.throwIfAborted();
    console.warn('Ticket throwaway files could not be removed', checkout, error);
  }
}
function in_place(
  ticket_id: string,
  change: () => Promise<void>,
  options: WorkspaceCleanupOptions,
): MaybePromise<boolean> {
  return options.guard_in_place
    ? options.guard_in_place(ticket_id, change)
    : change().then(() => true);
}
async function done_checkout(
  path: string,
  ticket_id: string,
  states: ReadonlyMap<string, WorkspaceState>,
  active: ReadonlySet<string>,
  options: WorkspaceCleanupOptions,
): Promise<string | TicketHeads> {
  const checkout = ticket_worktree(path);
  if (!(await entry_stat(join(checkout, '.git')))) return 'Ticket artifacts remain for seven days';
  for (const checkout of await managed_checkouts(path)) {
    if ((await workspace_ticket_owners(checkout, options)).some((owner) => owner !== ticket_id))
      return 'mixed Ticket ownership requires User review';
    const kept = await reason_to_keep(checkout, states, active, options, 'discard');
    if (kept) return kept;
  }
  const published = await published_checkouts(path, options);
  return typeof published === 'string' ? `${published}; the code waits for day seven` : published;
}
export async function retry_retired_workspaces(
  retired: string,
  options: WorkspaceOptions = {},
): Promise<CleanupResult> {
  retired = admit(retired, options);
  const result: CleanupResult = { removed: [], skipped: [] },
    info = await entry_stat(retired);
  if (!info?.isDirectory() || info.isSymbolicLink()) return result;
  for (const name of (await readdir(retired)).filter((name) => name.endsWith('.json')).sort()) {
    const record_path = join(retired, name);
    try {
      const record = await json<RetirementRecord>(record_path),
        target = admit(record.target, options);
      if (dirname(target) !== retired || (await entry_stat(target))?.isSymbolicLink())
        throw new Error('invalid retirement target');
      if (!(await entry_stat(target))) {
        await unlink(record_path);
        continue;
      }
      await open_closed_folders(target, options.signal);
      const reason = await remove_retired(target, options);
      if (reason === null) {
        result.removed.push(target);
        await unlink(record_path);
      } else result.skipped.push({ path: target, reason });
    } catch (error) {
      result.skipped.push({ path: record_path, reason: String(error) });
    }
  }
  return result;
}
async function allocated_bytes(root: string): Promise<number> {
  const info = await entry_stat(root);
  if (!info) return 0;
  if (!info.isDirectory()) return info.nlink > 1 ? 0 : info.blocks * 512;
  let total = 0;
  for (const name of await readdir(root))
    try {
      total += await allocated_bytes(join(root, name));
    } catch (error) {
      console.warn('retired workspace size could not be measured', join(root, name), error);
    }
  return total;
}
export async function cleanup_local_workspaces(
  tickets_root: string,
  states: ReadonlyMap<string, WorkspaceState>,
  now: number,
  options: WorkspaceCleanupOptions = {},
): Promise<CleanupResult> {
  tickets_root = admit(tickets_root, options);
  await mkdir(dirname(tickets_root), { recursive: true });
  const descriptor = await open(
    join(dirname(tickets_root), '.ticket-workspace-cleanup.lock'),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const error = flock(descriptor.fd, 'try-exclusive');
      if (!error) break;
      if (error !== os_constants.errno.EAGAIN && error !== os_constants.errno.EWOULDBLOCK)
        throw new Error('Cannot lock workspace cleanup');
      await setTimeout(20, undefined, { signal: options.signal });
    }
    const result = await cleanup_pass(tickets_root, states, now, options);
    if (options.apply !== false) {
      await clean_mirrors(now, options);
      if (options.npm_dependency_cache_root !== undefined)
        await clean_npm_dependency_cache(options.npm_dependency_cache_root, now).catch((error) => {
          options.signal?.throwIfAborted();
          console.warn('npm dependency cache cleanup failed', error);
        });
    }
    return result;
  } finally {
    await descriptor.close();
  }
}
async function cleanup_pass(
  tickets_root: string,
  states: ReadonlyMap<string, WorkspaceState>,
  now: number,
  options: WorkspaceCleanupOptions,
): Promise<CleanupResult> {
  const result: CleanupResult = { removed: [], skipped: [] },
    manifest: unknown[] = [],
    eligible: {
      path: string;
      served_files: boolean;
      checkout_only: boolean;
      published?: TicketHeads;
      workspace: DirectoryIdentity;
      identity?: WorkspaceIdentity;
      keep: boolean;
      cache?: DirectoryIdentity;
      report: { build_cache: string };
    }[] = [];
  const active = options.active_ticket_ids ?? new Set<string>();
  const open_ended = async (path: string, state: WorkspaceState) => {
    if (options.apply !== false && !state.is_backlogged)
      await open_closed_folders(path, options.signal);
  };
  const cache_hold = (path: string, state: WorkspaceState) =>
    reason_to_keep(path, states, active, options, state.is_backlogged ? 'cache' : 'discard');
  for (let root of [tickets_root, ...(options.extra_roots ?? [])]) {
    root = admit(root, options);
    const info = await entry_stat(root);
    if (!info?.isDirectory() || info.isSymbolicLink()) continue;
    for (const name of (await readdir(root)).sort()) {
      const path = admit(join(root, name), options);
      const entry = await entry_stat(path);
      if (entry?.isSymbolicLink()) continue;
      const ticket_id = ticket_match.exec(name)?.[1] ?? null,
        state =
          process.platform === 'darwin' && name !== ticket_id
            ? undefined
            : states.get(ticket_id ?? ''),
        eligible_at = state?.done_at == null ? null : state.done_at + RETENTION_SECONDS,
        expired = state?.deleted || (eligible_at !== null && now >= eligible_at);
      let published: TicketHeads | undefined;
      let cache: DirectoryIdentity | undefined;
      let identity: WorkspaceIdentity | undefined;
      let cache_outcome = 'absent';
      let reason: string | null,
        served_files = false;
      try {
        const output =
          root === tickets_root && entry?.isDirectory()
            ? await entry_stat(join(path, BUILD_CACHE_DIRECTORY))
            : null;
        if (output) cache_outcome = output.isDirectory() ? 'retained' : 'not a directory';
        if (root !== tickets_root)
          reason = 'legacy scratch outside Ticket files requires one-time User review';
        else if (entry?.isDirectory() && (await readdir(path)).join('/') === LOGS_DIRECTORY)
          reason = 'only logs remain';
        else if (!state) reason = 'Ticket owner or end date is unknown; User review required';
        else if (
          active.has(ticket_id!) ||
          (!state.deleted && state.done_at === null && !state.is_backlogged)
        )
          reason = 'Ticket is active';
        else if (
          !(await entry_stat(join(path, OWNERSHIP_FILE))) &&
          // Before day seven only Regular Staff' own checkout or a build cache can change the answer.
          // The walk through every served file waits until the folder can go.
          ((!expired &&
            !state.is_backlogged &&
            !output?.isDirectory() &&
            !(await entry_stat(join(ticket_worktree(path), '.git')))) ||
            !(await open_ended(path, state).then(() => checkouts(path))).length)
        ) {
          served_files = true;
          reason = expired ? null : 'Ticket artifacts remain for seven days';
        } else {
          await open_ended(path, state);
          if (output?.isDirectory()) {
            identity = read_workspace_identity(path, state.ticket_id);
            // A repository inside the cache can still own another Ticket's worktree.
            const cache_path = join(path, BUILD_CACHE_DIRECTORY);
            const hold = await cache_hold(cache_path, state);
            if (hold) {
              cache_outcome = hold;
              result.skipped.push({ path: cache_path, reason: hold });
            } else {
              cache = output;
              cache_outcome = 'pending';
            }
          }
          // A pause never authorizes Git clean or retirement of the checkout.
          if (state.is_backlogged) reason = 'Ticket is backlogged';
          else {
            await remove_own_throwaway_files(path, ticket_id!, states, active, options);
            if (expired) reason = await reason_to_keep(path, states, active, options, 'discard');
            else {
              const result = await done_checkout(path, ticket_id!, states, active, options);
              reason = typeof result === 'string' ? result : null;
              if (typeof result !== 'string') published = result;
            }
          }
        }
      } catch (error) {
        options.signal?.throwIfAborted();
        reason = `cleanup inspection failed: ${String(error)}`;
      }
      const report = {
        build_cache: cache_outcome,
        path,
        ticket_id,
        eligible_at,
        allocated_bytes: options.measure_size ? await allocated_bytes(path) : null,
        preservation_reason: reason,
      };
      manifest.push(report);
      if (reason) result.skipped.push({ path, reason });
      if ((!reason || cache) && entry?.isDirectory())
        eligible.push({
          workspace: entry,
          identity,
          keep: !!reason,
          cache,
          report,
          path,
          served_files,
          checkout_only: !expired,
          published,
        });
    }
  }
  const write_report = () =>
    write_json(
      options.report_path ?? join(dirname(tickets_root), 'ticket-workspaces-cleanup.json'),
      {
        at: now,
        folders: manifest,
        ...(options.expired_simulator_records?.length
          ? { expired_simulator_records: options.expired_simulator_records }
          : {}),
      },
    );
  await write_report();
  if (options.apply === false) return result;
  const retired = admit(retired_ticket_folders(tickets_root), options);
  const retried = await retry_retired_workspaces(retired, options);
  result.removed.push(...retried.removed);
  result.skipped.push(...retried.skipped);
  for (const item of eligible) {
    const { path, served_files, checkout_only, keep, cache, report } = item;
    const cache_path = join(path, BUILD_CACHE_DIRECTORY);
    let detached_cache: string | undefined;
    try {
      const before = await options.before_remove?.(path);
      if (before) throw new Error(before);
      const state = states.get(ticket_match.exec(basename(path))![1]!)!;
      if (served_files) {
        let reason: string | null = null;
        const ran = await in_place(
          state.ticket_id,
          async () => {
            reason = await clear_served_files(path, options);
          },
          options,
        );
        if (!ran) reason = 'retirement authorization refused';
        if (reason) result.skipped.push({ path, reason });
        else result.removed.push(path);
        continue;
      }
      const identity = item.identity ?? workspace_identity(path, { create: false });
      const scratch = keep
        ? []
        : await (options.snapshot_ticket_scratch ?? snapshot_ticket_scratch)(state.ticket_id);
      let target: string | undefined;
      let heads = item.published;
      // Recheck the contents under the start lock after any Worker stop, because the same inode
      // can gain a repository while the initial inventory waits.
      const inspect = async () => {
        if (!same_directory(path, item.workspace)) return 'Ticket directory changed';
        const checkout = ticket_worktree(path);
        if (item.published) {
          if (
            !(await entry_stat(checkout))?.isDirectory() ||
            !isDeepStrictEqual(await ticket_heads(path, options), item.published)
          )
            return 'Ticket branches changed before cleanup';
          for (const checkout of await managed_checkouts(path)) {
            const status = await git(checkout, ['status', '--porcelain'], options);
            if (status.returncode || status.stdout.trim())
              return 'Ticket checkout contains uncommitted work';
            const stashed = await stashed_work(checkout, options);
            if (stashed) return stashed;
          }
        } else if (
          !keep &&
          !state.deleted &&
          !checkout_only &&
          (await entry_stat(checkout))?.isDirectory() &&
          (await entry_stat(join(checkout, '.git')))
        ) {
          heads = (await ticket_heads(path, options, 'readable')) ?? undefined;
        }
        if (!cache) return null;
        if (!same_directory(cache_path, cache)) return 'Build cache changed before removal';
        return cache_hold(cache_path, state);
      };
      // No await may fall between the locked identity checks and the renames, even when both can
      // go.
      const detach = () => {
        options.signal?.throwIfAborted();
        if (!same_directory(path, item.workspace)) throw new Error('Ticket directory changed');
        const current = read_workspace_identity(path, state.ticket_id);
        if (
          current.machine_id !== identity.machine_id ||
          current.workspace_id !== identity.workspace_id
        )
          throw new Error('Workspace ownership changed');
        if (cache) {
          if (!same_directory(cache_path, cache))
            throw new Error('Build cache changed before removal');
          if (keep || checkout_only)
            detached_cache = detach_cache(cache_path, retired, state, identity, cache);
        }
        if (!keep) {
          target = record_retirement(path, retired, state, identity, scratch, checkout_only);
          if (heads) record_checkout(path, heads);
          detach_workspace(path, target, checkout_only);
        }
      };
      try {
        const hold = options.guard_retirement
          ? await options.guard_retirement(path, state, identity, detach, inspect)
          : await inspect();
        if (hold) throw new Error(hold);
        if (!options.guard_retirement) detach();
      } catch (error) {
        if (target) await discard_preparation(target, checkout_only);
        throw error;
      }
      if (target) {
        const reason = await remove_retired(target, options);
        if (reason) result.skipped.push({ path: target, reason });
        else result.removed.push(checkout_only ? ticket_worktree(path) : path);
        if (cache && !checkout_only)
          report.build_cache = reason ? 'detached: ' + reason : 'removed';
      }
    } catch (error) {
      const reason = `cleanup failed: ${String(error)}`;
      if (cache) report.build_cache = reason;
      result.skipped.push({ path: keep ? cache_path : path, reason });
    }
    if (detached_cache) {
      try {
        const reason = await remove_retired(detached_cache, options);
        if (reason) throw new Error(reason);
        report.build_cache = 'removed';
        result.removed.push(cache_path);
      } catch (error) {
        report.build_cache = `detached, retry pending: ${String(error)}`;
        result.skipped.push({ path: detached_cache, reason: report.build_cache });
      }
    }
  }
  if (eligible.some((item) => item.cache)) await write_report();
  return result;
}
