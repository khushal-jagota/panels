import type { PastWork } from './learning/past_work.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { Learning } from './learning/learning.ts';
import type { MemoryService } from './service.ts';
import type { WorkingTextStore } from './working_text/store.ts';

/** What the server holds: the front, the learning that uses only the front, and the text for Managers. */
export class Memory {
  readonly front: MemoryService;
  readonly learning: Omit<Learning, 'drain' | 'imported' | 'wake_for_browser'>;
  readonly working_text: Pick<WorkingTextStore, 'read' | 'change'>;
  readonly past?: PastWork;
  constructor(
    front: MemoryService,
    learning: Omit<Learning, 'drain' | 'imported' | 'wake_for_browser'>,
    working_text: Pick<WorkingTextStore, 'read' | 'change'>,
    past?: PastWork,
  ) {
    this.front = front;
    this.past = past;
    this.learning = learning;
    this.working_text = working_text;
  }
  start(): void {
    this.front.start();
    if (this.front.available) this.past?.resume();
    if (this.front.available) this.learning.start();
  }
  async close(stop: StopOptions): Promise<void> {
    this.past?.stop();
    await Promise.all([this.front.close(stop), this.learning.close(), this.past?.settled()]);
  }
  settled(): Promise<void> {
    return Promise.all([this.front.settled(), this.past?.settled()]).then(() => {});
  }
}
