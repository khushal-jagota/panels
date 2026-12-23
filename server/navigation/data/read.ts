import { VIEW_PROJECTION_VERSION, VIEW_WIRE_VERSION } from '../../shared/navigation.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type {
  CurrentAuthority,
  CurrentViewSnapshot,
  ViewRequest,
} from '../../shared/navigation.ts';
import { digest, ORDERING_GENERATION } from '../logic/json.ts';
import { viewIdentity } from '../logic/view.ts';
import { readContent } from '../views/read.ts';
import { readable_manager } from '../../ios_compatibility/manager_projects.ts';
import type { ClientIdentity } from '../../client_versions/contracts.ts';
export function snapshot(
  sql: ReadSql,
  value: ViewRequest,
  authority: CurrentAuthority,
  client: ClientIdentity | null,
): CurrentViewSnapshot {
  const [coverage, read] = readContent(sql, value);
  const content = {
    ...read,
    records: read.records.map((row) => {
      if (row.kind !== 'manager') return row;
      const manager = readable_manager(client, row.value);
      return manager === row.value ? row : ({ ...row, value: manager } as typeof row);
    }),
  };
  return {
    event: 'snapshot',
    wire_version: VIEW_WIRE_VERSION,
    projection_version: VIEW_PROJECTION_VERSION,
    view_id: viewIdentity(value),
    scope_generation: value.scope_generation,
    ordering_generation: ORDERING_GENERATION,
    coverage,
    content_version: digest(content),
    mode: 'current',
    authority,
    content,
  };
}
