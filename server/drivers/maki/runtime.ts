import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { is_login_refusal } from '../acp/sign_in_error.ts';
import { maki_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  if (!env.REGULAR_STAFF_MAKI_CONFIG_ROOT) return [];
  const root = resolve(env.REGULAR_STAFF_MAKI_CONFIG_ROOT);
  const account_config = join(env.HOME || homedir(), '.config');
  if (
    root === account_config ||
    (existsSync(account_config) && root === realpathSync(account_config))
  )
    return [];
  // Maki keeps logins, trust and sessions under HOME, outside its configuration tree.
  return [
    ['HOME', root],
    ['XDG_CONFIG_HOME', root],
  ];
}

function sign_in_error(error: unknown): string | null {
  return is_login_refusal(error)
    ? `${error.message} Check the provider on this machine with \`maki auth login\`.`
    : null;
}

const catalog: AcpCatalog = {
  driver: maki_driver,
  launch_args: ['--background-timeout', '0', 'acp'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  no_models: 'Maki offered no models. Check the provider with `maki models`.',
};

export const { executor: acp_executor, create_instance } = acp_runtime(
  catalog,
  { label: maki_driver.client.label, requires_sign_in: sign_in_error },
  configuration,
);

export const executor = { ...acp_executor, sign_in_environment: configuration };
