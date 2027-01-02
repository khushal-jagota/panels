import { is_setting } from '../../core/setting_names.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { closeSync, existsSync, openSync } from 'node:fs';
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { pathToFileURL } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { claude_saved_paths } from '../../drivers/claude/saved_paths.ts';
import { KEYCHAIN_LOGINS } from '../../executor/machine/runtime/moved_paths.ts';
import { INSTALLED_NAMES } from '../names.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../lifecycle/configuration.ts';
import { ChildProcesses, OneShotChildren } from '../../lifecycle/owned_processes.ts';
import { DarwinWorkerProcesses } from '../../platform_runtime/darwin/worker_processes.ts';
import { LinuxWorkerProcesses } from '../../platform_runtime/linux/worker_processes.ts';
import type { WorkerProcess } from '../../worker_supervision/contracts.ts';
import { record_native_processes } from './native_process_births.ts';
import { check_home_port } from '../home.ts';
import {
  PREVIOUS_RELEASE_REPOSITORY,
  RELEASE_REPOSITORY,
} from '../../environments/release/source.ts';
import { run_release_command } from '../../environments/release/process.ts';
import type { ReleaseExecution } from '../../environments/release/contracts.ts';
import { shell_quote } from '../../conversation/worker_unit/logic.ts';
import { accepted_lease } from '../../environments/linux_executor/logic/lease.ts';
import { earlier_executor_link_socket_path } from '../../core/http/executor_link.ts';
import { credential_path, write_credential } from '../../executor/credential_file.ts';
import { mac_installation_paths } from '../../executor/machine/platform.ts';
import {
  give_test_signature,
  installed_mac_launcher,
} from '../../environments/release/testing/installed_mac_launcher.ts';
import { MACHINE_WORKER_APP_ENV } from '../../executor/machine/configuration.ts';
import { update_inside_the_app } from '../../environments/release/testing/update_before.ts';
import { digest_machine_build } from '../../environments/release/machine_identity.ts';
import { finish_home_setup } from '../../environments/release/testing/finish_home_setup.ts';
import {
  check_work_ended,
  home_move_ends,
  joined_computer_works,
  let_work_end,
  manager_works,
  watch_update,
} from '../../environments/release/testing/work_during_move.ts';
import { flock } from '../../core/locks/flock.ts';
import { qualify_installed_upgrade } from '../../environments/release/testing/installed_upgrade.ts';
import {
  DEFAULT_BACKEND_PEER_REPLY,
  write_default_backend_peer,
} from '../../tools/smoke/codex_peer.ts';
import { smoke_file_turn } from '../../tools/smoke/steps.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'This proof requires a disposable hosted runner');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const system = process.platform;
assert.ok(
  (system === 'linux' && process.arch === 'x64') ||
    (system === 'darwin' && process.arch === 'arm64'),
);
const base = process.env.FIRST_INSTALL_ROOT!;
assert.ok(base && base.startsWith(process.env.RUNNER_TEMP!));
const evidence = join(base, 'evidence');
await mkdir(evidence, { recursive: true });
const source = process.env.GITHUB_WORKSPACE!;
const qualifying = process.env.QUALIFY_PREVIOUS_RELEASE === '1';
const revision = qualifying
  ? (await readFile(join(base, 'predecessor.sha'), 'utf8')).trim()
  : process.env.GITHUB_SHA!;
const bootstrap = qualifying
  ? join(base, 'predecessor-install.py')
  : join(source, 'scripts/regular_staff_install.py');
// A replay joins through the previous installer, even after the defaults change.
import { open_app } from '../../environments/release/testing/app_window.ts';
import { helper_in_the_move } from './helper_in_the_move.ts';
const script = await readFile(bootstrap, 'utf8');
const table = /^INSTALLED_NAMES: .* = (\{\n[^]*?\n\})$/m.exec(script);
const names = table ? JSON.parse(table[1]!) : null;
const home = homedir();
/** A home that a person put into a folder of their choice, with a joined computer in the same account. */
const chosen = qualifying && process.env.FIRST_INSTALL_LAYOUT === 'chosen';
/** The home gives no answer at its new place, in the move that a real Update starts. */
const update_hangs = process.env.FIRST_INSTALL_LAYOUT === 'hang';
const root = chosen
  ? join(home, 'Deployments/Panels/current')
  : qualifying
    ? join(
        home,
        system === 'linux'
          ? (names?.linux_home_folder.newest ?? '.local/share/panels-home')
          : (names?.mac_home_folder.newest ?? 'Library/Application Support/PanelsHome'),
      )
    : join(
        home,
        system === 'linux'
          ? '.local/share/regular-staff-home'
          : 'Library/Application Support/RegularStaff',
      );
const service = chosen
  ? 'panels-live'
  : qualifying
    ? (names?.home_service.newest ?? 'com.panels.home')
    : 'com.regularstaff.home';
const server_build = join(base, 'build/server');
const machine_build = join(base, 'build/machine');
const archive = join(server_build, 'panels-app.tar.gz');
const machine_archive = join(
  machine_build,
  system === 'linux' ? 'panels-linux-executor.tar.gz' : 'panels-mac-runtime.tar.gz',
);
const machine_receipt = join(
  machine_build,
  system === 'linux' ? 'linux-executor-publication.json' : 'mac-runtime-publication.json',
);
const receipt_path = join(base, 'server-receipt.json');
const build = JSON.parse(
  await readFile(
    join(server_build, system === 'linux' ? 'linux-publication-build.json' : 'mac-home-build.json'),
    'utf8',
  ),
);
await writeFile(
  receipt_path,
  JSON.stringify(
    system === 'linux'
      ? {
          manifest: build.manifest,
          archive_sha256: build.archive.sha256,
          archive_size: build.archive.size,
        }
      : build,
  ),
);
const environment: NodeJS.ProcessEnv = { ...process.env, HOME: home, PLAN_TEST_MODE: '0' };
for (const key of Object.keys(environment))
  if (is_setting(key) || key === 'GH_TOKEN' || key === 'GITHUB_TOKEN') delete environment[key];
if (qualifying) {
  // The public predecessor compares its entry URL with argv literally.
  const temporary = join(base, 'tmp');
  await mkdir(temporary, { recursive: true, mode: 0o700 });
  environment.TMPDIR = await realpath(temporary);
}
const no_node_bin = join(base, 'host-without-node');
await mkdir(no_node_bin);
const linked = new Set<string>();
for (const directory of (environment.PATH ?? '').split(':').filter(Boolean)) {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) continue;
    throw error;
  }
  for (const name of names) {
    if (name === 'node' || (!qualifying && name === 'gh') || linked.has(name)) continue;
    await symlink(join(directory, name), join(no_node_bin, name));
    linked.add(name);
  }
}
const no_node_environment = { ...environment, PATH: no_node_bin };
const incompatible_bin = join(base, 'host-with-incompatible-node');
await mkdir(incompatible_bin);
const host_node_used = join(evidence, 'unexpected-host-node');
await writeFile(
  join(incompatible_bin, 'node'),
  '#!/bin/sh\nprintf "host Node was invoked\\n" >> ' + shell_quote(host_node_used) + '\nexit 91\n',
  { mode: 0o700 },
);
const incompatible_environment = {
  ...environment,
  PATH: incompatible_bin + ':' + no_node_bin,
};
const owner = new ChildProcesses();
const commands = new OneShotChildren(owner);
const primitives =
  system === 'darwin'
    ? new DarwinWorkerProcesses({ children: commands })
    : new LinuxWorkerProcesses();
const execution: ReleaseExecution = {
  child_processes: owner,
  signal: AbortSignal.timeout((qualifying ? 165 : 12) * 60_000),
  deadline: performance.now() / 1000 + (qualifying ? 165 : 12) * 60,
};
const phases: Record<string, number> = {};
const report: Record<string, unknown> = {
  revision,
  system,
  architecture: process.arch,
  node: process.version,
  boundary:
    'Real sealed candidate archives, the Python bootstrap, native service managers, first machine local socket, and second machine credential enrollment on the same clean runner account.',
  exclusions:
    'No provider login, physical sleep or macOS permission consent. The installed qualification uses a local release feed.',
  ...(system === 'darwin'
    ? { launcher_signature: qualifying ? process.env.MAC_LAUNCHER_QUALIFICATION : 'ad-hoc' }
    : {}),
  phases_seconds: phases,
};
const run = async (
  name: string,
  argv: string[],
  env = environment,
  scope = execution,
  record = true,
) => {
  const started = performance.now();
  const result = await run_release_command(
    argv,
    { timeout_seconds: 240, environment: env, allow_nonzero: true },
    scope,
  );
  phases[name] = (performance.now() - started) / 1000;
  if (record) await writeFile(join(evidence, name + '.log'), result.stdout + result.stderr);
  assert.equal(result.code, 0, `${name}: ${result.stderr || result.stdout}`);
  return result.stdout;
};
const port_server = createServer();
await new Promise<void>((resolve, reject) => {
  port_server.once('error', reject);
  port_server.listen(0, '127.0.0.1', resolve);
});
const address = port_server.address();
assert.ok(address && typeof address !== 'string');
const port = address.port;
await new Promise<void>((resolve, reject) =>
  port_server.close((error) => (error ? reject(error) : resolve())),
);
// An old release has only this path, and the newest one still has it.
const socket = earlier_executor_link_socket_path(join(root, 'data/planner.db'));
const mac = mac_installation_paths(
  home,
  qualifying
    ? join(
        home,
        names?.mac_joined_machine_data_folder.newest ??
          'Library/Application Support/Panels/executor-typescript',
      )
    : undefined,
);
const linux_join_root = join(
  home,
  '.local/share',
  qualifying
    ? chosen
      ? 'panels/executor-typescript'
      : (names?.linux_joined_machine_folder.newest ?? 'panels/executor-typescript')
    : 'regular-staff-machine',
);
const joined_state = system === 'linux' ? join(linux_join_root, 'data') : mac.state;
const first_state = join(root, 'machine/data');
const home_jobs = [
  service,
  service + '.machine',
  service + '.backup',
  service + '.maintenance',
  service + '.stall-watchdog',
];
const linux_jobs = [
  service + '.machine.service',
  ...['backup', 'maintenance', 'stall-watchdog'].flatMap((suffix) => [
    service + '.' + suffix + '.timer',
    service + '.' + suffix + '.service',
  ]),
  service + '.service',
];
const joined_job =
  system === 'linux'
    ? qualifying && !chosen
      ? (names?.linux_joined_machine_service.newest ?? 'panels-executor-typescript.service')
      : chosen
        ? 'panels-executor-typescript.service'
        : 'regular-staff-machine.service'
    : mac.job;
const newest_folder =
  system === 'linux' ? INSTALLED_NAMES.linux_home_folder : INSTALLED_NAMES.mac_home_folder;
/** A home from an earlier release moves by itself after its update. */
let moved = false;
/** A build of staging that the person got by Update in the app, before the release that moves. */
const through = process.env.UPDATE_THROUGH_RUN
  ? (await readFile(join(base, 'via.sha'), 'utf8')).trim()
  : null;
const home_job_now = (job: string) =>
  moved ? job.replace(service, () => INSTALLED_NAMES.home_service.newest) : job;
const start_file = (job: string) =>
  join(
    home,
    system === 'linux' ? '.config/systemd/user' : 'Library/LaunchAgents',
    system === 'linux' ? job : job + '.plist',
  );
const newest_joined_job =
  system === 'linux'
    ? INSTALLED_NAMES.linux_joined_machine_service.newest
    : INSTALLED_NAMES.mac_joined_machine_job.newest;
/** An update moves a joined machine to its newest names, and a rollback moves it back. */
const joined_job_now = () =>
  existsSync(start_file(newest_joined_job)) ? newest_joined_job : joined_job;
const mac_now = () => mac_installation_paths(home, joined_state);
const persistent_jobs = new Set(
  system === 'linux'
    ? [service + '.service', service + '.machine.service', joined_job]
    : [service, service + '.machine', joined_job],
);
const domain = `gui/${process.getuid!()}`;
let install_attempted = false;
let join_attempted = false;
let failed: unknown;
async function absent(path: string) {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new Error('The clean-runner destination already exists: ' + path);
}
const births = new Map<string, WorkerProcess>();
async function capture_processes(roots: Iterable<number>, required: ReadonlySet<number>) {
  try {
    record_native_processes(
      births,
      await primitives.snapshot(performance.now() / 1000 + 10),
      roots,
      required,
    );
  } catch (error) {
    report.process_capture_error = String(error);
    throw error;
  }
}
async function check_comeback_lines() {
  const crontab = await run('comeback-crontab', ['crontab', '-l']);
  for (const job of [home_job_now(service + '.machine.service'), joined_job_now()])
    assert.ok(crontab.includes(`/${job}\n`), `The crontab has no comeback line for ${job}`);
  if (joined_job_now() !== joined_job) assert.ok(!crontab.includes(`/${joined_job}\n`));
}
/** The manager is this throwaway computer's own. The proof itself does not run under it. */
async function survive_manager_end() {
  const manager = `user@${process.getuid!()}.service`;
  const pids = async () =>
    Promise.all(
      [manager, ...persistent_jobs].map(async (job) => {
        const scope = job === manager ? [] : ['--user'];
        const { stdout } = await run_release_command(
          ['systemctl', ...scope, 'show', job, '--property=MainPID', '--value'],
          { environment, timeout_seconds: 10, allow_nonzero: true },
          execution,
        );
        return Number(stdout);
      }),
    );
  await check_comeback_lines();
  await run('protection', [
    'sudo',
    'sh',
    join(source, 'scripts/regular_staff_keep_running.sh'),
    userInfo().username,
  ]);
  const before = await pids();
  process.kill(before[0]!, 'SIGTERM');
  await delay(3_000);
  assert.deepEqual(await pids(), before, 'A plain kill of the manager ended a service');
  const killed = performance.now();
  process.kill(before[0]!, 'SIGKILL');
  for (;;) {
    await delay(1_000);
    const seconds = (performance.now() - killed) / 1000;
    const answers = await fetch(`http://127.0.0.1:${port}/api/health?expected_sha=${revision}`, {
      signal: AbortSignal.timeout(2_000),
    }).then(
      ({ ok }) => ok,
      () => false,
    );
    const now = await pids();
    if (answers && now.every((pid, index) => pid > 0 && pid !== before[index])) {
      report.manager_end = { plain_kill: 'nothing ended', forced_kill_back_after: seconds };
      return;
    }
    assert.ok(seconds < 100, `The home did not come back: ${JSON.stringify({ before, now })}`);
  }
}
const new_place = join(home, newest_folder.newest);
const url = `http://127.0.0.1:${port}`;
const place = { base, url };
const node = () => join(new_place, 'app/node/bin/node');
async function home_answers(until = performance.now() + 120_000) {
  const health = `${url}/api/health?expected_sha=${process.env.GITHUB_SHA}`;
  while (!(await fetch(health).catch(() => null))?.ok) {
    assert.ok(performance.now() < until, 'The home does not answer');
    await delay(500);
  }
}
async function check_place(moves: boolean, ticket_folder: string) {
  if (moves) assert.equal(await realpath(root), await realpath(new_place));
  else {
    await absent(new_place);
    await directory_identity(root);
  }
  for (const job of system === 'linux' ? linux_jobs : home_jobs) {
    const newest = job.replace(service, () => INSTALLED_NAMES.home_service.newest);
    assert.equal(existsSync(start_file(job)), !moves, job);
    assert.equal(existsSync(start_file(newest)), moves, newest);
  }
  const response = await fetch(`${url}/api/health?expected_sha=${process.env.GITHUB_SHA}`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.ok(response.ok, `The home answers HTTP ${response.status}`);
  if (ticket_folder) assert.ok(existsSync(join(root, ticket_folder)), 'The files of a Ticket');
  await check_logins({
    // The folder says it. The version before this one renamed the job already.
    joined: existsSync(join(home, INSTALLED_NAMES.mac_joined_machine_data_folder.newest))
      ? 'new'
      : 'old',
    home: moves ? 'new' : 'old',
  });
  if (system === 'linux') await check_comeback_lines();
}
let page_states: Awaited<ReturnType<typeof watch_update>> = [];
let update_work: Awaited<ReturnType<typeof manager_works>> | undefined;
let hanging: Promise<void> | undefined;
let update_move_ended = false;
/** The person pressed Update, and the home takes its newest names before that update ends. */
async function home_moves_in_its_update() {
  if (update_move_ended) return;
  const { result, text } = await home_move_ends(new_place, update_hangs ? 16 : 8, async () =>
    assert.equal(await update_work!.starts(), 1, 'The agent began again before the home moved'),
  );
  report.home_move = text;
  await writeFile(join(evidence, 'update-page.json'), JSON.stringify(page_states, null, 2));
  assert.equal(result, update_hangs ? 'went back' : 'moved', text);
  await hanging;
  update_move_ended = true;
  moved = !update_hangs;
  await home_answers();
  await check_place(moved, '');
  await check_mac_jobs('update');
  await goes_on('update', [update_work!]);
  await update_app?.finds_the_home();
  await update_app?.close();
  if (update_app) {
    // The person quits the app and opens it again.
    const again = await open_app({ base, evidence, url, name: 'opened-again' });
    await again.finds_the_home();
    await again.close();
    update_app = null;
  }
  await let_work_end(place, update_work!);
  await check_work_ended(place, update_work!, 2);
  const begun = Date.parse(text.split(' ')[0]!);
  const ended = Date.parse(text.trim().split('\n').at(-1)!.split(' ')[0]!);
  report.home_move_seconds = (ended - begun) / 1000;
  // From the press to the end of the move, a person sees one update.
  const wrong = page_states.filter(
    ({ at, cover, card }) =>
      Date.parse(at) < ended &&
      (cover === 'done' || card === 'done' || (cover === null && card === 'unreachable')),
  );
  assert.deepEqual(wrong, [], 'The page did not show one update until the end of the move');
}
async function restart_home() {
  const job = home_job_now(service);
  await run(
    'restart-home',
    system === 'linux'
      ? ['systemctl', '--user', 'restart', job + '.service']
      : ['/bin/launchctl', 'kickstart', '-k', `${domain}/${job}`],
  );
}
/** The first start of a new version, and then the end of its installer. */
async function update_ends_again() {
  await rm(new_place + '.move', { recursive: true, force: true });
  const data = join(root, 'data');
  const attempt = JSON.parse(await readFile(join(data, 'update-attempt.json'), 'utf8'));
  assert.equal(attempt.state, 'done');
  const save = async (state: string) => {
    const file = join(data, 'update-attempt.json');
    await writeFile(file + '.proof', JSON.stringify({ ...attempt, state }), { mode: 0o600 });
    await rename(file + '.proof', file);
  };
  const lock = openSync(join(data, 'update-installer.lock'), 'a+');
  try {
    assert.equal(flock(lock, 'try-exclusive'), 0, 'An installer still works');
    await writeFile(join(data, 'update-barrier.json'), attempt.attempt_id, { mode: 0o600 });
    await save('installing');
    await restart_home();
    await home_answers();
    await save('done');
    await rm(join(data, 'update-barrier.json'));
  } finally {
    closeSync(lock);
  }
}
async function main_pid(job: string): Promise<number> {
  const answer = await run_release_command(
    system === 'linux'
      ? ['systemctl', '--user', 'show', job + '.service', '--property=MainPID', '--value']
      : ['/bin/launchctl', 'print', `${domain}/${job}`],
    { environment, timeout_seconds: 10, allow_nonzero: true },
    execution,
  );
  return Number(
    system === 'linux' ? answer.stdout.trim() : (answer.stdout.match(/\bpid = (\d+)/)?.[1] ?? 0),
  );
}
const move_report = () => readFile(join(new_place + '.move', 'report.txt'), 'utf8').catch(() => '');
/** The programs of the home stand still at the new place, so it gives no answer there. */
async function home_hangs(minutes = 8) {
  const until = performance.now() + minutes * 60_000;
  let stopped = 0;
  while (stopped === 0 || performance.now() < stopped + 5_000) {
    assert.ok(performance.now() < until, 'The home did not start at its new place');
    const first = await main_pid(INSTALLED_NAMES.home_service.newest);
    if (first > 0) {
      stopped ||= performance.now();
      const { stdout } = await run_release_command(
        ['ps', '-axo', 'pid=,ppid='],
        { environment, timeout_seconds: 10 },
        execution,
      );
      const processes = stdout
        .trim()
        .split('\n')
        .map((line) => line.trim().split(/\s+/).map(Number));
      const tree = new Set([first]);
      for (let size = 0; size !== tree.size;) {
        size = tree.size;
        for (const [pid, parent] of processes) if (tree.has(parent!)) tree.add(pid!);
      }
      for (const pid of tree)
        try {
          process.kill(pid, 'SIGSTOP');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
    }
    await delay(50);
  }
}
type Work = Awaited<ReturnType<typeof manager_works>>;
/** The agent goes on soon after the home answers, and does not wait until the hold ends. */
async function goes_on(what: string, works: readonly Work[]) {
  const started = performance.now();
  for (const work of works)
    while ((await work.starts()) < 2) {
      assert.ok(performance.now() - started < 120_000, `The agent does not go on: ${work.name}`);
      await delay(250);
    }
  report['agents_go_on_seconds_' + what] = (performance.now() - started) / 1000;
}
const OURS = /^com\.(panels|regularstaff)\./;
/** The jobs of launchd that are ours, with their process, and the files that a login starts. */
async function mac_jobs() {
  const { stdout } = await run_release_command(
    ['/bin/launchctl', 'print', domain],
    { environment, timeout_seconds: 30 },
    execution,
  );
  const services = /\n\tservices = \{\n([^]*?)\n\t\}/.exec(stdout)?.[1];
  assert.ok(services, 'launchd shows its services');
  const jobs = services
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((words) => OURS.test(words.at(-1)!))
    .map((words) => ({ label: words.at(-1)!, pid: Number(words[0]) || 0 }));
  const at_login = (await readdir(join(home, 'Library/LaunchAgents')))
    .filter((name) => OURS.test(name))
    .sort();
  return { jobs, at_login };
}
/** On a Mac: one job of the move at the most, the login items of this place, and no job of the other. */
async function check_mac_jobs(step: string) {
  if (system !== 'darwin') return;
  // The trial of a joined machine can still settle.
  for (const until = performance.now() + 60_000; ; await delay(2_000))
    try {
      return await check_mac_jobs_now(step);
    } catch (error) {
      if (performance.now() > until) throw error;
    }
}
async function check_mac_jobs_now(step: string) {
  const seen = await mac_jobs();
  report['mac_jobs_' + step] = seen;
  const labels = seen.jobs.map(({ label }) => label);
  assert.equal(new Set(labels).size, labels.length, step);
  assert.equal(labels.filter((label) => label.includes('home-move')).length, 1, step);
  const [here, away] = moved
    ? [INSTALLED_NAMES.home_service.newest, service]
    : [service, INSTALLED_NAMES.home_service.newest];
  const of = (name: string) => (label: string) =>
    label === name || (label.startsWith(name + '.') && !label.includes('.home-move'));
  assert.deepEqual(labels.filter(of(away)), [], step + ': a job of the other place');
  assert.deepEqual(
    seen.at_login.filter((name) => of(away)(name.replace(/\.plist$/, ''))),
    [],
    step,
  );
  assert.ok(
    !seen.at_login.some((name) => name.includes('home-move')),
    step + ': it moves at login',
  );
  for (const label of [here, here + '.machine', joined_job_now()]) {
    assert.ok(seen.at_login.includes(label + '.plist'), `${step}: no login item for ${label}`);
    assert.ok(seen.jobs.find((job) => job.label === label)?.pid, `${step}: ${label} does not run`);
  }
}
/**
 * What launchd does with our jobs at a logout and at the next login: all go, and each file in
 * LaunchAgents starts. The session of the person stays, so it is no real logout.
 */
async function jobs_end_and_login_starts_them(step: string, ticket_folder: string) {
  if (system !== 'darwin') return;
  const before = await move_report();
  for (const { label } of (await mac_jobs()).jobs)
    await run_release_command(
      ['/bin/launchctl', 'bootout', `${domain}/${label}`],
      { environment, timeout_seconds: 90, allow_nonzero: true },
      execution,
    );
  const until = performance.now() + 120_000;
  while ((await mac_jobs()).jobs.length > 0) {
    assert.ok(performance.now() < until, 'Our jobs do not end');
    await delay(500);
  }
  for (const name of (await mac_jobs()).at_login)
    await run('login-' + step + '-' + name, [
      '/bin/launchctl',
      'bootstrap',
      domain,
      await realpath(join(home, 'Library/LaunchAgents', name)),
    ]);
  await home_answers();
  await check_place(moved, ticket_folder);
  assert.equal(await move_report(), before, 'Something moved at the login');
  const seen = await mac_jobs();
  report['mac_jobs_login_' + step] = seen;
  assert.ok(!seen.jobs.some(({ label }) => label.includes('home-move')));
  for (const name of [home_job_now(service), home_job_now(service + '.machine'), joined_job_now()])
    assert.ok(seen.jobs.find(({ label }) => label === name)?.pid, `${step}: ${name} does not run`);
}
/** The way back by command, with agents at work and the window of the app open. */
async function person_goes_back(name: string, machine_id: string, ticket_folder: string) {
  await renew_home_login();
  const workspace = join(base, 'workspace-back-' + name);
  await mkdir(workspace, { mode: 0o700 });
  const works = [
    await manager_works(place, 'back-' + name + '-home'),
    await joined_computer_works(place, 'back-' + name + '-joined', machine_id, workspace),
  ];
  const app = app_opens ? await open_app({ base, evidence, url, name: 'back-' + name }) : null;
  await app?.finds_the_home();
  await run('home-way-back-' + name, [
    node(),
    join(new_place, 'app/server/installation/move_home.ts'),
    new_place,
    '--back',
  ]);
  report['home_way_back_' + name] = await move_report();
  moved = false;
  await home_answers();
  await goes_on('back_' + name, works);
  for (const work of works) {
    await let_work_end(place, work);
    await check_work_ended(place, work, 2);
  }
  await app?.finds_the_home();
  await app?.close();
  await check_place(false, ticket_folder);
  await check_mac_jobs('back_' + name);
}
const app_opens = process.env.APP_WINDOW === '1';
let update_app = null as Awaited<ReturnType<typeof open_app>> | null;
const OTHER_COMPUTER = 'other-computer.service';
let other_joined = false;
/**
 * Machine code with its own folder and an address that the home does not know as its own. A move
 * leaves it alone, as machine code on another computer.
 */
async function other_computer_joins(): Promise<string> {
  const folder = join(base, 'other-computer');
  const address = join(folder, 'home/link/s.sock');
  const data = join(folder, 'data');
  await mkdir(folder, { mode: 0o700 });
  // The old folder of the home, or the link there, always leads to it.
  await symlink(join(root, 'data'), join(folder, 'home'));
  const panels = join(root, 'app/bin/panels');
  const cli = {
    ...environment,
    PLAN_SERVER_URL: url,
    PLAN_DB_PATH: join(root, 'data/planner.db'),
    PLAN_CONFIG_PATH: join(root, 'data/config.yaml'),
  };
  const output = await run(
    'issue-other-computer',
    [panels, 'machine', 'join-command', 'Other computer', '--home', socket],
    cli,
    execution,
    false,
  );
  const credential = output.split('\n').find((line) => /^[A-Za-z0-9_-]{43}$/.test(line));
  assert.ok(credential, 'The other computer needs a private credential');
  await write_credential(credential_path(data), credential);
  const { machines } = JSON.parse(
    await run('machines-with-other', [panels, 'machine', 'list', '--json'], cli),
  );
  const { machine_id } = machines.find(({ name }: { name: string }) => name === 'Other computer');
  const joined = await readFile(start_file(joined_job_now()), 'utf8');
  const unit = joined
    .replace(/(EXECUTOR_ROOT=)[^"\n]+/g, (_, name) => name + data)
    .replace(/("--executor-id" ")[^"]+/, (_, name) => name + machine_id)
    .replace(/("--panels-server-url" ")[^"]+/, (_, name) => name + address);
  for (const text of [data, machine_id, address]) assert.ok(unit.includes(text), text);
  await writeFile(start_file(OTHER_COMPUTER), unit, { flag: 'wx' });
  other_joined = true;
  await run('other-computer-reload', ['systemctl', '--user', 'daemon-reload']);
  await run('other-computer-start', ['systemctl', '--user', 'start', OTHER_COMPUTER]);
  const until = performance.now() + 120_000;
  for (;;) {
    const { code, stdout } = await run_release_command(
      [panels, 'executor', 'health'],
      {
        environment: { ...environment, PLAN_EXECUTOR_ROOT: data },
        timeout_seconds: 30,
        allow_nonzero: true,
      },
      execution,
    );
    if (code === 0 && accepted_lease(JSON.parse(stdout), process.env.GITHUB_SHA!, started_ms))
      return machine_id;
    assert.ok(performance.now() < until, `The other computer did not connect: ${stdout}`);
    await delay(1_000);
  }
}
/** One more update, with an agent at work on the computer of the home and on the joined one. */
async function move_with_work(
  name: string,
  machine_id: string,
  other_id: string | null,
  fault: () => Promise<void>,
  wanted: 'moved' | 'went back',
) {
  const workspace = join(base, 'workspace-' + name);
  await mkdir(workspace, { mode: 0o700 });
  const at_home = await manager_works(place, name + '-home');
  const joined = await joined_computer_works(place, name + '-joined', machine_id, workspace);
  const other =
    other_id && (await joined_computer_works(place, name + '-other', other_id, workspace));
  const other_pid = other && (await main_pid('other-computer'));
  await update_ends_again();
  const started = performance.now();
  await fault();
  // The home is away, and the agent on the other computer ends its work in that time.
  const answer = await fetch(url, { signal: AbortSignal.timeout(1_000) }).catch(() => null);
  assert.equal(answer, null, 'The home answers in the middle of its move');
  if (other) await let_work_end(place, other);
  const { result, text } = await home_move_ends(new_place, 14, async () =>
    assert.equal(await at_home.starts(), 1, 'The agent began again before the move ended'),
  );
  report['move_' + name] = { seconds: (performance.now() - started) / 1000, text };
  assert.equal(result, wanted, text);
  moved = wanted === 'moved';
  await home_answers();
  if (other) {
    // Its agent never stopped, and the home gets the result after the pause.
    await check_work_ended(place, other, 1);
    assert.equal(await main_pid('other-computer'), other_pid);
  }
  // The joined machine of this account stops with the home, so its agent goes on one time.
  await goes_on(name, [joined, at_home]);
  await let_work_end(place, joined);
  await check_work_ended(place, joined, 2);
  await let_work_end(place, at_home);
  await check_work_ended(place, at_home, 2);
  await check_mac_jobs(name);
}
async function home_goes_back_and_moves_again(ticket_folder: string, machine_id: string) {
  const other = system === 'linux' ? await other_computer_joins() : null;
  await turns_after_the_move(url, machine_id, 'workspace-after-move');
  await jobs_end_and_login_starts_them('after_the_update', ticket_folder);
  await turns_after_the_move(url, machine_id, 'workspace-after-login');
  await person_goes_back('first', machine_id, ticket_folder);
  await jobs_end_and_login_starts_them('after_the_way_back', ticket_folder);
  await turns_after_the_move(url, machine_id, 'workspace-after-way-back');
  await move_with_work('hang', machine_id, other, home_hangs, 'went back');
  await check_place(false, ticket_folder);
  const waited = await move_report();
  const times = waited
    .trim()
    .split('\n')
    .map((line) => Date.parse(line.split(' ')[0]!));
  assert.ok(times.at(-1)! - times[0]! > 290_000, waited);
  // As after a loss of power in the middle of the move.
  const folder_moves = async () => {
    const until = performance.now() + 6 * 60_000;
    while (!(await move_report()).includes('The folder is at its new place')) {
      assert.ok(performance.now() < until, 'The home did not go to its new place');
      await delay(5);
    }
  };
  const power_goes = async () => {
    await folder_moves();
    const pid = await main_pid(INSTALLED_NAMES.home_move_service.newest);
    assert.ok(pid > 0, 'The move ended before its program could be killed');
    process.kill(pid, 'SIGKILL');
  };
  await move_with_work('power', machine_id, other, power_goes, 'moved');
  assert.equal((await move_report()).split('Regular Staff moves from').length, 3);
  await check_place(true, ticket_folder);
  await turns_after_the_move(url, machine_id, 'workspace-after-power');
  // This home was updated inside the app, moved, and goes back once more by the command.
  await person_goes_back('at_the_end', machine_id, ticket_folder);
  await turns_after_the_move(url, machine_id, 'workspace-after-last-way-back');
  // Forward once more in the same login: launchd still knows the job of the way back.
  await move_with_work('again', machine_id, other, folder_moves, 'moved');
  await check_place(true, ticket_folder);
  await turns_after_the_move(url, machine_id, 'workspace-after-last-move');
}
const UNITS = join(home, '.config/systemd/user');
const state_of = async (unit: string, property: string) =>
  (
    await run_release_command(
      ['systemctl', '--user', 'show', unit, '--property=' + property, '--value'],
      { environment, timeout_seconds: 10, allow_nonzero: true },
      execution,
    )
  ).stdout.trim();
/** Each start file with its text. The unit of an installer goes at the end of its update. */
async function start_texts(): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of (await readdir(UNITS, { recursive: true })).sort())
    if (!/-update-/.test(name) && (await lstat(join(UNITS, name))).isFile())
      found[name] = await readFile(join(UNITS, name), 'utf8');
  return found;
}
/** Other services beside the home. All names are invented. */
const OTHERS = {
  broken: '[Service]\nExecStartPre=FOLDER/may_start.sh\nExecStart=/bin/sleep infinity\n',
  watch:
    '[Service]\nExecStart=FOLDER/watch.sh\nSlice=panels.slice\n[Install]\nWantedBy=default.target\n',
  tick: '[Service]\nType=oneshot\nExecStart=/bin/true\n',
  job: '[Service]\nType=oneshot\nExecStart=FOLDER/job.sh\n',
  backup: '[Service]\nType=oneshot\nExecStart=FOLDER/backup.sh\n',
};
async function person_moves_the_home(machine_id: string) {
  const outer = dirname(root);
  const new_root = join(dirname(outer), 'RegularStaff/current');
  const folder = join(outer, 'invented');
  const marks = join(base, 'invented-marks');
  await mkdir(folder);
  await mkdir(marks);
  const scripts = {
    may_start: `test ! -e ${marks}/broken`,
    watch: 'exec sleep infinity',
    job: `echo start >> ${marks}/job; exec sleep infinity`,
    backup: `while test ! -e ${marks}/backup-ends; do sleep 1; done`,
  };
  for (const [name, text] of Object.entries(scripts))
    await writeFile(join(folder, name + '.sh'), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  for (const [name, text] of Object.entries(OTHERS))
    await writeFile(
      join(UNITS, `panels-invented-${name}.service`),
      `[Unit]\nDescription=Panels invented ${name}\n` + text.replaceAll('FOLDER', folder),
    );
  await writeFile(join(UNITS, 'panels.slice'), '[Slice]\nCPUWeight=50\n');
  await writeFile(
    join(UNITS, 'panels-invented-tick.timer'),
    '[Timer]\nOnActiveSec=5h\n[Install]\nWantedBy=timers.target\n',
  );
  const settings = join(home, '.config/panels/panels-live.env');
  await mkdir(dirname(settings), { recursive: true });
  await writeFile(settings, `PLAN_INVENTED_FOLDER=${folder}\n`, { mode: 0o600 });
  await mkdir(join(UNITS, 'panels-invented-watch.service.d'));
  await writeFile(
    join(UNITS, 'panels-invented-watch.service.d/settings.conf'),
    `[Service]\nEnvironmentFile=${settings}\n`,
  );
  const systemctl = (name: string, ...words: string[]) =>
    run(name, ['systemctl', '--user', ...words]);
  await systemctl('invented-reload', 'daemon-reload');
  await systemctl(
    'invented-enable',
    'enable',
    '--now',
    'panels-invented-watch.service',
    'panels-invented-tick.timer',
  );
  await systemctl('invented-broken', 'start', 'panels-invented-broken.service');
  await systemctl(
    'invented-oneshots',
    'start',
    '--no-block',
    'panels-invented-job.service',
    'panels-invented-backup.service',
  );
  const others = async (prefix: string) => {
    const found: Record<string, string> = {};
    for (const name of ['broken', 'watch', 'job', 'backup'])
      found[name] = await state_of(`${prefix}-invented-${name}.service`, 'ActiveState');
    found.tick = await state_of(prefix + '-invented-tick.timer', 'ActiveState');
    for (const unit of ['watch.service', 'tick.timer'])
      found[unit] = await state_of(`${prefix}-invented-${unit}`, 'UnitFileState');
    return found;
  };
  const at_first = await others('panels');
  assert.equal(at_first.job, 'activating');
  assert.equal(at_first.backup, 'activating');
  // From now on this service does not start again.
  await writeFile(join(marks, 'broken'), '');
  const all = async () => ({ names: await every_name(), texts: await start_texts() });
  const before = await all();
  const move = async (name: string, at: string, ...way: string[]) => {
    const { code, stdout, stderr } = await run_release_command(
      [join(at, 'app/node/bin/node'), join(at, 'app/server/installation/move_home.ts'), at, ...way],
      { environment, timeout_seconds: 20 * 60, allow_nonzero: true },
      execution,
    );
    await writeFile(join(evidence, name + '.log'), stdout + stderr);
    return { code, text: stdout + stderr };
  };
  const list = await move('hand-list', root);
  assert.equal(list.code, 0, list.text);
  assert.match(
    list.text,
    /panels-invented-broken\.service -> regular-staff-invented-broken\.service/,
  );
  assert.match(list.text, /Nothing changed\./);
  assert.deepEqual(await all(), before);
  const refused = await move('hand-start-during-a-backup', root, '--start');
  assert.equal(refused.code, 1, refused.text);
  assert.match(
    refused.text,
    /Nothing changed\. A backup runs now: panels-invented-backup\.service/,
  );
  assert.deepEqual(await all(), before);
  assert.deepEqual(await others('panels'), at_first);
  await writeFile(join(marks, 'backup-ends'), '');
  while ((await state_of('panels-invented-backup.service', 'ActiveState')) !== 'inactive')
    await delay(500);
  const did_not_start = (text: string, name: string) =>
    text.split(`The service ${name} did not start. Look at it yourself.`).length - 1;
  const rest = {
    watch: 'active',
    job: 'inactive',
    backup: 'inactive',
    tick: 'active',
    'watch.service': 'enabled',
    'tick.timer': 'enabled',
  };

  const there = await move('hand-start', root, '--start');
  assert.equal(there.code, 0, there.text);
  report.hand_move = there.text;
  await home_answers();
  assert.equal(await realpath(root), new_root);
  assert.equal(did_not_start(there.text, 'regular-staff-invented-broken.service'), 1, there.text);
  const { broken, ...others_there } = await others('regular-staff');
  assert.notEqual(broken, 'active');
  assert.deepEqual(others_there, rest);
  assert.equal(await readFile(join(marks, 'job'), 'utf8'), 'start\n');
  for (const unit of [
    'regular-staff-live.service',
    'regular-staff-live.machine.service',
    'regular-staff-live.backup.timer',
    newest_joined_job,
  ])
    assert.equal(await state_of(unit, 'ActiveState'), 'active', unit);
  assert.equal(
    await state_of('regular-staff-invented-watch.service', 'Slice'),
    'regular-staff.slice',
  );
  const watch = await state_of('regular-staff-invented-watch.service', 'MainPID');
  const has = (await readFile(`/proc/${watch}/environ`, 'utf8')).split('\0');
  assert.ok(
    has.includes('PLAN_INVENTED_FOLDER=' + join(dirname(new_root), 'invented')),
    'The settings of another service',
  );
  const names_there = Object.keys(await start_texts());
  assert.deepEqual(
    names_there.filter((name) => /panels/i.test(name)),
    [],
  );
  await turns_after_the_move(url, machine_id, 'workspace-after-hand-move');

  const back = await move('hand-back', new_root, '--back');
  assert.equal(back.code, 0, back.text);
  report.hand_way_back = back.text;
  await home_answers();
  await directory_identity(root);
  await absent(dirname(new_root));
  assert.equal(did_not_start(back.text, 'panels-invented-broken.service'), 1, back.text);
  assert.equal(back.text.split('goes back to its old place').length, 2, back.text);
  const { broken: broken_back, ...others_back } = await others('panels');
  assert.notEqual(broken_back, 'active');
  assert.deepEqual(others_back, rest);
  assert.equal(await readFile(join(marks, 'job'), 'utf8'), 'start\n');
  assert.equal(await readFile(settings, 'utf8'), `PLAN_INVENTED_FOLDER=${folder}\n`);
  const after = await all();
  assert.deepEqual(after.texts, before.texts);
  assert.deepEqual(
    after.names.filter((name) => name !== 'Deployments/RegularStaff.move'),
    before.names,
  );
  await turns_after_the_move(url, machine_id, 'workspace-after-hand-way-back');
  report.hand_move_kept = { start_files: Object.keys(before.texts), names: before.names };
  await systemctl(
    'invented-stop',
    'disable',
    '--now',
    'panels-invented-watch.service',
    'panels-invented-tick.timer',
  );
}
/** An invented login of an added Claude account, for the joined Mac and for the home. */
const LOGIN = 'invented-login';
/** The newest login of each place. */
const login_now = { joined: LOGIN, home: LOGIN };
let renewals = 0;
/** An agent got a new login at the new place. The one from before the move does not work any more. */
async function renew_home_login() {
  if (system !== 'darwin') return;
  login_now.home = `invented-login-renewed-${++renewals}`;
  const renewed = await keychain(
    ...['add-generic-password', '-U', '-a', userInfo().username],
    ...['-s', login_entry(login_places().home.new), '-w', login_now.home],
  );
  assert.equal(renewed.code, 0, renewed.stderr);
}
const login_places = () => {
  const account = 'agent-accounts/claude/acc_proof';
  const place = (old: string, now: string) => ({
    old: join(old, account),
    new: join(now, account),
  });
  return {
    joined: place(mac.state, join(home, INSTALLED_NAMES.mac_joined_machine_data_folder.newest)),
    home: place(join(root, 'machine/data'), join(home, newest_folder.newest, 'machine/data')),
  };
};
const logins_seen: Record<string, boolean> = {};
report.invented_login_is_there = logins_seen;
const login_entry = (folder: string) => claude_saved_paths.keychain_entries!(folder)[0]!;
const keychain = (...args: string[]) =>
  run_release_command(
    ['/usr/bin/security', ...args],
    { timeout_seconds: 30, environment, allow_nonzero: true },
    execution,
  );
async function add_logins() {
  if (system !== 'darwin') return;
  for (const { old } of Object.values(login_places())) {
    await mkdir(old, { recursive: true, mode: 0o700 });
    const added = await keychain(
      ...['add-generic-password', '-a', userInfo().username, '-s', login_entry(old), '-w', LOGIN],
    );
    assert.equal(added.code, 0, added.stderr);
  }
}
/** Each login is in the keychain under one name: its first one, or the one for its place now. */
async function check_logins(at: Record<'joined' | 'home', 'old' | 'new'>) {
  if (system !== 'darwin') return;
  const places = login_places();
  for (const who of ['joined', 'home'] as const)
    for (const name of ['old', 'new'] as const) {
      const found = await keychain(
        ...['find-generic-password', '-a', userInfo().username],
        ...['-s', login_entry(places[who][name]), '-w'],
      );
      const wanted = (KEYCHAIN_LOGINS === 'copy' ? at[who] : 'old') === name;
      // Only yes or no, never the login.
      assert.equal(found.stdout.trim() === login_now[who], wanted, `${who}, ${name} name`);
      assert.equal(found.stdout.trim() !== '', wanted, `${who}, ${name} name`);
      logins_seen[`${who}, ${name} name`] = wanted;
    }
}
async function turns_after_the_move(url: string, joined_machine: string, folder: string) {
  const workspace = join(base, folder);
  await mkdir(workspace, { mode: 0o700 });
  for (const machine_id of [joined_machine, HOME_MACHINE_ID]) {
    const seen = performance.now() + 120_000;
    for (;;)
      try {
        await smoke_file_turn(
          url,
          { workspace, model: 'TEST', reply: DEFAULT_BACKEND_PEER_REPLY },
          machine_id,
        );
        break;
      } catch (error) {
        if (performance.now() > seen) throw error;
        await delay(5_000);
      }
  }
}
async function refuse_duplicate() {
  const duplicate = await run_release_command(
    [
      'python3',
      join(source, 'scripts/regular_staff_install.py'),
      'home',
      '--isolated-providers',
      '--skip-command-link',
    ],
    { timeout_seconds: 60, environment, allow_nonzero: true },
    execution,
  );
  assert.notEqual(duplicate.code, 0);
  assert.match(duplicate.stdout + duplicate.stderr, /already on this computer/);
}
/** A computer that joined with an earlier release has the old names. The release before joins with the new ones. */
async function give_the_joined_computer_its_old_names() {
  const names = INSTALLED_NAMES;
  const old_root = linux_join_root;
  const new_root = join(home, '.local/share', names.linux_joined_machine_folder.newest);
  const unit = names.linux_joined_machine_service.newest;
  if (!existsSync(new_root)) return;
  await run('old-names', [
    'bash',
    '-c',
    `set -euo pipefail
    new=$1 old=$2 unit=$3 old_unit=$4 units=$5
    systemctl --user disable --now "$unit"
    mkdir -p "$(dirname "$old")"
    mv "$new" "$old"
    # The full path stands only in files of this install, never in the program itself.
    { grep -rIlF "$new" "$old" "$HOME/.local/bin" "$units" || true; } | while IFS= read -r file; do
      sed -i "s|$new|$old|g" "$file"; done
    find "$old" "$HOME/.local/bin" -type l -lname "$new*" | while IFS= read -r link; do
      target=$(readlink "$link"); ln -sfn "$old\${target#"$new"}" "$link"; done
    mv "$units/$unit" "$units/$old_unit"
    if [ -d "$units/$unit.d" ]; then mv "$units/$unit.d" "$units/$old_unit.d"; fi
    if crontab -l > "$old/crontab.tmp" 2>/dev/null; then
      sed -i -e "s|$new|$old|g" -e "s|$unit|$old_unit|g" "$old/crontab.tmp"; crontab "$old/crontab.tmp"; fi
    rm -f "$old/crontab.tmp"
    systemctl --user daemon-reload
    systemctl --user enable --now "$old_unit"
    sleep 15
    systemctl --user status --no-pager "$old_unit"`,
    'old-names',
    new_root,
    old_root,
    unit,
    joined_job,
    join(home, '.config/systemd/user'),
  ]);
}
/** The names of all folders, services and commands. The jobs of an update go at its end. */
async function every_name(): Promise<string[]> {
  const found: string[] = [];
  for (const folder of [
    '.config/systemd/user',
    '.local/bin',
    '.local/share',
    '.local/share/panels',
    '.local/share/panels/executor-typescript',
    'Deployments',
    'Deployments/Panels',
  ])
    for (const name of existsSync(join(home, folder)) ? await readdir(join(home, folder)) : [])
      if (!/^panels-(home|machine)-update-/.test(name)) found.push(join(folder, name));
  return found.sort();
}
let names_before: string[] = [];
/** On such a computer nothing gets a new name before its person starts the move. */
async function check_every_name(when: string) {
  if (!chosen) return;
  const now = await every_name();
  await writeFile(
    join(evidence, 'every-name-' + when + '.json'),
    JSON.stringify({ gone: names_before.filter((name) => !now.includes(name)), now }, null, 2),
  );
  assert.deepEqual(
    names_before.filter((name) => !now.includes(name)),
    [],
    when + ': a name is gone',
  );
  assert.deepEqual(
    now.filter((name) => !names_before.includes(name) && /regular.?staff/i.test(name)),
    [],
    when + ': a new name came',
  );
  const link = JSON.parse(await readFile(join(joined_state, 'server-link.json'), 'utf8'));
  assert.equal(link.server_url, socket, 'The joined computer works for the home beside it');
  // The public release of the start does not have the new command.
  for (const command of when === 'before' ? ['panels'] : ['panels', 'staff'])
    assert.match(
      await run(`${when}-${command}`, [join(home, '.local/bin', command), 'ticket', '--help']),
      /Usage: (panels|staff) ticket/,
    );
}
async function directory_identity(path: string) {
  const info = await lstat(path, { bigint: true });
  assert.ok(info.isDirectory(), path);
  return { path, device: String(info.dev), inode: String(info.ino) };
}
async function installed_names(ticket: string, conversation: string, file: string, phase: string) {
  const linux = system === 'linux';
  const directory = join(home, linux ? '.config/systemd/user' : 'Library/LaunchAgents');
  const joined = joined_job_now();
  const joined_root = linux ? linux_join_root : mac.state;
  const labels = [...(linux ? linux_jobs : home_jobs).map(home_job_now), joined];
  const starts = await Promise.all(
    labels.map(async (label) => {
      const path = start_file(label);
      const target = await realpath(path);
      assert.ok((await lstat(target)).isFile(), target);
      if (!linux && label !== joined)
        assert.equal(target, await realpath(join(root, 'agents', label + '.plist')));
      if (!linux) {
        const actual = await run('label-' + label, ['plutil', '-extract', 'Label', 'raw', path]);
        assert.equal(actual.trim(), label);
      }
      return { label, path, target };
    }),
  );
  if (service === 'com.panels.home') {
    if (!moved) await absent(new_place);
    // A joined computer takes its new folder in its own update. The old name still leads there.
    const folder = linux
      ? INSTALLED_NAMES.linux_joined_machine_folder
      : INSTALLED_NAMES.mac_joined_machine_data_folder;
    const at = (name: string) => join(home, linux ? '.local/share' : '', name);
    if (joined === joined_job || (through && phase !== 'after')) await absent(at(folder.newest));
    else assert.equal(await realpath(at(folder.earlier[0]!)), await realpath(at(folder.newest)));
    assert.deepEqual(
      (await readdir(directory)).filter(
        (name) =>
          (name.startsWith('com.regularstaff.') || name === 'regular-staff-machine.service') &&
          !name.startsWith(INSTALLED_NAMES.home_service.newest),
      ),
      joined === joined_job ? [] : [basename(start_file(joined))],
    );
  }
  const database = new DatabaseSync(join(root, 'data/planner.db'), { readOnly: true });
  try {
    const server = database
      .prepare('SELECT server_id FROM server_link WHERE singleton=1')
      .get()?.server_id;
    assert.ok(server);
    assert.ok(database.prepare('SELECT 1 FROM tickets WHERE id=?').get(ticket));
    assert.ok(
      database.prepare('SELECT 1 FROM conversations WHERE conversation_id=?').get(conversation),
    );
    return {
      server,
      port,
      starts,
      conversation,
      file,
      ticket,
      home: { ...(await directory_identity(await realpath(root))), path: root },
      // Its old name leads to the same folder after its own move.
      joined: { ...(await directory_identity(await realpath(joined_root))), path: joined_root },
      folder: await directory_identity(join(root, 'data/files/tickets', ticket)),
    };
  } finally {
    database.close();
  }
}
const started_ms = Date.now();
try {
  await absent(root);
  await absent(join(home, '.local/bin/panels'));
  for (const path of system === 'linux'
    ? [linux_join_root]
    : [mac.install, mac.app, mac.state, mac.plist])
    await absent(path);
  const bin = join(home, '.local/bin');
  await mkdir(bin, { recursive: true });
  await mkdir(join(home, '.codex'), { recursive: true, mode: 0o700 });
  await write_default_backend_peer(base, source, bin, root);
  if (chosen) await mkdir(dirname(root), { recursive: true });
  install_attempted = true;
  const installed = await run(
    'first-install',
    [
      'python3',
      bootstrap,
      'home',
      '--port',
      String(port),
      // Linux takes the zone of the computer, which the workflow sets.
      ...(qualifying || system === 'linux' ? [] : ['--time-zone', 'Asia/Tokyo']),
      '--archive',
      archive,
      '--receipt',
      receipt_path,
      '--revision',
      revision,
      '--isolated-providers',
      ...(chosen ? ['--root', root, '--service', service] : []),
    ],
    qualifying ? { ...no_node_environment, GH_TOKEN: 'local-qualification' } : no_node_environment,
  );
  // A replay can start on either side of the rename, so its bootstrap comes from the revision of
  // the installed home.
  const product = qualifying
    ? /"(Panels|Regular Staff) setup refused:/.exec(script)?.[1]
    : 'Regular Staff';
  assert.ok(product, 'Unrecognized product in the predecessor bootstrap');
  assert.equal(
    /^Installed (.+)\. Open /m.exec(installed)?.[1],
    `${product} at ${root}`,
    'The native home installer must report its product and installation root',
  );
  if (!qualifying) {
    await absent(join(root, 'data/secrets/update-token'));
    const record = new DatabaseSync(join(root, 'data/planner.db'), { readOnly: true });
    try {
      assert.equal(
        record.prepare('SELECT owner_time_zone FROM attention_history_metadata').get()
          ?.owner_time_zone,
        system === 'linux' ? 'Asia/Calcutta' : 'Asia/Tokyo',
      );
    } finally {
      record.close();
    }
    report.install_defaults =
      'The expected reporting time zone was saved and no update token was written.';
  }
  // The package can boot without its shared styles, and a fallback page is HTML, so check the
  // actual CSS output.
  const styles_started = performance.now();
  const stylesheet_checks = [];
  for (const path of ['/assets/tokens.css', '/assets/app.css']) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, 200, `The installed package must serve ${path}`);
    const content_type = response.headers.get('content-type') ?? '';
    assert.match(
      content_type,
      /^text\/css(?:;|$)/i,
      `${path} must return CSS, not the SPA fallback`,
    );
    const content = await response.text();
    assert.ok(content.trim().length > 0, `${path} must contain a stylesheet`);
    stylesheet_checks.push({ path, content_type, bytes: Buffer.byteLength(content) });
  }
  phases['installed-stylesheets'] = (performance.now() - styles_started) / 1000;
  report.stylesheets = stylesheet_checks;
  report.host_node_at_install = 'absent from PATH';
  const panels = join(root, 'app/bin/panels');
  await run('cli-with-incompatible-host-node', [panels, '--help'], incompatible_environment);
  await absent(host_node_used);
  report.incompatible_host_node = 'CLI succeeds without invoking the incompatible host Node';
  // A shipped predecessor negotiates the protocol compiled into its own package.
  const installedProtocol = qualifying
    ? (await import(pathToFileURL(join(root, 'app/server/execution_configuration.ts')).href))
        .PROTOCOL_VERSION
    : undefined;
  if (qualifying) assert.ok(Number.isSafeInteger(installedProtocol) && installedProtocol > 0);
  const health = JSON.parse(
    await run('first-machine-health', [panels, 'executor', 'health'], {
      ...environment,
      PLAN_EXECUTOR_ROOT: first_state,
    }),
  );
  assert.ok(
    accepted_lease(health, revision, started_ms, installedProtocol),
    'The first machine needs an accepted lease from this installation',
  );
  report.first_machine = health;
  if (health.process_id) await capture_processes([health.process_id], new Set([health.process_id]));
  const cli_environment = {
    ...environment,
    PLAN_SERVER_URL: `http://127.0.0.1:${port}`,
    PLAN_DB_PATH: join(root, 'data/planner.db'),
    PLAN_CONFIG_PATH: join(root, 'data/config.yaml'),
  };
  // The printed output contains the one-time secret and is never written to evidence.
  const output = await run(
    'issue-join-command',
    [panels, 'machine', 'join-command', 'Second proof machine', '--home', socket],
    cli_environment,
    execution,
    false,
  );
  const command = output
    .split('\n')
    .find((line) => /^(?:panels|regular_staff)_join_script=/.test(line));
  const credential = output.split('\n').find((line) => /^[A-Za-z0-9_-]{43}$/.test(line));
  assert.ok(command && credential, 'The actual join command must supply a private credential');
  const historical_api = qualifying && command.includes(' && gh api ');
  const repositories = qualifying
    ? [RELEASE_REPOSITORY, PREVIOUS_RELEASE_REPOSITORY]
    : [RELEASE_REPOSITORY];
  assert.ok(
    repositories.some((repository) =>
      // A release from before the new names has only the first one.
      ['panels_install.py', 'regular_staff_install.py'].some((script) => {
        const script_source = historical_api
          ? `repos/${repository}/contents/scripts/${script}?ref=${revision}`
          : `https://raw.githubusercontent.com/${repository}/${revision}/scripts/${script}`;
        return command.includes(
          shell_quote(script_source) + (historical_api ? ' > ' : ' && python3 '),
        );
      }),
    ),
    'The join command must fetch the installer pinned to the installed revision',
  );
  if (!historical_api) assert.match(command, / && curl /);
  const private_input = join(base, 'join-credential');
  await writeFile(private_input, credential + '\n', { flag: 'wx', mode: 0o600 });
  // Only the predecessor needs the original host Node. Fresh Linux joins must work without it.
  const join_environment =
    system !== 'linux'
      ? environment
      : qualifying
        ? {
            ...environment,
            PATH: dirname(process.env.PREVIOUS_LINUX_NODE!) + ':' + environment.PATH,
          }
        : no_node_environment;
  join_attempted = true;
  try {
    await run(
      'second-machine-join',
      [
        'bash',
        '-c',
        command +
          ' --archive ' +
          shell_quote(machine_archive) +
          ' --receipt ' +
          shell_quote(machine_receipt) +
          ' < "$FIRST_INSTALL_CREDENTIAL"',
      ],
      {
        ...join_environment,
        ...(historical_api ? { GH_TOKEN: process.env.GH_TOKEN } : {}),
        FIRST_INSTALL_CREDENTIAL: private_input,
      },
    );
  } finally {
    await rm(private_input, { force: true });
  }
  if (chosen) await give_the_joined_computer_its_old_names();
  const joined_regular_staff = system === 'linux' ? panels : mac_now().console;
  const second = JSON.parse(
    await run('second-machine-health', [joined_regular_staff, 'executor', 'health'], {
      ...environment,
      PLAN_EXECUTOR_ROOT: joined_state,
    }),
  );
  assert.ok(
    accepted_lease(second, revision, started_ms, installedProtocol),
    'The second machine needs an accepted credentialed lease',
  );
  report.second_machine = second;
  if (second.process_id) await capture_processes([second.process_id], new Set([second.process_id]));
  const machines = JSON.parse(
    await run('server-machine-list', [panels, 'machine', 'list', '--json'], cli_environment),
  );
  report.server_machines = machines;
  const first_identity = JSON.parse(await readFile(join(first_state, 'identity.json'), 'utf8'));
  assert.equal(first_identity.machine_id, HOME_MACHINE_ID);
  assert.ok(
    machines.machines.some(
      (item: Record<string, unknown>) => item.machine_id === first_identity.machine_id,
    ),
  );
  const named = machines.machines.filter(
    (item: Record<string, unknown>) => item.name === 'Second proof machine',
  );
  assert.equal(named.length, 1);
  assert.notEqual(named[0].machine_id, first_identity.machine_id);
  const check_staff = async () => {
    const db = new DatabaseSync(join(root, 'data/planner.db'), { readOnly: true });
    try {
      const row = db
        .prepare(
          "SELECT count(*) AS n FROM machine_presence WHERE json_extract(lease_json,'$.staff_command')=1",
        )
        .get();
      assert.equal(row?.n, 2, 'The home and joined machine must both advertise staff');
    } finally {
      db.close();
    }
    const help = await run('installed-staff', [join(bin, 'staff'), 'ticket', '--help']);
    assert.match(help, /Usage: staff ticket/);
    if (system === 'darwin') {
      const joined = await run('joined-staff-help', [
        join(mac_now().install, 'bin/staff'),
        'executor',
        '--help',
      ]);
      assert.match(joined, /Usage: staff executor/);
    }
  };
  if (!qualifying) await check_staff();
  const pids: number[] = [];
  for (const job of persistent_jobs) {
    const result =
      system === 'linux'
        ? await run('process-' + job, [
            'systemctl',
            '--user',
            'show',
            job,
            '--property=MainPID',
            '--value',
          ])
        : await run('process-' + job, ['/bin/launchctl', 'print', `${domain}/${job}`]);
    const pid: number = Number(
      system === 'linux' ? result.trim() : result.match(/\bpid = (\d+)/)?.[1],
    );
    assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Every program needs a running native job');
    pids.push(pid);
  }
  assert.equal(
    new Set(pids).size,
    3,
    'The server and both machine programs must be distinct processes',
  );
  report.service_pids = pids;
  await capture_processes(pids, new Set(pids));
  if (qualifying) {
    await Promise.all([rm(archive), rm(machine_archive)]);
    const current_candidate =
      (await readFile(join(base, 'candidate.sha'), 'utf8')).trim() === process.env.GITHUB_SHA;
    let app_before: string | undefined;
    if (through) {
      await update_inside_the_app({
        base,
        root,
        url,
        service,
        machine_id: named[0].machine_id,
        through,
      });
      // This version gives the job of a joined computer its new name already. Its folder waits.
      assert.equal(joined_job_now(), chosen ? joined_job : newest_joined_job);
      await absent(new_place);
      await absent(new_place + '.move');
      if (system === 'darwin') report.mac_jobs_before = await mac_jobs();
      report.updated_in_the_app_before = { to: through, joined_service: joined_job_now() };
    }
    // The public update checks the real signature, so the one of the test comes after it.
    const launcher = system === 'darwin' ? await installed_mac_launcher(base, mac_now) : undefined;
    if (through && system === 'darwin') app_before = await digest_machine_build(mac_now().app);
    if (through && system === 'darwin' && process.env.MAC_LAUNCHER_QUALIFICATION === 'ad-hoc') {
      // An update compares the signer of this program too, and the build of this test has no team.
      const program = await run('home-worker-program', [
        ...['plutil', '-extract', 'EnvironmentVariables.' + MACHINE_WORKER_APP_ENV, 'raw'],
        join(root, 'agents', service + '.machine.plist'),
      ]);
      await give_test_signature(dirname(dirname(dirname(program.trim()))));
      report.signatures =
        'The installed programs got the test signature after the public update. This test does not show an update between two releases with our real signature.';
    }
    const old_names =
      current_candidate &&
      !chosen &&
      root !== join(home, newest_folder.newest) &&
      service !== INSTALLED_NAMES.home_service.newest;
    const helper = process.env.HELPER_IN_THE_MOVE
      ? await helper_in_the_move({
          evidence,
          url,
          joined: String(named[0].machine_id),
          candidate: (await readFile(join(base, 'candidate.sha'), 'utf8')).trim(),
          states: () => ({ home: first_state, joined: mac_now().state }),
        })
      : null;
    await helper?.connect();
    let ticket_folder = '';
    let original: Awaited<ReturnType<typeof installed_names>> | undefined;
    await qualify_installed_upgrade({
      base,
      root,
      async verify_home(phase, ticket, conversation, file) {
        const folder = join(root, 'data/files/tickets', ticket, 'artifacts');
        const marker = join(folder, 'original.txt');
        ticket_folder = join('data/files/tickets', ticket, 'artifacts/original.txt');
        if (phase === 'before') {
          await mkdir(folder, { recursive: true });
          await writeFile(marker, conversation, { flag: 'wx' });
          if (old_names) await add_logins();
        }
        const observed = await installed_names(ticket, conversation, file, phase);
        assert.equal(await readFile(marker, 'utf8'), conversation);
        if (phase === 'before' && chosen) names_before = await every_name();
        await check_every_name(phase);
        if (phase === 'after') await helper?.after_the_update();
        if (phase === 'before') original = observed;
        else {
          // The last job is the one of the joined machine, and it moves in its own update.
          const others = (seen: typeof observed) => ({ ...seen, starts: null });
          assert.deepEqual(others(observed), others(original!));
          const jobs = (seen: typeof observed) =>
            seen.starts.slice(0, -1).map(({ label }) => label);
          assert.deepEqual(jobs(observed), jobs(original!).map(home_job_now));
          if (current_candidate)
            assert.equal(
              observed.starts.at(-1)!.label,
              phase === 'after' && !chosen ? newest_joined_job : original!.starts.at(-1)!.label,
            );
        }
        if (old_names)
          await check_logins({
            joined: phase === 'after' ? 'new' : 'old',
            home: moved ? 'new' : 'old',
          });
        await writeFile(
          join(evidence, 'names-' + phase + '.json'),
          JSON.stringify(observed, null, 2),
        );
      },
      port,
      service,
      service_now: () => home_job_now(service),
      ...(old_names
        ? {
            async before_update(page) {
              update_work = await manager_works(place, 'update');
              page_states = await watch_update(page);
              if (app_opens) {
                update_app = await open_app({ base, evidence, url, name: 'update' });
                await update_app.finds_the_home();
              }
              if (update_hangs) {
                hanging = home_hangs(40);
                hanging.catch(() => {});
              }
            },
            after_update: home_moves_in_its_update,
          }
        : {}),
      machine_id: named[0].machine_id,
      joined_state,
      joined_label: joined_job_now,
      predecessor: through ?? revision,
      async verify_rollback() {
        if (app_before) assert.equal(await digest_machine_build(mac_now().app), app_before);
        else await launcher?.verify_rollback();
        await check_every_name('rollback');
        await helper?.after_a_way_back();
        if (!current_candidate) return;
        if (old_names) await check_logins({ joined: 'old', home: moved ? 'new' : 'old' });
        const old = await run('rollback-panels', [join(bin, 'panels'), 'ticket', '--help']);
        const other = await run('rollback-staff', [join(bin, 'staff'), 'ticket', '--help']);
        // After the update of the home, a joined machine can still go back. The old command then
        // names the new one.
        assert.match(old, /Usage: (panels|staff) ticket/);
        assert.equal(other.replaceAll('staff ', 'panels '), old.replaceAll('staff ', 'panels '));
        if (system === 'darwin')
          await run('rollback-console', [mac_now().console, 'executor', '--help']);
      },
    });
    await launcher?.verify_current();
    if (!chosen) await refuse_duplicate();
    // A manual replay can target two releases that predate the second name.
    if (current_candidate) await check_staff();
    if (system === 'linux') await check_comeback_lines();
    const joined_id = String(named[0].machine_id);
    if (chosen) await person_moves_the_home(joined_id);
    else if (update_hangs) {
      await check_place(false, ticket_folder);
      await turns_after_the_move(url, joined_id, 'workspace-after-hang');
    } else if (old_names) await home_goes_back_and_moves_again(ticket_folder, joined_id);
    if (through && old_names)
      for (const step of [
        'home_move',
        'home_way_back_first',
        'move_hang',
        'move_power',
        'home_way_back_at_the_end',
        'move_again',
      ])
        assert.ok(report[step], `The test left out ${step}`);
    // All its checks are in the evidence already, so a wrong one stops no other step.
    helper?.finish();
  } else {
    const workspace = join(base, 'conversation-workspace');
    await mkdir(workspace, { mode: 0o700 });
    const { conversation_id, stored_file_id } = await smoke_file_turn(
      `http://127.0.0.1:${port}`,
      { workspace, model: 'TEST', reply: DEFAULT_BACKEND_PEER_REPLY },
      named[0].machine_id,
    );
    report.joined_file_turn = { machine_id: named[0].machine_id, conversation_id, stored_file_id };
    if (system === 'linux') await survive_manager_end();
  }
  if (system === 'darwin') {
    const visual_started = performance.now();
    if (!qualifying) await finish_home_setup(`http://127.0.0.1:${port}`);
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      await page.goto(`http://127.0.0.1:${port}/#/settings/machines`, {
        waitUntil: 'domcontentloaded',
      });
      await page.getByRole('heading', { name: 'Machines', exact: true }).waitFor();
      await page.locator(`[data-settings-row="machines:${named[0].machine_id}"]`).waitFor();
      await page.waitForFunction(() =>
        ['/assets/tokens.css', '/assets/app.css'].every((path) =>
          [...document.styleSheets].some(
            (sheet) => sheet.href?.endsWith(path) && sheet.cssRules.length > 0,
          ),
        ),
      );
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const screenshot = join(evidence, 'installed-server.png');
      await page.screenshot({ path: screenshot, fullPage: true });
      report.visual_evidence = {
        file: 'installed-server.png',
        page: '/#/settings/machines',
        boundary:
          'Chromium renders the served Apple Silicon package with its real stylesheets and fonts.',
      };
    } finally {
      await browser.close();
      phases['installed-server-screenshot'] = (performance.now() - visual_started) / 1000;
    }
  }
  if (!qualifying) {
    const control = async (command: string) => {
      const result = await run('home-' + command, [
        'sh',
        '-c',
        'printf %s "$1" | "$2" "$3"',
        'sh',
        JSON.stringify({ command, root }),
        join(root, 'app/node/bin/node'),
        join(root, 'app/server/installation/home_control_main.ts'),
      ]);
      return JSON.parse(result.trim().split('\n').at(-1)!);
    };
    const listed = await control('list');
    assert.equal(listed.homes.length, 1);
    assert.equal(listed.homes[0].root, root);
    assert.equal(listed.homes[0].service, service);
    assert.equal(listed.homes[0].usual_folder, true);
    await refuse_duplicate();
    const other = join(
      home,
      system === 'linux' ? '.local/share/panels-home' : 'Library/Application Support/PanelsHome',
    );
    await absent(other);
    await mkdir(other);
    await writeFile(join(other, 'personal'), 'kept');
    assert.equal((await control('turn_off')).answer, 'off');
    const restarted = await control('turn_on');
    assert.equal(restarted.answer, 'on');
    assert.equal(restarted.address, listed.homes[0].address);
    assert.equal(await readFile(join(other, 'personal'), 'utf8'), 'kept');
    report.home_names =
      'Opened the new home, refused another install, and restarted beside an unrelated folder.';
  }
  report.result = 'passed';
} catch (error) {
  failed = error;
  report.result = 'failed';
  report.error = String(error);
} finally {
  const cleanup_execution: ReleaseExecution = {
    child_processes: owner,
    signal: AbortSignal.timeout(4 * 60_000),
    deadline: performance.now() / 1000 + 240,
  };
  try {
    if (failed && qualifying && system === 'linux') {
      await run_release_command(
        [
          'journalctl',
          '--user',
          '--unit',
          service + '.service',
          '--no-pager',
          '-o',
          'cat',
          '-n',
          '25',
          '--grep',
          'Update prefetch|Update did not start|AppValidationError',
        ],
        { environment, timeout_seconds: 10, allow_nonzero: true },
        cleanup_execution,
      )
        .then((messages) =>
          writeFile(join(evidence, 'installed-update-errors.log'), messages.stdout),
        )
        .catch((error: unknown) => {
          report.journal_error = String(error);
        });
    }
    await (update_app as Awaited<ReturnType<typeof open_app>> | null)?.close().catch(() => {});
    /** The real logout is a step of its own, and needs the installed home. */
    const keeps = process.env.KEEP_INSTALLED === '1' && !failed;
    report.kept_for_the_logout = keeps;
    if (keeps) births.clear();
    const jobs = keeps
      ? []
      : system === 'linux'
        ? [
            ...(other_joined ? [OTHER_COMPUTER] : []),
            ...(join_attempted ? [joined_job_now()] : []),
            ...(install_attempted ? linux_jobs.map(home_job_now) : []),
          ]
        : [
            ...(join_attempted ? [joined_job_now()] : []),
            ...(install_attempted
              ? [
                  service + '.machine',
                  ...home_jobs.filter((job) => job !== service + '.machine').reverse(),
                ].map(home_job_now)
              : []),
          ];
    try {
      const pids = new Set<number>();
      const required_pids = new Set<number>();
      for (const job of jobs) {
        const result = await run_release_command(
          system === 'linux'
            ? ['systemctl', '--user', 'show', job, '--property=MainPID', '--value']
            : ['/bin/launchctl', 'print', `${domain}/${job}`],
          { environment, timeout_seconds: 10, allow_nonzero: true },
          cleanup_execution,
        );
        if (result.code === 0) {
          const pid = Number(
            system === 'linux' ? result.stdout.trim() : result.stdout.match(/\bpid = (\d+)/)?.[1],
          );
          if (Number.isSafeInteger(pid) && pid > 0) {
            pids.add(pid);
            if (persistent_jobs.has(job) || job === joined_job_now()) required_pids.add(pid);
          }
        }
      }
      // The upgrade may have retired the original healthy processes, so capture this generation.
      await capture_processes(pids, required_pids);
    } catch (error) {
      report.process_capture_error = String(error);
      failed = new AggregateError([failed, error].filter(Boolean), 'Proof process capture failed');
    }
    report.process_births = [...births.values()];
    for (const job of jobs) {
      if (system === 'linux') {
        const stopped = await run_release_command(
          ['systemctl', '--user', 'disable', '--now', job],
          { environment, timeout_seconds: 45, allow_nonzero: true },
          cleanup_execution,
        );
        await writeFile(join(evidence, 'stop-' + job + '.log'), stopped.stdout + stopped.stderr);
        const status = await run_release_command(
          ['systemctl', '--user', 'is-active', job],
          { environment, timeout_seconds: 10, allow_nonzero: true },
          cleanup_execution,
        );
        assert.ok(
          ['inactive', 'failed', 'unknown'].includes(status.stdout.trim()),
          'An installed proof job remains active: ' + job,
        );
      } else {
        await run_release_command(
          ['/bin/launchctl', 'bootout', `${domain}/${job}`],
          { environment, timeout_seconds: 45, allow_nonzero: true },
          cleanup_execution,
        );
        // launchctl can return while the service is still shutting down.
        const stop_deadline = performance.now() + SHUTDOWN_GRACE_SECONDS * 1000;
        let absent = false;
        while (performance.now() < stop_deadline) {
          const status = await run_release_command(
            ['/bin/launchctl', 'print', `${domain}/${job}`],
            { environment, timeout_seconds: 10, allow_nonzero: true },
            cleanup_execution,
          );
          if (status.code !== 0 && status.stderr.includes('Could not find service')) {
            absent = true;
            break;
          }
          await delay(100);
        }
        assert.ok(absent, 'An installed proof job remains loaded: ' + job);
      }
    }
    const retirement_deadline = Math.min(
      cleanup_execution.deadline!,
      performance.now() / 1000 + 30,
    );
    let retired = false;
    while (performance.now() / 1000 < retirement_deadline) {
      retired = (
        await Promise.all(
          [...births.values()].map((birth) => primitives.is_absent(birth, retirement_deadline)),
        )
      ).every(Boolean);
      if (retired) break;
      await delay(100);
    }
    assert.ok(retired, 'An installed process or captured descendant survives service stop');
    if (!keeps) await check_home_port(port);
    report.cleanup = report.process_capture_error
      ? 'Jobs stopped and port free; process capture was incomplete.'
      : 'all attempted jobs stopped, captured native process births retired, server port free';
  } catch (error) {
    report.cleanup = String(error);
    failed = new AggregateError([failed, error].filter(Boolean), 'Proof cleanup failed');
  }
  for (const [name, logs] of [
    ['server', join(root, 'logs')],
    ['first-machine', join(first_state, 'logs')],
    ['second-machine', join(joined_state, 'logs')],
  ]) {
    try {
      await cp(logs!, join(evidence, name!), { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        failed ??= error;
        report.log_copy_error = String(error);
      }
    }
  }
  if (failed) {
    report.result = 'failed';
    if (moved || report.home_move) report.last_move = await move_report();
  }
  commands.seal();
  owner.seal();
  try {
    await Promise.all([commands.settled(), owner.settled()]);
  } catch (error) {
    failed = new AggregateError([failed, error].filter(Boolean), 'Proof child settlement failed');
    report.result = 'failed';
    report.child_settlement_error = String(error);
  }
  await writeFile(join(evidence, 'proof.json'), JSON.stringify(report, null, 2) + '\n');
}
if (failed) throw failed;
console.log(
  JSON.stringify({
    result: report.result,
    home_names: report.home_names,
    cleanup: report.cleanup,
    phases_seconds: phases,
  }),
);
