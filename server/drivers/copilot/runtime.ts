import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { MODEL_LEVEL_TIMEOUT_SECONDS } from '../../conversation/snapshot/configuration.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import type { CheckModels } from '../acp/model_list.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { is_sign_in_error } from '../acp/sign_in_error.ts';
import { copilot_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  const home = resolve(env.COPILOT_HOME || join(env.HOME || homedir(), '.copilot'));
  // Copilot tries gh auth token after its own login, and normally reloads shell profiles.
  return [
    ['COPILOT_HOME', home],
    ['HOME', join(home, 'panels-home')],
    ['GH_CONFIG_DIR', '/dev/null'],
    ['GIT_CONFIG_GLOBAL', '/dev/null'],
    ['COPILOT_DISABLE_LOGIN_SHELL_ENV', '1'],
    ...['COPILOT_OFFLINE', 'COPILOT_PROVIDERS_CONFIG', 'COPILOT_MODEL'].flatMap((name) =>
      env[name] ? [[name, env[name]] as const] : [],
    ),
  ];
}

function sign_in_error(error: unknown) {
  return is_sign_in_error(error)
    ? 'GitHub Copilot CLI requires authentication. Run `copilot login` on this machine or configure a local provider.'
    : null;
}

// Copilot 1.0.125 offers Auto even to local providers that reject it.
const check_auto: CheckModels = async (names, choose, checks, stop) => {
  if (names.current === 'auto' || !names.entries.some(({ value }) => value === 'auto')) return;
  checks.unread.add('auto');
  const limit = AbortSignal.any([stop, AbortSignal.timeout(MODEL_LEVEL_TIMEOUT_SECONDS * 1000)]);
  try {
    await choose(names.option_id, 'auto', limit);
  } catch (error) {
    if (limit.aborted) return;
    if (!(error instanceof RequestError) || !error.message.includes('Auto is unavailable')) {
      checks.refused = true;
      return;
    }
    checks.hidden.add('auto');
  }
  checks.unread.delete('auto');
};

export const catalog: AcpCatalog = {
  driver: copilot_driver,
  launch_args: ['--acp', '--stdio'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  no_models: 'GitHub Copilot CLI offered no models. Check /model in Copilot on this machine.',
  refusal: 'GitHub Copilot CLI could not read every model.',
  check_models: check_auto,
};
export const { executor, create_instance } = acp_runtime(
  catalog,
  {
    label: copilot_driver.client.label,
    requires_sign_in: sign_in_error,
    switch_off: (copies) => ({
      arguments: copies.map(({ name }) => `--disable-mcp-server=${name}`),
    }),
  },
  configuration,
);
