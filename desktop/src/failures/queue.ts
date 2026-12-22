import { renameSync, writeFileSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { reasons, type Cause, type DesktopFailure } from './contracts';

interface Entry {
  at: number;
  cause: Cause;
  count: number;
  sent?: boolean;
}
const minute = (at: number) => Math.floor(at / 60_000);
const LIMIT = 200;
const BATCH = 50;
const WAIT_FOR_UPGRADE = 60 * 60_000;

function event({ at, cause, count }: Entry): DesktopFailure {
  const [kind, reason] = reasons[cause];
  return { at, kind, reason, count };
}

/** One queue per server and installation. No caller waits for disk or network. */
export class FailureQueue {
  private entries: Entry[] = [];
  private ready = false;
  private dirty = false;
  private saving = false;
  private stopped = false;
  private sending = false;
  private timer?: NodeJS.Timeout;
  private nextAttempt = 0;
  private lastQuit = 0;
  private batchSize = BATCH;

  constructor(private readonly path: string, private readonly post: (body: string) => Promise<number>,
    private readonly supportsFailures: () => Promise<boolean>) {}

  async start(): Promise<void> {
    let saved: Entry[] = [];
    try {
      const data = JSON.parse(await readFile(this.path, 'utf8'));
      if (Number.isSafeInteger(data.lastQuit)) this.lastQuit = data.lastQuit;
      if (Number.isSafeInteger(data.nextAttempt))
        this.nextAttempt = Math.min(data.nextAttempt, Date.now() + WAIT_FOR_UPGRADE);
      for (const row of data.entries.slice(-LIMIT)) {
        if (row && typeof row.cause === 'string' && Object.hasOwn(reasons, row.cause) &&
          Number.isSafeInteger(row.at) && row.at >= 0 && row.at <= 8.64e15 &&
          Number.isSafeInteger(row.count) && row.count > 0 && row.count < Number.MAX_SAFE_INTEGER)
          saved.push({ cause: row.cause, count: row.count, at: row.at, sent: row.sent === true });
      }
    } catch { /* First launch or unreadable diagnostics. */ }
    const quit = Number(await readFile(this.path + '.quit', 'utf8').catch(() => ''));
    const pending = this.entries;
    this.entries = saved;
    // The snapshot and its consumed timestamp are one atomic write. Reopening
    // the app before or after that write cannot double the count.
    const interrupted = Number.isSafeInteger(quit) && quit > 0 && quit <= 8.64e15 && quit !== this.lastQuit;
    if (interrupted) {
      this.lastQuit = quit;
      this.add({ at: quit, cause: 'interrupted', count: 1 });
    }
    for (const entry of pending) this.add(entry);
    this.ready = true;
    if (pending.length || interrupted) this.changed();
    this.schedule();
  }

  // Electron can exit before an async rename completes. Only an actual quit
  // during a confirmed save needs this local timestamp. Delivery waits for launch.
  noteQuit(): void {
    try { writeFileSync(this.path + '.quit', String(Date.now()), { mode: 0o600 }); }
    catch { /* Never interfere with quit. */ }
  }

  report(cause: Cause): void {
    this.add({ cause, at: Date.now(), count: 1 });
    this.changed();
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private add(entry: Entry): void {
    this.entries = this.entries.filter(row => !row.sent || minute(row.at) === minute(entry.at));
    const index = this.entries.findIndex(row => row.cause === entry.cause && minute(row.at) === minute(entry.at));
    const prior = index < 0 ? undefined : this.entries.splice(index, 1)[0];
    // Replace, never mutate, so a late acknowledgment cannot retire a newer count.
    this.entries.push({ at: prior?.at ?? entry.at, cause: entry.cause, count: (prior?.count ?? 0) + entry.count });
    if (this.entries.length > LIMIT) this.entries.shift();
  }

  private changed(): void {
    if (!this.ready) return;
    this.dirty = true;
    if (!this.saving) void this.save();
  }

  private async save(): Promise<void> {
    this.saving = true;
    while (this.dirty) {
      this.dirty = false;
      const tmp = this.path + '.' + randomUUID();
      try {
        await writeFile(tmp, JSON.stringify({ entries: this.entries, nextAttempt: this.nextAttempt, lastQuit: this.lastQuit }), { mode: 0o600, flag: 'wx' });
        // A stopped log can already be deleted. Check and rename in one step, so it cannot come back.
        if (this.stopped) { await unlink(tmp); break; }
        renameSync(tmp, this.path);
      } catch { await unlink(tmp).catch(() => {}); }
    }
    this.saving = false;
  }

  private schedule(): void {
    if (!this.ready || this.timer || this.sending || this.stopped || !this.entries.some(row => !row.sent)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, Math.max(5_000, this.nextAttempt - Date.now()));
    this.timer.unref();
  }

  private async flush(): Promise<void> {
    this.sending = true;
    let delay = 30_000;
    try {
      const batch = this.entries.filter(row => !row.sent).slice(0, this.batchSize);
      const encode = () => JSON.stringify({ version: 1, events: batch.map(event) });
      let body = encode();
      while (Buffer.byteLength(body) > 16 * 1024) {
        batch.pop();
        body = encode();
      }
      const status = await this.post(body);
      if (this.stopped) return;
      if (status >= 200 && status < 300) {
        for (const row of batch) row.sent = true;
        this.batchSize = BATCH;
        delay = 0;
      } else if ([400, 413, 422].includes(status)) {
        // Old homes also return 422 for an unknown kind. Never discard on status alone.
        delay = WAIT_FOR_UPGRADE;
        if (await this.supportsFailures()) {
          if (batch.length > 1) this.batchSize = Math.floor(batch.length / 2);
          else {
            this.entries = this.entries.filter(row => row !== batch[0]);
            this.batchSize = BATCH;
          }
          delay = 0;
        }
      } else if ([404, 405, 501].includes(status)) delay = WAIT_FOR_UPGRADE;
      else if (status === 429) delay = 60_000;
    } catch { /* Retry the same counts. A failed report never creates another. */ }
    finally {
      this.sending = false;
      if (!this.stopped) {
        this.nextAttempt = delay ? Date.now() + delay : 0;
        this.changed();
        this.schedule();
      }
    }
  }
}
