/** Turns a program and an account into the folder and environment that the program starts with. */
import { lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import { default_instance_id_for_driver } from '../../../drivers/core/identity.ts';
import type { DriverKind } from '../../../drivers/core/identity.ts';
import type { DriverManifest } from '../../../drivers/core/manifest.ts';
import { home_stays_unset } from '../../../drivers/core/paths.ts';
import { resolve_native_skill_path } from '../../../skills/native_publication.ts';
import { ADDED_ACCOUNT_ENV } from '../../../worker_supervision/config.ts';
import { ACCOUNT_NOT_SIGNED_IN } from '../../../ticket_workspaces/start_failures.ts';
import { expand_executor_path } from '../platform.ts';

export interface LoginFolder {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly home: string | null;
}
export interface AddedAccount {
  readonly program: string;
  readonly account_id: string;
}
export interface LoginFolders {
  /** Without an account ID, the first account: the login that the machine account has itself. */
  open(program: string, account_id?: string): LoginFolder;
  /** Only a sign-in calls this. A start must never make an empty login. */
  create(program: string, account_id?: string): LoginFolder;
  list(): AddedAccount[];
  /** From now on, nothing starts, signs in or reads with this account here. */
  leave(account: AddedAccount): void;
  /** Also of an account that leaves. Null when it is missing. It throws at a link in the path. */
  open_leaving(account: AddedAccount): LoginFolder | null;
  /** Home no longer calls the account removed, or its folder is gone. */
  stay(account: AddedAccount): void;
  /**
   * The folder of an account that leaves, for its sign-out. Null: only the folder goes, because a
   * sign-out has no proof or can reach another account. It throws if a link is in the path above.
   */
  open_for_sign_out(account: AddedAccount): LoginFolder | null;
  /** The folders of the other added accounts of the program, also of one that is a link. */
  other_added_folders(account: AddedAccount): string[];
  /** Every folder with recorded usage of an added account, also of a removed one. */
  usage_folders(): UsageFolder[];
}
export interface UsageFolder {
  readonly program: string;
  readonly folder: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}
export interface LoginFolderOptions {
  readonly drivers: readonly {
    readonly driver_kind: DriverKind;
    readonly label: string;
    readonly manifest: DriverManifest;
  }[];
  /** Every first account runs with this object. Its home variables are settled here. */
  readonly environment: NodeJS.ProcessEnv;
  readonly executor_root: string;
  readonly platform: NodeJS.Platform;
}
/** Below the executor root: the logins, and what the usage still counts after a removal. */
export const LOGIN_FOLDERS = 'agent-accounts';
export const SAVED_SESSIONS = 'agent-sessions';
export const KEPT_FOLDERS = 'removed-agent-accounts';
export class NotSignedInHere extends BackendSpawnFailed {}

/** The ID becomes a folder name, and it comes from the wire. */
export const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** A stray file beside the folders must not stop the work with every account. */
export const missing = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');
export interface AccountFolder extends AddedAccount {
  readonly folder: string;
  /** Only a removal looks at a link, to refuse it. */
  readonly is_link: boolean;
}
/** What `root` holds for each account, also of a program that this machine code does not know. */
export function account_folders(root: string): AccountFolder[] {
  const entries = (folder: string) => {
    try {
      return readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      if (missing(error)) return [];
      throw error;
    }
  };
  return entries(root)
    .filter(({ name }) => ACCOUNT_ID.test(name))
    .flatMap(({ name: program }) =>
      entries(join(root, program))
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => ({
          program,
          account_id: entry.name,
          folder: join(root, program, entry.name),
          is_link: entry.isSymbolicLink(),
        })),
    );
}
/**
 * The folder below the executor root, or null when it is missing. It refuses a link at each step,
 * because a link can lead to the login of the person.
 */
export function own_folder(
  executor_root: string,
  names: readonly string[],
  { make }: { make: boolean },
): string | null {
  let path = realpathSync(executor_root);
  for (const name of names) {
    path = join(path, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info?.isDirectory()) continue;
    if (info !== undefined) throw new Error(`${path} is not a folder.`);
    if (!make) return null;
    mkdirSync(path, { mode: 0o700 });
  }
  return path;
}
/** True if the file is a link, a second name of another file, or below a link in the folder. */
function is_linked(folder: string, file: string): boolean {
  let path = folder;
  for (const name of file.split('/')) {
    path = join(path, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info === undefined) return false;
    if (info.isSymbolicLink() || (info.isFile() && info.nlink > 1)) return true;
  }
  return false;
}
const is_folder = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

export function create_login_folders(options: LoginFolderOptions): LoginFolders {
  const { environment, platform } = options;
  const root = join(options.executor_root, LOGIN_FOLDERS);
  const leaving = new Set<string>();
  const key = ({ program, account_id }: AddedAccount) => `${program}/${account_id}`;

  function first_home({ home }: DriverManifest): string | null {
    if (home === undefined) return null;
    const expand = (path: string) => expand_executor_path(path, environment);
    const real_path = (path: string) => resolve_native_skill_path(resolve(path));
    const configured = environment[home.environment_name];
    const path = expand(configured || home.default_path);
    const unset = home_stays_unset(
      home,
      platform,
      configured ? real_path(path) : null,
      real_path(expand(home.default_path)),
    );
    if (unset) delete environment[home.environment_name];
    else environment[home.environment_name] = path;
    return path;
  }
  function added_environment({ executable, launcher_environment_names }: DriverManifest) {
    // Without HOME, a program can look up the real home of the machine account, and its login.
    const own: NodeJS.ProcessEnv = { ...environment, HOME: environment.HOME || homedir() };
    // A provider key of the machine can win over the login of the account.
    for (const name of launcher_environment_names)
      if (name !== executable.override_environment_name) delete own[name];
    return own;
  }

  const programs = new Map(
    options.drivers.map(({ driver_kind, label, manifest }) => [
      default_instance_id_for_driver(driver_kind) as string,
      { label, manifest, first: { environment, home: first_home(manifest) } },
    ]),
  );
  function login_folder(program: string, account_id: string | undefined, make: boolean) {
    const known = programs.get(program);
    if (known === undefined)
      throw new BackendSpawnFailed(`This machine cannot run the ${program} backend.`);
    if (account_id === undefined || account_id === program) return known.first;
    const { label, manifest } = known;
    if (manifest.accounts_from) {
      const prefix = program + '-';
      if (!account_id.startsWith(prefix) || account_id.length === prefix.length)
        throw new BackendSpawnFailed('The account ID is not valid.');
      return login_folder(manifest.accounts_from, account_id.slice(prefix.length), false);
    }
    if (manifest.accounts !== 'several')
      throw new BackendSpawnFailed(`${label} can have one account only.`);
    if (!ACCOUNT_ID.test(account_id)) throw new BackendSpawnFailed('The account ID is not valid.');
    const folder = join(root, program, account_id);
    if (leaving.has(key({ program, account_id }))) throw new NotSignedInHere(ACCOUNT_NOT_SIGNED_IN);
    if (make) mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!is_folder(folder)) throw new NotSignedInHere(ACCOUNT_NOT_SIGNED_IN);
    return in_folder(manifest, folder, { program, account_id });
  }
  function in_folder(manifest: DriverManifest, folder: string, account: AddedAccount) {
    return {
      environment: {
        ...added_environment(manifest),
        [ADDED_ACCOUNT_ENV]: key(account),
        [manifest.home!.environment_name]: folder,
        ...Object.fromEntries(
          Object.entries(manifest.home!.account_folders ?? {}).map(([name, inside]) => [
            name,
            join(folder, inside),
          ]),
        ),
      },
      home: folder,
    };
  }
  function open_leaving({ program, account_id }: AddedAccount) {
    const names = [LOGIN_FOLDERS, program, account_id];
    if (own_folder(options.executor_root, names, { make: false }) === null) return null;
    const manifest = programs.get(program)?.manifest;
    if (manifest?.accounts !== 'several') return null;
    return in_folder(manifest, join(root, program, account_id), { program, account_id });
  }
  return {
    open_leaving,
    open: (program, account_id) => login_folder(program, account_id, false),
    create: (program, account_id) => login_folder(program, account_id, true),
    list: () =>
      account_folders(root)
        .filter(
          ({ program, account_id, is_link }) =>
            programs.has(program) && ACCOUNT_ID.test(account_id) && !is_link,
        )
        .map(({ program, account_id }) => ({ program, account_id })),
    leave: (account) => void leaving.add(key(account)),
    stay: (account) => void leaving.delete(key(account)),
    open_for_sign_out(account) {
      const opened = open_leaving(account);
      const files = programs.get(account.program)?.manifest.removal_sign_out?.login_files;
      if (opened === null || files === undefined) return null;
      return files.some((file) => is_linked(opened.home, file)) ? null : opened;
    },
    other_added_folders: ({ program, account_id }) =>
      account_folders(root)
        .filter((other) => other.program === program && other.account_id !== account_id)
        .map(({ folder }) => folder),
    usage_folders: () =>
      [root, join(options.executor_root, KEPT_FOLDERS), join(options.executor_root, SAVED_SESSIONS)]
        .flatMap(account_folders)

        .flatMap(({ folder, is_link, ...account }) => {
          const { program } = account;
          const manifest = programs.get(program)?.manifest;
          if (manifest?.home === undefined || is_link) return [];
          return [
            { program, folder, environment: in_folder(manifest, folder, account).environment },
          ];
        }),
  };
}
