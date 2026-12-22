/** A moved Ticket's files are at the home until its new machine has them. */
import type { SchemaStepBody } from './contracts.ts';

export const ticket_files_await_machine_step: SchemaStepBody = {
  revision: 'ts_20270110_ticket_files_await_machine',
  apply(tx) {
    tx.run(
      'ALTER TABLE tickets ADD COLUMN files_await_machine INTEGER NOT NULL DEFAULT 0 CHECK(files_await_machine IN (0,1))',
    );
  },
};
