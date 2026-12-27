/** What a machine could not finish when a person removed an account, until the person closes it. */
import type { SchemaStepBody } from './contracts.ts';

export const removal_notices_step: SchemaStepBody = {
  revision: 'ts_20270217_removal_notices',
  apply(tx) {
    // A machine can report the same thing again, also after the person closed the notice.
    tx.run(`CREATE TABLE removal_notices (
      notice_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES agent_accounts(account_id),
      machine_id TEXT NOT NULL REFERENCES machines(machine_id),
      kind TEXT NOT NULL CHECK(kind IN ('sign_out_failed','login_stays')), reason TEXT,
      created_at INTEGER NOT NULL, closed_at INTEGER,
      UNIQUE(account_id,machine_id,kind))`);
  },
};
