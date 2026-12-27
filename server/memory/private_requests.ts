/** What each private address of the memory on this machine does with a request. */
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';

/** More than any page, picture or list of searches of GBrain. */
const BODY_LIMIT_BYTES = 64 * 1024 * 1024;

/** Gives each request its own answer. */
export const private_requests =
  (
    answer: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
  ): RequestListener =>
  (request, response) => {
    answer(request, response).catch((error: unknown) => {
      if (response.destroyed) return;
      console.error('The memory could not answer a request', error);
      if (response.headersSent) response.destroy();
      else response.writeHead(500, { connection: 'close' }).end();
    });
  };
export async function read_body(request: IncomingMessage): Promise<Buffer<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT_BYTES) throw new Error('The request is too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}
