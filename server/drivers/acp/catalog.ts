import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  ndJsonStream,
  PROTOCOL_VERSION,
  type NewSessionResponse,
  type InitializeResponse,
} from '@agentclientprotocol/sdk/unstable';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import { answer } from '../../conversation/snapshot/catalogs/readers.ts';
import { identity } from '../../conversation/snapshot/identity.ts';
import {
  APP_CARD_READ_LIMIT_SECONDS,
  MODEL_CATALOG_PROBE_TIMEOUT_SECONDS,
} from '../../conversation/snapshot/configuration.ts';
import {
  model_read_facts,
  type CatalogAnswer,
  type CatalogReader,
} from '../../conversation/snapshot/contracts.ts';
import { enter_first_start } from '../core/first_start.ts';
import { spawn_owned_process, type OwnedProcess } from '../../lifecycle/owned_processes.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { authentication_state } from './authentication.ts';
import { AcpClient } from './client.ts';
import { acp_home_key, home_key_needed, type AcpHomeKey } from './home_key.ts';
import { answer_names_first, read_model_list, type ModelListRecipe } from './model_list.ts';
import { acp_child_environment } from './environment.ts';
import { CHILD_OUTPUT_LINE_LIMIT_BYTES } from './configuration.ts';
import type { ExecutorCatalogCustody, ExecutorDriverHost } from '../core/executor.ts';
import type { DriverStatus } from '../core/status.ts';
import type { AnyAgentDriver } from '../core/driver.ts';
import { home_sign_in_environment, with_home_sign_in } from '../core/home_sign_in.ts';

type Host = Pick<ExecutorDriverHost, 'environment' | 'child_processes' | 'home_sign_in'>;
type LeftoverHost = Pick<ExecutorDriverHost, 'executable' | 'child_processes' | 'environment'>;
export interface AcpCatalog extends Partial<ModelListRecipe> {
  driver: AnyAgentDriver;
  allow_default?(model: string, environment: Readonly<NodeJS.ProcessEnv>): boolean;
  readonly launch_args:
    readonly string[] | ((environment: Host['environment']) => readonly string[]);
  environment(
    environment: Host['environment'],
    cwd: string,
    signal?: AbortSignal,
  ): Promise<readonly (readonly [string, string])[]>;
  /** Ends what the agent leaves running with this environment, after the agent itself ended. */
  stop_leftover?(
    host: LeftoverHost,
    environment: Readonly<Record<string, string>>,
    stop_options: () => StopOptions | undefined,
  ): Promise<void>;
  /** For an agent that does not give its models as session options. */
  read_models?(session: NewSessionResponse): Promise<CatalogAnswer>;
  sign_in_error?(error: unknown): string | null;
  /** The reason when the agent opens a session that it will not answer, else null. */
  unusable_session?(agent: InitializeResponse, session: NewSessionResponse): string | null;
  /** On a machine that uses the sign-ins of the home. */
  readonly home_sign_in?: {
    /** Such as `ChatGPT sign-in`. */
    readonly name: string;
    /** The words when only a person at the home can help. */
    readonly needed: string;
    readonly environment: readonly (readonly [string, string])[];
  };
  /**
   * A driver's own recognition of a setup error raised while it computes the child environment,
   * before any process starts. It returns fixed, trusted guidance for an error it recognizes by
   * type, or null. The shared code consults it only for a pre-spawn environment failure, and never
   * matches names, phrases or raw text itself.
   */
  environment_error?(error: unknown): string | null;
}

/** More variables for an agent that uses the sign-in of the home. */
export const home_environment = (catalog: AcpCatalog, host: Pick<Host, 'home_sign_in'>) =>
  catalog.home_sign_in && host.home_sign_in
    ? [...catalog.home_sign_in.environment, home_sign_in_environment(host.home_sign_in)]
    : [];

export function acp_command(
  { launch_args }: AcpCatalog,
  { executable, environment }: { executable: string; environment: Host['environment'] },
) {
  return [
    executable,
    ...(typeof launch_args === 'function' ? launch_args(environment) : launch_args),
  ];
}

/** How far a discovery probe reached before it failed. */
type CatalogProbePhase =
  /** The failure arrived while the child environment was computed, before any process started. */
  | 'environment'
  /** The process started, but the ACP `initialize` request did not complete. */
  | 'starting'
  /** The `initialize` request completed before the failure. */
  | 'ready';

/** Why a discovery probe failed, so the card diagnosis stays neutral and names no raw text. */
interface CatalogFailureContext {
  readonly phase: CatalogProbePhase;
  /** What stopped the probe. Its reason is that of the stop that came first. */
  readonly stopped: AbortSignal;
  /** The words when the agent refuses what the home gave it. Undefined: it uses its own sign-in. */
  readonly home_refused: string | undefined;
}

/**
 * Turn a discovery failure into a safe card diagnosis. The first cancellation takes precedence.
 * A time limit gives a warning, also when it is the caller's. Any other stop stays
 * silent. A pre-spawn environment failure is neutral unless the driver recognizes it by type and
 * returns fixed guidance. A failure after the process starts but before `initialize` reports a
 * neutral startup message and an optional setup check from the driver's static manifest text. A
 * closed wire does not prove a process exit or a missing credential, so the message claims neither.
 * No error text, executable path, standard error or wire data reaches the card.
 */
function classify_catalog_failure(
  catalog: AcpCatalog,
  error: unknown,
  context: CatalogFailureContext,
): CatalogAnswer {
  const label = catalog.driver.client.label;
  if (context.stopped.aborted) {
    const { reason } = context.stopped;
    if (!(reason instanceof Error && reason.name === 'TimeoutError'))
      return answer({ cancelled: true });
    return answer({
      diagnoses: [`${label} could not list models. ${label} did not respond in time.`],
    });
  }
  if (catalog.sign_in_error?.(error))
    return answer({
      identity: identity('unauthenticated'),
      diagnoses: context.home_refused ? [context.home_refused] : [],
    });
  if (context.phase === 'environment') {
    const guidance = catalog.environment_error?.(error);
    return answer({ diagnoses: [guidance ?? `${label} could not list models.`] });
  }
  if (context.phase === 'starting') {
    // Nobody signs in on a machine that uses the sign-ins of the home.
    const setup = context.home_refused ? null : catalog.driver.manifest.status_recipe.login_command;
    const check = setup ? ` To check its setup, run \`${setup}\`.` : '';
    return answer({
      diagnoses: [`${label} could not list models. ${label} did not finish starting up.${check}`],
    });
  }
  return answer({ diagnoses: [`${label} could not list models.`] });
}

/** The home can go away after the check, and a card does not wait for it. */
const home_key_now = (home_key: AcpHomeKey, signal: AbortSignal) =>
  new Promise<Awaited<ReturnType<AcpHomeKey['environment']>>>((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    home_key.environment().then(resolve, reject);
  });
async function probe(
  catalog: AcpCatalog,
  host: Host,
  executable: string,
  signal: AbortSignal,
  stop_options: () => StopOptions | undefined,
  progress: { phase: CatalogProbePhase; login?: CatalogAnswer['identity'] },
  deadline_ms: number,
  report: (names: CatalogAnswer) => void,
) {
  const home_key = acp_home_key(catalog.driver, host.home_sign_in);
  const cwd = await mkdtemp(join(tmpdir(), 'panels-acp-'));
  let owned: OwnedProcess | undefined;
  let client: AcpClient | undefined;
  let end_first_start: ((did_answer: boolean) => void) | undefined;
  let environment: Record<string, string> | undefined;
  try {
    environment = acp_child_environment(
      [
        ...(await catalog.environment(host.environment, cwd, signal)),
        ...home_environment(catalog, host),
        ...(home_key ? await home_key_now(home_key, signal) : []),
      ],
      { role_materials: null },
      host.environment,
    );
    end_first_start = await enter_first_start(executable, signal);
    signal.throwIfAborted();
    owned = await spawn_owned_process(acp_command(catalog, { ...host, executable }), {
      child_processes: host.child_processes,
      working_directory: cwd,
      environment,
      on_created: (child) => {
        owned = child;
      },
    });
    progress.phase = 'starting';
    owned.child.stderr.resume();
    const connection = new AcpClient(
      ndJsonStream(
        Writable.toWeb(owned.child.stdin),
        Readable.toWeb(owned.child.stdout) as ReadableStream<Uint8Array>,
        { maxMessageBytes: CHILD_OUTPUT_LINE_LIMIT_BYTES },
      ),
    );
    client = connection;
    const initialized = await connection.request<InitializeResponse>(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'panels', title: 'Regular Staff', version: '2.0.0' },
      },
      { signal },
    );
    end_first_start(true);
    progress.phase = 'ready';
    if (!home_key && initialized.agentCapabilities?.auth?.status) {
      const state = await authentication_state(
        connection,
        AbortSignal.any([signal, AbortSignal.timeout(2000)]),
      ).catch(() => 'unknown' as const);
      progress.login = identity(state);
      if (state === 'unauthenticated') return answer({ identity: progress.login });
    }
    const session = await connection.request<NewSessionResponse>(
      'session/new',
      { cwd, mcpServers: [] },
      { signal },
    );
    const unusable = catalog.unusable_session?.(initialized, session);
    if (unusable) return answer({ identity: identity('unauthenticated', null, unusable) });
    if (catalog.read_models) {
      const models = await catalog.read_models(session);
      // The end of such an agent takes seconds, and the app does not wait for it.
      if (catalog.stop_leftover)
        report({
          ...models,
          complete: false,
          model_read: 'pending',
          [model_read_facts]: { unread: new Set(), hidden: new Set(), refusal: null },
        });
      return models;
    }
    const { no_models = `${catalog.driver.client.label} offered no models.` } = catalog;
    return await read_model_list(
      session.configOptions ?? [],
      {
        ...catalog,
        no_models,
        offer_default: (model) => catalog.allow_default?.(model, environment!) ?? true,
      },
      {
        choose: (configId, value, limit) =>
          connection.request(
            'session/set_config_option',
            { sessionId: session.sessionId, configId, value },
            { signal: limit },
          ),
        stop: signal,
        deadline_ms,
        report,
      },
    );
  } finally {
    client?.close();
    try {
      await owned?.stop(stop_options());
      if (owned && environment)
        await catalog
          .stop_leftover?.({ ...host, executable }, environment, stop_options)
          .catch((error: unknown) =>
            console.warn(`${catalog.driver.client.label} left a process of a model list:`, error),
          );
    } finally {
      end_first_start?.(false);
      await rm(cwd, { recursive: true, force: true });
    }
  }
}

export function create_catalog(
  catalog: AcpCatalog,
  host: Host | null,
  custody?: ExecutorCatalogCustody,
) {
  const closing = new AbortController();
  const reads = new Set<Promise<CatalogAnswer>>();
  let stop: StopOptions | undefined;
  async function read(
    executable: string,
    signal?: AbortSignal,
    deadline_ms = performance.now() + APP_CARD_READ_LIMIT_SECONDS * 1000,
  ): Promise<CatalogAnswer> {
    if (!host) return answer();
    const timeout = AbortSignal.timeout(MODEL_CATALOG_PROBE_TIMEOUT_SECONDS * 1000);
    const replaced = new AbortController();
    const signals = [closing.signal, timeout, replaced.signal];
    if (signal) signals.push(signal);
    const progress: { phase: CatalogProbePhase; login?: CatalogAnswer['identity'] } = {
      phase: 'environment',
    };
    let stopped = AbortSignal.any(signals);
    const run = (report: (names: CatalogAnswer) => void, cancel?: AbortSignal) => {
      // Custody passes its own cancel signal. Keep it, so a custody cancellation reads as one.
      if (cancel) stopped = AbortSignal.any([stopped, cancel]);
      const with_login = (result: CatalogAnswer) =>
        progress.login && !result.identity ? { ...result, identity: progress.login } : result;
      return probe(
        catalog,
        host,
        executable,
        stopped,
        () => stop ?? custody?.stop_options(),
        progress,
        deadline_ms,
        (names) => report(with_login(names)),
      ).then(with_login);
    };
    try {
      return await answer_names_first(
        (report) => {
          const pending = custody ? custody.probe((cancel) => run(report, cancel)) : run(report);
          reads.add(pending);
          const done = () => void reads.delete(pending);
          void pending.then(done, done);
          return pending;
        },
        () => replaced.abort(new DOMException('A newer read replaces this one.', 'AbortError')),
      );
    } catch (error) {
      const failure = classify_catalog_failure(catalog, error, {
        phase: progress.phase,
        stopped,
        home_refused:
          acp_home_key(catalog.driver, host.home_sign_in)?.refused ??
          (host.home_sign_in && catalog.home_sign_in?.needed),
      });
      return failure.cancelled
        ? failure
        : { ...failure, identity: failure.identity ?? progress.login ?? null };
    }
  }
  const read_catalog: CatalogReader = ({ executable_path, signal, deadline_ms }) =>
    read(executable_path, signal, deadline_ms);
  const own: DriverStatus = {
    version_detects_upgrade: true,
    probe: (context) =>
      probe_card({ ...catalog.driver, read_identity: null, read_catalog }, context),
  };
  const { driver_kind, manifest } = catalog.driver;
  const home_key = () => acp_home_key(catalog.driver, host?.home_sign_in);
  const status = with_home_sign_in(own, {
    driver_kind,
    manifest,
    read_catalog,
    ...(catalog.home_sign_in
      ? { ...catalog.home_sign_in, home_sign_in: () => host?.home_sign_in }
      : {
          name: 'key',
          needed: home_key_needed(catalog.driver),
          home_sign_in: () => home_key()?.on_machine,
        }),
  });
  return {
    status,
    async shutdown(options?: StopOptions) {
      stop = options;
      closing.abort();
      await Promise.allSettled(reads);
    },
  };
}
