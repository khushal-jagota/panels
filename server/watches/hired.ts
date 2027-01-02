import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { PackageConnection, PackageScript } from '../packages/contracts.ts';
import type { WatchRow } from './data.ts';

export interface LocalJob extends PackageConnection {
  account: string | null;
  asked: boolean;
  declined: boolean;
}
export interface Setup {
  jobs: LocalJob[];
  done: boolean;
}
export interface Hired {
  description: string;
  reads: PackageScript['reads'];
  first: boolean;
  failed?: boolean;
  pending: 'testing' | 'waiting' | null;
  missing: string | null;
  bindings: Record<string, { account: string; service: string }>;
}
export function hired(row: WatchRow): Hired | null {
  return row.hired ? JSON.parse(row.hired) : null;
}
export function setup(sql: ReadSql, manager: string): Setup | null {
  const value = sql.get<{ setup: string | null }>(
    'SELECT setup FROM manager_packages WHERE manager_id=?',
    [manager],
  )?.setup;
  return value ? JSON.parse(value) : null;
}
export function store_setup(tx: TransactionSql, manager: string, value: Setup) {
  tx.run('UPDATE manager_packages SET setup=? WHERE manager_id=?', [
    JSON.stringify(value),
    manager,
  ]);
}
export function accounts(sql: ReadSql) {
  return sql.all<{
    account_id: string;
    service: string;
    state: 'active' | 'signed_out';
    name: string | null;
    service_name: string;
  }>(
    'SELECT account_id,service,state,name,service_name FROM connection_accounts ORDER BY created_at,account_id',
  );
}
export function choose(job: PackageConnection, id: unknown, all: ReturnType<typeof accounts>) {
  const matches = all.filter((a) => a.state === 'active' && job.services.includes(a.service));
  if (id == null) return matches.length === 1 ? matches[0]!.account_id : null;
  if (typeof id !== 'string' || !matches.some((a) => a.account_id === id))
    throw new PlannerError('validation', 'Choose a connected account for ' + job.name + '.');
  return id;
}
export function resolve_jobs(sql: ReadSql, row: WatchRow, info: Hired) {
  const jobs = setup(sql, row.actor_id)?.jobs ?? [];
  const all = accounts(sql);
  const bindings: Hired['bindings'] = Object.create(null);
  let missing: string | null = null;
  for (const { connection } of info.reads) {
    const job = jobs.find((j) => j.name === connection);
    const id = job && (job.account ?? (job.declined ? null : choose(job, null, all)));
    const match = all.find((a) => a.account_id === id && a.state === 'active');
    if (match) bindings[connection] = { account: match.account_id, service: match.service };
    else missing ??= connection;
  }
  return { bindings, missing };
}
export function changed(sql: ReadSql, row: WatchRow) {
  const info = hired(row);
  if (!info || (!info.pending && !row.enabled)) return false;
  const next = resolve_jobs(sql, row, info);
  return (
    next.missing !== info.missing || JSON.stringify(next.bindings) !== JSON.stringify(info.bindings)
  );
}
