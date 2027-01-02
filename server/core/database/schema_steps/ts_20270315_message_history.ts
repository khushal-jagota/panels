import type { SchemaStepBody } from './contracts.ts';

// Keep the original conversation events. No old instruction can enter the new retry queue.
export const message_history_step: SchemaStepBody = {
  revision: 'ts_20270315_message_history',
  apply(tx) {
    tx.run(`UPDATE messages SET state='discarded',outcome='{"fate":"recorded"}',settled_at=unixepoch()*1000
      WHERE state='uncertain'`);
    tx.run(`UPDATE ticket_step_attempts SET state='waiting',error_reason=NULL
      WHERE state='errored' AND (error_reason='delivery uncertain' OR error_reason LIKE 'Recovery delivery is uncertain.%'
        OR error_reason='Recovery delivery outcome is unknown. Inspect current work before another action.')`);
  },
};
