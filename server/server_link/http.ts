import { bothNames } from '../shared/renamedHeaders.ts';
import type { Duplex } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ServerLocation } from './contracts.ts';
import {
  MOVE_NUMBER_HEADER,
  SERVER_ID_HEADER,
  SERVER_LOCATION_HEADER,
  SERVER_LOCATION_PATH,
} from './contracts.ts';
import { NOT_TAKEN } from '../core/http/not_taken.ts';
import { moved_page } from './moved_page.ts';

function location_headers(location: ServerLocation): Record<string, string> {
  return bothNames({
    [SERVER_LOCATION_HEADER]: Buffer.from(JSON.stringify(location)).toString('base64url'),
  });
}
/** The same headers as raw lines, for an answer that Node does not write. */
export function location_lines(location: ServerLocation): string[] {
  return Object.entries(location_headers(location)).map(([name, value]) => `${name}: ${value}`);
}
/** A person opened the address, or a link to it. A page's own requests do not ask for HTML. */
function opens_a_page(request: FastifyRequest): boolean {
  return (
    (request.method === 'GET' || request.method === 'HEAD') &&
    !new URL(request.url, 'http://server').pathname.startsWith('/api/') &&
    (request.headers.accept ?? '').includes('text/html')
  );
}
/** A raw upgrade skips the request hook, so a moved server answers it here with the same 503. */
export function refuse_moved_upgrade(location: ServerLocation, socket: Duplex): void {
  const body = JSON.stringify(location);
  socket.end(
    'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nCache-Control: no-store\r\n' +
      `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n` +
      `${location_lines(location).join('\r\n')}\r\n\r\n${body}`,
  );
}

export function install_server_link(app: FastifyInstance, read: () => ServerLocation): void {
  app.addHook('onRequest', async (request, reply) => {
    const location = read();
    reply.headers(location_headers(location));
    if (location.state === 'moved') {
      reply.header('cache-control', 'no-store').headers(NOT_TAKEN).code(503);
      if (opens_a_page(request))
        return reply.type('text/html; charset=utf-8').send(moved_page(location.server_url!));
      return reply.send(location);
    }
    if (!new URL(request.url, 'http://server').pathname.startsWith('/api/executor/')) return;
    const identity = request.headers[SERVER_ID_HEADER];
    const number = request.headers[MOVE_NUMBER_HEADER];
    // Adjacent older peers send neither header; new peers always send both.
    if (identity === undefined && number === undefined) return;
    if (identity !== location.server_id || number !== String(location.move_number))
      return reply
        .header('cache-control', 'no-store')
        .headers(NOT_TAKEN)
        .code(409)
        .send({
          error: {
            code: 'server_authority',
            message: 'This is not the current server.',
            detail: {},
          },
        });
  });
  app.get(SERVER_LOCATION_PATH, async () => read());
}
