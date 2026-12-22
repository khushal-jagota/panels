/** Machine code stays up beside a process that it cannot stop, so it repeats that stop here. */
import { setTimeout as sleep } from 'node:timers/promises';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type { MachineRunnerContract } from './lifecycle_contracts.ts';
import { UNPROVEN_STOP_RETRY_SECONDS } from './configuration.ts';

export class MachineUnprovenStops {
  private readonly runner: Pick<MachineRunnerContract, 'repeat_unproven_stops'>;
  private readonly cancellation = new AbortController();
  private task: Promise<void> | undefined;
  private last_failure = '';
  constructor(runner: Pick<MachineRunnerContract, 'repeat_unproven_stops'>) {
    this.runner = runner;
  }
  start(): void {
    this.task ??= this.run();
  }
  private async run(): Promise<void> {
    const { signal } = this.cancellation;
    while (!signal.aborted) {
      await sleep(UNPROVEN_STOP_RETRY_SECONDS * 1000, undefined, { signal }).catch(() => {});
      if (signal.aborted) return;
      try {
        await this.runner.repeat_unproven_stops();
        this.last_failure = '';
      } catch (error) {
        // Shutdown closes the supervision that a pass still uses. The same failure logs once.
        if (!signal.aborted && String(error) !== this.last_failure)
          console.warn('Repeated agent stop failed:', error);
        this.last_failure = String(error);
      }
    }
  }
  stop(options: StopOptions): Promise<void> {
    this.cancellation.abort();
    return observe_shutdown(this.settled(), options, 'A repeated agent stop remains unfinished.');
  }
  async settled(): Promise<void> {
    await this.task;
  }
}
