/** The checkouts and the pull requests of one Ticket, as the home asks for them. */
import { join } from 'node:path';
import { NamedFifoLocks, type FifoLock } from '../../../conversation/runtime/state.ts';
import { ticket_folder, ticket_worktree } from '../../../files/logic/ticket_folder.ts';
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

/** By Ticket folder. Each add takes every missing repository, so two at once download the same. */
const adds = new NamedFifoLocks();

export async function answer_ticket_code(
  { ticket_id, operation, repository, notice }: TicketCodeRequest,
  signal: AbortSignal,
  dependencies: TicketCodeDependencies,
): Promise<TicketCodeResult> {
  const { workspace_lock, tell_worker } = dependencies;
  const options = { ...dependencies.workspace, signal };
  try {
    if (!/^t_[0-9a-z]+$/.test(ticket_id)) throw new Error('Invalid Ticket.');
    const folder = ticket_folder(dependencies.ticket_folders, ticket_id);
    // Without a checkout there is no Worker yet. Its start gets every repository of the Ticket.
    const is_prepared = async () =>
      Boolean(await entry_stat(join(ticket_worktree(folder), '.git')));
    if (operation === 'prepare') {
      const made = await adds.run(folder, () =>
        add_further_checkouts(
          folder,
          ticket_id,
          repository,
          (work) => workspace_lock.run(async () => ((await is_prepared()) ? work() : null)),
          options,
        ),
      );
      if (notice && made.length) await tell_worker(ticket_id, notice);
      return { error: null, checkouts: [], pull_requests: null };
    }
    const checkouts = (await is_prepared())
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
