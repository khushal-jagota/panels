/** Finishes killed or leftover agent processes beside the working agents. */
import { setTimeout as sleep } from 'node:timers/promises';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import { UNSENT_KILL_REPEAT_SECONDS } from '../../../worker_supervision/config.ts';
import type { MachineRunnerContract } from './lifecycle_contracts.ts';

export class MachineCleanupLoop {
  private readonly runner: Pick<MachineRunnerContract, 'repeat_open_cleanups'>;
  private readonly cancellation = new AbortController();
  private task: Promise<void> | undefined;
  private last_failure = '';
  constructor(runner: Pick<MachineRunnerContract, 'repeat_open_cleanups'>) {
    this.runner = runner;
  }
  start(): void {
    this.task ??= this.run();
  }
  private async run(): Promise<void> {
    const { signal } = this.cancellation;
    while (!signal.aborted) {
      await sleep(UNSENT_KILL_REPEAT_SECONDS * 1000, undefined, { signal }).catch(() => {});
      if (signal.aborted) return;
      try {
        await this.runner.repeat_open_cleanups();
        this.last_failure = '';
      } catch (error) {
        // Shutdown closes the supervision that a pass still uses. The same failure logs once.
        if (!signal.aborted && String(error) !== this.last_failure)
          console.warn('Agent process cleanup failed:', error);
        this.last_failure = String(error);
      }
    }
  }
  stop(options: StopOptions): Promise<void> {
    this.cancellation.abort();
    return observe_shutdown(this.settled(), options, 'Agent process cleanup remains unfinished.');
  }
  async settled(): Promise<void> {
    await this.task;
  }
}
