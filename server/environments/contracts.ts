import type { FastifyPluginAsync } from 'fastify';
import type { Area } from '../core/authority/register.ts';
import type { ServerMoveNotice } from '../executor/wire.generated.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { WriteAdmission } from './write_admission.ts';
import type { MachineUpdateServiceContract } from './updates/machine/contracts.ts';
import type { StreamCloseSink } from '../core/http/live_streams/records.ts';

export interface EnvironmentRuntime {
  readonly machine_updates?: MachineUpdateServiceContract;
  recover_update_pause?(): void | Promise<void>;
  waiting_screens_root?(): string | null;
  readonly areas: readonly Area[];
  readonly executor_routes?: readonly FastifyPluginAsync[];
  server_move_notice?(machine_id: string): ServerMoveNotice | null;
  /** A server move and the move of a home exclude each other. */
  exclude_home_moves?(homes_collected: () => readonly string[]): { is_running(): boolean };
  readonly stream_close_sink?: StreamCloseSink;
  before_worker_readiness_poll(): boolean;
  start(): void | Promise<void>;
  /** Fence producers immediately and retain pending starts and work until settlement. */
  close(options: StopOptions): void | Promise<void>;
  settled(): Promise<void>;
}
