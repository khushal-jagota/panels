import type { AcpFlavor, SwitchOffOldCopies } from './flavor.ts';
import { acp_command, create_catalog, home_environment, type AcpCatalog } from './catalog.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import { create_acp_child_factory } from './child.ts';
import { acp_home_key } from './home_key.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { DriverHost } from '../core/host.ts';
import type { ExecutorDriver, ExecutorDriverHost } from '../core/executor.ts';
import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
type ConversationHost = Pick<
  ExecutorDriverHost,
  'executable' | 'environment' | 'child_processes' | 'make_chat_folder'
>;
export interface AcpConversation {
  readonly host: ConversationHost;
  readonly start: ResolvedConversationStart;
  /** Null for a new session. */
  readonly session_id: string | null;
}
export function acp_runtime(
  source: AcpCatalog,
  { switch_off, ...flavor }: Omit<AcpFlavor, 'launch'> & { switch_off?: SwitchOffOldCopies },
  configuration: (environment: DriverHost['environment']) => (readonly [string, string])[],
  /** Changes the values of one conversation, for an agent with a home for each conversation. */
  for_conversation?: (
    values: (readonly [string, string])[],
    conversation: AcpConversation,
  ) => Promise<(readonly [string, string])[]>,
) {
  function child_factory(
    host: Pick<
      ExecutorDriverHost,
      | 'executable'
      | 'panels_server_url'
      | 'environment'
      | 'child_processes'
      | 'worker_supervision'
      | 'home_sign_in'
      | 'make_chat_folder'
    >,
    root?: string,
  ) {
    // Compute the child environment at launch, not at instance construction, so a driver that
    // refuses an unsafe configuration (by throwing) fails only the conversation that launches it.
    // A throw here would otherwise make this backend's registry entry unavailable, which the
    // conversation core rejects for every backend at once (drivers/core/registry.ts build_entry;
    // conversation/system.ts live-entry invariant). The throw surfaces in AcpBackendChild.start,
    // before any process is spawned, wrapped as BackendSpawnFailed.
    return create_acp_child_factory(
      {
        ...flavor,
        allow_default: source.allow_default,
        requires_sign_in: (error) => {
          const own = flavor.requires_sign_in?.(error) ?? null;
          return own !== null && source.home_sign_in && host.home_sign_in
            ? source.home_sign_in.needed
            : own;
        },
        home_key: acp_home_key(source.driver, host.home_sign_in),
        launch: async (start, session_id = null) => {
          let overrides = [...configuration(host.environment), ...home_environment(source, host)];
          overrides.push(['REGULAR_STAFF_SERVER_URL', host.panels_server_url]);
          if (root) overrides.push(worker_process_root_environment(root));
          if (for_conversation)
            overrides = await for_conversation(overrides, { host, start, session_id });
          const without =
            start.old_copies_off && switch_off?.(start.old_copies_off, new Map(overrides));
          overrides.push(...(without?.environment ?? []));
          return {
            argv: [...acp_command(source, host), ...(without?.arguments ?? [])],
            environment_overrides: overrides,
            inherited_environment: host.environment,
          };
        },
      },
      host,
    );
  }

  const executor: ExecutorDriver = {
    child_factory,
    catalog: (host, custody) => create_catalog(source, host, custody),
  };

  function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
    const { manifest, driver_kind, capabilities, plan_selection_transition } = source.driver;
    const executable =
      executable_override(manifest.executable, host.environment, expand_path) ??
      host.executable_on_path(manifest.executable.name);
    const catalog = create_catalog(source, host.test_mode || backend_io_is_test() ? null : host);
    return {
      instance_id: input.instance_id,
      driver_kind,
      capabilities,
      plan_selection_transition,
      supervises_local_launches: true,
      child_factory: child_factory({ ...host, executable }, host.worker_process_root),
      status: catalog.status,
      dispose: catalog.shutdown,
    };
  }
  return { executor, create_instance };
}
