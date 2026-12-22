import { randomBytes } from 'node:crypto';
import type { Config } from '../core/config.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { read_manager_avatar } from '../managers/avatars.ts';
import { read_manager } from '../managers/data.ts';
import type { ManagerPackageResponse, Package, PackageHere, PackageText } from './contracts.ts';

interface PackageRow {
  draft: string | null;
  draft_revision: number;
  package_id: string | null;
  publish_key: string | null;
  published_revision: number | null;
  published_at: number | null;
}
const package_row = (sql: ReadSql, manager_id: string): PackageRow | undefined =>
  sql.get<PackageRow>(
    'SELECT draft,draft_revision,package_id,publish_key,published_revision,published_at FROM manager_packages WHERE manager_id=?',
    [manager_id],
  );

export function packages_here(sql: ReadSql): (id: string) => PackageHere {
  const rows = sql.all<{
    manager_id: string;
    added_package_id: string | null;
    published_id: string | null;
  }>(
    `SELECT p.manager_id, CASE WHEN m.archived_at IS NULL THEN p.added_package_id END AS added_package_id,
      CASE WHEN p.published_at IS NOT NULL THEN p.package_id END AS published_id
     FROM manager_packages p JOIN managers m ON m.id=p.manager_id`,
  );
  const added = new Map(rows.map((row) => [row.added_package_id, row.manager_id]));
  const published = new Map(rows.map((row) => [row.published_id, row.manager_id]));
  return (id) => ({
    added_manager_id: added.get(id) ?? null,
    author_manager_id: published.get(id) ?? null,
  });
}
export function record_added_package(tx: TransactionSql, manager_id: string, id: string): void {
  tx.run('INSERT INTO manager_packages(manager_id,added_package_id) VALUES(?,?)', [manager_id, id]);
}
export function save_draft(tx: TransactionSql, manager_id: string, draft: PackageText): void {
  read_manager(tx, manager_id);
  tx.run(
    `INSERT INTO manager_packages(manager_id,draft,draft_revision) VALUES(?,?,1)
     ON CONFLICT(manager_id) DO UPDATE SET draft=excluded.draft, draft_revision=draft_revision+1`,
    [manager_id, JSON.stringify(draft)],
  );
}
/** The look goes with the package, so a new look is a new draft to publish. */
export function renew_draft_for_look(tx: TransactionSql, manager_id: string): void {
  tx.run(
    'UPDATE manager_packages SET draft_revision=draft_revision+1 WHERE manager_id=? AND draft IS NOT NULL',
    [manager_id],
  );
}
export const chat_has_package_card = (sql: ReadSql, conversation_id: string): boolean =>
  sql.get(
    "SELECT 1 FROM conversation_events WHERE conversation_id=? AND kind='package_drafted' LIMIT 1",
    [conversation_id],
  ) !== undefined;
export function read_manager_package(
  sql: ReadSql,
  manager_id: string,
  config: Config,
): ManagerPackageResponse {
  return { ...manager_draft(sql, manager_id), list_enabled: Boolean(config.package_list_url) };
}
function manager_draft(sql: ReadSql, manager_id: string) {
  read_manager(sql, manager_id);
  const row = package_row(sql, manager_id);
  const draft: Package | null = row?.draft
    ? { ...JSON.parse(row.draft), ...read_manager_avatar(sql, manager_id) }
    : null;
  return {
    draft,
    draft_revision: row?.draft_revision ?? 0,
    published:
      row?.package_id && row.published_at !== null && row.published_revision !== null
        ? { id: row.package_id, revision: row.published_revision, published_at: row.published_at }
        : null,
  };
}
/** Saved before the request, so a repeat after a lost answer replaces the same package. */
export function prepare_publish(
  tx: TransactionSql,
  manager_id: string,
  revision: unknown,
): { id: string; key: string; package: Package } {
  const { draft, draft_revision } = manager_draft(tx, manager_id);
  if (!draft) throw new PlannerError('validation', 'This Manager has no draft of a package.');
  if (revision !== draft_revision)
    throw new PlannerError(
      'revision_conflict',
      'The draft changed after you opened it. Read it again, then publish.',
      { draft_revision },
    );
  tx.run(
    'UPDATE manager_packages SET package_id=?, publish_key=? WHERE manager_id=? AND package_id IS NULL',
    [randomBytes(12).toString('hex'), randomBytes(32).toString('hex'), manager_id],
  );
  const { package_id, publish_key } = package_row(tx, manager_id)!;
  return { id: package_id!, key: publish_key!, package: draft };
}
export function record_published(
  tx: TransactionSql,
  manager_id: string,
  revision: number,
  now: number,
): void {
  tx.run('UPDATE manager_packages SET published_revision=?, published_at=? WHERE manager_id=?', [
    revision,
    now,
    manager_id,
  ]);
}
