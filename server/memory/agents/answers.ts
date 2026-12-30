import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  AgentAnswerRefused,
  type AgentAnswer,
  type AgentAnswerRefusal,
  type AgentQuestion,
} from '../../drivers/core/question.ts';
import { private_requests, read_body } from '../private_requests.ts';
import { answer_message, question_text, type ChatRequest } from './chat.ts';
import { answer_tools, type MemoryTools, type Picture, type ToolRequest } from './tools.ts';

/** GBrain gives its own Claude call this long too. */
const ANSWER_LIMIT_SECONDS = 600;

/** GBrain waits and tries again on 429, and stops on 401. Each other failure is a short one. */
const STATUS: Readonly<Record<AgentAnswerRefusal, { status: number; code: string }>> = {
  usage_limit: { status: 429, code: 'insufficient_quota' },
  signed_out: { status: 401, code: 'signed_out' },
  failed: { status: 502, code: 'agent_failed' },
};

/** The commands of GBrain, for an agent that works for the memory. */
const TOOLS = '/tools';

/**
 * The private address on this machine where GBrain asks the agent of the person, and where an
 * agent that works for the memory uses GBrain. Its key opens nothing else of Regular Staff.
 */
export class MemoryAnswers {
  readonly key = randomUUID();
  readonly #ask: (question: Omit<AgentQuestion, 'folder'>) => Promise<AgentAnswer>;
  readonly #tools: MemoryTools;
  readonly #sessions = new Map<string, MemoryTools>();
  session(use: MemoryTools['use'], allowed?: readonly string[], pictures?: readonly Picture[]) {
    const pass = randomUUID();
    const viewed = new Set<number>();
    this.#sessions.set(pass, {
      ...this.#tools,
      ...(pictures?.length && {
        picture: (number: number) => {
          const picture = pictures[number - 1];
          if (picture) viewed.add(number);
          return picture;
        },
      }),
      use,
      commands: async () => {
        const all = await this.#tools.commands();
        return allowed ? all.filter(({ name }) => allowed.includes(name)) : all;
      },
    });
    return {
      pass,
      viewed: () => viewed.size === pictures?.length,
      close: () => this.#sessions.delete(pass),
    };
  }
  readonly #stopping = new AbortController();
  readonly #server: Server;
  #port = 0;
  constructor(
    ask: (question: Omit<AgentQuestion, 'folder'>) => Promise<AgentAnswer>,
    tools: MemoryTools,
  ) {
    this.#ask = ask;
    this.#tools = tools;
    this.#server = createServer(
      private_requests((request, response) => this.#answer(request, response)),
    );
  }
  get address(): string {
    return `http://127.0.0.1:${this.#port}/v1`;
  }
  get tools_address(): string {
    return `http://127.0.0.1:${this.#port}${TOOLS}`;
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
    if (request.url === TOOLS) {
      const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
      const tools = token && this.#sessions.get(token);
      if (!tools) return refuse(403, 'forbidden', 'This address is private');
      const answer =
        request.method === 'POST'
          ? await answer_tools(tools, (await read_json(request)) as ToolRequest)
          : null;
      if (answer !== null) return send(200, answer);
      return void response.writeHead(request.method === 'POST' ? 202 : 405).end();
    }
    if (!this.#has_key(request)) return refuse(403, 'forbidden', 'This address is private');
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
  #has_key(request: IncomingMessage): boolean {
    const given = Buffer.from(request.headers.authorization ?? '');
    const wanted = Buffer.from(`Bearer ${this.key}`);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }
}
async function read_json(request: IncomingMessage): Promise<unknown> {
  return JSON.parse((await read_body(request)).toString('utf8') || '{}');
}
