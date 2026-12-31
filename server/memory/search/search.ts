import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PlannerError } from '../../core/contracts.ts';
import { private_requests, read_body } from '../private_requests.ts';
import {
  SEARCH_SERVICES,
  type SearchAccess,
  type SearchKey,
  type SearchService,
} from '../contracts.ts';

interface ServiceRequests {
  readonly address: string;
  /** What GBrain gets as the address of the service, after the private address. */
  readonly base: string;
  /** The only requests that go out with the key of the person. */
  readonly searches: RegExp;
  readonly key_header: 'authorization' | 'x-goog-api-key';
  readonly smallest: { readonly path: string; readonly body: unknown };
}
const like_openai = (address: string, model: string, also = ''): ServiceRequests => ({
  address,
  base: '/v1',
  searches: new RegExp(`^/v1/(embeddings${also})$`),
  key_header: 'authorization',
  smallest: { path: '/v1/embeddings', body: { model, input: ['key'] } },
});
const REQUESTS: Readonly<Record<SearchService, ServiceRequests>> = {
  voyage: like_openai('https://api.voyageai.com', 'voyage-4', '|rerank|multimodalembeddings'),
  openai: like_openai('https://api.openai.com', 'text-embedding-3-large'),
  google: {
    address: 'https://generativelanguage.googleapis.com',
    base: '',
    searches: /^\/v1beta\/models\/[\w.-]+:(embedContent|batchEmbedContents)$/,
    key_header: 'x-goog-api-key',
    smallest: {
      path: '/v1beta/models/gemini-embedding-001:embedContent',
      body: { content: { parts: [{ text: 'key' }] } },
    },
  },
  openrouter: like_openai('https://openrouter.ai/api', 'openai/text-embedding-3-small'),
};
const CHECK_LIMIT_SECONDS = 20;

/** Google answers 400 for a wrong key. OpenAI answers 429 for an account without credit. */
function refusal(status: number, body: string): 'key' | 'credit' | null {
  if (status === 402 || (status === 429 && /insufficient_quota|credit_balance/.test(body)))
    return 'credit';
  if (status === 401 || status === 403 || (status === 400 && body.includes('API_KEY_INVALID')))
    return 'key';
  return null;
}
const key_value = (service: SearchService, key: string) =>
  REQUESTS[service].key_header === 'authorization' ? `Bearer ${key}` : key;

/**
 * Holds the key of the search service. GBrain never gets it, because it also uses such a key for
 * paid questions. It searches at a private address here, and only a search goes on to the service.
 */
export class MemorySearch {
  readonly #address_of: (service: SearchService) => string;
  readonly #refused_changed: () => void;
  #open: { readonly settings: SearchKey; readonly pass: string } | null = null;
  #server: Server | null = null;
  #stopping = new AbortController();
  #refused = false;
  constructor(options: { refused_changed(): void; address_of?(service: SearchService): string }) {
    this.#refused_changed = () => options.refused_changed();
    this.#address_of = options.address_of ?? ((service) => REQUESTS[service].address);
  }
  /** The service refused the key at the last search. */
  get refused(): boolean {
    return this.#refused;
  }

  /** One very small search. It throws when the service does not take the key. */
  async check({ service, key }: SearchKey): Promise<void> {
    const name = SEARCH_SERVICES[service];
    const { path, body } = REQUESTS[service].smallest;
    let status: number;
    let text: string;
    try {
      const response = await this.#send({ service, key }, path, JSON.stringify(body), [
        AbortSignal.timeout(CHECK_LIMIT_SECONDS * 1000),
      ]);
      status = response.status;
      text = await response.text();
    } catch {
      status = 0;
      text = '';
    }
    const refused = refusal(status, text);
    if (refused !== null)
      throw new PlannerError(
        'search_key_refused',
        refused === 'key'
          ? `${name} did not accept this key.`
          : `${name} accepts this key, but the account has no credit.`,
      );
    // Too many requests is an answer to a good key.
    if (status !== 429 && (status < 200 || status > 299))
      throw new PlannerError('search_service_away', `${name} did not answer. Try again.`);
    this.#set_refused(false);
  }

  /** Opens the private address for GBrain. The same key always gives the same pass. */
  async start(settings: SearchKey): Promise<SearchAccess> {
    const pass = createHash('sha256').update(`${settings.service}:${settings.key}`).digest('hex');
    if (this.#open !== null && this.#open.pass !== pass) this.#set_refused(false);
    this.#open = { settings, pass };
    if (this.#server === null) {
      this.#stopping = new AbortController();
      const server = createServer(
        private_requests((request, response) => this.#pass_on(request, response)),
      );
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      this.#server = server;
    }
    const { port } = this.#server.address() as AddressInfo;
    const { service } = settings;
    return { service, key: pass, address: `http://127.0.0.1:${port}${REQUESTS[service].base}` };
  }
  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#open = null;
    this.#stopping.abort(new Error('The memory stops'));
    if (server === null) return;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }

  async #pass_on(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const refuse = (status: number, message: string) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message } }));
    };
    const open = this.#open;
    const path = request.url ?? '';
    if (open === null) return refuse(503, 'The memory stops');
    const { settings, pass } = open;
    const { key_header, searches } = REQUESTS[settings.service];
    if (request.headers[key_header] !== key_value(settings.service, pass))
      return refuse(403, 'This address is private');
    if (request.method !== 'POST' || !searches.test(path))
      return refuse(404, 'This address only searches');
    const gone = new AbortController();
    response.once('close', () => gone.abort());
    try {
      const answer = await this.#send(settings, path, await read_body(request), [
        gone.signal,
        this.#stopping.signal,
      ]);
      const body = Buffer.from(await answer.arrayBuffer());
      if (this.#open === open) {
        if (answer.ok) this.#set_refused(false);
        else if (refusal(answer.status, body.toString('utf8')) !== null) this.#set_refused(true);
      }
      const wait = answer.headers.get('retry-after');
      response.writeHead(answer.status, {
        'content-type': answer.headers.get('content-type') ?? 'application/json',
        ...(wait === null ? {} : { 'retry-after': wait }),
      });
      response.end(body);
    } catch {
      if (!response.destroyed) refuse(502, 'The search service did not answer');
    }
  }
  #send(
    { service, key }: SearchKey,
    path: string,
    body: string | Buffer<ArrayBuffer>,
    signals: AbortSignal[],
  ): Promise<Response> {
    return fetch(this.#address_of(service) + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [REQUESTS[service].key_header]: key_value(service, key),
      },
      body,
      // The key must not follow the service to another address.
      redirect: 'error',
      signal: AbortSignal.any(signals),
    });
  }
  #set_refused(refused: boolean): void {
    if (this.#refused === refused) return;
    this.#refused = refused;
    this.#refused_changed();
  }
}
