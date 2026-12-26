/** The one answer to "what can this agent program do without a yes". Each driver translates it. */
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { read_dangerous_mode } from '../dangerous_mode/data.ts';
import type { StartAccess } from './contracts.ts';
import { declared_access, find_mode, modes_of } from './modes.ts';

/** Undefined: nobody chose. */
const read_choice = (sql: ReadSql, program: string): string | undefined =>
  sql.get<{ mode: string }>('SELECT mode FROM agent_access WHERE program=?', [program])?.mode;
export const read_mode = (sql: ReadSql, program: string) =>
  find_mode(program, read_choice(sql, program));

/** The program itself does not ask. An agent without a program is not free. */
export const is_free = (sql: ReadSql, program: string | null): boolean =>
  program !== null && read_mode(sql, program)?.acts === 'free';
/**
 * Can an agent of this program act now without a yes? Dangerous mode says yes to whatever a program
 * still asks. So this can change back, and nothing may save it as a lasting yes.
 */
export const acts_without_a_yes = (sql: ReadSql, program: string): boolean =>
  read_dangerous_mode(sql).enabled || is_free(sql, program);
/** Dangerous mode does not change it, except for a program that cannot ask. */
export function access_at_start(sql: ReadSql, program: string): StartAccess {
  if (declared_access(program).cannot_ask && read_dangerous_mode(sql).enabled)
    return { free: true };
  const mode = read_choice(sql, program);
  return { free: is_free(sql, program), ...(mode === undefined ? {} : { mode }) };
}

export function choose_program_modes(
  tx: TransactionSql,
  chosen: Readonly<Record<string, string>>,
  now: number,
): void {
  for (const [program, mode] of Object.entries(chosen)) {
    if (!modes_of(program).some(({ id }) => id === mode))
      throw new PlannerError('validation', `${program} has no mode ${JSON.stringify(mode)}.`, {
        program,
      });
    tx.run(
      `INSERT INTO agent_access(program,mode,changed_at) VALUES(?,?,?)
       ON CONFLICT(program) DO UPDATE SET mode=excluded.mode,changed_at=excluded.changed_at`,
      [program, mode, now],
    );
  }
}
