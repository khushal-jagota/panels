/** Deletes the login folder of a removed account. Only what the usage counts stays. */
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
} from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { path_is_within } from '../../../core/path_containment.ts';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import { remove_anchored } from '../../../ticket_workspaces/filesystem/safety.ts';
import { ACCOUNT_ID, KEPT_FOLDERS, LOGIN_FOLDERS, names_in, type AddedAccount } from './index.ts';

/** How the login of a removed account ended. It is on disk until home has it. */
export type RemovalOutcome = 'deleted' | 'sign_out_failed';
const OUTCOME_FILE = 'removal-outcome.json';

const info_of = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
async function is_real_folder(path: string): Promise<boolean> {
  const info = await info_of(path);
  if (info !== null && !info.isDirectory()) throw new Error(`${path} is not a folder.`);
  return info !== null;
}
/** Refuses a link at each step below the executor root, so the path stays inside it. */
async function own_folder(
  executor_root: string,
  names: readonly string[],
  { make }: { make: boolean },
): Promise<string | null> {
  let path = await realpath(executor_root);
  for (const name of names) {
    path = join(path, name);
    if (await is_real_folder(path)) continue;
    if (!make) return null;
    await mkdir(path, { mode: 0o700 });
  }
  return path;
}
function check_account({ program, account_id }: AddedAccount): void {
  if (!ACCOUNT_ID.test(program) || !ACCOUNT_ID.test(account_id) || program === account_id)
    throw new Error('This is not an added account.');
}

/** A stray file beside the folders must not stop the cleanup of every account. */
const missing = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
/** The accounts that have a folder in `root`, also of a program that this machine code does not know. */
function accounts_in(root: string): AddedAccount[] {
  return names_in(root)
    .filter((program) => ACCOUNT_ID.test(program))
    .flatMap((program) => {
      let names: string[];
      try {
        names = names_in(join(root, program));
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
      return names
        .filter((name) => ACCOUNT_ID.test(name) && name !== program)
        .map((account_id) => ({ program, account_id }));
    });
}
export const login_folders_on_disk = (executor_root: string) =>
  accounts_in(join(executor_root, LOGIN_FOLDERS));

const outcome_path = (executor_root: string, { program, account_id }: AddedAccount) =>
  join(executor_root, KEPT_FOLDERS, program, account_id, OUTCOME_FILE);
export async function read_outcome(
  executor_root: string,
  account: AddedAccount,
): Promise<RemovalOutcome | null> {
  try {
    return JSON.parse(await readFile(outcome_path(executor_root, account), 'utf8')).outcome;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
/** Written before the delete, so a crash after it cannot lose what the person must know. */
export async function write_outcome(
  executor_root: string,
  account: AddedAccount,
  outcome: RemovalOutcome,
): Promise<void> {
  check_account(account);
  await own_folder(executor_root, [KEPT_FOLDERS, account.program, account.account_id], {
    make: true,
  });
  atomic_write_json(outcome_path(executor_root, account), { outcome });
}
export async function clear_outcome(executor_root: string, account: AddedAccount): Promise<void> {
  const path = outcome_path(executor_root, account);
  await rm(path, { force: true });
  // It stays when it holds recorded usage.
  await rmdir(dirname(path)).catch(() => {});
}
export async function outcomes(
  executor_root: string,
): Promise<{ account: AddedAccount; outcome: RemovalOutcome }[]> {
  const found = [];
  for (const account of accounts_in(join(executor_root, KEPT_FOLDERS))) {
    const outcome = await read_outcome(executor_root, account);
    if (outcome !== null) found.push({ account, outcome });
  }
  return found;
}

/** A process can write the folder again after a removal, so an earlier copy can be there. */
async function free_place(executor_root: string, account: AddedAccount, inside: string[]) {
  for (let copy = 1; ; copy++) {
    const name = copy === 1 ? account.account_id : `${account.account_id}.${copy}`;
    const parent = await own_folder(
      executor_root,
      [KEPT_FOLDERS, account.program, name, ...inside.slice(0, -1)],
      { make: true },
    );
    const place = join(parent!, inside.at(-1)!);
    if ((await info_of(place)) === null) return place;
  }
}
async function make_writable(folder: string): Promise<void> {
  await chmod(folder, 0o700);
  for (const entry of await readdir(folder, { withFileTypes: true }))
    if (entry.isDirectory()) await make_writable(join(folder, entry.name));
}

/** `session_folders` are the folders inside the login folder that the usage counts. */
export async function delete_login_folder(
  executor_root: string,
  account: AddedAccount,
  session_folders: readonly string[],
  signal?: AbortSignal,
): Promise<void> {
  check_account(account);
  const names = [LOGIN_FOLDERS, account.program, account.account_id];
  const folder = await own_folder(executor_root, names, { make: false });
  if (folder === null) return;
  const { dev, ino } = await lstat(folder);
  for (const session_folder of session_folders) {
    const named = join(executor_root, ...names);
    if (!path_is_within(named, session_folder) || session_folder === named)
      throw new Error(`${session_folder} is not inside the login folder.`);
    const inside = relative(named, session_folder).split(sep);
    const parent = await own_folder(executor_root, [...names, ...inside.slice(0, -1)], {
      make: false,
    });
    if (parent === null || (await info_of(join(parent, inside.at(-1)!))) === null) continue;
    signal?.throwIfAborted();
    await rename(join(parent, inside.at(-1)!), await free_place(executor_root, account, inside));
  }
  const now = await lstat(folder);
  if (!now.isDirectory() || now.dev !== dev || now.ino !== ino)
    throw new Error('The login folder changed before its removal.');
  await make_writable(folder);
  await remove_anchored(folder, signal, { dev, ino });
}
