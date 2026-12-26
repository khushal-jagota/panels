import type { StopOptions } from '../lifecycle/contracts.ts';
import type { Learning } from './learning/learning.ts';
import type { MemoryService } from './service.ts';
import type { WorkingTexts } from './working_text/store.ts';

/** What the server holds: the front, the learning that uses only the front, and the texts for Managers. */
export class Memory {
  readonly front: MemoryService;
  readonly learning: Pick<Learning, keyof Learning>;
  readonly working_texts: Pick<WorkingTexts, 'list' | 'change'>;
  constructor(
    front: MemoryService,
    learning: Pick<Learning, keyof Learning>,
    working_texts: Pick<WorkingTexts, 'list' | 'change'>,
  ) {
    this.front = front;
    this.learning = learning;
    this.working_texts = working_texts;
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
