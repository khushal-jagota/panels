import type { ReadSql } from '../core/database/contracts.ts';

export const WORKER_SETUP_STEPS = ['preparing_workspace', 'starting_worker'] as const;
export type WorkerSetupStep = (typeof WORKER_SETUP_STEPS)[number];
export interface WorkerSetup {
  readonly step: WorkerSetupStep;
  readonly began_at: number;
  readonly machine_id: string;
}
/**
 * Restart Worker refuses setups under 15 minutes, since a hung or vanished machine never settles
 * its start and so proves no live Worker.
 */
export const WORKER_SETUP_RESTART_REFUSAL_SECONDS = 15 * 60;

export function read_worker_setup(sql: ReadSql, ticket_id: string): WorkerSetup | null {
  return (
    sql.get<WorkerSetup>(
      'SELECT step,began_at,machine_id FROM ticket_worker_setups WHERE ticket_id=?',
      [ticket_id],
    ) ?? null
  );
}

export function still_setting_up(setup: WorkerSetup): string {
  const since = new Date(setup.began_at * 1000).toISOString().replace('T', ' ').slice(0, 19);
  return `Still setting up since ${since} UTC`;
}
