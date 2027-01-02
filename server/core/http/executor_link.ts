import type { Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { mark_machine_code_connection } from './machine_code_connection.ts';
import { open_private_socket, socket_path_excess, type PrivateSocket } from './private_socket.ts';

export function executor_link_socket_path(db_path: string): string {
  return join(dirname(resolve(db_path)), 'link', 's.sock');
}
/** Machine code that an earlier version installed has this path as the address of its server. */
export function earlier_executor_link_socket_path(db_path: string): string {
  return join(dirname(resolve(db_path)), 'executor-link', 'server.sock');
}
export const is_executor_link_of = (address: string, db_path: string): boolean =>
  address === executor_link_socket_path(db_path) ||
  address === earlier_executor_link_socket_path(db_path);
export function executor_link_data_folder(socket_path: string): string {
  return dirname(dirname(socket_path));
}

/** The caller must hold the runtime ownership lock, so no other server uses this data folder. */
export async function open_executor_links(
  http_server: HttpServer,
  db_path: string,
): Promise<PrivateSocket> {
  const links: (PrivateSocket | null)[] = [];
  const close = () => links.forEach((link) => link?.close());
  try {
    links.push(await open_executor_link(http_server, executor_link_socket_path(db_path)));
    const earlier = earlier_executor_link_socket_path(db_path);
    // No machine code can have an address that is too long.
    if (socket_path_excess(earlier) === 0)
      links.push(await open_executor_link(http_server, earlier));
  } catch (error) {
    close();
    throw error;
  }
  return { close };
}
export async function open_executor_link(
  http_server: HttpServer,
  socket_path: string,
): Promise<PrivateSocket | null> {
  if (socket_path_excess(socket_path) > 0) {
    console.warn(`The local executor link is off: its socket path is too long: ${socket_path}`);
    return null;
  }
  return open_private_socket(
    createServer((socket) => {
      mark_machine_code_connection(socket, 'home computer');
      http_server.emit('connection', socket);
    }),
    socket_path,
  );
}
