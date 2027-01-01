import { dirname } from 'node:path';
import type { TestCompositionContext } from '../../core/start.ts';
import { createEnvironmentRuntime } from '../runtime.ts';
import type { EnvironmentOperations } from '../runtime.ts';
import { create_machine_update_composition } from '../updates/machine/composition.ts';

const unavailable = (): never => {
  throw new Error('External environment operations are unavailable in the comparison host');
};
export function create_test_environment_runtime(context: TestCompositionContext) {
  return createEnvironmentRuntime(context, create_test_environment_operations(context));
}
export function create_test_environment_operations(
  context: TestCompositionContext,
): EnvironmentOperations {
  return {
    app_root: dirname(context.config.db_path),
    service_unit: null,
    provider: () => null,
    collector: null,
    staging: { stage: async () => unavailable() },
    installer: {
      node_schema_steps_pending: unavailable,
      stage_snapshot: async () => unavailable(),
      prepare: unavailable,
      launch: async () => unavailable(),
      has_ended: async () => unavailable(),
    },
    create_machine: (mac_context) => ({
      service: mac_context.signal.aborted
        ? {
            platform: 'linux',
            current_app_sha: null,
            messages_helper: async () => unavailable(),
            machine_states: () => [],
            home_may_stop: unavailable,
            retry_machine: unavailable,
            for_machine: unavailable,
            settled: () => Promise.resolve(),
            prepare: async () => unavailable(),
            check: unavailable,
            status: () => null,
            authorize: unavailable,
            report: unavailable,
            archive: unavailable,
            prefetch_archive: unavailable,
          }
        : create_machine_update_composition(mac_context).service,
      operations: {
        machine_states: () => [],
        retry_machine: unavailable,
        prepare: async () => unavailable(),
      },
    }),
  };
}
