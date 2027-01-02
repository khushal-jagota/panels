#!/usr/bin/env node
import '../core/take_settings.ts';
import { with_both_setting_names } from '../core/setting_names.ts';
import { CLI_COMMAND } from './command_name.ts';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import type { Writable } from 'node:stream';
import { with_kept_identity } from '../agent_identity/kept_identity.ts';
import { create_commands } from './commands.ts';
import type { CommandResult, Invocation } from './contracts.ts';
import { CliFailure, MissingResponseValue } from './errors.ts';
import { parse } from './parser.ts';

export async function run(
  argv: string[],
  environment: NodeJS.ProcessEnv = process.env,
  stdin?: () => Promise<Buffer>,
  write_stderr?: Invocation['write_stderr'],
): Promise<CommandResult> {
  environment = with_both_setting_names(with_kept_identity(with_both_setting_names(environment)));
  const stdin_is_terminal = stdin === undefined && process.stdin.isTTY === true;
  stdin ??= async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  };
  let invocation: Invocation | undefined;
  try {
    const parsed = parse(argv, create_commands, environment);
    if (parsed.help) return { exit_code: 0, stdout: parsed.help, stderr: '' };
    invocation = { ...parsed, environment, stdin, stdin_is_terminal, write_stderr };
    if (environment.REGULAR_STAFF_LAUNCH_TOKEN || environment.REGULAR_STAFF_EXECUTOR_CAPABILITY) {
      const { shared_service_above } = await import('./shared_service.ts');
      const service = shared_service_above(Number(environment.REGULAR_STAFF_EXECUTOR_PROCESS));
      if (service !== null) {
        const { fail_validation } = await import('./http.ts');
        fail_validation(
          invocation,
          `This terminal runs in a shared ${service} server, and \`${CLI_COMMAND}\` does not run there. Run the command in the chat itself.`,
        );
      }
    }
    const { run_user_command, user_command } = await import('./user_commands.ts');
    const for_the_user = user_command(parsed.command.path);
    if (for_the_user) return await run_user_command(invocation, for_the_user);
    if (parsed.command.path[0] === 'manager' && parsed.command.path[1] === 'ready')
      return await (await import('../packages/cli.ts')).run_package_command(invocation);
    switch (parsed.command.path[0]) {
      case 'api':
        return await (await import('./api.ts')).run_api_command(invocation);
      case 'executor':
        return await (await import('../executor/machine/cli.ts')).run_executor_command(invocation);
      case 'environment':
      case 'stalls':
      case 'serve':
      case 'restart':
        return await (await import('./operator_commands.ts')).run_operator_command(invocation);
      case 'structure':
        return await (await import('../tickets/card_cli/index.ts')).run_card_command(invocation);
      case 'page':
        return await (await import('../managers/page_cli/index.ts')).run_page_command(invocation);
      case 'review-page':
        return await (
          await import('../managers/review_page_cli/index.ts')
        ).run_review_page_command(invocation);
      case 'credential':
        return await (
          await import('../connections/keys/cli/index.ts')
        ).run_credential_command(invocation);
      case 'measure':
        return await (await import('../measures/cli/index.ts')).run_measure_command(invocation);
      case 'attention':
        return await (await import('../attention/cli/index.ts')).run_attention_command(invocation);

      case 'account':
        return await (
          await import('../agent_accounts/cli/index.ts')
        ).run_account_command(invocation);
      case 'schedule':
        return await (await import('../schedules/cli.ts')).run_schedule_command(invocation);
      case 'watch':
        return await (await import('../watches/cli.ts')).run_watch_command(invocation);
      case 'measure-source':
        return await (
          await import('../measure_sources/cli/index.ts')
        ).run_measure_source_command(invocation);
      case 'service':
        if (parsed.command.path[1] === 'as')
          return await (await import('../github/cli.ts')).run_as_account(invocation);
        return await (await import('../connections/cli/index.ts')).run_service_command(invocation);
      case 'agent-sign-in':
        return await (
          await import('../agent_sign_ins/cli/index.ts')
        ).run_agent_sign_in_command(invocation);
      case 'connection':
        return await (
          await import('../environments/vps_metrics/cli.ts')
        ).run_connection_command(invocation);
      case 'conversation':
        if (parsed.command.path[1] === 'cancellations')
          return await (
            await import('../conversation/cancellations_cli.ts')
          ).run_cancellations(invocation);
        return await (
          await import('../conversation/search/cli.ts')
        ).run_conversation_search(invocation);
      case 'preview':
        return await (await import('../previews/cli/index.ts')).run_preview_command(invocation);
      case 'file':
        return await (await import('../files/cli/index.ts')).run_file_command(invocation);
      case 'memory':
        return await (await import('../memory/cli/index.ts')).run_memory_command(invocation);
      case 'iphone-code':
        return await (await import('../machines/iphone_code_cli.ts')).run_iphone_code(invocation);
      case 'dataset':
        return await (await import('../datasets/cli/index.ts')).run_dataset_command(invocation);
    }
    const { run_work_command } = await import('./work_commands.ts');
    return await run_work_command(invocation);
  } catch (error) {
    if (error instanceof MissingResponseValue && invocation) {
      const { fail_validation } = await import('./http.ts');
      try {
        fail_validation(invocation, error.message);
      } catch (failure) {
        if (failure instanceof CliFailure) return failure.result;
        throw failure;
      }
    }
    if (error instanceof CliFailure) return error.result;
    throw error;
  }
}
function is_entrypoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}
function broken_pipe(error: unknown): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === 'EPIPE';
}
async function write(stream: Writable, text: string): Promise<void> {
  if (!text) return;
  await new Promise<void>((resolve, reject) =>
    stream.write(text, (error) => (error ? reject(error) : resolve())),
  );
}
export async function main(): Promise<void> {
  // Node emits stream errors asynchronously as well as invoking the write callback.
  const stream_error = (error: Error) => {
    if (broken_pipe(error)) process.exitCode = 1;
    else throw error;
  };
  process.stdout.on('error', stream_error);
  process.stderr.on('error', stream_error);
  try {
    const result = await run(process.argv.slice(2), process.env, undefined, (text) =>
      write(process.stderr, text),
    );
    try {
      const output = (async () => {
        await write(process.stdout, result.stdout);
        await write(process.stderr, result.stderr);
        result.launch?.output_flushed?.();
      })();
      if (result.launch?.interrupted) await Promise.race([output, result.launch.interrupted]);
      else await output;
      process.exitCode = result.exit_code;
      result.launch?.execute();
    } finally {
      await result.launch?.close();
    }
  } catch (error) {
    process.exitCode = 1;
    if (!broken_pipe(error)) {
      const { OperatorInterrupted } = await import('../environments/command_contracts.ts');
      if (error instanceof OperatorInterrupted && error.signal === 'SIGTERM') {
        try {
          await write(process.stderr, error.stderr_prefix);
        } finally {
          process.kill(process.pid, error.signal);
        }
      } else if (error instanceof OperatorInterrupted) {
        await write(process.stderr, error.stderr_prefix + error.message + '\n');
      } else await write(process.stderr, String(error) + '\n');
    }
  }
}
if (is_entrypoint()) await main();
