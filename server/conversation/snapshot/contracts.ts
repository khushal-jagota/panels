/** Panels-owned backend cards. Provider protocols stay behind adapters. */
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { BuiltInDriverFacts } from '../../drivers/built_in_manifests.ts';
import type { JsonNumber } from '../../core/http/numeric_json.ts';
import type { Database } from '../../core/database/contracts.ts';
import type { BackendStateStore } from '../backend_state.ts';
import type { DriverManifest } from '../../drivers/core/manifest.ts';
import type { AccountInstall } from '../../drivers/core/account_install.ts';
import type { BackendCommandOptions } from './commands.ts';
import type { BackendUsageResult } from '../backend_usage/contracts.ts';
import type { RemoteCatalogSource } from '../model_resolution/contracts.ts';
import type { DriverSignInController } from '../../drivers/core/sign_in.ts';
import type { DriverStatus } from '../../drivers/core/status.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
export type BackendInstallMethod =
  'npm_global' | 'bun_global' | 'pnpm_global' | 'homebrew' | 'native' | 'manual_only';
export type BackendIdentityStatus = 'authenticated' | 'unauthenticated' | 'unknown';
export interface BackendIdentity {
  readonly status: BackendIdentityStatus;
  readonly account_label: string | null;
  readonly detail: string | null;
  readonly login_command: string | null;
}
export interface BackendModel {
  readonly model_id: string;
  readonly display_name: string | null;
  readonly detail: string | null;
  readonly reasoning_effort_options: readonly string[] | null;
  readonly selected_variant: string | null;
  readonly version: readonly (number | JsonNumber)[];
  readonly resolved_model_id: string | null;
}
// Local execution details never enter the JSON card, mailbox or HTTP result.
export const local_action = Symbol('local backend update');
/** What a model read proved. A hidden ID stays on the machine, because JSON has no symbol keys. */
export const model_read_facts = Symbol('model read facts');
export interface ModelReadFacts {
  /** Named by the agent, with no good answer about its reasoning levels. */
  readonly unread: ReadonlySet<string>;
  /** Named by the agent, which then said that the choice is not valid. */
  readonly hidden: ReadonlySet<string>;
  /** The fixed diagnosis, when the agent refused to open a model. */
  readonly refusal: string | null;
  /** The rest of a pending read, on the same agent process. */
  readonly later?: { readonly finished: Promise<CatalogAnswer>; stop(): void };
}
/**
 * Absent: nothing is missing, or the reader does not say. `pending`: the names came first and their
 * read goes on. `levels_missing`: a model gave no reasoning levels in time. `model_refused`: the
 * agent refused to open a model, and a fixed diagnosis says so.
 */
export type ModelRead = 'pending' | 'levels_missing' | 'model_refused';
export interface BackendUpdateAdvisory {
  readonly [local_action]?:
    { beside: true } | { source: AccountInstall } | { command: readonly string[] };
  readonly install_method: BackendInstallMethod;
  readonly update_command: readonly string[] | null;
  readonly latest_version: string | null;
  readonly update_available: boolean;
  readonly detail: string;
}
export const cancelled_catalog = Symbol('cancelled catalog');
export const pending_advisory = Symbol('pending update check');
export interface MissingSandboxTools {
  /** Empty: the tools are there, and the system stops them. */
  readonly names: readonly string[];
  /** Null: we do not know the installer of this system. */
  readonly install_command: string | null;
}
export interface BackendSnapshot {
  readonly [cancelled_catalog]?: boolean;
  readonly [pending_advisory]?: Promise<
    Pick<BackendSnapshot, 'update_advisory' | 'advisory_failed'>
  >;
  readonly profile_key?: string;
  readonly login_good_at?: string;
  readonly models_good_at?: string;
  readonly login_failed?: boolean;
  readonly models_failed?: boolean;
  readonly discard_previous?: boolean;
  readonly advisory_pending?: boolean;
  readonly advisory_failed?: boolean;
  readonly version_failed?: boolean;
  readonly backend_key: BackendInstanceId;
  readonly installed: boolean;
  readonly executable_path: string | null;
  readonly version: string | null;
  readonly identity: BackendIdentity | null;
  readonly available_models: readonly BackendModel[];
  readonly reasoning_effort_options: readonly string[];
  readonly default_model_id: string | null;
  readonly default_reasoning_effort: string | null;
  readonly update_advisory: BackendUpdateAdvisory | null;
  readonly diagnoses: readonly string[];
  /** Present: this program asks before each command here, because its sandbox cannot start. */
  readonly missing_sandbox_tools?: MissingSandboxTools;
  readonly models_complete: boolean;
  readonly model_read?: ModelRead;
  readonly [model_read_facts]?: ModelReadFacts;
}
export interface BackendCardRead {
  readonly read_at: Date | null;
  readonly refresh_failure: { readonly failed_at: Date; readonly reason: string } | null;
}
/** Bytes on the disk. The total is the size that the vendor published. */
export type InstallProgress = {
  readonly installed_bytes: number;
  readonly total_bytes: number;
};
export interface BackendUpdateResult {
  readonly outcome: 'succeeded' | 'unchanged' | 'failed' | 'queued' | 'cancelled';
  readonly update_id?: string;
  readonly workers?: number;
  /** Absent: this install, or an older machine, cannot tell. */
  readonly progress?: InstallProgress;
  readonly detail: string;
  /** Says that the copy a person starts in a terminal is older. An older machine omits it. */
  readonly person_copy?: string;
  readonly output_tail: string;
}
export interface CommandOutcome {
  readonly exit_code: number;
  readonly standard_output: string;
  readonly standard_error: string;
}
export interface ProbeCommandOptions extends Pick<
  BackendCommandOptions,
  'timeout_seconds' | 'signal' | 'environment_overrides'
> {
  readonly home?: DriverManifest['home'];
  readonly progress?: (progress: InstallProgress | undefined) => void;
}
export interface BackendProbeEnvironment {
  site_updater?(path: string): readonly string[] | undefined;
  install_bundled?(
    name: string,
    source: AccountInstall,
    /** Null: a first install. */
    previous: Pick<BackendSnapshot, 'executable_path' | 'version'> | null,
    options: ProbeCommandOptions,
  ): Promise<CommandOutcome>;
  /** The npm to run, with its arguments: the machine's own, or the engine's private one when the
   * machine has none or `private` asks for it. */
  npm_command?(options: {
    readonly private: boolean;
    readonly signal?: AbortSignal;
  }): Promise<readonly string[]>;
  /** The setting that names this command, when it names a missing file or another program. */
  broken_override?(executable_name: string): string | null;
  remove_install_leftovers?(): Promise<void>;
  shutdown?(): Promise<void>;
  /** Ends what this environment runs. A shutdown also stops the owner of all commands. */
  end?(): Promise<void>;
  executable_path(executable_name: string): string | null;
  real_path(path: string): string;
  modified_time_ms?(path: string): number | null;
  user_local_npm_prefix(): string;
  prefix_is_owned_and_writable(prefix: string): boolean;
  run(argv: readonly string[], options: ProbeCommandOptions): Promise<CommandOutcome>;
  latest_released_version(
    package_name: string,
    options: { timeout_seconds: number; signal?: AbortSignal },
  ): Promise<string | null>;
}
export interface SnapshotOptions {
  readonly signed_out?: boolean;
  /** An earlier read can predate the change, even if it was a forced read. */
  readonly after_change?: boolean;
  /** The change is not a sign-in, so what earlier reads proved about each model still holds. */
  readonly same_login?: boolean;
  readonly signal?: AbortSignal;
  /** When a limited read must be over, on the `performance.now()` clock. */
  readonly deadline_ms?: number;
  readonly refresh?: boolean;
  readonly discover_update_advisory?: boolean;
}
/** One login of each program. */
export interface BackendSnapshotSource {
  retained(backend_key: BackendInstanceId): BackendSnapshot | null;
  snapshot(backend_key: BackendInstanceId, options?: SnapshotOptions): Promise<BackendSnapshot>;
}
export interface AccountSnapshotOptions extends SnapshotOptions {
  readonly account_id: string;
}
/** Every login of each program on one machine. */
export interface AccountSnapshotSource {
  retained(backend_key: BackendInstanceId, account_id: string): BackendSnapshot | null;
  snapshot(
    backend_key: BackendInstanceId,
    options: AccountSnapshotOptions,
  ): Promise<BackendSnapshot>;
}
export interface BackendSnapshotServiceContract extends BackendSnapshotSource {
  snapshots(options?: SnapshotOptions): Promise<readonly BackendSnapshot[]>;
  update_backend(
    backend_key: BackendInstanceId,
    options?: { signal?: AbortSignal },
  ): Promise<BackendUpdateResult>;
}
/** Machine code only: the home asks a machine for it and never installs by itself. */
export interface BackendInstaller {
  /**
   * Installs the agent in the machine account when the machine has none. It asks for nothing but
   * the agent, so an update can start it too. The caller decides who may ask.
   */
  install_backend(
    backend_key: BackendInstanceId,
    options?: Pick<ProbeCommandOptions, 'signal' | 'progress'>,
  ): Promise<BackendUpdateResult>;
}
export interface BackendHttpRuntime {
  shutdown?(options: StopOptions): Promise<void>;
  /** Actual cleanup completion, independent of any shutdown deadline observer. */
  settled(): Promise<void>;
  readonly database: Database;
  backend_snapshots: BackendSnapshotServiceContract;
  readonly backend_state: BackendStateStore | null;
  readonly backend_usage: {
    refresh(
      backend_key: BackendInstanceId,
      options?: { signal?: AbortSignal },
    ): Promise<BackendUsageResult>;
  };
  readonly backend_ids: readonly BackendInstanceId[];
  sign_in(backend_key: string): DriverSignInController | null;
  readonly machine_backends?: (
    machine_id: string,
  ) => import('../../executor/backend_control_relay.ts').MachineBackendControls | null;
  readonly machine_catalog: (machine_id: string) => RemoteCatalogSource | null;
  readonly drivers: readonly CardDriver[];
  driver_of(backend_key: string): CardDriver | null;
  reports_allowance_usage(backend_key: string): boolean;
}
export type CardDriver = BuiltInDriverFacts;
export interface BackendCardSource {
  readonly profile_key?: string;
  readonly instance_id: BackendInstanceId;
  readonly executable_name: string;
  readonly home?: DriverManifest['home'];
  /** How the engine installs this agent. Absent: it cannot. */
  readonly account_install?: AccountInstall;
  readonly status: DriverStatus;
}
export interface BackendSnapshotServiceOptions {
  readonly sources: readonly BackendCardSource[];
  readonly keep_complete_model_list?: (snapshot: BackendSnapshot) => void | Promise<void>;
  readonly environment: BackendProbeEnvironment;
  readonly now?: () => Date;
  readonly machine_catalog?: boolean;
  readonly write_program?: <T>(
    backend: string,
    signal: AbortSignal,
    write: () => Promise<T>,
    beside: boolean,
  ) => Promise<T>;
  readonly observed?: (source: BackendCardSource, snapshot: BackendSnapshot) => void;
}
export interface CatalogAnswer {
  readonly cancelled?: boolean;
  readonly models: readonly BackendModel[];
  readonly reasoning_effort_options: readonly string[];
  readonly default_model_id: string | null;
  readonly default_reasoning_effort: string | null;
  readonly diagnoses: readonly string[];
  readonly complete: boolean;
  readonly model_read?: ModelRead;
  readonly [model_read_facts]?: ModelReadFacts;
  /**
   * Who the catalog read found signed in, for a driver with no identity command; the card
   * uses it when the recipe reads no identity, and words its sign-in diagnosis as for any
   * driver. Null: the catalog read does not tell.
   */
  readonly identity: BackendIdentity | null;
}
export type CatalogReader = (options: {
  readonly environment: BackendProbeEnvironment;
  readonly executable_path: string;
  readonly version: string | null;
  readonly refresh: boolean;
  /** Aborts when the card's reader stops, or when the time of an app read is over. */
  readonly signal?: AbortSignal;
  readonly deadline_ms?: number;
}) => Promise<CatalogAnswer>;
