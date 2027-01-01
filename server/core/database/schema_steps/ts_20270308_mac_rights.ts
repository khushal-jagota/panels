import type { SchemaStepBody } from './contracts.ts';

/** What a person allowed on the Mac of an iMessage account, as JSON. An account from before has no answer yet. */
export const mac_rights_step: SchemaStepBody = {
  revision: 'ts_20270308_mac_rights',
  apply(tx) {
    tx.run('ALTER TABLE connection_accounts ADD COLUMN mac_rights TEXT');
    tx.run("UPDATE connection_accounts SET mac_rights='{}' WHERE service='imessage'");
  },
};
