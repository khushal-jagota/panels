import type { AccountLimit } from '../../conversation/backends/contracts.ts';
import type { ExecutorDriverHost } from './executor.ts';
import { child_lifetime, signal_child } from '../../lifecycle/owned_processes.ts';

/**
 * One question to a model, with no conversation and no record of it. The text can come from anybody,
 * so the agent gets no shell or file tool of its own and no setting of the person. When `web` is
 * true, the agent keeps its own web tools.
 */
export interface AgentQuestion {
  readonly model: string;
  readonly text: string;
  /** An empty folder. */
  readonly folder: string;
  /** The only tools that the agent has, at an MCP address with a pass. Without them it has none. */
  readonly tools?: { readonly address: string; readonly pass: string };
  /** Keeps the agent's own web tools enabled when true. */
  readonly web?: boolean;
  readonly signal: AbortSignal;
}
export interface AgentAnswer {
  readonly text: string;
  readonly input_tokens: number;
  readonly output_tokens: number;
}
export type AgentAnswerRefusal = 'signed_out' | 'usage_limit' | 'failed';
export class AgentAnswerRefused extends Error {
  readonly refusal: AgentAnswerRefusal;
  /** What is used up. Null also when the service only asks to slow down. */
  readonly limit: AccountLimit | null;
  constructor(refusal: AgentAnswerRefusal, message: string, limit: AccountLimit | null = null) {
    super(message);
    this.refusal = refusal;
    this.limit = limit;
  }
}
export const is_used_up = (error: unknown): boolean =>
  error instanceof AgentAnswerRefused && error.refusal === 'usage_limit';
/**
 * The sentences of Claude Code 2.1.354 (texts in its program) and of Codex 0.180.0
 * (`codex-rs/protocol/src/error.rs`) about an account or a model that is used up.
 */
const USED_UP =
  /\bhit your (?:[\w.'’-]+ ){0,4}limit\b|(?<!not your )\busage limit|\bspend(?:ing)? (?:limit|cap)\b|\bout of (?:usage |extra )?(?:credits|usage)\b|\brequires usage credits\b|\bcredit balance (?:is )?too low\b|\bquota\b/i;
const SLOW_DOWN = /rate limit|limiting requests|too many requests|\b429\b/i;
export function used_up_from_words(words: string): AccountLimit | null {
  return USED_UP.test(words) ? { resets_at: null, this_model_only: false } : null;
}
/** For an agent that has no code of its own here, its words are the only evidence. */
export function refusal_from_words(words: string): AgentAnswerRefusal {
  if (USED_UP.test(words) || SLOW_DOWN.test(words)) return 'usage_limit';
  if (/not logged in|signed out|sign in|log in|unauthorized|\b401\b/i.test(words))
    return 'signed_out';
  return 'failed';
}

/** The name under which the program of the agent finds the pass, so no list of processes shows it. */
export const TOOLS_PASS = 'REGULAR_STAFF_MEMORY_PASS';
export async function ask_program(
  host: Pick<ExecutorDriverHost, 'one_shot_children' | 'environment' | 'executable'>,
  args: readonly string[],
  input: string,
  { folder, signal, tools }: Pick<AgentQuestion, 'folder' | 'signal' | 'tools'>,
): Promise<{ readonly code: number | null; readonly out: string; readonly err: string }> {
  signal.throwIfAborted();
  const child = host.one_shot_children.spawn(host.executable, args, {
    cwd: folder,
    env: { ...host.environment, ...(tools ? { [TOOLS_PASS]: tools.pass } : {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (out += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (err += text));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const stop = () => signal_child(child, 'SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  try {
    const { exited, closed } = child_lifetime(child);
    await exited;
    if (child.pid !== undefined) await closed;
  } finally {
    signal.removeEventListener('abort', stop);
  }
  signal.throwIfAborted();
  return { code: child.exitCode, out, err };
}
export function json_lines(text: string): Record<string, unknown>[] {
  return text.split('\n').flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return value !== null && typeof value === 'object' ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}
