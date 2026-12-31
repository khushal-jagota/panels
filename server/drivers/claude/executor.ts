import { ClaudeUsageAdapter } from './runtime/allowance_usage.ts';
import { conversation_settings } from '../core/environment.ts';
import { claude_manifest } from './manifest.ts';
import { parse_backend_instance_id } from '../core/identity.ts';
import type {
  ExecutorCatalogCustody,
  ExecutorDriver,
  ExecutorDriverHost,
} from '../core/executor.ts';
import { create_claude_backend_child_factory } from './runtime/adapter.ts';
import {
  ClaudeModelCatalogUnavailable,
  type ClaudeModelCatalogSource,
} from './runtime/contracts.ts';
import {
  probe_claude_model_catalog,
  ClaudeModelCatalogUnavailable as NativeClaudeUnavailable,
} from './runtime/model_catalog.ts';
import {
  claude_auth_paths,
  create_claude_status,
  read_claude_auth_freshness,
} from './runtime/status.ts';
import { missing_sandbox_tools } from './runtime/access.ts';
import { a_logout_can_end_a_login_of } from './runtime/login.ts';
import { answer_claude_question } from './runtime/question.ts';
import { read_claude_usage } from './runtime/usage.ts';

export const claude_machine_models =
  (host: ExecutorDriverHost, custody: ExecutorCatalogCustody): ClaudeModelCatalogSource =>
  (executable, card_signal) =>
    custody.probe(async (signal) => {
      try {
        return await probe_claude_model_catalog(executable, host.one_shot_children, {
          signal: card_signal ? AbortSignal.any([signal, card_signal]) : signal,
          stop_options: () => custody.stop_options(),
          environment: host.environment,
          home_sign_in: host.home_sign_in,
        });
      } catch (error) {
        if (error instanceof NativeClaudeUnavailable)
          throw new ClaudeModelCatalogUnavailable(error.message, { cause: error });
        throw error;
      }
    });

export const claude_executor: ExecutorDriver = {
  can_share_a_login: a_logout_can_end_a_login_of,
  answer_question: answer_claude_question,
  child_factory(host) {
    return create_claude_backend_child_factory(
      {
        staff_command: host.shell_commands?.staff_command,
        claude_executable: host.executable,
        home_sign_in: host.home_sign_in,
        environment_overrides: [
          ...conversation_settings(host.environment, claude_manifest),
          ['REGULAR_STAFF_SERVER_URL', host.panels_server_url],
        ],
      },
      {
        child_processes: host.child_processes,
        one_shot_children: host.one_shot_children,
        worker_supervision: host.worker_supervision,
      },
    );
  },
  catalog(host, custody) {
    const auth_paths = host.home === null ? null : claude_auth_paths(host.home, host.environment);
    const allowance_usage = new ClaudeUsageAdapter({
      read_usage: (options) =>
        custody.probe((signal) =>
          read_claude_usage(host.executable, host.one_shot_children, {
            signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
            stop_options: () => custody.stop_options(),
            environment: host.environment,
          }),
        ),
      now: () => new Date(),
    });
    return {
      allowance_usage: {
        refresh: async (options) =>
          host.home_sign_in === undefined
            ? allowance_usage.refresh(options)
            : {
                backend_key: parse_backend_instance_id('claude'),
                outcome: 'unsupported',
                detail: 'The Claude Console shows what a key uses.',
                observed_at: null,
                windows: [],
              },
      },
      status: create_claude_status({
        catalog: claude_machine_models(host, custody),
        environment: host.environment,
        home_sign_in: () => host.home_sign_in,
        missing_sandbox_tools: () =>
          missing_sandbox_tools(host.one_shot_children, host.environment),
        read_freshness: auth_paths === null ? null : () => read_claude_auth_freshness(auth_paths),
      }),
    };
  },
};
