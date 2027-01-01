import type { OwnedChildProcesses } from '../../../lifecycle/contracts.ts';
import type { MachineUpdateOperations } from '../contracts.ts';
import type { PresenceRecord } from '../../../executor/contracts.ts';
import type { FileUpdateAttemptStore } from '../attempts.ts';
import type {
  PublishedUpdate,
  UpdateProvider,
  MachineUpdateMachine,
  MachineUpdateState,
} from '../contracts.ts';

import type {
  MacUpdateAuthorization,
  MacUpdateCheck,
  MacUpdateReport,
  MacUpdateStatus,
  PresenceClass,
} from '../../../executor/wire.generated.ts';
export type {
  MacRuntimeManifest,
  MacUpdateAuthorization,
  MacUpdateCheck,
  MacUpdatePhase,
  MacUpdatePrefetch,
  MacUpdateReport,
  MacUpdateStatus,
  MacUpdateTarget,
} from '../../../executor/wire.generated.ts';

export interface MachineUpdateHealthRead {
  readonly presence: PresenceClass;
  readonly identity: PresenceRecord['identity'];
}
export interface MachineUpdateCompositionContext {
  readonly root: string;
  /** The machine whose update records lie directly in `root`. */
  readonly machine_id: string;
  readonly archive_root?: string;
  readonly platform?: string;
  readonly platform_for?: (machine_id: string) => string;
  readonly machines: () => readonly MachineUpdateMachine[];
  readonly attempts: FileUpdateAttemptStore;
  readonly provider: UpdateProvider | null;
  readonly current_app_sha: string | null;
  readonly child_processes: OwnedChildProcesses;
  readonly signal: AbortSignal;
  ready_release(): PublishedUpdate | null;
  /** The home stops soon, so no machine begins its update now. */
  readonly home_moves?: () => boolean;
  emit_change(): void;
}
export interface MachineUpdateServiceContract {
  readonly platform: string;
  readonly current_app_sha: string | null;
  /** The signed Messages helper of the release that this home runs. */
  messages_helper(signal: AbortSignal): Promise<Buffer>;
  for_machine(machine_id: string): MachineUpdateServiceContract;
  settled(): Promise<void>;
  machine_states(release?: PublishedUpdate | null): MachineUpdateState[];
  /** For the move of the home: `never` if the machine code beside it did not take this update. */
  home_may_stop(): 'now' | 'wait' | 'never';
  retry_machine(machine_id: string, attempt_id: string): void;
  prepare(release: PublishedUpdate): Promise<void>;
  check(): MacUpdateCheck;
  status(): MacUpdateStatus | null;
  authorize(request: MacUpdateAuthorization, health: MachineUpdateHealthRead): number;
  report(report: MacUpdateReport, health: MachineUpdateHealthRead | null): MacUpdateStatus;
  archive(request_id: string): string;
  prefetch_archive(archive_sha256: string): string;
}

export interface MachineUpdateComposition {
  readonly service: MachineUpdateServiceContract;
  operations: MachineUpdateOperations;
}
