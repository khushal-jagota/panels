import type { SchemaStepBody } from './contracts.ts';

/** The stages that a Worker's conversation still knows after its Ticket changed them. Empty when
 * the conversation is up to date, so no existing row changes. */
export const ticket_known_stages_step: SchemaStepBody = {
  revision: 'ts_20270203_ticket_known_stages',
  apply(tx) {
    tx.run(
      'ALTER TABLE ticket_conversations ADD COLUMN known_stages TEXT CHECK(known_stages IS NULL OR json_valid(known_stages))',
    );
  },
};
