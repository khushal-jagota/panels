import { connected_accounts } from '../connections/connected.ts';
import type { ConnectedAccount } from '../connections/connected.ts';
import type { ReadSql } from '../core/database/contracts.ts';

/** Its name in Connections. */
export const FLY_SERVICE = 'fly_cloud';
export const fly_accounts = (sql: ReadSql): ConnectedAccount[] =>
  connected_accounts(sql, FLY_SERVICE);
