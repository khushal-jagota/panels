/** The stages of a Ticket as files in its folder hold them. A Ticket without a row started before
 * it got files, so its Worker has its stages in the first message. */
import type { SchemaStepBody } from './contracts.ts';

export const ticket_stage_files_step: SchemaStepBody = {
  revision: 'ts_20270309_ticket_stage_files',
  apply(tx) {
    tx.run(`CREATE TABLE ticket_stage_files (
      ticket_id TEXT PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
      stages TEXT NOT NULL CHECK(json_valid(stages)))`);
  },
};
