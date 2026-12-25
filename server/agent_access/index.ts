/** The one answer to "what can this agent program do without a question". Each driver translates it. */
import { has_a_choice } from '../shared/agentAccess.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { BUILT_IN_MANIFESTS, built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { AgentProgramAccess, DriverAccess, ProgramAccess } from './contracts.ts';

const WITH_A_CHOICE: DriverAccess = { choice: 'ask', starts_with: 'ask_first' };
const declared = (program: string): DriverAccess =>
  built_in_driver_of(program)?.manifest.access ?? WITH_A_CHOICE;

export function read_program_access(sql: ReadSql, program: string): AgentProgramAccess {
  const { choice, starts_with } = declared(program);
  const chosen = has_a_choice({ choice })
    ? sql.get<{ access: ProgramAccess }>('SELECT access FROM agent_access WHERE program=?', [
        program,
      ])
    : undefined;
  return { program, choice, access: chosen?.access ?? starts_with };
}
/** An agent without a program has none. */
export const has_full_access = (sql: ReadSql, program: string | null): boolean =>
  program !== null && read_program_access(sql, program).access === 'full';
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
