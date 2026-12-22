import { createServer } from 'node:net';

/** Binds and frees the loopback port. It rejects when another process holds the port. */
export async function probe_loopback_port(port: number): Promise<void> {
  const server = createServer();
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, done);
  });
  await new Promise<void>((done) => server.close(() => done()));
}
