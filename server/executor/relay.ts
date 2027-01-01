import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Duplex } from 'node:stream';
import { once } from 'node:events';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import type { Database } from '../core/database/contracts.ts';
import { location_lines } from '../server_link/http.ts';
import { read_server_location } from '../server_link/data.ts';

const CHUNK_BYTES = 64 * 1024;
const CONTROL_BYTES = 32 * 1024;
const CONNECTIONS = 18;
const CONNECT_SECONDS = 1;
const PING_SECONDS = 20;
const CLOSE_SECONDS = 1;
const RELAY_ENDED = 4000;
const CLOSE_REASON_BYTES = 123;

export function relay_end_reason(code: number, reason: Buffer): string | undefined {
  return code === RELAY_ENDED && reason.length ? reason.toString() : undefined;
}

export function close_relay(socket: WebSocket, reason: string): void {
  if (socket.readyState === WebSocket.CLOSED) return;
  if (socket.readyState === WebSocket.CONNECTING) {
    socket.terminate();
    return;
  }
  const timeout = setTimeout(() => socket.terminate(), CLOSE_SECONDS * 1000);
  timeout.unref();
  socket.once('close', () => clearTimeout(timeout));
  if (socket.readyState === WebSocket.CLOSING) return;
  // A close reason must fit in one WebSocket control frame and contain valid UTF-8.
  const bytes = Buffer.from(reason);
  const bounded =
    bytes.length <= CLOSE_REASON_BYTES
      ? reason
      : new TextDecoder().decode(bytes.subarray(0, CLOSE_REASON_BYTES - 3));
  socket.close(RELAY_ENDED, bounded);
}

/** The home end of each channel that a machine opens. */
export function relay_server(database: Database): WebSocketServer {
  const server = new WebSocketServer({
    noServer: true,
    maxPayload: CHUNK_BYTES + 4,
    perMessageDeflate: false,
  });
  server.on('headers', (headers) => {
    const location = database.read((sql) => read_server_location(sql)!);
    headers.push(...location_lines(location));
  });
  return server;
}

/** The channels that the home asked a machine to open. No other one gets in. */
export class RelayChannels {
  readonly #server: WebSocketServer;
  readonly #expected = new Map<
    string,
    { readonly machine_id: string; open(relay: MachineRelay): void }
  >();
  constructor(database: Database) {
    this.#server = relay_server(database);
  }
  expect(machine_id: string) {
    const id = randomBytes(16).toString('hex');
    let opened: MachineRelay | null = null;
    this.#expected.set(id, { machine_id, open: (relay) => (opened = relay) });
    return {
      id,
      /** The machine opens the channel before it answers. */
      take: (): MachineRelay | null => {
        this.#expected.delete(id);
        return opened;
      },
    };
  }
  upgrade(
    machine_id: string,
    id: string,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const expected = this.#expected.get(id);
    if (expected?.machine_id !== machine_id)
      throw new Error('The home does not expect this channel');
    this.#expected.delete(id);
    this.#server.handleUpgrade(request, socket, head, (ws) => expected.open(new MachineRelay(ws)));
  }
}

/** The channel is closed or full. */
export class RelayUnavailable extends Error {}
function bytes(data: RawData): Buffer {
  return Array.isArray(data)
    ? Buffer.concat(data)
    : Buffer.isBuffer(data)
      ? data
      : Buffer.from(data);
}
class RelayStream extends Duplex {
  ready = Promise.withResolvers<void>();
  readonly peer: MachineRelay;
  readonly id: number;
  constructor(peer: MachineRelay, id: number) {
    super({ highWaterMark: CHUNK_BYTES });
    this.peer = peer;
    this.id = id;
    void this.ready.promise.catch(() => {});
    this.on('error', () => {});
  }
  override _read(): void {
    // Node asks for more before it takes out the bytes that it has. They would keep the socket paused.
    process.nextTick(() => this.peer.resume());
  }
  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    void (async () => {
      for (let offset = 0; offset < chunk.length; offset += CHUNK_BYTES) {
        const body = chunk.subarray(offset, offset + CHUNK_BYTES);
        const frame = Buffer.allocUnsafe(body.length + 4);
        frame.writeUInt32BE(this.id);
        body.copy(frame, 4);
        await this.peer.send(frame);
      }
    })().then(() => callback(), callback);
  }
  override _final(callback: (error?: Error | null) => void): void {
    void this.peer.control('end', this.id).then(() => callback(), callback);
  }
  override _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    this.ready.reject(error ?? new Error('Relay connection closed'));
    if (this.peer.streams.delete(this.id)) void this.peer.control('close', this.id).catch(() => {});
    this.peer.resume();
    callback(error);
  }
}
/** Carries many byte streams over one WebSocket, which the machine opens to the home. */
export class MachineRelay {
  readonly streams = new Map<number, RelayStream>();
  private next = 0;
  private closed = false;
  local_reason?: string;
  private heartbeat: ReturnType<typeof setInterval>;
  private alive = true;
  readonly socket: WebSocket;
  readonly accept?: (stream: Duplex) => Promise<void>;
  constructor(socket: WebSocket, accept?: (stream: Duplex) => Promise<void>) {
    this.socket = socket;
    this.accept = accept;
    socket.on('error', (error) => this.fail(`The channel failed: ${error.message}`));
    socket.once('close', () => this.close());
    socket.on('message', (data, binary) => {
      void this.receive(data, binary).catch((error: Error) =>
        this.fail(`The channel received an invalid message: ${error.message}`),
      );
    });
    socket.on('pong', () => {
      this.alive = true;
    });
    this.heartbeat = setInterval(() => {
      if (!this.alive) return this.fail('The channel missed its heartbeat.');
      if (socket.readyState !== WebSocket.OPEN) return this.close();
      this.alive = false;
      socket.ping();
    }, PING_SECONDS * 1000);
    this.heartbeat.unref();
  }
  resume(): void {
    if (![...this.streams.values()].some((stream) => stream.readableLength >= CHUNK_BYTES))
      this.socket.resume();
  }
  send(data: Buffer | string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed || this.socket.readyState !== WebSocket.OPEN)
        return reject(new Error('Relay ended'));
      this.socket.send(data, { binary: Buffer.isBuffer(data) }, (error) =>
        error ? reject(error) : resolve(),
      );
    });
  }
  control(type: string, id: number): Promise<void> {
    return this.send(JSON.stringify({ type, id }));
  }
  async connect(): Promise<Duplex> {
    if (this.accept || this.closed || this.streams.size >= CONNECTIONS)
      throw new RelayUnavailable('The connection to the machine is unavailable.');
    const stream = new RelayStream(this, ++this.next);
    this.streams.set(stream.id, stream);
    try {
      await this.control('open', stream.id);
      await Promise.race([
        stream.ready.promise,
        once(AbortSignal.timeout(CONNECT_SECONDS * 1000), 'abort').then(() => {
          throw new Error('Relay connection timed out');
        }),
      ]);
      return stream;
    } catch (error) {
      stream.destroy();
      throw error;
    }
  }
  private async receive(raw: RawData, binary: boolean): Promise<void> {
    const data = bytes(raw);
    if (binary) {
      if (data.length < 4 || data.length > CHUNK_BYTES + 4) throw new Error('Invalid relay frame');
      const stream = this.streams.get(data.readUInt32BE());
      if (!stream) return;
      if (!stream.push(data.subarray(4))) this.socket.pause();
      return;
    }
    if (data.length > CONTROL_BYTES) throw new Error('Invalid relay control');
    const value = JSON.parse(data.toString()) as { type: string; id: number };
    if (!Number.isSafeInteger(value.id) || value.id <= 0 || value.id > 0xffffffff)
      throw new Error('Invalid relay connection');
    if (value.type === 'open') {
      if (!this.accept || this.streams.has(value.id) || this.streams.size >= CONNECTIONS)
        throw new Error('Relay connection refused');
      const stream = new RelayStream(this, value.id);
      this.streams.set(value.id, stream);
      try {
        await this.accept(stream);
        await this.control('ready', value.id);
      } catch {
        stream.destroy();
      }
      return;
    }
    const stream = this.streams.get(value.id);
    if (!stream) return;
    if (value.type === 'ready' && !this.accept) stream.ready.resolve();
    else if (value.type === 'end') stream.push(null);
    else if (value.type === 'close') stream.destroy();
    else throw new Error('Invalid relay control');
  }
  close(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.local_reason ??= reason;
    clearInterval(this.heartbeat);
    for (const stream of this.streams.values()) stream.destroy();
    if (reason && this.socket.readyState === WebSocket.OPEN) close_relay(this.socket, reason);
    else this.socket.terminate();
  }
  private fail(cause: string): void {
    if (!this.closed) this.local_reason = cause;
    this.close();
  }
}
