import { is_setting } from '../../core/setting_names.ts';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync } from 'node:fs';
import {
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rmdir,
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
import { mac_installation_paths } from '../../executor/machine/platform.ts';
import { installed_mac_launcher } from '../../environments/release/testing/installed_mac_launcher.ts';
import { finish_home_setup } from '../../environments/release/testing/finish_home_setup.ts';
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
const script = await readFile(bootstrap, 'utf8');
const table = /^INSTALLED_NAMES: .* = (\{\n[^]*?\n\})$/m.exec(script);
const names = table ? JSON.parse(table[1]!) : null;
const home = homedir();
const root = qualifying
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
const service = qualifying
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
  signal: AbortSignal.timeout((qualifying ? 35 : 12) * 60_000),
  deadline: performance.now() / 1000 + (qualifying ? 35 : 12) * 60,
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
    ? (names?.linux_joined_machine_folder.newest ?? 'panels/executor-typescript')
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
    ? qualifying
      ? (names?.linux_joined_machine_service.newest ?? 'panels-executor-typescript.service')
      : 'regular-staff-machine.service'
    : mac.job;
const newest_folder =
  system === 'linux' ? INSTALLED_NAMES.linux_home_folder : INSTALLED_NAMES.mac_home_folder;
/** A home from an earlier release moves by itself after its update. */
let moved = false;
/** The home does not move while something else has its new place. */
let place_taken = false;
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
/** The update is over, so the home takes its newest names. Its old folder name still leads there. */
async function home_moves(url: string, ticket_folder: string, machine_id: string) {
  const to = join(home, newest_folder.newest);
  await rmdir(to);
  // A home starts its move only in the first minutes after a start.
  await run(
    'restart-before-move',
    system === 'linux'
      ? ['systemctl', '--user', 'restart', service + '.service']
      : ['/bin/launchctl', 'kickstart', '-k', `gui/${userInfo().uid}/${service}`],
  );
  const answers_until = performance.now() + 120_000;
  while (!(await fetch(url + '/api/health').catch(() => null))?.ok) {
    assert.ok(performance.now() < answers_until, 'The home did not start again');
    await delay(500);
  }
  const list = join(to + '.move', 'move.json');
  const move_ends = async () => {
    const until = performance.now() + 5 * 60_000;
    for (;;) {
      const record = existsSync(list) ? JSON.parse(await readFile(list, 'utf8')) : null;
      if (record?.result) {
        const text = await readFile(join(to + '.move', 'report.txt'), 'utf8');
        return { result: String(record.result), text };
      }
      assert.ok(performance.now() < until, 'The home did not end its move');
      await delay(2_000);
    }
  };
  // Something else has the port of the home while it is away, so it goes back.
  await take_port_of_the_moving_home(join(to + '.move', 'report.txt'));
  const back = await move_ends();
  report.home_way_back = back.text;
  assert.equal(back.result, 'went back', back.text);
  await absent(to);
  await directory_identity(root);
  for (const job of system === 'linux' ? linux_jobs : home_jobs)
    assert.ok(existsSync(start_file(job)), job);
  await check_logins({ joined: 'new', home: 'old' });
  await turns_after_the_move(url, machine_id, 'workspace-after-way-back');
  // The home tries it again only with another release, or without the list of the first try.
  await rm(to + '.move', { recursive: true });
  const { result, text } = await move_ends();
  report.home_move = text;
  assert.equal(result, 'moved', text);
  moved = true;
  assert.equal(await realpath(root), await realpath(to));
  for (const job of system === 'linux' ? linux_jobs : home_jobs) {
    await absent(start_file(job));
    assert.ok(existsSync(start_file(home_job_now(job))), home_job_now(job));
  }
  const response = await fetch(`${url}/api/health?expected_sha=${process.env.GITHUB_SHA}`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.ok(response.ok, `The moved home answers HTTP ${response.status}`);
  assert.ok(existsSync(join(to, ticket_folder)), 'The files of a Ticket moved too');
  // The machine of the home and the joined one must take work again.
  await check_logins({ joined: 'new', home: 'new' });
  await turns_after_the_move(url, machine_id, 'workspace-after-move');
  if (system === 'linux') await check_comeback_lines();
}
/** It gives the port free again when the home goes back. */
async function take_port_of_the_moving_home(move_report: string): Promise<void> {
  const taken = createServer();
  const until = performance.now() + 5 * 60_000;
  for (;;) {
    const listens = await new Promise<boolean>((done, reject) => {
      taken.once('listening', () => done(true));
      taken.once('error', (error: NodeJS.ErrnoException) =>
        error.code === 'EADDRINUSE' ? done(false) : reject(error),
      );
      taken.listen(port, '127.0.0.1');
    });
    taken.removeAllListeners('listening').removeAllListeners('error');
    if (listens) break;
    assert.ok(performance.now() < until, 'The home did not start its move');
    await delay(20);
  }
  while (!(await readFile(move_report, 'utf8')).includes('so it goes back')) {
    assert.ok(performance.now() < until, 'The home did not see that its port is taken');
    await delay(200);
  }
  await new Promise((done) => taken.close(done));
}
/** An invented login of an added Claude account, for the joined Mac and for the home. */
const LOGIN = 'invented-login';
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
      const wanted = (KEYCHAIN_LOGINS === 'copy' ? at[who] : 'old') === name ? LOGIN : '';
      assert.equal(found.stdout.trim(), wanted, `${who}, ${name} name`);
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
async function directory_identity(path: string) {
  const info = await lstat(path, { bigint: true });
  assert.ok(info.isDirectory(), path);
  return { path, device: String(info.dev), inode: String(info.ino) };
}
async function installed_names(ticket: string, conversation: string, file: string) {
  const linux = system === 'linux';
  const directory = join(home, linux ? '.config/systemd/user' : 'Library/LaunchAgents');
  const joined = joined_job_now();
  const joined_root = linux ? linux_join_root : mac.state;
  const labels = [...(linux ? linux_jobs : home_jobs), joined];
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
    const newest = join(home, newest_folder.newest);
    if (place_taken) assert.deepEqual(await readdir(newest), []);
    else await absent(newest);
    // A joined computer takes its new folder in its own update. The old name still leads there.
    const folder = linux
      ? INSTALLED_NAMES.linux_joined_machine_folder
      : INSTALLED_NAMES.mac_joined_machine_data_folder;
    const at = (name: string) => join(home, linux ? '.local/share' : '', name);
    if (joined === joined_job) await absent(at(folder.newest));
    else assert.equal(await realpath(at(folder.earlier[0]!)), await realpath(at(folder.newest)));
    assert.deepEqual(
      (await readdir(directory)).filter(
        (name) => name.startsWith('com.regularstaff.') || name === 'regular-staff-machine.service',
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
      home: await directory_identity(root),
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
  install_attempted = true;
  const installed = await run(
    'first-install',
    [
      'python3',
      bootstrap,
      'home',
      '--port',
      String(port),
      ...(qualifying ? [] : ['--time-zone', 'Asia/Tokyo']),
      '--archive',
      archive,
      '--receipt',
      receipt_path,
      '--revision',
      revision,
      '--isolated-providers',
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
        'Asia/Tokyo',
      );
    } finally {
      record.close();
    }
    report.install_defaults =
      'The selected reporting time zone was saved and no update token was written.';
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
    const launcher = system === 'darwin' ? await installed_mac_launcher(base, mac_now) : undefined;
    const old_names =
      current_candidate &&
      root !== join(home, newest_folder.newest) &&
      service !== INSTALLED_NAMES.home_service.newest;
    if (old_names) {
      await mkdir(join(home, newest_folder.newest));
      place_taken = true;
    }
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
        const observed = await installed_names(ticket, conversation, file);
        assert.equal(await readFile(marker, 'utf8'), conversation);
        if (phase === 'before') original = observed;
        else {
          // Only the job of the joined machine has a new name. It is the last one.
          const others = (seen: typeof observed) => ({ ...seen, starts: seen.starts.slice(0, -1) });
          assert.deepEqual(others(observed), others(original!));
          if (current_candidate)
            assert.equal(
              observed.starts.at(-1)!.label,
              phase === 'after' ? newest_joined_job : original!.starts.at(-1)!.label,
            );
        }
        if (old_names)
          await check_logins({ joined: phase === 'after' ? 'new' : 'old', home: 'old' });
        await writeFile(
          join(evidence, 'names-' + phase + '.json'),
          JSON.stringify(observed, null, 2),
        );
      },
      port,
      service,
      machine_id: named[0].machine_id,
      joined_state,
      joined_label: joined_job_now,
      predecessor: revision,
      async verify_rollback() {
        await launcher?.verify_rollback();
        if (!current_candidate) return;
        if (old_names) await check_logins({ joined: 'old', home: 'old' });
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
    await refuse_duplicate();
    // A manual replay can target two releases that predate the second name.
    if (current_candidate) await check_staff();
    if (system === 'linux') await check_comeback_lines();
    if (old_names)
      await home_moves(`http://127.0.0.1:${port}`, ticket_folder, String(named[0].machine_id));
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
    const jobs =
      system === 'linux'
        ? [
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
    await check_home_port(port);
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
  if (failed) report.result = 'failed';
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
