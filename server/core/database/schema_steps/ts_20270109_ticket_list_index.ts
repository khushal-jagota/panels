import type { SchemaStepBody } from './contracts.ts';

/** A Ticket list filters, orders and counts from this index alone. Without it, SQLite reads past
 * the long text of every Ticket to reach `done_at`. */
export const ticket_list_index_step: SchemaStepBody = {
  revision: 'ts_20270109_ticket_list_index',
  apply(tx) {
    tx.run(
      'CREATE INDEX idx_tickets_list ON tickets (manager_id,done_at,stage,is_backlogged,manager_kind,created_at,id,integrity_error_reason)',
    );
  },
};
