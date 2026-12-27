import { find_account } from '../agent_accounts/index.ts';
import { CLOUD_DESTINATION } from '../cloud/bound.ts';
import { known_conversation_backend_key } from '../conversation/contracts.ts';
import { disabled_model } from '../conversation/backend_state.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { is_record } from '../core/records.ts';
import { home_machine_id } from '../machines/home.ts';
import { ORDINARY_MANAGERS } from '../managers/supervisors.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const absent = (thing: string, name: string) => `The ${thing} "${name}" does not exist.`;

export function missing_manager(sql: ReadSql, id: string): string | null {
  const manager = sql.get<{ title: string; archived_at: number | null }>(
    `SELECT title,archived_at FROM ${ORDINARY_MANAGERS} WHERE id=?`,
    [id],
  );
  if (!manager) return absent('Manager', id);
  return manager.archived_at === null ? null : `The Manager "${manager.title}" is archived.`;
}

function missing_machine(sql: ReadSql, id: string): string | null {
  if (id === CLOUD_DESTINATION) return null;
  const machine = sql.get<{ name: string; removed_at_ms: number | null }>(
    'SELECT name,removed_at_ms FROM machines WHERE machine_id=?',
    [id],
  );
  if (!machine) return absent('machine', id);
  return machine.removed_at_ms === null ? null : `The machine "${machine.name}" was removed.`;
}

function missing_account(sql: ReadSql, id: string, backend: string | null): string | null {
  const account = find_account(sql, id);
  // The first account of an agent has the name of the agent and needs no row.
  if (!account) return id === backend ? null : absent('account', id);
  return account.removed_at == null ? null : `The account "${account.name}" was removed.`;
}

/** The first thing that the input of a Ticket names and that is gone, in the words of the web. */
export function missing_in_ticket(sql: ReadSql, ticket: Record<string, unknown>): string | null {
  const worker_type = text(ticket.worker_type);
  const registry = configured_worker_type_registry();
  if (worker_type !== null && !registry.supported_worker_types().includes(worker_type))
    return absent('task type', worker_type);

  const reviewers = is_record(ticket.stage_reviewers) ? Object.values(ticket.stage_reviewers) : [];
  for (const one of [ticket.manager, ticket.ceiling_holder, ...reviewers]) {
    const id = is_record(one) && one.kind === 'manager' ? text(one.id) : null;
    const missing = id === null ? null : missing_manager(sql, id);
    if (missing) return missing;
  }

  const machine_id = text(ticket.machine_id);
  const machine = machine_id === null ? null : missing_machine(sql, machine_id);
  if (machine) return machine;

  const project_id = text(ticket.project_id);
  if (project_id !== null && !sql.get('SELECT 1 FROM projects WHERE id=?', [project_id]))
    return absent('project', project_id);
  const project = text(ticket.project);
  if (
    project !== null &&
    !sql.get('SELECT 1 FROM projects WHERE name=? COLLATE NOCASE', [project.trim()])
  )
    return absent('project', project);

  const blockers = Array.isArray(ticket.blocked_by_ticket_ids) ? ticket.blocked_by_ticket_ids : [];
  for (const id of blockers)
    if (typeof id === 'string' && !sql.get('SELECT 1 FROM tickets WHERE id=?', [id]))
      return absent('blocking task', id);

  const backend =
    text(ticket.employee_backend) ??
    (worker_type && registry.require(worker_type).worker_profile.default_backend);
  const known = known_conversation_backend_key(backend);
  if (backend && !known) return absent('agent', backend);
  const account_id = text(ticket.employee_account_id);
  const account = account_id === null ? null : missing_account(sql, account_id, backend);
  if (account) return account;
  const model = text(ticket.employee_launch_model);
  const disabled =
    known && model
      ? disabled_model(sql, known, model, machine_id ?? home_machine_id(sql), account_id)
      : null;
  return disabled === null ? null : `The model "${disabled}" is disabled.`;
}
