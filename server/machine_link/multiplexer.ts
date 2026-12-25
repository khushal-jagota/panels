/**
 * Many connections over one stream of bytes. The box opens connections and the home accepts them.
 *
 * Each frame is a type, a connection number, a length and that many bytes. The first frame of each
 * end is `hello` with the version of the format. A box keeps the program of its install, so a
 * newer home must still speak the version of an older box.
 */
import { Duplex } from 'node:stream';
import {
  HEADER_BYTES,
  LINK_VERSION,
  MAX_CONNECTIONS,
  MAX_WAITING_FRAMES,
  PIECE_BYTES,
  SIGN_SECONDS,
  SILENT_SECONDS,
  WINDOW_BYTES,
} from './configuration.ts';

const HELLO = 0,
  OPEN = 1,
  DATA = 2,
  END = 3,
  RESET = 4,
  /** The reader took this many bytes, so the writer can send as many again. */
  TAKEN = 5,
  SIGN = 6;
const EMPTY = Buffer.alloc(0);

function number_body(value: number): Buffer {
  const body = Buffer.allocUnsafe(4);
  body.writeUInt32BE(value);
  return body;
}

class LinkConnection extends Duplex {
  readonly #link: MachineLink;
  readonly #id: number;
  readonly #arrived: Buffer[] = [];
  #arrived_bytes = 0;
  #taken_bytes = 0;
  #peer_ended = false;
  #reader_waits = false;
  #room = WINDOW_BYTES;
  #room_came: (() => void) | undefined;
  constructor(link: MachineLink, id: number) {
    super({ highWaterMark: PIECE_BYTES });
    this.#link = link;
    this.#id = id;
    // An HTTP server and client hear their own errors. This hears one that comes after them.
    this.on('error', () => {});
  }
  /** `net.Socket` has it, and the shutdown of the HTTP server calls it. */
  destroySoon(): void {
    if (this.writableFinished) this.destroy();
    else {
      this.once('finish', () => this.destroy());
      this.end();
    }
  }
  data_arrived(body: Buffer): void {
    this.#arrived_bytes += body.length;
    if (this.#arrived_bytes + this.#taken_bytes > WINDOW_BYTES)
      throw new Error('more data came than this connection can hold');
    this.#arrived.push(body);
    if (this.#reader_waits) this._read();
  }
  end_arrived(): void {
    this.#peer_ended = true;
    if (this.#reader_waits) this._read();
  }
  /** The other end can stop reading after its own end. What it sent before is still good. */
  reset_arrived(): void {
    if (this.#peer_ended) this.room_arrived(Infinity);
    else this.destroy();
  }
  room_arrived(bytes: number): void {
    this.#room += bytes;
    this.#room_came?.();
  }
  override _read(): void {
    this.#reader_waits = false;
    for (;;) {
      const body = this.#arrived.shift();
      if (body === undefined) break;
      this.#arrived_bytes -= body.length;
      this.#taken_bytes += body.length;
      if (this.#taken_bytes >= WINDOW_BYTES / 4) {
        void this.#link.send(TAKEN, this.#id, number_body(this.#taken_bytes));
        this.#taken_bytes = 0;
      }
      if (!this.push(body)) return;
    }
    if (this.#peer_ended) this.push(null);
    else this.#reader_waits = true;
  }
  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    void this.#send_pieces(chunk).then(() => callback(), callback);
  }
  /** Each piece waits until the stream took the one before, so all connections take turns. */
  async #send_pieces(chunk: Buffer): Promise<void> {
    for (let offset = 0; offset < chunk.length;) {
      while (this.#room === 0 && !this.destroyed)
        await new Promise<void>((resolve) => (this.#room_came = resolve));
      if (this.destroyed) throw new Error('The connection ended.');
      const piece = chunk.subarray(offset, offset + Math.min(PIECE_BYTES, this.#room));
      this.#room -= piece.length;
      offset += piece.length;
      await this.#link.send(DATA, this.#id, piece);
    }
  }
  override _final(callback: (error?: Error | null) => void): void {
    void this.#link.send(END, this.#id).then(() => callback(), callback);
  }
  override _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    if (!(this.readableEnded && this.writableFinished)) void this.#link.send(RESET, this.#id);
    this.#link.forget(this.#id);
    this.#arrived.length = 0;
    this.#room_came?.();
    callback(error);
  }
}

export interface MachineLinkEnd {
  /** This end closed the link. False: a cut, a silent other end, or an invalid message. */
  readonly on_purpose: boolean;
  /** In words, for a log or a person. */
  readonly reason: string;
}
export class MachineLink {
  /** Never fails. */
  readonly closed: Promise<MachineLinkEnd>;
  /** Fulfilled when the first frame of the other end is valid. */
  readonly ready: Promise<void>;
  readonly #stream: Duplex;
  readonly #accept: ((connection: Duplex) => void) | undefined;
  readonly #connections = new Map<number, LinkConnection>();
  readonly #sign: ReturnType<typeof setInterval>;
  readonly #silence: ReturnType<typeof setTimeout>;
  #next_id = 1;
  #waiting_frames = 0;
  #ready = false;
  #ended = false;
  #finishing: string | undefined;
  #unread: Buffer = EMPTY;
  #became_ready!: () => void;
  #became_closed!: (end: MachineLinkEnd) => void;
  /** `accept` takes the connections that the other end opens. Without it, only this end opens. */
  constructor(stream: Duplex, accept?: (connection: Duplex) => void) {
    this.#stream = stream;
    this.#accept = accept;
    this.closed = new Promise((resolve) => (this.#became_closed = resolve));
    this.ready = new Promise((resolve) => (this.#became_ready = resolve));
    stream.on('error', (error) => this.#end(`The link failed: ${error.message}`, false));
    stream.once('close', () => this.#end('The other end closed the link.', false));
    stream.once('end', () => this.#end('The other end closed the link.', false));
    this.#sign = setInterval(() => void this.send(SIGN, 0), SIGN_SECONDS * 1000);
    this.#silence = setTimeout(
      () => this.#end(`The other end was silent for ${SILENT_SECONDS} seconds.`, false),
      SILENT_SECONDS * 1000,
    );
    void this.send(HELLO, 0, number_body(LINK_VERSION));
    stream.on('data', (chunk: Buffer) => {
      this.#silence.refresh();
      try {
        this.#read(chunk);
      } catch (error) {
        this.#end(`The link got an invalid message: ${(error as Error).message}.`, false);
      }
    });
  }
  open(): Duplex {
    const id = this.#next_id++;
    const connection = new LinkConnection(this, id);
    this.#connections.set(id, connection);
    void this.send(OPEN, id);
    return connection;
  }
  /** Ends the link and all its connections at once. */
  close(reason: string): void {
    this.#end(reason, true);
  }
  #end(reason: string, on_purpose: boolean): void {
    if (this.#ended) return;
    this.#ended = true;
    clearInterval(this.#sign);
    clearTimeout(this.#silence);
    for (const connection of [...this.#connections.values()]) connection.destroy();
    this.#stream.destroy();
    this.#became_closed({ on_purpose, reason });
  }
  /** Takes no new connection, and ends the link after the last one. */
  close_when_unused(reason: string): void {
    this.#finishing = reason;
    if (this.#connections.size === 0) this.close(reason);
  }
  /** Resolves when the stream took the frame, or when the link has ended. */
  send(type: number, id: number, body: Buffer = EMPTY): Promise<void> {
    if (this.#ended) return Promise.resolve();
    const frame = Buffer.allocUnsafe(HEADER_BYTES + body.length);
    frame.writeUInt8(type);
    frame.writeUInt32BE(id, 1);
    frame.writeUInt32BE(body.length, 5);
    body.copy(frame, HEADER_BYTES);
    this.#waiting_frames += 1;
    if (this.#accept !== undefined && this.#waiting_frames > MAX_WAITING_FRAMES) {
      this.#end('The other end did not take what this end sent.', false);
      return Promise.resolve();
    }
    return new Promise((resolve) =>
      this.#stream.write(frame, () => {
        this.#waiting_frames -= 1;
        resolve();
      }),
    );
  }
  forget(id: number): void {
    this.#connections.delete(id);
    if (this.#finishing !== undefined && this.#connections.size === 0) this.close(this.#finishing);
  }
  #read(chunk: Buffer): void {
    let bytes = this.#unread.length === 0 ? chunk : Buffer.concat([this.#unread, chunk]);
    while (bytes.length >= HEADER_BYTES && !this.#ended) {
      const length = bytes.readUInt32BE(5);
      if (length > PIECE_BYTES) throw new Error('a piece is too large');
      if (bytes.length < HEADER_BYTES + length) break;
      this.#frame(
        bytes.readUInt8(),
        bytes.readUInt32BE(1),
        bytes.subarray(HEADER_BYTES, HEADER_BYTES + length),
      );
      bytes = bytes.subarray(HEADER_BYTES + length);
    }
    this.#unread = bytes;
  }
  #frame(type: number, id: number, body: Buffer): void {
    if (!this.#ready) {
      if (type !== HELLO || body.length !== 4) throw new Error('the first message is not a hello');
      const version = body.readUInt32BE();
      if (version !== LINK_VERSION) throw new Error(`this end does not know version ${version}`);
      this.#ready = true;
      this.#became_ready();
      return;
    }
    if (type === SIGN) return;
    if (type === OPEN) {
      if (this.#accept === undefined || this.#connections.has(id))
        throw new Error('a connection cannot open');
      if (this.#finishing !== undefined || this.#connections.size >= MAX_CONNECTIONS) {
        void this.send(RESET, id);
        return;
      }
      const connection = new LinkConnection(this, id);
      this.#connections.set(id, connection);
      this.#accept(connection);
      return;
    }
    // This end can have ended a connection before the other end knows it.
    const connection = this.#connections.get(id);
    if (type === DATA) connection?.data_arrived(body);
    else if (type === END) connection?.end_arrived();
    else if (type === RESET) connection?.reset_arrived();
    else if (type === TAKEN) connection?.room_arrived(body.readUInt32BE());
    else throw new Error(`type ${type} is unknown`);
  }
}
