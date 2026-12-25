import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import type { Server } from 'node:net';
import { dirname } from 'node:path';

export interface PrivateSocket {
  close(): void;
}
/** The shortest supported socket path limit is 104 bytes on macOS, including its NUL. */
const MAX_SOCKET_PATH_BYTES = 103;
/** How many bytes this socket path is over the limit, or 0. */
export function socket_path_excess(socket_path: string): number {
  return Math.max(0, Buffer.byteLength(socket_path) - MAX_SOCKET_PATH_BYTES);
}
function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}
/** Listens on a socket in a folder that only this account can open. It replaces an old socket. */
export async function open_private_socket(
  listener: Server,
  socket_path: string,
): Promise<PrivateSocket> {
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
