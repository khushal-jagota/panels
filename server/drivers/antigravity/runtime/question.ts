import {
  AgentAnswerRefused,
  ask_program,
  json_lines,
  refusal_from_words,
  type AgentAnswer,
  type AgentQuestion,
} from '../../core/question.ts';
import type { ExecutorDriverHost } from '../../core/executor.ts';
import { remove_antigravity_session_files } from './session_files.ts';

const NO_TOOLS = ['command(*)', 'read_file(*)', 'write_file(*)', 'mcp(*)', 'web(*)'];
/**
 * `agy` has no list of allowed tools that holds: without a denial it runs any command. So an agent
 * that works is as free as in a conversation, only without the servers of the person.
 */
const tools = ({ program }: AgentQuestion) =>
  JSON.stringify({ permissions: { deny: program === undefined ? NO_TOOLS : ['mcp(*)'] } });
interface AgyResult {
  readonly response?: string;
  readonly conversation_id?: string;
  readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number };
}
/** `agy` names a model together with its effort, and Panels keeps the two apart. */
async function named_model(host: ExecutorDriverHost, question: AgentQuestion): Promise<string> {
  const { out } = await ask_program(host, ['models'], '', question);
  const names = out.split('\n').flatMap((line) => line.split(/\s/, 1));
  return (
    [question.model, `${question.model}-low`].find((name) => names.includes(name)) ?? question.model
  );
}
export async function answer_antigravity_question(
  host: ExecutorDriverHost,
  question: AgentQuestion,
): Promise<AgentAnswer> {
  const { out, err } = await ask_program(
    host,
    [
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--model',
      await named_model(host, question),
      '--no-server',
      '--disable-slash-commands',
      // `-p` takes the next argument as the question, so it gets an empty one.
      '-p=',
      '--settings',
      tools(question),
    ],
    JSON.stringify({ event: 'user', message: { role: 'user', content: question.text } }) + '\n',
    question,
  );
  const result = json_lines(out).find((line) => line.event === 'result')?.result as
    AgyResult | undefined;
  if (result?.conversation_id && host.home !== null)
    await remove_antigravity_session_files(host.home, result.conversation_id);
  if (!result?.response) {
    const words = /AGY_ERROR: (.*)/.exec(err)?.[1] ?? (err.trim().slice(-1000) || out.slice(-1000));
    throw new AgentAnswerRefused(
      /RESOURCE_EXHAUSTED|"error_code":429/.test(words) ? 'usage_limit' : refusal_from_words(words),
      words || 'Antigravity gave no answer',
    );
  }
  return {
    text: result.response,
    input_tokens: result.usage?.input_tokens ?? 0,
    output_tokens: result.usage?.output_tokens ?? 0,
  };
}
