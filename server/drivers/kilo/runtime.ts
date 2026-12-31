import { RequestError } from '@agentclientprotocol/sdk/unstable';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { is_sign_in_error } from '../acp/sign_in_error.ts';
import { kilo_driver } from './driver.ts';

function storage_environment(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  return ['KILO_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME'].flatMap(
    (name) => (env[name] ? [[name, env[name]] as const] : []),
  );
}

function configuration(env: Readonly<NodeJS.ProcessEnv>) {
  const settings = storage_environment(env);
  if (env.KILO_CONFIG) settings.push(['KILO_CONFIG', env.KILO_CONFIG]);
  return settings;
}

function sign_in_error(error: unknown): string | null {
  return is_sign_in_error(error) ||
    (error instanceof RequestError &&
      /invalid (?:provider )?api key|you need to sign in to use this model/i.test(error.message))
    ? 'Check the Kilo Code provider credentials or run `kilo auth login` on this machine.'
    : null;
}

const catalog: AcpCatalog = {
  driver: kilo_driver,
  launch_args: ['acp'],
  sign_in_error,
  async environment(env) {
    // Keep discovery sessions out of Kilo's history.
    return [...configuration(env), ['KILO_DB', ':memory:'] as const];
  },
  no_models: 'Kilo Code offered no models. Check the provider with `kilo models`.',
};

export const { executor: acp_executor, create_instance } = acp_runtime(
  catalog,
  {
    label: kilo_driver.client.label,
    requires_sign_in: sign_in_error,
    switch_off(copies) {
      const mcp = Object.fromEntries(copies.map(({ name }) => [name, { enabled: false }]));
      return { environment: [['KILO_CONFIG_CONTENT', JSON.stringify({ mcp })]] };
    },
  },
  configuration,
);

export const executor = { ...acp_executor, sign_in_environment: storage_environment };
