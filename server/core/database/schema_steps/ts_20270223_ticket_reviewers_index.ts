import type { SchemaStepBody } from './contracts.ts';

/** An archive or a delete of a Manager looks for its reviews in the Tickets of all others. */
export const ticket_reviewers_index_step: SchemaStepBody = {
  revision: 'ts_20270223_ticket_reviewers_index',
  apply(tx) {
    tx.run(
      'CREATE INDEX idx_tickets_reviewers ON tickets (manager_id,stage_reviewers,ceiling_holder,id)',
    );
  },
};
