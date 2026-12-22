/** Which machine runs the server. The mark in the database is the one answer. */
import type { ReadSql } from '../core/database/contracts.ts';

/**
 * The machine with the home mark. A server move changes the mark while the new server runs, so
 * read it at each use and never keep the answer.
 */
export function home_machine_id(sql: ReadSql): string {
  const home = sql.get<{ machine_id: string }>('SELECT machine_id FROM machines WHERE is_home=1');
  if (home === undefined) throw new Error('No machine has the home mark.');
  return home.machine_id;
}
