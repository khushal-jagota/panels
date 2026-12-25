import type { TransactionSql } from '../core/database/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import type { FailureCode, MeasureSource, RunFailure, SourceRun } from './contracts.ts';
import { script_is_fine } from './contracts.ts';
import * as data from './data.ts';
export { failure_message } from './responsibility.ts';
import { notify_episode as notify_stored_episode } from './responsibility.ts';
export function notify_episode(
  sql: TransactionSql,
  source: MeasureSource,
  { now }: { now: number },
): void {
  const row = sql.get<Record<string, unknown>>('SELECT * FROM measure_sources WHERE id=?', [
    source.id,
  ]);
  if (row) notify_stored_episode(sql, row, now);
}
const to_do = (failed: RunFailure | null) => (script_is_fine(failed) ? failed!.code : 'repair');
export function record_failure(
  sql: TransactionSql,
  run: SourceRun,
  { now }: { now: number },
): void {
  let episode = data.read_failure_episode(sql, run.source_id);
  // One episode has one notice, so another thing to do needs another episode.
  if (episode && to_do(data.read_run(sql, episode.latest_run_id).failure) !== to_do(run.failure)) {
    sql.run(
      'UPDATE measure_source_failure_episodes SET closed_at=? WHERE source_id=? AND episode=?',
      [now, run.source_id, episode.episode],
    );
    episode = null;
  }
  if (!episode) {
    const n = sql.get<{ n: number }>(
      'SELECT COALESCE(MAX(episode),0)+1 AS n FROM measure_source_failure_episodes WHERE source_id=?',
      [run.source_id],
    )!.n;
    sql.run(
      'INSERT INTO measure_source_failure_episodes(source_id,episode,opened_at,latest_run_id) VALUES (?,?,?,?)',
      [run.source_id, n, now, run.id],
    );
  } else
    sql.run(
      'UPDATE measure_source_failure_episodes SET latest_run_id=? WHERE source_id=? AND episode=?',
      [run.id, run.source_id, episode.episode],
    );
  notify_episode(sql, data.read_source(sql, run.source_id), { now });
}
