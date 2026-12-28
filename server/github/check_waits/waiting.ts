/** Who waits for checks now. Other areas ask here and never read `check_waits`. */
import type { ReadSql } from '../../core/database/contracts.ts';

/** The conversations whose agent the home wakes with the result. A finished agent hears none. */
export function conversations_waiting_for_checks(
  sql: ReadSql,
  ids: Iterable<string>,
): ReadonlySet<string> {
  // One parameter: server start names every conversation, past SQLite's parameter limit.
  const named = JSON.stringify([...new Set(ids)]);
  return new Set(
    sql
      .all<{ conversation_id: string }>(
        `SELECT t.conversation_id FROM check_waits w JOIN tickets t ON t.id=w.actor_id
          WHERE w.actor_kind='ticket' AND t.stage!='done'
            AND t.conversation_id IN (SELECT value FROM json_each(@ids))
        UNION
        SELECT a.conversation_id FROM check_waits w JOIN managers m ON m.id=w.actor_id
          JOIN agents a ON a.agent_key='manager_'||m.id
          WHERE w.actor_kind IN ('chief','manager') AND m.archived_at IS NULL
            AND a.conversation_id IN (SELECT value FROM json_each(@ids))`,
        { ids: named },
      )
      .map(({ conversation_id }) => conversation_id),
  );
}
