import type { SchemaStepBody } from './contracts.ts';

/**
 * Earlier releases did not know each sentence for a used-up account, so such work lost its tries.
 * No row holds the cause, so all work that failed gets its tries again.
 */
export const learning_tries_step: SchemaStepBody = {
  revision: 'ts_20270311_learning_tries',
  apply(tx) {
    tx.run(`UPDATE learning_work SET attempts=0,next_try_at=0,
      state=CASE WHEN state<>'set_aside' THEN state WHEN note IS NULL THEN 'read' ELSE 'file' END
      WHERE state='set_aside' OR (attempts>0 AND state IN ('read','file'))`);
  },
};
