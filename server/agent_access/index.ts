/** The one answer to "what can this agent program do without a question". Each driver translates it. */
import { has_a_choice } from '../shared/agentAccess.ts';
import { PlannerError } from '../core/contracts.ts';
import { read_dangerous_mode } from '../dangerous_mode/data.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { BUILT_IN_MANIFESTS, built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { AgentProgramAccess, DriverAccess, ProgramAccess } from './contracts.ts';

const WITH_A_CHOICE: DriverAccess = { choice: 'ask', starts_with: 'ask_first' };
const declared = (program: string): DriverAccess =>
  built_in_driver_of(program)?.manifest.access ?? WITH_A_CHOICE;

const read_choice = (sql: ReadSql, program: string): ProgramAccess | undefined =>
  has_a_choice(declared(program))
    ? sql.get<{ access: ProgramAccess }>('SELECT access FROM agent_access WHERE program=?', [
        program,
      ])?.access
    : undefined;

export function read_program_access(sql: ReadSql, program: string): AgentProgramAccess {
  const { choice, starts_with } = declared(program);
  return { program, choice, access: read_choice(sql, program) ?? starts_with };
}
/** The program itself does not ask. An agent without a program has no such access. */
export const has_full_access = (sql: ReadSql, program: string | null): boolean =>
  program !== null && read_program_access(sql, program).access === 'full';
/**
 * Can an agent of this program act now without a yes? Dangerous mode says yes to whatever a program
 * still asks. So this can change back, and nothing may save it as a lasting yes.
 */
export const acts_without_a_yes = (sql: ReadSql, program: string): boolean =>
  read_dangerous_mode(sql).enabled || has_full_access(sql, program);
/** Dangerous mode does not change it, except for a program that cannot ask: nothing can say yes there. */
export const access_at_start = (sql: ReadSql, program: string): ProgramAccess =>
  declared(program).choice === 'skip' && read_dangerous_mode(sql).enabled
    ? 'full'
    : read_program_access(sql, program).access;
export const read_agent_access = (sql: ReadSql): AgentProgramAccess[] =>
  BUILT_IN_MANIFESTS.map(({ driver_kind }) => read_program_access(sql, driver_kind));

export function choose_program_access(
  tx: TransactionSql,
  chosen: Readonly<Record<string, ProgramAccess>>,
  now: number,
): void {
  for (const [program, access] of Object.entries(chosen)) {
    if (!built_in_driver_of(program) || !has_a_choice(declared(program)))
      throw new PlannerError('validation', `${program} has no choice of access.`, { program });
    tx.run(
      `INSERT INTO agent_access(program,access,changed_at) VALUES(?,?,?)
       ON CONFLICT(program) DO UPDATE SET access=excluded.access,changed_at=excluded.changed_at`,
      [program, access, now],
    );
  }
}
