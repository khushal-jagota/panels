/** The home of a moved Manager or of The Boss is on the server until the new machine has it. The
 * value names the move and the list of the home. */
import type { SchemaStepBody } from './contracts.ts';

export const homes_await_machine_step: SchemaStepBody = {
  revision: 'ts_20270202_homes_await_machine',
  apply(tx) {
    tx.run('ALTER TABLE agents ADD COLUMN awaited_home_json TEXT');
  },
};
