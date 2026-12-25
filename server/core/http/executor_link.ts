import type { Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { mark_machine_code_connection } from './machine_code_connection.ts';
import { open_private_socket, socket_path_excess, type PrivateSocket } from './private_socket.ts';

export function executor_link_socket_path(db_path: string): string {
  return join(dirname(resolve(db_path)), 'executor-link', 'server.sock');
}
export function executor_link_data_folder(socket_path: string): string {
  return dirname(dirname(socket_path));
}

/** The caller must hold the runtime ownership lock, so no other server uses this data folder. */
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
