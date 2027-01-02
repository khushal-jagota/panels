import type { ReadSql } from '../core/database/contracts.ts';
import type { Description, Kind } from '../things/index.ts';
import { workflow_from_row } from '../worker_types/store.ts';

/** A Ticket as a thing that a link can open. Its changes keep their own door, `tickets/core/`. */
export const ticket_kind: Kind = {
  name: 'Ticket',
  describe(sql: ReadSql, _viewer, ids) {
    const rows = sql.all<{ id: string; title: string; stage: string; workflow_json: string }>(
      'SELECT id,title,stage,workflow_json FROM tickets WHERE id IN (SELECT value FROM json_each(?))',
      [JSON.stringify(ids)],
    );
    const answers = new Map<string, Description>(ids.map((id) => [id, { is: 'gone' }]));
    for (const row of rows) {
      const stage = workflow_from_row(row).stages.find(({ id }) => id === row.stage);
      answers.set(row.id, { is: 'there', name: row.title, line: stage?.label ?? row.stage });
    }
    return answers;
  },
  can_see: (_sql, _viewer, ids) => new Set(ids),
};
