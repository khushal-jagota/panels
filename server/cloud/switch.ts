/** The switch of the home for cloud computers. It is off until The Boss or the User turns it on. */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';

/** While it is off, the home makes no box and starts no work. It still deletes a box that is finished. */
export function cloud_is_on(sql: ReadSql): boolean {
  return sql.get<{ enabled: number }>('SELECT enabled FROM cloud_switch')?.enabled === 1;
}
export function require_cloud_on(sql: ReadSql): void {
  if (!cloud_is_on(sql))
    throw new PlannerError('validation', 'Cloud computers are off in this home.');
}
export function turn_cloud(tx: TransactionSql, on: boolean): void {
  tx.run(
    'INSERT INTO cloud_switch(id,enabled) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled',
    [Number(on)],
  );
}
