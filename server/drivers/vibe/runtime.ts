import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { is_sign_in_error } from '../acp/sign_in_error.ts';
import { vibe_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  return env.VIBE_HOME ? [['VIBE_HOME', env.VIBE_HOME]] : [];
}

function sign_in_error(error: unknown): string | null {
  return is_sign_in_error(error)
    ? `${error.message} Check the provider login in Mistral Vibe on this machine.`
    : null;
}

const catalog: AcpCatalog = {
  driver: vibe_driver,
  launch_args: [],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  no_models: 'Mistral Vibe offered no models. Check the Vibe configuration.',
};

export const { executor, create_instance } = acp_runtime(
  catalog,
  {
    label: vibe_driver.client.label,
    requires_sign_in: sign_in_error,
    // Vibe puts this list over its own by name, and takes only a complete entry.
    switch_off(copies) {
      const servers = copies.map(({ name, kind }) => ({
        ...{ name, disabled: true },
        ...(kind === 'local'
          ? { transport: 'stdio', command: 'true' }
          : { transport: 'streamable-http', url: 'http://127.0.0.1:9/off' }),
      }));
      return { environment: [['VIBE_MCP_SERVERS', JSON.stringify(servers)]] };
    },
  },
  configuration,
);
