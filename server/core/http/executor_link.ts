import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { createServer, type Socket } from 'node:net';
import { dirname, join, resolve } from 'node:path';

export function executor_link_socket_path(db_path: string): string {
  return join(dirname(resolve(db_path)), 'executor-link', 'server.sock');
}
export function executor_link_data_folder(socket_path: string): string {
  return dirname(dirname(socket_path));
}

const executor_link_connections = new WeakSet<Socket>();

export function is_executor_link_connection(socket: unknown): boolean {
  return executor_link_connections.has(socket as Socket);
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

export interface ExecutorLinkListener {
  close(): void;
}

/** The caller must hold the runtime ownership lock, so no other server uses this data folder. */
/** The shortest supported socket path limit is 104 bytes on macOS, including its NUL. */
const MAX_SOCKET_PATH_BYTES = 103;
/** How many bytes this socket path is over the limit, or 0. */
export function socket_path_excess(socket_path: string): number {
  return Math.max(0, Buffer.byteLength(socket_path) - MAX_SOCKET_PATH_BYTES);
}

export async function open_executor_link(
  http_server: HttpServer,
  socket_path: string,
): Promise<ExecutorLinkListener | null> {
  if (socket_path_excess(socket_path) > 0) {
    console.warn(`The local executor link is off: its socket path is too long: ${socket_path}`);
    return null;
  }
  const folder = dirname(socket_path);
  try {
    mkdirSync(folder, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const entry = lstatSync(folder);
  if (!entry.isDirectory() || entry.uid !== process.getuid!())
    throw new Error(`The executor link folder is not a directory owned by this account: ${folder}`);
  chmodSync(folder, 0o700);
  let stale;
  try {
    stale = lstatSync(socket_path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  if (stale !== undefined) {
    if (!stale.isSocket())
      throw new Error(`Something other than a socket is at the executor link: ${socket_path}`);
    rmSync(socket_path);
  }
  const listener = createServer((socket) => {
    executor_link_connections.add(socket);
    http_server.emit('connection', socket);
  });
  await new Promise<void>((resolve_listen, reject) => {
    listener.once('error', reject);
    listener.listen(socket_path, () => {
      listener.off('error', reject);
      resolve_listen();
    });
  });
  listener.on('error', (error) => console.error('Executor link listener failed', error));
  try {
    chmodSync(socket_path, 0o600);
  } catch (error) {
    listener.close();
    throw error;
  }
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      listener.close();
      rmSync(socket_path, { force: true });
    },
  };
}
