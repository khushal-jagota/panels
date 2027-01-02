/** The service that moves a home. It is not a part of the home, so the stop of the home does not end it. */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { atomic_write_json, replace_existing_text } from '../environments/updates/attempts.ts';
import { plist } from '../executor/machine/platform.ts';
import {
  HOME_SERVICE_COMMAND_TIMEOUT_SECONDS,
  HOME_SERVICE_STOP_TIMEOUT_SECONDS,
} from './configuration.ts';
import type { HomeInstallHost } from './contracts.ts';
import { darwin_login_jobs } from './darwin.ts';
import type { HomeControlDependencies } from './home_control.ts';
import type { HomeMoveDependencies, HomeMovePlan } from './home_move.ts';
import { ask_way_back, HOME_MOVE_RECORD, read_home_move, write_home_move } from './home_move.ts';
import { home_move_folder, INSTALLED_NAMES } from './names.ts';
import {
  home_job_file,
  login_link,
  mac_job_start,
  unit_command,
  unit_directory,
} from './service_definition.ts';

type Host = Pick<HomeInstallHost, 'system' | 'account_home'>;
export function home_move_service({ system, account_home }: Host): { name: string; path: string } {
  const { newest } = INSTALLED_NAMES.home_move_service;
  return system === 'darwin'
    ? { name: newest, path: login_link(account_home, newest) }
    : { name: newest + '.service', path: join(unit_directory(account_home), newest + '.service') };
}
/** The program is in the home, and the home is at one of two places while it moves. */
const command = ({ root }: HomeMovePlan, folder: string) => [
  '/bin/sh',
  '-c',
  'for root in "$1" "$2"; do node="$root/app/node/bin/node"; ' +
    '[ -x "$node" ] && exec "$node" "$root/app/server/installation/home_move_main.ts" "$3"; done; exit 1',
  'regular-staff-home-move',
  root.to,
  root.from,
  folder,
];
export function home_move_definition(
  plan: HomeMovePlan,
  folder: string,
  { system }: Host,
  names_app = false,
): string {
  const { newest } = INSTALLED_NAMES.home_move_service;
  if (system === 'darwin')
    return plist({
      Label: newest,
      ...mac_job_start(join(plan.root.from, 'app'), command(plan, folder), names_app),
      LimitLoadToSessionType: 'Aqua',
      RunAtLoad: true,
      // It ends without a failure only when a home works.
      KeepAlive: { SuccessfulExit: false },
      ThrottleInterval: 10,
      StandardOutPath: join(folder, 'program.log'),
      StandardErrorPath: join(folder, 'program.log'),
    });
  return [
    '[Unit]',
    'Description=Regular Staff moves its home to its new folder',
    'StartLimitIntervalSec=0',
    '',
    '[Service]',
    'Type=simple',
    'UnsetEnvironment=NODE_OPTIONS NODE_PATH LD_PRELOAD LD_LIBRARY_PATH',
    'ExecStart=' + unit_command(command(plan, folder)),
    // It ends without a failure only when a home works.
    'Restart=on-failure',
    'RestartSec=10',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}
/** A Mac home from an earlier installer has jobs that name no app, and the job of the move is like them. */
const home_names_app = (root: string, service: string, { system }: Host) =>
  system === 'darwin' &&
  readFileSync(home_job_file(root, service), 'utf8').includes(
    '<key>AssociatedBundleIdentifiers</key>',
  );
export async function start_home_move(
  plan: HomeMovePlan,
  revision: string,
  host: HomeInstallHost,
  execution: ReleaseExecution,
): Promise<void> {
  const folder = home_move_folder(plan.folders[0]!.to);
  await or_as_before(folder, host, execution, async () => {
    write_home_move(plan, revision);
    const names_app = home_names_app(plan.root.from, plan.service.from, host);
    await start_service(plan, folder, host, execution, names_app);
  });
}
/** The way back after a move that worked. */
export async function start_home_way_back(
  folder: string,
  control: HomeControlDependencies,
): Promise<void> {
  const { host, execution } = control;
  await or_as_before(folder, host, execution, async () => {
    const plan = await ask_way_back(folder, control);
    const names_app = home_names_app(plan.root.to, plan.service.to, host);
    await start_service(plan, folder, host, execution, names_app);
  });
}
/** A list without a service would hold the agents of the home, and a service would move it at the next login. */
async function or_as_before(
  folder: string,
  host: HomeInstallHost,
  execution: ReleaseExecution,
  start: () => Promise<void>,
): Promise<void> {
  const { name, path } = home_move_service(host);
  const had_folder = existsSync(folder);
  const record = read_home_move(folder);
  const file = existsSync(path) ? readFileSync(path, 'utf8') : null;
  try {
    await start();
  } catch (error) {
    if (record !== null) atomic_write_json(join(folder, HOME_MOVE_RECORD), record);
    else
      rmSync(had_folder ? join(folder, HOME_MOVE_RECORD) : folder, {
        recursive: true,
        force: true,
      });
    if (file !== null) replace_existing_text(path, file);
    else if (existsSync(path)) {
      // The answer can also be missing here. Without its file, the service starts nothing.
      if (host.system === 'linux')
        await unit_control(host, execution)
          .disable(name)
          .catch(() => {});
      rmSync(path, { force: true });
    }
    throw error;
  }
}
async function start_service(
  plan: HomeMovePlan,
  folder: string,
  host: HomeInstallHost,
  execution: ReleaseExecution,
  names_app: boolean,
): Promise<void> {
  const { name, path } = home_move_service(host);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  replace_existing_text(path, home_move_definition(plan, folder, host, names_app));
  const run = (...argv: string[]) =>
    host.command(argv, execution, HOME_SERVICE_COMMAND_TIMEOUT_SECONDS);
  /** The command can fail after the service started. */
  const or_it_runs = async (start: Promise<unknown>, runs: () => Promise<boolean>) => {
    try {
      await start;
    } catch (error) {
      if (!(await runs().catch(() => false))) throw error;
    }
  };
  if (host.system === 'darwin') {
    // launchd keeps a job that ended until a `bootout` or a logout, and refuses it a second time.
    const jobs = darwin_login_jobs(host, execution);
    const job = { label: name, login: path, stored: path, linked: false, folder: null };
    if (!(await jobs.stop(job))) throw new Error('The program of the last move does not end.');
    await or_it_runs(jobs.start(job), () => jobs.loaded(job));
    return;
  }
  await run('systemctl', '--user', 'daemon-reload');
  await run('systemctl', '--user', 'enable', name);
  await or_it_runs(run('systemctl', '--user', 'start', '--no-block', name), () =>
    unit_control(host, execution).works(name),
  );
}

/** Units that a person made beside a home. A Mac has none. */
export function unit_control(
  host: HomeInstallHost,
  execution: ReleaseExecution,
): HomeMoveDependencies['other_units'] & {
  disable(name: string): Promise<void>;
  works(name: string): Promise<boolean>;
} {
  const run = (args: readonly string[], seconds = HOME_SERVICE_COMMAND_TIMEOUT_SECONDS) =>
    host.command(['systemctl', '--user', ...args], execution, seconds, true);
  const must = async (args: readonly string[], seconds?: number) => {
    const { code, stderr } = await run(args, seconds);
    if (code !== 0) throw new Error(stderr.trim() || `systemctl ${args.join(' ')} failed.`);
  };
  const enabled = async (name: string) =>
    (await run(['is-enabled', name])).stdout.trim() === 'enabled';
  const runs = async (name: string) =>
    ['active', 'activating', 'reloading'].includes((await run(['is-active', name])).stdout.trim());
  return {
    async state(name) {
      // A oneshot service at work ends by itself, and its start waits for that end.
      const shown = await run(['show', name, '--property=Type', '--property=ActiveState']);
      const at_work =
        /^Type=oneshot$/m.test(shown.stdout) && !/^ActiveState=active$/m.test(shown.stdout);
      return { enabled: await enabled(name), runs: !at_work && (await runs(name)) };
    },
    async stop(name) {
      if (await enabled(name)) await must(['disable', name]);
      if (await runs(name)) await must(['stop', name], HOME_SERVICE_STOP_TIMEOUT_SECONDS);
    },
    async start(name, was) {
      if (was.enabled) await must(['enable', name]);
      if (was.runs) await must(['start', name]);
    },
    async forget(names) {
      for (const name of names) await run(['reset-failed', name]);
    },
    disable: (name) => must(['disable', name]),
    works: runs,
  };
}
