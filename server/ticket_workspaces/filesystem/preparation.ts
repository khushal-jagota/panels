import { readFileSync } from 'node:fs';
import { mkdir, readdir, realpath, rename, rm, unlink } from 'node:fs/promises';
import { LOGS_DIRECTORY, prepare_agent_home } from '../../agent_homes/agent_home.ts';
import { dirname, join, resolve } from 'node:path';
import { OWNERSHIP_FILE } from '../contracts.ts';
import {
  retired_ticket_folders,
  ticket_artifacts_folder,
  ticket_worktree,
} from '../../files/logic/ticket_folder.ts';
import type {
  ProjectRepository,
  RetirementRecord,
  WorkspaceMarker,
  WorkspaceOptions,
} from '../contracts.ts';
import { checkout_record_path, read_checkout_record } from './checkout_record.ts';
import { clone_from_origin } from './clone.ts';
import {
  fetch_published_revision,
  pending_move,
  recover_published_checkout,
  validate_clone,
  with_arrived_move,
} from './checkout_recovery.ts';
import { keep_recorded_further, prepare_further_checkouts } from './further_checkouts.ts';
import {
  admit,
  entry_stat,
  git,
  json,
  unfinished_clone,
  workspace_identity,
  note_asks_first,
  write_marker,
  write_json_sync,
  read_workspace_identity,
} from './shared.ts';

async function registered(
  repository: string,
  destination: string,
  branch?: string | null,
  options: WorkspaceOptions = {},
): Promise<boolean> {
  const result = await git(repository, ['worktree', 'list', '--porcelain'], options);
  if (result.returncode) throw new Error('Cannot inspect registered Ticket worktrees');
  return result.stdout
    .trim()
    .split('\n\n')
    .some((block) => {
      const lines = block.split('\n');
      return (
        lines.includes(`worktree ${destination}`) &&
        (branch == null || lines.includes(`branch refs/heads/${branch}`))
      );
    });
}
async function validate(
  repository: string,
  destination: string,
  branch?: string | null,
  options: WorkspaceOptions = {},
): Promise<void> {
  if (
    !(await entry_stat(join(destination, '.git')))?.isFile() ||
    !(await registered(repository, destination, branch, options))
  )
    throw new Error('Ticket workspace is not its registered Git worktree');
  const expected = await git(
    repository,
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    options,
  );
  const current = await git(
    destination,
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    options,
  );
  const actual = await git(destination, ['rev-parse', '--show-toplevel'], options);
  if (
    expected.returncode ||
    current.returncode ||
    actual.returncode ||
    expected.stdout !== current.stdout ||
    (await realpath(actual.stdout.trim())) !== destination
  )
    throw new Error('Ticket workspace belongs to another repository or path');
}
async function prove_complete(destination: string, options: WorkspaceOptions): Promise<void> {
  const metadata = await git(destination, ['rev-parse', '--absolute-git-dir'], options);
  if (metadata.returncode) throw new Error('Cannot verify the interrupted Ticket Git metadata');
  if (await entry_stat(join(metadata.stdout.trim(), 'locked')))
    throw new Error('Interrupted Ticket checkout is incomplete (Git initialization lock remains)');
  const head = await git(destination, ['ls-tree', '-r', '-z', 'HEAD'], options),
    index = await git(destination, ['ls-files', '-z'], options);
  if (head.returncode || index.returncode)
    throw new Error('Cannot verify the interrupted Ticket checkout');
  const indexed = new Set(index.stdout.split('\0'));
  for (const entry of head.stdout.split('\0').filter(Boolean)) {
    if (entry.startsWith('160000 ')) continue;
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (!indexed.has(path) || !(await entry_stat(join(destination, path))))
      throw new Error(
        'Interrupted Ticket checkout is incomplete; complete the checkout before retry',
      );
  }
}
async function repair_previous(
  root: string,
  repository: string,
  ticket_id: string,
  options: WorkspaceOptions,
): Promise<void> {
  const retired = retired_ticket_folders(dirname(root));
  const info = await entry_stat(retired);
  if (!info) return;
  if (info.isSymbolicLink()) throw new Error('Retirement directory must not be a symlink');
  let removed = false;
  for (const name of await readdir(retired)) {
    if (!name.endsWith('.json')) continue;
    const record = await json<RetirementRecord>(join(retired, name));
    if (record.source !== root || record.ticket_id !== ticket_id) continue;
    const target = record.target;
    if (dirname(target) !== retired || (await entry_stat(target))?.isSymbolicLink())
      throw new Error('Invalid recorded retirement target');
    if (!(await entry_stat(target))) continue;
    const marker_path = join(target, OWNERSHIP_FILE),
      info = await entry_stat(marker_path);
    if (!info?.isFile() || info.isSymbolicLink())
      throw new Error('Retired checkout ownership is unavailable');
    const marker = await json<WorkspaceMarker>(marker_path);
    if (marker.ticket_id !== ticket_id)
      throw new Error('Retired checkout ownership does not match');
    if (marker.worktree === undefined) continue;
    if (marker.worktree !== ticket_worktree(root))
      throw new Error('Retired checkout ownership does not match');
    if (marker.repository !== repository) continue;
    const checkout = ticket_worktree(target),
      checkout_info = await entry_stat(checkout);
    if (!checkout_info) {
      removed = true;
      continue;
    }
    if (checkout_info.isSymbolicLink() || !(await entry_stat(join(checkout, '.git')))?.isFile())
      throw new Error('Retired checkout is not its recorded linked worktree');
    const expected = await git(
        repository,
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        options,
      ),
      actual = await git(
        checkout,
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        options,
      );
    if (expected.returncode || actual.returncode || expected.stdout !== actual.stdout)
      throw new Error('Retired checkout belongs to another repository');
    const repaired = await git(repository, ['worktree', 'repair', checkout], options);
    if (repaired.returncode)
      throw new Error(`Cannot repair retired Ticket worktree: ${repaired.stderr.trim()}`);
    await validate(repository, checkout, null, options);
  }
  if (removed && (await registered(repository, ticket_worktree(root), null, options)))
    throw new Error('Retired checkout is missing but its former path remains registered');
}
// A backend can fail to start after Git succeeds. Keep the notice through
// retries until a prompt actually reaches the Worker.
async function finish_clone(
  root: string,
  marker: WorkspaceMarker,
  options: WorkspaceOptions,
): Promise<string> {
  const path = join(root, OWNERSHIP_FILE);
  marker.preparing = false;
  write_marker(path, marker);
  if (marker.fresh_copy_notice) {
    options.on_fresh_copy?.(() => {
      const current = read_workspace_identity(root, marker.ticket_id);
      if (current.workspace_id !== marker.workspace_id) return;
      const latest = JSON.parse(readFileSync(path, 'utf8')) as WorkspaceMarker;
      delete latest.fresh_copy_notice;
      write_json_sync(path, latest);
    });
  }
  return ticket_worktree(root);
}

async function prepare_main_checkout(
  root: string,
  ticket_id: string,
  repository: ProjectRepository | null,
  options: WorkspaceOptions = {},
): Promise<string> {
  root = admit(root, options);
  const identity = workspace_identity(root);
  root = await realpath(root);
  const destination = ticket_worktree(root),
    marker_path = join(root, OWNERSHIP_FILE);
  const entry = await entry_stat(destination);
  if (entry?.isSymbolicLink()) throw new Error('Ticket workspace must not be a symlink');
  const marker = await json<WorkspaceMarker>(marker_path);
  if (marker.ticket_id !== ticket_id) throw new Error('Ticket workspace ownership does not match');
  if (options.without_instructions) await mkdir(join(root, LOGS_DIRECTORY), { recursive: true });
  else
    await prepare_agent_home(
      root,
      'worker',
      undefined,
      options.staff_command,
      options.memory_enabled,
      options.starting_home,
    );
  await mkdir(ticket_artifacts_folder(root), { recursive: true });
  const repository_url = repository?.repository_url ?? null;
  let default_branch = repository?.starting_branch ?? repository?.default_branch ?? null;
  if (default_branch !== null && repository_url === null)
    throw new Error('Cannot prepare Ticket workspace: default_branch requires repository_url');
  if (marker.worktree !== undefined && marker.worktree !== destination)
    throw new Error('Ticket workspace path changed; User review required');
  // A legacy linked checkout can outlive its machine-local repository path.
  // Prefer the local branch while its repository exists, even if it is unpushed.
  const selected = marker.repository ?? null;
  const missing_checkout =
    !entry &&
    !marker.preparing &&
    (marker.worktree === undefined
      ? marker.recovered_published_revision != null && marker.recovered_published_branch != null
      : marker.checkout_kind === 'clone' || (selected !== null && !(await entry_stat(selected))));
  if (marker.worktree !== undefined && marker.checkout_kind === 'clone' && !missing_checkout) {
    if (!entry && marker.preparing) {
      const temporary = join(root, marker.temporary ?? '');
      if (dirname(temporary) !== root || !marker.temporary?.startsWith('.clone-'))
        throw new Error('Interrupted Ticket clone ownership is invalid');
      await validate_clone(temporary, marker.branch, options);
      await prove_complete(temporary, options);
      await rename(temporary, destination);
    }
    if (!(await entry_stat(destination))?.isDirectory())
      throw new Error('The managed Ticket workspace is missing or incomplete');
    await validate_clone(destination, marker.preparing ? marker.branch : null, options);
    if (await recover_published_checkout(root, marker, destination, repository, options))
      write_marker(marker_path, marker);
    if (marker.preparing) await prove_complete(destination, options);
    return finish_clone(root, marker, options);
  }
  if (marker.worktree !== undefined && !missing_checkout) {
    if (selected === null && repository_url !== null)
      throw new Error('Ticket workspace repository or path changed; User review required');
    if (!marker.preparing) {
      if (!entry && selected === null) await mkdir(destination);
      else if (!entry && selected && marker.branch) {
        // Old linked worktrees keep their local branch in the original repository.
        // Never force removal of a registration or reset the branch.
        const restored = await git(
          selected,
          ['worktree', 'add', destination, marker.branch],
          options,
        );
        if (restored.returncode)
          throw new Error('Cannot restore the original linked Ticket branch');
      } else if (!entry?.isDirectory()) throw new Error('The managed Ticket workspace is missing');
      if (selected) await validate(selected, destination, entry ? null : marker.branch, options);
      if (await recover_published_checkout(root, marker, destination, repository, options))
        write_marker(marker_path, marker);
      return destination;
    }
  } else {
    if (entry) throw new Error('Ticket worktree exists without preparation ownership evidence');
    const saved = await read_checkout_record(root, marker);
    if ((saved || missing_checkout) && !repository_url)
      throw new Error('Cannot restore the Ticket checkout without its Project repository');
    if (repository_url !== null) {
      const move = pending_move(repository, saved ?? marker, options);
      const restore = move ?? saved;
      const revision = restore?.revision;
      const previous_branch = marker.branch ?? marker.recovered_published_branch;
      let branch =
        restore?.branch ??
        (missing_checkout
          ? previous_branch
          : `ticket/${ticket_id}-workspace-${identity.workspace_id.slice(0, 12)}`);
      if (!branch) throw new Error('Cannot identify the missing Ticket branch');
      // Only a first clone can overlap transport startup. Recheck ownership and the empty
      // destination under the workspace lock before touching Git.
      const { defer_clone, ...immediate } = options;
      if (options.after_move && !marker.after_move) {
        // A later start does not know about the move.
        marker.after_move = true;
        write_marker(marker_path, marker);
      }
      let on_default_branch = false;
      if (marker.after_move && !restore && !missing_checkout && default_branch !== null) {
        const found = await git(
          root,
          ['ls-remote', '--', repository_url, `refs/heads/${default_branch}`],
          options,
        );
        // Only an answer without the branch proves that it is gone. The clone reports the rest.
        if (!found.returncode && !found.stdout.trim()) {
          await options.tell_worker?.(
            `Branch ${default_branch} is not on origin. The checkout starts from the default branch of origin.`,
          );
          default_branch = null;
          on_default_branch = true;
        }
      }
      if (defer_clone && !restore && !missing_checkout && !on_default_branch) {
        defer_clone(async (signal) => {
          await prepare_main_checkout(root, ticket_id, repository, { ...immediate, signal });
        });
        return destination;
      }
      const temporary = unfinished_clone(root);
      let recorded = false;
      try {
        await clone_from_origin(
          root,
          repository_url,
          temporary,
          restore || missing_checkout
            ? ['--no-checkout']
            : default_branch !== null
              ? ['--branch', default_branch]
              : [],
          default_branch !== null ? `${repository_url} (${default_branch})` : repository_url,
          options,
        );
        let start = revision;
        let fresh = false;
        if (revision != null) await fetch_published_revision(temporary, revision, options);
        else if (missing_checkout) {
          // A full set of remote branch refs came with the clone. Only a
          // genuinely absent ref permits a fresh start on the configured base.
          const ref = `refs/remotes/origin/${branch}`;
          const remote = await git(temporary, ['show-ref', '--verify', '--quiet', ref], options);
          if (remote.returncode === 0) start = ref;
          else if (remote.returncode !== 1)
            throw new Error('Cannot check the Ticket branch on origin');
          else if (marker.recovered_published_revision) {
            // A previously applied move is still a recovery source when its
            // checkout and origin branch both disappeared after the move.
            branch = marker.recovered_published_branch ?? branch;
            start = marker.recovered_published_revision;
            await fetch_published_revision(temporary, start, options);
          } else {
            start = `refs/remotes/origin/${default_branch ?? 'HEAD'}`;
            fresh = true;
          }
        }
        // Only this private --no-checkout clone has an empty index to populate.
        const switched = await git(
          temporary,
          start == null
            ? ['switch', '-c', branch]
            : ['switch', '--discard-changes', '-C', branch, start],
          options,
        );
        if (switched.returncode)
          throw new Error(
            fresh
              ? `Cannot restore the Ticket from ${default_branch ?? 'the remote HEAD'}`
              : 'Cannot create the Ticket branch',
          );
        await validate_clone(temporary, branch, options);
        Object.assign(marker, {
          repository: null,
          branch,
          worktree: destination,
          preparing: true,
          checkout_kind: 'clone',
          fresh_copy_notice: fresh || undefined,
          after_move: undefined,
          recovered_published_revision:
            repository?.published_revision ?? marker.recovered_published_revision,
          recovered_published_branch:
            repository?.published_branch ?? marker.recovered_published_branch,
          recovered_move_id: options.arrived_move ?? marker.recovered_move_id,
          temporary: temporary.slice(root.length + 1),
        });
        write_marker(marker_path, marker);
        recorded = true;
        if (saved) await unlink(checkout_record_path(root));
        await rename(temporary, destination);
      } finally {
        if (!recorded && (await entry_stat(temporary))) await rm(temporary, { recursive: true });
      }
      return finish_clone(root, marker, options);
    }
    Object.assign(marker, {
      repository: null,
      branch: null,
      worktree: destination,
      preparing: true,
      initial_commit: null,
    });
    write_marker(marker_path, marker);
  }
  if (selected === null) await mkdir(destination, { recursive: true });
  else if (await entry_stat(destination)) {
    await validate(selected, destination, marker.branch, options);
    await prove_complete(destination, options);
  } else {
    await repair_previous(root, selected, ticket_id, options);
    const existing = await git(
      selected,
      ['rev-parse', '--verify', '--quiet', `refs/heads/${marker.branch}`],
      options,
    );
    let args: string[];
    if (existing.returncode === 0) {
      if (existing.stdout.trim() !== marker.initial_commit)
        throw new Error('Interrupted Ticket branch changed; User review required');
      args = ['worktree', 'add', destination, marker.branch!];
    } else if (existing.returncode === 1)
      args = ['worktree', 'add', '-b', marker.branch!, destination, marker.initial_commit!];
    else throw new Error('Cannot inspect the interrupted Ticket branch');
    const result = await git(selected, args, options);
    if (result.returncode)
      throw new Error(`Cannot prepare Ticket worktree: ${result.stderr.trim()}`);
    await validate(selected, destination, marker.branch, options);
  }
  marker.preparing = false;
  write_marker(marker_path, marker);
  return destination;
}

/** The main checkout, then each further one. Its folder is the answer. */
export async function prepare_workspace(
  root: string,
  ticket_id: string,
  repository: ProjectRepository | null,
  options: WorkspaceOptions = {},
): Promise<string> {
  const { checkout_asks_first, ...of_folder } = options;
  if (checkout_asks_first) {
    workspace_identity(admit(root, options));
    note_asks_first(admit(root, options));
  }
  options = await with_arrived_move(admit(root, options), {
    ...of_folder,
    ticket_folder: admit(root, options),
  });
  const { defer_clone, ...immediate } = options;
  let deferred = false;
  await keep_recorded_further(admit(root, options));
  const destination = await prepare_main_checkout(root, ticket_id, repository, {
    ...options,
    ...(defer_clone
      ? {
          defer_clone: (finish) => {
            deferred = true;
            defer_clone(async (signal) => {
              await finish(signal);
              await prepare_further_checkouts(root, ticket_id, repository, {
                ...immediate,
                signal,
              });
            });
          },
        }
      : {}),
  });
  if (!deferred) await prepare_further_checkouts(root, ticket_id, repository, options);
  return destination;
}
