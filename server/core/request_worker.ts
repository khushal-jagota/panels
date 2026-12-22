/** One thread that answers numbered requests. A failed thread rejects its waiters and restarts on demand. */
import { Worker, parentPort } from 'node:worker_threads';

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

  /** The module calls `answer_requests`. */
  constructor(module: URL) {
    this.module = module;
  }
  ask(request: Request): Promise<Result> {
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      this.waiting.set(id, { resolve, reject });
      try {
        this.start().postMessage({ id, request } satisfies Numbered<Request>);
      } catch (error) {
        this.waiting.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  private start(): Worker {
    if (this.worker) return this.worker;
    // Node 22.18+ and 24 run this .ts file directly.
    const worker = new Worker(this.module, { execArgv: [] });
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
    });
    worker.on('error', ended);
    worker.on('exit', () => ended(new Error('The worker thread stopped.')));
    // A listener for `message` holds the process open, so this comes after it.
    worker.unref();
    this.worker = worker;
    return worker;
  }
  async stop(): Promise<void> {
    await this.worker?.terminate();
  }
}
/** The thread's side: one answer for each request, in order. */
export function answer_requests<Request, Result>(answer: (request: Request) => Result): void {
  parentPort!.on('message', ({ id, request }: Numbered<Request>) => {
    let reply: Reply<Result>;
    try {
      reply = { id, result: answer(request) };
    } catch (error) {
      reply = {
        id,
        error: error instanceof Error ? error.message : String(error),
        // The caller tells a file that cannot be read from a thread that failed.
        code: (error as NodeJS.ErrnoException).code,
      };
    }
    parentPort!.postMessage(reply);
  });
}
