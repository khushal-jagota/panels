import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onTestFinished, test } from 'vitest';
import { executor_link_socket_path } from '../core/http/executor_link.ts';
import { ReleaseCommandTimedOut } from '../environments/release/process.ts';
import { with_installer_lock } from '../environments/write_admission.ts';
import { mac_installation_paths, plist } from '../executor/machine/platform.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import type { HomeInstallHost } from './contracts.ts';
import { create_darwin_home_service, darwin_home_control } from './darwin.ts';
import { control_home } from './home_control.ts';
import type { HomeControlDependencies, HomeControlRequest } from './home_control.ts';
import { create_linux_home_service, linux_home_control } from './linux.ts';
import {
  home_update_unit,
  joined_machine_job,
  joined_machine_unit,
  unit_command,
} from './service_definition.ts';

type System = 'linux' | 'darwin';
const NOW = Date.parse('2026-12-25T12:00:00Z');
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });

/** The state that launchd or systemd keeps, changed only by the commands of the real code. */
function fixture(system: System) {
  const account = realpathSync(mkdtempSync(join(tmpdir(), 'hc-')));
  onTestFinished(() => rmSync(account, { recursive: true, force: true }));
  const login = join(
    account,
    system === 'darwin' ? 'Library/LaunchAgents' : '.config/systemd/user',
  );
  mkdirSync(login, { recursive: true });
  /** Each running job or unit, with the path that the system read it from. */
  const running = new Map<string, string>();
  const enabled = new Set<string>();
  const linked = new Map<string, string>();
  const changes: string[] = [];
  /** Services that do not end in the time of a stop. */
  const stuck = new Set<string>();
  /** The jobs that the switch in Login Items started again. */
  const by_switch = new Set<string>();
  let crash_at = Infinity;
  /** The number of commands that launchd or systemd still answers. */
  let answers_left = Infinity;
  const label_of = (path: string) =>
    /<key>Label<\/key>\s*<string>([^<]+)/.exec(readFileSync(path, 'utf8'))![1]!;
  const changed = (argv: readonly string[]) => {
    if (changes.length >= crash_at) throw new Error('crash');
    changes.push(argv.join(' '));
  };
  const launchctl = (argv: readonly string[]) => {
    const label = basename(argv[2]!);
    if (argv[1] === 'print') {
      const path = running.get(label);
      if (path === undefined) return { code: 113, stdout: '', stderr: 'Could not find service' };
      const folder = /WorkingDirectory<\/key>\s*<string>([^<]+)/.exec(
        existsSync(path) ? readFileSync(path, 'utf8') : '',
      )?.[1];
      return ok(
        `path = ${by_switch.has(label) ? '(submitted by smd.87)' : path}\n${folder ? `working directory = ${folder}\n` : ''}`,
      );
    }
    changed(argv);
    if (argv[1] === 'bootout' && stuck.has(label)) throw new ReleaseCommandTimedOut('stop');
    if (argv[1] === 'bootout') running.delete(label);
    else running.set(label_of(argv[3]!), argv[3]!);
    return ok();
  };
  const systemctl = (argv: readonly string[]) => {
    const [verb] = argv.slice(2),
      name = argv.at(-1)!;
    if (verb === 'show') {
      const path = linked.get(argv[3]!) ?? join(login, argv[3]!);
      return ok(existsSync(path) ? path : '');
    }
    if (verb === 'is-enabled') return ok(enabled.has(name) ? 'enabled' : 'disabled');
    if (verb === 'is-active') return ok(running.has(name) ? 'active' : 'inactive');
    if (verb === 'show-environment') return ok();
    changed(argv);
    if (verb === 'enable') enabled.add(name);
    else if (verb === 'start') running.set(name, join(login, name));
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
      if (answers_left-- > 0) return (system === 'darwin' ? launchctl : systemctl)(argv);
      if (!allow_nonzero) throw new Error('release command failed');
      return system === 'darwin'
        ? { code: 112, stdout: '', stderr: 'Could not find domain for user gui: 501' }
        : { code: 1, stdout: '', stderr: 'Failed to connect to bus: No such file or directory' };
    },
  };
  const execution = {
    child_processes: new ChildProcesses(),
    signal: new AbortController().signal,
    deadline: null,
  };
  const usual = join(
    account,
    system === 'darwin' ? 'Library/Application Support/PanelsHome' : '.local/share/panels-home',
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
      isolated_providers: true,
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
  function joined(server_url: string): string {
    const paths = mac_installation_paths(account);
    const state =
      system === 'darwin'
        ? paths.state
        : join(account, '.local/share/panels/executor-typescript/data');
    file(
      join(state, 'server-link.json'),
      JSON.stringify({ server_id: 's', highest_move_number: 1, server_url }),
    );
    const label = system === 'darwin' ? paths.job : 'panels-executor-typescript.service';
    const path = system === 'darwin' ? paths.plist : join(login, label);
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
  const agents: string[] = [];
  const deps: HomeControlDependencies = {
    host,
    execution,
    services: (system === 'darwin' ? darwin_home_control : linux_home_control)(host, execution),
    stop_agents: async () => agents,
    answers: async () => true,
    now_ms: () => NOW,
  };
  return {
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
    deps,
    file,
    home,
    joined,
    snapshot,
    crash: (at: number) => {
      crash_at = changes.length + at;
    },
    answers_only: (commands: number) => {
      answers_left = commands;
    },
    ask: (command: HomeControlRequest['command'], root = usual) =>
      control_home(command === 'list' ? { command } : { command, root }, deps),
  };
}
const attempt = (state: string, seconds_ago: number, steps = {}) =>
  JSON.stringify({
    attempt_id: 'u1',
    state,
    steps,
    updated_at: new Date(NOW - seconds_ago * 1000).toISOString(),
  });

for (const system of ['linux', 'darwin'] as const) {
  test(`${system}: off and on leave a second home and a joined machine whole, and go on after a crash at any step`, async () => {
    const f = fixture(system);
    await f.home(join(f.account, 'my home'), 'com.example.second', 45001, true);
    f.joined('https://elsewhere.example');
    const others = f.snapshot();
    await f.home(f.usual, 'com.panels.home', 45000, true);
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
      let steps = 0;
      for (; ; steps++) {
        f.crash(steps);
        const done = await f.ask(command).catch((error: Error) => error);
        f.crash(Infinity);
        if (!(done instanceof Error)) break;
        assert.equal(done.message, 'crash');
        assert.equal((await f.ask(command)).answer, answer);
        assert.deepEqual(f.snapshot(), end);
        await f.ask(command === 'turn_off' ? 'turn_on' : 'turn_off');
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
          ['http://127.0.0.1:45000', answer, true],
          ['http://127.0.0.1:45001', 'on', false],
        ],
      );
    }
  });

  test(`${system}: a home that moved back stops the machine code that works for it, wherever it is`, async () => {
    const f = fixture(system);
    await f.home(f.usual, 'com.panels.home', 45000, true, true);
    const back = await f.home(f.usual + '-2', 'com.panels.home-2', 45002, false);
    const address = executor_link_socket_path(join(back, 'data/planner.db'));
    const joined = f.joined(address);
    const all = f.snapshot();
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
  });
}

test.each(['linux', 'darwin'] as const)(
  '%s: a system that does not answer, at any point, never makes a home off or on',
  async (system) => {
    const f = fixture(system);
    await f.home(f.usual, 'com.panels.home', 45000, true);
    for (const [command, back, end] of [
      ['turn_off', 'turn_on', 'off'],
      ['turn_on', 'turn_off', 'on'],
    ] as const) {
      if (command === 'turn_on') await f.ask('turn_off');
      const before = f.snapshot();
      const seen: string[] = [];
      for (let commands = 0; ; commands++) {
        f.answers_only(commands);
        const answer = await f.ask(command);
        f.answers_only(Infinity);
        seen.push(answer.answer);
        if (answer.answer === end) break;
        assert(answer.answer === 'refused' || answer.answer === 'not_finished');
        assert.match(answer.reason, /does not answer\. Log in to this computer again/);
        if (answer.answer === 'refused') assert.deepEqual(f.snapshot(), before);
        assert.equal((await f.ask(command)).answer, end);
        await f.ask(back);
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
  await f.home(f.usual, 'com.panels.home', 45000, true);
  const chosen = await f.home(join(f.account, 'mine'), 'com.example.mine', 45001, false);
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

  const update = join(data, 'update-attempt.json');
  f.file(update, attempt('preparing', 600));
  await refused(/An update of Regular Staff runs\. Try again/);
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
  };
  const host = { ...f.deps.host, remove_comeback };
  Object.assign(f.deps, { host, services: linux_home_control(host, f.deps.execution) });
  const line_of = (name: string) => join(f.login, name);
  await f.home(join(f.account, 'mine'), 'com.example.mine', 45001, true);
  await f.home(f.usual, 'com.panels.home', 45000, true);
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
  await f.home(f.usual, 'com.panels.home', 45000, true);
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
    await f.home(f.usual, 'com.panels.home', 45000, true);
    const root = await f.home(join(f.account, 'mine'), 'com.example.mine', 45001, false);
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
