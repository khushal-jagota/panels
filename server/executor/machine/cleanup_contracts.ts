import type { ChildReference, WorkerCleanupUncertainty } from '../wire.generated.ts';
import type { AgentProcessIdentity, AgentProcessPlatform } from './platform.ts';
import type { RuntimeRecordIO } from './runtime/records.ts';
import type { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';

export interface CleanupCommandEvidence {
  sources: CleanupSource[];
  modern: ChildReference[];
  stopped: ChildReference[];
  problems: { ticket_id: string | null; reason: string }[];
}

export interface CleanupQuery {
  readonly ticket_id?: string;
  readonly source?: ChildReference;
}
export type ReadCleanupCommands = (query?: CleanupQuery) => Promise<CleanupCommandEvidence>;

export type InspectLegacyProcess = (
  identity: AgentProcessIdentity,
  deadline: number,
) => Promise<boolean>;

export interface CleanupReconciliationDependencies {
  readonly runtime: WorkerSupervisionRuntime;
  readonly read_commands: ReadCleanupCommands;
  readonly files: RuntimeRecordIO;
  readonly inspect_legacy: InspectLegacyProcess;
}

export interface LegacyCleanupDependencies extends Pick<
  CleanupReconciliationDependencies,
  'runtime' | 'files' | 'inspect_legacy'
> {
  readonly platform: Pick<AgentProcessPlatform, 'snapshot' | 'signal'>;
  readonly warn: (message: string) => void;
}

export interface CleanupSource {
  readonly source: ChildReference;
  readonly ticket_id: string;
}

export interface ExecutorCleanupSnapshot {
  readonly uncertainties: readonly WorkerCleanupUncertainty[];
  readonly sources: readonly CleanupSource[];
  readonly stopped: readonly ChildReference[];
  readonly notice: string | null;
}

export interface CleanupSnapshotOptions extends CleanupQuery {
  readonly revoke_pending?: boolean;
  /** The children of this machine code. Read at each record, because one can start meanwhile. */
  readonly live_sources?: () => readonly ChildReference[];
}
