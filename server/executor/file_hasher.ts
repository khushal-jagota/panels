/** Owns the home's file hashing thread. */
import { RequestWorker } from '../core/request_worker.ts';

export class FileHasher {
  private readonly thread = new RequestWorker<number, readonly [string, number]>(
    new URL('./file_hash_worker.ts', import.meta.url),
  );

  /** The caller retains the open file descriptor until this promise settles. */
  digest(fd: number): Promise<readonly [string, number]> {
    return this.thread.ask(fd);
  }
  stop(): Promise<void> {
    return this.thread.stop();
  }
}
