import type { SchemaStepBody } from './contracts.ts';

/** The home looks for the Tickets of each cloud computer again and again, also when nothing changed. */
export const ticket_machine_index_step: SchemaStepBody = {
  revision: 'ts_20270217_ticket_machine_index',
  apply(tx) {
    tx.run('CREATE INDEX idx_tickets_machine_id ON tickets (machine_id)');
  },
};
