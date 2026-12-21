import type { SchemaStepBody } from './contracts.ts';

/** Expand the old at-or-beyond rule using each Ticket's own saved order.
 * Leave malformed records to the existing integrity audit, never infer permission. */
export const stage_reviewers_step: SchemaStepBody = {
  revision: 'ts_20270102_stage_reviewers',
  apply(tx) {
    tx.run("ALTER TABLE tickets ADD COLUMN stage_reviewers TEXT NOT NULL DEFAULT '{}'");
    tx.run(`WITH stages AS MATERIALIZED (
      SELECT t.id, j.key AS pos, json_extract(j.value,'$.id') AS name
      FROM tickets t, json_each(CASE WHEN json_valid(t.workflow_json) THEN t.workflow_json END,'$.stages') j
      WHERE t.stage!='done' AND j.type='object'
    ), plans AS (
      SELECT t.id, json_group_object(s.name, json(CASE
        WHEN s.pos >= cap.pos OR (s.pos=cur.pos AND t.pending_proposal IS NOT NULL)
        THEN t.ceiling_holder ELSE 'null' END)) AS plan
      FROM tickets t JOIN stages cur ON cur.id=t.id AND cur.name=t.stage
      JOIN stages cap ON cap.id=t.id AND cap.name=t.ceiling
      JOIN stages s ON s.id=t.id AND s.pos>=cur.pos AND s.name!='done'
      WHERE json_valid(t.ceiling_holder) GROUP BY t.id
    )
    UPDATE tickets SET stage_reviewers=plans.plan FROM plans WHERE tickets.id=plans.id`);
    // Keep the summary read by navigation, needs and older clients in sync.
    tx.run(`UPDATE tickets SET ceiling=stage WHERE stage!='done' AND stage_reviewers!='{}'
      AND (pending_proposal IS NOT NULL OR (ceiling!='done' AND NOT EXISTS
        (SELECT 1 FROM json_each(stage_reviewers) WHERE key=tickets.ceiling)))`);
    tx.run(`UPDATE tickets SET ceiling='done',ceiling_holder='{"id":"owner","kind":"owner"}'
      WHERE stage='done' OR (ceiling='done' AND stage_reviewers!='{}')`);
  },
};
