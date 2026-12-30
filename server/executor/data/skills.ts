import { BackendSpawnFailed } from '../../conversation/backends/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { is_sqlite_error } from '../../core/database/index.ts';
import { ExecutorValidationError } from '../../executor/protocol_errors.ts';
import { read_all_skill_sources } from '../../skills/data.ts';
import { WORKER_ONLY_SKILL_NAMES } from '../../skills/native_publication.ts';
import { workflow_from_row } from '../../worker_types/store.ts';
import { ROLE_SKILL_NAMES, validate_skill_snapshot } from '../skills.ts';
import type { CanonicalSkillSnapshot } from '../wire.generated.ts';
import type { ChildOwner } from './runs.ts';
export function read_canonical_skill_snapshot(
  sql: ReadSql,
  owner: ChildOwner,
  personal_skill_machine: string | null,
): CanonicalSkillSnapshot {
  try {
    const sources = read_all_skill_sources(sql);
    let required_skill_names: string[];
    if (owner.kind === 'ticket') {
      const row = sql.get<{ workflow_json: string }>(
        'SELECT workflow_json FROM tickets WHERE id = ?',
        [owner.id],
      );
      if (row === undefined) throw new ExecutorValidationError('assigned Ticket does not exist');
      const definition = workflow_from_row(row);
      required_skill_names = [
        ...new Set([
          'panels',
          ROLE_SKILL_NAMES.ticket,
          ...(definition.specialist_skill !== null &&
          Object.hasOwn(sources, definition.specialist_skill)
            ? [definition.specialist_skill]
            : []),
        ]),
      ];
    } else {
      const role = ROLE_SKILL_NAMES[owner.kind];
      required_skill_names = role === null ? ['panels'] : ['panels', role];
    }
    const snapshot: CanonicalSkillSnapshot = {
      sources: Object.entries(sources)
        .filter(
          ([name]) => !WORKER_ONLY_SKILL_NAMES.has(name) || required_skill_names.includes(name),
        )
        .map(([skill_name, source_text]) => ({ skill_name, source_text })),
      required_skill_names,
    };
    if (personal_skill_machine) {
      for (const row of sql.all<{
        name: string;
        source_text: string;
        files: string;
        shared_folder: string | null;
      }>(
        'SELECT name,source_text,files,CASE WHEN source_machine=? THEN shared_folder END AS shared_folder FROM personal_skills ORDER BY name',
        [personal_skill_machine],
      )) {
        snapshot.sources.push({
          skill_name: row.name,
          source_text: row.source_text,
          personal: true,
          files: JSON.parse(row.files),
          ...(row.shared_folder ? { shared_folder: row.shared_folder } : {}),
        });
      }
    }
    validate_skill_snapshot(snapshot, owner.kind);
    return snapshot;
  } catch (error) {
    if (
      is_sqlite_error(error) ||
      error instanceof ExecutorValidationError ||
      error instanceof PlannerError
    )
      throw new BackendSpawnFailed(
        `cannot read canonical skill snapshot: ${error instanceof Error ? error.message : String(error)}`,
      );
    throw error;
  }
}
