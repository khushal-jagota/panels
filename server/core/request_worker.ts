/** One thread that answers numbered requests. A failed thread rejects its waiters and restarts on demand. */
import { Worker, parentPort, type Transferable, type WorkerOptions } from 'node:worker_threads';

type Numbered<Request> = { id: number; request: Request };
type Reply<Result> = { id: number; result: Result } | { id: number; error: string; code?: string };
interface Waiter<Result> {
  resolve(value: Result): void;
  reject(error: Error): void;
}
export class RequestWorker<Request, Result> {
  private worker: Worker | undefined;
  private sequence = 0;
  private readonly waiting = new Map<number, Waiter<Result>>();
  private readonly module: URL;
  private readonly options: WorkerOptions;

  /** The module calls `answer_requests`. */
  constructor(module: URL, options: WorkerOptions = {}) {
    this.module = module;
    this.options = options;
  }
  ask(request: Request, transfer: Transferable[] = []): Promise<Result> {
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      this.waiting.set(id, { resolve, reject });
      try {
        const worker = this.start();
        worker.postMessage({ id, request } satisfies Numbered<Request>, transfer);
        // The process stays up for a caller that waits, and only then.
        worker.ref();
      } catch (error) {
        this.waiting.delete(id);
        if (this.waiting.size === 0) this.worker?.unref();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.module, { execArgv: [], ...this.options });
    const ended = (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const waiter of this.waiting.values()) waiter.reject(error);
      this.waiting.clear();
    };
    worker.on('message', (reply: Reply<Result>) => {
      const waiter = this.waiting.get(reply.id);
      this.waiting.delete(reply.id);
      if ('error' in reply)
        waiter?.reject(Object.assign(new Error(reply.error), { code: reply.code }));
      else waiter?.resolve(reply.result);
      if (this.waiting.size === 0) worker.unref();
    });
    worker.on('error', ended);
    worker.on('exit', () => ended(new Error('The worker thread stopped.')));
    this.worker = worker;
    return worker;
  }
  async stop(): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    this.worker = undefined;
    for (const waiter of this.waiting.values())
      waiter.reject(new Error('The worker thread stopped.'));
    this.waiting.clear();
    worker.ref();
    await worker.terminate();
  }
}
/** The thread's side: one answer for each request. `moved` names what crosses uncopied. */
export function answer_requests<Request, Result>(
  answer: (request: Request) => Result | Promise<Result>,
  moved: (result: Result) => Transferable[] = () => [],
): void {
  parentPort!.on('message', async ({ id, request }: Numbered<Request>) => {
    let reply: Reply<Result>;
    let transfer: Transferable[] = [];
    try {
      const result = await answer(request);
      reply = { id, result };
      transfer = moved(result);
    } catch (error) {
      reply = {
        id,
        error: error instanceof Error ? error.message : String(error),
        // The caller tells a file that cannot be read from a thread that failed.
        code: (error as NodeJS.ErrnoException).code,
      };
    }
    parentPort!.postMessage(reply, transfer);
  });
}
