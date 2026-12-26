/** The stored part of a cloud computer. Its machine row says who it is, and its presence says how it is. */
import { randomUUID } from 'node:crypto';
import { connected_accounts } from '../connections/connected.ts';
import { forget_copies } from '../connections/copies.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import type { KeptWorkView } from '../machines/contracts.ts';
import type { CloudProblem } from '../shared/cloud.ts';

/** Nobody signed this agent in yet. A person sees it as a part of the setup, not as a problem. */
export type StoredProblem = CloudProblem | { readonly kind: 'first_sign_in' };
export interface CloudComputer {
  readonly machine_id: string;
  /** The account that has its box. Null while no account is connected. */
  readonly account_id: string | null;
  readonly starting_since_ms: number;
  readonly waking_since_ms: number | null;
  readonly failed_tries: number;
  readonly problem: StoredProblem | null;
  readonly problem_since_ms: number | null;
}
interface Row extends Omit<CloudComputer, 'problem'> {
  readonly problem_kind: StoredProblem['kind'] | null;
  readonly problem_detail: string | null;
  readonly kept_work_json: string | null;
}
/** A removed machine without an account has no box, so nothing is left to do. */
const KEPT = '(removed_at_ms IS NULL OR account_id IS NOT NULL)';
function stored_problem(row: Row): StoredProblem | null {
  switch (row.problem_kind) {
    case null:
      return null;
    case 'sign_in':
      return { kind: 'sign_in', account: row.problem_detail! };
    case 'setup_failed':
      return { kind: 'setup_failed', reason: row.problem_detail! };
    case 'work_not_pushed': {
      const { kept, count } = JSON.parse(row.kept_work_json!) as {
        kept: KeptWorkView[];
        count: number;
      };
      return { kind: 'work_not_pushed', kept, count };
    }
    default:
      return { kind: row.problem_kind };
  }
}
function computer({ problem_kind, problem_detail, kept_work_json, ...stored }: Row): CloudComputer {
  const problem = stored_problem({ ...stored, problem_kind, problem_detail, kept_work_json });
  return { ...stored, problem };
}
export function list_cloud_computers(sql: ReadSql): CloudComputer[] {
  return sql
    .all<Row>(
      `SELECT cloud_computers.* FROM cloud_computers JOIN machines USING(machine_id) WHERE ${KEPT} ORDER BY machine_id`,
    )
    .map(computer);
}
export function read_cloud_computer(sql: ReadSql, machine_id: string): CloudComputer | null {
  const row = sql.get<Row>(
    `SELECT cloud_computers.* FROM cloud_computers JOIN machines USING(machine_id) WHERE machine_id=? AND ${KEPT}`,
    [machine_id],
  );
  return row ? computer(row) : null;
}
/** True until its box is deleted, also while it is not made yet. */
export function is_cloud_computer(sql: ReadSql, machine_id: string): boolean {
  return Boolean(
    sql.get(
      `SELECT 1 FROM cloud_computers JOIN machines USING(machine_id) WHERE machine_id=? AND ${KEPT}`,
      [machine_id],
    ),
  );
}
/** Nothing ever ran on it, so work can leave it without its answer. */
export function is_unborn_cloud_computer(sql: ReadSql, machine_id: string): boolean {
  return is_cloud_computer(sql, machine_id) && read_presence(sql, machine_id)?.identity == null;
}
/** Its row stays, so that a message to its finished Ticket can start a new one. */
export function was_cloud_computer(sql: ReadSql, machine_id: string): boolean {
  return Boolean(sql.get('SELECT 1 FROM cloud_computers WHERE machine_id=?', [machine_id]));
}
/** The key of the seller's account in Connections. */
export const CLOUD_ACCOUNT = 'fly_cloud';
/** The account that new boxes go to, or null until a person connected one. A signed-out one can make none. */
export function connected_account(sql: ReadSql): string | null {
  const accounts = connected_accounts(sql, CLOUD_ACCOUNT);
  return (accounts.find(({ state }) => state === 'active') ?? accounts[0])?.account_id ?? null;
}
/** The two accounts of the setup. A computer without GitHub cannot get the code of its Ticket. */
export function accounts_connected(sql: ReadSql): boolean {
  return (
    connected_account(sql) !== null &&
    connected_accounts(sql, 'github').some(({ state }) => state === 'active')
  );
}
/** Open Tickets that name a removed cloud computer. One that opens again after Done does. */
export function tickets_without_their_computer(sql: ReadSql): string[] {
  return sql
    .all<{ id: string }>(
      // CROSS JOIN keeps this order. SQLite starts with every Ticket else.
      `SELECT t.id FROM cloud_computers c CROSS JOIN machines m USING(machine_id) CROSS JOIN tickets t USING(machine_id)
       WHERE m.removed_at_ms IS NOT NULL AND NOT EXISTS (SELECT 1 FROM json_each(t.workflow_json,'$.stages') s
         WHERE json_extract(s.value,'$.id')=t.stage AND json_extract(s.value,'$.is_terminal'))`,
    )
    .map(({ id }) => id);
}
/** The tasks that need this account. A finished one counts until the seller deleted its computer. */
export function tasks_on(sql: ReadSql, account_id: string): number {
  return sql.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM cloud_computers WHERE account_id=?',
    [account_id],
  )!.count;
}
/** False after a person disconnected an account that they could not sign in to any more. */
export function account_exists(sql: ReadSql, account_id: string): boolean {
  return connected_accounts(sql, CLOUD_ACCOUNT).some(
    (account) => account.account_id === account_id,
  );
}
/** The caller names the new machine in its Ticket or Manager in the same write. */
export function insert_cloud_computer(
  tx: TransactionSql,
  account_id: string | null,
  now_ms: number,
): string {
  const machine_id = randomUUID();
  tx.run(
    "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES(?,'Cloud','laptop','orchid',0)",
    [machine_id],
  );
  // The credential comes with the setup, because nobody may save it.
  tx.run("INSERT INTO machine_executor_credentials(machine_id,platform) VALUES(?,'linux')", [
    machine_id,
  ]);
  tx.run('INSERT INTO cloud_computers(machine_id,account_id,starting_since_ms) VALUES(?,?,?)', [
    machine_id,
    account_id,
    now_ms,
  ]);
  return machine_id;
}
/**
 * `box_is_deleted`: the seller confirmed it, so the copies of the logins went with its disk. Else
 * Settings, Machines goes on naming them, because the box can still be there.
 */
export function end_cloud_computer(
  tx: TransactionSql,
  machine_id: string,
  box_is_deleted: boolean,
): void {
  if (box_is_deleted) forget_copies(tx, machine_id);
  write_problem(tx, machine_id, null, 0);
  tx.run('UPDATE cloud_computers SET account_id=NULL WHERE machine_id=?', [machine_id]);
}
export function write_account(tx: TransactionSql, machine_id: string, account_id: string): void {
  tx.run('UPDATE cloud_computers SET account_id=? WHERE machine_id=?', [account_id, machine_id]);
}
export function write_waking(tx: TransactionSql, machine_id: string, now_ms: number | null): void {
  tx.run('UPDATE cloud_computers SET waking_since_ms=? WHERE machine_id=?', [now_ms, machine_id]);
}
export function write_problem(
  tx: TransactionSql,
  machine_id: string,
  problem: StoredProblem | null,
  now_ms: number,
): void {
  const detail =
    problem?.kind === 'sign_in'
      ? problem.account
      : problem?.kind === 'setup_failed'
        ? problem.reason
        : null;
  const kept =
    problem?.kind === 'work_not_pushed'
      ? JSON.stringify({ kept: problem.kept, count: problem.count })
      : null;
  tx.run(
    // The time stays while the same problem goes on. For kept work it is the time of the last check.
    `UPDATE cloud_computers SET
       problem_since_ms=CASE WHEN ? IS NULL THEN NULL WHEN problem_kind IS ? AND problem_kind<>'work_not_pushed' THEN problem_since_ms ELSE ? END,
       problem_kind=?,problem_detail=?,kept_work_json=? WHERE machine_id=?`,
    [
      problem?.kind ?? null,
      problem?.kind ?? null,
      now_ms,
      problem?.kind ?? null,
      detail,
      kept,
      machine_id,
    ],
  );
}
export function write_failed_tries(tx: TransactionSql, machine_id: string, tries: number): void {
  tx.run('UPDATE cloud_computers SET failed_tries=? WHERE machine_id=?', [tries, machine_id]);
}
