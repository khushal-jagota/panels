import type { SchemaStepBody } from './contracts.ts';

/** The Chief of Staff is now called The Boss. The label has no editor, so only the old default changes. */
export const chief_label_step: SchemaStepBody = {
  revision: 'ts_20270101_chief_label',
  apply(tx) {
    tx.run("UPDATE chief_settings SET label='The Boss' WHERE label='Chief of Staff'");
  },
};
