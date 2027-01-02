import type { SimulatorClones } from '../simulators/clones.ts';
import type { MachineRunningChild } from '../runner/contracts.ts';
import type { MachineSourceWorkContract } from '../runner/retirement_contracts.ts';
import type { MachineMaintenanceContract } from '../runner/maintenance_contracts.ts';
import type { ChildReference, ExecutorIdentity, MacLocalStatus } from '../../wire.generated.ts';
import type { MachineHttpClient } from '../transport/http.ts';
import type { MachineDoor } from '../../../connections/replica/door.ts';
import type { GatewayOutbox } from './outbox.ts';
import type { MachineCommandRuns } from '../../../command_runs/machine.ts';
export interface GatewayRunner
  extends
    Pick<MachineSourceWorkContract, 'source_work'>,
    Pick<MachineMaintenanceContract, 'quiesce'> {
  readonly admission_stopped: boolean;
  authenticate(child_id: string | null, capability: string | null): MachineRunningChild;
  /** A running command speaks as itself, never as an agent. */
  readonly command_runs?: Pick<MachineCommandRuns, 'identify' | 'remember' | 'workspace'>;
  /** Fence starts before catalogs settle. This is not permanent runner shutdown. */
  seal_admission(): void;
}
export interface GatewayOptions {
  readonly simulators?: Pick<SimulatorClones, 'create' | 'handoff'>;
  readonly runner: GatewayRunner;
  readonly outbox: GatewayOutbox;
  readonly presence: {
    readonly identity: ExecutorIdentity;
    status(admission_stopped: boolean): MacLocalStatus;
  };
  /** It knows if the home answers, and what a copy can do without it. */
  readonly connections: Pick<MachineDoor, 'run' | 'look' | 'only_at_home'>;
  readonly client:
    | (Pick<MachineHttpClient, 'read'> &
        Partial<
          Pick<
            MachineHttpClient,
            'upload_message_attachment' | 'command_run_credential' | 'service_call'
          >
        >)
    | null;
  readonly request_exit: () => void;
  readonly settle_catalogs: (signal: AbortSignal) => Promise<void>;
  readonly on_failure: (error: Error) => void;
}
export interface Publication {
  readonly child: ChildReference;
  readonly task: Promise<unknown>;
}
