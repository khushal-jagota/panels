/** The presses of buttons that made a Ticket, so that a repeat of a press gets its first answer. */
import type { SchemaStepBody } from './contracts.ts';

export const button_presses_step: SchemaStepBody = {
  revision: 'ts_20270222_button_presses',
  apply(tx) {
    tx.run('CREATE TABLE button_presses (press_id TEXT PRIMARY KEY, answer TEXT NOT NULL)');
  },
};
