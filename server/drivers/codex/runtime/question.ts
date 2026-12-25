import {
  AgentAnswerRefused,
  ask_program,
  json_lines,
  refusal_from_words,
  type AgentAnswer,
  type AgentQuestion,
} from '../../core/question.ts';
import type { ExecutorDriverHost } from '../../core/executor.ts';
import { CodexAuthReading, read_a_failed_turn } from './auth_failure.ts';

/** GBrain takes the tools of Claude away in the same way when it asks a question. */
const OTHER_TOOLS = [
  'apps',
  'browser_use',
  'computer_use',
  'goals',
  'hooks',
  'image_generation',
  'in_app_browser',
  'multi_agent',
  'plugins',
  'remote_plugin',
  'sleep_tool',
  'tool_suggest',
  'view_image',
];
/** Newer models start the shell through the code host. */
const SHELL_TOOLS = ['shell_tool', 'unified_exec', 'code_mode_host'];
interface CodexExecEvent {
  readonly type?: string;
  readonly item?: { readonly type?: string; readonly text?: string };
  readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number };
  readonly message?: string;
  readonly error?: { readonly message?: string };
}
export async function answer_codex_question(
  host: ExecutorDriverHost,
  question: AgentQuestion,
): Promise<AgentAnswer> {
  const { code, out, err } = await ask_program(
    host,
    [
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      // The sandbox keeps the files of the machine. The program of the work needs an address of it.
      ...(question.program === undefined
        ? ['-s', 'read-only']
        : ['-s', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=true']),
      '--json',
      '-m',
      question.model,
      ...[...OTHER_TOOLS, ...(question.program === undefined ? SHELL_TOOLS : [])].flatMap(
        (name) => ['--disable', name],
      ),
      '-c',
      'web_search="disabled"',
      '-',
    ],
    question.text,
    question,
  );
  let text: string | undefined;
  let usage: CodexExecEvent['usage'];
  let failure = '';
  for (const event of json_lines(out) as CodexExecEvent[]) {
    if (event.item?.type === 'agent_message') text = event.item.text;
    if (event.type === 'turn.completed') usage = event.usage;
    if (event.type === 'turn.failed' || event.type === 'error')
      failure = event.error?.message ?? event.message ?? failure;
  }
  if (code !== 0 || text === undefined || usage === undefined) {
    const words = failure || err.trim().slice(-1000) || 'Codex gave no answer';
    const reading = read_a_failed_turn({ error_summary: words, standard_error_this_turn: err });
    throw new AgentAnswerRefused(
      reading === CodexAuthReading.login_is_rejected ? 'signed_out' : refusal_from_words(words),
      words,
    );
  }
  return {
    text,
    input_tokens: usage.input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
  };
}
