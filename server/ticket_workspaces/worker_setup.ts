/**
 * A Ticket's Worker setup: the phase between a start and a running Worker, while a machine
 * prepares the Ticket workspace and launches the agent. The machine that does the work
 * declares it. An open setup is exactly a present `ticket_worker_setups` row. Its writers are in
 * `tickets/data/worker_setups.ts`, behind `apply()`.
 */
import type { ReadSql } from '../core/database/contracts.ts';
import { TICKET_PROJECT_ID } from '../tickets/data/project.ts';

export const WORKER_SETUP_STEPS = ['preparing_workspace', 'starting_worker'] as const;
export type WorkerSetupStep = (typeof WORKER_SETUP_STEPS)[number];
export interface WorkerSetup {
  readonly step: WorkerSetupStep;
  /** Unix seconds when this setup began. A later step keeps it. */
  readonly began_at: number;
  readonly machine_id: string;
  /** The machine has no copy of this code yet, so the first one can take minutes. */
  readonly first_copy?: true;
}
/**
 * Restart Worker refuses a setup younger than this. Nothing bounds a clone, and another
 * machine that hangs or disappears mid-start never settles its start command, so an older
 * setup no longer proves a live Worker. A slow first clone took 2 min 19 s.
 */
export const WORKER_SETUP_RESTART_REFUSAL_SECONDS = 15 * 60;

export function read_worker_setup(sql: ReadSql, ticket_id: string): WorkerSetup | null {
  const setup = sql.get<WorkerSetup>(
    'SELECT step,began_at,machine_id FROM ticket_worker_setups WHERE ticket_id=?',
    [ticket_id],
  );
  if (setup === undefined) return null;
  return setup.step === 'preparing_workspace' && is_first_copy(sql, ticket_id, setup.machine_id)
    ? { ...setup, first_copy: true }
    : setup;
}

/** A workspace is registered only once its copy is complete, so a failed one does not count. */
function is_first_copy(sql: ReadSql, ticket_id: string, machine_id: string): boolean {
  const repository_url = (ticket: string) =>
    `(SELECT p.repository_url FROM projects p WHERE p.id=(SELECT ${TICKET_PROJECT_ID} FROM tickets t LEFT JOIN managers m ON m.id=t.manager_id WHERE t.id=${ticket}))`;
  return (
    sql.get(
      `SELECT 1 WHERE ${repository_url('?')} IS NOT NULL AND NOT EXISTS (` +
        'SELECT 1 FROM ticket_workspace_conversations w JOIN conversations c ON c.conversation_id=w.conversation_id ' +
        `WHERE c.machine_id=? AND ${repository_url('w.ticket_id')}=${repository_url('?')})`,
      [ticket_id, machine_id, ticket_id],
    ) !== undefined
  );
}

/** "Still setting up since 2026-11-19 02:44:47 UTC" */
export function still_setting_up(setup: WorkerSetup): string {
  const since = new Date(setup.began_at * 1000).toISOString().replace('T', ' ').slice(0, 19);
  return `Still setting up since ${since} UTC`;
}
