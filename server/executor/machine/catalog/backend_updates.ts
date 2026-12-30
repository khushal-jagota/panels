import { randomUUID } from 'node:crypto';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import type {
  BackendUpdateResult,
  InstallProgress,
} from '../../../conversation/snapshot/contracts.ts';
import type { BackendLaunchGuard } from '../runner/backend_launch_guard.ts';

interface Job {
  readonly id: string;
  /** Requests for the same program while this job runs. */
  readonly asked: Set<string>;
  readonly install: boolean;
  readonly cancel: AbortController;
  readonly queued: PromiseWithResolvers<void>;
  workers?: () => number;
  progress?: InstallProgress;
  result?: BackendUpdateResult;
}
const cancelled: BackendUpdateResult = {
  outcome: 'cancelled',
  detail: 'Update cancelled. No files changed.',
  output_tail: '',
};

/** The executor owns the work after admission. Neither an HTTP timeout nor
 * leaving Settings cancels it. Only a queued job can accept a cancellation. */
export class BackendUpdates {
  private readonly jobs = new Map<string, Job>();
  private readonly tasks = new Set<Promise<BackendUpdateResult>>();
  private readonly guard: BackendLaunchGuard;
  private readonly changed?: (key: BackendInstanceId, signal: AbortSignal) => Promise<void>;
  constructor(
    guard: BackendLaunchGuard,
    changed?: (key: BackendInstanceId, signal: AbortSignal) => Promise<void>,
  ) {
    this.guard = guard;
    this.changed = changed;
  }
  status(key: string, id?: string): BackendUpdateResult | undefined {
    const job = this.jobs.get(key);
    if (!job || (id && job.id !== id && !job.asked.has(id))) return;
    if (job.result) return id ? job.result : undefined;
    const workers = job.workers?.() ?? 0;
    return {
      outcome: 'queued',
      update_id: job.id,
      workers,
      ...(job.progress ? { progress: job.progress } : {}),
      output_tail: '',
      detail: workers
        ? `Update waiting for ${workers} task${workers === 1 ? '' : 's'}`
        : job.install
          ? 'Installing…'
          : 'Updating…',
    };
  }
  /** The agent is on the machine, whoever put it there. An old failure says nothing any more. */
  found(key: string): void {
    if (this.install_failure(key) !== undefined) this.jobs.delete(key);
  }
  /** Why the last install of this agent failed, for a page that did not see it. Memory only. */
  install_failure(key: string): string | undefined {
    const job = this.jobs.get(key);
    return job?.install && job.result?.outcome === 'failed' ? job.result.detail : undefined;
  }
  cancel(key: string, id: string) {
    const job = this.jobs.get(key);
    if (!job || job.id !== id || !job.workers || job.result) return false;
    job.cancel.abort();
    return true;
  }
  private async change_program<T>(change: () => Promise<T>): Promise<T> {
    const finish = this.guard.begin_program_change();
    if (!finish) throw new Error('Try again after the machine restarts.');
    try {
      return await change();
    } finally {
      finish();
    }
  }
  async start(
    key: BackendInstanceId,
    signal: AbortSignal,
    update: (
      signal: AbortSignal,
      progress: (value: InstallProgress | undefined) => void,
    ) => Promise<BackendUpdateResult>,
    /** The page's own number for an install. Asked again with it, the machine answers for that
     * install and starts no second one. So a page that lost an answer only repeats its question. */
    install_id?: string,
    update_id?: string,
  ): Promise<BackendUpdateResult> {
    const install = install_id !== undefined;
    const request_id = install_id ?? update_id;
    const known = request_id ? this.status(key, request_id) : undefined;
    if (known) return known;
    const active = this.status(key);
    if (active) {
      if (request_id) this.jobs.get(key)!.asked.add(request_id);
      return active;
    }
    const job: Job = {
      id: request_id ?? randomUUID(),
      asked: new Set(),
      install,
      cancel: new AbortController(),
      queued: Promise.withResolvers<void>(),
    };
    // An install can take minutes, so its page asks again and no request waits for it.
    if (install) job.queued.resolve();
    this.jobs.set(key, job);
    let queued = false;
    const task = (async () => {
      let result: BackendUpdateResult;
      try {
        const run = () =>
          update(AbortSignal.any([signal, job.cancel.signal]), (value) => {
            job.progress = value;
          });
        result = install ? await this.change_program(run) : await run();
      } catch {
        result = job.cancel.signal.aborted
          ? cancelled
          : {
              outcome: 'failed',
              detail: `The machine could not complete the ${install ? 'install' : 'update'}.`,
              output_tail: '',
            };
      }
      job.result = result;
      if (queued && !signal.aborted && !job.cancel.signal.aborted)
        await this.changed?.(key, signal).catch(() =>
          console.warn('Could not report a backend update.'),
        );
      return result;
    })();
    this.tasks.add(task);
    void task.then(() => this.tasks.delete(task));
    return Promise.race([
      task,
      job.queued.promise.then(() => {
        queued = true;
        return this.status(key, job.id)!;
      }),
    ]);
  }
  async write_program<T>(
    key: string,
    signal: AbortSignal,
    write: () => Promise<T>,
    beside: boolean,
  ) {
    if (beside) return this.change_program(write);
    const job = this.jobs.get(key);
    return this.guard.write_when_idle(
      key,
      signal,
      () => {
        if (job) delete job.workers;
        return this.change_program(write);
      },
      (workers) => {
        if (job && !job.result) {
          job.workers = workers;
          job.queued.resolve();
        }
      },
    );
  }
  async settled() {
    await Promise.allSettled([...this.tasks]);
  }
}
