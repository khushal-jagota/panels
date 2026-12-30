import { is_body_read } from './body_reads.ts';
import type { WriteAdmission } from '../../environments/write_admission.ts';
import { Transform } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.ts';
import { PlannerError } from '../contracts.ts';
import { MAX_CONVERSATION_SEND_REQUEST_BYTES } from '../config.ts';
import {
  CLIENT_COMPATIBILITY,
  supported_ios_build,
  supported_desktop_bridge,
} from '../../client_versions/policy.ts';
import { parse_client_identity } from '../../client_versions/identity.ts';
import { client_removed, remember_client_version } from '../../client_versions/data.ts';
import { DEVICE_REMOVED_CODE } from '../../client_versions/contracts.ts';
import type { ClientIdentity } from '../../client_versions/contracts.ts';
import type { Database } from '../database/contracts.ts';
import type { Clock } from '../clock.ts';
import { TRUSTED_INGRESS_CONFIGURED } from '../authority/identity.ts';
import { NOT_TAKEN } from './not_taken.ts';
import { http_route_label, type HttpRequestScope } from './lifetime.ts';
import { machine_code_connection } from './machine_code_connection.ts';
import { ClientLiveStreams, count_live_stream } from './live_streams/index.ts';
import { track_stream_close, type StreamCloseSink } from './live_streams/records.ts';
import { SERVER_LOCATION_PATH } from '../../server_link/contracts.ts';
import { gzip_response } from './gzip.ts';
import { pages_as_links } from '../../ios_compatibility/shown_pages.ts';
import { named_work, request_work_name } from '../slow_tasks.ts';
const SEND_PATHS = [
  /^\/api\/conversation\/conversations\/[^/]+\/send$/,
  /^\/api\/conversation\/conversations\/[^/]+\/user-input-answers$/,
  /^\/api\/tickets\/[^/]+\/conversation\/send$/,
  /^\/api\/managers\/[^/]+\/conversation\/send$/,
  /^\/api\/messages\/send$/,
];
/** The desktop app serves its screens from this origin. Change it here only. */
export const DESKTOP_APP_ORIGIN = 'panels://app';
const securityHeaders = new Set(['tailscale-user-login', 'origin']);
/** Tailscale Serve sets `X-Forwarded-For` on each request that it passes on, over any value of the
 * sender. A program on the home's own machine sends none of these. */
export const FORWARDED_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'forwarded'];
const safe = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);
/** Every header as the client sent it, so a duplicated security header stays visible. */
export function raw_header_map(message: IncomingMessage): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (let i = 0; i < message.rawHeaders.length; i += 2) {
    const key = message.rawHeaders[i]!.toLowerCase();
    result.set(key, [...(result.get(key) ?? []), message.rawHeaders[i + 1]!.trim()]);
  }
  return result;
}
const rawHeaders = (request: FastifyRequest) => raw_header_map(request.raw);
/** Return each refusal from its hook. Fastify then waits until the answer is out, and runs nothing
 * more. After a plain `send`, the next hooks can still run and change the answer. */
function reject(reply: FastifyReply, message: string): FastifyReply {
  return reply.code(403).send({ error: { code: 'agent_forbidden', message, detail: {} } });
}
/** The name in a `Host`, without its port, letter case or final full stop. */
function host_name(host: string): string | null {
  const url = `http://${host}`;
  return URL.canParse(url) ? new URL(url).hostname.replace(/\.$/, '') : null;
}
/** Regular Staff answers only to its own names. An IP address and `localhost` need no setup. */
function is_own_name(config: Config, name: string | null): boolean {
  if (config.answers_to_any_name) return true;
  if (name === null) return false;
  if (name === 'localhost' || isIP(name.replace(/^\[|\]$/g, ''))) return true;
  const own = config.trusted_ingress_provider
    ? new URL(config.trusted_ingress_canonical_origin!).host
    : config.home_name;
  return own !== null && name === host_name(own);
}
/**
 * HTTP and raw WebSocket upgrades share this gate. Every request must use one of the home's own
 * names. On every home, a write or an upgrade from a web page must come from the server's own
 * address or the desktop app. A request with no Origin is normally not a web page, so it passes
 * unless its browser marks it as sent from another address. The Tailscale login applies only where
 * trusted ingress is configured.
 */
export function trusted_ingress_login(
  config: Config,
  raw: ReadonlyMap<string, readonly string[]>,
  method: string,
): string | null {
  const refuse = (message: string): never => {
    throw new PlannerError('agent_forbidden', message);
  };
  if ([...securityHeaders].some((name) => (raw.get(name)?.length ?? 0) > 1))
    refuse('duplicate security header is not allowed');
  const host = raw.get('host')?.[0] ?? '';
  const name = host_name(host);
  if (!is_own_name(config, name)) {
    if (name === null) refuse('This request does not give a name that the home can read.');
    refuse(
      `This home does not answer to the name ${name}. ` +
        (config.trusted_ingress_provider
          ? 'Use its Tailscale address. If that changed, set trusted_ingress_canonical_origin'
          : `To allow it, set home_name to ${name}`) +
        ' in the config.yaml of the home, then restart the home.',
    );
  }
  const origin = raw.get('origin')?.[0]?.trim();
  // A home without trusted ingress has no configured address, so the page must match the Host.
  const own_origins = config.trusted_ingress_provider
    ? [config.trusted_ingress_canonical_origin]
    : [`http://${host}`, `https://${host}`];
  const own_page =
    (origin === undefined || own_origins.includes(origin)) &&
    !['cross-site', 'same-site'].includes(raw.get('sec-fetch-site')?.[0] ?? '');
  if (!safe.has(method) && !own_page && origin !== DESKTOP_APP_ORIGIN)
    refuse('request origin is not allowed');
  if (!config.trusted_ingress_provider) return null;
  const login = raw.get('tailscale-user-login')?.[0]?.trim();
  if (login !== undefined && login !== config.trusted_ingress_allowed_login)
    refuse('Tailscale user is not allowed');
  if (login === undefined && FORWARDED_HEADERS.some((name) => raw.has(name)))
    refuse('Tailscale did not say who sent this request, so the home does not answer it.');
  return login ?? null;
}
export function installMiddleware(
  app: FastifyInstance,
  config: Config,
  write_admission?: WriteAdmission,
  lifetime?: HttpRequestScope,
  client_versions?: { database: Database; clock: Clock },
  stream_close_sink?: StreamCloseSink,
): void {
  app.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    if (
      !write_admission ||
      !methods.includes('POST') ||
      !SEND_PATHS.some((pattern) => pattern.test(route.url))
    )
      return;
    const handler = route.handler;
    route.handler = function (request, reply) {
      return write_admission.lease('send', (admitted) => {
        if (!admitted) {
          return reply
            .code(503)
            .headers(NOT_TAKEN)
            .send({
              error: {
                code: 'update_in_progress',
                message: 'User update in progress.',
                detail: {},
              },
            });
        }
        return handler.call(this, request, reply);
      });
    };
  });
  const identities = new WeakMap<FastifyRequest, ClientIdentity>();
  const live_streams = new ClientLiveStreams();
  app.decorateRequest('count_live_stream', null);
  // The routes that destroy their streams register their own preClose hooks after this one.
  let shutting_down = false;
  app.addHook('preClose', async () => {
    shutting_down = true;
  });
  app.addHook('onRequest', async (request, reply) => {
    const operation = async () => {
      const path = new URL(request.url, 'http://localhost').pathname;
      const machine_link = machine_code_connection(request.raw.socket) !== null;
      if (machine_link) {
        // The machine credential, checked by the executor routes, says which machine this is.
        // The matched route decides, because the router does not resolve `..` in a raw path.
        const route = request.routeOptions.url;
        if (
          route === undefined ||
          !(route.startsWith('/api/executor/') || route === SERVER_LOCATION_PATH)
        )
          return reject(reply, 'a machine link serves executor routes only');
        if (request.headers['tailscale-user-login'] !== undefined)
          return reject(reply, 'a machine link does not accept a Tailscale login');
      }
      // Raw headers also reach the streams that hijack or flush their own headers.
      if (request.headers.origin === DESKTOP_APP_ORIGIN) {
        reply.raw.setHeader('access-control-allow-origin', DESKTOP_APP_ORIGIN);
        const preflight = request.headers['access-control-request-method'];
        if (request.method === 'OPTIONS' && preflight !== undefined) {
          reply.raw.setHeader('access-control-allow-methods', preflight);
          const headers = request.headers['access-control-request-headers'];
          if (headers !== undefined) reply.raw.setHeader('access-control-allow-headers', headers);
          reply.raw.setHeader('access-control-max-age', '600');
          return reply.code(204).send();
        }
      }
      Object.assign(request, { [TRUSTED_INGRESS_CONFIGURED]: !!config.trusted_ingress_provider });
      const raw = rawHeaders(request);
      let login: string | null = null;
      try {
        if (!machine_link) login = trusted_ingress_login(config, raw, request.method);
      } catch (error) {
        if (!(error instanceof PlannerError)) throw error;
        return reject(reply, error.message);
      }
      let client: ClientIdentity | null;
      try {
        client = parse_client_identity(raw.get('x-panels-client'));
      } catch (error) {
        return reply
          .code(400)
          .send({ error: { code: 'validation', message: (error as Error).message, detail: {} } });
      }
      // A removed app erases itself on this answer. Its id grants nothing, so this is no lock.
      if (client && client_versions?.database.read((sql) => client_removed(sql, client!))) {
        // A page cannot clear the browser's own copies of files, so the browser gets the order.
        if (client.kind === 'browser') reply.header('clear-site-data', '"cache"');
        return reply.code(410).send({
          error: {
            code: DEVICE_REMOVED_CODE,
            message: 'This device was removed from your Regular Staff.',
            detail: {},
          },
        });
      }
      // The owner uses the web, desktop and iOS apps. The CLI on the owner's device is an
      // external sender. The client header can only withhold owner authority, never grant it.
      if (login !== null)
        Object.assign(request, { authenticatedOwner: client?.kind !== 'cli', trustedLogin: login });
      if (client) identities.set(request, client);
      const identified = client;
      let counted = false;
      request.count_live_stream = () => {
        if (counted || reply.raw.destroyed || reply.raw.writableEnded) return;
        counted = true;
        const route = request.routeOptions.url!;
        track_stream_close(reply, {
          client: identified,
          route,
          sink: stream_close_sink,
          shutting_down: () => shutting_down,
        });
        if (!identified) return;
        const close = live_streams.open(identified, route);
        reply.raw.once('finish', close);
        reply.raw.once('close', close);
      };
      // The old shell follows the accepted update through the new home's bridge floor.
      // These routes keep the update contract and the same authority checks.
      const desktop_recovery =
        ((path === '/api/meta' || path === '/api/updates') &&
          ['GET', 'HEAD'].includes(request.method)) ||
        (request.method === 'POST' &&
          /^\/api\/updates\/attempts\/[^/]+\/machines\/[^/]+\/retry$/.test(path));
      if (
        client?.kind === 'desktop' &&
        path.startsWith('/api/') &&
        !desktop_recovery &&
        request.method !== 'OPTIONS' &&
        !supported_desktop_bridge(client)
      ) {
        return reply
          .code(426)
          .header('cache-control', 'no-store')
          .send({
            error: {
              code: 'desktop_update_required',
              message:
                'Update the Regular Staff desktop app: quit it with Cmd+Q, then open it again.',
              details: CLIENT_COMPATIBILITY.desktop_shell,
            },
          });
      }
      if (
        !['GET', 'HEAD', 'OPTIONS'].includes(request.method) &&
        !is_body_read(request.method, path)
      ) {
        const sha = request.headers['x-panels-app-sha'];
        if (sha !== undefined && sha !== config.app_sha) {
          return reply
            .code(409)
            .headers(NOT_TAKEN)
            .send({
              error: {
                code: 'screens_outdated',
                message: 'Refresh page before making changes.',
                detail: {},
              },
            });
        }
        if (
          write_admission &&
          !path.startsWith('/api/updates') &&
          !path.startsWith('/api/executor/')
        ) {
          // A send needs open sends. Any other write needs open writes.
          const lease = write_admission.lease(
            SEND_PATHS.some((pattern) => pattern.test(path)) ? 'send' : 'write',
          );
          if (!lease.admitted) {
            lease.release();
            return reply
              .code(503)
              .headers(NOT_TAKEN)
              .send({
                error: {
                  code: 'update_in_progress',
                  message: write_admission.refusal().message,
                  detail: {},
                },
              });
          }
          let released = false;
          const release = (): void => {
            if (!released) {
              released = true;
              lease.release();
            }
          };
          // Headers end the admission lease, not the response body.
          (
            request as FastifyRequest & {
              releaseWorkspace?: () => void;
            }
          ).releaseWorkspace = release;
          request.raw.once('aborted', release);
          reply.raw.once('close', release);
        }
      }
      const builds = raw.get('x-panels-ios-build');
      if (
        (builds &&
          (builds.length !== 1 ||
            builds[0]!.length > 10 ||
            !/^\d+$/.test(builds[0]!) ||
            !supported_ios_build(Number(builds[0])))) ||
        (client?.kind === 'ios' && !supported_ios_build(client.build))
      ) {
        return reply
          .code(426)
          .header('cache-control', 'no-store')
          .send({
            error: {
              code: 'ios_update_required',
              message: 'Update Regular Staff from TestFlight',
              details: { minimum_build: CLIENT_COMPATIBILITY.ios.minimum_build },
            },
          });
      }
      if (request.method === 'POST' && SEND_PATHS.some((pattern) => pattern.test(path))) {
        const length = request.headers['content-length'];
        if (typeof length === 'string' && Number(length) > MAX_CONVERSATION_SEND_REQUEST_BYTES)
          return reply.code(413).send({ detail: 'a conversation send request is too large' });
      }
    };
    if (!lifetime) return operation();
    const name = http_route_label(request);
    return request.request_lifetime === lifetime
      ? lifetime.track(name, 'request middleware', operation)
      : lifetime.run(name, 'request middleware', operation);
  });
  app.addHook('preParsing', async (request, _reply, payload) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (request.method !== 'POST' || !SEND_PATHS.some((pattern) => pattern.test(path)))
      return payload;
    let size = 0;
    const limited = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > MAX_CONVERSATION_SEND_REQUEST_BYTES) {
          const error = Object.assign(new Error('a conversation send request is too large'), {
            code: 'PANELS_SEND_TOO_LARGE',
          });
          done(error);
        } else done(null, chunk);
      },
    });
    payload.on('error', (error) => limited.destroy(error));
    return payload.pipe(limited);
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/event-stream'))
      count_live_stream(reply);
    const client = identities.get(request);
    identities.delete(request);
    if (client && client_versions && reply.statusCode !== 401 && reply.statusCode !== 403)
      remember_client_version(client_versions.database, client, client_versions.clock.nowUnix());
    (
      request as FastifyRequest & {
        releaseWorkspace?: () => void;
      }
    ).releaseWorkspace?.();
    if (String(reply.getHeader('content-type') ?? '').startsWith('application/json')) {
      reply.header('content-type', 'application/json');
      if (client?.kind === 'ios' && (typeof payload === 'string' || Buffer.isBuffer(payload)))
        payload = pages_as_links(client, String(payload));
    }
    if (reply.statusCode === 307 || reply.statusCode === 304) reply.removeHeader('content-type');
    return named_work(
      () => request_work_name(request),
      () => gzip_response(request, reply, payload, lifetime),
    );
  });
}
