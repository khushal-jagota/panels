import type { AppManifest, ReleaseExecution } from '../environments/release/contracts.ts';
import type { ReleaseCommandResult } from '../environments/release/process.ts';

export interface HomeInstall {
  readonly root: string;
  readonly service: string;
  readonly port: number;
  readonly isolated_providers: boolean;
  readonly owner_time_zone?: string;
  /** Leave the account command untouched for a separately addressed test home. */
  readonly skip_command_link?: boolean;
}
export interface HomeInstallRequest extends HomeInstall {
  readonly archive: string;
  readonly archive_sha256: string;
  readonly revision: string;
}
/** The installer's stdin request. */
export interface HomeInstallSubmission extends HomeInstallRequest {
  /** Remove the marked root that an interrupted setup left, before this one starts. */
  readonly remove_unfinished?: boolean;
}
export interface HomeInstallationFile {
  readonly path: string;
  readonly content: string;
  readonly mode: number;
  readonly format?: 'plist-json';
}
export interface HomeInstallationLink {
  readonly path: string;
  readonly target: string;
}
export type HomeCommand = (
  argv: readonly string[],
  execution: ReleaseExecution,
  timeout_seconds: number,
  allow_nonzero?: boolean,
) => Promise<ReleaseCommandResult>;

/** Every attempted activation remains owned even when the command returns an error. */
export interface HomeServicePlan {
  readonly files: readonly HomeInstallationFile[];
  readonly links: readonly HomeInstallationLink[];
  preflight(execution: ReleaseExecution): Promise<void>;
  start_home(execution: ReleaseExecution): Promise<void>;
  start_machine(execution: ReleaseExecution): Promise<void>;
  start_auxiliaries(execution: ReleaseExecution): Promise<void>;
  stop(execution: ReleaseExecution, assert_owned: (path: string) => Promise<void>): Promise<void>;
  finish_cleanup?(execution: ReleaseExecution): Promise<void>;
}
export interface HomeInstallHost {
  readonly node_executable: string;
  readonly system: 'linux' | 'darwin';
  readonly architecture: string;
  readonly account_home: string;
  readonly uid: number;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly command: HomeCommand;
  /** One plain line as each step starts. The Mac app shows the latest line as its progress. */
  readonly report_step?: (text: string) => void;
  /** Take away the crontab line that the machine code of this unit file wrote. */
  readonly remove_comeback?: (unit: string) => boolean;
}
export interface HomeInstallDependencies extends HomeInstallHost {
  readonly execution: ReleaseExecution;
  readonly extract: (
    archive: string,
    destination: string,
    digest: string,
    revision: string,
    execution: ReleaseExecution,
  ) => Promise<AppManifest>;
  readonly admit: (
    app: string,
    manifest: AppManifest,
    execution: ReleaseExecution,
  ) => Promise<void>;
  readonly initialize_database: (
    app: string,
    path: string,
    execution: ReleaseExecution,
    machine_root?: string,
    owner_time_zone?: string,
  ) => Promise<void>;
  readonly prepare_machine: (
    app: string,
    root: string,
    execution: ReleaseExecution,
  ) => Promise<void>;
  readonly machine_healthy: (
    request: HomeInstallRequest,
    execution: ReleaseExecution,
    started_ms: number,
  ) => Promise<void>;
  readonly healthy: (port: number, revision: string, signal: AbortSignal) => Promise<boolean>;
  /** Mac only: see `names_mac_app`. A new install has it. */
  readonly service: (
    request: HomeInstallRequest,
    host: HomeInstallHost,
    form: { readonly names_app: boolean },
  ) => Promise<HomeServicePlan>;
}
/** Stop and remove the home services of `root`, refusing any service that names another root. */
export type HomeServiceRemoval = (
  root: string,
  service: string,
  host: HomeInstallHost,
  execution: ReleaseExecution,
) => Promise<void>;
/** The machine code that works for a home. It came with a home, or a join installed it. */
export interface HomeMachine {
  /** The data folder of the machine code. */
  readonly root: string;
  /** The home that it came with, or null after a join. After a move back it is another home. */
  readonly installed_with: { readonly root: string; readonly service: string } | null;
}
export interface HomePlace {
  readonly root: string;
  readonly service: string;
  readonly machines: readonly HomeMachine[];
}
/** Something outside the home's folder that a removal left there. */
export interface LeftThing {
  /** A path, or a name when it has none. */
  readonly what: string;
  readonly reason: string;
}
export type HomePartRole = 'home' | 'machine' | 'schedule' | 'home_update' | 'machine_update';
/** One service or job of a home, as the system has it now. */
export interface HomePart {
  readonly role: HomePartRole;
  /** The name that the system shows. */
  readonly name: string;
  readonly at_login: boolean;
  /** The system runs it, or starts it again by itself. */
  readonly runs: boolean;
}
/** Turns the parts of one home on and off. Each step can run again. No step deletes a job's settings. */
export interface HomeServiceControl {
  /** Only parts that exist. It refuses a name that another installation uses. */
  parts(home: HomePlace): Promise<HomePart[]>;
  leave_login(part: HomePart): Promise<void>;
  /** Waits up to the stop limit of a service. After that, `parts` says whether it still runs. */
  stop(part: HomePart): Promise<void>;
  enter_login(part: HomePart): Promise<void>;
  start(part: HomePart): Promise<void>;
  /**
   * What still starts this home from outside its folder after it left the login, and what looks like
   * that but has no proof.
   */
  start_files(home: HomePlace): Promise<{
    readonly own: readonly string[];
    /** The units with a crontab line. */
    readonly comeback_units: readonly string[];
    readonly unsure: readonly string[];
  }>;
  /** The variables in the start file of the home, or of the machine code in its folder. */
  environment(home: HomePlace, part: 'home' | 'machine'): Promise<Record<string, string>>;
  /** The system reads its start files again. */
  forget_files(): Promise<void>;
}
/**
 * The move mode installs a held server around copied state. It has no database creation, no
 * credential and no machine code, because the target machine already runs machine code.
 */
export interface HomeMoveDependencies extends HomeInstallHost {
  readonly execution: ReleaseExecution;
  readonly extract: HomeInstallDependencies['extract'];
  readonly admit: HomeInstallDependencies['admit'];
  readonly healthy: HomeInstallDependencies['healthy'];
  readonly service: HomeInstallDependencies['service'];
  readonly check_database: (
    app: string,
    path: string,
    execution: ReleaseExecution,
  ) => Promise<void>;
  readonly remove_service: HomeServiceRemoval;
}
/** A bounded observer cannot release descriptors still used by a native cleanup. */
export class HomeCleanupUnsettled extends Error {
  readonly settled: Promise<void>;
  constructor(message: string, settled: Promise<void>, cause: unknown) {
    super(message, { cause });
    this.settled = settled;
  }
}
