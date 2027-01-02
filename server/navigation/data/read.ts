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
export function snapshot(
  sql: ReadSql,
  value: ViewRequest,
  authority: CurrentAuthority,
): CurrentViewSnapshot {
  const [coverage, content] = readContent(sql, value);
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
