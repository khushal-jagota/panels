/**
 * The homes of this account: which ones there are, and turn one off or on. "Off" has no record of
 * its own. It is what the system says: no part of the home runs, and none starts at login.
 */
import { closeSync, existsSync, lstatSync, openSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { executor_link_socket_path } from '../core/http/executor_link.ts';
import { resolve_path_sync } from '../core/path_resolution.ts';
import { probe_loopback_port } from '../core/http/loopback_port.ts';
import { flock } from '../core/locks/flock.ts';
import { is_record } from '../core/records.ts';
import { installed_sha } from '../environments/updates/installer/selection.ts';
import { read_update_files } from '../environments/updates/recovery.ts';
import { with_installer_lock } from '../environments/write_admission.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { MACHINE_SERVICE_TRIAL_FILE } from '../executor/machine/configuration.ts';
import { mac_joined_machines } from '../executor/machine/platform.ts';
import {
  SERVER_MOVE_INSTALLER_SECONDS,
  SERVER_MOVE_SETTLE_MARGIN_SECONDS,
} from '../executor/machine/server_move/configuration.ts';
import {
  account_servers,
  read_old_server_location,
} from '../executor/machine/server_move/old_servers.ts';
import { usual_server_roots } from '../executor/machine/server_move/logic.ts';
import { MachineServerLink, machine_server_path } from '../server_link/machine.ts';
import {
  SERVER_MOVE_ATTEMPT_FILE,
  SERVER_MOVE_HELD_FILE,
  SERVER_MOVE_PAUSE_LIMIT_SECONDS,
} from '../server_move/contracts.ts';
import type {
  HomeInstallHost,
  HomeMachine,
  HomePart,
  HomePartRole,
  HomePlace,
  HomeServiceControl,
} from './contracts.ts';
import {
  finish_removal,
  home_is_there,
  refuse_removal,
  removal_ended,
  removal_started,
  remove_off_home,
  type HomeRemovalAnswer,
  type HomeRemovalDependencies,
  started_removals,
  type StartedRemoval,
} from './home_removal.ts';
import { look_at_work, type HomeWorkOptions, type HomeWorkPart } from './home_work.ts';
import { HomeRefusal as Refusal, refusal_words } from './refusal_words.ts';
import { ServicesDidNotAnswer } from './service_answer.ts';
import { home_job_file, linux_machine_root, unit_directory } from './service_definition.ts';
import { complete_linux_home } from './linux.ts';
import { home_command_wrapper } from './logic/home.ts';
import { every_form, INSTALLED_NAMES } from './names.ts';
import {
  HOME_COMMAND,
  HOME_LOCK_WAIT_SECONDS,
  HOME_ANSWER_TIMEOUT_SECONDS,
  UPDATE_START_SECONDS,
} from './configuration.ts';

/** `partly`: some part runs or starts at login, and another does not, as after a crash. */
export type HomeState = 'on' | 'off' | 'partly' | 'moved';
export interface HomeOnThisComputer {
  readonly root: string;
  readonly service: string;
  readonly address: string;
  readonly state: HomeState;
  /** False for a folder that a person chose. Such a home cannot be turned off. */
  readonly usual_folder: boolean;
  /** The data folders of the machine code that works for this home on this computer. */
  readonly machine_roots: readonly string[];
}
const HOME_COMMANDS = [
  'turn_off',
  'turn_on',
  'look_at_work',
  /** The home that is there now. */
  'remove',
  /** Only a removal that passed the rename. It never touches a home that is there again. */
  'finish_removal',
  /** Linux only, for scripts/regular_staff_server_setup.sh: go on with an install that lost its power. */
  'finish_setup',
] as const;
export type HomeControlRequest =
  | { readonly command: 'list' }
  | {
      readonly command: Exclude<(typeof HOME_COMMANDS)[number], 'finish_setup'>;
      readonly root: string;
    }
  | { readonly command: 'finish_setup'; readonly root: string; readonly port: number };
export type HomeControlAnswer =
  | {
      readonly answer: 'homes';
      readonly homes: readonly HomeOnThisComputer[];
      readonly removals: readonly StartedRemoval[];
    }
  | { readonly answer: 'off' }
  | { readonly answer: 'on'; readonly address: string }
  /** Each part came before as an answer of its own. */
  | { readonly answer: 'work'; readonly parts: readonly HomeWorkPart[] }
  | HomeRemovalAnswer
  /** Nothing changed. */
  | { readonly answer: 'refused'; readonly reason: string };
export interface HomeControlDependencies extends HomeRemovalDependencies {
  readonly work: Pick<HomeWorkOptions, 'running_agents' | 'report'> & {
    readonly children: HomeWorkOptions['git']['children'];
  };
  /** Stops the agents of this machine code, and names each one that still runs. */
  readonly stop_agents: (machine_root: string, home_root: string) => Promise<string[]>;
  /** True when the selected release of the home reports that it is ready. */
  readonly answers: (root: string, port: number) => Promise<boolean>;
  readonly now_ms: () => number;
  /** For the move of a home, which can turn off a home in a folder that a person chose. */
  readonly any_folder?: boolean;
}

const LEAVE_ORDER: readonly HomePartRole[] = [
  // A job that can start another part goes first.
  'home_update',
  'machine_update',
  'schedule',
  // A home that stops waits for the answers of its machine code.
  'home',
  'machine',
];
const START_ORDER: readonly HomePartRole[] = ['home', 'machine', 'machine_update', 'schedule'];
const in_order = (parts: readonly HomePart[], order: readonly HomePartRole[]) =>
  order.flatMap((role) => parts.filter((part) => part.role === role));

export function home_control_request(value: unknown): HomeControlRequest {
  if (is_record(value)) {
    const { command, root, port } = value;
    if (command === 'list') return { command };
    const known = HOME_COMMANDS.find((name) => name === command);
    if (known === 'finish_setup') {
      if (typeof root === 'string' && Number.isInteger(port))
        return { command: known, root, port: port as number };
    } else if (known !== undefined && typeof root === 'string') return { command: known, root };
  }
  throw new Error(`The request must be list, or ${HOME_COMMANDS.join(', ')} with a root`);
}
export async function control_home(
  request: HomeControlRequest,
  deps: HomeControlDependencies,
): Promise<HomeControlAnswer> {
  if (request.command === 'list') {
    const homes = await account_homes(deps.host);
    const listed = await Promise.all(
      homes.map((home) => unless_damaged(home.root, () => describe(home, deps.services))),
    );
    return {
      answer: 'homes',
      homes: listed.filter((home) => home !== null),
      removals: await started_removals(
        usual_server_roots(deps.host.system, deps.host.account_home).map(real),
      ),
    };
  }
  const { command } = request;
  const root = real(request.root);
  try {
    if (command === 'finish_removal') {
      if (removal_started(root) || removal_ended(root)) return await finish_removal(root, deps);
      throw new Refusal(`No removal of a home in ${request.root} started.`);
    }
    if (command === 'remove' && (removal_started(root) || removal_ended(root))) {
      if (!home_is_there(root)) return await finish_removal(root, deps);
      if (removal_started(root))
        throw new Refusal(
          `An older removal of a home in ${request.root} is not at its end. End it first, and then remove the home that is there now.`,
        );
    }
    if (command === 'finish_setup') await complete_setup(root, request.port, deps);
    const unread: string[] = [];
    const homes = await account_homes(deps.host, root, unread);
    const home = homes.find((found) => found.root === root);
    if (home === undefined) throw new Refusal(`There is no Regular Staff home in ${request.root}.`);
    if (command === 'look_at_work') return await look(home, deps);
    if (command === 'remove') return await remove(home, homes, unread, deps);
    return await (command === 'turn_off' ? turn_off : turn_on)(home, deps);
  } catch (error) {
    if (error instanceof Refusal) return { answer: 'refused', reason: error.message };
    if (!(error instanceof ServicesDidNotAnswer)) throw error;
    const state =
      command === 'turn_on' || command === 'finish_setup'
        ? 'on'
        : command === 'turn_off'
          ? 'off'
          : 'removed';
    return {
      try_again: command === 'finish_setup' ? 'turn_on' : command,
      answer: 'not_finished',
      reason: `Regular Staff is not ${state} yet. ${error.message}`,
      still_running: [],
    };
  }
}

// --- Which homes ---------------------------------------------------------------------------

interface FoundHome extends HomePlace {
  readonly port: number;
  readonly usual_folder: boolean;
  readonly moved: boolean;
}
/** One damaged home must not hide the others. */
async function unless_damaged<T>(root: string, read: () => T | Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    // Then no home has a state, and an empty list would say that there is none.
    if (error instanceof ServicesDidNotAnswer) throw error;
    console.error(`Left out ${root}: ${refusal_words(error)}`);
    return null;
  }
}
/** Also for a folder that is gone. */
const real = (path: string): string => resolve_path_sync(path, { missing_only: true });

async function account_homes(
  host: HomeInstallHost,
  asked?: string,
  /** Gets each folder with a home that is damaged or has no start file. */
  unread: string[] = [],
): Promise<FoundHome[]> {
  const places: Omit<FoundHome, 'machines'>[] = [];
  const machines: { machine: HomeMachine; server_url: string }[] = [];
  const servers: { root: string; service: string | null; usual_folder: boolean }[] =
    await account_servers(host.system, host.account_home);
  // On a Mac, nothing outside a chosen folder names its home while it is off.
  if (asked !== undefined && !servers.some(({ root }) => real(root) === asked))
    servers.push({ root: asked, service: null, usual_folder: false });
  // A link at the usual place and the folder that it leads to are one home.
  for (const root of new Set(servers.map((server) => real(server.root)))) {
    const names = servers.filter((server) => real(server.root) === root);
    const server = {
      service: names.find(({ service }) => service !== null)?.service ?? null,
      usual_folder: names.some(({ usual_folder }) => usual_folder),
    };
    const found = await unless_damaged(root, () => {
      const service = host.system === 'darwin' ? mac_service(root) : server.service;
      if (service === null) return null;
      const port = home_port(host, { root, service });
      if (port === null) return null;
      const data = join(root, 'data');
      return {
        place: {
          root,
          service,
          port,
          usual_folder: server.usual_folder,
          moved: read_old_server_location(data)?.state === 'moved',
        },
        machine: machine_at(
          { root: join(root, 'machine/data'), installed_with: { root, service } },
          executor_link_socket_path(join(data, 'planner.db')),
        ),
      };
    });
    if (found === null) {
      unread.push(root);
      continue;
    }
    places.push(found.place);
    if (found.machine) machines.push(found.machine);
  }
  // A join always connects to a home elsewhere. Only a move saves the address of a home here.
  for (const joined of joined_machine_roots(host))
    if (existsSync(machine_server_path(joined))) {
      const found = await unless_damaged(joined, () =>
        machine_at({ root: joined, installed_with: null }, joined),
      );
      if (found) machines.push(found);
    }
  return places.map((place) => {
    const socket = executor_link_socket_path(join(place.root, 'data/planner.db'));
    return {
      ...place,
      machines: machines
        .filter(({ server_url }) => server_url === socket)
        .map(({ machine }) => machine),
    };
  });
}
/** Machine code with the address of its server. After a move, that can be any home. */
function machine_at(
  machine: HomeMachine,
  first_url: string,
): { machine: HomeMachine; server_url: string } | null {
  if (!existsSync(machine.root)) return null;
  return { machine, server_url: new MachineServerLink(machine.root, first_url).current_url };
}
/** Without its login links, only this file names the jobs of a home on a Mac. */
function mac_service(root: string): string | null {
  const path = join(root, 'data/mac-home-installation.json');
  if (!existsSync(path)) return null;
  const identity: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return is_record(identity) && identity.root === root && typeof identity.label === 'string'
    ? identity.label
    : null;
}
/** Null without a start file. Such a home cannot start, so it is not in the list. */
function home_port(
  host: HomeInstallHost,
  { root, service }: { root: string; service: string },
): number | null {
  const file =
    host.system === 'darwin'
      ? home_job_file(root, service)
      : join(unit_directory(host.account_home), service + '.service');
  if (!existsSync(file)) return null;
  const port = /PLAN_PORT(?:=|<\/key>\s*<string>)([0-9]+)/.exec(readFileSync(file, 'utf8'))?.[1];
  return port === undefined ? null : Number(port);
}
/** Turn off can hold the start file of the Mac in a home, but its folder is fixed. */
function joined_machine_roots(host: HomeInstallHost): string[] {
  if (host.system === 'darwin')
    return [...new Set(mac_joined_machines(host.account_home).map(({ state }) => real(state)))];
  const roots: string[] = [];
  for (const name of every_form(INSTALLED_NAMES.linux_joined_machine_service)) {
    const path = join(unit_directory(host.account_home), name);
    if (!existsSync(path)) continue;
    const root = linux_machine_root(readFileSync(path, 'utf8'), host.account_home);
    if (root) roots.push(root);
  }
  return roots;
}

// --- Their state ---------------------------------------------------------------------------

const address_of = (home: FoundHome) => `http://127.0.0.1:${home.port}`;
function state_of(home: FoundHome, parts: readonly HomePart[]): HomeState {
  if (home.moved) return 'moved';
  // The job of an update can stay after its end, so it says nothing about the home.
  const own = parts.filter((part) => part.role !== 'home_update');
  if (parts.every((part) => !part.at_login && !part.runs)) return 'off';
  return own.every((part) => part.at_login && part.runs) ? 'on' : 'partly';
}
async function describe(
  home: FoundHome,
  services: HomeServiceControl,
): Promise<HomeOnThisComputer> {
  return {
    root: home.root,
    service: home.service,
    address: address_of(home),
    state: state_of(home, await services.parts(home)),
    usual_folder: home.usual_folder,
    machine_roots: home.machines.map(({ root }) => root),
  };
}

// --- What must not be interrupted ----------------------------------------------------------

const AGAIN = 'Try again in some minutes.';
const COMMIT_SECONDS = SERVER_MOVE_PAUSE_LIMIT_SECONDS + SERVER_MOVE_SETTLE_MARGIN_SECONDS;
/** An update that a person started. The home's own search and download of a release writes no attempt. */
function refuse_live_update(home: HomePlace, home_runs: boolean, now_ms: number): void {
  const { record: attempt } = read_update_files(join(home.root, 'data'));
  if (!is_record(attempt)) return;
  // Only the home itself prepares an update. After that, the installer holds its lock.
  const starting =
    attempt.state === 'installing' &&
    !(is_record(attempt.steps) && 'installer_started' in attempt.steps) &&
    now_ms - Date.parse(String(attempt.updated_at)) < UPDATE_START_SECONDS * 1000;
  if (home_runs && (attempt.state === 'preparing' || starting))
    throw new Refusal(`An update of Regular Staff runs. ${AGAIN}`);
}
/** A move without a limit of its own counts as stuck after the time that its other side takes. */
function refuse_live_move(home: HomePlace, home_runs: boolean, now_ms: number): void {
  const data = join(home.root, 'data');
  const held = statSync(join(data, SERVER_MOVE_HELD_FILE), { throwIfNoEntry: false });
  if (held && now_ms - held.mtimeMs < (SERVER_MOVE_INSTALLER_SECONDS + COMMIT_SECONDS) * 1000)
    throw new Refusal(`Regular Staff moves to this computer now. ${AGAIN}`);
  const path = join(data, SERVER_MOVE_ATTEMPT_FILE);
  if (!existsSync(path)) return;
  const attempt: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!is_record(attempt)) return;
  const alive =
    attempt.phase === 'committing'
      ? now_ms - Number(attempt.updated_at_ms) < COMMIT_SECONDS * 1000
      : home_runs && ['preparing', 'copying', 'paused'].includes(String(attempt.phase));
  if (alive) throw new Refusal(`Regular Staff moves to another computer now. ${AGAIN}`);
}
/** Holds each update lock of the home and its machine code. The system frees a lock when its owner ends. */
async function with_updates_held<T>(
  home: HomePlace,
  deps: HomeControlDependencies,
  action: () => Promise<T>,
): Promise<T> {
  const held: number[] = [];
  try {
    for (const { root } of home.machines) {
      const updates = join(root, 'updates');
      if (!existsSync(updates)) continue;
      const lock = openSync(join(updates, MACHINE_SERVICE_TRIAL_FILE + '.lock'), 'a+', 0o600);
      held.push(lock);
      if (flock(lock, 'try-exclusive') !== 0)
        throw new Refusal(`An update of the part that runs the agents runs. ${AGAIN}`);
    }
    // The home itself takes this lock for a moment, also while no update runs.
    const until = deps.now_ms() + HOME_LOCK_WAIT_SECONDS * 1000;
    for (;;) {
      const owned = await with_installer_lock(join(home.root, 'data'), null, action);
      if (owned.acquired) return owned.result;
      if (deps.now_ms() >= until) throw new Refusal(`An update of Regular Staff runs. ${AGAIN}`);
      await pause(200, undefined, { signal: deps.execution.signal });
    }
  } finally {
    for (const lock of held) closeSync(lock);
  }
}
async function refuse_live_work(
  home: FoundHome,
  deps: HomeControlDependencies,
): Promise<HomePart[]> {
  if (home.moved)
    throw new Refusal(
      'This home moved to another computer. Open Regular Staff there, and remove this computer in Settings.',
    );
  const parts = await deps.services.parts(home).catch((error: unknown) => {
    throw error instanceof ServicesDidNotAnswer ? new Refusal(error.message) : error;
  });
  const home_runs = parts.some((part) => part.role === 'home' && part.runs);
  refuse_live_update(home, home_runs, deps.now_ms());
  refuse_live_move(home, home_runs, deps.now_ms());
  return parts;
}
/** Before a move of the home: a refusal costs nothing, and later the home would be off already. */
export async function refuse_busy_home(root: string, deps: HomeControlDependencies): Promise<void> {
  const found = real(root);
  const home = (await account_homes(deps.host, found)).find((home) => home.root === found);
  if (home === undefined) throw new Refusal(`There is no Regular Staff home in ${root}.`);
  await with_updates_held(home, deps, () => refuse_live_work(home, deps));
}

// --- Off and on ----------------------------------------------------------------------------

function turn_off(home: FoundHome, deps: HomeControlDependencies): Promise<HomeControlAnswer> {
  if (!home.usual_folder && !deps.any_folder)
    throw new Refusal(
      `A person chose the folder ${home.root} for this home, so it cannot be turned off here.`,
    );
  return with_updates_held(home, deps, async () =>
    stop_all(home, await refuse_live_work(home, deps), 'turn_off', deps),
  );
}
async function stop_all(
  home: FoundHome,
  found: readonly HomePart[],
  try_again: 'turn_off' | 'remove',
  deps: HomeControlDependencies,
): Promise<HomeControlAnswer> {
  const parts = in_order(found, LEAVE_ORDER);
  // First out of the login, so a crash or a restart from here on starts nothing again.
  for (const part of parts) await deps.services.leave_login(part);
  for (const part of parts) await deps.services.stop(part);
  const left = (await deps.services.parts(home)).filter((part) => part.at_login || part.runs);
  // The agents can end only after their machine code.
  const agents = left.length
    ? []
    : await Promise.all(home.machines.map(({ root }) => deps.stop_agents(root, home.root)));
  const still_running = [...left.map((part) => part.name), ...agents.flat()];
  return still_running.length === 0
    ? { answer: 'off' }
    : {
        answer: 'not_finished',
        try_again,
        reason: `Regular Staff is not off yet. This still runs: ${still_running.join(', ')}. Try again.`,
        still_running,
      };
}
/** The options that scripts/regular_staff_server_setup.sh installs with. */
async function complete_setup(
  root: string,
  port: number,
  { host, execution }: HomeControlDependencies,
): Promise<void> {
  if (host.system !== 'linux') throw new Refusal('Only a server setup on Linux goes on this way.');
  const index = usual_server_roots(host.system, host.account_home).findIndex(
    (path) => real(path) === root,
  );
  await complete_linux_home(
    {
      root,
      port,
      service:
        every_form(INSTALLED_NAMES.home_service)[index] ?? INSTALLED_NAMES.home_service.newest,
      isolated_providers: false,
      revision: String(installed_sha(join(root, 'app'))),
      archive: '',
      archive_sha256: '',
    },
    {
      path: join(host.account_home, HOME_COMMAND),
      content: home_command_wrapper(root),
      mode: 0o755,
    },
    host,
    execution,
  );
}
async function turn_on(home: FoundHome, deps: HomeControlDependencies): Promise<HomeControlAnswer> {
  const start = await with_updates_held(home, deps, async () => {
    const parts = in_order(await refuse_live_work(home, deps), START_ORDER);
    const running = parts.find((part) => part.role === 'home')?.runs === true;
    if (!running)
      await probe_loopback_port(home.port).catch(() => {
        throw new Refusal(
          `Another program uses port ${home.port}. Close that program, then try again.`,
        );
      });
    for (const part of parts) if (!part.at_login) await deps.services.enter_login(part);
    return parts;
  });
  // The start of the home repairs a stuck update, and it needs the lock for that.
  for (const part of start) if (!part.runs) await deps.services.start(part);
  const until = deps.now_ms() + HOME_ANSWER_TIMEOUT_SECONDS * 1000;
  while (!(await deps.answers(home.root, home.port))) {
    if (deps.now_ms() >= until)
      return {
        answer: 'not_finished',
        try_again: 'turn_on',
        reason: `Regular Staff started, but it does not answer. Look in ${join(home.root, 'logs')} for the reason, or try again.`,
        still_running: [],
      };
    await pause(500, undefined, { signal: deps.execution.signal });
  }
  return { answer: 'on', address: address_of(home) };
}

// --- Look and remove -----------------------------------------------------------------------

async function look(home: FoundHome, deps: HomeControlDependencies): Promise<HomeControlAnswer> {
  const { children, ...work } = deps.work;
  const { account_home, environment } = deps.host;
  const { signal } = deps.execution;
  const parts = await look_at_work(home, {
    ...work,
    account_home,
    signal,
    git: { children, environment },
  });
  return { answer: 'work', parts };
}
async function remove(
  home: FoundHome,
  homes: readonly FoundHome[],
  unread: readonly string[],
  deps: HomeControlDependencies,
): Promise<HomeControlAnswer> {
  const joined = joined_machine_roots(deps.host).filter(existsSync);
  const neighbors = {
    homes: [
      ...homes.filter(({ root }) => root !== home.root),
      ...unread.map((root) => ({ root, port: null })),
    ],
    joined,
  };
  const usual_links = usual_server_roots(deps.host.system, deps.host.account_home).filter(
    (path) =>
      lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() && real(path) === home.root,
  );
  const stopped = await with_updates_held(home, deps, async () => {
    // Another try renamed the folder while this one waited, so a home here now is a new one.
    if (removal_started(home.root)) return null;
    // All of this comes before the first change, so a refusal costs the person nothing.
    const parts = await refuse_live_work(home, deps);
    await refuse_removal(home, neighbors, deps);
    const off = await stop_all(home, parts, 'remove', deps);
    return off.answer === 'off' ? remove_off_home(home, neighbors, usual_links, deps) : off;
  }).catch((error: unknown) => {
    // Another try can rename the folder while this one waits.
    if (removal_started(home.root)) return null;
    throw error;
  });
  return stopped ?? finish_removal(home.root, deps);
}
