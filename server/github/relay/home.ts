/** The home half: checks one request, adds the login and passes the bytes on as they come. */
import http from 'node:http';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { refused_push } from '../logic/git_refusal.ts';
import { judge, LOGIN_HOSTS, needed_body, push_header_length } from '../logic/request.ts';
import type { JudgedRequest } from '../logic/request.ts';
import { GITHUB_ANSWER_HEADER, to_header, travelling_headers } from './contracts.ts';
import type { RelayAnswer, RelayRequest } from './contracts.ts';

/** A larger API text cannot be checked, so it counts as an unclear change. */
const READABLE_BODY_BYTES = 4 * 1024 * 1024;

export type RelayDecision =
  | { readonly state: 'run'; readonly authorization: string | null }
  /** `status` is what a program expects: 401 for no login, 403 for a refusal. */
  | { readonly state: 'refused'; readonly status: number; readonly message: string };
export type RelayCheck = (
  request: RelayRequest,
  judged: JudgedRequest,
  body: Buffer | null,
) => Promise<RelayDecision>;
export interface HomeRelayOptions {
  readonly check: RelayCheck;
  /** GitHub said that the login no longer works. */
  login_refused?(request: RelayRequest): void;
  /** Where the thread that speaks with GitHub listens. Tests put a copy of GitHub there. */
  readonly outgoing: () => Promise<
    { readonly socketPath: string } | { readonly hostname: string; readonly port: number }
  >;
}

export class HomeGitHubRelay {
  private readonly options: HomeRelayOptions;
  private readonly agent = new http.Agent({ keepAlive: true });
  constructor(options: HomeRelayOptions) {
    this.options = options;
  }
  async serve(
    request: RelayRequest,
    source: Readable,
    response: ServerResponse,
    headers: OutgoingHttpHeaders = {},
  ): Promise<void> {
    if (!LOGIN_HOSTS.has(request.host)) throw new Error('This host takes no GitHub login.');
    const need = needed_body(request);
    const first =
      need === 'none' ? { bytes: null, whole: true } : await read_start(source, need === 'push');
    const judged = judge(request, first.whole ? first.bytes : null);
    const decision = await this.options.check(request, judged, first.bytes);
    if (decision.state === 'refused') {
      // An unread body would block the program that still sends it.
      source.resume();
      const push = judged.updates.length > 0;
      const content = push
        ? refused_push(judged.updates, decision.message)
        : Buffer.from(
            JSON.stringify({
              message: decision.message,
              errors: [{ message: decision.message }],
            }),
          );
      answer(response, headers, {
        status: push ? 200 : decision.status,
        headers: [
          'content-type',
          push ? 'application/x-git-receive-pack-result' : 'application/json',
          'content-length',
          String(content.length),
        ],
      });
      response.end(content);
      return;
    }
    const upstream = http.request({
      ...(await this.options.outgoing()),
      agent: this.agent,
      method: request.method,
      path: request.path,
      headers: [
        'Host',
        request.host,
        ...travelling_headers(request.headers, ['authorization', 'cookie']),
        ...(decision.authorization ? ['Authorization', decision.authorization] : []),
        ...(has_body(request) && !has_length(request) ? ['Transfer-Encoding', 'chunked'] : []),
      ],
    });
    const gone = () => upstream.destroy(new Error('The program went away.'));
    response.once('close', gone);
    const incoming = new Promise<IncomingMessage>((resolve, reject) => {
      upstream.once('response', resolve);
      upstream.once('error', reject);
    });
    incoming.catch(() => {});
    try {
      if (first.bytes) upstream.write(first.bytes);
      const sent = has_body(request)
        ? pipeline(source, upstream)
        : (upstream.end(), Promise.resolve());
      // GitHub can answer before the end of a body.
      sent.catch(() => {});
      const reply = await incoming;
      if (reply.statusCode === 401 && decision.authorization) this.options.login_refused?.(request);
      answer(response, headers, {
        status: reply.statusCode!,
        headers: travelling_headers(reply.rawHeaders),
      });
      await pipeline(reply, response);
    } finally {
      response.off('close', gone);
    }
  }
  close(): void {
    this.agent.destroy();
  }
}
function answer(response: ServerResponse, headers: OutgoingHttpHeaders, value: RelayAnswer): void {
  // The status of GitHub travels in a header, because a 503 here would mean a home that is away.
  response.writeHead(200, { ...headers, [GITHUB_ANSWER_HEADER]: to_header(value) });
  response.flushHeaders();
}
const has_body = ({ method }: RelayRequest): boolean => method !== 'GET' && method !== 'HEAD';
const has_length = ({ headers }: RelayRequest): boolean =>
  headers.some((name, index) => index % 2 === 0 && name.toLowerCase() === 'content-length');

/** Reads only what the check needs. The rest stays in `source`. */
async function read_start(
  source: Readable,
  push: boolean,
): Promise<{ bytes: Buffer; whole: boolean }> {
  let bytes: Buffer = Buffer.alloc(0);
  const iterator = source.iterator({ destroyOnReturn: false });
  for await (const chunk of iterator) {
    bytes = Buffer.concat([bytes, chunk as Buffer]);
    if (push && push_header_length(bytes) !== null) return { bytes, whole: true };
    if (bytes.length > READABLE_BODY_BYTES) return { bytes, whole: false };
  }
  return { bytes, whole: true };
}
