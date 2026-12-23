import type { ReadSql } from '../core/database/contracts.ts';
import { ticket_list_snapshot } from '../tickets/list_resources.ts';
import type { ResourceVersion, ResourceVersionsResponse } from './contracts.ts';
import { revisionFor } from './logic/index.ts';

export interface VersionCheck {
  epoch: string;
  // Only admitted Ticket list keys cross the thread boundary without an answer.
  resources: (ResourceVersion | string)[];
}
export function read_versions(sql: ReadSql, check: VersionCheck): ResourceVersionsResponse {
  return {
    epoch: check.epoch,
    resources: check.resources.map((item) =>
      typeof item === 'string'
        ? { key: item, revision: revisionFor(item, (key) => ticket_list_snapshot(sql, key)) }
        : item,
    ),
  };
}
