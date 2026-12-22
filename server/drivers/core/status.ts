import type {
  BackendProbeEnvironment,
  BackendSnapshot,
} from '../../conversation/snapshot/contracts.ts';

export interface ProbeRecipe {
  readonly executable_name: string;
  readonly missing_binary_diagnosis: string;
  readonly identity_arguments: readonly string[] | null;
  readonly login_command: string | null;
  readonly registry_package_name: string | null;
  readonly other_registry_packages?: readonly string[];
  readonly homebrew_packages?: readonly string[];
  readonly python_tool?: string;
  readonly native_path_marker: string | readonly string[] | null;
  readonly native_update_command: readonly string[] | null;
  readonly native_update_beside_active_files?: boolean;
  readonly manual_only_detail: string;
}
export interface StatusProbeContext {
  readonly environment: BackendProbeEnvironment;
  readonly refresh: boolean;
  readonly discover_update_advisory: boolean;
  readonly signal?: AbortSignal;
  readonly deadline_ms?: number;
  readonly now: Date;
}
/** A card before the service stamps its backend key. */
export type BackendSnapshotDraft = Omit<BackendSnapshot, 'backend_key'>;
export interface DriverStatus {
  /** Machine-only facts. An administrator's command arguments never enter a card. */
  readonly local_executable?: string;
  read_version?(environment: BackendProbeEnvironment): Promise<string | null>;
  probe(context: StatusProbeContext): Promise<BackendSnapshotDraft>;
  freshness_key?(now: Date): string | null;
  readonly version_detects_upgrade: boolean;
}
