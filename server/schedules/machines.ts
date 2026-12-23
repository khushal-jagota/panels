/** A schedule saves the machine that its Tickets run on. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { read_machine } from '../machines/data.ts';

const ON_MACHINE = "ticket IS NOT NULL AND json_extract(ticket,'$.input.machine_id')=?";

/** Those that run again. A schedule that ended names its machine only for the record. */
export function schedules_on_machine(
  sql: ReadSql,
  machine_id: string,
): { id: string; name: string }[] {
  return sql.all<{ id: string; name: string }>(
    `SELECT id,name FROM manager_schedules WHERE next_at IS NOT NULL AND ${ON_MACHINE} ORDER BY name,id`,
    [machine_id],
  );
}
export function move_schedules(tx: TransactionSql, from: string, to: string): void {
  tx.run(
    `UPDATE manager_schedules SET ticket=json_set(ticket,'$.input.machine_id',?,'$.machine',?) WHERE ${ON_MACHINE}`,
    [to, read_machine(tx, to).name, from],
  );
}
