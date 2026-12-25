import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { PlannerError } from '../../core/contracts.ts';
import { RETURN_WAIT_MS } from './configuration.ts';

/**
 * Takes the answer by itself when the browser of the person runs on the home. In all other cases,
 * and when another program has the port, the person pastes the address.
 */
export class ReturnPage {
  private readonly returns_to: string;
  private readonly finish: (return_address: string) => Promise<unknown>;
  private server: Server | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  constructor(returns_to: string, finish: (return_address: string) => Promise<unknown>) {
    this.returns_to = returns_to;
    this.finish = finish;
  }
  open(): void {
    this.close();
    const { hostname, port, pathname, origin } = new URL(this.returns_to);
    const server = createServer(async (request, response) => {
      const address = new URL(request.url ?? '/', origin);
      if (address.pathname !== pathname) return response.writeHead(404).end();
      let words = 'You are signed in. You can close this page.';
      try {
        await this.finish(address.href);
      } catch (error) {
        words =
          error instanceof PlannerError ? error.message : 'The sign-in failed. Start it again.';
      }
      response
        .writeHead(200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
        .end(words);
    });
    server.on('error', () => {});
    server.listen(Number(port), hostname);
    this.server = server;
    this.expiry = setTimeout(() => this.close(), RETURN_WAIT_MS);
    this.expiry.unref();
  }
  close(): void {
    clearTimeout(this.expiry);
    this.server?.close();
    this.server = undefined;
  }
}
