import { LEGACY_WATCH_ACCOUNT } from '../../../drivers/built_in.ts';
import type { SchemaStepBody } from './contracts.ts';

/** Old scripts always ran the home Claude login, even when another account was the default. */
export const watch_accounts_step: SchemaStepBody = {
  revision: 'ts_20270315_watch_accounts',
  apply(tx) {
    tx.run('ALTER TABLE watch_scripts ADD COLUMN legacy_account_id TEXT');
    tx.run('ALTER TABLE watch_scripts ADD COLUMN tested_legacy_account_id TEXT');
    tx.run(
      `UPDATE watch_scripts SET legacy_account_id='${LEGACY_WATCH_ACCOUNT}',tested_legacy_account_id=CASE WHEN tested_text IS NOT NULL THEN '${LEGACY_WATCH_ACCOUNT}' END`,
    );
  },
};
