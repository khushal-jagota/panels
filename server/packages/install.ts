import { ManagerSetupEventPayload, type ConversationEventPayload } from '../conversation/events.ts';
import { job_accounts } from '../connections/connected.ts';
import { PlannerError, OWNER } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { is_record } from '../core/records.ts';
import { choose, setup, store_setup, type Hired } from '../watches/hired.ts';
import { save, show, switch_script, refresh_hired } from '../watches/data.ts';
import type { ManagerSetup, PackageText } from './contracts.ts';

export function install_setup(
  tx: TransactionSql,
  manager: string,
  copy: Pick<PackageText, 'connections' | 'scripts'>,
  options: Record<string, unknown>,
  now: number,
) {
  if (!copy.connections?.length && !copy.scripts?.length) return;
  const all = job_accounts(tx);
  const choices = is_record(options.accounts) ? options.accounts : {};
  const jobs = (copy.connections ?? []).map((job) => {
    const account = choose(job, Object.hasOwn(choices, job.name) ? choices[job.name] : null, all);
    return { ...job, account, asked: !job.optional && !account, declined: false };
  });
  store_setup(tx, manager, { jobs, done: false });
  for (const script of copy.scripts ?? []) {
    const timer =
      'every_minutes' in script.schedule
        ? script.schedule
        : { timing: { ...script.schedule, zone: options.zone } };
    const info: Hired = {
      description: script.description,
      reads: script.reads,
      first: true,
      pending: null,
      missing: null,
      bindings: {},
    };
    save(
      tx,
      { kind: 'manager', id: manager },
      script.name,
      { create: true, text: script.source, ...timer },
      now,
      info,
    );
  }
}
export function read_setup(sql: ReadSql, manager: string): ManagerSetup | null {
  const value = setup(sql, manager);
  if (!value) return null;
  const all = job_accounts(sql);
  const scripts = sql
    .all<{ id: string }>(
      "SELECT id FROM watch_scripts WHERE actor_kind='manager' AND actor_id=? AND hired IS NOT NULL ORDER BY rowid",
      [manager],
    )
    .map(({ id }) => {
      const { name, text, on, hired, timing, every_seconds } = show(sql, OWNER, id);
      return { id, name, text, on, hired, timing, every_seconds };
    });
  return {
    ...value,
    jobs: value.jobs.map((job) => {
      const id = job.account ?? (job.declined ? null : choose(job, null, all));
      return { ...job, selected: all.find((a) => a.account_id === id) ?? null };
    }),
    scripts,
  };
}
export function change_setup(
  tx: TransactionSql,
  manager: string,
  body: Record<string, unknown>,
  now: number,
) {
  const value = setup(tx, manager);
  if (!value) throw new PlannerError('not_found', 'This Manager has no setup.');
  if (body.done === true) value.done = true;
  else if (typeof body.script === 'string' && typeof body.on === 'boolean') {
    const script = read_setup(tx, manager)?.scripts.find((s) => s.id === body.script);
    if (!script || (body.on && script.text !== body.text))
      throw new PlannerError(
        'revision_conflict',
        'Read the current script before switching it on.',
      );
    switch_script(tx, OWNER, script.id, body.on, now);
    return read_setup(tx, manager);
  } else {
    const job = value.jobs.find((j) => j.name === body.job);
    if (!job) throw new PlannerError('not_found', 'Choose a connection.');
    if (body.decline === true) job.declined = true;
    else {
      job.account = choose(job, body.account, job_accounts(tx));
      job.declined = false;
    }
  }
  store_setup(tx, manager, value);
  refresh_hired(tx, now, manager);
  return read_setup(tx, manager);
}

/** One saved row follows the first message. Both clients read its current choices from the home. */
export function setup_after_message(
  tx: TransactionSql,
  conversation: string,
  payloads: readonly ConversationEventPayload[],
) {
  if (!payloads.some((p) => p.kind === 'message_to_owner' && p.recipient.kind === 'owner'))
    return [];
  const row = tx.get<{ manager_id: string; title: string }>(
    `SELECT p.manager_id,m.title FROM agents a
    JOIN managers m ON a.agent_key='manager_'||m.id JOIN manager_packages p ON p.manager_id=m.id
    WHERE a.conversation_id=? AND p.setup IS NOT NULL AND json_extract(p.setup,'$.shown') IS NULL`,
    [conversation],
  );
  if (!row) return [];
  tx.run("UPDATE manager_packages SET setup=json_set(setup,'$.shown',1) WHERE manager_id=?", [
    row.manager_id,
  ]);
  return [new ManagerSetupEventPayload(row)];
}
