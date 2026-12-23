import { AsyncLocalStorage } from 'node:async_hooks';
import { observe_shutdown } from '../conversation/shutdown.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { monotonic_seconds, SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import type {
  InspectionContext,
  WorkerCgroupPrimitives,
  WorkerProcessPrimitives,
  WorkerJobPrimitives,
} from './contracts.ts';
import { CLEANUP_REPEAT_SECONDS, UNSENT_KILL_REPEAT_SECONDS } from './config.ts';
import { FreshProcessObservations, SharedProcessObserver } from './observation.ts';
export class WorkerSupervisionRuntime {
  readonly primitives: WorkerProcessPrimitives;
  readonly cgroups: WorkerCgroupPrimitives | undefined;
  readonly jobs: WorkerJobPrimitives | undefined;
  /** A process record keeps the same Ticket for the lifetime of its unique path. */
  readonly record_tickets = new Map<
    string,
    { ticket_id: string; child_id?: string | null; incarnation?: string | null }
  >();
  // The retired receipt cannot gain new processes after migration.
  readonly legacy_processes = new Map<string, 'live' | 'gone' | 'unknown'>();
  readonly active_jobs = new Set<string>();
  /** Records whose cleanup is still open, with the time of the next try. */
  readonly unfinished = new Map<string, { readonly delay: number; readonly due: number }>();
  /** Records that a stop asked to end and could not. Their launcher lives, and they still end. */
  readonly stop_requests = new Set<string>();
  /** Source children whose kill the system accepted, also when their driver still waits. */
  readonly killed_children = new Set<string>();
  readonly clock: () => number;
  readonly fresh: FreshProcessObservations;
  readonly observer: SharedProcessObserver;
  readonly #operations = new Set<Promise<unknown>>();
  #closed = false;
  #closing: Promise<void> | null = null;
  readonly #scope = new AsyncLocalStorage<{ active: boolean }>();
  constructor(options: {
    primitives: WorkerProcessPrimitives;
    cgroups?: WorkerCgroupPrimitives;
    jobs?: WorkerJobPrimitives;
    clock?: () => number;
  }) {
    this.primitives = options.primitives;
    this.cgroups = options.cgroups;
    this.jobs = options.jobs;
    this.clock = options.clock ?? (() => performance.now() / 1000);
    this.fresh = new FreshProcessObservations(this.clock);
    this.observer = new SharedProcessObserver((deadline) => this.context(deadline), this.clock);
  }
  /** An accepted kill needs only a look now and then. An unsent one repeats soon at first. */
  clean_up_later(path: string, killed: boolean): void {
    const previous = this.unfinished.get(path)?.delay;
    const delay = killed
      ? CLEANUP_REPEAT_SECONDS
      : Math.min(CLEANUP_REPEAT_SECONDS, previous ? previous * 2 : UNSENT_KILL_REPEAT_SECONDS);
    this.unfinished.set(path, { delay, due: this.clock() + delay });
  }
  get closed(): boolean {
    return this.#closed;
  }
  async context(deadline: number): Promise<InspectionContext> {
    if (this.#closed && !this.#scope.getStore()?.active)
      throw new Error('Process supervision is closed');
    const host = await this.primitives.host_boot(deadline);
    if (!host.host || !host.boot) throw new Error('Worker host and boot identity are unavailable');
    return { primitives: this.primitives, host };
  }
  operation<T>(operation: () => Promise<T>): Promise<T> {
    const parent = this.#scope.getStore();
    if (this.#closed && !parent?.active)
      return Promise.reject(new Error('Process supervision is closed'));
    const token = parent?.active ? parent : { active: true };
    const task = this.#scope.run(token, () => Promise.resolve().then(operation));
    this.#operations.add(task);
    void task
      .finally(() => {
        if (token !== parent) token.active = false;
        this.#operations.delete(task);
      })
      .catch(() => {});
    return task;
  }
  get shutdown_settled(): Promise<void> {
    return this.#closing ?? Promise.resolve();
  }
  close(
    options: StopOptions = { deadline: monotonic_seconds() + SHUTDOWN_GRACE_SECONDS },
  ): Promise<void> {
    if (this.#closing === null) {
      this.#closed = true;
      this.#closing = this.#close_owned();
    }
    return observe_shutdown(
      this.#closing,
      options,
      'Worker supervision metadata remains unsettled',
    );
  }
  async #close_owned(): Promise<void> {
    await this.observer.close();
    while (this.#operations.size) await Promise.allSettled([...this.#operations]);
    await this.fresh.close();
  }
}
