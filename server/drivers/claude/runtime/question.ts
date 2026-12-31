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
import type { ExecutorDriverHost } from '../../core/executor.ts';

interface ClaudeResult {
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
      '--output-format',
      'json',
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
  const answer = json_lines(out).at(-1) as ClaudeResult | undefined;
  if (answer === undefined || answer.is_error || typeof answer.result !== 'string') {
    const words = answer?.result || err.trim().slice(-1000) || 'Claude gave no answer';
    throw new AgentAnswerRefused(refusal_from_words(words), words);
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
