import { require_home_sign_in } from '../agent_sign_ins/agents.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { check_edited_fields } from '../core/stale_save.ts';
import { is_cloud_computer } from '../cloud/data.ts';
import { home_machine_id } from './home.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { machine_can_run, machine_driver_kinds } from '../executor/machine_drivers.ts';
import type { TicketLocale } from '../tickets/contracts.ts';
import { MACHINE_ICONS, MACHINE_COLORS, type Machine } from './contracts.ts';

export function read_machine(sql: ReadSql, machine_id: string): Machine {
  const row = sql.get<Omit<Machine, 'is_home'> & { is_home: number }>(
    'SELECT machine_id,name,icon,color,is_home FROM machines WHERE machine_id=?',
    [machine_id],
  );
  if (!row) throw new PlannerError('validation', 'Unknown machine destination', { machine_id });
  return { ...row, is_home: Boolean(row.is_home) };
}

export function machine_is_removed(sql: ReadSql, machine_id: string): boolean {
  return Boolean(
    sql.get('SELECT 1 FROM machines WHERE machine_id=? AND removed_at_ms IS NOT NULL', [
      machine_id,
    ]),
  );
}
/** For new work and for a change. A removed machine keeps only its name, for the history. */
export function read_present_machine(sql: ReadSql, machine_id: string): Machine {
  const machine = read_machine(sql, machine_id);
  if (machine_is_removed(sql, machine_id))
    throw new PlannerError('validation', `${machine.name} was removed. Choose another machine.`, {
      machine_id,
    });
  return machine;
}

/** The machines that a person added. A cloud computer shows only at its Ticket or Manager. */
export function list_machines(sql: ReadSql): Machine[] {
  return list_all_machines(sql).filter(({ machine_id }) => !is_cloud_computer(sql, machine_id));
}
/** Every machine that was not removed, for updates and logs. */
export function list_all_machines(sql: ReadSql): Machine[] {
  return sql
    .all<{ machine_id: string }>(
      'SELECT machine_id FROM machines WHERE removed_at_ms IS NULL ORDER BY is_home DESC,name,machine_id',
    )
    .map(({ machine_id }) => read_machine(sql, machine_id));
}

/** The stored locale tells whether a Ticket runs on the home. The apps still read it. */
export function ticket_locale(sql: ReadSql, machine_id: string): TicketLocale {
  return machine_id === home_machine_id(sql) ? 'vps' : 'external';
}

/** Each cloud computer belongs to one Ticket or Manager. */
export function refuse_used_cloud_computer(sql: ReadSql, machine_id: string): void {
  if (
    is_cloud_computer(sql, machine_id) &&
    sql.get(
      'SELECT 1 FROM tickets WHERE machine_id=? UNION ALL SELECT 1 FROM agents WHERE machine_id=?',
      [machine_id, machine_id],
    )
  )
    throw new PlannerError(
      'validation',
      'This cloud computer belongs to other work. Choose a new one.',
      { machine_id },
    );
}
export function resolve_destination(
  sql: ReadSql,
  machine_id: string | null,
  backend: BackendInstanceId,
): { machine_id: string; locale: TicketLocale } {
  const selected = machine_id ?? home_machine_id(sql);
  const machine = read_present_machine(sql, selected);
  if (is_cloud_computer(sql, selected)) {
    refuse_used_cloud_computer(sql, selected);
    require_home_sign_in(backend);
    return { machine_id: selected, locale: ticket_locale(sql, selected) };
  }
  if (!machine_can_run(machine_driver_kinds(sql, selected), backend))
    throw new PlannerError(
      'validation',
      `${machine.name} must report support for ${backend} before you can create a Ticket.`,
      {
        machine_id: selected,
        employee_backend: backend,
      },
    );
  return { machine_id: selected, locale: ticket_locale(sql, selected) };
}

export function edit_machine(
  tx: TransactionSql,
  machine_id: string,
  payload: Record<string, unknown>,
): Machine {
  const old = read_present_machine(tx, machine_id);
  const { edited_from, ...body } = payload;
  if (Object.keys(body).some((key) => !['name', 'icon', 'color'].includes(key)))
    throw new PlannerError('validation', 'Only machine name, icon, and color are editable');
  const name = Object.hasOwn(body, 'name') ? body.name : old.name;
  const icon = Object.hasOwn(body, 'icon') ? body.icon : old.icon;
  const color = Object.hasOwn(body, 'color') ? body.color : old.color;
  const display_name = validated_machine_name(name);
  if (
    !MACHINE_ICONS.some((value) => value === icon) ||
    !MACHINE_COLORS.some((value) => value === color)
  )
    throw new PlannerError('validation', 'Unknown machine icon or color');
  const next = { name: display_name, icon, color };
  check_edited_fields(edited_from, old, next, Object.keys(body), 'machine', { machine_id });
  tx.run('UPDATE machines SET name=?,icon=?,color=? WHERE machine_id=?', [
    display_name,
    icon as string,
    color as string,
    machine_id,
  ]);
  return read_machine(tx, machine_id);
}

export function validated_machine_name(value: unknown): string {
  const name =
    typeof value === 'string'
      ? (value.match(
          /[^\p{White_Space}\u001c-\u001f](?:[\s\S]*[^\p{White_Space}\u001c-\u001f])?/u,
        )?.[0] ?? '')
      : '';
  if (!name || Array.from(name).length > 80)
    throw new PlannerError('validation', 'Machine name must contain 1 to 80 characters');
  return name;
}
