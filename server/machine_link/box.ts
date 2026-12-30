/**
 * The program of a computer that cannot reach its home. The home opens one WebSocket to it, and
 * this program carries the connections of the machine code back through that WebSocket.
 */
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { createServer as create_http_server } from 'node:http';
import { createWebSocketStream, WebSocketServer } from 'ws';
import { open_private_socket } from '../core/http/private_socket.ts';
import { MachineLink } from './multiplexer.ts';

export interface BoxLinkProgram {
  readonly port: number;
  close(): Promise<void>;
}
function carry(local: Socket, link: MachineLink): void {
  const remote = link.open();
  local.on('error', () => local.destroy());
  // After a clean end the rest of the data is still on its way, and `end` closes the other side.
  local.once('close', () => {
    if (!local.readableEnded || !local.writableFinished) remote.destroy();
  });
  remote.once('close', () => {
    if (!remote.readableEnded) local.destroy();
  });
  local.pipe(remote);
  remote.pipe(local);
}
export async function open_box_link(
  listen: { host: string; port: number },
  socket_path: string,
): Promise<BoxLinkProgram> {
  let current: MachineLink | undefined;
  const http_server = create_http_server((_request, response) => {
    response.writeHead(426).end();
  });
  const websockets = new WebSocketServer({ server: http_server, perMessageDeflate: false });
  websockets.on('error', (error) => console.error('The link listener failed', error));
  websockets.on('connection', (websocket) => {
    const link = new MachineLink(createWebSocketStream(websocket));
    void link.ready.then(() => {
      // The home opens a new link before the key of the old one ends. Open requests can finish.
      current?.close_when_unused('A new link from the home replaced this one.');
      current = link;
      console.log('The link to the home is open.');
    });
    void link.closed.then(({ reason }) => {
      if (current === link) current = undefined;
      console.log(`A link ended. ${reason}`);
    });
  });
  const local = await open_private_socket(
    createServer((socket) => {
      if (current === undefined) socket.destroy();
      else carry(socket, current);
    }),
    socket_path,
  );
  try {
    await new Promise<void>((resolve, reject) => {
      http_server.once('error', reject);
      http_server.listen(listen, () => {
        http_server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    local.close();
    throw error;
  }
  return {
    port: (http_server.address() as AddressInfo).port,
    async close() {
      local.close();
      for (const websocket of websockets.clients) websocket.terminate();
      await new Promise<void>((resolve) => http_server.close(() => resolve()));
    },
  };
}
/** Runs until the service manager stops it. */
export async function run_box_link(listen: string, socket_path: string): Promise<void> {
  const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(listen);
  if (match === null) throw new Error('--listen needs an address and a port, as 10.0.0.2:7070.');
  const stopped = new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  const program = await open_box_link({ host: match[1]!, port: Number(match[2]) }, socket_path);
  await stopped;
  await program.close();
}
