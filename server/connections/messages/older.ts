import type { Entry } from './history.ts';

const minute = 60_000;
const hour = 60 * minute;
const pending =
  'Older messages were requested and have not arrived yet. Keep the phone online. The chat can go back further.';

// These are requests for existing history only. Delivery of a message never enters this queue.
export class OlderMessages {
  private readonly requests = new Map<
    string,
    { id: string; last: number; timer?: NodeJS.Timeout; attempts: number }
  >();
  private readonly oldest: (chat: string) => Entry | undefined;
  private readonly fetch: (item: Entry, alternate: boolean) => Promise<unknown>;
  constructor(
    oldest: (chat: string) => Entry | undefined,
    fetch: (item: Entry, alternate: boolean) => Promise<unknown>,
  ) {
    this.oldest = oldest;
    this.fetch = fetch;
  }
  private finish(chat: string) {
    clearTimeout(this.requests.get(chat)?.timer);
    this.requests.delete(chat);
  }
  private attempt(chat: string) {
    const current = this.requests.get(chat);
    if (!current) return;
    const item = this.oldest(chat);
    if (!item || item.message !== current.id) return this.finish(chat);
    clearTimeout(current.timer);
    current.last = Date.now();
    const delays = [minute, 30 * minute, 2 * hour, 8 * hour];
    const wait = delays[current.attempts];
    void this.fetch(item, current.attempts === 1).catch(() => {});
    current.attempts++;
    if (wait === undefined) return this.finish(chat);
    current.timer = setTimeout(() => this.attempt(chat), wait);
    current.timer.unref();
  }
  request(item: Entry) {
    if (this.requests.get(item.chat)?.id !== item.message) {
      this.finish(item.chat);
      this.requests.set(item.chat, { id: item.message, last: 0, attempts: 0 });
      this.attempt(item.chat);
    }
    return pending;
  }
  // A primary-device event can arrive before the scheduled retry.
  available() {
    for (const [chat, request] of this.requests)
      if (Date.now() - request.last >= minute) this.attempt(chat);
  }
  close() {
    for (const chat of this.requests.keys()) this.finish(chat);
  }
}
