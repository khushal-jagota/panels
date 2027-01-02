import { CHIEF_AGENT_KEY, CHIEF_ID } from '../managers/supervisors.ts';
import type { FastifyRequest } from 'fastify';
import type { Config } from '../core/config.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { agent_resolve_from_sql } from '../runtime/conversation_start.ts';
import { read_chief_settings, read_worker_roster } from './service.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { read_skills_home } from '../skills/service.ts';
import { read_starting_files } from '../starting_files/data.ts';
import { agent_machine_id, chosen_agent_machine_id } from '../machines/conversation_machine.ts';
import { runs_on_first_account } from '../agent_accounts/index.ts';
let context: Pick<Config, 'db_path' | 'workspace_root'>;
export function configure_chief_resources(config: Config): void {
  context = { db_path: config.db_path, workspace_root: config.workspace_root };
}
function revision(sql: ReadSql, kind: string, id: string): string {
  return String(
    sql.get<{
      revision: number;
    }>('SELECT revision FROM resource_source_versions WHERE source_kind=? AND source_id=?', [
      kind,
      id,
    ])?.revision ?? 0,
  );
}
export class ChiefResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key === '/api/workers') return content_snapshot(read_worker_roster(sql));
    if (key === '/api/skills') {
      const row = sql.get<{ count: number; sum: number }>(
        "SELECT COUNT(*) AS count, COALESCE(SUM(revision), 0) AS sum FROM resource_source_versions WHERE source_kind='skill-body'",
      );
      return {
        revision: `skills:${row?.count ?? 0}:${row?.sum ?? 0}`,
        read: () => read_skills_home(sql),
      };
    }
    if (key === '/api/starting-files')
      return content_snapshot({ starting_files: read_starting_files(sql) });
    if (key === '/api/managers/chief/settings') {
      return {
        revision:
          'manager:' +
          revision(sql, 'workspace-manager', CHIEF_ID) +
          ':' +
          revision(sql, 'skill-body', 'panels-chief-of-staff') +
          // A move changes the Chief's machine without a write to its settings, so the version
          // must include the machine.
          ':' +
          chosen_agent_machine_id(sql, CHIEF_AGENT_KEY),
        read: () => read_chief_settings(sql),
      };
    }
    if (key === '/api/managers/chief/conversation/start-values') {
      const { launch_defaults } = read_chief_settings(sql);
      const model = `${launch_defaults.employee_backend}:${launch_defaults.employee_launch_model}`;
      const on_first_account = runs_on_first_account(sql, agent_machine_id(sql, { kind: 'chief' }));
      return {
        revision:
          'manager:' +
          revision(sql, 'workspace-manager', CHIEF_ID) +
          ':' +
          revision(sql, 'model-enablement', model) +
          ':' +
          String(on_first_account),
        read: () => {
          const values = agent_resolve_from_sql(sql, null, context);
          return {
            backend_key: values.backend_key,
            model: values.model,
            reasoning_effort: values.reasoning_effort,
            account_id: values.account_id,
            runs_on_first_account: on_first_account,
            workspace_folder:
              values.workspace_path_policy === 'executor_default' ? null : values.workspace_folder,
            workspace_path_policy: values.workspace_path_policy,
          };
        },
      };
    }
    return null;
  }
}
