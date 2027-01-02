import type { Database } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { latest_observations } from '../measures/data.ts';
import type { RunAdmission, RuntimeLimits, SourceRun } from './contracts.ts';
import { DEFAULT_LIMITS } from './configuration.ts';
import { current_definition } from './run_actions.ts';
import { read_source } from './data.ts';
export function prepare_admission(
  database: Database,
  run: SourceRun,
  limits: RuntimeLimits = DEFAULT_LIMITS,
): RunAdmission {
  return database.read((sql) => {
    if (!current_definition(sql, run))
      throw new PlannerError('stale_claim', 'source admission changed');
    const source = read_source(sql, run.source_id);
    return {
      run,
      agent: { home: database, principal: source.responsible },
      script_text: source.active_script!.text,
      previous: latest_observations(
        sql,
        run.required_outputs.map((x) => x.measure_id),
      ),
      limits,
      deadline_monotonic: performance.now() / 1000 + limits.wall_seconds,
    };
  });
}
