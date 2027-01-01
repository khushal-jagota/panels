import { plain_text, answer_text, plain_text_environment } from './plain_text.ts';
import {
  AgentAnswerRefused,
  ask_program,
  json_lines,
  refusal_from_words,
  TOOLS_PASS,
  type AgentAnswer,
  type AgentQuestion,
} from '../../core/question.ts';
import { is_record } from '../../../core/records.ts';
import { claude_used_up } from './account_limit.ts';
import type { ExecutorDriverHost } from '../../core/executor.ts';

interface ClaudeResult {
  readonly api_error_status?: number | null;
  readonly is_error?: boolean;
  readonly result?: string;
  readonly usage?: Readonly<Record<string, unknown>>;
}
export async function answer_claude_question(
  host: ExecutorDriverHost,
  question: AgentQuestion,
): Promise<AgentAnswer> {
  const { tools, web } = question;
  const allowed = [...(tools ? ['mcp__memory'] : []), ...(web ? ['WebFetch', 'WebSearch'] : [])];
  const { out, err } = await ask_program(
    { ...host, environment: { ...host.environment, ...plain_text_environment } },
    [
      '-p',
      '--model',
      question.model,
      // The other connections of the person can hold a memory of their own.
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--no-session-persistence',
      // Only the stream has all fields of a usage limit, and it needs `--verbose`.
      '--output-format',
      'stream-json',
      '--verbose',
      '--tools',
      web ? 'WebFetch,WebSearch' : '',
      ...(tools
        ? [
            '--mcp-config',
            JSON.stringify({
              mcpServers: {
                memory: {
                  type: 'http',
                  url: tools.address,
                  headers: { Authorization: `Bearer \${${TOOLS_PASS}}` },
                },
              },
            }),
          ]
        : []),
      ...(allowed.length ? ['--allowedTools', allowed.join(',')] : []),
    ],
    plain_text(question.text),
    question,
  );
  const lines = json_lines(out);
  const answer = lines.findLast(({ type }) => type === undefined || type === 'result') as
    ClaudeResult | undefined;
  if (answer === undefined || answer.is_error || typeof answer.result !== 'string') {
    const words = answer?.result || err.trim().slice(-1000) || 'Claude gave no answer';
    const info = lines.findLast(({ type }) => type === 'rate_limit_event')?.rate_limit_info;
    const cause = lines.findLast(({ type }) => type === 'assistant')?.error;
    const limit =
      claude_used_up(is_record(info) ? info : null, words, new Date()) ??
      (cause === 'billing_error' ? { resets_at: null, this_model_only: false } : null);
    const is_limit = limit !== null || answer?.api_error_status === 429 || cause === 'rate_limit';
    throw new AgentAnswerRefused(
      is_limit ? 'usage_limit' : refusal_from_words(words),
      words,
      limit,
    );
  }
  const count = (name: string) => Number(answer.usage?.[name] ?? 0);
  return {
    text: answer_text(answer.result),
    input_tokens:
      count('input_tokens') +
      count('cache_read_input_tokens') +
      count('cache_creation_input_tokens'),
    output_tokens: count('output_tokens'),
  };
}
