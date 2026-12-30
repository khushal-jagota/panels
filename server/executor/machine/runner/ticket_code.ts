/** The checkouts and the pull requests of one Ticket, as the home asks for them. */
import { once } from 'node:events';
import { join } from 'node:path';
import { NamedFifoLocks, type FifoLock } from '../../../conversation/runtime/state.ts';
import { ticket_folder, ticket_worktree } from '../../../files/logic/ticket_folder.ts';
import { added_repository_notice } from '../../../ticket_workspaces/contracts.ts';
import type { WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import { add_further_checkouts } from '../../../ticket_workspaces/filesystem/further_checkouts.ts';
import { entry_stat } from '../../../ticket_workspaces/filesystem/shared.ts';
import { unpushed_files } from '../../../ticket_workspaces/filesystem/unpushed_files.ts';
import type { TicketCodeRequest, TicketCodeResult } from '../../wire.generated.ts';

export interface TicketCodeDependencies {
  readonly ticket_folders: string;
  readonly workspace_lock: FifoLock;
  readonly workspace: Pick<WorkspaceOptions, 'git_execution' | 'mirror_root'>;
  /** What the Worker of this Ticket must hear with its next message. */
  readonly tell_worker: (ticket_id: string, words: string) => Promise<void>;
}

/** By Ticket folder, because two at once can download the same. */
const adds = new NamedFifoLocks();
// Without a checkout there is no Worker yet. Its start gets every repository of the Ticket.
const is_prepared = async (folder: string) =>
  Boolean(await entry_stat(join(ticket_worktree(folder), '.git')));

function add_repositories(
  { ticket_id, repository }: Pick<TicketCodeRequest, 'ticket_id' | 'repository'>,
  signal: AbortSignal,
  { ticket_folders, workspace_lock, workspace }: TicketCodeDependencies,
  announce: (name: string, known: boolean) => Promise<void>,
  tell_worker?: (words: string) => Promise<void>,
): Promise<void> {
  const folder = ticket_folder(ticket_folders, ticket_id);
  return adds.run(folder, () =>
    add_further_checkouts(
      folder,
      ticket_id,
      repository,
      (work) => workspace_lock.run(async () => ((await is_prepared(folder)) ? work() : null)),
      announce,
      { ...workspace, signal, tell_worker },
    ),
  );
}

/**
 * Before a start takes the lock of the machine. It waits for a running add, and gets what the home
 * added a moment ago, because a download inside that lock stops every other start.
 */
export async function add_repositories_before_start(
  request: Pick<TicketCodeRequest, 'ticket_id' | 'repository'>,
  signal: AbortSignal,
  dependencies: TicketCodeDependencies,
): Promise<void> {
  if (!request.repository.further?.length) return;
  signal.throwIfAborted();
  const tell = (words: string) => dependencies.tell_worker(request.ticket_id, words);
  await Promise.race([
    add_repositories(
      request,
      signal,
      dependencies,
      // The start cannot know whether the Worker asked for it.
      async (name, known) => {
        if (!known) await tell(added_repository_notice(name));
      },
      tell,
    ),
    // The add of someone else does not end with this start.
    once(signal, 'abort').then(() => signal.throwIfAborted()),
  ]);
}

export async function answer_ticket_code(
  { ticket_id, operation, repository, notice }: TicketCodeRequest,
  signal: AbortSignal,
  dependencies: TicketCodeDependencies,
): Promise<TicketCodeResult> {
  const options = { ...dependencies.workspace, signal };
  try {
    if (!/^t_[0-9a-z]+$/.test(ticket_id)) throw new Error('Invalid Ticket.');
    const folder = ticket_folder(dependencies.ticket_folders, ticket_id);
    if (operation === 'prepare') {
      await add_repositories({ ticket_id, repository }, signal, dependencies, async () => {
        if (notice) await dependencies.tell_worker(ticket_id, notice);
      });
      return { error: null, checkouts: [], pull_requests: null };
    }
    const checkouts = (await is_prepared(folder))
      ? await unpushed_files(folder, repository, options)
      : [];
    // The home asks GitHub. Older machines still answer this themselves.
    return { error: null, checkouts, pull_requests: null };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      checkouts: [],
      pull_requests: null,
    };
  }
}
