import { CLOUD_ACCOUNT } from '../cloud/data.ts';
import { connected_accounts } from '../connections/connected.ts';
import type { ConnectedAccount } from '../connections/connected.ts';
import type { ReadSql } from '../core/database/contracts.ts';

export const fly_accounts = (sql: ReadSql): ConnectedAccount[] =>
  connected_accounts(sql, CLOUD_ACCOUNT);
