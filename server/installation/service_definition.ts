/**
 * The one description of what the operating system starts and stops for a home and for a joined
 * machine. The systemd units and the launchd jobs both come from it, at the first install, at a
 * join and at each update.
 */
import { newest_setting, with_both_setting_names } from '../core/setting_names.ts';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { UNIT_TIMEOUT_STOP_SECONDS } from '../lifecycle/configuration.ts';
import { every_form, INSTALLED_NAMES } from './names.ts';
import { WORKER_LAUNCHER_MODE } from '../platform_runtime/darwin/launchd/configuration.ts';

export type ServiceSystem = 'linux' | 'darwin';
interface RestartRule {
  readonly after: 'any exit' | 'a failure';
  readonly wait_seconds: number;
}
/**
 * A joined machine restarts only after a failure, so a planned stop of its machine code stays
 * stopped. The home always brings its own machine code back.
 */
const RESTART = {
  home: { after: 'any exit', wait_seconds: 5 },
  home_machine: { after: 'any exit', wait_seconds: 5 },
  joined_machine: { after: 'a failure', wait_seconds: 10 },
} as const satisfies Record<string, RestartRule>;

type Schedule =
  { readonly hour: number; readonly minute: number } | { readonly every_seconds: number };
interface ScheduledJob {
  readonly name: string;
  readonly description: string;
  readonly timer_description: string;
  readonly schedule: Schedule;
  /** The `staff` command that the job runs once. */
  readonly arguments: (root: string) => readonly string[];
  readonly start_seconds?: number;
}
const SCHEDULED_JOBS: readonly ScheduledJob[] = [
  {
    name: 'backup',
    description: 'Regular Staff home backup',
    timer_description: 'Daily Regular Staff home backup',
    schedule: { hour: 2, minute: 30 },
    arguments: (root) => [
      'environment',
      'backup-current',
      '--source-db',
      join(root, 'data/planner.db'),
      '--backup-dir',
      join(root, 'data/backups'),
      '--current-app',
      join(root, 'app'),
    ],
  },
  {
    name: 'maintenance',
    description: 'Regular Staff home maintenance',
    timer_description: 'Daily Regular Staff home maintenance',
    schedule: { hour: 3, minute: 15 },
    arguments: () => ['environment', 'cleanup', '--apply'],
  },
  {
    name: 'stall-watchdog',
    description: 'Regular Staff home stall watchdog',
    timer_description: 'Run the Regular Staff home stall watchdog every 30 seconds',
    schedule: { every_seconds: 30 },
    arguments: (root) => [
      'stalls',
      'watchdog',
      '--db',
      join(root, 'data/planner.db'),
      '--state-dir',
      join(root, 'data/stall-watchdog'),
    ],
    start_seconds: 300,
  },
];
export const SCHEDULED_SUFFIXES: readonly string[] = SCHEDULED_JOBS.map((job) => '.' + job.name);
export const MACHINE_SUFFIX = '.machine';

// --- systemd ---------------------------------------------------------------------------------

/** A joined machine can have a quoted or unquoted root, including systemd home and percent specifiers. */
export function linux_machine_root(unit: string, home: string): string | undefined {
  return /^Environment="?PLAN_EXECUTOR_ROOT=(.*?)"?$/m
    .exec(unit)?.[1]
    ?.replace(/%([%h])/g, (_, code) => (code === 'h' ? home : '%'));
}

/** One quoted unit value. `%` starts a systemd specifier, so a literal one is doubled. */
export function unit_value(value: string): string {
  if (/[\x00-\x1f\x7f]/.test(value))
    throw new Error('Unit values cannot contain control characters');
  return JSON.stringify(value.replaceAll('%', '%%'));
}
/** systemd replaces `$` in each argument, but not in the path of the program itself. */
export function unit_command(argv: readonly string[]): string {
  return argv
    .map((value, index) => unit_value(index === 0 ? value : value.replaceAll('$', () => '$$')))
    .join(' ');
}
const environment_line = ([name, value]: [string, string | undefined]) =>
  'Environment=' + unit_value(`${name}=${value}`);
export function environment_lines(environment: Readonly<Record<string, string>>): string[] {
  return Object.entries(with_both_setting_names(environment)).map(environment_line);
}
/** The installed unit holds the ports, paths and keys of its own home. They stay as written. */
export function installed_environment_lines(unit: string): string[] {
  return [...unit.matchAll(/^[ \t]*(?:Environment|EnvironmentFile)[ \t]*=(?:.*\\\n)*.*$/gm)].map(
    ([line]) => line,
  );
}
/** Each `NAME=value` of an `Environment` statement, as systemd splits it. */
function assignments(statement: string): { name: string; value: string }[] {
  const words = statement
    .slice(statement.indexOf('=') + 1)
    .replaceAll('\\\n', ' ')
    .matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\S+)/g);
  return [...words].flatMap(([, double, single, plain]) => {
    const text = (double ?? single ?? plain!).replace(/\\(.)/g, (whole, sign) =>
      /["'\\]/.test(sign) ? sign : (JSON.parse(`"${whole}"`) as string),
    );
    const at = text.indexOf('=');
    return at > 0 ? [{ name: text.slice(0, at), value: text.slice(at + 1) }] : [];
  });
}
const STATEMENT = /^[ \t]*Environment[ \t]*=(?:.*\\\n)*.*$/gm;
/** The variables that the `Environment` lines of a unit set. The last line for a name counts. */
export function unit_environment(unit: string, account_home: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [statement] of unit.matchAll(STATEMENT))
    for (const { name, value } of assignments(statement))
      found[name] = value.replace(/%([%h])/g, (_, code) => (code === 'h' ? account_home : '%'));
  return found;
}
/** The variables that a job of launchd sets. */
export function plist_environment(plist: string): Record<string, string> {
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
/** The lines of an installed unit, with each of our settings under both of its names. */
export function environment_lines_with_both_names(unit: string, account_home: string): string[] {
  const now = unit_environment(unit, account_home);
  const both = with_both_setting_names(now);
  const changed = Object.entries(both).filter(([name, value]) => now[name] !== value);
  const gone = Object.keys(now).filter((name) => both[name] === undefined);
  return [
    ...installed_environment_lines(unit).filter(
      (line) =>
        !changed.some(([name]) => new RegExp(`^Environment="?${name}=`).test(line)) &&
        !gone.some((name) => new RegExp(`^Environment="?${name}=`).test(line)),
    ),
    ...changed.map(environment_line),
  ];
}
/** A file that a person put beside a unit. It gets no stamp, which would hide that of the unit. */
export function addition_with_newest_names(text: string): string {
  const present = new Set(Object.keys(unit_environment(text, '')));
  return text.replace(STATEMENT, (statement) => {
    const renamed = assignments(statement)
      .map(({ name, value }) => ({ name, newest: newest_setting(name), value }))
      .filter(({ name, newest }) => newest !== name && !present.has(newest));
    // The value keeps the `%` codes of systemd as the person wrote them.
    return [
      statement,
      ...renamed.map(({ newest, value }) => 'Environment=' + JSON.stringify(`${newest}=${value}`)),
    ].join('\n');
  });
}
function working_directory_line(path: string): string {
  if (/[\x00-\x1f\x7f]/.test(path))
    throw new Error('Unit values cannot contain control characters');
  return `WorkingDirectory=${path.replaceAll('%', '%%')}`;
}
/** Older units spell the account folder as systemd's `%h`. */
export function unit_works_in(unit: string, path: string, account_home: string): boolean {
  return unit
    .split('\n')
    .some(
      (line) =>
        line.replace(/%[%h]/g, (part) => (part === '%h' ? account_home : '%')) ===
        'WorkingDirectory=' + path,
    );
}
function restart_lines(rule: RestartRule): string[] {
  return [
    `Restart=${rule.after === 'any exit' ? 'always' : 'on-failure'}`,
    `RestartSec=${rule.wait_seconds}`,
    `TimeoutStopSec=${UNIT_TIMEOUT_STOP_SECONDS}`,
    'Delegate=yes',
  ];
}
function long_running_unit(description: string, service: readonly string[]): string {
  return [
    '[Unit]',
    `Description=${description}`,
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...service,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}
const PRIVATE_TMP = 'PrivateTmp=yes';
/**
 * On Ubuntu 24.04 a home with a private temporary folder cannot open `/`, so it cannot send the
 * file of a message to a joined machine. A new home does without it. A home that runs with it
 * keeps it.
 */
export const has_private_tmp = (unit: string): boolean => unit.split('\n').includes(PRIVATE_TMP);
function home_unit(root: string, environment: readonly string[], private_tmp: boolean): string {
  return long_running_unit('Regular Staff home', [
    working_directory_line(root),
    ...environment,
    'ExecStart=' + unit_command([join(root, 'app/bin/panels-launcher'), 'serve']),
    // The home ends its own processes in order. A signal from systemd to each of them would end a
    // sign-in renewal before the program of an agent saves it.
    'KillMode=mixed',
    ...restart_lines(RESTART.home),
    'NoNewPrivileges=yes',
    ...(private_tmp ? [PRIVATE_TMP] : []),
    // When memory runs out, Linux ends tools and agents before the home.
    'OOMPolicy=continue',
    'OOMScoreAdjust=-500',
    'MemoryAccounting=yes',
    'MemoryLow=1G',
    'CPUWeight=100',
  ]);
}
const UNSET_LOADER_ENVIRONMENT =
  'UnsetEnvironment=NODE_OPTIONS NODE_PATH LD_PRELOAD LD_LIBRARY_PATH';
/** The machine code of the server's own machine. */
export function home_machine_unit(
  root: string,
  command: readonly string[],
  environment: readonly string[],
): string {
  return long_running_unit('Regular Staff machine code', [
    working_directory_line(join(root, 'machine')),
    ...environment,
    UNSET_LOADER_ENVIRONMENT,
    'ExecStart=' + unit_command(command),
    'KillMode=control-group',
    ...restart_lines(RESTART.home_machine),
  ]);
}
export function joined_machine_unit(
  command: readonly string[],
  environment: readonly string[],
): string {
  return long_running_unit('Regular Staff extra machine', [
    'UMask=0077',
    ...environment,
    UNSET_LOADER_ENVIRONMENT,
    'ExecStart=' + unit_command(command),
    'KillMode=mixed',
    ...restart_lines(RESTART.joined_machine),
  ]);
}
function scheduled_unit(job: ScheduledJob, root: string, environment: readonly string[]): string {
  return [
    '[Unit]',
    `Description=${job.description}`,
    '',
    '[Service]',
    'Type=oneshot',
    working_directory_line(root),
    ...environment,
    'ExecStart=' + unit_command([join(root, 'app/bin/panels'), ...job.arguments(root)]),
    'KillMode=control-group',
    `TimeoutStopSec=${UNIT_TIMEOUT_STOP_SECONDS}`,
    ...(job.start_seconds === undefined ? [] : [`TimeoutStartSec=${job.start_seconds}`]),
    '',
  ].join('\n');
}
function timer_unit(job: ScheduledJob, service: string): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const when = job.schedule;
  return [
    '[Unit]',
    `Description=${job.timer_description}`,
    '',
    '[Timer]',
    ...('every_seconds' in when
      ? ['OnBootSec=60s', `OnUnitActiveSec=${when.every_seconds}s`, 'AccuracySec=5s']
      : [`OnCalendar=*-*-* ${two(when.hour)}:${two(when.minute)}:00`, 'Persistent=true']),
    `Unit=${service}.${job.name}.service`,
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
  ].join('\n');
}
/** The home's own units by file name, without its machine code. */
export function home_units(
  root: string,
  service: string,
  environment: readonly string[],
  private_tmp = false,
): Record<string, string> {
  return {
    [service + '.service']: home_unit(root, environment, private_tmp),
    ...Object.fromEntries(
      SCHEDULED_JOBS.flatMap((job) => [
        [`${service}.${job.name}.service`, scheduled_unit(job, root, environment)],
        [`${service}.${job.name}.timer`, timer_unit(job, service)],
      ]),
    ),
  };
}

// --- launchd ---------------------------------------------------------------------------------

export interface LaunchJob {
  readonly [key: string]:
    string | number | boolean | string[] | Record<string, string | boolean | number>;
  readonly Label: string;
  readonly ProgramArguments: string[];
  readonly EnvironmentVariables: Record<string, string>;
}
/** In a package of the machine code. Our team signed it, and it only starts programs. */
export const MAC_RUNTIME_LAUNCHER_APP = `launcher/${INSTALLED_NAMES.mac_joined_machine_app.newest}`;
/** The Messages helper has its own place, so macOS can ask for its permissions. */
export const MAC_RUNTIME_MESSAGES_HELPER = 'launcher/Regular Staff Messages Helper.app';
/**
 * The same in a package of the home. It comes signed from an earlier release (`mac_start_program.zip`),
 * and an installed home checks that its jobs start this file, so it keeps the name of that release.
 */
export const MAC_HOME_LAUNCHER_APP = `launcher/${INSTALLED_NAMES.mac_joined_machine_app.earlier[0]!}`;
export const MAC_LAUNCHER_PROGRAM = 'Regular Staff Computer';
/** The file that starts in a signed launcher, of this release or an earlier one. */
export const mac_launcher_program = (app: string) =>
  join(
    app,
    'Contents/MacOS',
    INSTALLED_NAMES.mac_joined_machine_app.earlier.some((name) => name === basename(app))
      ? 'Panels'
      : MAC_LAUNCHER_PROGRAM,
  );
export const mac_start_program = (package_root: string, app: string = MAC_HOME_LAUNCHER_APP) =>
  mac_launcher_program(join(package_root, app));
/**
 * Login Items shows the jobs of a home as one row with the name of the app. For that, each job
 * names the app, under each of its IDs, and starts through the signed program. A home from an earlier installer has no such
 * jobs, and an update keeps its form.
 */
export function names_mac_app(job: Readonly<Record<string, unknown>>): boolean {
  const apps = job.AssociatedBundleIdentifiers;
  return (
    Array.isArray(apps) &&
    every_form(INSTALLED_NAMES.mac_app_identifier).some((form) => apps.includes(form))
  );
}
/** What a job runs and which app it names. */
type MacJobStart =
  | { AssociatedBundleIdentifiers: string[]; ProgramArguments: string[] }
  | { ProgramArguments: string[] };
export const mac_job_start = (
  package_root: string,
  command: readonly string[],
  names_app: boolean,
  app?: string,
): MacJobStart =>
  names_app
    ? {
        AssociatedBundleIdentifiers: every_form(INSTALLED_NAMES.mac_app_identifier),
        ProgramArguments: [mac_start_program(package_root, app), WORKER_LAUNCHER_MODE, ...command],
      }
    : { ProgramArguments: [...command] };
/** The `staff` program of a job of the home, or null for a job with parts of both forms. */
export function home_job_program(
  root: string,
  job: Readonly<Record<string, unknown>> & { readonly ProgramArguments: readonly string[] },
): string | null {
  if (!names_mac_app(job)) return job.ProgramArguments[0] ?? null;
  const [program, mode, panels] = job.ProgramArguments;
  return program === mac_start_program(join(root, 'app')) && mode === WORKER_LAUNCHER_MODE
    ? (panels ?? null)
    : null;
}
const launch_policy = (environment: Readonly<Record<string, string>>) => ({
  EnvironmentVariables: with_both_setting_names({ ...environment }),
  LimitLoadToSessionType: 'Aqua',
  // launchd kills what remains after this. Its own default is far shorter than one server stop.
  ExitTimeOut: UNIT_TIMEOUT_STOP_SECONDS,
});
const launch_restart = (rule: RestartRule) => ({
  RunAtLoad: true,
  KeepAlive: rule.after === 'any exit' ? true : { SuccessfulExit: false },
  ThrottleInterval: rule.wait_seconds,
});
const launch_logs = (root: string, name: string) => ({
  StandardOutPath: join(root, 'logs', name + '.stdout.log'),
  StandardErrorPath: join(root, 'logs', name + '.stderr.log'),
});
/** The home's own jobs by label, without its machine code. */
export function home_jobs(
  root: string,
  label: string,
  environment: Readonly<Record<string, string>>,
  names_app = false,
): Record<string, LaunchJob & { readonly WorkingDirectory: string }> {
  const app = join(root, 'app');
  const start = (command: readonly string[]) =>
    mac_job_start(app, [join(app, 'bin/panels'), ...command], names_app);
  const common = {
    WorkingDirectory: root,
    AbandonProcessGroup: false,
    ...launch_policy(environment),
  };
  return {
    [label]: {
      ...common,
      Label: label,
      ...start(['serve']),
      ...launch_restart(RESTART.home),
      ...launch_logs(root, 'home'),
    },
    ...Object.fromEntries(
      SCHEDULED_JOBS.map((job) => {
        const when = job.schedule;
        return [
          `${label}.${job.name}`,
          {
            ...common,
            Label: `${label}.${job.name}`,
            ...start(job.arguments(root)),
            ...('every_seconds' in when
              ? { StartInterval: when.every_seconds }
              : { StartCalendarInterval: { Hour: when.hour, Minute: when.minute } }),
            ...launch_logs(root, job.name),
          },
        ];
      }),
    ),
  };
}
export function home_machine_job(
  root: string,
  label: string,
  start: MacJobStart,
  environment: Readonly<Record<string, string>>,
): LaunchJob & { readonly WorkingDirectory: string } {
  return {
    Label: label,
    WorkingDirectory: join(root, 'machine'),
    AbandonProcessGroup: false,
    ...launch_policy(environment),
    ...start,
    ...launch_restart(RESTART.home_machine),
    ...launch_logs(root, 'machine'),
  };
}
export function joined_machine_job(options: {
  readonly label: string;
  readonly bundle_id: string;
  readonly command: readonly string[];
  readonly environment: Readonly<Record<string, string>>;
  readonly stdout: string;
  readonly stderr: string;
}): LaunchJob {
  return {
    Label: options.label,
    AssociatedBundleIdentifiers: [options.bundle_id],
    ProcessType: 'Interactive',
    ...launch_policy(options.environment),
    ProgramArguments: [...options.command],
    ...launch_restart(RESTART.joined_machine),
    StandardOutPath: options.stdout,
    StandardErrorPath: options.stderr,
  };
}

// --- Files -----------------------------------------------------------------------------------

/** What names the start files of one home. One account can hold several homes. */
export interface StartedHome {
  readonly system: ServiceSystem;
  readonly account_home: string;
  readonly root: string;
  readonly service: string;
}
export interface HomeStartFile {
  readonly path: string;
  /** The file is in the home's own folder and starts nothing before its login link exists. */
  readonly inside_home: boolean;
  /** An update makes the file for its own job. The first installer never does. */
  readonly update_job: boolean;
}
/** The unit of the update installer. Its link stays after an update, and the next one uses it again. */
export function home_update_unit(data_directory: string): string {
  const digest = createHash('sha256').update(data_directory).digest('hex').slice(0, 24);
  return `${INSTALLED_NAMES.linux_home_update_service_prefix.newest}${digest}.service`;
}
export const home_update_label = (label: string) => label + '.installer';
/** launchd reads the installer of the last update of a Mac home from here. */
export const home_update_job = (root: string) => join(root, 'data/update-agent/installer.plist');
export const unit_directory = (account_home: string) => join(account_home, '.config/systemd/user');
export const login_link = (account_home: string, label: string) =>
  join(account_home, 'Library/LaunchAgents', label + '.plist');
export const home_job_file = (root: string, label: string) =>
  join(root, 'agents', label + '.plist');
/** The home's own services, with its machine code last. */
export const home_service_names = (service: string) =>
  ['', ...SCHEDULED_SUFFIXES, MACHINE_SUFFIX].map((suffix) => service + suffix);

/**
 * Every file that starts something of one home, whether it exists or not. It needs no running
 * home and no database. The temporary job of a machine update is not here: its name comes from
 * the update request, and only a home that already ran can have one.
 */
export function home_start_files(home: StartedHome): HomeStartFile[] {
  const { system, account_home, root, service } = home;
  const outside = { inside_home: false, update_job: false },
    inside = { inside_home: true, update_job: false };
  if (system === 'linux') {
    const units = unit_directory(account_home),
      update = home_update_unit(join(root, 'data'));
    return [
      ...[...Object.keys(home_units(root, service, [])), service + MACHINE_SUFFIX + '.service'].map(
        (name) => ({ path: join(units, name), ...outside }),
      ),
      { path: join(units, update), ...outside, update_job: true },
      { path: join(root, 'data', update), ...inside, update_job: true },
    ];
  }
  return [
    ...home_service_names(service).flatMap((label) => [
      { path: login_link(account_home, label), ...outside },
      { path: home_job_file(root, label), ...inside },
    ]),
    { path: login_link(account_home, home_update_label(service)), ...outside, update_job: true },
    { path: home_update_job(root), ...inside, update_job: true },
  ];
}
