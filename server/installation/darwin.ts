import { lstat, mkdir, readlink, rename, symlink, unlink } from 'node:fs/promises';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { first_machine_arguments } from './machine.ts';
import { home_service_environment, machine_service_environment } from './environment.ts';
import { read_home_job } from '../environments/updates/darwin/jobs.ts';
import { create_darwin_home_io } from '../environments/updates/darwin/service.ts';
import {
  authenticate_loaded_job,
  launchd_field,
  loaded_job_file,
} from '../environments/updates/darwin/logic/launchd.ts';
import { DARWIN_HOME_POLL_MILLISECONDS } from '../environments/updates/darwin/configuration.ts';
import {
  assert_release_execution,
  ReleaseCommandTimedOut,
} from '../environments/release/process.ts';
import { path_is_within } from '../core/path_containment.ts';
import { every_form, INSTALLED_NAMES } from './names.ts';
import { service_answer } from './service_answer.ts';
import {
  HOME_CLEANUP_TIMEOUT_SECONDS,
  HOME_SERVICE_COMMAND_TIMEOUT_SECONDS,
  HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS,
  HOME_SERVICE_STOP_TIMEOUT_SECONDS,
} from './configuration.ts';
import {
  home_job_file,
  home_jobs,
  home_machine_job,
  home_service_names,
  home_start_files,
  home_update_label,
  login_link,
  mac_job_start,
  MAC_RUNTIME_LAUNCHER_APP,
  MACHINE_SUFFIX,
} from './service_definition.ts';
import type {
  HomeInstallRequest,
  HomeInstallHost,
  HomeMachine,
  HomePart,
  HomePartRole,
  HomePlace,
  HomeServiceControl,
  HomeServicePlan,
  HomeInstallationFile,
  HomeServiceRemoval,
} from './contracts.ts';

/** A null machine environment leaves out the machine code job: the machine already runs it. */
export function darwin_home_jobs(
  request: HomeInstallRequest,
  environment: Readonly<Record<string, string>>,
  machine_environment: Readonly<Record<string, string>> | null,
  host: HomeInstallHost,
  names_app: boolean,
): Record<string, Record<string, unknown>> {
  const { root, service } = request;
  return {
    ...home_jobs(root, service, environment, names_app),
    ...(machine_environment && {
      [service + MACHINE_SUFFIX]: home_machine_job(
        root,
        service + MACHINE_SUFFIX,
        // Until its first update, this folder is a copy of the home package.
        mac_job_start(
          join(root, 'machine/runtime'),
          first_machine_arguments(request, host),
          names_app,
          MAC_RUNTIME_LAUNCHER_APP,
        ),
        machine_environment,
      ),
    }),
  };
}
const darwin_home_labels = (service: string): string[] =>
  home_service_names(service).filter((name) => name !== service + MACHINE_SUFFIX);
function launchctl_seconds(args: readonly string[], observation: boolean): number {
  if (observation) return HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS;
  return args[0] === 'bootout'
    ? HOME_SERVICE_STOP_TIMEOUT_SECONDS
    : HOME_SERVICE_COMMAND_TIMEOUT_SECONDS;
}
export async function create_darwin_home_service(
  request: HomeInstallRequest,
  host: HomeInstallHost,
  machine = true,
  names_app = false,
  define_jobs = darwin_home_jobs,
): Promise<HomeServicePlan> {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(request.service))
    throw new Error('Use a valid launchd label');
  const jobs = define_jobs(
    request,
    await home_service_environment(request, host),
    machine ? await machine_service_environment(request, host) : null,
    host,
    names_app,
  );
  const labels = [
    ...darwin_home_labels(request.service),
    ...(machine ? [request.service + MACHINE_SUFFIX] : []),
  ];
  const machine_index = machine ? labels.length - 1 : -1;
  const files: HomeInstallationFile[] = labels.map((label) => ({
    path: home_job_file(request.root, label),
    content: JSON.stringify(jobs[label]) + '\n',
    mode: 0o600,
    format: 'plist-json',
  }));
  files.push({
    path: join(request.root, 'data/mac-home-installation.json'),
    content:
      JSON.stringify({
        version: 2,
        uid: host.uid,
        root: request.root,
        label: request.service,
        home_plist: files[0]!.path,
        backup_plist: files[1]!.path,
        installer_node: join(request.root, 'app/node/bin/node'),
      }) + '\n',
    mode: 0o600,
  });
  const links = labels.map((label, index) => ({
    path: login_link(host.account_home, label),
    target: files[index]!.path,
  }));
  const domain = `gui/${host.uid}`;
  const attempted: number[] = [];
  const command = (
    args: readonly string[],
    execution: ReleaseExecution,
    observation = false,
    allow_nonzero = false,
  ) =>
    host.command(
      ['/bin/launchctl', ...args],
      execution,
      Math.min(
        launchctl_seconds(args, observation),
        execution.deadline === null ? Infinity : execution.deadline - performance.now() / 1000,
      ),
      allow_nonzero,
    );
  const missing = (result: { code: number; stderr: string }) =>
    result.code !== 0 && result.stderr.includes('Could not find service');
  const start = async (index: number, execution: ReleaseExecution) => {
    attempted.push(index);
    await command(['bootstrap', domain, files[index]!.path], execution);
  };
  return {
    files,
    links,
    async preflight(execution) {
      for (let index = 0; index < labels.length; index++) {
        try {
          await lstat(links[index]!.path);
          throw new Error(`The LaunchAgent file already exists: ${labels[index]}`);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        const result = await command(
          ['print', domain + '/' + labels[index]],
          execution,
          true,
          true,
        );
        if (!missing(result))
          throw new Error(`The LaunchAgent exists or cannot be inspected: ${labels[index]}`);
      }
    },
    start_home: (execution) => start(0, execution),
    async start_machine(execution) {
      if (machine_index < 0) throw new Error('This home plan has no machine code service');
      await start(machine_index, execution);
    },
    async start_auxiliaries(execution) {
      for (const index of [1, 2, 3]) await start(index, execution);
    },
    async stop(execution, assert_owned) {
      const scope = {
        ...execution,
        deadline: Math.min(
          execution.deadline ?? Infinity,
          performance.now() / 1000 + HOME_CLEANUP_TIMEOUT_SECONDS,
        ),
      };
      const io = create_darwin_home_io(scope, host.environment, {
        command: (argv, budget, seconds, allow_nonzero) =>
          host.command(
            argv,
            budget,
            Math.min(seconds, scope.deadline - performance.now() / 1000),
            allow_nonzero,
          ),
        uid: host.uid,
        account_home: host.account_home,
      });
      for (const index of [...attempted].sort((a, b) =>
        a === machine_index ? -1 : b === machine_index ? 1 : b - a,
      )) {
        assert_release_execution(scope);
        const label = labels[index]!,
          path = files[index]!.path;
        await assert_owned(path);
        const plist = await read_home_job(path, io, scope);
        if (!isDeepStrictEqual(plist, jobs[label]))
          throw new Error(`The LaunchAgent definition changed after creation: ${label}`);
        await assert_owned(path);
        const result = await command(['print', domain + '/' + label], scope, true, true);
        if (missing(result)) continue;
        await assert_owned(path);
        if (result.code !== 0)
          throw new Error(`The LaunchAgent no longer belongs to this installation: ${label}`);
        authenticate_loaded_job(
          result.stdout,
          path,
          plist,
          Object.keys(plist.EnvironmentVariables),
          realpathSync,
        );
        await command(['bootout', domain + '/' + label], scope);
        for (;;) {
          assert_release_execution(scope);
          await assert_owned(path);
          const after = await command(['print', domain + '/' + label], scope, true, true);
          assert_release_execution(scope);
          if (missing(after)) break;
          if (after.code !== 0)
            throw new Error(`Cannot confirm that the new LaunchAgent stopped: ${label}`);
          await assert_owned(path);
          authenticate_loaded_job(
            after.stdout,
            path,
            plist,
            Object.keys(plist.EnvironmentVariables),
            realpathSync,
          );
          await pause(
            Math.min(
              DARWIN_HOME_POLL_MILLISECONDS,
              Math.max(0, (scope.deadline - performance.now() / 1000) * 1000),
            ),
            undefined,
            { signal: scope.signal },
          );
        }
      }
    },
  };
}
/** One launchd job, and the two places of its plist. */
interface LoginJob {
  readonly label: string;
  /** The path in the login folder. */
  readonly login: string;
  /** The plist in the home's folder. */
  readonly stored: string;
  /** Without a link, the login folder holds the plist itself. Turn off then moves it to `stored`. */
  readonly linked: boolean;
  /** Where the job works. Null for a job that names no folder. */
  readonly folder: string | null;
}
const darwin_home_login_jobs = (root: string, service: string, account_home: string): LoginJob[] =>
  darwin_home_labels(service).map((label) => ({
    label,
    login: login_link(account_home, label),
    stored: home_job_file(root, label),
    linked: true,
    folder: root,
  }));
/** Reads and stops jobs. A job of another installation is an error, never a target. */
function darwin_login_jobs(host: HomeInstallHost, execution: ReleaseExecution) {
  const domain = `gui/${host.uid}`;
  const command = (args: readonly string[], observation = false, allow_nonzero = false) =>
    host.command(
      ['/bin/launchctl', ...args],
      execution,
      Math.min(
        launchctl_seconds(args, observation),
        execution.deadline === null ? Infinity : execution.deadline - performance.now() / 1000,
      ),
      allow_nonzero,
    );
  const at_login = async (job: LoginJob): Promise<boolean> => {
    try {
      const info = await lstat(job.login);
      if (
        job.linked
          ? info.isSymbolicLink() && (await readlink(job.login)) === job.stored
          : info.isFile()
      )
        return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    throw new Error(`The LaunchAgent belongs to another installation: ${job.label}`);
  };
  const loaded = async (job: LoginJob): Promise<boolean> => {
    const { code, stdout } = await service_answer(
      command(['print', domain + '/' + job.label], true, true),
      (result) => result.code === 0 || result.stderr.includes('Could not find service'),
      execution,
    );
    if (code !== 0) return false;
    if (
      ![job.stored, job.login].includes(loaded_job_file(stdout, job.login)) ||
      (job.folder !== null && launchd_field(stdout, 'working directory') !== job.folder)
    )
      throw new Error(`The LaunchAgent belongs to another installation: ${job.label}`);
    return true;
  };
  return {
    at_login,
    loaded,
    /** False when launchd still has the job after the stop limit. */
    async stop(job: LoginJob): Promise<boolean> {
      if (!(await loaded(job))) return true;
      assert_release_execution(execution);
      const until = performance.now() / 1000 + HOME_SERVICE_STOP_TIMEOUT_SECONDS;
      try {
        // launchctl can fail with "in progress" while the job still ends.
        await command(['bootout', domain + '/' + job.label], false, true);
      } catch (error) {
        if (!(error instanceof ReleaseCommandTimedOut)) throw error;
        return !(await loaded(job));
      }
      // launchd lists the job until its last process ended.
      while (await loaded(job)) {
        if (performance.now() / 1000 >= until) return false;
        assert_release_execution(execution);
        await pause(DARWIN_HOME_POLL_MILLISECONDS, undefined, { signal: execution.signal });
      }
      return true;
    },
    async start(job: LoginJob): Promise<void> {
      if (await loaded(job)) return;
      assert_release_execution(execution);
      try {
        await command(['bootstrap', domain, job.linked ? job.stored : job.login]);
      } catch (error) {
        // This fails with its own error when launchd is gone.
        await loaded(job);
        throw error;
      }
    },
  };
}
const cleanup_scope = (execution: ReleaseExecution): ReleaseExecution => ({
  ...execution,
  deadline: Math.min(
    execution.deadline ?? Infinity,
    performance.now() / 1000 + HOME_CLEANUP_TIMEOUT_SECONDS,
  ),
});
/**
 * Boot out and remove the LaunchAgents of a moved home that did not take over. A job belongs to
 * `root` only when its descriptor is the root's own plist and it works in `root`. It never
 * names the machine code job.
 */
export const remove_darwin_home_service: HomeServiceRemoval = async (
  root,
  service,
  host,
  execution,
) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(service)) throw new Error('Use a valid launchd label');
  const scope = cleanup_scope(execution);
  const jobs = darwin_login_jobs(host, scope);
  const links: string[] = [],
    loaded: LoginJob[] = [];
  for (const job of darwin_home_login_jobs(root, service, host.account_home)) {
    if (await jobs.at_login(job)) links.push(job.login);
    if (await jobs.loaded(job)) loaded.push(job);
  }
  for (const job of loaded.reverse())
    if (!(await jobs.stop(job)))
      throw new Error(`Cannot confirm that the moved home LaunchAgent stopped: ${job.label}`);
  for (const link of links) {
    assert_release_execution(scope);
    await unlink(link);
  }
};

const present = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const names_of = (folder: string): string[] => (present(folder) ? readdirSync(folder) : []);
/** The text of a value in a plist. */
const plist_text = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function plist_environment(plist: string): Record<string, string> {
  const values =
    /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(plist)?.[1] ?? '';
  const plain = (text: string) =>
    text.replace(
      /&(lt|gt|quot|apos|amp);/g,
      (_, name: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]!,
    );
  return Object.fromEntries(
    [...values.matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)].map(
      ([, name, value]) => [plain(name!), plain(value!)],
    ),
  );
}
/** The job of a home update has the name of its attempt, and its login link has a fixed name. */
function darwin_update_job(home: HomePlace, account_home: string): LoginJob | null {
  const stored = join(home.root, 'data/update-agent/installer.plist');
  if (!present(stored)) return null;
  const label = /<key>Label<\/key>\s*<string>([^<]+)</.exec(readFileSync(stored, 'utf8'))?.[1];
  if (!label?.startsWith(home.service + '.update-'))
    throw new Error(`The job of the last update belongs to another installation: ${stored}`);
  return {
    label,
    login: login_link(account_home, home_update_label(home.service)),
    stored,
    linked: true,
    folder: join(home.root, 'data'),
  };
}
function darwin_machine_jobs(
  home: HomePlace,
  machine: HomeMachine,
  account_home: string,
): { role: HomePartRole; job: LoginJob }[] {
  const stored_here = (label: string) => home_job_file(home.root, label);
  const login_folder = dirname(login_link(account_home, ''));
  const found: { role: HomePartRole; job: LoginJob }[] = [];
  if (machine.installed_with === null) {
    // The start file of a home that is off is only in the folder of the home.
    for (const label of every_form(INSTALLED_NAMES.mac_joined_machine_job)) {
      const login = login_link(account_home, label);
      const job = { label, login, stored: stored_here(label), linked: false, folder: null };
      if (present(login) || present(job.stored)) found.push({ role: 'machine', job });
    }
  } else {
    const { root, service } = machine.installed_with;
    const label = service + MACHINE_SUFFIX,
      stored = home_job_file(root, label);
    if (present(stored))
      found.push({
        role: 'machine',
        job: {
          label,
          login: login_link(account_home, label),
          stored,
          linked: true,
          folder: join(root, 'machine'),
        },
      });
  }
  const updates = plist_text(join(machine.root, 'updates'));
  const labels = new Set<string>();
  for (const folder of [login_folder, dirname(stored_here(''))])
    for (const name of names_of(folder))
      if (
        name.endsWith('.plist') &&
        every_form(INSTALLED_NAMES.machine_update_job_prefix).some((form) =>
          name.startsWith(form),
        ) &&
        readFileSync(join(folder, name), 'utf8').includes(`<string>${updates}</string>`)
      )
        labels.add(name.slice(0, -'.plist'.length));
  for (const label of labels)
    found.push({
      role: 'machine_update',
      job: {
        label,
        login: login_link(account_home, label),
        stored: stored_here(label),
        linked: false,
        folder: null,
      },
    });
  return found;
}
/** Off means that the login folder has no file of the home and launchd has no job of it. */
export function darwin_home_control(
  host: HomeInstallHost,
  execution: ReleaseExecution,
): HomeServiceControl {
  const jobs = darwin_login_jobs(host, execution);
  const known = new Map<string, LoginJob>();
  const job_of = (part: HomePart) => known.get(part.name)!;
  return {
    async parts(home) {
      const update = darwin_update_job(home, host.account_home);
      const found: { role: HomePartRole; job: LoginJob }[] = [
        ...darwin_home_login_jobs(home.root, home.service, host.account_home)
          .filter((job) => present(job.stored))
          .map((job) => ({
            role: job.label === home.service ? ('home' as const) : ('schedule' as const),
            job,
          })),
        ...home.machines.flatMap((machine) =>
          darwin_machine_jobs(home, machine, host.account_home),
        ),
        ...(update === null ? [] : [{ role: 'home_update' as const, job: update }]),
      ];
      const parts: HomePart[] = [];
      for (const { role, job } of found) {
        known.set(job.label, job);
        parts.push({
          role,
          name: job.label,
          at_login: await jobs.at_login(job),
          runs: await jobs.loaded(job),
        });
      }
      return parts;
    },
    async leave_login(part) {
      const job = job_of(part);
      if (!(await jobs.at_login(job))) return;
      assert_release_execution(execution);
      await (job.linked ? unlink(job.login) : rename(job.login, job.stored));
    },
    async stop(part) {
      await jobs.stop(job_of(part));
    },
    async enter_login(part) {
      const job = job_of(part);
      if (await jobs.at_login(job)) return;
      assert_release_execution(execution);
      await mkdir(dirname(job.login), { recursive: true });
      await (job.linked ? symlink(job.stored, job.login) : rename(job.stored, job.login));
    },
    start: (part) => jobs.start(job_of(part)),
    async start_files(home) {
      // A job of a home is a link in the login folder, and turn off took it away. The proof is the
      // place that it leads to, so it does not matter which program the job starts.
      const own: string[] = [],
        unsure: string[] = [];
      for (const { path, inside_home } of home_start_files({
        system: 'darwin',
        account_home: host.account_home,
        root: home.root,
        service: home.service,
      })) {
        if (inside_home || !present(path)) continue;
        const target = await readlink(path).catch(() => '');
        (path_is_within(home.root, target) ? own : unsure).push(path);
      }
      return { own, comeback_units: [], unsure };
    },
    async environment(home, part) {
      const file = home_job_file(
        home.root,
        home.service + (part === 'machine' ? MACHINE_SUFFIX : ''),
      );
      return present(file) ? plist_environment(readFileSync(file, 'utf8')) : {};
    },
    // launchd reads the login folder only at login.
    forget_files: async () => {},
  };
}
