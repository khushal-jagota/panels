import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../../core/contracts.ts';
import { check_edited_from, fail_stale_save } from '../../core/stale_save.ts';
import type { WorkerProfile, WorkerTypeDefinition } from '../../worker_types/contracts.ts';
import type { ManagedWorkerLaunchDefaults } from '../contracts.ts';

export function launch_defaults(profile: WorkerProfile): ManagedWorkerLaunchDefaults {
  return {
    employee_backend: profile.default_backend,
    employee_account_id: profile.default_account_id ?? null,
    employee_launch_model: profile.default_model,
    employee_launch_reasoning_effort: profile.default_reasoning_effort,
  };
}

function with_defaults(
  definition: WorkerTypeDefinition,
  defaults: ManagedWorkerLaunchDefaults,
): WorkerTypeDefinition {
  const { default_account_id: _account, ...profile } = definition.worker_profile;
  return {
    ...definition,
    worker_profile: {
      ...profile,
      default_backend: defaults.employee_backend,
      ...(defaults.employee_account_id == null
        ? {}
        : { default_account_id: defaults.employee_account_id }),
      default_model: defaults.employee_launch_model,
      default_reasoning_effort: defaults.employee_launch_reasoning_effort,
    },
  };
}

function fail_without_original(worker_type: string): never {
  throw new PlannerError(
    'revision_conflict',
    'This preset already exists. Include the original record as edited_from to edit it.',
    { worker_type },
  );
}

export function change_launch_defaults(
  stored: WorkerTypeDefinition,
  original: unknown,
  next: ManagedWorkerLaunchDefaults,
): WorkerTypeDefinition {
  // A stored backend can be unavailable now. Only the new selection must be usable.
  const { worker_type } = stored;
  if (original == null) fail_without_original(worker_type);
  check_edited_from(original, launch_defaults(stored.worker_profile), next, 'preset', {
    worker_type,
  });
  return with_defaults(stored, next);
}

export function resolve_preset_save(
  stored: WorkerTypeDefinition | null,
  original: WorkerTypeDefinition | null,
  submitted: WorkerTypeDefinition,
  edits_skill: boolean,
): WorkerTypeDefinition {
  const { worker_type } = submitted;
  if (!original) {
    if (stored) fail_without_original(worker_type);
    return submitted;
  }
  if (!stored || original.worker_type !== worker_type) fail_stale_save('preset', { worker_type });

  const before = launch_defaults(original.worker_profile);
  const next = launch_defaults(submitted.worker_profile);
  const changes_model = !isDeepStrictEqual(before, next);
  const current = changes_model ? change_launch_defaults(stored, before, next) : stored;
  if (
    changes_model &&
    !edits_skill &&
    isDeepStrictEqual(with_defaults(submitted, before), original)
  )
    return current;

  // The model is checked apart, so this compares the rest. Regular Staff counts the versions, so a repeat
  // of a save does not have the new one.
  const versions = new Map(stored.stages.map(({ id, version }) => [id, version]));
  const repeated = submitted.stages.map(({ version: _version, ...stage }) => {
    const version = versions.get(stage.id);
    return version === undefined ? stage : { ...stage, version };
  });
  check_edited_from(
    original,
    with_defaults(stored, before),
    with_defaults({ ...submitted, stages: repeated }, before),
    'preset',
    { worker_type },
  );
  return changes_model
    ? submitted
    : with_defaults(submitted, launch_defaults(stored.worker_profile));
}
