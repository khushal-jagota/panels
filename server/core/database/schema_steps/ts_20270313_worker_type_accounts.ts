import type { SchemaStepBody } from './contracts.ts';

export const worker_type_accounts_step: SchemaStepBody = {
  revision: 'ts_20270313_worker_type_accounts',
  apply(tx) {
    const backend = "json_extract(definition_json,'$.profile.default_backend')";
    tx.run(`UPDATE worker_types SET definition_json=json_set(definition_json,'$.profile.default_account_id',
      COALESCE((SELECT account_id FROM agent_accounts WHERE backend_key=${backend}
        AND is_default=1 AND owner_kind='person' AND owner_id='owner'),${backend}))
      WHERE ${backend} IS NOT NULL AND json_extract(definition_json,'$.profile.default_account_id') IS NULL`);
  },
};
