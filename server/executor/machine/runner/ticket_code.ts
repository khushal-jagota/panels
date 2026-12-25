/** The checkouts and the pull requests of one Ticket, as the home asks for them. */
import { join } from 'node:path';
import type { FifoLock } from '../../../conversation/runtime/state.ts';
import { ticket_folder, ticket_worktree } from '../../../files/logic/ticket_folder.ts';
import type { WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import {
  fill_further_mirrors,
  prepare_further_checkouts,
} from '../../../ticket_workspaces/filesystem/further_checkouts.ts';
import { entry_stat } from '../../../ticket_workspaces/filesystem/shared.ts';
import { unpushed_files } from '../../../ticket_workspaces/filesystem/unpushed_files.ts';
import type {
  TicketCodeRequest,
  TicketCodeResult,
  TicketPullRequest,
} from '../../wire.generated.ts';

export interface TicketCodeDependencies {
  readonly ticket_folders: string;
  readonly workspace_lock: FifoLock;
  readonly workspace: Pick<WorkspaceOptions, 'git_execution' | 'mirror_root'>;
  /** What the Worker of this Ticket must hear with its next message. */
  readonly tell_worker: (ticket_id: string, words: string) => Promise<void>;
  readonly pull_requests?: (ticket_id: string) => Promise<TicketPullRequest[] | null>;
}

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
    const prepared = await is_prepared();
    if (operation === 'prepare') {
      // A first copy of a large repository takes minutes. The lock holds every other start.
      if (prepared) await fill_further_mirrors(folder, repository, options);
      // The first start can hold the lock now, with the repositories of the Ticket before this one.
      const made = await workspace_lock.run(async () =>
        (await is_prepared())
          ? prepare_further_checkouts(folder, ticket_id, repository, options)
          : [],
      );
      if (notice && made.length) await tell_worker(ticket_id, notice);
      return { error: null, checkouts: [], pull_requests: null };
    }
    const [checkouts, pull_requests] = await Promise.all([
      prepared ? unpushed_files(folder, repository, options) : [],
      dependencies.pull_requests?.(ticket_id) ?? null,
    ]);
    return { error: null, checkouts, pull_requests };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      checkouts: [],
      pull_requests: null,
    };
  }
}
