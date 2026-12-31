/** The half with the login: checks one request, adds the login and passes the bytes as they come. */
import { bothNames } from '../../shared/renamedHeaders.ts';
import http from 'node:http';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { refused_push } from '../logic/git_refusal.ts';
import { ADDRESS_REFUSED, plain_path } from '../logic/address.ts';
import {
  judge,
  judged_text,
  LOGIN_HOSTS,
  needed_body,
  push_header_length,
} from '../logic/request.ts';
import type { JudgedRequest, RefUpdate } from '../logic/request.ts';
import { GITHUB_ANSWER_HEADER, to_header, travelling_headers } from './contracts.ts';
import type { RelayAnswer, RelayRequest } from './contracts.ts';

/** A larger API text cannot be checked, so it counts as an unclear change. */
const READABLE_BODY_BYTES = 4 * 1024 * 1024;

/** `status` is what a program expects: 401 for no login, 403 for a refusal. */
export interface Refusal {
  readonly status: number;
  readonly message: string;
}
/** The answer of GitHub, before the program gets any of it. */
export interface HeldAnswer {
  readonly status: number;
  pass_on(): Promise<void>;
}
export type SendWithLogin = (authorization: string | null) => Promise<HeldAnswer>;
/**
 * `request` has the plain address, and `body` is the text that goes out. Sends the request at most
 * one time. A refusal goes to the program in place of the answer.
 */
export type RelayHandler = (
  request: RelayRequest,
  judged: JudgedRequest,
  body: Buffer | null,
  send: SendWithLogin,
) => Promise<Refusal | null>;
/** Where the answer goes: over HTTP to another computer, or straight to the program on this one. */
export interface RelayOutput {
  /** Ends when the program went away. */
  readonly signal: AbortSignal;
  reply(answer: RelayAnswer, body: Readable): Promise<void>;
}
export interface HomeRelayOptions {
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
    came: RelayRequest,
    source: Readable,
    output: RelayOutput,
    handle: RelayHandler,
  ): Promise<void> {
    if (!LOGIN_HOSTS.has(came.host)) throw new Error('This host takes no GitHub login.');
    const path = plain_path(came.host, came.path);
    const need = path === null ? 'none' : needed_body({ ...came, path });
    if (path === null || (need !== 'none' && !is_plain_text(came.headers))) {
      source.resume();
      const message = path === null ? ADDRESS_REFUSED : ENCODING_REFUSED;
      return await refuse(came, output, [], { status: 400, message: `Regular Staff: ${message}` });
    }
    const request = { ...came, path };
    const first =
      need === 'none' ? { bytes: null, whole: true } : await read_start(source, need === 'push');
    const judged = judge(request, first.whole ? first.bytes : null);
    const text = first.whole && first.bytes ? judged_text(request, judged, first.bytes) : null;
    const start = text ?? first.bytes;
    let held: IncomingMessage | null = null;
    const send: SendWithLogin = async (authorization) => {
      const upstream = http.request({
        ...(await this.options.outgoing()),
        agent: this.agent,
        method: request.method,
        path: request.path,
        signal: output.signal,
        headers: [
          'Host',
          request.host,
          ...travelling_headers(request.headers, [
            'authorization',
            'cookie',
            ...(text || !has_body(request) ? ['content-length', 'content-type'] : []),
          ]),
          ...(authorization ? ['Authorization', authorization] : []),
          ...(text
            ? [
                'Content-Type',
                'application/json; charset=utf-8',
                'Content-Length',
                `${text.length}`,
              ]
            : has_body(request) && !has_length(request)
              ? ['Transfer-Encoding', 'chunked']
              : []),
        ],
      });
      const incoming = new Promise<IncomingMessage>((resolve, reject) => {
        upstream.once('response', resolve);
        upstream.once('error', reject);
      });
      if (start) upstream.write(start);
      if (text) upstream.end();
      else if (has_body(request))
        // GitHub can answer before the end of a body.
        pipeline(source, upstream).catch(() => {});
      else upstream.end();
      const reply = (held = await incoming);
      const status = reply.statusCode!;
      return {
        status,
        pass_on: async () =>
          await output.reply({ status, headers: travelling_headers(reply.rawHeaders) }, reply),
      };
    };
    const refusal = await handle(request, judged, start, send);
    if (refusal === null) return;
    // An unread body would block the program that still sends it, or the connection to GitHub.
    (held ?? source).resume();
    await refuse(request, output, judged.updates, refusal);
  }
  close(): void {
    this.agent.destroy();
  }
}
/** Says no in the form that the program shows to its agent. */
async function refuse(
  { host }: RelayRequest,
  output: RelayOutput,
  updates: readonly RefUpdate[],
  { status, message }: Refusal,
): Promise<void> {
  const push = updates.length > 0;
  const git = host === 'github.com' || host === 'gist.github.com';
  const content = push
    ? refused_push(updates, message)
    : Buffer.from(git ? message : JSON.stringify({ message, errors: [{ message }] }));
  await output.reply(
    {
      // Git asks for a password after a 401, and shows the words of any other refusal.
      status: push ? 200 : git && status === 401 ? 403 : status,
      headers: [
        'content-type',
        push ? 'application/x-git-receive-pack-result' : git ? 'text/plain' : 'application/json',
        'content-length',
        String(content.length),
      ],
    },
    Readable.from([content]),
  );
}
export function reply_over_http(
  response: ServerResponse,
  headers: OutgoingHttpHeaders = {},
): RelayOutput {
  const gone = new AbortController();
  response.once('close', () => {
    if (!response.writableFinished) gone.abort(new Error('The program went away.'));
  });
  return {
    signal: gone.signal,
    async reply(answer, body) {
      // The status of GitHub travels in a header, because a 503 here would mean a home that is away.
      response.writeHead(200, {
        ...headers,
        ...bothNames({ [GITHUB_ANSWER_HEADER]: to_header(answer) }),
      });
      response.flushHeaders();
      await pipeline(body, response);
    },
  };
}
const ENCODING_REFUSED =
  'This text is compressed or not UTF-8, so nobody can check it and nothing was sent. Send plain UTF-8.';
/** GitHub must read the same text that the check reads. */
const is_plain_text = (headers: readonly string[]): boolean =>
  headers.every((value, index) => {
    const name = index % 2 === 0 ? null : headers[index - 1]!.toLowerCase();
    if (name === 'content-encoding') return /^\s*(?:identity)?\s*$/i.test(value);
    if (name !== 'content-type') return true;
    const charset = /charset\s*=\s*"?([^\s;"]*)/i.exec(value)?.[1];
    return charset === undefined || /^utf-?8$/i.test(charset);
  });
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
