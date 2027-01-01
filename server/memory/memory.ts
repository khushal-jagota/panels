import { Signal } from '../core/changes/index.ts';
import type { PastWork } from './learning/past_work.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { Learning } from './learning/learning.ts';
import type { MemoryService } from './service.ts';
import type { WorkingTextStore } from './working_text/store.ts';

/** What the server holds: the front, the learning that uses only the front, and the text for Managers. */
export class Memory {
  readonly front: MemoryService;
  readonly learning: Omit<Learning, 'drain' | 'imported'>;
  readonly working_text: Pick<WorkingTextStore, 'read' | 'change'>;
  readonly past?: PastWork;
  /** Another agent, account or model works for the memory from now on. */
  readonly agents_changed = new Signal();
  readonly #changes: Pick<Signal, 'subscribe'> | undefined;
  #agents_in_use = '';
  #unsubscribe = () => {};
  constructor(
    front: MemoryService,
    learning: Omit<Learning, 'drain' | 'imported'>,
    working_text: Pick<WorkingTextStore, 'read' | 'change'>,
    past?: PastWork,
    changes?: Pick<Signal, 'subscribe'>,
  ) {
    this.front = front;
    this.past = past;
    this.learning = learning;
    this.working_text = working_text;
    this.#changes = changes;
  }
  start(): void {
    this.front.start();
    if (this.front.available) this.past?.resume();
    if (this.front.available) this.learning.start();
    if (!this.#changes || !this.front.available) return;
    this.#agents_in_use = this.front.agents_in_use;
    this.#unsubscribe = this.#changes.subscribe(() => this.#look());
  }
  /** A new default account and a removed account change the agents too, so this looks at each change. */
  #look(): void {
    const { agents_in_use } = this.front;
    if (agents_in_use === this.#agents_in_use) return;
    this.#agents_in_use = agents_in_use;
    this.front.agents_changed();
    this.learning.agents_changed();
    this.agents_changed.emit();
  }
  async close(stop: StopOptions): Promise<void> {
    this.#unsubscribe();
    this.past?.stop();
    await Promise.all([this.front.close(stop), this.learning.close(), this.past?.settled()]);
  }
  settled(): Promise<void> {
    return Promise.all([this.front.settled(), this.past?.settled()]).then(() => {});
  }
}
