import type { ReadSql } from '../core/database/contracts.ts';

export const WORKER_SETUP_STEPS = [
  'preparing_workspace',
  'waiting_for_skills',
  'starting_worker',
] as const;
export type WorkerSetupStep = (typeof WORKER_SETUP_STEPS)[number];
export interface WorkerSetup {
  readonly step: WorkerSetupStep;
  readonly began_at: number;
  readonly machine_id: string;
  /** The machine has no copy of this code yet, so the first one can take minutes. */
  readonly first_copy?: true;
}
/**
 * Restart Worker refuses setups under 15 minutes, since a hung or vanished machine never settles
 * its start and so proves no live Worker.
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
  const repository_url =
    "(SELECT r.repository_url FROM project_repositories r JOIN tickets t ON r.project_id=t.project_id WHERE t.id=? AND r.ticket_use='main')";
  // The Tickets are compared by rowid, so indexes answer it. A read of the project of each Ticket
  // with a workspace loaded thousands of large rows inside the write transaction.
  return (
    sql.get(
      `SELECT 1 WHERE ${repository_url} IS NOT NULL AND NOT EXISTS (` +
        'SELECT 1 FROM ticket_workspace_conversations w ' +
        'CROSS JOIN conversations c ON c.conversation_id=w.conversation_id ' +
        'CROSS JOIN tickets t ON t.id=w.ticket_id ' +
        'WHERE c.machine_id=? AND t.rowid IN (' +
        'SELECT o.rowid FROM project_repositories r CROSS JOIN tickets o ON o.project_id=r.project_id ' +
        `WHERE r.ticket_use='main' AND r.repository_url=${repository_url}))`,
      [ticket_id, machine_id, ticket_id],
    ) !== undefined
  );
}

export function still_setting_up(setup: WorkerSetup): string {
  const since = new Date(setup.began_at * 1000).toISOString().replace('T', ' ').slice(0, 19);
  return `Still setting up since ${since} UTC`;
}
