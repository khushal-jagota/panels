import { rm } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';

/** Keeps the thread that speaks with GitHub. It starts at the first use, and again if it stops. */
export class GitHubOutgoing {
  private ready: Promise<void> | null = null;
  private worker: Worker | null = null;
  private closed = false;
  private readonly socket: string;
  constructor(socket: string) {
    this.socket = socket;
  }
  address = async (): Promise<{ socketPath: string }> => {
    if (this.closed) throw new Error('GitHub access is stopping.');
    this.ready ??= this.start();
    await this.ready;
    return { socketPath: this.socket };
  };
  private async start(): Promise<void> {
    try {
      await rm(this.socket, { force: true });
      const worker = (this.worker = new Worker(new URL('./outgoing_thread.ts', import.meta.url), {
        workerData: { socket: this.socket },
      }));
      await new Promise<void>((resolve, reject) => {
        worker.once('message', () => resolve());
        worker.on('error', reject);
        worker.once('exit', () => {
          this.ready = null;
          reject(new Error('The thread for GitHub stopped.'));
        });
      });
    } catch (error) {
      this.ready = null;
      throw error;
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.worker?.terminate();
    await rm(this.socket, { force: true });
  }
}
