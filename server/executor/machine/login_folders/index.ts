/** Turns a program and an account into the folder and environment that the program starts with. */
import { lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import { default_instance_id_for_driver } from '../../../drivers/core/identity.ts';
import type { DriverKind } from '../../../drivers/core/identity.ts';
import type { DriverManifest } from '../../../drivers/core/manifest.ts';
import { home_stays_unset } from '../../../drivers/core/paths.ts';
import { resolve_native_skill_path } from '../../../skills/native_publication.ts';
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
export class NotSignedInHere extends BackendSpawnFailed {}

/** The ID becomes a folder name, and it comes from the wire. */
const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function names_in(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
const is_folder = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

export function create_login_folders(options: LoginFolderOptions): LoginFolders {
  const { environment, platform } = options;
  const root = join(options.executor_root, 'agent-accounts');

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
    if (manifest.accounts !== 'several')
      throw new BackendSpawnFailed(`${label} can have one account only.`);
    if (!ACCOUNT_ID.test(account_id)) throw new BackendSpawnFailed('The account ID is not valid.');
    const folder = join(root, program, account_id);
    if (make) mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!is_folder(folder)) throw new NotSignedInHere(ACCOUNT_NOT_SIGNED_IN);
    return {
      environment: {
        ...added_environment(manifest),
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
  return {
    open: (program, account_id) => login_folder(program, account_id, false),
    create: (program, account_id) => login_folder(program, account_id, true),
    list: () =>
      [...programs.keys()].flatMap((program) =>
        names_in(join(root, program))
          .filter((name) => ACCOUNT_ID.test(name) && is_folder(join(root, program, name)))
          .map((account_id) => ({ program, account_id })),
      ),
  };
}
