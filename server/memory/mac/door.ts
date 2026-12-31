/**
 * The address where GBrain reads the messages and contacts of a Mac. It is open only during a
 * reading. The port and the key stay the same, so the sources of GBrain and their pages stay too.
 */
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { MacAddress, MacRead, MacSource } from '../contracts.ts';
import { lasting_port } from '../command.ts';
import type { MemoryFolder } from '../folder.ts';

export class MacDoor {
  readonly #folder: MemoryFolder;
  readonly #open = new Set<http.Server>();
  constructor(folder: MemoryFolder) {
    this.#folder = folder;
  }
  async open<T>(
    source: MacSource,
    read: MacRead,
    work: (address: MacAddress) => Promise<T>,
  ): Promise<T> {
    const key =
      this.#folder.read_state()?.mac_key ??
      this.#folder.change_state({ mac_key: randomBytes(32).toString('hex') }).mac_key!;
    const door = http.createServer((request, response) => {
      const url = URL.parse(request.url!, 'http://mac');
      if (request.headers.authorization !== `Bearer ${key}` || request.method !== 'GET' || !url)
        return void response.writeHead(401).end();
      read(url.pathname, Object.fromEntries(url.searchParams)).then(
        ({ status, data }) => {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify(data));
        },
        // GBrain then ends its reading. An error of one chat only makes it go on with the next one.
        () => response.destroy(),
      );
    });
    this.#open.add(door);
    try {
      const saved = this.#folder.read_state()?.mac_ports;
      let port = saved?.[source];
      while (!(await listens(door, (port ??= lasting_port())))) port = undefined;
      if (port !== saved?.[source])
        this.#folder.change_state({ mac_ports: { ...saved, [source]: port } });
      return await work({ port, key });
    } finally {
      this.#open.delete(door);
      this.#shut(door);
    }
  }
  /** Ends each reading that still asks a Mac. */
  close(): void {
    for (const door of this.#open) this.#shut(door);
  }
  #shut(door: http.Server): void {
    door.close();
    door.closeAllConnections();
  }
}
/** False when another program has the port. */
function listens(server: http.Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const refused = (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? resolve(false) : reject(error);
    server.once('error', refused);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', refused);
      resolve(true);
    });
  });
}
