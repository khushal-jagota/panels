// Notifications through the desktop.
//
// The native side holds one live stream to the server, `/api/notifications/desktop`, while
// the app runs, also with its window closed on macOS. The home replays waiting reminders
// and names the reminders that can stay in Notification Center.
import { Notification, shell } from 'electron';
import { homeRequest } from './home_api';
import { system } from './this_computer/system';
import { serverAddress } from './server_address';
import { desktopIdentityHeaders } from './client_identity';

type Button = { label: string; url: string };
type ShownNotification = { title: string; body: string; route: string; tag: string; button?: Button };
const isReminder = (tag: string) => tag.startsWith('reminder:');
const displayed = new WeakSet<Notification>();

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
  // The Mac can still hold notifications from a previous launch.
  if (process.platform === 'darwin') {
    const history = await Notification.getHistory().catch(() => []);
    if (signal.aborted) return;
    for (const item of history) if (isReminder(item.id) && !shown.has(item.id)) shown.set(item.id, item);
  }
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
            if (signal.aborted) return;
            if (Array.isArray(data.reminder_tags) && data.reminder_tags.every(tag => typeof tag === 'string')) {
              const active = new Set(data.reminder_tags);
              for (const [tag, item] of shown) {
                if (isReminder(tag) && !active.has(tag)) {
                  shown.delete(tag);
                  item.close();
                }
              }
              return;
            }
            const event = notificationIn(data);
            if (event) show(event, address, signal, openRoute);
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

function reminderButton(value: unknown): Button | undefined {
  if (!value || typeof value !== 'object') return;
  const { label, url } = value as Partial<Button>;
  if (typeof label !== 'string' || typeof url !== 'string') return;
  if (url.startsWith('#/')) return { label, url: '/' + url };
  if (url.startsWith('/#/')) return { label, url };
  if (!URL.canParse(url)) return;
  const target = new URL(url);
  if (target.protocol === 'https:') return { label, url: target.href };
}

function notificationIn({ title, body, route, tag, button }: Record<string, unknown>): ShownNotification | null {
  if (typeof title !== 'string' || typeof body !== 'string' || typeof route !== 'string' || typeof tag !== 'string') return null;
  return { title, body, route, tag, button: isReminder(tag) ? reminderButton(button) : undefined };
}

async function reportDisplay(address: string, tag: string, item: Notification): Promise<void> {
  const endpoint = address + '/api/notifications/desktop/reminders/' + encodeURIComponent(tag) + '/shown';
  try {
    const response = await homeRequest(endpoint, { method: 'PUT' });
    if (response.ok && (await response.json()).active === false && shown.get(tag) === item) {
      shown.delete(tag);
      item.close();
    }
  } catch {
    // The home replays an unconfirmed reminder after reconnect or on its next retry.
  }
}

function show(event: ShownNotification, address: string, signal: AbortSignal, openRoute: (route: string) => void): void {
  const { tag, button } = event;
  const previous = shown.get(tag);
  if (isReminder(tag) && previous && displayed.has(previous)) {
    void reportDisplay(address, tag, previous);
    return;
  }
  previous?.close();
  const notification = new Notification({
    title: event.title, body: event.body, ...system.notification,
    ...(isReminder(tag) ? { id: tag } : {}),
    ...(button ? { actions: [{ type: 'button', text: button.label }] } : {}),
  });
  shown.set(tag, notification);
  notification.on('click', () => openRoute(event.route));
  if (button) notification.on('action', ({ actionIndex }) => {
    if (actionIndex !== 0) return;
    if (button.url.startsWith('/#/')) openRoute(button.url);
    else void shell.openExternal(button.url).catch(console.warn);
  });
  const forget = () => {
    if (shown.get(tag) === notification) shown.delete(tag);
  };
  if (isReminder(tag)) {
    notification.once('failed', forget);
    notification.once('show', () => {
      if (signal.aborted || shown.get(tag) !== notification) {
        notification.close();
        return;
      }
      displayed.add(notification);
      void reportDisplay(address, tag, notification);
    });
  }
  notification.on('close', forget);
  notification.show();
}
