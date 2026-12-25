import type { ChildReference, Quiescence, WorkingTurn } from '../../wire.generated.ts';
import type { OutboxStore } from '../storage/outbox.ts';
import type { MachineCommandServiceContract } from './command_contracts.ts';
import type {
  MachineRetirementContract,
  MachineRetirementDependencies,
} from './retirement_contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';

export interface MachineMaintenanceDependencies extends MachineRetirementDependencies {
  readonly commands: () => MachineCommandServiceContract;
  readonly retirement: MachineRetirementContract;
  readonly outbox: Pick<OutboxStore, 'pending_count'>;
  /** A running command keeps an update waiting, as an agent turn does. */
  readonly command_runs: { running(): number };
  /** Repeats a stop whose kill could not be sent, and tells the home when it is done. */
  readonly finish_stop: (child: ChildReference) => void;
  permanently_stopped(): boolean;
}
export interface MachineMaintenanceContract {
  readonly planned_update_replay: boolean;
  working_turns(): readonly WorkingTurn[];
  /** An agent, its background task or a command runs here. */
  works(): boolean;
  quiesce(signal: AbortSignal): Promise<Quiescence>;
  resume_after_cancelled_update(): void;
  begin_planned_replay(): void;
  planned_replay_finished(signal: AbortSignal): Promise<void>;
  finish_planned_replay(): void;
}
export interface MachineMaintenanceOperations {
  /** Capture actual operations synchronously before native cleanup can release their continuations.
   * Release replay waiters, join every admitted operation, and retain raw failures in the result. */
  finish_operations(options: StopOptions): Promise<readonly unknown[]>;
  settled_operations(): Promise<readonly unknown[]>;
}
