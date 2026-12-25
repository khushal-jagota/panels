/** Before a machine leaves, each added account signs out there. Its login goes with the folder. */
import { backend_executable_path } from '../../../conversation/snapshot/environment.ts';
import type { ChildProcesses, OneShotChildren } from '../../../lifecycle/owned_processes.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../../lifecycle/configuration.ts';
import type { WorkerSupervisionRuntime } from '../../../worker_supervision/runtime.ts';
import { create_machine_adapter_host, load_executor_drivers } from '../adapters.ts';
import { create_machine_catalog } from '../catalog/production.ts';
import type { ExecutorPaths } from '../configuration.ts';
import { login_folders_on_disk } from '../login_folders/delete.ts';
import type { LeavingSignOuts } from '../login_folders/sign_out.ts';

export async function sign_out_added_accounts(options: {
  readonly paths: ExecutorPaths;
  readonly panels_server_url: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly child_processes: ChildProcesses;
  readonly one_shot_children: OneShotChildren;
  readonly worker_supervision: WorkerSupervisionRuntime;
  readonly signal: AbortSignal;
  readonly sign_outs: LeavingSignOuts;
}): Promise<void> {
  const { paths, environment, child_processes, one_shot_children, signal } = options;
  const accounts = login_folders_on_disk(paths.root);
  if (accounts.length === 0) return;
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
  let refused: unknown;
  try {
    for (const account of accounts) {
      signal.throwIfAborted();
      try {
        if ((await options.sign_outs.sign_out(account, catalog)) === 'try_again')
          failed.push(host.account(account.program).label);
      } catch (error) {
        signal.throwIfAborted();
        // The other accounts still sign out. The folders stay, because this path has a link in it.
        refused ??= error;
      }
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
