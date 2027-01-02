import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onTestFinished, test, vi } from 'vitest';
import {
  earlier_executor_link_socket_path,
  executor_link_socket_path,
} from '../core/http/executor_link.ts';
import { ReleaseCommandTimedOut } from '../environments/release/process.ts';
import { with_installer_lock } from '../environments/write_admission.ts';
import { mac_installation_paths, plist } from '../executor/machine/platform.ts';
import { claude_saved_paths } from '../drivers/claude/saved_paths.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { MachineServerLink } from '../server_link/machine.ts';
import { move_folders, MOVED_FOLDERS_FILE } from '../executor/machine/runtime/installation_move.ts';
import { MACHINE_SERVICE_TRIAL_FILE } from '../executor/machine/configuration.ts';
import { flock } from '../core/locks/flock.ts';
import { free_loopback_port } from '../testing/free_port.ts';
import { INSTALLED_NAMES } from './names.ts';
import type { HomeInstallHost } from './contracts.ts';
import { create_darwin_home_service, darwin_home_control } from './darwin.ts';
import { control_home } from './home_control.ts';
import type { HomeControlDependencies, HomeControlRequest } from './home_control.ts';
import { home_move_folder } from './names.ts';
import {
  ask_way_back,
  HOME_MOVE_REPORT,
  home_move_is_unfinished,
  kept_folder,
  planned_home_move,
  read_home_move,
  run_home_move,
  write_home_move,
} from './home_move.ts';
import { hand_move_plan } from './home_move_by_hand.ts';
import {
  home_move_service,
  start_home_move,
  start_home_way_back,
  unit_control,
} from './home_move_service.ts';
import { refuse_during_a_backup } from './move_home.ts';
import { count_running_agents, type HomeWorkPart } from './home_work.ts';
import { home_command_wrapper } from './logic/home.ts';
import { create_linux_home_service, linux_home_control } from './linux.ts';
import {
  home_job_file,
  home_update_unit,
  joined_machine_job,
  joined_machine_unit,
  unit_command,
} from './service_definition.ts';

/** The keychain of a Mac, by the name of each entry. No test reads the one of this computer. */
const keychain = vi.hoisted(() => new Map<string, string>());
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const security = (args: string[], input?: string) => {
    const name = args[args.indexOf('-s') + 1]!;
    const copy = args[0] === '-i' ? / -s "([^"]+)" -X "([^"]+)"/.exec(input!)! : null;
    const found = copy !== null || keychain.has(name);
    const stdout = args[0] === 'find-generic-password' ? `${keychain.get(name)}\n` : '';
    if (copy) keychain.set(copy[1]!, Buffer.from(copy[2]!, 'hex').toString());
    if (args[0] === 'delete-generic-password') keychain.delete(name);
    return { status: found ? 0 : 44, stdout };
  };
  const spawnSync = (file: string, args: string[], options?: { input?: string }) =>
    file === '/usr/bin/security'
      ? security(args, options?.input)
      : real.spawnSync(file, args, options);
  return { ...real, spawnSync };
});

type System = 'linux' | 'darwin';
const ports = new Set<number>();
while (ports.size < 4) ports.add(await free_loopback_port());
// In order, because the list of homes is compared in the order of its addresses.
const [USUAL_PORT, SECOND_PORT, BACK_PORT, INNER_PORT] = [...ports].sort((a, b) => a - b) as [
  number,
  number,
  number,
  number,
];
const NOW = Date.parse('2026-12-25T12:00:00Z');
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });

/** The state that launchd or systemd keeps, changed only by the commands of the real code. */
function fixture(system: System, future_home = false) {
  const account = realpathSync(mkdtempSync(join(tmpdir(), 'hc-')));
  onTestFinished(() => rmSync(account, { recursive: true, force: true }));
  const login = join(
    account,
    system === 'darwin' ? 'Library/LaunchAgents' : '.config/systemd/user',
  );
  mkdirSync(login, { recursive: true });
  /** launchd shows a job after its `bootout` until its last process ended. */
  const slow_to_leave = new Set<string>();
  const leaving = new Set<string>();
  /** Each running job or unit, with the path that the system read it from. */
  const running = new Map<string, string>();
  const enabled = new Set<string>();
  const linked = new Map<string, string>();
  const changes: string[] = [];
  let steps = 0;
  let on_step = () => {};
  /** A stopped process does nothing more. */
  const step = () => {
    if (steps >= crash_at) throw new Error('crash');
    steps++;
    on_step();
  };
  /** Services that do not end in the time of a stop. */
  const stuck = new Set<string>();
  /** The jobs that the switch in Login Items started again. */
  const by_switch = new Set<string>();
  /** Services that do not start. */
  const broken = new Set<string>();
  /** Services that do one piece of work and end, and do it now. */
  const at_work = new Set<string>();
  let crash_at = Infinity;
  /** The number of commands that launchd or systemd still answers. */
  let answers_left = Infinity;
  const label_of = (path: string) =>
    /<key>Label<\/key>\s*<string>([^<]+)/.exec(readFileSync(path, 'utf8'))![1]!;
  const changed = (argv: readonly string[]) => {
    step();
    changes.push(argv.join(' '));
  };
  const launchctl = (argv: readonly string[]) => {
    const label = basename(argv[2]!);
    if (argv[1] === 'print') {
      const path = running.get(label);
      if (leaving.delete(label)) running.delete(label);
      if (path === undefined) return { code: 113, stdout: '', stderr: 'Could not find service' };
      const folder = /WorkingDirectory<\/key>\s*<string>([^<]+)/.exec(
        existsSync(path) ? readFileSync(path, 'utf8') : '',
      )?.[1];
      return ok(
        `path = ${by_switch.has(label) ? '(submitted by smd.87)' : path}\n${folder ? `working directory = ${folder}\n` : ''}`,
      );
    }
    // A job that ended stays until a `bootout`, and launchd refuses it a second time.
    if (argv[1] === 'bootstrap' && running.has(label_of(argv[3]!)))
      return { code: 5, stdout: '', stderr: 'Bootstrap failed: 5: Input/output error' };
    changed(argv);
    if (argv[1] === 'bootout' && stuck.has(label)) throw new ReleaseCommandTimedOut('stop');
    if (argv[1] === 'bootout' && slow_to_leave.has(label)) leaving.add(label);
    else if (argv[1] === 'bootout') running.delete(label);
    else running.set(label_of(argv[3]!), argv[3]!);
    return ok();
  };
  const systemctl = (argv: readonly string[]) => {
    const [verb] = argv.slice(2),
      name = argv.at(-1)!;
    if (verb === 'show' && argv.includes('--property=Type'))
      return ok(at_work.has(argv[3]!) ? 'Type=oneshot\nActiveState=activating\n' : 'Type=simple\n');
    if (verb === 'show') {
      const path = linked.get(argv[3]!) ?? join(login, argv[3]!);
      return ok(existsSync(path) ? path : '');
    }
    if (verb === 'is-enabled') return ok(enabled.has(name) ? 'enabled' : 'disabled');
    if (verb === 'is-active') return ok(running.has(name) ? 'active' : 'inactive');
    if (verb === 'show-environment') return ok();
    changed(argv);
    if (verb === 'start' && broken.has(name))
      return { code: 1, stdout: '', stderr: `Job for ${name} failed.` };
    if (verb === 'enable') enabled.add(name);
    if (verb === 'start' || argv.includes('--now')) running.set(name, join(login, name));
    else if (verb === 'stop' && stuck.has(name)) throw new ReleaseCommandTimedOut('stop');
    else if (verb === 'stop') running.delete(name);
    else if (verb === 'disable') {
      enabled.delete(name);
      linked.delete(name);
    }
    return ok();
  };
  const host: HomeInstallHost = {
    node_executable: process.execPath,
    system,
    architecture: system === 'darwin' ? 'arm64' : 'x86_64',
    account_home: account,
    uid: 501,
    environment: { HOME: account, PATH: '/usr/bin:/bin' },
    command: async (argv, _execution, _seconds, allow_nonzero) => {
      if (answers_left-- > 0) {
        const answer = (system === 'darwin' ? launchctl : systemctl)(argv);
        if (answer.code !== 0 && !allow_nonzero) throw new Error(answer.stderr);
        return answer;
      }
      if (!allow_nonzero) throw new Error('release command failed');
      return system === 'darwin'
        ? { code: 112, stdout: '', stderr: 'Could not find domain for user gui: 501' }
        : { code: 1, stdout: '', stderr: 'Failed to connect to bus: No such file or directory' };
    },
  };
  const execution = {
    child_processes: new ChildProcesses(),
    signal: Object.assign(new AbortController().signal, { throwIfAborted: step }),
    deadline: null,
  };
  const usual = join(
    account,
    future_home
      ? system === 'darwin'
        ? 'Library/Application Support/RegularStaff'
        : '.local/share/regular-staff-home'
      : system === 'darwin'
        ? 'Library/Application Support/PanelsHome'
        : '.local/share/panels-home',
  );
  const file = (path: string, content: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  /** Writes what an install writes, and starts all of it. */
  async function home(
    root: string,
    service: string,
    port: number,
    machine: boolean,
    moved = false,
  ) {
    mkdirSync(join(root, 'data'), { recursive: true });
    const database = new DatabaseSync(join(root, 'data/planner.db'));
    database.exec(
      `CREATE TABLE server_link(singleton,server_id,move_number,server_url,state);
       INSERT INTO server_link VALUES (1,'s',1,${moved ? "'https://new.example','moved'" : "NULL,'active'"});`,
    );
    database.close();
    if (machine) mkdirSync(join(root, 'machine/data/updates'), { recursive: true });
    const request = {
      root,
      service,
      port,
      isolated_providers: false,
      archive: '',
      archive_sha256: '',
      revision: 'a'.repeat(40),
    };
    const create = system === 'darwin' ? create_darwin_home_service : create_linux_home_service;
    // The usual home is a new one. The other homes have the start files of an earlier install.
    const plan = await create(request, host, machine, root === usual);
    for (const { path, content, format } of plan.files) {
      file(path, format ? plist(JSON.parse(content)) : content);
      if (system === 'linux' && !/\.(backup|maintenance|stall-watchdog)\.service$/.test(path)) {
        enabled.add(basename(path));
        running.set(basename(path), path);
      } else if (format) running.set(basename(path, '.plist'), path);
    }
    for (const link of plan.links) symlinkSync(link.target, link.path);
    return root;
  }
  /** The machine code of a join. It works for the server at `server_url`. */
  /** An update gives the job of a Mac its newest name before the data folder gets one. */
  function joined(server_url: string, current: boolean | 'only the job' = false): string {
    const paths = mac_installation_paths(
      account,
      current === true
        ? undefined
        : join(account, 'Library/Application Support/Panels/executor-typescript'),
    );
    const state =
      system === 'darwin'
        ? paths.state
        : join(
            account,
            current
              ? '.local/share/regular-staff-machine/data'
              : '.local/share/panels/executor-typescript/data',
          );
    file(
      join(state, 'server-link.json'),
      JSON.stringify({ server_id: 's', highest_move_number: 1, server_url }),
    );
    const label =
      system === 'darwin'
        ? current
          ? INSTALLED_NAMES.mac_joined_machine_job.newest
          : paths.job
        : current
          ? 'regular-staff-machine.service'
          : 'panels-executor-typescript.service';
    const path = join(login, system === 'darwin' ? label + '.plist' : label);
    const environment = { PLAN_EXECUTOR_ROOT: state };
    file(
      path,
      system === 'darwin'
        ? plist(
            joined_machine_job({
              label,
              bundle_id: 'x',
              command: ['/x'],
              environment,
              stdout: '/o',
              stderr: '/e',
            }),
          )
        : joined_machine_unit(['/x'], [`Environment="PLAN_EXECUTOR_ROOT=${state}"`]),
    );
    running.set(label, path);
    if (system === 'linux') enabled.add(label);
    return label;
  }
  const snapshot = () => ({
    running: [...running.keys()].sort(),
    login: [...(system === 'darwin' ? readdirSync(login) : enabled)].sort(),
  });
  /** Much faster than turning the home off or on again, so a case with many steps stays short. */
  const save = () => {
    const [was_running, was_enabled, was_linked] = [[...running], [...enabled], [...linked]];
    const files = files_in(account);
    return () => {
      for (const kept of [running, enabled, linked]) kept.clear();
      for (const [label, path] of was_running) running.set(label, path);
      for (const name of was_enabled) enabled.add(name);
      for (const [name, path] of was_linked) linked.set(name, path);
      const now = files_in(account);
      for (const path of Object.keys(now)) if (!(path in files)) rmSync(path);
      for (const [path, content] of Object.entries(files))
        if (now[path] !== content) put_back(path, content);
    };
  };
  const agents: string[] = [];
  const reported: HomeWorkPart[] = [];
  const deps: HomeControlDependencies = {
    host,
    execution,
    services: (system === 'darwin' ? darwin_home_control : linux_home_control)(host, execution),
    stop_agents: async () => agents,
    answers: async () => true,
    now_ms: () => NOW,
    work: {
      children: new OneShotChildren(execution.child_processes),
      running_agents: (root) => count_running_agents(root, execution.child_processes),
      report: (part) => reported.push(part),
    },
    sign_out: async () => (step(), []),
    remove_tailscale_entries: async () => (step(), []),
    mount_points: async () => ['/', '/mnt/backup'],
    remove_simulators: async () => step(),
    go_on_in: () => null,
  };
  return {
    reported,
    account,
    usual,
    login,
    running,
    enabled,
    linked,
    changes,
    agents,
    stuck,
    by_switch,
    slow_to_leave,
    broken,
    at_work,
    deps,
    file,
    home,
    joined,
    snapshot,
    save,
    each_step: (action: () => void) => {
      on_step = action;
    },
    crash: (at: number) => {
      crash_at = steps + at;
    },
    answers_only: (commands: number) => {
      answers_left = commands;
    },
    ask: (command: HomeControlRequest['command'], root = usual) =>
      control_home(
        command === 'list'
          ? { command }
          : command === 'finish_setup'
            ? { command, root, port: USUAL_PORT }
            : { command, root },
        deps,
      ),
  };
}
/** Each file and each link of a folder, with what is in it. */
function files_in(folder: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const info = lstatSync(path);
    if (info.isDirectory()) Object.assign(found, files_in(path));
    else
      found[path] = info.isSymbolicLink()
        ? `-> ${readlinkSync(path)}`
        : readFileSync(path, 'latin1');
  }
  return found;
}
/** The opposite of `files_in`. */
function put_back(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  if (content.startsWith('-> ')) symlinkSync(content.slice(3), path);
  else writeFileSync(path, content, 'latin1');
}
const attempt = (state: string, seconds_ago: number, steps = {}) =>
  JSON.stringify({
    attempt_id: 'u1',
    state,
    steps,
    updated_at: new Date(NOW - seconds_ago * 1000).toISOString(),
  });

/** The power went at some moment between the removal of the installer's mark and the end of the install. */
async function setup_goes_on(): Promise<void> {
  const command_link = (f: ReturnType<typeof fixture>) => join(f.account, '.local/bin/panels');
  /** The first `whole` start files are there, and the next one has only its first bytes. */
  const lost = async (whole: number, future = false) => {
    const f = fixture('linux', future);
    await f.home(f.usual, future ? 'com.regularstaff.home' : 'com.panels.home', USUAL_PORT, true);
    const all = f.snapshot();
    const units = files_in(f.login);
    f.running.clear();
    f.enabled.clear();
    rmSync(join(f.usual, 'machine/data/updates'), { recursive: true });
    f.file(join(f.usual, 'app/manifest.json'), JSON.stringify({ app_sha: 'a'.repeat(40) }));
    for (const [index, path] of Object.keys(units).entries())
      if (index === whole) writeFileSync(path, units[path]!.slice(0, 20));
      else if (index > whole) rmSync(path);
    const finished = () => {
      assert.deepEqual(f.snapshot(), all);
      assert.deepEqual(files_in(f.login), units);
      assert.equal(readFileSync(command_link(f), 'utf8'), home_command_wrapper(f.usual));
    };
    return { f, finished, first: Object.keys(units)[0]!, count: Object.keys(units).length };
  };
  const { count } = await lost(0);
  for (const whole of [0, count - 1, count]) {
    const { f, finished } = await lost(whole, whole === count - 1);
    assert.equal((await f.ask('finish_setup')).answer, 'on');
    finished();
  }
  // This try can end hard too, and systemd can stop to answer. The other tests cover `turn_on`.
  for (const stop of ['crash', 'answers_only'] as const) {
    let steps = 0;
    for (; ; steps++) {
      const { f, finished } = await lost(1);
      f[stop](steps);
      const done = await f.ask('finish_setup').catch((error: Error) => error);
      f[stop](Infinity);
      if (f.running.size > 0) break;
      assert(done instanceof Error || done.answer !== 'on');
      assert.equal((await f.ask('finish_setup')).answer, 'on');
      finished();
    }
    assert(steps > 1, `${steps} steps`);
  }
  // What a person did since then stays.
  const { f, first } = await lost(count);
  const refused = async (words: RegExp) => {
    const before = [f.snapshot(), files_in(f.login)];
    const answer = await f.ask('finish_setup');
    assert(answer.answer === 'refused', JSON.stringify(answer));
    assert.match(answer.reason, words);
    assert.deepEqual([f.snapshot(), files_in(f.login)], before);
  };
  const unit = readFileSync(first, 'utf8');
  f.file(first, unit + '# mine\n');
  await refused(/A person changed this file/);
  f.file(first, unit);
  assert.equal((await f.ask('finish_setup')).answer, 'on');
  f.file(join(f.usual, 'data/dispatcher.lock'), '');
  assert.equal((await f.ask('turn_off')).answer, 'off');
  await refused(/is not running\. Start it, then try again/);
}

function change_records(path: string, action: (records: DatabaseSync) => void): void {
  mkdirSync(dirname(path), { recursive: true });
  const records = new DatabaseSync(path);
  action(records);
  records.close();
}
const claude_name = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-');
const memory_folder = (account: string, path: string) =>
  join(account, '.claude/projects', claude_name(path), 'memory');
const A_KEY = 'a-key-that-stays-in-its-file';
/** A person starts the move of a home in a chosen folder, and all that is beside it goes with it. */
async function hand_home_moves(): Promise<void> {
  const f = fixture('linux');
  const root = await f.home(
    join(f.account, 'Deployments/Panels/current'),
    'panels-live',
    USUAL_PORT,
    true,
  );
  const address = (root: string) =>
    earlier_executor_link_socket_path(join(root, 'data/planner.db'));
  f.joined(address(root));
  f.file(join(root, 'data/config.yaml'), `db: ${root}/data/planner.db\n`);
  const env = join(f.account, '.config/panels/panels-live.env');
  f.file(env, `PLAN_BACKUP_DIR=${root}/data/backups\n`);
  f.file(join(f.account, '.local/share/panels/backends/claude/current/bin/claude'), 'x');
  const cli = join(f.account, '.local/bin/staff');
  f.file(cli, home_command_wrapper(root, 'staff'));
  const backup = 'panels-db-backup.service';
  f.file(join(f.login, backup), `[Service]\nEnvironmentFile=${env}\nExecStart=${root}/app/x\n`);
  f.running.set(backup, join(f.login, backup));
  f.enabled.add(backup);
  const host = f.deps.host;
  const plan = hand_move_plan(root, 'panels-live', host);
  const list = write_home_move(plan, 'r1');
  const deps = {
    control: { ...f.deps, any_folder: true },
    other_units: unit_control(host, f.deps.execution),
  };
  const before = f.snapshot();
  const files = () =>
    Object.fromEntries(
      Object.entries(files_in(f.account)).filter(
        ([path]) => !path.startsWith(list) && !/\.lock$|update-admission|planner\.db/.test(path),
      ),
    );
  const old = files();
  assert.equal(await run_home_move(list, deps), 'moved');
  const now = join(f.account, 'Deployments/RegularStaff/current');
  const names = (names: string[]) =>
    names
      .map((name) =>
        name === 'panels-executor-typescript.service'
          ? 'regular-staff-machine.service'
          : name.replace(/^panels/, 'regular-staff'),
      )
      .sort();
  assert.deepEqual(f.snapshot(), { running: names(before.running), login: names(before.login) });
  assert.deepEqual(
    Object.entries(files())
      .filter(
        ([, text]) => !text.startsWith('-> ') && /panels(-live|-db|-exec|\/)|Panels\//.test(text),
      )
      .map(([path]) => path),
    [join(f.account, '.local/share/regular-staff-machine/data/moved-folders.json')],
  );
  const machine = join(f.account, '.local/share/regular-staff-machine/data');
  assert.equal(
    new MachineServerLink(machine, now).current_url,
    executor_link_socket_path(join(now, 'data/planner.db')),
  );
  assert(existsSync(join(f.account, '.local/share/regular-staff-agents/backends/claude/current')));
  await ask_way_back(list, deps.control);
  assert.equal(await run_home_move(list, deps), 'went back');
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(files(), old);

  // Another service that does not start is a line in the report, and the next one starts.
  const reports = (name: string) =>
    readFileSync(join(list, HOME_MOVE_REPORT), 'utf8').split(`The service ${name} did not start.`)
      .length - 1;
  const broken = 'panels-a-broken.service';
  f.file(join(f.login, broken), '[Service]\nExecStart=/x\n');
  f.running.set(broken, join(f.login, broken));
  const without_backup = before.running.filter((name) => name !== backup);
  const both = [broken, broken.replace('panels', 'regular-staff')];
  for (const name of both) f.broken.add(name);
  // A backup that works would be cut off, and its next start would wait for its end.
  f.at_work.add(backup);
  const again = hand_move_plan(root, 'panels-live', host);
  await assert.rejects(refuse_during_a_backup(again, deps.control), /A backup runs now: panels-db/);
  write_home_move(again, 'r2');
  assert.equal(await run_home_move(list, deps), 'moved');
  assert.deepEqual(f.snapshot().running, names(without_backup));
  assert.equal(reports(both[1]!), 1);
  await ask_way_back(list, deps.control);
  assert.equal(await run_home_move(list, deps), 'went back');
  assert.deepEqual(f.snapshot().running, without_backup);
  assert.equal(reports(broken), 1);
  // One that does not stop in the way back keeps nothing from its end.
  f.broken.clear();
  f.running.set(broken, join(f.login, broken));
  write_home_move(hand_move_plan(root, 'panels-live', host), 'r3');
  assert.equal(await run_home_move(list, deps), 'moved');
  f.stuck.add(both[1]!);
  await ask_way_back(list, deps.control);
  assert.equal(await run_home_move(list, deps), 'went back');
  const text = readFileSync(join(list, HOME_MOVE_REPORT), 'utf8');
  assert.equal(text.split(`The service ${both[1]} did not stop.`).length, 2);
  f.at_work.clear();
  await refuse_during_a_backup(again, deps.control);
}
/** The program of the move starts, also a second time in one login session, or nothing changes. */
async function move_starts(system: System): Promise<void> {
  const f = fixture(system);
  await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
  const { host, execution } = f.deps;
  const plan = planned_home_move(f.usual, 'com.panels.home', 'r1', host)!;
  const list = home_move_folder(plan.root.to);
  const service = home_move_service(host);
  f.slow_to_leave.add(service.name);
  const other_units = unit_control(host, execution);
  const state = () => [
    [...f.running.keys()].filter((name) => name !== service.name),
    Object.entries(files_in(f.account)).filter(([path]) => !/\.lock$|update-admission/.test(path)),
  ];
  const starts = async (start: () => Promise<void>) => {
    const before = state();
    let commands = 0;
    for (; ; commands++) {
      f.answers_only(commands);
      const failed = await start().catch((error: Error) => error);
      f.answers_only(Infinity);
      if (!failed) break;
      assert(commands < 20, String(failed));
      // No agent waits for a move that did not start, and nothing starts at the next login.
      assert.deepEqual(state(), before, `${commands}`);
      assert.equal(home_move_is_unfinished(plan.root.to), false);
    }
    assert(commands > 0);
    assert(f.running.has(service.name) && existsSync(service.path));
  };
  const ends = async (result: string) => {
    assert.equal(await run_home_move(list, { control: f.deps, other_units }), result);
    // As the program does at its end. launchd still has its job.
    if (system === 'linux') f.running.delete(service.name);
    rmSync(service.path);
  };
  await starts(() => start_home_move(plan, 'r1', host, execution));
  await ends('moved');
  await starts(() => start_home_way_back(list, f.deps));
  await ends('went back');
  await starts(() => start_home_move(plan, 'r2', host, execution));
  await ends('moved');
  // Each command works. The job of the last move is still there for a moment after its `bootout`.
  await start_home_way_back(list, f.deps);
  assert(f.running.has(service.name));
  await ends('went back');
}
/** A home gets its new names, or keeps its old ones, also when the power goes at any step. */
/** What the update of a joined machine does with its names. The home did not move in it. */
function joined_moves(f: ReturnType<typeof fixture>, old: string) {
  const mac = f.deps.host.system === 'darwin';
  const names = mac
    ? INSTALLED_NAMES.mac_joined_machine_data_folder
    : INSTALLED_NAMES.linux_joined_machine_folder;
  const place = (name: string) => join(f.account, mac ? '' : '.local/share', name);
  const folders = [{ from: place(names.earlier[0]!), to: place(names.newest) }];
  const root = join(folders[0]!.to, mac ? '' : 'data');
  const { server_url } = JSON.parse(
    readFileSync(join(folders[0]!.from, mac ? '' : 'data', 'server-link.json'), 'utf8'),
  );
  move_folders(folders);
  f.file(join(root, MOVED_FOLDERS_FILE), JSON.stringify({ folders }));
  rmSync(f.running.get(old)!);
  f.running.delete(old);
  f.enabled.delete(old);
  return { root, label: f.joined(server_url, true) };
}
async function home_moves(system: System): Promise<void> {
  // An agent that runs this test has its own folder there.
  vi.stubEnv('CLAUDE_CONFIG_DIR', '');
  onTestFinished(() => void vi.unstubAllEnvs());
  const installer = (service: string) => join('Library/LaunchAgents', service + '.installer.plist');
  const prepare = async () => {
    const f = fixture(system);
    const programs = ['.claude.json', '.codex/config.toml'].map((name) => join(f.account, name));
    await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
    // A person gave the machine code of this home a login folder of its own.
    const machine_file =
      system === 'linux'
        ? join(f.login, 'com.panels.home.machine.service')
        : home_job_file(f.usual, 'com.panels.home.machine');
    const own_login = join(f.account, 'own & claude');
    const [place, setting] =
      system === 'linux'
        ? [/(?=^Environment=)/m, `Environment="CLAUDE_CONFIG_DIR=${own_login}"\n`]
        : [
            /(?<=<key>EnvironmentVariables<\/key>\s*<dict>)/,
            `<key>CLAUDE_CONFIG_DIR</key><string>${own_login.replace('&', '&amp;')}</string>`,
          ];
    f.file(
      machine_file,
      readFileSync(machine_file, 'utf8').replace(place, () => setting),
    );
    assert.match(readFileSync(machine_file, 'utf8'), /CLAUDE_CONFIG_DIR/);
    f.file(join(own_login, '.claude.json'), JSON.stringify({ projects: { [f.usual]: {} } }));
    f.file(
      join(own_login, 'projects', claude_name(f.usual + '/x'), 'memory/MEMORY.md'),
      'What the agent knows.\n',
    );
    if (system === 'darwin') {
      // An update from inside the app leaves the job of its installer.
      const label = 'com.panels.home.update-u1';
      const stored = join(f.usual, 'data/update-agent/installer.plist');
      f.file(stored, plist({ Label: label, WorkingDirectory: join(f.usual, 'data') }));
      symlinkSync(stored, join(f.account, installer('com.panels.home')));
      f.running.set(label, stored);
    }
    f.file(join(f.usual, 'data/config.yaml'), `db: ${f.usual}/data/planner.db\n`);
    const server_url = earlier_executor_link_socket_path(join(f.usual, 'data/planner.db'));
    f.file(
      join(f.usual, 'machine/data/server-link.json'),
      JSON.stringify({ server_id: 's', highest_move_number: 1, server_url }),
    );
    f.file(join(f.usual, 'data/files/managers/m/note.md'), `See ${f.usual}/data. Panels.\n`);
    const latin = join(f.usual, 'data/files/managers/m/latin.md');
    writeFileSync(latin, Buffer.from(`Caf\xe9 ${f.usual}/x`, 'latin1'));
    f.file(join(f.account, '.local/bin/panels'), home_command_wrapper(f.usual));
    if (system === 'linux')
      f.file(
        join(f.login, 'com.panels.home.service.d/mine.conf'),
        `[Service]\nEnvironment="A=${f.usual}/x"\n`,
      );
    f.file(
      join(f.account, '.claude.json'),
      JSON.stringify({ projects: { [f.usual]: {} }, key: A_KEY }) + '\n',
    );
    f.file(join(f.account, '.codex/config.toml'), `[projects."${f.usual}/x"]\nkey = "${A_KEY}"\n`);
    mkdirSync(join(f.account, '.claude/skills'), { recursive: true });
    // Claude Code names the folder with the memory of an agent after its path.
    for (const path of [f.usual + '/data/files/managers/m', f.usual + '-other/x'])
      f.file(join(memory_folder(f.account, path), 'MEMORY.md'), 'What the agent knows.\n');
    mkdirSync(f.usual + '-other');
    symlinkSync(join(f.usual, 'data/skills/x'), join(f.account, '.claude/skills/x'));
    change_records(join(f.usual, 'data/planner.db'), (records) => {
      records.exec('CREATE TABLE conversations(workspace_folder)');
      records
        .prepare('INSERT INTO conversations VALUES (?),(?)')
        .run(f.usual + '/x', f.usual + '2');
    });
    change_records(join(f.account, '.codex/state_5.sqlite'), (records) => {
      records.exec('CREATE TABLE threads(rollout_path,cwd)');
      records.prepare('INSERT INTO threads VALUES (?,?)').run(f.usual + '/chat', f.usual);
    });
    const plan = planned_home_move(f.usual, 'com.panels.home', 'r1', f.deps.host)!;
    const list = write_home_move(plan, 'r1');
    let works = true;
    let went_wrong = false;
    // Claude Code or Codex can be open, and then it writes into its file during the move.
    let writes = false;
    const lines: string[] = [];
    const deps = {
      control: {
        ...f.deps,
        answers: async (root: string) => {
          if (works || root === plan.root.from) return true;
          went_wrong = true;
          throw new Error('The home does not answer.');
        },
        now_ms: () => {
          f.deps.execution.signal.throwIfAborted();
          if (writes) {
            lines.push(`line ${lines.length} of ${plan.root.to}/other`);
            for (const path of programs)
              f.file(path, readFileSync(path, 'utf8') + lines.at(-1) + '\n');
          }
          return NOW;
        },
      },
      other_units: {
        state: async () => ({ enabled: false, runs: false }),
        forget: async () => {},
        stop: async () => {},
        start: async () => {},
      },
    };
    return {
      f,
      plan,
      list,
      run: () => run_home_move(list, deps),
      break_it: () => (works = false),
      went_wrong: () => went_wrong,
      write_during_it: () => (writes = true),
      /** The files of the programs without the lines that came during the move. */
      programs: () =>
        programs.map((path) => {
          const text = readFileSync(path, 'utf8').split('\n');
          assert.deepEqual(
            text.filter((line) => line.startsWith('line ')),
            lines,
          );
          return text.filter((line) => !line.startsWith('line ')).join('\n');
        }),
    };
  };
  const from_of = (t: Awaited<ReturnType<typeof prepare>>) => t.plan.root.from;
  const { f, plan, run } = await prepare();
  const note = 'data/files/managers/m/note.md';
  const written = new Date(NOW - 86_400_000);
  chmodSync(join(f.usual, note), 0o755);
  utimesSync(join(f.usual, note), written, written);
  // The installer of the last update has nothing to do any more, so it does not come along.
  const without_installer = ({ running, login }: ReturnType<typeof f.snapshot>) => ({
    running: running.filter((name) => !name.includes('.update-')),
    login: login.filter((name) => !name.includes('.installer')),
  });
  const before = without_installer(f.snapshot());
  assert.equal(await run(), 'moved');
  const { from, to } = plan.root;
  assert.equal(readlinkSync(from), to);
  change_records(join(to, 'data/planner.db'), (records) =>
    assert.deepEqual(
      records
        .prepare('SELECT workspace_folder w FROM conversations')
        .all()
        .map(({ w }) => w),
      [to + '/x', from + '2'],
    ),
  );
  change_records(join(f.account, '.codex/state_5.sqlite'), (records) =>
    assert.deepEqual(
      { ...records.prepare('SELECT * FROM threads').get() },
      { rollout_path: to + '/chat', cwd: to },
    ),
  );
  const renamed = (names: string[]) =>
    names.map((name) => name.replace('com.panels', 'com.regularstaff'));
  assert.deepEqual(f.snapshot(), {
    running: renamed(before.running),
    login: renamed(before.login),
  });
  const held = Object.entries(files_in(f.account)).filter(
    ([path, text]) =>
      !path.startsWith(home_move_folder(plan.root.to)) &&
      !/planner\.db|\.sqlite/.test(path) &&
      path !== from &&
      (text.includes(from) || text.includes('com.panels.home')),
  );
  assert.deepEqual(held, []);
  assert.equal(
    new MachineServerLink(join(to, 'machine/data'), to).current_url,
    executor_link_socket_path(join(to, 'data/planner.db')),
  );
  assert.match(readFileSync(join(to, note), 'utf8'), /Panels\.$/m);
  assert.equal(readFileSync(join(to, dirname(note), 'latin.md'), 'latin1'), `Caf\xe9 ${to}/x`);
  assert.deepEqual(readdirSync(join(f.account, 'own & claude/projects')), [claude_name(to + '/x')]);
  const { mode, mtimeMs } = lstatSync(join(to, note));
  assert.deepEqual([mode & 0o777, mtimeMs], [0o755, written.getTime()]);
  assert.deepEqual(
    readdirSync(join(f.account, '.claude/projects')).sort(),
    [to + '/data/files/managers/m', from + '-other/x'].map(claude_name).sort(),
  );
  assert.equal(planned_home_move(to, 'com.regularstaff.home', 'r1', f.deps.host), null);
  // A server that moved back to this computer has a number.
  mkdirSync(from + '-2');
  const numbered = planned_home_move(from + '-2', 'com.panels.home-2', 'r1', f.deps.host)!;
  assert.deepEqual([numbered.root.to, numbered.service.to], [to + '-2', 'com.regularstaff.home-2']);
  rmSync(from + '-2', { recursive: true });
  const after = files_in(f.account);
  assert.equal(await run(), 'moved');
  assert.deepEqual(files_in(f.account), after);
  for (const works of [true, false]) {
    let at = works ? 0 : 1;
    for (; ; at += 7) {
      const t = await prepare();
      if (!works) t.break_it();
      const old = files_in(t.f.account);
      t.f.crash(at);
      const first = await t.run().catch((error: Error) => error);
      t.f.crash(Infinity);
      const end = first instanceof Error ? await t.run() : first;
      assert.equal(end, works ? 'moved' : 'went back', `${at}`);
      assert.deepEqual(
        t.f.snapshot(),
        works ? f.snapshot() : { running: before.running, login: before.login },
        `${at}`,
      );
      if (!works) {
        const now = Object.fromEntries(
          Object.entries(files_in(t.f.account)).filter(([path]) => !path.startsWith(t.list)),
        );
        const clean = Object.fromEntries(
          Object.entries(old).filter(([path]) => !path.startsWith(t.list)),
        );
        for (const all of [now, clean])
          for (const path of Object.keys(all))
            if (/planner\.db|\.sqlite|update-admission|\.lock|installer\.plist/.test(path))
              delete all[path];
        assert.deepEqual(now, clean, `${at}`);
        assert.equal(planned_home_move(t.f.usual, 'com.panels.home', 'r1', t.f.deps.host), null);
        const again = planned_home_move(t.f.usual, 'com.panels.home', 'r2', t.f.deps.host)!;
        assert.match(kept_folder(t.f.usual)!.words, /The home does not answer/);
        assert.equal(kept_folder(t.f.usual)!.again, true);
        // The second try is the last one.
        if (at % 5 === 0) {
          write_home_move(again, 'r2');
          assert.equal(await t.run(), 'went back');
          for (const later of ['r2', 'r3'])
            assert.equal(
              planned_home_move(t.f.usual, 'com.panels.home', later, t.f.deps.host),
              null,
            );
        }
      }
      if (!(first instanceof Error)) break;
    }
    assert(at > 10, `${at} steps`);
  }
  // The machine code installs its own update now. The home stays on, and this was no try.
  const busy = await prepare();
  const lock = openSync(
    join(busy.f.usual, 'machine/data/updates', MACHINE_SERVICE_TRIAL_FILE + '.lock'),
    'a+',
  );
  assert.equal(flock(lock, 'try-exclusive'), 0);
  const as_it_was = busy.f.snapshot();
  assert.equal(await busy.run(), 'went back');
  closeSync(lock);
  assert.deepEqual([busy.f.snapshot(), busy.f.changes], [as_it_was, []]);
  assert.equal(read_home_move(busy.list)!.tries, 0);
  // The same update takes its lock after the check and before the stop of the home.
  const late = await prepare();
  const { services } = late.f.deps;
  const parts = services.parts;
  let taken: number | undefined;
  Object.assign(services, {
    parts: async (home: Parameters<typeof parts>[0]) => {
      if (taken === undefined) {
        const updates = join(late.f.usual, 'machine/data/updates');
        const file = openSync(join(updates, MACHINE_SERVICE_TRIAL_FILE + '.lock'), 'a+');
        // The check itself holds the lock, so this works only after it.
        if (flock(file, 'try-exclusive') === 0) taken = file;
        else closeSync(file);
      }
      return parts(home);
    },
  });
  const still_on = late.f.snapshot().running;
  assert.equal(await late.run(), 'went back');
  closeSync(taken!);
  assert.deepEqual(late.f.snapshot().running, still_on);
  assert.equal(read_home_move(late.list)!.tries, 0);
  // Without an exchange of names, the power can go between the move of the folder and the link.
  const gap = await prepare();
  gap.f.each_step(() => {
    if (gap.f.running.size === 0) gap.f.crash(0);
  });
  await assert.rejects(gap.run(), /crash/);
  gap.f.each_step(() => {});
  gap.f.crash(Infinity);
  rmSync(from_of(gap));
  const { service } = gap.plan;
  const written_later =
    system === 'linux' ? gap.f.login : dirname(home_job_file(gap.plan.root.to, service.to));
  for (const name of readdirSync(written_later))
    if (name.startsWith(service.to)) rmSync(join(written_later, name), { recursive: true });
  assert.equal(await gap.run(), 'moved');
  assert.deepEqual(gap.f.snapshot(), f.snapshot());
  assert.equal(readlinkSync(from_of(gap)), gap.plan.root.to);
  // Codex refuses a file with the same entry two times.
  const twice = await prepare();
  const config = join(twice.f.account, '.codex/config.toml');
  const entry = (root: string) => `[projects."${root}/x"]\n`;
  const both = entry(from_of(twice)) + entry(twice.plan.root.to);
  twice.f.file(config, both);
  assert.equal(await twice.run(), 'moved');
  assert.equal(readFileSync(config, 'utf8'), both);
  if (system === 'darwin') {
    // The names of the jobs cannot be written in the way back. The next start does it again.
    const full = await prepare();
    full.break_it();
    const data = () => {
      const { from, to } = full.plan.root;
      return join(lstatSync(from).isDirectory() ? from : to, 'data');
    };
    full.f.each_step(() => {
      if (full.went_wrong() && full.f.running.size <= 1) chmodSync(data(), 0o500);
    });
    await assert.rejects(full.run(), /permission|EACCES/i);
    await assert.rejects(full.run(), /permission|EACCES/i);
    const lines = readFileSync(join(full.list, HOME_MOVE_REPORT), 'utf8');
    assert.equal(
      lines.match(/It is not back yet, and tries again\. .*(permission|EACCES)/gi)?.length,
      1,
    );
    full.f.each_step(() => {});
    chmodSync(data(), 0o700);
    assert.equal(await full.run(), 'went back');
    assert.deepEqual(full.f.snapshot(), before);
  }
  // Another program writes into its file, and later a person wants the old names again.
  const t = await prepare();
  const old_joined = t.f.joined(
    earlier_executor_link_socket_path(join(t.f.usual, 'data/planner.db')),
  );
  const with_joined = t.f.snapshot();
  /** The entry of an added account of Claude, whose name has the path of its folder. */
  const entry_of = (machine: string, account: string) => {
    const folder = join(machine, 'agent-accounts/claude', account);
    mkdirSync(folder, { recursive: true });
    return claude_saved_paths.keychain_entries!(folder)[0]!;
  };
  keychain.clear();
  keychain.set(entry_of(join(t.f.usual, 'machine/data'), 'acc_first'), 'first');
  const first = t.programs();
  const { from: old, to: now } = t.plan.root;
  t.write_during_it();
  assert.equal(await t.run(), 'moved');
  assert.deepEqual(
    t.programs(),
    first.map((text) => text.replaceAll(old, () => now)),
  );
  const with_key = Object.entries(files_in(t.f.account)).filter(([, text]) => text.includes(A_KEY));
  assert.deepEqual(
    with_key.map(([path]) => path).sort(),
    ['.claude.json', '.codex/config.toml'].map((name) => join(t.f.account, name)),
  );
  const linux = system === 'linux';
  // The joined machine beside the home gets its own new names later, in its own update.
  const new_joined = joined_moves(t.f, old_joined);
  keychain.set(entry_of(join(now, 'machine/data'), 'acc_later'), 'later');
  const joined_entry = entry_of(new_joined.root, 'acc_joined');
  keychain.set(joined_entry, 'joined');
  {
    // An update came after the move. While it runs, the answer is no and nothing changes.
    const attempt = join(now, 'data/update-attempt.json');
    t.f.file(attempt, JSON.stringify({ state: 'preparing' }));
    await assert.rejects(ask_way_back(t.list, t.f.deps), /An update of Regular Staff runs/);
    assert.equal(read_home_move(t.list)!.result, 'moved');
    rmSync(attempt);
    // It changed one start file and added another one.
    const start_file = (root: string, label: string) =>
      linux ? join(t.f.login, label + '.service') : home_job_file(root, label);
    const unit = start_file(now, 'com.regularstaff.home');
    t.f.file(unit, readFileSync(unit, 'utf8') + `<!-- later ${now} -->\n`);
    if (linux) t.f.file(unit + '.d/later.conf', `# ${now} com.regularstaff.home.service\n`);
    chmodSync(unit, 0o640);
    t.f.file(join(now, 'data/files/managers/m/later.md'), `See ${now}/data.\n`);
    await ask_way_back(t.list, t.f.deps);
    assert.equal(await t.run(), 'went back');
    const old_unit = start_file(old, 'com.panels.home');
    assert.match(readFileSync(old_unit, 'utf8'), new RegExp(`<!-- later ${old} -->\n`));
    if (linux)
      assert.equal(
        readFileSync(old_unit + '.d/later.conf', 'utf8'),
        `# ${old} com.panels.home.service\n`,
      );
    assert.equal(lstatSync(old_unit).mode & 0o777, 0o640);
    assert(!existsSync(unit) && !existsSync(unit + '.d'));
    // The old texts of the services can hold a key.
    assert.equal(read_home_move(t.list)!.start_files, null);
    assert.deepEqual(t.programs(), first);
    // It keeps them in the way back, and nothing starts from its old ones.
    const now_joined = (names: string[]) =>
      names.map((name) => name.replace(old_joined, new_joined.label)).sort();
    assert.deepEqual(
      without_installer(t.f.snapshot()),
      without_installer({
        running: now_joined(with_joined.running),
        login: now_joined(with_joined.login),
      }),
    );
    assert(existsSync(join(new_joined.root, MOVED_FOLDERS_FILE)));
    // The folder of the joined machine starts with the name of the home's folder, and it stays.
    if (!linux)
      assert.deepEqual(
        Object.fromEntries(keychain),
        Object.fromEntries([
          [entry_of(join(old, 'machine/data'), 'acc_first'), 'first'],
          [entry_of(join(old, 'machine/data'), 'acc_later'), 'later'],
          [joined_entry, 'joined'],
        ]),
      );
    assert.equal(
      readFileSync(join(old, 'data/files/managers/m/later.md'), 'utf8'),
      `See ${old}/data.\n`,
    );
  }
}
for (const system of ['linux', 'darwin'] as const) {
  test(`${system}: off and on leave a second home and a joined machine whole, and go on after a crash at any step`, async () => {
    const f = fixture(system);
    const future = join(
      f.account,
      system === 'linux'
        ? '.local/share/regular-staff-home'
        : 'Library/Application Support/RegularStaff',
    );
    f.file(join(future, 'personal'), 'kept');
    await f.home(join(f.account, 'my home'), 'com.example.second', SECOND_PORT, true);
    f.joined('https://elsewhere.example');
    const others = f.snapshot();
    await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
    // The job of a machine update that hangs is part of the home too.
    const helper = 'panels-machine-update-abc' + (system === 'linux' ? '.service' : ''),
      updates = join(f.usual, 'machine/data/updates');
    const helper_path = join(f.login, helper + (system === 'darwin' ? '.plist' : ''));
    f.file(
      helper_path,
      system === 'darwin'
        ? plist({ Label: helper, ProgramArguments: ['/node', '/main.ts', updates, 'r1'] })
        : `ExecStart=${unit_command(['/node', '/main.ts', updates, 'r1'])}\n`,
    );
    f.running.set(helper, helper_path);
    if (system === 'linux') f.enabled.add(helper);
    const all = f.snapshot();

    for (const [command, end, answer] of [
      ['turn_off', others, 'off'],
      ['turn_on', all, 'on'],
    ] as const) {
      const restore = f.save();
      let steps = 0;
      for (; ; steps++) {
        f.crash(steps);
        const done = await f.ask(command).catch((error: Error) => error);
        f.crash(Infinity);
        if (!(done instanceof Error)) break;
        assert.equal(done.message, 'crash');
        assert.equal((await f.ask(command)).answer, answer);
        assert.deepEqual(f.snapshot(), end);
        restore();
      }
      assert(steps > 5, `${steps} steps`);
      const before = f.changes.length;
      assert.equal((await f.ask(command)).answer, answer);
      assert.deepEqual(
        f.changes.slice(before).filter((line) => !/ stop /.test(line)),
        [],
      );
      assert.deepEqual(f.snapshot(), end);
      const listed = await f.ask('list');
      assert(listed.answer === 'homes');
      assert.deepEqual(
        listed.homes
          .map(({ address, state, usual_folder }) => [address, state, usual_folder])
          .sort(),
        [
          [`http://127.0.0.1:${USUAL_PORT}`, answer, true],
          [`http://127.0.0.1:${SECOND_PORT}`, 'on', false],
        ],
      );
    }
    assert.equal((await f.ask('turn_off')).answer, 'off');
    const other_program = createServer().listen(USUAL_PORT, '127.0.0.1');
    await once(other_program, 'listening');
    const busy = await f.ask('turn_on');
    other_program.close();
    await once(other_program, 'close');
    assert(busy.answer === 'refused', JSON.stringify(busy));
    assert.match(busy.reason, new RegExp(`Another program uses port ${USUAL_PORT}\\.`));
    assert.deepEqual(f.snapshot(), others);
    assert.equal((await f.ask('turn_on')).answer, 'on');
  });

  test(`${system}: a home that moved back stops the machine code that works for it, a setup without its last steps goes on, and a home gets its new names or keeps its old ones`, async () => {
    const f = fixture(system);
    await f.home(f.usual, 'com.panels.home', USUAL_PORT, true, true);
    const back = await f.home(f.usual + '-2', 'com.panels.home-2', BACK_PORT, false);
    const address = executor_link_socket_path(join(back, 'data/planner.db'));
    const joined = f.joined(address, system === 'darwin' ? 'only the job' : true);
    const all = f.snapshot();
    const removal = await f.ask('remove', back);
    assert(removal.answer === 'refused' && removal.reason.includes('is in another folder'));
    assert.deepEqual(f.snapshot(), all);
    assert.equal((await f.ask('turn_off', back)).answer, 'off');
    assert(!f.running.has(joined));
    // The old home still tells other machines the new address.
    assert(f.running.size > 0 && [...f.running.keys()].every((name) => !name.includes('home-2')));
    assert.equal((await f.ask('turn_on', back)).answer, 'on');
    assert.deepEqual(f.snapshot(), all);
    f.file(
      join(f.usual, 'machine/data/server-link.json'),
      JSON.stringify({ server_id: 's', highest_move_number: 1, server_url: address }),
    );
    assert.equal((await f.ask('turn_off', back)).answer, 'off');
    assert([...f.running.keys()].every((name) => !name.includes('.machine')));
    const answer = await f.ask('turn_off');
    assert(answer.answer === 'refused' && answer.reason.includes('moved to another computer'));
    for (const earlier_active of [true, false]) {
      const next = fixture(system);
      const current = join(
        next.account,
        system === 'linux'
          ? '.local/share/regular-staff-home'
          : 'Library/Application Support/RegularStaff',
      );
      const path = earlier_active ? next.usual : current;
      const moved = earlier_active ? current : next.usual;
      const service = (folder: string) =>
        folder === current ? 'com.regularstaff.home' : 'com.panels.home';
      await next.home(moved, service(moved), USUAL_PORT, true, true);
      next.file(join(moved, 'personal'), 'kept');
      const before = files_in(moved);
      await next.home(path, service(path), BACK_PORT, true);
      const list = await next.ask('list');
      assert(
        list.answer === 'homes' &&
          [path, moved].every((root) =>
            list.homes.some((home) => home.root === root && home.usual_folder),
          ),
      );
      assert.equal((await next.ask('turn_off', path)).answer, 'off');
      assert(next.running.has(service(moved) + (system === 'linux' ? '.service' : '')));
      assert.equal((await next.ask('turn_on', path)).answer, 'on');
      next.file(join(path, 'data/update-installer.lock'), '');
      next.file(join(path, 'app/program'), '');
      const removed = await next.ask('remove', path);
      assert.equal(removed.answer, 'removed', JSON.stringify(removed));
      assert.deepEqual(files_in(moved), before);
    }
    if (system === 'linux') {
      await setup_goes_on();
      await hand_home_moves();
    }
    await move_starts(system);
    await home_moves(system);
  }, 60_000);
}

test.each(['linux', 'darwin'] as const)(
  '%s: a system that does not answer, at any point, never makes a home off or on',
  async (system) => {
    const f = fixture(system);
    await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
    for (const [command, end] of [
      ['turn_off', 'off'],
      ['turn_on', 'on'],
    ] as const) {
      if (command === 'turn_on') await f.ask('turn_off');
      const before = f.snapshot();
      const restore = f.save();
      const seen: string[] = [];
      for (let commands = 0; ; commands++) {
        f.answers_only(commands);
        const answer = await f.ask(command);
        f.answers_only(Infinity);
        seen.push(answer.answer);
        if (answer.answer === end) break;
        assert(answer.answer === 'refused' || answer.answer === 'not_finished');
        assert.match(answer.reason, /does not answer\. Log in to this computer again/);
        // After a refusal, the next try starts from the same state.
        if (answer.answer === 'refused') assert.deepEqual(f.snapshot(), before);
        else {
          assert.equal((await f.ask(command)).answer, end);
          restore();
        }
      }
      assert.equal(seen[0], 'refused');
      assert(seen.includes('not_finished'));
    }
    // An empty list would say that there is no home.
    for (const commands of [0, 1]) {
      f.answers_only(commands);
      await assert.rejects(f.ask('list'), /does not answer/);
    }
  },
);

test('turn off refuses a live update or move without any change, and goes on after a stuck one', async () => {
  const f = fixture('linux');
  await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
  const chosen = await f.home(join(f.account, 'mine'), 'com.example.mine', SECOND_PORT, false);
  const data = join(f.usual, 'data'),
    all = f.snapshot();
  const refused = async (words: RegExp, root = f.usual) => {
    const answer = await f.ask('turn_off', root);
    assert(answer.answer === 'refused', JSON.stringify(answer));
    assert.match(answer.reason, words);
    assert.deepEqual(f.snapshot(), all);
  };
  const goes_on = async () => {
    assert.equal((await f.ask('turn_off')).answer, 'off');
    assert.equal((await f.ask('turn_on')).answer, 'on');
  };
  await refused(/chose the folder/, chosen);
  await refused(/no Regular Staff home/, join(f.account, 'nothing'));
  const removal_refused = async (words: RegExp, root = f.usual) => {
    const answer = await f.ask('remove', root);
    assert(answer.answer === 'refused', JSON.stringify(answer));
    assert.match(answer.reason, words);
    assert.deepEqual(f.snapshot(), all);
  };
  const { mount_points } = f.deps;
  Object.assign(f.deps, { mount_points: async () => ['/', join(f.usual, 'workspaces/disk')] });
  await removal_refused(/connected at .*workspaces\/disk/);
  Object.assign(f.deps, { mount_points });
  f.file(f.usual + '.removed/mine', '');
  await removal_refused(/is in the way/);
  rmSync(f.usual + '.removed', { recursive: true });
  await removal_refused(/part that runs its agents is in another folder/, chosen);
  await f.home(join(f.usual, 'inner'), 'com.example.inner', INNER_PORT, true);
  Object.assign(all, f.snapshot());
  await removal_refused(/inner is inside the folder of this home/);
  await removal_refused(/is inside the folder/, join(f.usual, 'inner'));

  const update = join(data, 'update-attempt.json');
  f.file(update, attempt('preparing', 600));
  await refused(/An update of Regular Staff runs\. Try again/);
  await removal_refused(/An update of Regular Staff runs\. Try again/);
  f.file(update, attempt('installing', 5));
  await refused(/An update of Regular Staff runs/);
  await with_installer_lock(data, 'u1', async () => {
    let now = NOW;
    Object.assign(f.deps, { now_ms: () => (now += 3000) });
    await refused(/An update of Regular Staff runs/);
    Object.assign(f.deps, { now_ms: () => NOW });
  });
  // A dead installer holds no lock. Its unit would start at the next login.
  f.file(update, attempt('installing', 5, { installer_started: 'x' }));
  const unit = home_update_unit(data);
  f.file(join(data, unit), '[Service]\n');
  f.linked.set(unit, join(data, unit));
  f.enabled.add(unit);
  await goes_on();
  assert(!f.enabled.has(unit) && !f.running.has(unit));
  // The home itself loads a release in the background.
  rmSync(update);
  mkdirSync(join(f.usual, '.app-download-x'));
  await goes_on();

  const move = join(data, 'move-attempt.json');
  const moving = (phase: string, minutes: number) =>
    f.file(move, JSON.stringify({ phase, updated_at_ms: NOW - minutes * 60_000 }));
  moving('copying', 60);
  await refused(/moves to another computer now/);
  moving('committing', 5);
  await refused(/moves to another computer now/);
  moving('committing', 7);
  await goes_on();
  rmSync(move);
  const held = join(data, 'move-held.json');
  f.file(held, '{}');
  utimesSync(held, NOW / 1000 - 60, NOW / 1000 - 60);
  await refused(/moves to this computer now/);
  utimesSync(held, NOW / 1000 - 1260, NOW / 1000 - 1260);
  await goes_on();
});

// Risk: a line that stays starts the service manager of a home that a person turned off.
test('turn off takes away the crontab line of each machine code that it stopped, and of no other', async () => {
  const f = fixture('linux');
  const lines = new Set<string>();
  const remove_comeback = (unit: string) => {
    assert(!f.running.has(basename(unit)), 'the machine code can still write its line');
    lines.delete(unit);
    return true;
  };
  const host = { ...f.deps.host, remove_comeback };
  Object.assign(f.deps, { host, services: linux_home_control(host, f.deps.execution) });
  const line_of = (name: string) => join(f.login, name);
  await f.home(join(f.account, 'mine'), 'com.example.mine', SECOND_PORT, true);
  await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
  const joined = f.joined(executor_link_socket_path(join(f.usual, 'data/planner.db')));
  const own = line_of('com.panels.home.machine.service');
  const other = line_of('com.example.mine.machine.service');
  for (const line of [own, line_of(joined), other]) lines.add(line);

  f.stuck.add(basename(own));
  const stopped = await f.ask('turn_off');
  assert(stopped.answer === 'not_finished');
  assert.deepEqual(stopped.still_running, [basename(own)]);
  assert(!f.enabled.has(basename(own)));
  assert.deepEqual([...lines], [own, other]);
  f.stuck.clear();
  assert.equal((await f.ask('turn_off')).answer, 'off');
  assert.deepEqual([...lines], [other]);
});

// The crontab test has the Linux service that does not stop.
test('darwin: a part or an agent that still runs is named, and the home stays out of the login', async () => {
  const f = fixture('darwin');
  await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
  for (const label of f.running.keys()) f.by_switch.add(label);
  f.agents.push('the agent of "Paint the fence"');
  const answer = await f.ask('turn_off');
  assert(answer.answer === 'not_finished');
  assert.match(answer.reason, /not off yet.*Paint the fence/);
  assert.deepEqual(f.snapshot(), { running: [], login: [] });
  f.agents.pop();
  assert.equal((await f.ask('turn_off')).answer, 'off');

  assert.equal((await f.ask('turn_on')).answer, 'on');
  const machine = 'com.panels.home.machine';
  f.stuck.add(machine);
  const stopped = await f.ask('turn_off');
  assert(stopped.answer === 'not_finished');
  assert.deepEqual(stopped.still_running, [machine]);
  assert.deepEqual(f.snapshot(), { running: [machine], login: [] });
  f.stuck.clear();
  assert.equal((await f.ask('turn_off')).answer, 'off');
});

test.each(['linux', 'darwin'] as const)(
  '%s: a damaged home does not hide the others',
  async (system) => {
    const f = fixture(system);
    await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
    const root = await f.home(join(f.account, 'mine'), 'com.example.mine', SECOND_PORT, false);
    // The name of one of its services belongs to another installation.
    if (system === 'linux') f.file(join(f.login, 'com.example.mine.backup.service'), '[Service]\n');
    else f.running.set('com.example.mine.backup', join(f.account, 'other.plist'));
    const listed = await f.ask('list');
    assert(listed.answer === 'homes');
    assert.deepEqual(
      listed.homes.map((home) => home.root),
      [f.usual],
    );
    f.file(join(root, 'machine/data/server-link.json'), 'broken');
    assert.equal((await f.ask('turn_off')).answer, 'off');
  },
);

test('the program answers when the app folder is a link, as after an update', () => {
  const folder = mkdtempSync(join(tmpdir(), 'hc-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const app = join(folder, 'app');
  symlinkSync(dirname(import.meta.dirname), app);
  const program = join(app, 'installation/home_control_main.ts');
  const result = spawnSync(process.execPath, [program], { input: '{}', encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Home control stopped: The request must be list/);
});

// Risk: a removal that stops half way loses the work of a home that stays, or of its neighbors.
test('a removal that stops at any step leaves the home whole or goes on to the end, and touches nothing of others', async () => {
  const prepare = async (system: System) => {
    const f = fixture(system);
    const lines = new Set<string>();
    const host = {
      ...f.deps.host,
      remove_comeback: (unit: string) => (lines.delete(unit), true),
    };
    const services = (system === 'darwin' ? darwin_home_control : linux_home_control)(
      host,
      f.deps.execution,
    );
    Object.assign(f.deps, { host, services });
    f.file(
      join(
        f.account,
        system === 'linux'
          ? '.local/share/regular-staff-home'
          : 'Library/Application Support/RegularStaff',
        'unrelated',
      ),
      'kept',
    );
    const second = await f.home(
      join(f.account, 'my home'),
      'com.example.second',
      SECOND_PORT,
      true,
    );
    f.joined('https://elsewhere.example');
    const project = join(f.account, 'project');
    const skills = join(f.account, '.claude/skills');
    f.file(join(project, 'kept.txt'), 'kept');
    f.file(join(project, '.git/worktrees/other/gitdir'), join(second, 'work/.git\n'));
    f.file(join(f.account, '.pw/t_33333333-0a1b2c/x'), '');
    mkdirSync(skills, { recursive: true });
    symlinkSync(join(second, 'machine/data/skills/a'), join(skills, 'theirs'));
    for (const ticket of ['t_22222222', 't_33333333'])
      mkdirSync(join(second, 'data/files/tickets', ticket), { recursive: true });
    f.file(join(f.account, '.pw/t_22222222-0a1b2c/x'), '');
    lines.add('another line');
    const [others, before] = [f.snapshot(), files_in(f.account)];

    // One home is on another disk, with a link at the usual place. The person names the link.
    const place = system === 'darwin' ? join(f.account, 'disk/home') : f.usual;
    const root = await f.home(place, 'com.panels.home', USUAL_PORT, true);
    if (place !== f.usual) {
      mkdirSync(dirname(f.usual), { recursive: true });
      symlinkSync(place, f.usual);
    }
    const work = join(root, 'data/files/tickets/t_11111111/worktree');
    const entry = join(project, '.git/worktrees/own');
    f.file(join(work, 'work.txt'), 'only here');
    f.file(join(work, '.git'), `gitdir: ${entry}\n`);
    f.file(join(entry, 'gitdir'), join(work, '.git\n'));
    f.file(join(entry, 'HEAD'), 'ref: refs/heads/own\n');
    f.file(join(entry, 'commondir'), '../..\n');
    mkdirSync(join(root, 'data/files/tickets/t_22222222'));
    f.file(join(f.account, '.pw/t_11111111-0a1b2c/x'), '');
    f.file(join(f.account, '.local/bin/panels'), home_command_wrapper(root));
    f.file(join(f.account, '.local/bin/staff'), home_command_wrapper(root, 'staff'));
    symlinkSync(join(root, 'machine/data/skills/a'), join(skills, 'own'));
    symlinkSync(project, join(root, 'data/link-out'));
    f.file(join(root, 'app/program'), '');
    // A home that ran has them.
    f.file(join(root, 'data/update-installer.lock'), '');
    f.file(join(root, 'machine/data/updates/machine-service-trial.json.lock'), '');
    if (system === 'linux') {
      lines.add(join(f.login, 'com.panels.home.machine.service'));
      f.file(join(f.account, '.local/share/systemd/timers/stamp-com.panels.home.backup.timer'), '');
    }
    const [all, whole] = [f.snapshot(), files_in(f.account)];
    return { f, root, lines, others, before, all, whole };
  };
  /** False when the removal needed no step after this one. */
  const stops_at = async (system: System, at: number): Promise<boolean> => {
    const { f, root, lines, others, before, all, whole } = await prepare(system);
    f.crash(at);
    const first = await f.ask('remove').catch((error: Error) => error);
    f.crash(Infinity);
    const where = `${system}, step ${at}`;
    if (first instanceof Error) {
      assert.equal(first.message, 'crash', where);
      if (existsSync(root)) {
        assert.equal((await f.ask('turn_on')).answer, 'on', where);
        rmSync(join(root, 'home-removal.json'), { force: true });
        assert.deepEqual(files_in(f.account), whole, where);
        assert.deepEqual(f.snapshot(), all, where);
      } else {
        const listed = await f.ask('list');
        assert(listed.answer === 'homes');
        assert.deepEqual(listed.removals, [{ root, state: 'removing' }], where);
      }
    }
    if (first instanceof Error && !existsSync(root))
      assert.equal((await f.ask('finish_removal')).answer, 'removed', where);
    // At the end, the link is gone too.
    const done = await f.ask('remove', existsSync(f.usual) ? f.usual : root);
    assert(done.answer === 'removed', `${where}: ${JSON.stringify(done)}`);
    assert.deepEqual(
      done.left.map(({ what }) => what).filter((what) => what.startsWith(f.account)),
      [join(f.account, '.pw/t_22222222-0a1b2c')],
    );
    assert.deepEqual(readdirSync(done.folder).sort(), ['app', 'home-removal.json'], where);
    rmSync(done.folder, { recursive: true });
    assert.deepEqual(files_in(f.account), before, where);
    assert.deepEqual(f.snapshot(), others, where);
    assert.deepEqual([...lines], ['another line'], where);
    assert.equal((await f.ask('remove')).answer, 'refused');
    return first instanceof Error;
  };
  /**
   * A person puts the home back from a backup, with the same files, while its removal is stopped or
   * still runs. False when the removal needed no step after this one.
   */
  const comes_back_at = async (
    system: System,
    at: number,
    is_stopped: boolean,
  ): Promise<boolean> => {
    const { f, root, lines, whole } = await prepare(system);
    const own_line = join(f.login, 'com.panels.home.machine.service');
    let steps = 0;
    let is_back = false;
    f.each_step(() => {
      if (is_back || !existsSync(root + '.removing') || steps++ < at) return;
      if (is_stopped) f.crash(0);
      for (const [path, content] of Object.entries(whole)) put_back(path, content);
      if (system === 'linux') lines.add(own_line);
      is_back = true;
    });
    const where = `${system}, back at step ${at}, ${is_stopped ? 'stopped' : 'running'}`;
    let done = await f.ask('remove').catch((error: Error) => error);
    f.crash(Infinity);
    if (!is_back) return false;
    if (is_stopped && done instanceof Error) {
      const wrong = await f.ask('remove');
      assert(
        wrong.answer === 'refused' && /older removal/.test(wrong.reason),
        `${where}: ${JSON.stringify(wrong)}`,
      );
      done = await f.ask('finish_removal');
    }
    assert(!(done instanceof Error) && done.answer === 'removed', `${where}: ${String(done)}`);
    rmSync(done.folder, { recursive: true });
    assert.deepEqual(files_in(f.account), whole, where);
    assert.deepEqual(
      [...lines].sort(),
      ['another line', ...(system === 'linux' ? [own_line] : [])].sort(),
      where,
    );
    // What went before the home came back is not in the answer.
    const left = new Set(done.left.map(({ what }) => what));
    for (const kept of [
      '.local/bin/panels',
      '.local/bin/staff',
      '.claude/skills/own',
      '.pw/t_11111111-0a1b2c',
    ])
      assert(at > 0 || left.has(join(f.account, kept)), `${where}: ${kept} is not named`);
    assert.equal((await f.ask('finish_removal')).answer, 'refused');
    return true;
  };
  // The account owns the link even when the target contains our exact wrapper.
  {
    const { f, root } = await prepare('linux');
    const link = join(f.account, '.local/bin/panels');
    const target = join(f.account, 'my-command');
    f.file(target, home_command_wrapper(root));
    rmSync(link);
    symlinkSync(target, link);
    const done = await f.ask('remove');
    assert(done.answer === 'removed');
    assert(done.left.some(({ what }) => what === link));
    assert.equal(readlinkSync(link), target);
    assert.equal(readFileSync(target, 'utf8'), home_command_wrapper(root));
  }
  const at_each_step = async (try_at: (at: number) => Promise<boolean>, least: number) => {
    for (let reached = 0, at = 0; ; at += 8) {
      const tries = await Promise.all([...Array(8).keys()].map((step) => try_at(at + step)));
      reached += tries.filter(Boolean).length;
      if (tries.every(Boolean)) continue;
      assert(reached >= least, `${reached} steps`);
      return;
    }
  };
  for (const system of ['linux', 'darwin'] as const)
    await Promise.all([
      at_each_step((at) => stops_at(system, at), 16),
      at_each_step((at) => comes_back_at(system, at, true), 6),
      at_each_step((at) => comes_back_at(system, at, false), 6),
    ]);
}, 60_000);

// Risk: a person reads the zero of a failed check as "nothing to lose".
test('the look at the work names each check that fails, and never shows a zero for it', async () => {
  const f = fixture('linux');
  const root = await f.home(f.usual, 'com.panels.home', USUAL_PORT, true);
  const path = join(root, 'data/planner.db');
  const database = new DatabaseSync(path);
  database.exec(`CREATE TABLE tickets(stage,manager_id);
    CREATE TABLE managers(id,archived_at);
    CREATE TABLE machines(is_home,removed_at_ms);
    INSERT INTO managers VALUES ('m_old',1);
    INSERT INTO tickets VALUES ('needs_brief','m_a'),('done','m_a'),('needs_brief','m_old');
    INSERT INTO machines VALUES (1,NULL),(0,NULL),(0,5);`);
  database.close();
  const folder = join(root, 'data/files/tickets/t_own/worktree');
  f.file(join(folder, 'notes.txt'), 'only here');
  f.file(join(root, 'workspaces/w1/draft.txt'), 'only here');
  const before = files_in(f.account);
  const counts = async () => {
    const answer = await f.ask('look_at_work');
    assert(answer.answer === 'work');
    assert.deepEqual(new Set(f.reported.splice(0)), new Set(answer.parts));
    return Object.fromEntries(
      answer.parts.map((part) => [part.what, 'count' in part ? part.count : 'failed']),
    );
  };
  // Files beside a checkout count too, and Git fails on this one.
  f.file(join(root, 'workspaces/w2/repository/.git'), 'broken');
  f.file(join(root, 'workspaces/w2/beside.txt'), 'only here');
  Object.assign(before, files_in(f.account));
  const good = { open_tickets: 1, other_machines: 1, running_agents: 0, folders: 4 };
  assert.deepEqual(await counts(), good);
  assert.deepEqual(files_in(f.account), before);

  const record = join(root, `machine/data/run/worker-processes/${'a'.repeat(32)}.json`);
  f.file(record, 'broken');
  assert.deepEqual(await counts(), { ...good, running_agents: 'failed' });
  rmSync(record);
  for (const unread of [join(root, 'data/files/tickets'), join(root, 'workspaces')]) {
    chmodSync(unread, 0);
    const found = await counts();
    chmodSync(unread, 0o700);
    assert.deepEqual(found, { ...good, folders: 'failed' });
  }
  f.file(path, 'broken');
  assert.deepEqual(await counts(), { ...good, open_tickets: 'failed', other_machines: 'failed' });
});
