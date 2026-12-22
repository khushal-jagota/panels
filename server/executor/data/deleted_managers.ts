import type { ReadSql } from '../../core/database/contracts.ts';

/**
 * A run is on record before its folder exists, so a Manager with a run and no row was deleted.
 * An ID with no run is unknown, also after a restored backup, and must never count as deleted.
 */
export function deleted_manager_ids(
  sql: ReadSql,
  machine_id: string,
  ids: readonly string[],
): string[] {
  // A delete also removes the stored pair of an old `si_x` ID, so the usual rule finds `m_x`.
  return sql
    .all<{ id: string }>(
      `WITH asked AS (SELECT DISTINCT value AS id FROM json_each(?)),
         names AS (SELECT id,id AS manager_id FROM asked
           UNION ALL SELECT id,'m_'||substr(id,4) FROM asked WHERE substr(id,1,3)='si_'),
         runs AS MATERIALIZED (SELECT a.principal_id,MAX(a.closed_at_ms IS NULL AND i.machine_id=?) AS open_here
           FROM executor_child_assignments a LEFT JOIN executor_incarnations i USING(executor_incarnation)
           WHERE a.principal_kind='manager' GROUP BY a.principal_id)
       SELECT n.id FROM names n JOIN runs r ON r.principal_id=n.manager_id
       WHERE n.id NOT IN (SELECT legacy_id FROM manager_id_replacements)
         AND NOT EXISTS (SELECT 1 FROM names other JOIN managers m ON m.id=other.manager_id WHERE other.id=n.id)
       GROUP BY n.id HAVING NOT MAX(COALESCE(r.open_here,1)) ORDER BY n.id`,
      [JSON.stringify(ids), machine_id],
    )
    .map((row) => row.id);
}
