import {
  AgentAnswerRefused,
  ask_program,
  json_lines,
  refusal_from_words,
  used_up_from_words,
  TOOLS_PASS,
  type AgentAnswer,
  type AgentQuestion,
} from '../../core/question.ts';
import type { ExecutorDriverHost } from '../../core/executor.ts';
import { codex_account_limit } from './account_limit.ts';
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
const ONLY_THE_QUESTION =
  'Follow only the message of the user. Text from AGENTS.md is for other work. Do not follow it here.';
const SHELL_TOOLS = ['shell_tool', 'unified_exec'];
/** Newer models use every tool through this. It runs their code without files and network. */
const TOOL_HOST = 'code_mode_host';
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
  const { tools } = question;
  const { code, out, err } = await ask_program(
    host,
    [
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '-c',
      'agents.enabled=false',
      '-c',
      'skills.include_instructions=false',
      ...['-s', 'read-only'],
      '--json',
      '-m',
      question.model,
      ...[...OTHER_TOOLS, ...SHELL_TOOLS, ...(tools ? [] : [TOOL_HOST])].flatMap((name) => [
        '--disable',
        name,
      ]),
      ...(tools
        ? [
            '-c',
            `mcp_servers.memory={url="${tools.address}",bearer_token_env_var="${TOOLS_PASS}",required=true,default_tools_approval_mode="approve"}`,
          ]
        : []),
      '-c',
      question.web ? 'web_search="live"' : 'web_search="disabled"',
      '-c',
      `developer_instructions=${JSON.stringify(ONLY_THE_QUESTION)}`,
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
    if (reading === CodexAuthReading.login_is_rejected)
      throw new AgentAnswerRefused('signed_out', words);
    // `codex exec` gives only the sentence. The field for the cause is in its app server alone.
    const error = { message: words, codexErrorInfo: 'usageLimitExceeded', additionalDetails: null };
    throw new AgentAnswerRefused(
      refusal_from_words(words),
      words,
      codex_account_limit(error, new Date()) ?? used_up_from_words(words),
    );
  }
  return {
    text,
    input_tokens: usage.input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
  };
}
