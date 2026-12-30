/** The web interface of Fly's boxes, which Fly calls Sprites. */
import type { IncomingMessage } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { LARGEST_MESSAGE_BYTES } from '../../../machine_link/configuration.ts';
import { is_record } from '../../../core/records.ts';
import { BoxRefusal } from '../contracts.ts';
import { box_is_gone, no_answer, refusal } from './refusals.ts';

const API = 'https://api.sprites.dev/v1';
const VERSION = { 'Sprites-Api-Version': '2026-12-01' };
/** A new box, or a box that wakes, can need more than a minute. */
const ANSWER_MILLISECONDS = 180_000;
const PING_MILLISECONDS = 30_000;
const MAX_MESSAGE_BYTES = 2 * LARGEST_MESSAGE_BYTES;

/**
 * Lends the key for one request. If the request throws `login_ended`, the lender can renew the key
 * and make the same request again.
 */
export type UseLogin = <T>(request: (key: string) => Promise<T>) => Promise<T>;

export class FlyApi {
  private readonly use: UseLogin;
  private readonly address: string;
  constructor(use: UseLogin, address = API) {
    this.use = use;
    this.address = address;
  }

  async request(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return await this.use(async (key) => {
      let response: Response;
      let text: string;
      try {
        response = await fetch(this.address + path, {
          method,
          headers: {
            ...VERSION,
            Authorization: `Bearer ${key}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(ANSWER_MILLISECONDS),
        });
        text = await response.text();
      } catch (error) {
        throw no_answer(error);
      }
      const last = last_line(text);
      if (!response.ok) throw refusal(response.status, last, response.headers.get('retry-after'));
      // Some answers are a stream of lines with status 200, and the last line tells of a failure.
      if (last?.type === 'error') throw refusal(200, last, null);
      // Only 204 has no text. Without this, a deletion that failed can look complete.
      if (method === 'DELETE' && response.status !== 204 && !is_record(last)) throw unreadable();
      return last;
    });
  }
  /**
   * For a request about one box. Fly also answers 404 for a missing service of a box that exists, and
   * it refuses a box that it still deletes in more than one way. So the box itself must say it.
   */
  async about<T>(name: string, act: () => Promise<T>): Promise<T> {
    try {
      return await act();
    } catch (error) {
      if (!(error instanceof BoxRefusal) || !['other', 'busy'].includes(error.kind)) throw error;
      const box = await this.box(name);
      if (box === null || box.status === 'deleting') throw box_is_gone();
      throw error;
    }
  }
  async box(name: string): Promise<Record<string, unknown> | null> {
    return await this.use(async (key) => {
      let response: Response;
      try {
        response = await fetch(this.address + box_path(name), {
          headers: { ...VERSION, Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(ANSWER_MILLISECONDS),
        });
        const body = last_line(await response.text());
        if (response.status === 404) return null;
        // Null means that the box is gone, so an answer that nobody can read must not give it.
        if (response.ok && !is_record(body)) throw unreadable();
        if (response.ok) return body;
        throw refusal(response.status, body, response.headers.get('retry-after'));
      } catch (error) {
        throw error instanceof BoxRefusal ? error : no_answer(error);
      }
    });
  }
  /** A WebSocket under the address of the interface. */
  async socket(path: string, prepare: (socket: WebSocket) => void): Promise<WebSocket> {
    const address = this.address.replace(/^http/, 'ws') + path;
    return await this.use((key) => open_socket(address, key, prepare));
  }
}

export const box_path = (name: string): string => `/sprites/${encodeURIComponent(name)}`;

const unreadable = (): BoxRefusal =>
  no_answer(new Error('Fly.io sent an answer that is not complete.'));

function last_line(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not one value, so it can be one value on each line.
  }
  try {
    return JSON.parse(text.trim().split('\n').at(-1)!) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** `prepare` attaches the reader before the socket opens, or the first message can be lost. */
export async function open_socket(
  address: string,
  key: string,
  prepare: (socket: WebSocket) => void,
): Promise<WebSocket> {
  const socket = new WebSocket(address, {
    headers: { ...VERSION, Authorization: `Bearer ${key}` },
    handshakeTimeout: ANSWER_MILLISECONDS,
    perMessageDeflate: false,
    maxPayload: MAX_MESSAGE_BYTES,
  });
  const opened = new Promise<void>((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', (error) => reject(no_answer(error)));
    socket.once('unexpected-response', (_request, response) => {
      void refused_socket(response)
        .then(reject)
        .finally(() => socket.terminate());
    });
  });
  prepare(socket);
  await opened;
  const pings = setInterval(() => socket.ping(), PING_MILLISECONDS);
  pings.unref();
  socket.once('close', () => clearInterval(pings));
  return socket;
}
async function refused_socket(response: IncomingMessage): Promise<BoxRefusal> {
  const read = async (): Promise<string> => {
    let text = '';
    for await (const part of response) text += String(part);
    return text;
  };
  const text = await Promise.race([read(), delay(5_000, '', { ref: false })]).catch(() => '');
  const wait = response.headers['retry-after'] ?? null;
  return refusal(response.statusCode ?? 0, last_line(text), wait);
}
