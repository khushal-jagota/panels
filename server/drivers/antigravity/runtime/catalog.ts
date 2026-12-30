/**
 * Opening an agy ACP session also makes agy renew the CLI login when its access token has
 * expired.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { PROTOCOL_VERSION, ndJsonStream } from '@agentclientprotocol/sdk/unstable';
import type { InitializeResponse, NewSessionResponse } from '@agentclientprotocol/sdk/unstable';
import { ensure_cli_compatible } from '../../../conversation/backends/cli_compatibility.ts';
import {
  APP_CARD_READ_LIMIT_SECONDS,
  MODEL_CATALOG_PROBE_TIMEOUT_SECONDS,
} from '../../../conversation/snapshot/configuration.ts';
import type { CatalogAnswer } from '../../../conversation/snapshot/contracts.ts';
import type {
  OwnedChildProcesses,
  OwnedOneShotChildren,
  StopOptions,
} from '../../../lifecycle/contracts.ts';
import { spawn_owned_process } from '../../../lifecycle/owned_processes.ts';
import type { OwnedProcess } from '../../../lifecycle/owned_processes.ts';
import { AcpClient } from '../../acp/client.ts';
import { CHILD_OUTPUT_LINE_LIMIT_BYTES } from '../../acp/configuration.ts';
import { answer_names_first, check_each_model, read_model_list } from '../../acp/model_list.ts';
import type { ExecutorCatalogCustody } from '../../core/executor.ts';
import { antigravity_driver } from '../driver.ts';
import type { AntigravityCatalogRead } from './contracts.ts';
import {
  antigravity_probe_environment,
  antigravity_acp_launch,
  antigravity_requires_sign_in,
} from './flavor.ts';
import type { AntigravityLaunchOptions } from './flavor.ts';
import { gemini_key_message } from './home_sign_in.ts';
import { remove_antigravity_session_files } from './session_files.ts';

export class AntigravityModelCatalog {
  private readonly launch_options: Omit<AntigravityLaunchOptions, 'executable'>;
  private readonly child_processes: OwnedChildProcesses;
  private readonly one_shot_children: OwnedOneShotChildren;
  private readonly get_stop_options: (() => StopOptions | undefined) | undefined;
  private readonly shutting_down = new AbortController();
  private readonly custody: Pick<ExecutorCatalogCustody, 'probe'> | undefined;
  private readonly reads = new Set<Promise<CatalogAnswer>>();
  private stop_options: StopOptions | undefined;
  constructor(
    launch_options: Omit<AntigravityLaunchOptions, 'executable'>,
    dependencies: {
      child_processes: OwnedChildProcesses;
      one_shot_children: OwnedOneShotChildren;
      stop_options?: () => StopOptions | undefined;
      custody?: Pick<ExecutorCatalogCustody, 'probe'>;
    },
  ) {
    this.launch_options = launch_options;
    this.child_processes = dependencies.child_processes;
    this.one_shot_children = dependencies.one_shot_children;
    this.get_stop_options = dependencies.stop_options;
    this.custody = dependencies.custody;
  }
  async read(
    executable: string,
    signal?: AbortSignal,
    deadline_ms = performance.now() + APP_CARD_READ_LIMIT_SECONDS * 1000,
  ): Promise<AntigravityCatalogRead> {
    this.shutting_down.signal.throwIfAborted();
    const replaced = new AbortController();
    const stopped = AbortSignal.any([
      this.shutting_down.signal,
      replaced.signal,
      AbortSignal.timeout(MODEL_CATALOG_PROBE_TIMEOUT_SECONDS * 1000),
      ...(signal ? [signal] : []),
    ]);
    try {
      const models = await answer_names_first(
        (report) => {
          const run = (cancel?: AbortSignal) =>
            this.run(
              executable,
              cancel ? AbortSignal.any([stopped, cancel]) : stopped,
              deadline_ms,
              report,
            );
          const read = this.custody ? this.custody.probe(run) : run();
          this.reads.add(read);
          const done = () => void this.reads.delete(read);
          void read.then(done, done);
          return read;
        },
        () => replaced.abort(new DOMException('A newer read replaces this one.', 'AbortError')),
      );
      return { signed_in: true, models };
    } catch (error) {
      if (antigravity_requires_sign_in(error) !== null) return { signed_in: false };
      throw error;
    }
  }
  async shutdown(options?: StopOptions): Promise<void> {
    this.stop_options ??= options;
    if (!this.shutting_down.signal.aborted)
      this.shutting_down.abort(new Error('the Antigravity model catalog is shut down'));
    await Promise.allSettled([...this.reads]);
  }
  private async run(
    executable: string,
    signal: AbortSignal,
    deadline_ms: number,
    report: (names: CatalogAnswer) => void,
  ): Promise<CatalogAnswer> {
    const cwd = await mkdtemp(join(tmpdir(), 'panels-antigravity-catalog-'));
    const launch = antigravity_acp_launch({ ...this.launch_options, executable });
    const environment = antigravity_probe_environment(launch);
    let owned: OwnedProcess | null = null;
    let client: AcpClient | null = null;
    let session_id: string | null = null;
    try {
      await ensure_cli_compatible(antigravity_driver.driver_kind, executable, {
        children: this.one_shot_children,
        signal,
        environment,
      });
      owned = await spawn_owned_process(launch.argv, {
        child_processes: this.child_processes,
        on_created: (created) => {
          owned = created;
        },
        environment,
        working_directory: cwd,
      });
      // agy's log is not read, and must not fill its pipe.
      owned.child.stderr.resume();
      const connection = new AcpClient(
        ndJsonStream(
          Writable.toWeb(owned.child.stdin),
          Readable.toWeb(owned.child.stdout) as ReadableStream<Uint8Array>,
          { maxMessageBytes: CHILD_OUTPUT_LINE_LIMIT_BYTES },
        ),
      );
      client = connection;
      const request = <T>(method: string, params: unknown) =>
        connection.request<T>(method, params, { signal });
      const initialized = await request<InitializeResponse>('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'panels', title: 'Regular Staff', version: '2.0.0' },
      });
      const home_sign_in = this.launch_options.home_sign_in?.();
      if (home_sign_in !== undefined)
        await request('authenticate', await gemini_key_message(home_sign_in, initialized));
      const session = await request<NewSessionResponse>('session/new', { cwd, mcpServers: [] });
      session_id = session.sessionId;
      return await read_model_list(
        session.configOptions ?? [],
        {
          no_models: 'Antigravity offered no model choice, so no models are listed.',
          refusal: 'Antigravity could not read every model.',
          // agy reports the thinking levels of the selected model only.
          check_models: check_each_model,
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
        // Only a stopped agy has finished writing its session files, so they are removed after it
        // stops.
        await (owned as OwnedProcess | null)?.stop(this.stop_options ?? this.get_stop_options?.());
        if (session_id !== null)
          await remove_antigravity_session_files(this.launch_options.home, session_id);
      } catch (error) {
        console.warn('the Antigravity model catalog did not clean up its session', error);
      }
      await rm(cwd, { recursive: true, force: true }).catch((error: unknown) =>
        console.warn('the Antigravity model catalog did not remove its directory', error),
      );
    }
  }
}
