/** The memory reads work again that an earlier version filed, one time and after all new work. */
import type { SchemaStepBody } from './contracts.ts';

export const file_again_step: SchemaStepBody = {
  revision: 'ts_20270306_file_again',
  apply(tx) {
    tx.run(
      'ALTER TABLE learning_work ADD COLUMN again INTEGER NOT NULL DEFAULT 0 CHECK(again IN (0,1))',
    );
    tx.run('ALTER TABLE learning_work ADD COLUMN files_gone INTEGER NOT NULL DEFAULT 0');
    // The last reading of a Ticket covers the whole Ticket, so one row is enough, with its one note.
    // The time of that note goes with it, because a later change of the note is by hand.
    tx.run(`UPDATE learning_work AS w SET (note,updated_at)=(
        SELECT note,updated_at FROM learning_work AS o WHERE o.kind='ticket'
        AND o.subject_id=w.subject_id AND o.note IS NOT NULL ORDER BY updated_at DESC LIMIT 1)
      WHERE kind='ticket' AND note IS NULL AND EXISTS (SELECT 1 FROM learning_work AS o
        WHERE o.kind='ticket' AND o.subject_id=w.subject_id AND o.note IS NOT NULL)`);
    tx.run(`DELETE FROM learning_work WHERE kind='ticket' AND EXISTS (
        SELECT 1 FROM learning_work AS newer WHERE newer.kind='ticket'
        AND newer.subject_id=learning_work.subject_id
        AND CAST(newer.moment AS INTEGER)>CAST(learning_work.moment AS INTEGER))`);
    tx.run(`UPDATE learning_work SET again=1,state='read',attempts=0,next_try_at=0
      WHERE kind IN ('ticket','day') OR (kind='version' AND note IS NOT NULL)`);
    // One text for each stage is enough when all of its lessons are there.
    tx.run("UPDATE learning_work SET again=1 WHERE kind='guidance' AND state<>'done'");
    tx.run(`INSERT OR IGNORE INTO learning_work(kind,subject_id,moment,state,created_at,updated_at,again)
      SELECT 'guidance',worker_type||'/'||stage_id,'again','read',max(saved_at),max(saved_at),1
      FROM stage_versions GROUP BY worker_type,stage_id`);
  },
};
