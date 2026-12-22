import type { BackendSnapshot } from '../contracts.ts';

/** Preserve the last list only for an inconclusive read of the same installed tool.
 * An ACP authentication refusal or a new list supersedes it immediately. */
export function with_previous_catalog(
  snapshot: BackendSnapshot,
  previous?: BackendSnapshot | null,
): BackendSnapshot {
  if (
    !previous?.models_complete ||
    snapshot.models_complete ||
    snapshot.available_models.length ||
    !snapshot.installed ||
    snapshot.identity?.status === 'unauthenticated' ||
    snapshot.version !== previous.version ||
    snapshot.executable_path !== previous.executable_path
  )
    return snapshot;
  return {
    ...snapshot,
    available_models: previous.available_models,
    reasoning_effort_options: previous.reasoning_effort_options,
    default_model_id: previous.default_model_id,
    default_reasoning_effort: previous.default_reasoning_effort,
    models_complete: true,
  };
}

/** Keep the last known update for the same installed tool when a read did not learn the newest
 * version. A lookup that a time limit cut off must not remove the Update option. */
export function with_previous_update(
  snapshot: BackendSnapshot,
  previous?: BackendSnapshot | null,
): BackendSnapshot {
  if (
    !previous?.update_advisory?.latest_version ||
    snapshot.update_advisory?.latest_version ||
    !snapshot.installed ||
    snapshot.version !== previous.version ||
    snapshot.executable_path !== previous.executable_path
  )
    return snapshot;
  return { ...snapshot, update_advisory: previous.update_advisory };
}
