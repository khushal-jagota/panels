import type { SchemaStepBody } from './contracts.ts';

/** An archive or a delete of a Manager looks for its reviews in the Tickets of all others. The
 * Manager is not the first column, so no other search by Manager takes this index. */
export const ticket_reviewers_index_step: SchemaStepBody = {
  revision: 'ts_20270223_ticket_reviewers_index',
  apply(tx) {
    tx.run(
      'CREATE INDEX idx_tickets_reviewers ON tickets (stage_reviewers,ceiling_holder,manager_id,id)',
    );
  },
};
