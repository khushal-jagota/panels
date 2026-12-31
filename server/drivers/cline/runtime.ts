import {
  RequestError,
  type InitializeResponse,
  type NewSessionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { create_acp_child_factory } from '../acp/child.ts';
import { has_sign_in_code } from '../acp/sign_in_error.ts';
import { create_catalog, type AcpCatalog } from '../acp/catalog.ts';
import {
  BackendSpawnFailed,
  type BackendChildFactory,
} from '../../conversation/backends/contracts.ts';
import { is_record } from '../../core/records.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { DriverHost } from '../core/host.ts';
import type {
  ExecutorDriver,
  ExecutorDriverHost,
  ExecutorCatalogCustody,
} from '../core/executor.ts';
import type { StatusProbeContext } from '../core/status.ts';
import { cline_driver } from './driver.ts';
import { LOCAL_MODELS_VERSION, present_choice, type ClineHost } from './provider_choice.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  return env.CLINE_DIR ? [['CLINE_DIR', env.CLINE_DIR]] : [];
}

const WHAT_WORKS =
  'Run `cline local` for a local model, or `cline auth openai-codex` for ChatGPT. A key of another provider does not work here yet.';
const NOT_SET_UP = `Cline needs a model. ${WHAT_WORKS}`;
const UPDATE_FIRST = `Update Cline to ${LOCAL_MODELS_VERSION} or later first. ${WHAT_WORKS}`;
const ACCOUNT_ENDED = `The Cline account has ended. ${WHAT_WORKS}`;
/** In the terminal app this advice is right. Here most of those providers do not work. */
const CLINE_ADVICE = /\s*Choose another provider with \/settings\b.*$/s;

export function sign_in_error(error: unknown, update_first = false): string | null {
  if (
    has_sign_in_code(error) &&
    error.message.startsWith('Authentication required: Call authenticate')
  )
    return update_first ? UPDATE_FIRST : NOT_SET_UP;
  const details = error instanceof RequestError && is_record(error.data) && error.data.details;
  if (typeof details !== 'string' || !CLINE_ADVICE.test(details)) return null;
  return `${ACCOUNT_ENDED} Cline says: ${details.replace(CLINE_ADVICE, '')}`;
}

/** After the end Cline still opens a session on its account, but it no longer offers that login. */
function account_ended(agent: InitializeResponse, session: NewSessionResponse): string | null {
  const provider = session.configOptions?.find(({ id }) => id === 'provider');
  if (provider?.type !== 'select' || !/^cline(-pass)?$/.test(provider.currentValue)) return null;
  const offered = agent.authMethods ?? [];
  return offered.length > 0 && !offered.some(({ id }) => id === provider.currentValue)
    ? ACCOUNT_ENDED
    : null;
}

function source(host: ClineHost, choice: { update_first: boolean }): AcpCatalog {
  return {
    driver: cline_driver,
    launch_args: ['--acp'],
    sign_in_error,
    unusable_session: account_ended,
    async environment(env, _cwd, signal) {
      const present = await present_choice({ ...host, environment: env }, signal);
      choice.update_first = present.update_first;
      return [...configuration(env), ...present.overrides];
    },
    no_models: 'Cline offered no models. Check the present choice in `cline`.',
  };
}

// Cline opens its provider during session/load, so a later model change can leave the next
// request on the default model.
function child_factory(host: Omit<ExecutorDriverHost, 'home'>, root?: string): BackendChildFactory {
  return (options) => {
    let selected = options.resolved_start.model;
    let update_first = false;
    return create_acp_child_factory(
      {
        label: cline_driver.client.label,
        requires_sign_in: (error) => sign_in_error(error, update_first),
        has_no_sign_in_button: true,
        session_models(response) {
          const models = is_record(response) && response.models;
          if (
            !is_record(models) ||
            typeof models.currentModelId !== 'string' ||
            (selected && models.currentModelId !== selected)
          )
            throw new BackendSpawnFailed(
              `Cline could not select ${selected}. Refresh Backends and choose an available model.`,
            );
          return { current: models.currentModelId, fixed: true };
        },
        async launch() {
          const present = await present_choice(host);
          update_first = present.update_first;
          selected ||= present.local_model ?? '';
          const overrides = [...configuration(host.environment), ...present.overrides];
          if (selected) overrides.push(['CLINE_MODEL', selected]);
          overrides.push(['REGULAR_STAFF_SERVER_URL', host.panels_server_url]);
          if (root) overrides.push(worker_process_root_environment(root));
          return {
            argv: [host.executable, '--acp'],
            environment_overrides: overrides,
            inherited_environment: host.environment,
          };
        },
      },
      host,
    )(options);
  };
}

function cline_catalog(
  host: Omit<ExecutorDriverHost, 'home'> | null,
  custody?: ExecutorCatalogCustody,
) {
  const choice = { update_first: false };
  const idle = { environment: {}, executable: '', one_shot_children: null as never };
  const { status, shutdown } = create_catalog(source(host ?? idle, choice), host, custody);
  return {
    shutdown,
    status: {
      ...status,
      async probe(context: StatusProbeContext) {
        const card = await status.probe(context);
        if (card.identity?.status !== 'unauthenticated') return card;
        const detail = card.identity.detail ?? (choice.update_first ? UPDATE_FIRST : NOT_SET_UP);
        return { ...card, identity: { ...card.identity, detail }, diagnoses: [detail] };
      },
    },
  };
}

export const executor: ExecutorDriver = {
  child_factory,
  catalog: cline_catalog,
};

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = cline_driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const local = { ...host, executable };
  const models = cline_catalog(host.test_mode || backend_io_is_test() ? null : local);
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
