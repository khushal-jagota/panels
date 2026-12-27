import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { home_path } from '../core/paths.ts';
import { added_account_arguments, added_account_environment } from './added_account.ts';
import { oh_my_pi_driver } from './driver.ts';
import { oh_my_pi_elicitation } from './elicitation.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  // Both CLIs read PI_CODING_AGENT_DIR, and only the omp child gets this value.
  const home = resolve(
    home_path(oh_my_pi_driver.manifest.home!, env, env.HOME || homedir(), {
      unset: '||',
      expand_configured: true,
    }),
  );
  return [['PI_CODING_AGENT_DIR', home], ...added_account_environment(env, home)];
}

const catalog: AcpCatalog = {
  driver: oh_my_pi_driver,
  launch_args: (env) => [...added_account_arguments(env), 'acp'],
  async environment(env) {
    return configuration(env);
  },
  no_models: 'Oh My Pi offered no models. Run `omp` on this machine and check /login and /model.',
};

export const { executor: acp_executor, create_instance } = acp_runtime(
  catalog,
  { label: oh_my_pi_driver.client.label, elicitation: oh_my_pi_elicitation },
  configuration,
);

export const executor = { ...acp_executor, sign_in_environment: configuration };
