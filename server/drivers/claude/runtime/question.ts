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
  const { tools } = question;
  const { out, err } = await ask_program(
    host,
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
      '',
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
            '--allowedTools',
            'mcp__memory',
          ]
        : []),
    ],
    question.text,
    question,
  );
  const answer = json_lines(out).at(-1) as ClaudeResult | undefined;
  if (answer === undefined || answer.is_error || typeof answer.result !== 'string') {
    const words = answer?.result || err.trim().slice(-1000) || 'Claude gave no answer';
    throw new AgentAnswerRefused(refusal_from_words(words), words);
  }
  const count = (name: string) => Number(answer.usage?.[name] ?? 0);
  return {
    text: answer.result,
    input_tokens:
      count('input_tokens') +
      count('cache_read_input_tokens') +
      count('cache_creation_input_tokens'),
    output_tokens: count('output_tokens'),
  };
}
