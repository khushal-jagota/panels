import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import {
  ndJsonStream,
  PROTOCOL_VERSION,
  type NewSessionResponse,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { probe_card } from '../../conversation/snapshot/probe.ts';
import { answer } from '../../conversation/snapshot/catalogs/readers.ts';
import { identity } from '../../conversation/snapshot/identity.ts';
import { MODEL_CATALOG_PROBE_TIMEOUT_SECONDS } from '../../conversation/snapshot/configuration.ts';
import type { CatalogAnswer } from '../../conversation/snapshot/contracts.ts';
import { spawn_owned_process, type OwnedProcess } from '../../lifecycle/owned_processes.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { AcpClient } from './client.ts';
import { acp_child_environment } from './environment.ts';
import { CHILD_OUTPUT_LINE_LIMIT_BYTES } from './configuration.ts';
import type { ExecutorCatalogCustody, ExecutorDriverHost } from '../core/executor.ts';
import type { DriverStatus } from '../core/status.ts';
import type { AnyAgentDriver } from '../core/driver.ts';

type Host = Pick<ExecutorDriverHost, 'environment' | 'child_processes'>;
export interface AcpCatalog {
  driver: AnyAgentDriver;
  readonly launch_args: readonly string[];
  environment(
    environment: Host['environment'],
    cwd: string,
    signal?: AbortSignal,
  ): Promise<readonly (readonly [string, string])[]>;
  read_models(
    session: NewSessionResponse,
    choose: (id: string, value: string) => Promise<SetSessionConfigOptionResponse>,
  ): Promise<CatalogAnswer>;
  sign_in_error?(error: unknown): string | null;
  /**
   * A driver's own recognition of a setup error raised while it computes the child environment,
   * before any process starts. It returns fixed, trusted guidance for an error it recognizes by
   * type, or null. The shared code consults it only for a pre-spawn environment failure, and never
   * matches names, phrases or raw text itself.
   */
  environment_error?(error: unknown): string | null;
}

export function acp_command(catalog: AcpCatalog, executable: string) {
  return [executable, ...catalog.launch_args];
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
  /** The probe's own time limit elapsed. */
  readonly timed_out: boolean;
  /** Shutdown, the caller or custody stopped this probe. */
  readonly cancelled: boolean;
}

/**
 * Turn a discovery failure into a safe card diagnosis. The driver sign-in test keeps its
 * precedence, then cancellation stays silent. A pre-spawn environment failure is neutral unless
 * the driver recognizes it by type and returns fixed guidance. A failure after the process starts
 * but before `initialize` reports a neutral startup message and an optional setup check from the
 * driver's static manifest text. A closed wire does not prove a process exit or a missing
 * credential, so the message claims neither. No error text, executable path, standard error or
 * wire data reaches the card.
 */
function classify_catalog_failure(
  catalog: AcpCatalog,
  error: unknown,
  context: CatalogFailureContext,
): CatalogAnswer {
  if (catalog.sign_in_error?.(error)) return answer({ identity: identity('unauthenticated') });
  if (context.cancelled) return answer();
  const label = catalog.driver.client.label;
  if (context.timed_out)
    return answer({
      diagnoses: [`${label} could not list models. ${label} did not respond in time.`],
    });
  if (context.phase === 'environment') {
    const guidance = catalog.environment_error?.(error);
    return answer({ diagnoses: [guidance ?? `${label} could not list models.`] });
  }
  if (context.phase === 'starting') {
    const setup = catalog.driver.manifest.status_recipe.login_command;
    const check = setup ? ` To check its setup, run \`${setup}\`.` : '';
    return answer({
      diagnoses: [`${label} could not list models. ${label} did not finish starting up.${check}`],
    });
  }
  return answer({ diagnoses: [`${label} could not list models.`] });
}

async function probe(
  catalog: AcpCatalog,
  host: Host,
  executable: string,
  signal: AbortSignal,
  stop_options: () => StopOptions | undefined,
  progress: { phase: CatalogProbePhase },
) {
  const cwd = await mkdtemp(join(tmpdir(), 'panels-acp-'));
  let owned: OwnedProcess | undefined;
  let client: AcpClient | undefined;
  try {
    const environment = acp_child_environment(
      await catalog.environment(host.environment, cwd, signal),
      { role_materials: null },
      host.environment,
    );
    signal.throwIfAborted();
    owned = await spawn_owned_process(acp_command(catalog, executable), {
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
    await connection.request(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'panels', title: 'Panels', version: '2.0.0' },
      },
      { signal },
    );
    progress.phase = 'ready';
    const session = await connection.request<NewSessionResponse>(
      'session/new',
      { cwd, mcpServers: [] },
      { signal },
    );
    return await catalog.read_models(session, (configId, value) =>
      connection.request(
        'session/set_config_option',
        { sessionId: session.sessionId, configId, value },
        { signal },
      ),
    );
  } finally {
    client?.close();
    try {
      await owned?.stop(stop_options());
    } finally {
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
  async function read(executable: string, signal?: AbortSignal): Promise<CatalogAnswer> {
    if (!host) return answer();
    const timeout = AbortSignal.timeout(MODEL_CATALOG_PROBE_TIMEOUT_SECONDS * 1000);
    const signals = [closing.signal, timeout];
    if (signal) signals.push(signal);
    const progress: { phase: CatalogProbePhase } = { phase: 'environment' };
    // Custody passes its own cancel signal. Keep it, so a custody cancellation reads as one.
    let custody_signal: AbortSignal | undefined;
    const run = (cancel?: AbortSignal) => {
      custody_signal = cancel;
      return probe(
        catalog,
        host,
        executable,
        AbortSignal.any(cancel ? [...signals, cancel] : signals),
        () => stop ?? custody?.stop_options(),
        progress,
      );
    };
    const pending = custody ? custody.probe(run) : run();
    reads.add(pending);
    try {
      return await pending;
    } catch (error) {
      return classify_catalog_failure(catalog, error, {
        phase: progress.phase,
        timed_out: timeout.aborted,
        cancelled:
          closing.signal.aborted ||
          (signal?.aborted ?? false) ||
          (custody_signal?.aborted ?? false),
      });
    } finally {
      reads.delete(pending);
    }
  }
  const status: DriverStatus = {
    version_detects_upgrade: true,
    probe: (context) =>
      probe_card(
        {
          ...catalog.driver,
          read_identity: null,
          read_catalog: ({ executable_path }) => read(executable_path, context.signal),
        },
        context,
      ),
  };
  return {
    status,
    async shutdown(options?: StopOptions) {
      stop = options;
      closing.abort();
      await Promise.allSettled(reads);
    },
  };
}
