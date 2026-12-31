import { acp_runtime } from '../acp/runtime.ts';
import { configuration, sign_in_error, storage_environment } from './configuration.ts';
import { catalog } from './catalog.ts';
import { saved_openai_logins } from './saved_logins.ts';

const OPENCODE_CONTENT = 'OPENCODE_CONFIG_CONTENT';
export const { executor: acp_executor, create_instance } = acp_runtime(
  catalog,
  {
    label: 'OpenCode',
    // OpenCode 1.19.6 runs the prompt service in the ACP process.
    turn_ends_with_process: (agent) => agent.name === 'OpenCode' && agent.version === '1.19.6',
    requires_sign_in: sign_in_error,
    // OpenCode takes only a complete entry.
    switch_off(copies, environment) {
      const config = JSON.parse(environment.get(OPENCODE_CONTENT) ?? '{}');
      const mcp = Object.fromEntries(
        copies.map(({ name, kind }) => [
          name,
          kind === 'local'
            ? { type: 'local', command: ['true'], enabled: false }
            : { type: 'remote', url: 'http://127.0.0.1:9/off', enabled: false },
        ]),
      );
      return { environment: [[OPENCODE_CONTENT, JSON.stringify({ ...config, mcp })]] };
    },
  },
  configuration,
);

export const executor = {
  ...acp_executor,
  sign_in_environment: storage_environment,
  saved_logins: saved_openai_logins,
};
