import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  AgentAnswerRefused,
  type AgentAnswer,
  type AgentAnswerRefusal,
  type AgentQuestion,
} from '../../drivers/core/question.ts';
import type { MemoryCommandAnswer, MemoryCommandDescription } from '../contracts.ts';
import { answer_message, question_text, type ChatRequest } from './chat.ts';

/** GBrain gives its own Claude call this long too. */
const ANSWER_LIMIT_SECONDS = 600;

/** GBrain waits and tries again on 429, and stops on 401. Each other failure is a short one. */
const STATUS: Readonly<Record<AgentAnswerRefusal, { status: number; code: string }>> = {
  usage_limit: { status: 429, code: 'insufficient_quota' },
  signed_out: { status: 401, code: 'signed_out' },
  failed: { status: 502, code: 'agent_failed' },
};

/** The commands of GBrain, for an agent that works for the memory. */
export interface MemoryTools {
  commands(): Promise<readonly MemoryCommandDescription[]>;
  use(name: string, input: unknown): Promise<MemoryCommandAnswer>;
}
/** The command of `panels memory` asks here too. */
const COMMANDS = '/api/memory/commands';

/**
 * The private address on this machine where GBrain asks the agent of the person, and where an
 * agent that works for the memory uses GBrain. Its key opens nothing else of Panels.
 */
export class MemoryAnswers {
  readonly key = randomUUID();
  readonly #ask: (question: Omit<AgentQuestion, 'folder'>) => Promise<AgentAnswer>;
  readonly #tools: MemoryTools;
  readonly #stopping = new AbortController();
  readonly #server: Server;
  #port = 0;
  constructor(
    ask: (question: Omit<AgentQuestion, 'folder'>) => Promise<AgentAnswer>,
    tools: MemoryTools,
  ) {
    this.#ask = ask;
    this.#tools = tools;
    this.#server = createServer((request, response) => {
      void this.#answer(request, response);
    });
  }
  get origin(): string {
    return `http://127.0.0.1:${this.#port}`;
  }
  get address(): string {
    return `${this.origin}/v1`;
  }
  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(0, '127.0.0.1', resolve);
    });
    const address = this.#server.address();
    if (address !== null && typeof address === 'object') this.#port = address.port;
  }
  async stop(): Promise<void> {
    this.#stopping.abort(new Error('The memory stops'));
    this.#server.closeAllConnections();
    if (this.#server.listening) await new Promise((resolve) => this.#server.close(resolve));
  }
  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const refuse = (status: number, code: string, message: string) =>
      send(status, { error: { message, type: code, code } });
    if (!this.#has_key(request)) return refuse(403, 'forbidden', 'This address is private');
    if (request.url?.startsWith(COMMANDS)) return this.#use(request, send);
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions')
      return refuse(404, 'not_found', 'This address answers chat completions only');
    const gone = new AbortController();
    response.once('close', () => gone.abort(new Error('GBrain does not wait for this answer')));
    try {
      const chat = (await read_json(request)) as ChatRequest;
      const answer = await this.#ask({
        model: chat.model,
        text: question_text(chat),
        signal: AbortSignal.any([
          this.#stopping.signal,
          gone.signal,
          AbortSignal.timeout(ANSWER_LIMIT_SECONDS * 1000),
        ]),
      });
      const id = `memory-${randomUUID()}`;
      send(200, {
        id,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: chat.model,
        choices: [{ index: 0, ...answer_message(answer.text, id, Boolean(chat.tools?.length)) }],
        usage: {
          prompt_tokens: answer.input_tokens,
          completion_tokens: answer.output_tokens,
          total_tokens: answer.input_tokens + answer.output_tokens,
        },
      });
    } catch (error) {
      if (response.destroyed) return;
      const { status, code } =
        STATUS[error instanceof AgentAnswerRefused ? error.refusal : 'failed'];
      refuse(status, code, error instanceof Error ? error.message : String(error));
    }
  }
  async #use(
    request: IncomingMessage,
    send: (status: number, body: unknown) => void,
  ): Promise<void> {
    try {
      const name = decodeURIComponent(request.url!.slice(COMMANDS.length + 1));
      send(
        200,
        name
          ? await this.#tools.use(name, await read_json(request))
          : { commands: await this.#tools.commands() },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      send(502, { error: { code: 'memory_failed', message, detail: {} } });
    }
  }
  #has_key(request: IncomingMessage): boolean {
    const given = Buffer.from(request.headers.authorization ?? '');
    const wanted = Buffer.from(`Bearer ${this.key}`);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }
}
async function read_json(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
