import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import {
  move_agent_programs_back,
  moves_agent_programs,
} from '../../../conversation/snapshot/account_folder.ts';
import { exchange_names, flock } from '../../../core/locks/flock.ts';
import { fsync_path } from '../../../core/fsync.ts';
import { digest_machine_build } from '../../../environments/release/machine_identity.ts';
import {
  atomic_write_json,
  replace_existing_text,
} from '../../../environments/updates/attempts.ts';
import { INSTALLED_NAMES } from '../../../installation/names.ts';
import { addition_with_newest_names } from '../../../installation/service_definition.ts';
import type { MacRuntimeSelection } from '../../wire.generated.ts';
import {
  MACHINE_SERVICE_TRIAL_FILE,
  MACHINE_RUNTIME_READY_TIMEOUT_SECONDS,
} from '../configuration.ts';
import { WORKER_LAUNCHER_MODE } from '../../../platform_runtime/darwin/launchd/configuration.ts';
import { MAC_RUNTIME_LAUNCHER_APP } from '../platform.ts';
import {
  installed_machine_service,
  machine_service_command,
  machine_unit_at_login,
  start_machine_coordinator,
  stop_machine_service,
  start_machine_service,
  remove_machine_coordinator,
  type MachineMove,
  type MachineService,
} from './machine_service.ts';
import { remove_service_manager_comeback } from './service_manager_comeback.ts';
import {
  backwards,
  move_folders,
  move_folders_back,
  MOVED_FOLDERS_FILE,
  unit_changes,
  rewrite_command,
  with_new_names,
  type NameChange,
} from './installation_move.ts';
import {
  change_machine_paths,
  copy_keychain_logins,
  each_apart,
  keychain_logins_to_copy,
  remove_copied_keychain_logins,
  return_keychain_logins,
  settings_in,
} from './moved_paths.ts';

type Launcher = {
  staged: string;
  previous: string;
  candidate: string;
  signing_requirement_changed: boolean;
};

type ServiceTrial = {
  service: MachineService;
  helper: string;
  pending: MacRuntimeSelection;
  previous: MacRuntimeSelection | null;
  launcher?: Launcher;
  additions: { name: string; written: string }[];
  started: boolean;
  /** The keychain entries that get a copy under a new name. Written before the copy. */
  copied_logins?: NameChange[];
};

/** The paths that the move changed in the files of other programs. */
const CHANGED_PATHS_FILE = 'changed-paths.txt';

const service_trial_path = (updates: string) => join(updates, MACHINE_SERVICE_TRIAL_FILE);

async function read<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The folder with what a person or a program wrote beside a unit. It goes with the unit. */
const additions = (unit: string) => unit + '.d';
/** Its settings get their newest names, and its paths lead to the folders at their new place. */
const newest_addition = ({ move }: MachineService, written: string) =>
  with_new_names(
    addition_with_newest_names(written),
    unit_changes(move?.folders ?? [], userInfo().homedir),
  );
/** The files there that the update changes, as they are before it. */
async function old_additions(
  service: MachineService,
): Promise<{ name: string; written: string }[]> {
  if (!existsSync(additions(service.path))) return [];
  const found = [];
  for (const name of await readdir(additions(service.path))) {
    if (!name.endsWith('.conf')) continue;
    const written = await readFile(join(additions(service.path), name), 'utf8');
    if (newest_addition(service, written) !== written) found.push({ name, written });
  }
  return found;
}

async function remove_record(path: string) {
  await rm(path, { force: true });
  await fsync_path(dirname(path));
}

/**
 * The installed predecessor does not know service trials, so the candidate must hand the request
 * on before it accepts any lease.
 */
export async function bridge_machine_service(
  root: string,
  runtime: string,
  args: string[],
): Promise<void> {
  const service = await installed_machine_service(root, runtime, args);
  if (!service) return;
  const updates = join(root, 'updates');
  const pending = await read<MacRuntimeSelection>(join(updates, 'pending.json'));
  if (!pending || pending.runtime_path !== runtime)
    throw new Error('The machine service trial does not match the pending runtime.');
  const path = service_trial_path(updates);
  const held = await open(path + '.lock', 'a+', 0o600);
  try {
    if (flock(held.fd, 'try-exclusive') !== 0)
      throw new Error('The previous machine service update still needs recovery.');
    const existing = await read<ServiceTrial>(path);
    if (existing?.started)
      throw new Error('The previous machine service update still needs recovery.');
    const key = createHash('sha256').update(pending.request_id).digest('hex').slice(0, 24);
    const helper =
      INSTALLED_NAMES.machine_update_job_prefix.newest +
      key +
      (process.platform === 'linux' ? '.service' : '');
    let launcher: Launcher | undefined;
    if (process.platform === 'darwin') {
      const { check_launcher_identity, probe_signed_launcher, stage_signed_launcher } =
        await import('./launcher_trial.ts');
      const source = join(runtime, MAC_RUNTIME_LAUNCHER_APP);
      if (service.previous_app) await check_launcher_identity(source, service.previous_app);
      if (!service.installed_app) await probe_signed_launcher(source);
      if (service.installed_app) {
        const app = service.installed_app;
        const staged = join(dirname(app), '.' + helper + '.app');
        await rm(staged, { force: true, recursive: true });
        const changed = await stage_signed_launcher(source, staged, app);
        const candidate = await digest_machine_build(source);
        if ((await digest_machine_build(staged)) !== candidate)
          throw new Error('The staged Mac launcher differs from the verified package.');
        await probe_signed_launcher(staged);
        launcher = {
          staged,
          previous: await digest_machine_build(app),
          candidate,
          signing_requirement_changed: changed,
        };
      }
    }
    const trial = {
      service,
      helper,
      pending,
      launcher,
      additions: process.platform === 'linux' ? await old_additions(service) : [],
      started: false,
      previous: await read<MacRuntimeSelection>(join(updates, 'selection.json')),
    } satisfies ServiceTrial;
    atomic_write_json(path, trial);
    // On macOS the signed Regular Staff app starts Node, so the system names Regular Staff rather than Node.js
    // Foundation.
    await start_machine_coordinator(service, helper, [
      ...(service.launcher ? [service.launcher, WORKER_LAUNCHER_MODE] : []),
      process.execPath,
      fileURLToPath(new URL('./machine_service_trial_main.ts', import.meta.url)),
      updates,
      pending.request_id,
    ]);
  } finally {
    await held.close();
  }
  // Successful registration stops this process. A failure lets the old supervisor time out.
  await delay(MACHINE_RUNTIME_READY_TIMEOUT_SECONDS * 1000);
  throw new Error('The old machine service did not stop for its replacement.');
}

/**
 * Without this, System Settings lists the helper of the version before, too. It needs the old app on
 * the disk, and the version before needs the permissions until the update holds.
 */
async function forget_earlier_messages_helper() {
  for (const name of INSTALLED_NAMES.mac_messages_helper_identifier.earlier)
    await machine_service_command(['/usr/bin/tccutil', 'reset', 'All', name], true).catch(
      (error: unknown) => console.warn('The earlier Messages helper is still listed', error),
    );
}

export async function supervise_machine_service(
  updates: string,
  request_id: string,
): Promise<void> {
  const path = service_trial_path(updates);
  const held = await open(path + '.lock', 'a+', 0o600);
  try {
    if (flock(held.fd, 'exclusive') !== 0) throw new Error('Cannot lock machine update recovery.');
    await apply_machine_service(updates, path, request_id);
  } finally {
    await held.close();
  }
}

async function apply_machine_service(updates: string, path: string, request_id: string) {
  const trial = await read<ServiceTrial>(path);
  if (trial?.pending.request_id !== request_id) return;
  const { service, launcher, pending } = trial;
  const id = pending.request_id;
  const selection_path = join(updates, 'selection.json');
  const pending_path = join(updates, 'pending.json');
  const failure_path = join(updates, 'failure.json');
  const selected = async () => (await read<MacRuntimeSelection>(selection_path))?.request_id === id;
  const wanted = async () => (await read<MacRuntimeSelection>(pending_path))?.request_id === id;
  const receipt = join(
    updates,
    'launcher-receipts',
    createHash('sha256').update(id).digest('hex') + '.json',
  );

  const { move } = service;
  const joined_root = dirname(updates);
  const next = move ? { label: move.label, path: move.path } : service;
  const changes = move ? [...move.folders, ...(move.app ? [move.app] : [])] : [];
  const data_move = move && move.root !== joined_root ? { from: joined_root, to: move.root } : null;
  const at_new_place = <T extends MacRuntimeSelection>(selection: T): T => ({
    ...selection,
    runtime_path: with_new_names(selection.runtime_path, changes),
    previous_runtime_path:
      selection.previous_runtime_path && with_new_names(selection.previous_runtime_path, changes),
  });
  const console_script = ({ folders, app }: MachineMove, way: 'new' | 'back') => {
    for (const { to } of folders) rewrite_command(join(to, 'bin/panels'), folders, app, way);
  };

  const change_saved_paths = (move: MachineMove, way: 'new' | 'back') =>
    change_machine_paths(
      [move.root],
      userInfo().homedir,
      way === 'new' ? move.folders : backwards(move.folders),
      { list: join(move.root, CHANGED_PATHS_FILE), back: way === 'back' },
      each_apart((what, error) => console.error(`Some old paths are still in ${what}.`, error)),
      settings_in(
        [service.previous, ...trial!.additions.map(({ written }) => written)],
        userInfo().homedir,
      ),
    );

  async function move_to_new_names(move: MachineMove) {
    if (data_move && process.platform === 'darwin') {
      trial!.copied_logins = keychain_logins_to_copy(joined_root, data_move);
      atomic_write_json(path, trial!);
      copy_keychain_logins(trial!.copied_logins);
    }
    if (process.platform === 'linux') {
      await machine_unit_at_login(service.label, false);
      if (service.path !== move.path && existsSync(additions(service.path)))
        await cp(additions(service.path), additions(move.path), { recursive: true });
    }
    move_folders(move.folders);
    atomic_write_json(join(move.root, MOVED_FOLDERS_FILE), { folders: move.folders });
    console_script(move, 'new');
    change_saved_paths(move, 'new');
    if (move.app && !existsSync(move.app.to)) {
      await rename(launcher!.staged, move.app.to);
      await fsync_path(dirname(move.app.to));
    }
    replace_existing_text(move.path, service.candidate);
    if (service.path !== move.path) await remove_record(service.path);
    // The supervisor of the new service compares its own folder with this one.
    atomic_write_json(path, { ...trial!, pending: at_new_place(pending) });
    if (process.platform === 'linux') {
      await machine_service_command(['/usr/bin/systemctl', '--user', 'daemon-reload']);
      await machine_unit_at_login(move.label, true);
    }
  }
  /** Any part of the move can be missing here. */
  async function move_back(move: MachineMove) {
    const linux = process.platform === 'linux';
    if (linux && move.path !== service.path) {
      if (existsSync(move.path)) await machine_unit_at_login(move.label, false);
      await rm(additions(move.path), { force: true, recursive: true });
    }
    console_script(move, 'back');
    if (existsSync(move.root)) change_saved_paths(move, 'back');
    await rm(join(move.root, CHANGED_PATHS_FILE), { force: true });
    if (existsSync(join(move.root, MOVED_FOLDERS_FILE)))
      await remove_record(join(move.root, MOVED_FOLDERS_FILE));
    move_folders_back(move.folders);
    if (move.app) await rm(move.app.to, { force: true, recursive: true });
    return_keychain_logins(trial!.copied_logins ?? []);
    const account_home = userInfo().homedir;
    // A machine that waits for its home has no move, and so none that goes back.
    if (moves_agent_programs(joined_root, account_home, null))
      move_agent_programs_back(join(account_home, '.local'));
    replace_existing_text(service.path, service.previous);
    if (service.path !== move.path) await remove_record(move.path);
    if (linux) {
      await machine_service_command(['/usr/bin/systemctl', '--user', 'daemon-reload']);
      await machine_unit_at_login(service.label, true);
    }
  }
  /** The update holds, so nothing starts from the old names any more. The links stay. */
  async function finish_move(move: MachineMove) {
    if (move.app) await rm(move.app.from, { force: true, recursive: true });
    remove_copied_keychain_logins(trial!.copied_logins ?? []);
    if (process.platform !== 'linux' || service.path === move.path) return;
    await rm(additions(service.path), { force: true, recursive: true });
    remove_service_manager_comeback(service.path);
  }

  async function use_definition(target: 'previous' | 'candidate') {
    // A unit with a new name has its own copy, and the files beside the old one never changed.
    const unit = target === 'candidate' ? next.path : service.path;
    await use_service(target);
    for (const { name, written } of trial!.additions) {
      const text = target === 'candidate' ? newest_addition(service, written) : written;
      const path = join(additions(unit), name);
      if (existsSync(path) && (await readFile(path, 'utf8')) !== text)
        replace_existing_text(path, text);
    }
  }
  async function use_service(target: 'previous' | 'candidate') {
    if (move) {
      await (target === 'candidate' ? move_to_new_names(move) : move_back(move));
      if (!move.app) await use_launcher(target);
      return;
    }
    const previous = target === 'candidate' ? 'previous' : 'candidate';
    const current = await readFile(service.path, 'utf8');
    if (current !== service[target]) {
      if (current !== service[previous])
        throw new Error('The machine service changed during its update.');
      replace_existing_text(service.path, service[target]);
    }
    await use_launcher(target);
  }
  /** The helper app of a Mac, at its own name. */
  async function use_launcher(target: 'previous' | 'candidate') {
    const previous = target === 'candidate' ? 'previous' : 'candidate';
    if (!launcher || !service.installed_app) return;
    const installed = await digest_machine_build(service.installed_app);
    if (installed === launcher[target]) return;
    if (
      installed !== launcher[previous] ||
      (await digest_machine_build(launcher.staged)) !== launcher[target]
    )
      throw new Error('The installed Mac launcher changed during its update.');
    exchange_names(launcher.staged, service.installed_app);
    await fsync_path(dirname(service.installed_app));
  }

  let failure = 'The replacement machine service did not confirm its connection.';
  if (!trial.started && (await wanted())) {
    atomic_write_json(path, { ...trial, started: true });
    trial.started = true;
    try {
      await stop_machine_service(service);
      await use_definition('candidate');
      // The predecessor can clear its own pending intent during shutdown.
      if ((await read<MacRuntimeSelection>(failure_path))?.request_id === id)
        await remove_record(failure_path);
      atomic_write_json(pending_path, at_new_place(pending));
      if (launcher)
        atomic_write_json(receipt, {
          ready: true,
          signing_requirement_changed: launcher.signing_requirement_changed,
        });
      await start_machine_service(next);
      const deadline = performance.now() + MACHINE_RUNTIME_READY_TIMEOUT_SECONDS * 1000;
      while (!(await selected()) && (await wanted()) && performance.now() < deadline)
        await delay(200);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
  }

  if (trial.started && !(await selected())) {
    if (existsSync(next.path)) await stop_machine_service(next);
    if (move && existsSync(service.path)) await stop_machine_service(service);
    // The supervisor can settle as a deadline expires, and once it settles its process may resume
    // work, so that decision is kept.
    if (await selected()) {
      await start_machine_service(next);
    } else {
      await use_definition('previous');
      if (trial.previous) atomic_write_json(selection_path, trial.previous);
      else await remove_record(selection_path);
      await remove_record(pending_path);
      atomic_write_json(failure_path, { request_id: id, phase: 'reverted', detail: failure });
      await start_machine_service(service);
    }
  }
  const holds = await selected();
  if (holds && process.platform === 'darwin') await forget_earlier_messages_helper();
  if (holds && move) await finish_move(move);
  if (launcher) await rm(launcher.staged, { force: true, recursive: true });
  await remove_record(path);
  await remove_machine_coordinator(service, trial.helper);
}
