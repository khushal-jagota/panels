import type { IncomingMessage } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { newestName } from '../../shared/renamedHeaders.ts';

/** Give each header that came under an earlier name its newest one too, unless the sender did. */
export function read_earlier_headers(message: IncomingMessage): void {
  const { headers, rawHeaders: raw } = message;
  const sent = new Set(raw.filter((_, index) => index % 2 === 0).map((name) => name.toLowerCase()));
  for (let index = 0, end = raw.length; index < end; index += 2) {
    const name = newestName(raw[index]!.toLowerCase());
    if (name === null || sent.has(name)) continue;
    // A name that came twice stays twice, so the checks for one value still see it.
    raw.push(name, raw[index + 1]!);
    headers[name] ??= raw[index + 1]!;
  }
}
/** Install first. An upgrade skips the request hooks. */
export function install_earlier_headers(app: FastifyInstance): void {
  app.addHook('onRequest', async (request) => read_earlier_headers(request.raw));
  app.server.prependListener('upgrade', read_earlier_headers);
}
