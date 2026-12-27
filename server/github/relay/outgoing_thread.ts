/**
 * Speaks TLS with GitHub for the home, in its own thread. A large clone would otherwise keep the
 * thread busy that answers every screen. It takes plain requests at a private socket.
 */
import http from 'node:http';
import https from 'node:https';
import { parentPort, workerData } from 'node:worker_threads';
import { pipeline } from 'node:stream/promises';
import { travelling_headers } from './contracts.ts';

const agent = new https.Agent({ keepAlive: true, rejectUnauthorized: true });
const server = http.createServer({ requestTimeout: 0 }, (request, response) => {
  const outgoing = https.request({
    hostname: request.headers.host,
    port: 443,
    agent,
    method: request.method,
    path: request.url,
    headers: [
      'Host',
      request.headers.host!,
      ...travelling_headers(request.rawHeaders),
      ...(request.headers['transfer-encoding'] ? ['Transfer-Encoding', 'chunked'] : []),
    ],
  });
  outgoing.once('error', () => response.destroy());
  response.once('close', () => outgoing.destroy());
  outgoing.once('response', (answer) => {
    response.writeHead(answer.statusCode!, travelling_headers(answer.rawHeaders));
    void pipeline(answer, response).catch(() => {});
  });
  void pipeline(request, outgoing).catch(() => {});
});
server.listen((workerData as { socket: string }).socket, () => parentPort!.postMessage('ready'));
