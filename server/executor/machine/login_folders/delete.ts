/** Deletes the login folder of a removed account. Only what the usage counts stays. */
import { chmod, lstat, readFile, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { path_is_within } from '../../../core/path_containment.ts';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import { remove_anchored } from '../../../ticket_workspaces/filesystem/safety.ts';
import {
  ACCOUNT_ID,
  KEPT_FOLDERS,
  LOGIN_FOLDERS,
  account_folders,
  missing,
  own_folder,
  type AddedAccount,
} from './index.ts';
import {
  delete_all_except,
  delete_saved_work,
  work_folders,
  type Git,
  type UnsavedWork,
} from './work_folders.ts';

/**
 * How the login of a removed account ended. The folder is gone in both cases. It is on disk until
 * home has it.
 */
export type RemovalOutcome = 'deleted' | 'sign_out_failed';
const OUTCOME_FILE = 'removal-outcome.json';

const info_of = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
function check_account({ program, account_id }: AddedAccount): void {
  if (!ACCOUNT_ID.test(program) || !ACCOUNT_ID.test(account_id) || program === account_id)
    throw new Error('This is not an added account.');
}

/** A link is in the list, so that its refusal reaches the person. */
export const login_folders_on_disk = (executor_root: string) =>
  accounts_in(join(executor_root, LOGIN_FOLDERS));
const accounts_in = (root: string): AddedAccount[] =>
  account_folders(root)
    .filter(({ program, account_id }) => ACCOUNT_ID.test(account_id) && account_id !== program)
    .map(({ program, account_id }) => ({ program, account_id }));

const outcome_path = (executor_root: string, { program, account_id }: AddedAccount) =>
  join(executor_root, KEPT_FOLDERS, program, account_id, OUTCOME_FILE);
export async function read_outcome(
  executor_root: string,
  account: AddedAccount,
): Promise<RemovalOutcome | null> {
  try {
    const { outcome } = JSON.parse(await readFile(outcome_path(executor_root, account), 'utf8'));
    return outcome === 'deleted' ? outcome : 'sign_out_failed';
  } catch (error) {
    // A file that nobody can read must not stop the other accounts, and it proves no sign-out.
    return missing(error) ? null : 'sign_out_failed';
  }
}
/** Written before the delete, so a crash after it cannot lose what the person must know. */
export async function write_outcome(
  executor_root: string,
  account: AddedAccount,
  outcome: RemovalOutcome,
): Promise<void> {
  check_account(account);
  own_folder(executor_root, [KEPT_FOLDERS, account.program, account.account_id], {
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
    const parent = own_folder(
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

/**
 * `session_folders` are the folders inside the login folder that the usage counts. Only Git work
 * folders with unsaved work stay, and it returns them. A session folder around such work stays too.
 */
export async function delete_login_folder(
  executor_root: string,
  account: AddedAccount,
  session_folders: readonly string[],
  git: Git,
  signal?: AbortSignal,
): Promise<UnsavedWork[]> {
  check_account(account);
  const names = [LOGIN_FOLDERS, account.program, account.account_id];
  const folder = own_folder(executor_root, names, { make: false });
  if (folder === null) return [];
  const { dev, ino } = await lstat(folder);
  const named = join(executor_root, ...names);
  const sessions = session_folders.map((session_folder) => {
    if (!path_is_within(named, session_folder) || session_folder === named)
      throw new Error(`${session_folder} is not inside the login folder.`);
    return relative(named, session_folder).split(sep);
  });
  const move = async (inside: string[]) => {
    const parent = own_folder(executor_root, [...names, ...inside.slice(0, -1)], {
      make: false,
    });
    if (parent === null || (await info_of(join(parent, inside.at(-1)!))) === null) return;
    signal?.throwIfAborted();
    await rename(join(parent, inside.at(-1)!), await free_place(executor_root, account, inside));
  };
  await make_writable(folder);
  // Before the move, because Git finds a work folder only at its own place.
  const work = await work_folders(folder);
  const held = sessions.filter((inside) =>
    work.some((path) => path_is_within(join(folder, ...inside), path)),
  );
  for (const inside of sessions) if (!held.includes(inside)) await move(inside);
  const now = await lstat(folder);
  if (!now.isDirectory() || now.dev !== dev || now.ino !== ino)
    throw new Error('The login folder changed before its removal.');
  if (work.length) {
    // The login goes first, because the check of the work can take long.
    const stay = [...work, ...held.map((inside) => join(folder, ...inside))];
    await delete_all_except(stay, folder, signal);
    const unsaved = await delete_saved_work(work, folder, git, signal);
    if (unsaved.length) return unsaved;
    for (const inside of held) await move(inside);
  }
  await remove_anchored(folder, signal, { dev, ino });
  return [];
}
