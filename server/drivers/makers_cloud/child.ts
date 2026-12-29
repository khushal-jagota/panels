/** Starts the program that stands in the place of the agent. */
import { fileURLToPath } from 'node:url';
import { ensure_cli_compatible } from '../../conversation/backends/cli_compatibility.ts';
import { BackendSpawnFailed } from '../../conversation/backends/contracts.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import type { AnyAgentDriver } from '../core/driver.ts';
import { conversation_settings } from '../core/environment.ts';
import type { ExecutorDriverHost } from '../core/executor.ts';
import { person_questions } from './question.ts';

const PROGRAM = fileURLToPath(new URL('./program.ts', import.meta.url));

export function cloud_child_factory(
  { client: { label }, driver_kind, manifest }: AnyAgentDriver,
  /** See `CreateMaker`. */
  maker_module: URL,
  host: Omit<ExecutorDriverHost, 'home' | 'one_shot_children'>,
  worker_process_root?: string,
) {
  return create_acp_child_factory(
    {
      label,
      use_agent_defaults: true,
      ignores_file_links: true,
      elicitation: person_questions,
      session_models: () => ({ current: '', fixed: true }),
      async launch({ model, reasoning_effort }) {
        if (!host.make_chat_folder)
          throw new BackendSpawnFailed(`${label} runs only with the machine code.`);
        await ensure_cli_compatible(driver_kind, host.executable, {
          environment: host.environment,
        });
        return {
          argv: [
            ...[
              process.execPath,
              PROGRAM,
              fileURLToPath(maker_module),
              host.executable,
              host.make_chat_folder(),
            ],
            ...[model, reasoning_effort ?? ''],
          ],
          inherited_environment: host.environment,
          environment_overrides: [
            ...conversation_settings(host.environment, manifest),
            ['PLAN_SERVER_URL', host.panels_server_url],
            ...(worker_process_root ? [worker_process_root_environment(worker_process_root)] : []),
          ],
        };
      },
    },
    host,
  );
}
