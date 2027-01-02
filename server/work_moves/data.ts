import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_manager } from '../managers/data.ts';
import {
  ORDINARY_MANAGERS,
  supervisor_agent_key,
  supervisor_id,
  ticket_manager_fields,
} from '../managers/supervisors.ts';
import { read_chief_settings } from '../worker_settings/service.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { read_present_machine, ticket_locale } from '../machines/data.ts';
import { read_server_location } from '../server_link/data.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { read_awaited_home, write_awaited_home } from './homes_data.ts';
import type { AwaitedHome } from './homes_data.ts';
import type { WorkMoveOwner, WorkMoveProof, WorkMoveStatus } from './contracts.ts';

export function move_account(work: ReturnType<typeof read_work>): string {
  if (!work.account_id)
    throw new PlannerError('validation', 'Choose an account before moving this work.');
  return work.account_id;
}

export function read_work(sql: ReadSql, owner: WorkMoveOwner) {
  if (owner.kind === 'ticket') {
    const ticket = read_ticket(sql, owner.id);
    const defaults =
      ticket.employee_launch_model === null && ticket.worker_type !== null
        ? configured_worker_type_registry().require(ticket.worker_type).worker_profile
        : null;
    return {
      title: ticket.title,
      machine_id: ticket.machine_id,
      conversation_id: ticket.conversation_id,
      backend: parse_backend_instance_id(ticket.employee_backend),
      account_id: ticket.employee_account_id,
      model: ticket.employee_launch_model ?? defaults?.default_model ?? null,
      home_move_id: null,
      record: { ...ticket, ...ticket_manager_fields(ticket.manager_id) },
    };
  }
  const agent_key = supervisor_agent_key(owner);
  /** Set until the home of an earlier move arrived. */
  const home_move_id = read_awaited_home(sql, supervisor_id(owner))?.move_id ?? null;
  const conversation_id =
    sql.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM agents WHERE agent_key=?',
      [agent_key],
    )?.conversation_id ?? null;
  if (owner.kind === 'manager') {
    const manager = read_manager(sql, owner.id).item;
    return {
      title: manager.title,
      machine_id: agent_machine_id(sql, owner),
      conversation_id,
      backend: manager.manager_launch_configuration.employee_backend,
      account_id: manager.manager_launch_configuration.employee_account_id,
      model: manager.manager_launch_configuration.employee_launch_model,
      home_move_id,
      record: manager,
    };
  }
  const chief = read_chief_settings(sql);
  return {
    title: chief.label,
    machine_id: agent_machine_id(sql, owner),
    conversation_id,
    backend: parse_backend_instance_id(chief.launch_defaults.employee_backend),
    account_id: chief.launch_defaults.employee_account_id,
    model: chief.launch_defaults.employee_launch_model,
    home_move_id,
    record: { label: chief.label, recap: chief.recap, launch_defaults: chief.launch_defaults },
  };
}
export function write_work_destination(
  tx: TransactionSql,
  owner: WorkMoveOwner,
  expected: Pick<ReturnType<typeof read_work>, 'machine_id' | 'conversation_id' | 'home_move_id'>,
  machine_id: string,
  proof: WorkMoveProof,
  now: number,
  note?: string,
  /** The home that the new machine must bring first. */
  home: AwaitedHome | null = null,
): void {
  // The machine can be removed while the source proves its stop.
  read_present_machine(tx, machine_id);
  const current = read_work(tx, owner);
  if (
    current.machine_id !== expected.machine_id ||
    current.conversation_id !== expected.conversation_id ||
    current.home_move_id !== expected.home_move_id
  )
    throw new PlannerError(
      'validation',
      'The work changed while the source machine checked it. Retry the move.',
    );
  if (current.conversation_id !== null)
    tx.run('DELETE FROM agent_launch_tokens WHERE conversation_id=?', [current.conversation_id]);
  if (owner.kind === 'ticket') {
    apply(tx, 'move', owner.id, { machine_id, proof, now, note });
  } else {
    tx.run(
      'INSERT INTO agents(agent_key,conversation_id,machine_id) VALUES (?,NULL,?) ON CONFLICT(agent_key) DO UPDATE SET conversation_id=NULL,machine_id=excluded.machine_id',
      [supervisor_agent_key(owner), machine_id],
    );
    write_awaited_home(tx, supervisor_id(owner), home);
  }
}
export function work_move_status(sql: ReadSql): WorkMoveStatus {
  const location = read_server_location(sql);
  const home = sql.get<{ machine_id: string }>('SELECT machine_id FROM machines WHERE is_home=1');
  return {
    move_everything_machine_id:
      location?.state === 'active' && location.move_number > 0 ? (home?.machine_id ?? null) : null,
  };
}
/** With a machine, only its Tickets. The check of a stage reads JSON, so it comes after that choice. */
export function unfinished_tickets(sql: ReadSql, machine_id: string | null = null) {
  return sql
    .all<{ id: string }>(
      `SELECT id FROM tickets WHERE ${machine_id === null ? '' : 'machine_id=? AND '}NOT EXISTS (SELECT 1 FROM json_each(workflow_json,'$.stages') s WHERE json_extract(s.value,'$.id')=stage AND json_extract(s.value,'$.is_terminal')) ORDER BY id`,
      machine_id === null ? [] : [machine_id],
    )
    .map(({ id }) => ({ kind: 'ticket' as const, id }));
}
export function unfinished_work(sql: ReadSql): WorkMoveOwner[] {
  return [
    ...unfinished_tickets(sql),
    ...sql
      .all<{ id: string }>(`SELECT id FROM ${ORDINARY_MANAGERS} WHERE settled=0 ORDER BY id`)
      .map(({ id }) => ({ kind: 'manager' as const, id })),
    { kind: 'chief' as const },
  ];
}
