import { MAX_ENVELOPE_BYTES } from '../configuration.ts';
import { BackendSpawnFailed } from '../../conversation/backends/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { is_sqlite_error } from '../../core/database/index.ts';
import { ExecutorValidationError } from '../../executor/protocol_errors.ts';
import { personal_source } from '../../skills/personal.ts';
import { read_all_skill_sources } from '../../skills/data.ts';
import { WORKER_ONLY_SKILL_NAMES } from '../../skills/native_publication.ts';
import { read_stages_in_files } from '../../starting_files/homes.ts';
import { workflow_from_row } from '../../worker_types/store.ts';
import { ROLE_SKILL_NAMES, validate_skill_snapshot } from '../skills.ts';
import type { CanonicalSkillSnapshot } from '../wire.generated.ts';
import type { ChildOwner } from './runs.ts';
export function read_canonical_skill_snapshot(
  sql: ReadSql,
  owner: ChildOwner,
  personal_skill_machine: string | null,
  too_large?: string[],
): CanonicalSkillSnapshot {
  try {
    const sources = read_all_skill_sources(sql);
    let required_skill_names: string[];
    const in_files = new Set<string>();
    if (owner.kind === 'ticket') {
      const row = sql.get<{ workflow_json: string }>(
        'SELECT workflow_json FROM tickets WHERE id = ?',
        [owner.id],
      );
      if (row === undefined) throw new ExecutorValidationError('assigned Ticket does not exist');
      const definition = workflow_from_row(row);
      const of_job = new Set([
        'panels',
        ROLE_SKILL_NAMES.ticket,
        ...(definition.specialist_skill !== null &&
        Object.hasOwn(sources, definition.specialist_skill)
          ? [definition.specialist_skill]
          : []),
      ]);
      required_skill_names = read_stages_in_files(sql, owner.id) ? [] : [...of_job];
      if (!required_skill_names.length) for (const name of of_job) in_files.add(name);
    } else {
      const role = ROLE_SKILL_NAMES[owner.kind];
      required_skill_names = role === null ? ['panels'] : ['panels', role];
    }
    const snapshot: CanonicalSkillSnapshot = {
      sources: Object.entries(sources)
        .filter(
          ([name]) =>
            !in_files.has(name) &&
            (!WORKER_ONLY_SKILL_NAMES.has(name) || required_skill_names.includes(name)),
        )
        .map(([skill_name, source_text]) => ({ skill_name, source_text })),
      required_skill_names,
    };
    // Required skills must stand on their own. Even a hidden standard name stays reserved.
    validate_skill_snapshot(snapshot, owner.kind);
    if (personal_skill_machine) {
      const names = new Set(Object.keys(sources).map((name) => name.toLowerCase()));
      for (const row of sql.all<{
        name: string;
        source_text: string;
        files: string | null;
        shared_folder: string | null;
      }>(
        `SELECT p.name,CASE WHEN i.byte_count>? THEN '' ELSE p.source_text END AS source_text,
        CASE WHEN i.byte_count>? THEN NULL ELSE p.files END AS files,
        CASE WHEN i.byte_count>? THEN NULL WHEN p.source_machine=? THEN p.shared_folder END AS shared_folder
        FROM personal_skills p LEFT JOIN personal_skill_index i ON i.name=p.name ORDER BY p.name`,
        [MAX_ENVELOPE_BYTES, MAX_ENVELOPE_BYTES, MAX_ENVELOPE_BYTES, personal_skill_machine],
      )) {
        if (typeof row.name !== 'string' || names.has(row.name.toLowerCase())) continue;
        try {
          if (row.files === null) {
            too_large?.push(row.name);
            continue;
          }
          snapshot.sources.push(personal_source({ ...row, files: row.files }));
          names.add(row.name.toLowerCase());
        } catch {
          // A damaged personal copy stays in Settings and cannot veto a start.
          continue;
        }
      }
    }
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
