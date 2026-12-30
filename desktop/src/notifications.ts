// Notifications through the desktop.
//
// The native side holds one live stream to the server, `/api/notifications/desktop`, while
// the app runs, also with its window closed on macOS. Each event on it is one notification that the
// server's policy allowed. Nothing is replayed: what happens while the app is not
// connected reaches only the browser and iPhone.
import { Notification } from 'electron';
import { system } from './this_computer/system';
import { serverAddress } from './server_address';
import { desktopIdentityHeaders } from './client_identity';

type ShownNotification = { title: string; body: string; route: string; tag: string };

const RECONNECT_MS = 5_000;
// The server names the time between its keep-alives when the stream opens. This value stands in
// until then, and for a server that names none.
const DEFAULT_HEARTBEAT_MS = 15_000;
// A stream silent for longer is dead, as a connection can be after the Mac sleeps, so it is dropped
// and opened again. The screens' live connection uses the same factor.
const LOST_AFTER_HEARTBEATS = 2.5;

let connection: AbortController | null = null;
let removed: () => void = () => {};

/** The home refused this Mac as removed. The app checks again and erases itself. */
export function onDeviceRemoved(handler: () => void): void {
  removed = handler;
}
// A newer notification with the same tag replaces the older one. Holding each shown one
// here also keeps its click handler alive.
const shown = new Map<string, Notification>();

/** Hold the stream to the current server address. Call again after the address changes. */
export function holdNotificationStream(openRoute: (route: string) => void): void {
  connection?.abort();
  const address = serverAddress();
  connection = address ? new AbortController() : null;
  if (address && connection) void listen(address, connection.signal, openRoute);
}

/** Close what one server showed and end its stream: a click would open its route on another one. */
export function forgetNotifications(): void {
  connection?.abort();
  connection = null;
  for (const notification of [...shown.values()]) notification.close();
  shown.clear();
}

async function listen(address: string, signal: AbortSignal, openRoute: (route: string) => void): Promise<void> {
  while (!signal.aborted) {
    const attempt = new AbortController();
    const stop = () => attempt.abort();
    signal.addEventListener('abort', stop);
    let heartbeatMs = DEFAULT_HEARTBEAT_MS;
    let silence: NodeJS.Timeout | undefined;
    const waitForNext = () => {
      clearTimeout(silence);
      silence = setTimeout(stop, heartbeatMs * LOST_AFTER_HEARTBEATS);
    };
    waitForNext();
    try {
      // Node's own fetch, not Electron's `net`. The screens' requests go through Chromium,
      // which holds at most six connections to one HTTP/1.1 server. A stream held there for
      // good would take one of them from the screens.
      const response = await fetch(`${address}/api/notifications/desktop`, {
        headers: { accept: 'text/event-stream', ...desktopIdentityHeaders() },
        signal: attempt.signal,
      });
      // The erase restarts this stream with no address, which ends it.
      if (response.status === 410) removed();
      else if (response.ok && response.body)
        await readEvents(
          response.body,
          waitForNext,
          (data) => {
            const announced = data.heartbeat_ms;
            if (typeof announced === 'number' && announced > 0) {
              heartbeatMs = announced;
              waitForNext();
            }
            const event = notificationIn(data);
            if (event) show(event, signal, openRoute);
          },
        );
    } catch {
      // The server is gone, the stream went silent, or the address changed. Try again below.
    } finally {
      clearTimeout(silence);
      signal.removeEventListener('abort', stop);
      attempt.abort();
    }
    if (!signal.aborted) await new Promise((done) => setTimeout(done, RECONNECT_MS));
  }
}

/** Read server-sent events. Each `data:` event is JSON: first the server's heartbeat, then notifications. */
async function readEvents(
  body: ReadableStream<Uint8Array>,
  onBytes: () => void,
  onEvent: (data: Record<string, unknown>) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    onBytes();
    buffered += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffered.indexOf('\n\n')) !== -1) {
      const block = buffered.slice(0, end);
      buffered = buffered.slice(end + 2);
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length).trimStart())
        .join('\n');
      const event = data ? parseEvent(data) : null;
      if (event) onEvent(event);
    }
  }
}

function parseEvent(data: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function notificationIn({ title, body, route, tag }: Record<string, unknown>): ShownNotification | null {
  return [title, body, route, tag].every((field) => typeof field === 'string')
    ? ({ title, body, route, tag } as ShownNotification)
    : null;
}

function show(event: ShownNotification, signal: AbortSignal, openRoute: (route: string) => void): void {
  // An event that was read as the stream ended belongs to the old server.
  if (signal.aborted) return;
  shown.get(event.tag)?.close();
  const notification = new Notification({ title: event.title, body: event.body, ...system.notification });
  shown.set(event.tag, notification);
  notification.on('click', () => openRoute(event.route));
  notification.on('close', () => {
    if (shown.get(event.tag) === notification) shown.delete(event.tag);
  });
  notification.show();
}
