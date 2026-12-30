import { CodexSignInService } from './runtime/login_session.ts';
import { CodexUsageAdapter } from './runtime/allowance_usage.ts';
import { read_codex_rate_limits } from './runtime/usage.ts';
import { parse_backend_instance_id } from '../core/identity.ts';
import type {
  ExecutorCatalogCustody,
  ExecutorDriver,
  ExecutorDriverHost,
} from '../core/executor.ts';
import {
  codex_app_server_child_launch,
  create_codex_backend_child_factory,
} from './runtime/adapter.ts';
import { a_logout_can_end_a_login_of, RememberedCodexLoginRejection } from './runtime/login.ts';
import { probe_codex_model_catalog } from './runtime/model_catalog.ts';
import { read_codex_login_standing } from './runtime/providers.ts';
import { answer_codex_question } from './runtime/question.ts';
import { create_codex_status } from './runtime/status.ts';

/** The state of Codex on this machine, also for another agent that uses the same program. */
export const codex_machine_status = (
  host: ExecutorDriverHost,
  custody: ExecutorCatalogCustody,
  agent?: Parameters<typeof create_codex_status>[1],
) =>
  create_codex_status(
    {
      catalog: (executable, card_signal) =>
        custody.probe((signal) =>
          probe_codex_model_catalog(executable, {
            child_processes: host.child_processes,
            signal: card_signal ? AbortSignal.any([signal, card_signal]) : signal,
            environment: host.environment,
            home_sign_in: host.home_sign_in,
          }),
        ),
      home_sign_in: () => host.home_sign_in,
      read_login_standing: () => read_codex_login_standing(null, host.home!),
    },
    agent,
  );

export const codex_executor: ExecutorDriver = {
  can_share_a_login: a_logout_can_end_a_login_of,
  answer_question: answer_codex_question,
  child_factory(host) {
    return create_codex_backend_child_factory(
      codex_app_server_child_launch({
        shell_commands: host.shell_commands,
        codex_executable: host.executable,
        panels_server_url: host.panels_server_url,
        environment: host.environment,
        home_sign_in: host.home_sign_in,
      }),
      {
        child_processes: host.child_processes,
        worker_supervision: host.worker_supervision,
        // A machine has no Regular Staff database, so the rejection is remembered per factory.
        remembered_login_rejection: new RememberedCodexLoginRejection(),
      },
    );
  },
  catalog(host, custody) {
    const sign_in = new CodexSignInService({
      child_processes: host.child_processes,
      environment: host.environment,
      home: host.home ?? undefined,
      resolve_argv: async () => [host.executable, 'app-server'],
    });
    const allowance_usage = new CodexUsageAdapter({
      executable_path: () => host.executable,
      now: () => new Date(),
      read_codex_rate_limits: (executable, options) =>
        read_codex_rate_limits(executable, options, {
          child_processes: host.child_processes,
          environment: host.environment,
        }),
    });
    return {
      sign_in,
      allowance_usage: {
        refresh: async (options) =>
          host.home_sign_in === undefined
            ? allowance_usage.refresh(options)
            : {
                backend_key: parse_backend_instance_id('codex'),
                outcome: 'unsupported',
                detail: 'ChatGPT shows this usage: Settings, Usage.',
                observed_at: null,
                windows: [],
              },
      },
      shutdown: () => sign_in.shutdown(),
      status: codex_machine_status(host, custody),
    };
  },
};
