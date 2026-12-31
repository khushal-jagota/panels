import WebSocket from 'ws';
import { ANSWER_MS, PING_MS } from './configuration.ts';
import type { SlackCommand, SlackEvent, SlackInteraction } from './contracts.ts';

export interface LineWork {
  opened(app_id: string): Promise<void>;
  /** `received` tells Slack that it need not send the event again. */
  event(event: SlackEvent, received: () => void): Promise<void>;
  /** Slack waits 3 seconds, so it does not stand in the queue. Gives what the confirmation says. */
  interaction(interaction: SlackInteraction): object | null;
  command(command: SlackCommand): void;
}
interface Frame {
  type: string;
  envelope_id?: string;
  connection_info?: { app_id?: string };
  payload?: { event?: SlackEvent } & Partial<SlackInteraction>;
}

/**
 * Holds one connection and does its work in order. Ends when the connection ends and the running
 * work is done. Fails if the work failed. What still waited then comes with the read-back.
 */
export function hold_line(url: string, signal: AbortSignal, work: LineWork): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { handshakeTimeout: ANSWER_MS });
    const failures: unknown[] = [];
    let running = Promise.resolve();
    let closed = false;
    let heard = true;
    const end = () => socket.terminate();
    const fail = (error: unknown) => {
      failures.push(error);
      end();
    };
    async function handle(frame: Frame): Promise<void> {
      if (frame.type === 'hello') return work.opened(frame.connection_info?.app_id ?? '');
      if (frame.type === 'disconnect') return end();
      const received = () => socket.send(JSON.stringify({ envelope_id: frame.envelope_id }));
      if (frame.payload?.event) await work.event(frame.payload.event, received);
      else if (frame.envelope_id) received();
    }
    const beat = setInterval(() => {
      if (!heard) return end();
      heard = false;
      if (socket.readyState === WebSocket.OPEN) socket.ping();
    }, PING_MS);
    const hear = () => {
      heard = true;
    };
    socket.on('ping', hear).on('pong', hear);
    socket.on('message', (data) => {
      hear();
      const frame = JSON.parse(String(data)) as Frame;
      if (frame.type === 'interactive') {
        const payload = work.interaction(frame.payload as SlackInteraction);
        const { envelope_id } = frame;
        return socket.send(JSON.stringify({ envelope_id, ...(payload ? { payload } : {}) }));
      }
      if (frame.type === 'slash_commands') {
        socket.send(JSON.stringify({ envelope_id: frame.envelope_id }));
        return work.command(frame.payload as unknown as SlackCommand);
      }
      running = running
        .then(() => (closed || failures.length ? undefined : handle(frame)))
        .catch(fail);
    });
    socket.on('error', fail);
    socket.on('close', () => {
      closed = true;
      clearInterval(beat);
      signal.removeEventListener('abort', end);
      void running.then(() => (failures.length ? reject(failures[0]) : resolve()));
    });
    signal.addEventListener('abort', end, { once: true });
    if (signal.aborted) end();
  });
}
