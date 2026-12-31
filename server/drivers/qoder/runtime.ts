import { RequestError } from '@agentclientprotocol/sdk/unstable';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { is_sign_in_error } from '../acp/sign_in_error.ts';
import { qoder_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  return env.QODER_CONFIG_DIR ? [['QODER_CONFIG_DIR', env.QODER_CONFIG_DIR]] : [];
}

function sign_in_error(error: unknown): string | null {
  return is_sign_in_error(error) ||
    (error instanceof RequestError && error.code === 500 && /^Not logged in\b/i.test(error.message))
    ? 'Check the Qoder CLI login or run `qoder login` on this machine.'
    : null;
}

const catalog: AcpCatalog = {
  driver: qoder_driver,
  launch_args: ['--acp'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  no_models: 'Qoder CLI offered no models. Check the provider with `qoder --list-models`.',
};

export const { executor, create_instance } = acp_runtime(
  catalog,
  {
    label: qoder_driver.client.label,
    requires_sign_in: sign_in_error,
    switch_off: (copies) => ({
      arguments: [
        '--settings',
        JSON.stringify({ mcp: { excluded: copies.map(({ name }) => name) } }),
      ],
    }),
  },
  configuration,
);
