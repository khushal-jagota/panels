import { supervisor_agent_key, type SupervisorOwner } from '../managers/supervisors.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { canonical_principal } from '../agent_identity/data.ts';
import { home_machine_id } from './home.ts';
import {
  can_execute_machine,
  machine_never_joins_refusal,
  machine_unavailable_reason,
} from '../tickets/locale_configuration.ts';
import { read_machine } from './data.ts';
import { judge_presence, machine_takes_managers } from '../executor/logic/presence.ts';
import { read_presence } from '../executor/home_presence_store.ts';

export function conversation_machine_id(sql: ReadSql, conversation_id: string): string | null {
  const principal = canonical_principal(sql, conversation_id);
  if (principal?.kind === 'ticket')
    return (
      sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [principal.id])
        ?.machine_id ?? null
    );
  return (
    sql.get<{ machine_id: string }>(
      'SELECT machine_id FROM conversations WHERE conversation_id=?',
      [conversation_id],
    )?.machine_id ?? null
  );
}

export function chosen_agent_machine_id(sql: ReadSql, agent_key: string): string | null {
  return (
    sql.get<{ machine_id: string | null }>('SELECT machine_id FROM agents WHERE agent_key=?', [
      agent_key,
    ])?.machine_id ?? null
  );
}

export function agent_machine_id(sql: ReadSql, agent: SupervisorOwner): string {
  const agent_key = supervisor_agent_key(agent);
  const chosen = chosen_agent_machine_id(sql, agent_key);
  if (chosen !== null) return chosen;
  const current = sql.get<{ conversation_id: string | null }>(
    'SELECT conversation_id FROM agents WHERE agent_key=?',
    [agent_key],
  )?.conversation_id;
  if (current != null) {
    const machine = conversation_machine_id(sql, current);
    if (machine !== null) return machine;
  }
  const identity = (name: string) =>
    "(SELECT json_extract(value,'$[1]') FROM json_each(CASE WHEN json_valid(identity_environment_variables) " +
    "THEN identity_environment_variables ELSE '[]' END) WHERE json_extract(value,'$[0]')=" +
    `'${name}' LIMIT 1)`;
  const latest =
    agent.kind === 'chief'
      ? sql.get<{ machine_id: string }>(
          `SELECT machine_id FROM conversations WHERE ${identity('PLAN_ACTOR')}='chief' ORDER BY created_at DESC,rowid DESC LIMIT 1`,
        )
      : sql.get<{ machine_id: string }>(
          "SELECT c.machine_id FROM conversation_history_catalog h JOIN conversations c USING(conversation_id) WHERE h.owner_kind='manager' AND h.owner_id=? ORDER BY c.created_at DESC,c.rowid DESC LIMIT 1",
          [agent.id],
        );
  return latest?.machine_id ?? home_machine_id(sql);
}

export function conversation_machine_refusal(
  sql: ReadSql,
  conversation_id: string,
): PlannerError | null {
  const kind = canonical_principal(sql, conversation_id)?.kind;
  if (kind === 'ticket' || kind === 'reviewer') return null;
  const machine_id = conversation_machine_id(sql, conversation_id);
  if (machine_id === null) return null;
  const never = machine_never_joins_refusal(machine_id, sql, { conversation_id });
  if (never !== null) return never;
  if (
    can_execute_machine(machine_id, sql) &&
    (kind !== 'manager' || machine_takes_managers(read_presence(sql, machine_id), Date.now()))
  )
    return null;
  return new PlannerError('validation', machine_unavailable_reason(machine_id, sql), {
    conversation_id,
    machine_id,
  });
}

export function conversation_machine_waiting_reason(
  sql: ReadSql,
  conversation_id: string,
  now_ms: number,
): string | null {
  const machine_id = conversation_machine_id(sql, conversation_id);
  if (machine_id === null) return null;
  const never = machine_never_joins_refusal(machine_id, sql, {});
  if (never !== null) return never.message;
  const presence = read_presence(sql, machine_id);
  if (presence?.refusal) return machine_unavailable_reason(machine_id, sql);
  if (
    can_execute_machine(machine_id, sql) &&
    judge_presence(presence, now_ms).presence === 'present' &&
    (canonical_principal(sql, conversation_id)?.kind !== 'manager' ||
      machine_takes_managers(presence, now_ms))
  )
    return null;
  return `Waiting for ${read_machine(sql, machine_id).name}`;
}
