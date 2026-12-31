/** Before a machine leaves, each added account signs out there, and its login folder goes. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { backend_executable_path } from '../../../conversation/snapshot/environment.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import type { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../../lifecycle/configuration.ts';
import type { WorkerSupervisionRuntime } from '../../../worker_supervision/runtime.ts';
import {
  create_machine_adapter_host,
  load_executor_drivers,
  type MachineAdapterHost,
} from '../adapters.ts';
import type { MachineCatalog } from '../catalog/index.ts';
import { create_machine_catalog } from '../catalog/production.ts';
import type { ExecutorPaths } from '../configuration.ts';
import type { KeptWorkItem } from '../../wire.generated.ts';
import { failure_detail } from '../failure_detail.ts';
import { CHAT_FOLDERS } from '../login_folders/chat_folders.ts';
import { login_folders_on_disk } from '../login_folders/delete.ts';
import type { AddedAccount } from '../login_folders/index.ts';
import { remove_login } from '../login_folders/remove_login.ts';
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
async function with_added_accounts(
  options: AddedAccountsOptions,
  action: (tools: {
    host: MachineAdapterHost;
    catalog: MachineCatalog;
    one_shot_children: OneShotChildren;
  }) => Promise<void>,
): Promise<void> {
  const { paths, environment, child_processes } = options;
  if (login_folders_on_disk(paths.root).length === 0 && !existsSync(join(paths.root, CHAT_FOLDERS)))
    return;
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
  try {
    await action({ host, catalog, one_shot_children });
  } finally {
    await catalog.stop({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
}
export interface OpenLogin extends AddedAccount {
  /** `provider_not_told`: the program has no sign-out that ends each login at the provider. */
  readonly because: 'shared' | 'sign_out_failed' | 'provider_not_told';
}
/**
 * One sign-out of each added account, for a home that a person removes now. The login folders stay.
 * Returns the accounts whose login can still be open at the provider.
 */
export async function sign_out_added_accounts(
  options: AddedAccountsOptions & { readonly shared: readonly AddedAccount[] },
): Promise<OpenLogin[]> {
  const open: OpenLogin[] = [];
  await with_added_accounts(options, async ({ host, catalog }) => {
    for (const account of login_folders_on_disk(options.paths.root)) {
      options.signal.throwIfAborted();
      const is_shared = options.shared.some(
        ({ program, account_id }) =>
          program === account.program && account_id === account.account_id,
      );
      let result: string | undefined;
      try {
        if (!is_shared) {
          await catalog.end_account(account);
          result = await catalog.sign_out_account(account);
        }
      } catch (error) {
        options.signal.throwIfAborted();
        console.warn('An added account could not sign out:', failure_detail(error));
      }
      const known = host.drivers.find(({ instance_id }) => instance_id === account.program);
      const ends_each_login =
        known === undefined || known.manifest.removal_sign_out?.ends === 'every_login';
      if (ends_each_login && result === 'signed_out') continue;
      open.push({
        program: known === undefined ? account.program : host.account(account.program).label,
        account_id: account.account_id,
        because: is_shared ? 'shared' : ends_each_login ? 'sign_out_failed' : 'provider_not_told',
      });
    }
  });
  return open;
}
async function sign_out_and_delete(
  options: AddedAccountsOptions,
  sign_outs: LeavingSignOuts,
  work: KeptWorkItem[],
): Promise<void> {
  const { paths, environment, signal } = options;
  const failed: string[] = [];
  let refused: unknown;
  await with_added_accounts(options, async ({ host, catalog, one_shot_children }) => {
    for (const account of login_folders_on_disk(paths.root)) {
      signal.throwIfAborted();
      try {
        const removal = await remove_login(
          {
            executor_root: paths.root,
            adapters: host,
            catalog,
            sign_outs,
            git: { children: one_shot_children, environment },
          },
          account,
          signal,
        );
        if (removal === 'try_again') failed.push(host.account(account.program).label);
        else
          for (const { path, reasons } of removal.unsaved)
            for (const reason of reasons) work.push({ owner_id: '', path, reason });
      } catch (error) {
        signal.throwIfAborted();
        // The other accounts still leave.
        refused ??= error;
      }
    }
    // The folder of a conversation goes later, and no process may write there again.
    for (const chat of host.private_chats())
      try {
        await chat.stop();
      } catch (error) {
        refused ??= error;
      }
  });
  if (refused !== undefined) throw refused;
  if (failed.length)
    throw new Error(
      `The sign-out failed for ${failed.length === 1 ? 'an account' : 'accounts'} of ${[...new Set(failed)].join(' and ')}. After one hour, the login is deleted without it. Then end the session on the provider's website.`,
    );
}
