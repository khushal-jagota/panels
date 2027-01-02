/** The one owner of the threads that read the database. The main line keeps every write. */
import { PlannerError } from '../core/contracts.ts';
import type { CheckpointResult, Database } from '../core/database/contracts.ts';
import { observe_promise } from '../core/promise_observer.ts';
import { RequestWorker } from '../core/request_worker.ts';
import { journal } from '../core/slow_tasks.ts';
import {
  LOG_CHECK_INTERVAL_MS,
  LOG_GAP_PAGES,
  CONVERSATION_READER_HEAP_MB,
  LONG_READER_HEAP_MB,
  LONG_READER_PAUSE_MS,
  SHORT_READER_HEAP_MB,
  SHORT_READER_PAUSE_MS,
} from './configuration.ts';
import type { ReadJob, ReadLane, ReadReply } from './contracts.ts';
import { answer, type ReadInput, type ReadName } from './reads.ts';

interface Waiting {
  job: ReadJob;
  /** Aborted when the caller left. Nobody needs the answer then. */
  gone: AbortSignal | undefined;
  resolve(body: Buffer): void;
  reject(error: Error): void;
}
/** Runs one read at a time. If its thread dies, only that read fails, and the next one starts a new
 * thread. */
class Reader {
  readonly #thread: RequestWorker<ReadJob | 'ready', ReadReply>;
  readonly #waiting: Waiting[] = [];
  readonly #rests: boolean;
  #current: Promise<void> | undefined;
  #paused = false;
  #sealed = false;

  /** With `rests`, the thread ends after each read, and a stop does not wait for the read. */
  constructor(path: string, heap_mb: number, rests = false) {
    this.#rests = rests;
    this.#thread = new RequestWorker(new URL('./reader_thread.ts', import.meta.url), {
      workerData: { path, cacheSizeKiB: rests ? undefined : 65536 },
      resourceLimits: { maxOldGenerationSizeMb: heap_mb },
    });
  }
  /** Resolves when the thread can read. */
  async start(): Promise<void> {
    if (this.#rests) return;
    await this.#thread.ask('ready');
  }
  run(job: ReadJob, gone?: AbortSignal): Promise<Buffer> {
    if (this.#sealed) return Promise.reject(stopping());
    return new Promise((resolve, reject) => {
      this.#waiting.push({ job, gone, resolve, reject });
      this.#next();
    });
  }
  #next(): void {
    if (this.#current || this.#paused) return;
    let next = this.#waiting.shift();
    while (next?.gone?.aborted) {
      next.reject(new PlannerError('caller_left', 'The caller left before this read began'));
      next = this.#waiting.shift();
    }
    if (!next) return;
    const { job, resolve, reject } = next;
    this.#current = this.#thread
      .ask(job)
      .then((reply) => resolve(body_of(reply)))
      .catch(reject)
      .then(() => (this.#rests ? this.#thread.stop() : undefined))
      .finally(() => {
        this.#current = undefined;
        this.#next();
      });
  }
  /** Start no new read. True when the current one ended within the limit. */
  async pause(limit_ms: number): Promise<boolean> {
    this.#paused = true;
    if (!this.#current) return true;
    return (await observe_promise(this.#current, limit_ms)).completed;
  }
  resume(): void {
    this.#paused = false;
    this.#next();
  }
  /** Refuse the reads that wait and each new one. The one that runs still answers. */
  seal(): void {
    this.#sealed = true;
    for (const { reject } of this.#waiting.splice(0)) reject(stopping());
  }
  async close(): Promise<void> {
    this.seal();
    if (this.#rests) await this.#thread.stop();
    await this.#current;
    await this.#thread.stop();
  }
}
/** The command line shows these words to an agent, so they say what to do. */
function stopping(): PlannerError {
  return new PlannerError(
    'server_stopping',
    'The server is stopping, so it did not run this read. Try again when the server is back.',
  );
}
/** The finished answer, or the error of the read as the main line would throw it. */
function body_of(reply: ReadReply): Buffer {
  if (reply === 'ready') throw new Error('A reader answered a read with its start');
  if ('body' in reply) return Buffer.from(reply.body.buffer);
  if ('fault' in reply) {
    const { error, code } = reply.fault;
    throw code === undefined ? error : Object.assign(error, { code });
  }
  const { code, message, detail } = reply.refusal;
  throw new PlannerError(code, message, detail);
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
      conversation: new Reader(path, CONVERSATION_READER_HEAP_MB),
      long: new Reader(path, LONG_READER_HEAP_MB),
      month: new Reader(path, LONG_READER_HEAP_MB, true),
    };
    this.#checkpoint = checkpoint;
  }
  async start(): Promise<void> {
    this.#check_log_later();
    await Promise.all(Object.values(this.#lanes).map((reader) => reader.start()));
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
  run<Name extends ReadName>(
    name: Name,
    input: ReadInput<Name>,
    lane: ReadLane,
    gone?: AbortSignal,
  ): Promise<Buffer> {
    return this.#lanes[lane].run({ name, input }, gone);
  }
  /**
   * SQLite starts its log again only at a moment when no read uses it. Reads that always overlap
   * never leave one, and the log grows. So a full log gets a short gap between reads. The main line
   * never waits: if a read is too slow, or a backup reads too, the next check tries again.
   */
  async leave_log_gap(limit_pages = LOG_GAP_PAGES): Promise<void> {
    if (this.#checkpoint().log < limit_pages) return;
    const { short, conversation, long, month } = this.#lanes;
    const began = performance.now();
    let held_ms = 0,
      complete = false;
    try {
      if (
        (await month.pause(LONG_READER_PAUSE_MS)) &&
        (await long.pause(LONG_READER_PAUSE_MS)) &&
        (await conversation.pause(LONG_READER_PAUSE_MS)) &&
        (await short.pause(SHORT_READER_PAUSE_MS))
      ) {
        const started = performance.now();
        const { log, checkpointed } = this.#checkpoint();
        held_ms = performance.now() - started;
        complete = log === checkpointed;
      }
    } finally {
      month.resume();
      long.resume();
      conversation.resume();
      short.resume();
    }
    journal({
      kind: 'log_gap',
      complete,
      ms: Math.round(held_ms),
      reads_waited_ms: Math.round(performance.now() - began),
    });
  }
  /** A stop calls this first. If the line kept its reads, the stop would wait for all of them. */
  seal(): void {
    for (const reader of Object.values(this.#lanes)) reader.seal();
  }
  async close(): Promise<void> {
    this.#closing = true;
    clearTimeout(this.#log_check);
    await this.#gap;
    await Promise.all(Object.values(this.#lanes).map((reader) => reader.close()));
  }
}

/** Answer from a reader thread. With the readers off, the same function runs on the main line. */
export async function read_answer<Name extends ReadName>(
  services: { database: Database; readers?: DatabaseReaders },
  name: Name,
  input: ReadInput<Name>,
  lane: ReadLane,
  /** Aborted when the caller left. A read that still waits for its turn then never runs. */
  gone?: AbortSignal,
): Promise<Buffer> {
  if (services.readers) return services.readers.run(name, input, lane, gone);
  return Buffer.from(answer(services.database, name, input).buffer);
}
