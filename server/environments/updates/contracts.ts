import type { WritePauseReason } from '../write_admission.ts';
import type {
  UpdateState,
  UpdateAction,
  UpdateAttemptState,
  MachineUpdateState,
  UpdateInterruption,
  UpdateAttemptView,
  ServerUpdateStep,
  UpdateConfirmation,
} from './view_contracts.d.ts';
export type {
  UpdateState,
  UpdateAction,
  UpdateAttemptState,
  MachineUpdateState,
  UpdateInterruption,
  UpdateAttemptView,
  ServerUpdateStep,
  UpdateConfirmation,
} from './view_contracts.d.ts';
import type { ConversationSystem } from '../../conversation/contracts.ts';
import type { ExecutorIdentity } from '../../execution_identity.ts';
import type { Database } from '../../core/database/contracts.ts';
import type { ClientCompatibility } from '../../client_versions/contracts.ts';

export interface RuntimePlatform {
  distribution: string;
  version: string;
  /** Only a home from before `minimum_glibc` of the contract reads this. */
  minimum_glibc: string;
  /** The name of this version in the os-release file of a system that is built on it. */
  codename?: string;
}
interface RuntimeBoundary {
  system: string;
  architecture: string;
  /** The systems that we tested. */
  platforms: RuntimePlatform[];
  /** A package from before this fact runs only on its `platforms`. */
  minimum_glibc?: string;
  node_major: number;
  cpu_features: string[];
  external_libraries: string[];
  external_executables: string[];
  inventory_sha256: string;
}
export interface LinuxNodeRuntimeContract extends RuntimeBoundary {
  version: 2;
  system: 'linux';
  architecture: 'x86_64';
  minimum_node_version: string;
}
export interface DarwinNodeRuntimeContract {
  version: 2;
  system: 'darwin';
  architecture: 'arm64';
  role: 'home';
  minimum_os: '15.0';
  node_major: number;
  minimum_node_version: string;
  inventory_sha256: string;
  external_libraries: string[];
}
export type NodeRuntimeContract = LinuxNodeRuntimeContract | DarwinNodeRuntimeContract;
export type RuntimeContract = NodeRuntimeContract;
export interface AppManifest {
  app_sha: string;
  source_digest: string;
  artifact_digest: string;
  runtime_contract: RuntimeContract | null;
}
export type ArtifactSource = 'github-release';
export interface ReleaseParts {
  server: { app_sha: string; artifact_digest: string };
  screens: { sha256: string };
  machines: Record<string, { archive_sha256: string; build_id: string | null }>;
}
export interface PublishedMacUpdate {
  artifact_source?: ArtifactSource;
  artifact_id: number;
  archive_sha256: string;
  archive_size: number;
}
export type PublishedLinuxExecutorUpdate = PublishedMacUpdate;
export interface PublishedUpdate {
  artifact_source?: ArtifactSource;
  parts?: ReleaseParts;
  /** The offered release's limits, never the running server's limits. */
  compatibility?: ClientCompatibility;
  publication_run_id: number;
  artifact_id: number;
  proof_artifact_id: number;
  manifest: AppManifest;
  archive_sha256: string;
  schema_floor: string;
  expires_at: string | null;
  mac: PublishedMacUpdate | null;
  linux_executor?: PublishedLinuxExecutorUpdate | null;
}
export interface UpdateAttempt {
  attempt_id: string;
  from_sha: string;
  to_sha: string;
  state: UpdateAttemptState;
  created_at: string;
  updated_at: string;
  release: PublishedUpdate;
  detail: string | null;
  deadline_at: string | null;
  backup: string | null;
  snapshot_required: boolean;
  staged_snapshot?: string | null;
  steps: Record<string, string>;
  mac_attempt_id: string | null;
  extra: Record<string, unknown>;
}
export interface MachineUpdateMachine {
  readonly is_home: boolean;
  machine_id: string;
  name: string;
  platform: string;
  present: boolean;
  identity: ExecutorIdentity | null;
}
export interface UpdateStatus {
  writes_admitted: boolean;
  write_pause_reason: WritePauseReason | null;
  machines: readonly MachineUpdateState[];
  available_machines: readonly MachineUpdateState[];
  interruption: UpdateInterruption;
  state: UpdateState;
  allowed_actions: readonly UpdateAction[];
  available: PublishedUpdate | null;
  attempt: UpdateAttempt | null;
  app_sha: string | null;
  detail: string | null;
  deadline_at: string | null;
}
export type UpdateExperience = readonly [
  UpdateState,
  readonly UpdateAction[],
  string | null,
  string | null,
];
/** GitHub did not answer, or refused to. It says nothing about a release. */
export class UpdateProviderUnavailable extends Error {}
export interface UpdateProvider {
  readonly refresh_interval_seconds?: number;
  available(proof_artifact_id?: number): Promise<PublishedUpdate | null>;
  download_artifact(artifact_id: number, destination: string, signal?: AbortSignal): Promise<void>;
  /** The signed Messages helper of the release with this commit. */
  messages_helper?(app_sha: string, signal: AbortSignal): Promise<Buffer>;
}
export interface ReleaseStaging {
  stage(provider: UpdateProvider, release: PublishedUpdate, current_root: string): Promise<string>;
}
export interface InstallerOperations {
  node_schema_steps_pending(database: string, staged_app: string): boolean | Promise<boolean>;
  stage_snapshot(database: string, backup_directory: string): Promise<string>;
  prepare(options: {
    current_root: string;
    database: string;
    data_directory: string;
    backup_directory: string;
    attempt_id: string;
    service_unit: string;
    health_url: string;
    health_timeout_seconds: number;
  }): string[];
  launch(attempt_id: string, command: readonly string[]): Promise<void>;
  /** True only if the system says that the launched job has ended or is not loaded. */
  has_ended(attempt_id: string): Promise<boolean>;
}
export interface MachineUpdateOperations {
  machine_states(release?: PublishedUpdate | null): MachineUpdateState[];
  retry_machine(machine_id: string, attempt_id: string): void;
  prepare(release: PublishedUpdate): Promise<void>;
  prepare_home?(release: PublishedUpdate): Promise<void>;
}
export interface UpdateRuntimeContext {
  database: Database;
  conversation(): ConversationSystem | null;
  assert_database_owned(): void;
}
