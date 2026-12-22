import { connectionStatus } from "../liveSocket";

// The one sender of work that waits on this device. A send starts only while the live connection
// is ready: on the press, when the connection returns, when the app opens, and after a wait.

/** The connection that a send belongs to. Its signal ends the sends of a connection that dropped. */
export type Connection = { since: number; signal: AbortSignal };

export const SEND_LIMIT_MS = 15_000;

/** One kind of waiting work. Each target has its own line, and a line has one send at a time. */
export interface SenderKind<Outcome> {
  /** The lines that hold something for the server. */
  waiting(): string[];
  /** The most lines that go in one request. */
  together: number;
  /** One try. It settles its own failures and never rejects. */
  send(lines: string[], connection: Connection): Promise<Outcome>;
}

export function createSender<Outcome>(kind: SenderKind<Outcome>) {
  let connection: Connection | null = null;
  const attempts = new Map<string, Promise<Outcome>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function send(lines: string[]): void {
    if (!connection) return;
    const { signal } = connection;
    const free = lines.filter(line => !attempts.has(line));
    for (let first = 0; first < free.length; first += kind.together) {
      const group = free.slice(first, first + kind.together);
      const attempt = kind.send(group, connection).finally(() => {
        for (const line of group) attempts.delete(line);
        // The connection returned while the send of the old one was ending.
        if (signal.aborted) send(group);
      });
      for (const line of group) attempts.set(line, attempt);
    }
  }

  return {
    send,
    /** Send one line now. Null while the connection is down. */
    sendLine(line: string): Promise<Outcome> | null {
      send([line]);
      return connection && attempts.get(line)!;
    },
    /** Send these lines after a wait, together. It replaces an earlier wait of a line. */
    sendAfter(lines: string[], delay: number): void {
      const timer = setTimeout(() => {
        const due = lines.filter(line => timers.get(line) === timer);
        for (const line of due) timers.delete(line);
        send(due);
      }, delay);
      for (const line of lines) timers.set(line, timer);
    },
    sendWaiting(): void { if (connection) send(kind.waiting()); },
    /** Send what waits, now and each time the connection returns. */
    start(): () => void {
      let link: AbortController | null = null;
      const drop = () => {
        link?.abort(); link = null; connection = null;
        for (const timer of timers.values()) clearTimeout(timer);
        timers.clear();
      };
      const stop = connectionStatus.subscribe(status => {
        if (status !== "connected") return drop();
        if (link) return;
        link = new AbortController();
        connection = { since: Date.now(), signal: link.signal };
        send(kind.waiting());
      });
      return () => { stop(); drop(); };
    },
  };
}
