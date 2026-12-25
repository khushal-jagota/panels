import type { StopOptions } from '../lifecycle/contracts.ts';
import type { Learning } from './learning/learning.ts';
import type { MemoryService } from './service.ts';

/** What the server holds: the front, and the learning that uses only the front. */
export class Memory {
  readonly front: MemoryService;
  readonly learning: Pick<Learning, keyof Learning>;
  constructor(front: MemoryService, learning: Pick<Learning, keyof Learning>) {
    this.front = front;
    this.learning = learning;
  }
  start(): void {
    this.front.start();
    if (this.front.available) this.learning.start();
  }
  async close(stop: StopOptions): Promise<void> {
    await Promise.all([this.front.close(stop), this.learning.close()]);
  }
  settled(): Promise<void> {
    return this.front.settled();
  }
}
