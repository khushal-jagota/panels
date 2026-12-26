/** The list of agent programs for Settings: the modes of each one, and what a change does now. */
import { list_readings } from '../conversation/account_readings/index.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import type { AgentProgramSettings, MissingSandbox } from './contracts.ts';
import { read_mode } from './index.ts';
import { modes_of } from './modes.ts';

export function read_program_settings(sql: ReadSql): AgentProgramSettings[] {
  const computers = new Map(
    sql
      .all<{ machine_id: string; name: string }>(
        'SELECT machine_id,name FROM machines WHERE removed_at_ms IS NULL',
      )
      .map(({ machine_id, name }) => [machine_id, name]),
  );
  const cards = list_readings(sql).filter(
    ({ machine_id, snapshot }) => computers.has(machine_id) && snapshot?.installed,
  );
  const working = new Map(
    sql
      .all<{ program: string; agents: number }>(
        `SELECT backend_key AS program,COUNT(*) AS agents FROM conversations
         WHERE conversation_id IN (SELECT conversation_id FROM conversation_lifecycle_facts
           WHERE kind='turn' AND status IN ('intent','running')) GROUP BY backend_key`,
      )
      .map(({ program, agents }) => [program, agents]),
  );
  return BUILT_IN_DRIVERS.map(({ driver_kind, client, manifest, capabilities: { sessions } }) => {
    const here = cards.filter(({ backend_key }) => backend_key === driver_kind);
    // Each account of a program has a card, and the computer is the same.
    const missing = new Map<string, MissingSandbox>();
    for (const { machine_id, snapshot } of here)
      if (snapshot?.missing_sandbox_tools)
        missing.set(machine_id, {
          computer: computers.get(machine_id)!,
          tools: snapshot.missing_sandbox_tools.names,
          install_command: snapshot.missing_sandbox_tools.install_command,
        });
    const now = read_mode(sql, driver_kind);
    return {
      program: driver_kind,
      label: manifest.access?.name ?? client.label,
      modes: modes_of(driver_kind),
      mode: now?.id ?? null,
      detail: now?.detail ?? null,
      installed: here.length > 0,
      working: working.get(driver_kind) ?? 0,
      takes_change:
        sessions.fixesAccessAtStart && !sessions.changesAccessWhileRunning ? 'next_message' : 'now',
      missing_sandbox: [...missing.values()],
    };
  });
}
