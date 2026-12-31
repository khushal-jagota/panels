import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OldCopyOff } from '../../conversation/contracts.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import { acp_home_key } from '../acp/home_key.ts';
import { has_sign_in_code } from '../acp/sign_in_error.ts';
import { acp_command, create_catalog, type AcpCatalog } from '../acp/catalog.ts';
import type { BackendChildFactory } from '../../conversation/backends/contracts.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import {
  ADDED_ACCOUNT_ENV,
  worker_process_root_environment,
} from '../../worker_supervision/config.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { DriverHost } from '../core/host.ts';
import type { ExecutorDriver, ExecutorDriverHost } from '../core/executor.ts';
import { factory_droid_driver } from './driver.ts';

/**
 * One key in the keychain opens the logins of all folders. An added account keeps a key in its own
 * folder. The first account must not change, because its login does not open with another key.
 */
const added_account = (env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] =>
  env[ADDED_ACCOUNT_ENV] ? [['FACTORY_DISABLE_KEYRING', '1']] : [];

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  const overrides: (readonly [string, string])[] = [
    ['DROID_DISABLE_AUTO_UPDATE', 'true'],
    ['FACTORY_DROID_AUTO_UPDATE_ENABLED', 'false'],
    ...added_account(env),
  ];
  if (env.FACTORY_HOME_OVERRIDE)
    overrides.push(['FACTORY_HOME_OVERRIDE', env.FACTORY_HOME_OVERRIDE]);
  return overrides;
}

const sign_in_help = 'Run `droid` on this machine and sign in to Factory.';

function sign_in_error(error: unknown) {
  if (!has_sign_in_code(error) || !error.message.startsWith('Authentication required:'))
    return null;
  error.message = 'Authentication required: ' + sign_in_help;
  return sign_in_help;
}

const catalog: AcpCatalog = {
  driver: factory_droid_driver,
  launch_args: ['exec', '--output-format', 'acp-daemon'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  no_models: 'Factory Droid offered no models. Check your account and settings in `droid`.',
};

/** Droid has no way to leave out one server, so a hook refuses each call. */
function refuse_old_copies(
  host: Pick<ExecutorDriverHost, 'make_chat_folder'>,
  copies: readonly OldCopyOff[],
): string[] {
  // The names of the tools have the server in this form.
  const names = copies
    .map(({ name }) => name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean);
  if (!names.length || !host.make_chat_folder) return [];
  const command = "echo 'Use this service through Regular Staff: staff service list' >&2; exit 2";
  const hooks = {
    PreToolUse: [
      {
        matcher: `^(mcp__)?(${names.join('|')})__.*`,
        hooks: [{ type: 'command', command }],
      },
    ],
  };
  const file = join(host.make_chat_folder(), 'old-copies.json');
  writeFileSync(file, JSON.stringify({ hooks }), { mode: 0o600 });
  return ['--settings', file];
}

function child_factory(host: Omit<ExecutorDriverHost, 'home'>, root?: string): BackendChildFactory {
  return create_acp_child_factory(
    {
      label: factory_droid_driver.client.label,
      requires_sign_in: sign_in_error,
      home_key: acp_home_key(factory_droid_driver, host.home_sign_in),
      launch(start) {
        const overrides = configuration(host.environment);
        overrides.push(['REGULAR_STAFF_SERVER_URL', host.panels_server_url]);
        if (root) overrides.push(worker_process_root_environment(root));
        return {
          argv: [
            ...acp_command(catalog, host),
            ...refuse_old_copies(host, start.old_copies_off ?? []),
          ],
          environment_overrides: overrides,
          inherited_environment: host.environment,
        };
      },
    },
    host,
  );
}

export const executor: ExecutorDriver = {
  child_factory,
  catalog: (host, custody) => create_catalog(catalog, host, custody),
  sign_in_environment: added_account,
};

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = factory_droid_driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const local = { ...host, executable };
  const models = create_catalog(catalog, host.test_mode || backend_io_is_test() ? null : host);
  return {
    instance_id: input.instance_id,
    driver_kind,
    capabilities,
    plan_selection_transition,
    supervises_local_launches: true,
    child_factory: child_factory(local, host.worker_process_root),
    status: models.status,
    dispose: models.shutdown,
  };
}
