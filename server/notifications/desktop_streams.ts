import type { Database } from '../core/database/contracts.ts';
import type { NotificationIntent } from './contracts.ts';

export type DesktopNotification = Pick<
  NotificationIntent,
  'title' | 'body' | 'route' | 'tag' | 'button'
>;

export class DesktopNotificationStreams {
  #sync = new Set<() => void>();
  watch_reminders(sync: () => void): () => void {
    this.#sync.add(sync);
    return () => {
      this.#sync.delete(sync);
    };
  }
  sync_reminders(): void {
    for (const sync of this.#sync) sync();
  }
  #listeners = new Set<(notification: DesktopNotification) => void>();

  get listening(): boolean {
    return this.#listeners.size > 0;
  }

  listen(listener: (notification: DesktopNotification) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  send(intent: NotificationIntent): void {
    const notification: DesktopNotification = {
      title: intent.title,
      body: intent.body,
      route: intent.route,
      tag: intent.tag,
      ...(intent.button ? { button: intent.button } : {}),
    };
    for (const listener of [...this.#listeners]) listener(notification);
  }
}

const STREAMS = new WeakMap<Database, DesktopNotificationStreams>();

export function desktop_notification_streams(database: Database): DesktopNotificationStreams {
  let streams = STREAMS.get(database);
  if (!streams) STREAMS.set(database, (streams = new DesktopNotificationStreams()));
  return streams;
}
