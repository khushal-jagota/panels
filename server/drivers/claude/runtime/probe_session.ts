import { plain_text_environment } from './plain_text.ts';
import type { OwnedOneShotChildren, StopOptions } from '../../../lifecycle/contracts.ts';
import { driver_environment } from '../../core/environment.ts';
import type { HomeSignInOnMachine } from '../../core/executor.ts';
import { claude_key_settings } from './home_sign_in.ts';
import { claude_manifest } from '../manifest.ts';
import { stop_one_shot_child } from '../../../lifecycle/one_shot_children.ts';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  load_claude_sdk,
  CLAUDE_AGENT_SDK_VERSION,
  REGULAR_STAFF_CLAUDE_CODE_ENTRYPOINT,
} from './sdk.ts';
import type { Options, Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { ensure_cli_compatible } from '../../../conversation/backends/cli_compatibility.ts';
import { ModelCatalogCleanupFailed } from '../../../conversation/backends/catalog_cleanup.ts';
import { OwnedProcess } from '../../../lifecycle/owned_processes.ts';
import { OWNED_PROCESS_KILL_WAIT_SECONDS } from '../../../lifecycle/configuration.ts';
import { observe_promise } from '../../../core/promise_observer.ts';

export interface ClaudeProbeSessionOptions {
  readonly signal?: AbortSignal;
  readonly stop_options?: () => StopOptions | undefined;
  readonly environment?: Readonly<NodeJS.ProcessEnv>;
  readonly home_sign_in?: HomeSignInOnMachine;
}

export async function run_claude_probe_session<T>(
  claude_executable: string,
  children: OwnedOneShotChildren,
  options: ClaudeProbeSessionOptions,
  session: {
    readonly timeout_seconds: number;
    readonly timed_out_message: string;
    readonly unavailable: new (message: string, options?: ErrorOptions) => Error;
    readonly read: (cli: Query) => Promise<T>;
    /** The one message of this session. Without it the session only answers control requests. */
    readonly message?: string;
    readonly options?: Omit<
      Options,
      'pathToClaudeCodeExecutable' | 'maxTurns' | 'env' | 'spawnClaudeCodeProcess'
    >;
  },
): Promise<T> {
  const signal = options.signal
    ? AbortSignal.any([children.signal, options.signal])
    : children.signal;
  signal.throwIfAborted();
  const environment = driver_environment(options.environment ?? process.env, claude_manifest.home);
  const state: {
    owned: OwnedProcess | null;
    cli: Query | null;
    expired: boolean;
    child_error: Error | null;
    pipes_closed?: Promise<void>;
  } = { owned: null, cli: null, expired: false, child_error: null };
  let release_input: () => void = () => {};
  const input_closed = new Promise<void>((resolve) => {
    release_input = resolve;
  });
  const prompt = async function* (): AsyncGenerator<SDKUserMessage> {
    if (session.message !== undefined)
      yield {
        type: 'user',
        message: { role: 'user', content: session.message },
        parent_tool_use_id: null,
      };
    await input_closed;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let value: T | undefined;
  let failure: unknown;
  let failed = false;
  let actual: Promise<T> | undefined;
  let primary: unknown;
  let reject_cancelled!: (error: unknown) => void;
  const cancelled = new Promise<never>((_, reject) => {
    reject_cancelled = reject;
  });
  const abort = () => reject_cancelled(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const close_query = () => {
    if (state.cli === null) return;
    state.cli.close();
    state.cli = null;
  };
  const cleanup = async (): Promise<void> => {
    const errors: unknown[] = [];
    try {
      close_query();
    } catch (error) {
      errors.push(error);
    }
    release_input();
    const cleanup_end_ms = Math.min(
      performance.now() + OWNED_PROCESS_KILL_WAIT_SECONDS * 1000,
      (options.stop_options?.()?.deadline ?? Infinity) * 1000,
    );
    const owned = state.owned;
    if (owned) {
      // A late exit must still close the pipes, even if nobody refreshes this tool again.
      if (!state.pipes_closed) {
        state.pipes_closed = owned.exited.then(() => owned.stop());
        void state.pipes_closed.catch(() => {
          state.pipes_closed = undefined;
        });
      }
      try {
        stop_one_shot_child(owned.child);
        const exit = await observe_promise(state.pipes_closed, cleanup_end_ms - performance.now());
        if (!exit.completed)
          errors.push(
            Object.assign(new Error('Claude probe exit unconfirmed after SIGKILL'), {
              code: 'SIGKILL_EXIT_TIMEOUT',
            }),
          );
      } catch (error) {
        errors.push(error);
      }
    }
    // The SDK handshake can stay pending even after the subprocess exits.
    if (!errors.length && actual) {
      const settled = actual.catch(() => {});
      const read = await observe_promise(settled, cleanup_end_ms - performance.now());
      if (!read.completed)
        errors.push(
          Object.assign(new Error('Claude probe SDK read did not settle'), {
            code: 'SDK_READ_TIMEOUT',
          }),
        );
    }
    if (errors.length) throw new ModelCatalogCleanupFailed(primary, errors, cleanup);
  };
  try {
    const operation = async (): Promise<T> => {
      await ensure_cli_compatible('claude', claude_executable, {
        children,
        ...(options.signal ? { signal } : {}),
        ...(options.environment ? { environment } : {}),
      });
      signal.throwIfAborted();
      if (state.expired) throw new session.unavailable(session.timed_out_message);
      const child_environment: NodeJS.ProcessEnv = {
        ...environment,
        ...(session.message !== undefined ? plain_text_environment : {}),
        CLAUDE_CODE_ENTRYPOINT: REGULAR_STAFF_CLAUDE_CODE_ENTRYPOINT,
        CLAUDE_AGENT_SDK_VERSION,
      };
      const { query } = await load_claude_sdk();
      signal.throwIfAborted();
      if (state.expired) throw new session.unavailable(session.timed_out_message);
      state.cli = query({
        prompt: prompt(),
        options: {
          ...session.options,
          pathToClaudeCodeExecutable: claude_executable,
          maxTurns: 1,
          env: child_environment,
          ...claude_key_settings(options.home_sign_in),
          spawnClaudeCodeProcess(options) {
            const started = children.spawn(options.command, options.args, {
              cwd: options.cwd,
              env: child_environment,
              stdio: ['pipe', 'pipe', 'pipe'],
            });
            state.owned = new OwnedProcess(started as ChildProcessWithoutNullStreams);
            started.once('error', (error) => {
              state.child_error = error;
            });
            return started;
          },
        },
      });
      const value = await session.read(state.cli);
      if (state.child_error !== null) throw state.child_error;
      return value;
    };
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        state.expired = true;
        reject(new session.unavailable(session.timed_out_message));
      }, session.timeout_seconds * 1000);
    });
    actual = operation();
    value = await Promise.race([actual, timeout, cancelled]);
  } catch (cause) {
    primary = cause;
    failed = true;
    failure =
      cause instanceof session.unavailable
        ? cause
        : new session.unavailable(cause instanceof Error ? cause.message : String(cause), {
            cause,
          });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    await cleanup();
  }
  if (failed) throw failure;
  return value as T;
}
