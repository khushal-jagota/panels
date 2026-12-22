import { join } from 'node:path';
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import {
  MACHINE_FAILURES,
  type FailureRecord,
  type ReportFailure,
} from '../../../failure_records/contracts.ts';
import {
  FAILURE_GROUP_MS,
  FAILURE_QUEUE_LIMIT,
  FAILURE_RETRY_MS,
  FAILURE_SEND_MS,
  MAX_CLIENT_EVENTS_PER_BATCH,
  MAX_CLIENT_EVENT_BYTES,
} from '../../../failure_records/configuration.ts';
import { safe_reason } from '../../../failure_records/reason.ts';

interface Entry extends FailureRecord {
  sent?: boolean;
}
type SendBatch = (body: Buffer) => Promise<number>;

/** No caller waits on disk or HTTP. Only one snapshot write and one batch can be in flight. */
export class MachineFailures {
  private readonly path: string;
  private readonly send: SendBatch;
  private entries: Entry[] = [];
  private ready = false;
  private stopped = false;
  private saving = false;
  private dirty = false;
  private timer?: NodeJS.Timeout;
  private sending = false;
  constructor(root: string, send: SendBatch) {
    this.path = join(root, 'failure-records.json');
    this.send = send;
  }
  async start() {
    const at = Date.now();
    try {
      const data = JSON.parse(await readFile(this.path, 'utf8'));
      const recent: Entry[] = [];
      for (const row of data.entries.slice(-FAILURE_QUEUE_LIMIT)) {
        if (
          !row ||
          !Number.isSafeInteger(row.at) ||
          row.at < 0 ||
          row.at > 8.64e15 ||
          typeof row.kind !== 'string' ||
          !Object.hasOwn(MACHINE_FAILURES, row.kind) ||
          typeof row.reason !== 'string' ||
          !safe_reason(row.reason) ||
          !Number.isSafeInteger(row.count) ||
          row.count < 1 ||
          row.count === Number.MAX_SAFE_INTEGER
        )
          continue;
        recent.push({
          at: row.at,
          kind: row.kind,
          reason: safe_reason(row.reason),
          count: row.count,
          sent: row.sent === true,
        });
      }
      const pending = this.entries;
      this.entries = recent;
      this.add(
        'service_restarted',
        data.stopped
          ? 'Service started after a stop'
          : 'Previous service ended without a stop record',
        at,
      );
      for (const row of pending) this.add(row.kind, row.reason, row.at, row.count);
    } catch {
      // First launch or an unreadable diagnostic file. Neither prevents startup.
    }
    this.ready = true;
    this.changed();
  }
  readonly report: ReportFailure = (kind, reason) => {
    const clean = safe_reason(reason);
    if (!this.add(kind, clean, Date.now())) console.warn(kind, clean);
    this.changed();
  };
  stop(code: number) {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    const reason =
      code === 143
        ? 'Received SIGTERM'
        : code === 130
          ? 'Received SIGINT'
          : code === 0
            ? 'Orderly shutdown requested'
            : 'Service exit code ' + code;
    this.add('service_stopped', reason, Date.now());
    this.changed();
  }
  private add(kind: Entry['kind'], reason: string, at: number, count = 1) {
    const minute = at - (at % FAILURE_GROUP_MS);
    this.entries = this.entries.filter((row) => !row.sent || row.at >= minute);
    const index = this.entries.findIndex(
      (row) =>
        row.kind === kind &&
        row.reason === reason &&
        row.at >= minute &&
        row.at < minute + FAILURE_GROUP_MS,
    );
    const previous = index < 0 ? undefined : this.entries.splice(index, 1)[0];
    this.entries.push({
      kind,
      reason,
      at: previous?.at ?? at,
      count: (previous?.count ?? 0) + count,
    });
    if (this.entries.length > FAILURE_QUEUE_LIMIT) this.entries.shift();
    return previous !== undefined;
  }
  private changed() {
    if (!this.ready) return;
    this.dirty = true;
    if (!this.saving) void this.save();
    this.schedule(FAILURE_SEND_MS);
  }
  private async save() {
    this.saving = true;
    while (this.dirty) {
      this.dirty = false;
      const tmp = this.path + '.' + randomUUID();
      try {
        await writeFile(tmp, JSON.stringify({ entries: this.entries, stopped: this.stopped }), {
          mode: 0o600,
          flag: 'wx',
        });
        await rename(tmp, this.path);
      } catch {
        await unlink(tmp).catch(() => {});
      }
    }
    this.saving = false;
  }
  private schedule(delay: number) {
    if (this.timer || this.sending || this.stopped || !this.entries.some((e) => !e.sent)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, delay);
    this.timer.unref();
  }
  private async flush() {
    this.sending = true;
    let delay = FAILURE_RETRY_MS;
    try {
      const batch = this.entries.filter((e) => !e.sent).slice(0, MAX_CLIENT_EVENTS_PER_BATCH);
      const encode = () =>
        Buffer.from(
          JSON.stringify({
            version: 1,
            events: batch.map(({ at, kind, reason, count }) => ({ at, kind, reason, count })),
          }),
        );
      let body = encode();
      while (body.length > MAX_CLIENT_EVENT_BYTES) {
        batch.pop();
        body = encode();
      }
      const status = await this.send(body);
      if (status >= 200 && status < 300) {
        // Repeats replace their entry. An acknowledgment covers only the exact snapshot.
        for (const row of batch) row.sent = true;
        this.changed();
        delay = FAILURE_SEND_MS;
      } else if (status === 429) delay = 60_000;
    } catch {
      // The next attempt reuses the saved counts. Never report a failed report.
    } finally {
      this.sending = false;
      this.schedule(delay);
    }
  }
}
