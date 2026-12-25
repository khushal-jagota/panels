import { ORDINARY_MANAGERS } from '../managers/supervisors.ts';
import { supervisor } from '../core/authority/service.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { RunFailure } from './contracts.ts';
import { FROM_OUTSIDE, write_source_failure_notice } from '../needs/data.ts';
const failure_messages: Record<string, string> = {
  runtime_failure: 'The source script failed.',
  malformed_protocol: 'The source sent an invalid host message.',
  credential_unavailable: 'A required credential is unavailable.',
  service_failed: 'A connected service did not do the request.',
  signed_out: 'A connected service is signed out.',
  needs_user: 'The permissions of a connected service stopped it.',
  transport_failure: 'The provider request failed.',
  http_error: 'The provider returned an HTTP error.',
  invalid_json: 'The provider returned invalid JSON.',
  invalid_output: 'The source returned invalid output.',
  stale_definition: 'The saved source script changed during the run.',
  budget_exhausted: 'The run exceeded its execution timeout.',
  interrupted: 'The collection stopped before completion.',
};
export function failure_message(
  f: {
    code: string;
    budget: string | null;
    http_status: number | null;
    exception_type?: string | null;
    source_line?: number | null;
    response_body?: string | null;
  } | null,
): string | null {
  if (!f) return null;
  let message =
    f.code === 'budget_exhausted' && f.budget !== null && f.budget !== 'wall_seconds'
      ? 'The run exceeded an execution limit.'
      : failure_messages[f.code]!;
  if (['service_failed', 'signed_out', 'needs_user'].includes(f.code) && f.response_body)
    message += ` ${f.response_body}`;
  if (f.budget !== null) message += ` Limit: ${f.budget}.`;
  if (f.http_status !== null) message += ` HTTP status: ${f.http_status}.`;
  if (f.exception_type != null) message += ` ${f.exception_type}.`;
  if (f.source_line != null) message += ` Source line: ${f.source_line}.`;
  return message;
}
export function notify_episode(
  sql: TransactionSql,
  source: Record<string, unknown>,
  now: number,
): void {
  const episode = sql.get<{ episode: number; latest_run_id: string }>(
    'SELECT episode,latest_run_id FROM measure_source_failure_episodes WHERE source_id=? AND closed_at IS NULL',
    [String(source.id)],
  );
  if (!episode) return;
  const run = sql.get<{
    id: string;
    failure: string | null;
    required_outputs: string;
    dataset_outputs: string;
  }>('SELECT id,failure,required_outputs,dataset_outputs FROM measure_source_runs WHERE id=?', [
    episode.latest_run_id,
  ]);
  if (!run) throw new PlannerError('not_found', 'source run does not exist');
  const project = sql.get<{ name: string }>('SELECT name FROM projects WHERE id=?', [
      String(source.project_id),
    ]),
    success = sql.get<{ finished_at: number }>(
      "SELECT finished_at FROM measure_source_runs WHERE source_id=? AND mode='collection' AND status='succeeded' ORDER BY finished_at DESC,rowid DESC LIMIT 1",
      [String(source.id)],
    );
  const failed: RunFailure | null = run.failure ? JSON.parse(run.failure) : null;
  const said = failed?.code === 'service_failed' ? failed.response_body : null;
  const message =
    failure_message(said ? { ...failed!, response_body: null } : failed) ?? 'No failure details.';
  const dates = [
    ...(JSON.parse(run.required_outputs) as { required_date: string }[]).slice(0, 5),
    ...(JSON.parse(run.dataset_outputs) as { required_date: string }[]).slice(0, 5),
  ].map((v) => v.required_date);
  const about = `Measure source ${JSON.stringify(String(source.name))} in ${project?.name ?? source.project_id} / ${source.account}`;
  const facts = `Last successful collection timestamp: ${success?.finished_at ?? 'none'}. Suggested collection dates: ${[...new Set(dates)].join(', ')}. Inspect source ${source.id} and run ${run.id}.`;
  const once = 'You hear this one time until it collects again.';
  const waits = `${about} waits for the User. The script is fine, so do not change it. ${message} ${facts}`;
  let summary: string;
  if (failed?.code === 'interrupted')
    summary = `${about} did not collect, because an update or a stop of the server cut the run. The script is fine, so do not change it. ${facts} If the script changes something in a service, look there first. Then collect with measure-source request-run. ${once}`;
  else if (failed?.code === 'signed_out')
    summary = `${waits} After the sign-in, collect with measure-source request-run. ${once}`;
  else if (failed?.code === 'needs_user')
    summary = `${waits} Collect with measure-source request-run. If the User must allow the script, that run puts the request in your chat. After the answer, request-run again. ${once}`;
  else {
    summary = `${about} failed. ${message} ${facts} Repair the source script with measure-source submit-script, then request-run to collect. Ask the User or The Boss to replace a credential. If you cannot repair it, message the User through the existing conversation route. Only a successful collection restores source health.`;
    if (said) summary += `\n${FROM_OUTSIDE}\n\n${said}`;
  }
  let target: Principal = { kind: 'chief', id: 'chief' };
  if (source.responsible_kind === 'manager')
    target = { kind: 'manager', id: String(source.responsible_manager_id) };
  if (source.responsible_kind === 'ticket') {
    const manager = supervisor(sql, String(source.responsible_ticket_id));
    if (manager && !is_archived_manager(sql, manager)) target = { kind: 'manager', id: manager };
  }
  write_source_failure_notice(sql, {
    source_id: String(source.id),
    episode: episode.episode,
    responsibility_revision: Number(source.responsibility_revision),
    recipient: target,
    summary,
    now,
  });
}
export function require_sources_handed_off(sql: ReadSql, id: string) {
  if (sql.get('SELECT 1 FROM measure_sources WHERE responsible_ticket_id=? LIMIT 1', [id]))
    throw new PlannerError(
      'validation',
      'Transfer or delete the Ticket’s measure sources before deleting the Ticket.',
    );
}

function is_archived_manager(sql: ReadSql, id: string): boolean {
  return (
    sql.get('SELECT 1 FROM managers WHERE id=? AND archived_at IS NOT NULL', [id]) !== undefined
  );
}
export function responsibility(sql: TransactionSql, p: Principal): void {
  if (!['chief', 'manager', 'ticket'].includes(p.kind) || (p.kind === 'chief' && p.id !== 'chief'))
    throw new PlannerError('validation', 'a source needs The Boss, a Manager or a Ticket');
  if (p.kind === 'manager' && !sql.get(`SELECT 1 FROM ${ORDINARY_MANAGERS} WHERE id=?`, [p.id]))
    throw new PlannerError('validation', 'responsible Manager does not exist');
  if (p.kind === 'manager' && is_archived_manager(sql, p.id))
    throw new PlannerError('validation', 'responsible Manager is archived');
  if (p.kind === 'ticket' && !sql.get('SELECT 1 FROM tickets WHERE id=?', [p.id]))
    throw new PlannerError('validation', 'responsible Ticket does not exist');
}
export function hand_over_sources(
  tx: TransactionSql,
  from: { kind: 'manager' | 'ticket'; id: string },
  to: Principal,
  now: number,
): void {
  for (const source of tx.all<{ id: string; responsibility_revision: number }>(
    `SELECT id,responsibility_revision FROM measure_sources WHERE responsible_${from.kind}_id=? ORDER BY id`,
    [from.id],
  ))
    set_responsible(tx, source.id, to, source.responsibility_revision, now);
}
export function set_responsible(
  sql: TransactionSql,
  id: string,
  responsible: Principal,
  expected_revision: number,
  now: number,
): void {
  const source = sql.get<Record<string, unknown>>('SELECT * FROM measure_sources WHERE id=?', [id]);
  if (!source) throw new PlannerError('not_found', 'measure source does not exist');
  if (source.responsibility_revision !== expected_revision)
    throw new PlannerError('stale_claim', 'source responsibility changed');
  responsibility(sql, responsible);
  const current_id =
    source.responsible_kind === 'chief'
      ? 'chief'
      : (source.responsible_manager_id ?? source.responsible_ticket_id);
  if (source.responsible_kind === responsible.kind && current_id === responsible.id) return;
  sql.run(
    `UPDATE measure_sources SET responsible_kind=?,responsible_manager_id=?,responsible_ticket_id=?,
 responsibility_revision=responsibility_revision+1,updated_at=? WHERE id=?`,
    [
      responsible.kind,
      responsible.kind === 'manager' ? responsible.id : null,
      responsible.kind === 'ticket' ? responsible.id : null,
      now,
      id,
    ],
  );
  notify_episode(
    sql,
    sql.get<Record<string, unknown>>('SELECT * FROM measure_sources WHERE id=?', [id])!,
    now,
  );
}
