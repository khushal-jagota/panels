/** Before a machine leaves, each added account signs out there, and its login folder goes. */
import { backend_executable_path } from '../../../conversation/snapshot/environment.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import type { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../../lifecycle/configuration.ts';
import type { WorkerSupervisionRuntime } from '../../../worker_supervision/runtime.ts';
import { create_machine_adapter_host, load_executor_drivers } from '../adapters.ts';
import { create_machine_catalog } from '../catalog/production.ts';
import type { ExecutorPaths } from '../configuration.ts';
import type { KeptWorkItem } from '../../wire.generated.ts';
import { delete_login_folder, login_folders_on_disk } from '../login_folders/delete.ts';
import type { AddedAccount } from '../login_folders/index.ts';
import { session_folders } from '../login_folders/removed_accounts.ts';
import { LeavingSignOuts } from '../login_folders/sign_out.ts';

/** A person can end the reason of a failure in this time. It is also the wait between two looks. */
export const LOOK_AGAIN_SECONDS = 600;
export interface AddedAccountsLeft {
  /** Unsaved work in a login folder. The login itself is gone. */
  readonly work: readonly KeptWorkItem[];
  readonly problem?: unknown;
}
/** The removal can run again much sooner than after ten minutes, and each try counts for the hour. */
export interface AddedAccountsState {
  readonly sign_outs: LeavingSignOuts;
  readonly next_try: number;
  readonly left: AddedAccountsLeft;
}

export interface AddedAccountsOptions {
  readonly paths: ExecutorPaths;
  readonly panels_server_url: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly child_processes: ChildProcesses;
  readonly worker_supervision: WorkerSupervisionRuntime;
  readonly signal: AbortSignal;
}
/** A problem does not throw, because the person must still hear of unsaved work on the machine. */
export async function remove_added_accounts(
  options: AddedAccountsOptions,
  before?: AddedAccountsState,
): Promise<AddedAccountsState> {
  const now = performance.now() / 1000;
  if (before !== undefined && now < before.next_try) return before;
  const sign_outs = before?.sign_outs ?? new LeavingSignOuts(LOOK_AGAIN_SECONDS);
  const work: KeptWorkItem[] = [];
  let problem: unknown;
  try {
    await sign_out_and_delete(options, sign_outs, work);
  } catch (error) {
    options.signal.throwIfAborted();
    problem = error;
  }
  return { sign_outs, next_try: now + LOOK_AGAIN_SECONDS, left: { work, problem } };
}
async function sign_out_and_delete(
  options: AddedAccountsOptions,
  sign_outs: LeavingSignOuts,
  work: KeptWorkItem[],
): Promise<void> {
  const { paths, environment, child_processes, signal } = options;
  const accounts = login_folders_on_disk(paths.root);
  if (accounts.length === 0) return;
  // The catalog closes them when it stops, and the search for unsaved work comes after it.
  const one_shot_children = new OneShotChildren(child_processes);
  const host = create_machine_adapter_host({
    drivers: await load_executor_drivers(),
    executor_root: paths.root,
    panels_server_url: options.panels_server_url,
    environment,
    executable_path: (name) => backend_executable_path(name, environment),
    child_processes,
    one_shot_children,
    worker_supervision: options.worker_supervision,
  });
  const catalog = create_machine_catalog({
    host,
    child_processes,
    one_shot_children,
    on_failure: (error) => console.warn('A sign-out left something open:', error.message),
  });
  const failed: string[] = [];
  const signed_out: AddedAccount[] = [];
  let refused: unknown;
  try {
    for (const account of accounts) {
      signal.throwIfAborted();
      try {
        if ((await sign_outs.sign_out(account, catalog)) === 'try_again')
          failed.push(host.account(account.program).label);
        else signed_out.push(account);
      } catch (error) {
        signal.throwIfAborted();
        // The other accounts still sign out.
        refused ??= error;
      }
    }
    // After all sign-outs, because each one looks at the logins of the other accounts.
    for (const account of signed_out)
      try {
        const unsaved = await delete_login_folder(
          paths.root,
          account,
          await session_folders(host, paths.root, account),
          { children: one_shot_children, environment },
          signal,
        );
        for (const { path, reasons } of unsaved)
          for (const reason of reasons) work.push({ owner_id: '', path, reason });
      } catch (error) {
        signal.throwIfAborted();
        refused ??= error;
      }
  } finally {
    await catalog.stop({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
  if (refused !== undefined) throw refused;
  if (failed.length)
    throw new Error(
      `The sign-out failed for ${failed.length === 1 ? 'an account' : 'accounts'} of ${[...new Set(failed)].join(' and ')}. After one hour, the login is deleted without it. Then end the session on the provider's website.`,
    );
}
