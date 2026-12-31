/**
 * Moves a home from the names of its first install to the newest ones: its folder, its services and
 * the paths that are saved. It runs outside the home, because it stops the home.
 *
 * Its list is beside the home's folder and says only which way it goes. Each step can run again, so
 * after a loss of power the next start goes the same way from the beginning.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import {
  earlier_executor_link_socket_path,
  executor_link_socket_path,
} from '../core/http/executor_link.ts';
import { is_record } from '../core/records.ts';
import {
  atomic_write_json,
  read_record_json,
  replace_existing_text,
} from '../environments/updates/attempts.ts';
import {
  backwards,
  MOVED_FOLDERS_FILE,
  move_folders,
  move_folders_back,
  unit_changes,
} from '../executor/machine/runtime/installation_move.ts';
import {
  change_machine_paths,
  copy_keychain_logins,
  each_apart,
  keychain_logins_to_copy,
  remove_copied_keychain_logins,
  return_keychain_logins,
  settings_in,
} from '../executor/machine/runtime/moved_paths.ts';
import { HOME_COMMAND } from './configuration.ts';
import type { HomeInstallHost } from './contracts.ts';
import { control_home, refuse_busy_home } from './home_control.ts';
import type { HomeControlDependencies } from './home_control.ts';
import { every_form, home_move_folder, INSTALLED_NAMES } from './names.ts';
import { machine_server_path } from '../server_link/machine.ts';
import { refusal_words } from './refusal_words.ts';
import {
  add_newest_settings,
  change_checkouts,
  change_home_records,
  change_links,
  change_notes,
  change_text_file,
  json_files,
  remove_newest_settings,
  with_exact_paths,
  type NameChange,
} from './saved_paths.ts';
import {
  addition_with_newest_names,
  home_job_file,
  home_update_job,
  home_update_label,
  home_service_names,
  home_units,
  home_update_unit,
  login_link,
  MACHINE_SUFFIX,
  unit_directory,
} from './service_definition.ts';

export interface HomeMovePlan {
  /** The first one holds the home, and the others are beside it. */
  readonly folders: readonly NameChange[];
  readonly root: NameChange;
  readonly service: NameChange;
  /** For a home that a person set up by hand, on Linux. */
  readonly by_hand?: {
    /** Files of settings that a unit reads. Each setting gets its newest name too. */
    readonly settings_files: readonly string[];
    /** Folders with links that lead to a folder of this move. */
    readonly links: readonly string[];
  };
  /** Other units of the account that name this home, or that get a new name. Linux only. */
  readonly other_units: readonly NameChange[];
}
type Way = 'to the new names' | 'back to the old names';
type HomeMoveRecord = {
  readonly plan: HomeMovePlan;
  readonly way: Way;
  /** Set at the end. Nothing of the move runs after that. */
  readonly result: 'moved' | 'went back' | null;
  /** The release that tried it. A home that went back tries once more, with a later release. */
  readonly revision: string;
  readonly tries: number;
  readonly reason: string | null;
  /** The other units before the move, by their old names. */
  readonly units: Readonly<Record<string, UnitState>>;
  /** The data folders of the machine code, at their place before the move. */
  readonly machine_roots: readonly string[];
  /** The start files as they were, by path. A person can write a key there, so they go after a way back. */
  readonly start_files: StartFiles | null;
  /** The keychain entries that get a copy. Written before the copy. */
  readonly copied_logins: readonly NameChange[];
};
interface StartText {
  readonly content: string;
  readonly mode: number;
}
type StartFiles = Readonly<Record<string, StartText>>;
interface UnitState {
  readonly enabled: boolean;
  readonly runs: boolean;
}
export interface HomeMoveDependencies {
  readonly control: HomeControlDependencies;
  /** `systemctl --user` for the units that are not in the control of a home. */
  readonly other_units: {
    state(name: string): Promise<UnitState>;
    stop(name: string): Promise<void>;
    start(name: string, was: UnitState): Promise<void>;
    /** systemd shows a unit that failed, also after its file is gone. */
    forget(names: readonly string[]): Promise<void>;
  };
}

export const HOME_MOVE_RECORD = 'move.json';
export const HOME_MOVE_REPORT = 'report.txt';
/** The paths that the move changed in the files of Claude Code and Codex. */
const CHANGED_PATHS = 'changed-paths.txt';

export function read_home_move(folder: string): HomeMoveRecord | null {
  const path = join(folder, HOME_MOVE_RECORD);
  if (!existsSync(path)) return null;
  const value = read_record_json(path);
  if (!is_record(value) || !is_record(value.plan))
    throw new Error(`The list is not valid: ${path}`);
  return value as unknown as HomeMoveRecord;
}
const ended = (record: HomeMoveRecord) => record.result !== null;
/** Also for a home at its new place. */
export function home_move_is_unfinished(root: string): boolean {
  const last = read_home_move(home_move_folder(root));
  return last !== null && !ended(last);
}

const MOST_TRIES = 2;
const ASKED = 'A person asked for it.';
export interface KeptFolder {
  /** A later try has another one. */
  readonly id: string;
  /** Another Update tries it again. */
  readonly again: boolean;
  /** For the log of the home. */
  readonly words: string;
}
/** Null if the last move worked, if there was none, or if a person wanted the old folder. */
export function kept_folder(root: string): KeptFolder | null {
  const folder = home_move_folder(root);
  const last = read_home_move(folder);
  if (last?.result !== 'went back' || last.plan.root.from !== root || last.reason === ASKED)
    return null;
  return {
    id: `${last.revision}-${last.tries}`,
    again: last.tries < MOST_TRIES,
    words: `This home keeps its old folder ${root}. ${last.reason} See ${join(folder, HOME_MOVE_REPORT)}.`,
  };
}
/** Null for a home with the newest names, in a folder that a person chose, or that went back too often. */
export function planned_home_move(
  root: string,
  service: string,
  revision: string,
  host: Pick<HomeInstallHost, 'system' | 'account_home'>,
): HomeMovePlan | null {
  const folder =
    host.system === 'darwin' ? INSTALLED_NAMES.mac_home_folder : INSTALLED_NAMES.linux_home_folder;
  // A server that moved back to this computer has a number after its names.
  const number = /(-\d+)?$/.exec(root)![1] ?? '';
  const usual = folder.earlier.map((name) => join(host.account_home, name) + number);
  if (!usual.includes(root)) return null;
  const to = join(host.account_home, folder.newest) + number;
  if (lstatSync(root).isSymbolicLink() || lstatSync(to, { throwIfNoEntry: false })) return null;
  const folders = [{ from: root, to }];
  const last = read_home_move(home_move_folder(to));
  if (last?.result === 'went back' && (last.revision === revision || last.tries >= MOST_TRIES))
    return null;
  const name = INSTALLED_NAMES.home_service;
  return {
    folders,
    root: { from: root, to },
    service: {
      from: service,
      to: name.earlier.some((earlier) => earlier + number === service)
        ? name.newest + number
        : service,
    },
    other_units: [],
  };
}

export function write_home_move(plan: HomeMovePlan, revision: string): string {
  const folder = home_move_folder(plan.folders[0]!.to);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const last = read_home_move(folder);
  if (last !== null && !ended(last)) return folder;
  rmSync(join(folder, CHANGED_PATHS), { force: true });
  atomic_write_json(join(folder, HOME_MOVE_RECORD), {
    plan,
    way: 'to the new names',
    result: null,
    revision,
    tries: last?.result === 'went back' ? last.tries + 1 : 1,
    reason: null,
    units: {},
    machine_roots: [],
    start_files: null,
    copied_logins: [],
  } satisfies HomeMoveRecord);
  return folder;
}

/** A person wants the old names again, after a move that worked. Work since then stays. */
export async function ask_way_back(
  folder: string,
  control: HomeControlDependencies,
): Promise<HomeMovePlan> {
  const record = read_home_move(folder);
  // The start of an earlier way back can fail after its list is written.
  const asked = record?.result === null && record.way === 'back to the old names';
  if (record === null || (record.result !== 'moved' && !asked))
    throw new Error(`No home moved with the list in ${folder}.`);
  const { root } = record.plan;
  await refuse_busy_home(root.to, control);
  /** An account from after the move has its login only under its new name. */
  const later_logins =
    control.host.system === 'darwin' && !asked
      ? (await home_at(root.to, control)).machine_roots.flatMap((machine) =>
          keychain_logins_to_copy(machine, { from: root.to, to: root.from }),
        )
      : [];
  const copied_logins = [...record.copied_logins, ...backwards(later_logins)];
  atomic_write_json(join(folder, HOME_MOVE_RECORD), {
    ...record,
    way: 'back to the old names',
    result: null,
    // The next release does not move it again.
    tries: MOST_TRIES,
    reason: ASKED,
    copied_logins: copied_logins.filter(
      ({ to }, index) => copied_logins.findIndex((entry) => entry.to === to) === index,
    ),
  } satisfies HomeMoveRecord);
  return record.plan;
}

/** Ends with a home that works: at its new place, or at its old one. */
export async function run_home_move(
  folder: string,
  deps: HomeMoveDependencies,
): Promise<'moved' | 'went back'> {
  let record = read_home_move(folder);
  if (record === null) throw new Error(`There is no list of a move in ${folder}.`);
  if (record.result !== null) return record.result;
  const save = (change: Partial<HomeMoveRecord>) => {
    record = { ...record!, ...change };
    atomic_write_json(join(folder, HOME_MOVE_RECORD), record);
  };
  const report = (text: string, reason = '') => {
    const path = join(folder, HOME_MOVE_REPORT);
    const now = new Date(deps.control.now_ms()).toISOString();
    replace_existing_text(
      path,
      (existsSync(path) ? readFileSync(path, 'utf8') : '') + `${now}  ${text}${reason}\n`,
    );
  };
  const { plan } = record;
  if (record.way === 'to the new names')
    try {
      report(`Regular Staff moves from ${plan.root.from} to ${plan.root.to}.`);
      await go(record, folder, deps, save, report);
      save({ result: 'moved' });
      report('Regular Staff works at its new place. The old path still leads there.');
      return 'moved';
    } catch (error) {
      // A stop of this program is no answer of the home. The next start goes on.
      deps.control.execution.signal.throwIfAborted();
      const reason = refusal_words(error);
      report(`The move did not work, so it goes back. ${reason}`);
      // Before its first change it was no try.
      const tries = record.start_files === null ? record.tries - 1 : record.tries;
      save({ way: 'back to the old names', reason, tries });
    }
  /** The service starts again every ten seconds until the home works, so each line comes one time. */
  const report_once = (text: string, reason = '') => {
    const path = join(folder, HOME_MOVE_REPORT);
    const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
    const last_end = lines.findLastIndex((line) => line.includes(' works at its '));
    if (!lines.slice(last_end + 1).some((line) => line.includes(text))) report(text + reason);
  };
  report_once('Regular Staff goes back to its old place.');
  try {
    await go_back(record, folder, deps, save, report, report_once);
  } catch (error) {
    deps.control.execution.signal.throwIfAborted();
    report_once('It is not back yet, and tries again. ', refusal_words(error));
    throw error;
  }
  save({ result: 'went back', start_files: null });
  report('Regular Staff works at its old place, with its old names.');
  return 'went back';
}

/** Another update took the lock in the last moment. */
class HomeStaysOn extends Error {}
async function turn(
  way: 'off' | 'on',
  root: string,
  { control }: HomeMoveDependencies,
): Promise<void> {
  const answer = await control_home(
    { command: way === 'off' ? 'turn_off' : 'turn_on', root },
    control,
  );
  if (way === 'off' && answer.answer === 'refused') throw new HomeStaysOn(answer.reason);
  if (answer.answer !== way)
    throw new Error('reason' in answer ? answer.reason : `The home is not ${way}.`);
}

/** The home comes first, so another service that fails is a line in the report. */
async function each_other_unit(
  name: string,
  verb: 'start' | 'stop',
  { control }: HomeMoveDependencies,
  report: (text: string, reason?: string) => void,
  action: () => Promise<void>,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    control.execution.signal.throwIfAborted();
    report(`The service ${name} did not ${verb}. Look at it yourself. `, refusal_words(error));
  }
}

async function home_at(root: string, control: HomeControlDependencies) {
  const listed = await control_home({ command: 'list' }, control);
  const home = listed.answer === 'homes' && listed.homes.find((home) => home.root === root);
  if (!home) throw new Error(`There is no Regular Staff home in ${root}.`);
  return home;
}

async function go(
  record: HomeMoveRecord,
  folder: string,
  deps: HomeMoveDependencies,
  save: (change: Partial<HomeMoveRecord>) => void,
  report: (text: string) => void,
): Promise<void> {
  const { plan } = record;
  const { host, services } = deps.control;
  // The old path is a link then, or missing if the power went between the move and the link.
  const moved = !lstatSync(plan.folders[0]!.from, { throwIfNoEntry: false })?.isDirectory();
  const first = record.start_files === null;
  if (first) {
    const units: Record<string, UnitState> = {};
    for (const { from } of plan.other_units) units[from] = await deps.other_units.state(from);
    // Nothing changed yet, so a refusal here leaves the home on.
    await refuse_busy_home(plan.root.from, deps.control);
    const home = await home_at(plan.root.from, deps.control);
    save({
      units,
      machine_roots: home.machine_roots,
      start_files: read_start_files(plan, host),
    });
    record = read_home_move(folder)!;
  }
  if (!moved || !existsSync(new_start_file(plan, host))) {
    for (const { from } of plan.other_units) await deps.other_units.stop(from);
    if (!moved)
      try {
        await turn('off', plan.root.from, deps);
      } catch (error) {
        if (first && error instanceof HomeStaysOn) {
          for (const { from } of plan.other_units)
            await each_other_unit(from, 'start', deps, report, () =>
              deps.other_units.start(from, record.units[from]!),
            );
          save({ start_files: null });
        }
        throw error;
      }
    report('Regular Staff is off.');
    forget_update_job(moved ? plan.root.to : plan.root.from, plan.service.from, host);
  }
  const machines = record.machine_roots.map((from) => ({
    from,
    to: with_exact_paths(from, plan.folders),
  }));
  if (host.system === 'darwin' && !moved) {
    const copied_logins = machines
      .filter(({ from, to }) => from !== to)
      .flatMap(({ from }) => keychain_logins_to_copy(from, plan.root));
    save({ copied_logins });
    copy_keychain_logins(copied_logins);
    record = read_home_move(folder)!;
  }
  move_folders(plan.folders);
  report('The folder is at its new place.');
  write_start_files(plan, record.start_files!, host);
  change_saved(plan, record, plan.folders, folder, host, report);
  // The machine code of a join beside this home knows its old folder only from here.
  for (const { from, to } of machines)
    if (from !== to && !from.startsWith(plan.root.from + sep))
      atomic_write_json(join(to, MOVED_FOLDERS_FILE), {
        folders: plan.folders.filter((folder) => from.startsWith(folder.from + sep)),
      });
  change_job_names(plan, 'to', host);
  await services.forget_files();
  await turn('on', plan.root.to, deps);
  for (const { from, to } of plan.other_units)
    await each_other_unit(to, 'start', deps, report, () =>
      deps.other_units.start(to, record.units[from]!),
    );
  remove_copied_keychain_logins(record.copied_logins);
  if (host.system === 'linux')
    await deps.other_units.forget(service_changes(plan, host).map(({ from }) => from));
  forget_update_unit(plan.root.from, plan.root.to, host);
}

async function go_back(
  record: HomeMoveRecord,
  folder: string,
  deps: HomeMoveDependencies,
  save: (change: Partial<HomeMoveRecord>) => void,
  report: (text: string) => void,
  report_once: (text: string, reason?: string) => void,
): Promise<void> {
  const { plan } = record;
  const { host, services } = deps.control;
  if (record.start_files === null) return;
  const at_new_place =
    lstatSync(plan.folders[0]!.to, { throwIfNoEntry: false })?.isDirectory() === true;
  for (const { to } of plan.other_units)
    await each_other_unit(to, 'stop', deps, report_once, () => deps.other_units.stop(to));
  if (at_new_place) {
    // Without its new start file, nothing of the home can run from there.
    if (existsSync(new_start_file(plan, host))) {
      await turn('off', plan.root.to, deps);
      forget_update_job(plan.root.to, plan.service.to, host);
      // An update after the move can change these files, and add machine code with its own.
      const now = await home_at(plan.root.to, deps.control);
      const added = now.machine_roots.map((root) =>
        with_exact_paths(root, backwards(plan.folders)),
      );
      save({
        start_files: {
          ...without_later_moves(plan, record.start_files, host),
          ...later_start_files(plan, record.start_files, host),
        },
        machine_roots: [...new Set([...record.machine_roots, ...added])],
      });
      record = read_home_move(folder)!;
    }
    change_saved(plan, record, backwards(plan.folders), folder, host, report);
  }
  remove_new_start_files(plan, record.start_files!, host);
  for (const from of record.machine_roots) {
    const to = with_exact_paths(from, plan.folders);
    // A joined machine that moved in its own update has a list of its own.
    if (from !== to) rmSync(join(to, MOVED_FOLDERS_FILE), { force: true });
  }
  move_folders_back(plan.folders);
  for (const [path, file] of Object.entries(record.start_files!)) write_start_file(path, file);
  change_job_names(plan, 'from', host);
  return_keychain_logins(record.copied_logins);
  forget_update_unit(plan.root.to, plan.root.from, host);
  await services.forget_files();
  await turn('on', plan.root.from, deps);
  for (const [name, was] of Object.entries(record.units))
    await each_other_unit(name, 'start', deps, report_once, () =>
      deps.other_units.start(name, was),
    );
  if (host.system === 'linux')
    await deps.other_units.forget(service_changes(plan, host).map(({ to }) => to));
}

/** An update makes the unit of its installer again, with a name from the path of the home then. */
function forget_update_unit(old: string, now: string, { system, account_home }: Host): void {
  if (system !== 'linux') return;
  const name = home_update_unit(join(old, 'data'));
  for (const folder of [join(now, 'data'), unit_directory(account_home)])
    rmSync(join(folder, name), { force: true });
}

/**
 * On a Mac the installer of an update stays as a job with the name of the home then. It has nothing
 * to do any more, and a home with another name does not turn on beside it.
 */
function forget_update_job(root: string, service: string, { system, account_home }: Host): void {
  if (system !== 'darwin') return;
  rmSync(login_link(account_home, home_update_label(service)), { force: true });
  rmSync(home_update_job(root), { force: true });
}

// --- The start files -------------------------------------------------------------------------

type Host = Pick<HomeInstallHost, 'system' | 'account_home'>;
/** After the change of the folder. The earlier path to the home can be too long in its new folder. */
const address_change = ({ root }: HomeMovePlan): NameChange => {
  const records = join(root.to, 'data/planner.db');
  return {
    from: earlier_executor_link_socket_path(records),
    to: executor_link_socket_path(records),
  };
};
const UNIT = /\.(service|timer|socket|slice|path)$/;
/** The full names of the services, because one name can be the start of another. */
function service_changes({ service, other_units }: HomeMovePlan, { system }: Host): NameChange[] {
  if (system === 'darwin')
    return home_service_names(service.from).map((from) => ({
      from,
      to: service.to + from.slice(service.from.length),
    }));
  return [
    ...[
      ...Object.keys(home_units('/', service.from, [])),
      service.from + MACHINE_SUFFIX + '.service',
    ].map((from) => ({ from, to: service.to + from.slice(service.from.length) })),
    ...other_units,
  ];
}
/** On a Mac the files of the jobs are in the home, so they are named at their place before the move. */
const start_file = (root: string, name: string, { system, account_home }: Host) =>
  system === 'darwin' ? home_job_file(root, name) : join(unit_directory(account_home), name);
const new_start_file = (plan: HomeMovePlan, host: Host) =>
  start_file(plan.root.to, plan.service.to + (host.system === 'linux' ? '.service' : ''), host);

function read_start_files(
  plan: HomeMovePlan,
  host: Host,
  at: 'from' | 'to' = 'from',
): Record<string, StartText> {
  const found: Record<string, StartText> = {};
  const add = (path: string) => {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info?.isFile())
      found[path] = { content: readFileSync(path, 'utf8'), mode: info.mode & 0o777 };
  };
  const others =
    plan.by_hand && host.system === 'linux'
      ? readdirSync(unit_directory(host.account_home)).filter((name) => UNIT.test(name))
      : // The machine code of a join can work for this home, after a move of the home.
        host.system === 'linux'
        ? every_form(INSTALLED_NAMES.linux_joined_machine_service)
        : [];
  const names = new Set([...service_changes(plan, host).map((name) => name[at]), ...others]);
  for (const name of names) {
    const path = start_file(plan.root[at], name, host);
    add(path);
    // What a person or a program wrote beside a unit goes with it.
    if (host.system === 'linux' && existsSync(path + '.d'))
      for (const name of readdirSync(path + '.d')) add(join(path + '.d', name));
  }
  return found;
}
/**
 * A joined machine beside the home can get its own new service name after this move. With its old
 * start file again, it would run two times.
 */
function without_later_moves(plan: HomeMovePlan, files: StartFiles, host: Host): StartFiles {
  const gone = new Set(
    new_start_files(plan, files, host)
      .filter(({ path, old }) => path === old && !existsSync(path))
      .map(({ old }) => old),
  );
  return Object.fromEntries(Object.entries(files).filter(([path]) => !gone.has(path)));
}
/** What is new or different since the move, as start files of the old place. */
function later_start_files(
  plan: HomeMovePlan,
  files: StartFiles,
  host: Host,
): Record<string, StartText> {
  const written = new Map(
    new_start_files(plan, files, host).map(({ path, content }) => [path, content]),
  );
  const later = Object.entries(read_start_files(plan, host, 'to')).filter(
    ([path, { content }]) => written.get(path) !== content,
  );
  return Object.fromEntries(
    renamed_start_files(plan, Object.fromEntries(later), host, 'to').map(
      ({ path, content, mode }) => [path, { content, mode }],
    ),
  );
}
type StartFile = StartText & { readonly path: string; readonly old: string };
/** The files of one place, as files of the other one. */
function renamed_start_files(
  plan: HomeMovePlan,
  files: StartFiles,
  host: Host,
  at: 'from' | 'to',
): StartFile[] {
  const forward = at === 'from';
  const names = service_changes(plan, host);
  const changes = [
    ...unit_changes([...plan.folders, address_change(plan)], host.account_home),
    ...names,
  ];
  return Object.entries(files).map(([old, { content, mode }]) => {
    const change = names.find((name) => {
      const path = start_file(plan.root[at], name[at], host);
      return old === path || old.startsWith(path + '.d/');
    });
    // A unit without a new name stays where it is.
    const path = change
      ? start_file(plan.root[forward ? 'to' : 'from'], change[forward ? 'to' : 'from'], host) +
        old.slice(start_file(plan.root[at], change[at], host).length)
      : old;
    return {
      path,
      content: with_exact_paths(content, forward ? changes : backwards(changes)),
      mode,
      old,
    };
  });
}
/** Where each start file goes, with its new text. */
function new_start_files(plan: HomeMovePlan, files: StartFiles, host: Host): StartFile[] {
  return renamed_start_files(plan, files, host, 'from').map(({ content, ...file }) => ({
    ...file,
    content: plan.by_hand
      ? addition_with_newest_names(content)
          .replaceAll('/app/bin/panels-launcher', '/app/bin/regular-staff-launcher')
          .replace(/^Description=.*$/gm, (line) => line.replace(/\bPanels\b/g, 'Regular Staff'))
      : content,
  }));
}
function write_start_files(plan: HomeMovePlan, files: StartFiles, host: Host): void {
  const next = new_start_files(plan, files, host);
  for (const file of next) write_start_file(file.path, file);
  const kept = new Set(next.map(({ path }) => path));
  for (const { old } of next) {
    const now = host.system === 'darwin' ? with_exact_paths(old, plan.folders) : old;
    if (!kept.has(now)) remove_start_file(now);
  }
}
function write_start_file(path: string, { content, mode }: StartText): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!existsSync(path) || readFileSync(path, 'utf8') !== content)
    replace_existing_text(path, content);
  chmodSync(path, mode);
}
function remove_start_file(path: string): void {
  rmSync(path, { force: true });
  const folder = dirname(path);
  if (folder.endsWith('.d') && existsSync(folder) && !readdirSync(folder).length)
    rmSync(folder, { recursive: true });
}
function remove_new_start_files(plan: HomeMovePlan, files: StartFiles, host: Host): void {
  for (const { path } of new_start_files(plan, files, host))
    if (files[path] === undefined) remove_start_file(path);
}

// --- The saved paths -------------------------------------------------------------------------

/**
 * The control of a home on a Mac finds the home only with the names of its jobs in this file, so an
 * error ends this try, and the next one does it again. The home is at its place `at` already.
 */
function change_job_names(plan: HomeMovePlan, at: 'from' | 'to', host: Host): void {
  if (host.system !== 'darwin') return;
  const root = plan.root[at];
  const jobs = service_changes(plan, host).flatMap(({ from, to }) => [
    { from: home_job_file(root, from), to: home_job_file(root, to) },
    { from, to },
  ]);
  const changes = at === 'to' ? plan.folders : backwards(plan.folders);
  change_text_file(join(root, 'data/mac-home-installation.json'), [
    ...changes,
    ...(at === 'to' ? jobs : backwards(jobs)),
  ]);
}
/**
 * Both names lead to the folder, so a path that cannot change now still works. It goes into the
 * report, and the version that takes the link away changes it first.
 */
function change_saved(
  plan: HomeMovePlan,
  { machine_roots, start_files }: Pick<HomeMoveRecord, 'machine_roots' | 'start_files'>,
  changes: readonly NameChange[],
  folder: string,
  host: Host,
  report: (text: string) => void,
): void {
  const { to: root } = plan.root;
  const data = join(root, 'data');
  const home = host.account_home;
  const machines = machine_roots.map((from) => with_exact_paths(from, plan.folders));
  const forward = changes === plan.folders;
  const step = each_apart((what, error) =>
    report(`Some old paths are still in ${what}. They work. ${refusal_words(error)}`),
  );
  /** The files of the machine code are changed below. The address is at the new place in both ways. */
  const change_addresses = (changes: readonly NameChange[]) =>
    step('the address of the home', () => {
      for (const machine of machines) change_text_file(machine_server_path(machine), changes);
    });
  if (!forward) change_addresses(backwards([address_change(plan)]));
  step('the files of the home', () => {
    for (const path of [
      join(data, 'config.yaml'),
      ...json_files(data),
      ...json_files(join(data, 'mac-updates')),
      ...json_files(join(data, 'deployment-attention')),
      ...machines.flatMap((machine) => json_files(join(machine, 'updates'))),
    ])
      change_text_file(path, changes);
  });
  step('the files of settings', () => {
    for (const from of plan.by_hand?.settings_files ?? []) {
      const path = with_exact_paths(from, plan.folders);
      change_text_file(path, changes);
      (forward ? add_newest_settings : remove_newest_settings)(path);
    }
  });
  step('the links', () => {
    for (const from of plan.by_hand?.links ?? [])
      change_links(with_exact_paths(from, plan.folders), changes);
  });
  step('the commands', () => {
    for (const name of [HOME_COMMAND, INSTALLED_NAMES.staff_command.newest])
      change_text_file(join(home, name), changes);
  });
  step('the checkouts of the Tickets', () =>
    change_checkouts(join(data, 'files/tickets'), changes),
  );
  step('the notes', () => {
    for (const name of ['chief', 'managers']) change_notes(join(data, 'files', name), changes);
  });
  change_machine_paths(
    machines,
    home,
    changes,
    { list: join(folder, CHANGED_PATHS), back: !forward },
    step,
    settings_in(
      Object.values(start_files!).map(({ content }) => content),
      home,
    ),
  );
  if (forward) change_addresses([address_change(plan)]);
  step('the records of the home', () => change_home_records(join(data, 'planner.db'), changes));
}
