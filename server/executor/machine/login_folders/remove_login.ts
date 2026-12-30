/** The steps that end one added account on this machine, for its own removal and for the machine's. */
import { join } from 'node:path';
import type { MachineAdapterHost } from '../adapters.ts';
import type { MachineCatalog } from '../catalog/index.ts';
import { delete_login_folder, read_outcome, write_outcome, type RemovalOutcome } from './delete.ts';
import { LOGIN_FOLDERS, type AddedAccount } from './index.ts';
import type { LeavingSignOuts } from './sign_out.ts';
import type { Git, UnsavedWork } from './work_folders.ts';

export interface RemoveLoginOptions {
  readonly executor_root: string;
  readonly adapters: Pick<MachineAdapterHost, 'drivers' | 'login_folders'>;
  readonly catalog: Pick<MachineCatalog, 'end_account' | 'sign_out_account'>;
  readonly sign_outs: LeavingSignOuts;
  readonly git: Git;
}
/** The recorded usage inside the login folder. */
async function session_folders(
  { drivers, login_folders }: RemoveLoginOptions['adapters'],
  executor_root: string,
  { program, account_id }: AddedAccount,
): Promise<string[]> {
  const usage = drivers.find(({ instance_id }) => instance_id === program)?.transcript_usage;
  if (usage === undefined) return [];
  const folder = join(executor_root, LOGIN_FOLDERS, program, account_id);
  const own = login_folders.usage_folders().find((one) => one.folder === folder);
  return own === undefined ? [] : [...((await usage(own.environment))?.home_directories ?? [])];
}
/**
 * `try_again`: the sign-out failed and the login stays for now. Else the login is gone, and only
 * unsaved work can still hold its folder. It throws if the folder cannot go.
 */
export async function remove_login(
  options: RemoveLoginOptions,
  account: AddedAccount,
  signal: AbortSignal,
): Promise<'try_again' | { outcome: RemovalOutcome; unsaved: readonly UnsavedWork[] }> {
  const { executor_root, adapters, catalog, sign_outs, git } = options;
  await catalog.end_account(account);
  let outcome = await read_outcome(executor_root, account);
  if (outcome === null) {
    const result = await sign_outs.sign_out(account, catalog);
    signal.throwIfAborted();
    if (result === 'try_again') return result;
    // Before the delete, so that no restart signs out again or loses how it ended.
    await write_outcome(executor_root, account, result);
    outcome = result;
  }
  const sessions = await session_folders(adapters, executor_root, account);
  const unsaved = await delete_login_folder(executor_root, account, sessions, git, signal);
  return { outcome, unsaved };
}
