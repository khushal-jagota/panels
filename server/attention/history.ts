import { ticket_manager_fields } from '../managers/supervisors.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import type { Principal } from '../core/contracts.ts';
function installed(sql: TransactionSql): boolean {
  return !!sql.get(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='attention_history_metadata'",
  );
}
function destination(sql: TransactionSql, id: string): unknown {
  const row = sql.get<{
    id: string;
    title: string;
    project_id: string | null;
    manager_id: string;
  }>('SELECT id,title,project_id,manager_id FROM tickets WHERE id=?', [id]);
  return row
    ? {
        kind: 'ticket',
        id: row.id,
        title: row.title,
        url: `/#/workspace/${id}`,
        project_id: row.project_id,
        manager_id: ticket_manager_fields(row.manager_id).manager_id,
        attribution_basis: 'recorded',
      }
    : null;
}
export function capture_gate(
  sql: TransactionSql,
  { ticket_id, active, now }: { ticket_id: string; active: boolean; now: number },
): void {
  if (!installed(sql)) return;
  const opened = sql.get<{ id: number; observed_since: number }>(
    'SELECT id,observed_since FROM attention_gate_intervals WHERE ticket_id=? AND closed_at IS NULL',
    [ticket_id],
  );
  if (!active) {
    if (opened)
      sql.run('UPDATE attention_gate_intervals SET closed_at=? WHERE id=?', [
        Math.max(now, opened.observed_since),
        opened.id,
      ]);
    return;
  }
  if (opened) return;
  const target = destination(sql, ticket_id);
  if (!target) return;
  sql.run(
    'INSERT INTO attention_gate_intervals(ticket_id,destination_json,opened_at,observed_since) VALUES (?,?,?,?)',
    [ticket_id, JSON.stringify(target), now, now],
  );
}
export function record_approval(
  sql: TransactionSql,
  {
    ticket_id,
    field,
    principal,
    method,
    now,
  }: { ticket_id: string; field: string; principal: Principal; method: string; now: number },
): void {
  if (!installed(sql)) return;
  const target = destination(sql, ticket_id);
  if (!target) return;
  sql.run(
    'INSERT INTO attention_approval_events(ticket_id,field,actor_kind,actor_id,method,occurred_at,destination_json) VALUES (?,?,?,?,?,?,?)',
    [ticket_id, field, principal.kind, principal.id, method, now, JSON.stringify(target)],
  );
}
