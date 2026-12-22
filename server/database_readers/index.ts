/** The one owner of the threads that read the database. The main line keeps every write. */
import { Worker } from 'node:worker_threads';
import { PlannerError } from '../core/contracts.ts';
import type { CheckpointResult, Database } from '../core/database/contracts.ts';
import { journal } from '../core/slow_tasks.ts';
import {
  LOG_CHECK_INTERVAL_MS,
  LOG_GAP_PAGES,
  LONG_READER_HEAP_MB,
  LONG_READER_PAUSE_MS,
  SHORT_READER_HEAP_MB,
  SHORT_READER_PAUSE_MS,
} from './configuration.ts';
import type { ReadJob, ReadLane, ReadReply } from './contracts.ts';
import { answer, type ReadInput, type ReadName } from './reads.ts';

interface Waiting {
  job: ReadJob;
  resolve(body: Buffer): void;
  reject(error: Error): void;
}
/** Runs one read at a time. If its thread dies, only that read fails, and a new thread starts. */
class Reader {
  readonly #path: string;
  readonly #heap_mb: number;
  readonly #waiting: Waiting[] = [];
  #thread: Worker | undefined;
  #running: Waiting | undefined;
  #paused = false;
  #closing = false;
  #on_free: (() => void) | undefined;

  constructor(path: string, heap_mb: number) {
    this.#path = path;
    this.#heap_mb = heap_mb;
  }
  /** Resolves when the thread can read. */
  start(): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    void promise.catch(() => {});
    const thread = new Worker(new URL('./reader_thread.ts', import.meta.url), {
      workerData: { path: this.#path },
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: this.#heap_mb },
    });
    thread.unref();
    this.#thread = thread;
    let ready = false;
    let failure = new Error('A database reader stopped');
    thread.on('message', (message: 'ready' | ReadReply) => {
      if (message === 'ready') {
        ready = true;
        resolve();
      } else this.#finish(message);
    });
    thread.on('error', (cause) => (failure = new Error('A database reader failed', { cause })));
    thread.on('exit', () => {
      this.#thread = undefined;
      reject(failure);
      if (!this.#closing) {
        console.error(failure);
        // A thread that never got ready starts again only for the next read, not in a loop.
        if (ready) void this.start();
      }
      if (this.#running) this.#finish({ fault: failure });
    });
    return promise;
  }
  run(job: ReadJob): Promise<Buffer> {
    if (this.#closing) return Promise.reject(new Error('The database readers are closed'));
    return new Promise((resolve, reject) => {
      this.#waiting.push({ job, resolve, reject });
      this.#next();
    });
  }
  #next(): void {
    if (this.#running) return;
    this.#on_free?.();
    if (this.#paused) return;
    this.#running = this.#waiting.shift();
    if (!this.#running) return;
    if (!this.#thread) void this.start();
    this.#thread!.postMessage(this.#running.job);
  }
  #finish(reply: ReadReply): void {
    const { resolve, reject } = this.#running!;
    this.#running = undefined;
    if ('body' in reply) resolve(Buffer.from(reply.body.buffer));
    else if ('refusal' in reply) {
      const { code, message, detail } = reply.refusal;
      reject(new PlannerError(code, message, detail));
    } else reject(reply.fault as Error);
    this.#next();
  }
  /** Start no new read. True when the current one ended within the limit. */
  pause(limit_ms: number): Promise<boolean> {
    this.#paused = true;
    if (!this.#running) return Promise.resolve(true);
    return new Promise((resolve) => {
      const settle = (free: boolean) => {
        clearTimeout(timer);
        this.#on_free = undefined;
        resolve(free);
      };
      const timer = setTimeout(() => settle(false), limit_ms);
      this.#on_free = () => settle(true);
    });
  }
  resume(): void {
    this.#paused = false;
    this.#next();
  }
  /** The requests ended before this. A read that still runs ends first. */
  async close(): Promise<void> {
    this.#closing = true;
    for (const { reject } of this.#waiting.splice(0))
      reject(new Error('The database readers are closed'));
    const thread = this.#thread;
    if (!thread) return;
    const exited = new Promise<void>((resolve) => thread.once('exit', () => resolve()));
    thread.ref();
    thread.postMessage('close');
    await exited;
  }
}

export class DatabaseReaders {
  readonly #lanes: Record<ReadLane, Reader>;
  readonly #checkpoint: () => CheckpointResult;
  #log_check: ReturnType<typeof setTimeout> | undefined;
  #gap: Promise<void> | undefined;
  #closing = false;

  /** `checkpoint` is the PASSIVE one of the writer. It waits for no reader. */
  constructor(path: string, checkpoint: () => CheckpointResult) {
    this.#lanes = {
      short: new Reader(path, SHORT_READER_HEAP_MB),
      long: new Reader(path, LONG_READER_HEAP_MB),
    };
    this.#checkpoint = checkpoint;
  }
  async start(): Promise<void> {
    this.#check_log_later();
    await Promise.all([this.#lanes.short.start(), this.#lanes.long.start()]);
  }
  #check_log_later(): void {
    if (this.#closing) return;
    this.#log_check = setTimeout(() => {
      this.#gap = this.leave_log_gap()
        .catch((error: unknown) => console.error('The database log check failed', error))
        .finally(() => this.#check_log_later());
    }, LOG_CHECK_INTERVAL_MS);
    this.#log_check.unref();
  }
  run<Name extends ReadName>(name: Name, input: ReadInput<Name>, lane: ReadLane): Promise<Buffer> {
    return this.#lanes[lane].run({ name, input });
  }
  /**
   * SQLite starts its log again only at a moment when no read uses it. Reads that always overlap
   * never leave one, and the log grows. So a full log gets a short gap between reads. The main line
   * never waits: if a read is too slow, or a backup reads too, the next check tries again.
   */
  async leave_log_gap(limit_pages = LOG_GAP_PAGES): Promise<void> {
    if (this.#checkpoint().log < limit_pages) return;
    const { short, long } = this.#lanes;
    const began = performance.now();
    let held_ms = 0,
      complete = false;
    try {
      if ((await long.pause(LONG_READER_PAUSE_MS)) && (await short.pause(SHORT_READER_PAUSE_MS))) {
        const started = performance.now();
        const { log, checkpointed } = this.#checkpoint();
        held_ms = performance.now() - started;
        complete = log === checkpointed;
      }
    } finally {
      long.resume();
      short.resume();
    }
    journal({
      kind: 'log_gap',
      complete,
      ms: Math.round(held_ms),
      reads_waited_ms: Math.round(performance.now() - began),
    });
  }
  async close(): Promise<void> {
    this.#closing = true;
    clearTimeout(this.#log_check);
    await this.#gap;
    await Promise.all([this.#lanes.short.close(), this.#lanes.long.close()]);
  }
}

/** Answer from a reader thread. With the readers off, the same function runs on the main line. */
export async function read_answer<Name extends ReadName>(
  services: { database: Database; readers?: DatabaseReaders },
  name: Name,
  input: ReadInput<Name>,
  lane: ReadLane,
): Promise<Buffer> {
  if (services.readers) return services.readers.run(name, input, lane);
  return Buffer.from(services.database.read((sql) => answer(sql, name, input)).buffer);
}
