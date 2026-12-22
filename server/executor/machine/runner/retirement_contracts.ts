import type { ChildCommand, ChildReference, CommandOutcome } from '../../wire.generated.ts';
import type {
  MachineChildStateContract,
  MachineCommandWork,
  MachineCommandServiceContract,
} from './command_contracts.ts';
import type { MachineNativeChildrenContract } from './contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';

export interface MachineSourceWorkContract {
  source_work<T>(
    reference: ChildReference,
    work: () => Promise<T>,
    options?: { final_event?: boolean },
  ): Promise<T>;
  finish(reference?: ChildReference): Promise<void>;
  failed(reference?: ChildReference): boolean;
  count(reference?: ChildReference): number;
  errors(): readonly unknown[];
  /** Permanent shutdown seals after producers and admitted work join. */
  seal(): void;
}
export interface MachineRetirementDependencies {
  readonly native_children: MachineNativeChildrenContract;
  readonly state: MachineChildStateContract;
  readonly sources: MachineSourceWorkContract;
}
export interface MachineRetirementContract {
  begin_shutdown(options: StopOptions): void;
  observe_work<T>(actual: Promise<T>): Promise<T>;
  settled(): Promise<void>;
  prune(reference: ChildReference): void;
  stop_exact(
    command: ChildCommand,
    work: MachineCommandWork,
    invoking: () => void,
  ): Promise<CommandOutcome>;
  stop_and_publish(
    command: ChildCommand,
    commands: MachineCommandServiceContract,
  ): Promise<CommandOutcome>;
}
