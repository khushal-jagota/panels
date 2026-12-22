/** A moved Ticket's files are at the home until its new machine has them. `move_id` names the move,
 * so that machine brings them once. The note waits until a Worker started there. */
import type { SchemaStepBody } from './contracts.ts';

export const ticket_files_await_machine_step: SchemaStepBody = {
  revision: 'ts_20270120_ticket_files_await_machine',
  apply(tx) {
    tx.run(
      'ALTER TABLE tickets ADD COLUMN files_await_machine INTEGER NOT NULL DEFAULT 0 CHECK(files_await_machine IN (0,1))',
    );
    tx.run('ALTER TABLE tickets ADD COLUMN move_id TEXT');
    tx.run('ALTER TABLE tickets ADD COLUMN move_note TEXT');
  },
};
