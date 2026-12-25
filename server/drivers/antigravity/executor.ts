import { join } from 'node:path';
import { AntigravityUsageAdapter, antigravity_usage_runner } from './runtime/allowance_usage.ts';
import { AGY_APP_DATA_DIRECTORY_NAME, AGY_LOG_DIRECTORY_NAME } from './runtime/configuration.ts';
import { parse_backend_instance_id } from '../core/identity.ts';
import type { ExecutorDriver } from '../core/executor.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import { AntigravityModelCatalog } from './runtime/catalog.ts';
import { create_antigravity_flavor } from './runtime/flavor.ts';
import { answer_antigravity_question } from './runtime/question.ts';
import { create_antigravity_status } from './runtime/status.ts';

function required_home(home: string | null): string {
  if (home === null) throw new Error('Antigravity executor requires a resolved home directory.');
  return home;
}

export const antigravity_executor: ExecutorDriver = {
  answer_question: answer_antigravity_question,
  child_factory(host) {
    return create_acp_child_factory(
      create_antigravity_flavor(
        {
          executable: host.executable,
          home: required_home(host.home),
          panels_server_url: host.panels_server_url,
          environment: host.environment,
          home_sign_in: () => host.home_sign_in,
        },
        host.one_shot_children,
      ),
      {
        child_processes: host.child_processes,
        worker_supervision: host.worker_supervision,
      },
    );
  },
  catalog(host, custody) {
    const catalog = new AntigravityModelCatalog(
      {
        home: required_home(host.home),
        panels_server_url: host.panels_server_url,
        environment: host.environment,
        home_sign_in: () => host.home_sign_in,
      },
      {
        child_processes: host.child_processes,
        one_shot_children: host.one_shot_children,
        stop_options: () => custody.stop_options(),
        custody,
      },
    );
    const log_directory = join(
      required_home(host.home),
      AGY_APP_DATA_DIRECTORY_NAME,
      AGY_LOG_DIRECTORY_NAME,
    );
    const allowance_usage = new AntigravityUsageAdapter({
      run_usage: antigravity_usage_runner(
        {
          home: required_home(host.home),
          panels_server_url: host.panels_server_url,
          environment: host.environment,
        },
        () => host.executable,
        host.one_shot_children,
      ),
      now: () => new Date(),
    });
    return {
      allowance_usage: {
        refresh: async (options) =>
          host.home_sign_in === undefined
            ? allowance_usage.refresh(options)
            : {
                backend_key: parse_backend_instance_id('antigravity'),
                outcome: 'unsupported',
                detail: 'Google AI Studio shows what this key costs.',
                observed_at: null,
                windows: [],
              },
      },
      status: create_antigravity_status({
        catalog: (executable, signal, deadline_ms) => catalog.read(executable, signal, deadline_ms),
        log_directory,
        home_sign_in: () => host.home_sign_in,
      }),
      shutdown: async () => {
        await catalog.shutdown(custody.stop_options());
      },
    };
  },
};
