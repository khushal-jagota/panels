/** Machine-local exclusion for updates that replace the files a backend still uses. */
import type {
  SpawnOptions,
  SpawnOptionsWithoutStdio,
  ChildProcess,
  ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { observe_promise } from '../../../core/promise_observer.ts';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import { retain_release } from '../../../conversation/snapshot/releases.ts';
import type { OwnedChildProcesses } from '../../../lifecycle/contracts.ts';
import { child_lifetime } from '../../../lifecycle/owned_processes.ts';

export interface LaunchLease {
  (): void;
  select(executable: string): void;
  child(): () => void;
}

export class BackendLaunchGuard {
  private readonly readers = new Map<string, { count: number; idle: PromiseWithResolvers<void> }>();
  private readonly executables = new Map<string, () => string | null>();
  register(backend: string, resolve: () => string | null) {
    this.executables.set(backend, resolve);
  }
  private aliases(backend: string, path: string | null | undefined) {
    const keys = [backend];
    if (path)
      for (const [key, resolve] of this.executables) {
        if (key !== backend && resolve() === path) keys.push(key);
      }
    return keys;
  }
  private readonly writes = new Map<string, Promise<void>>();
  /** Every installation with an update that waits or writes. */
  private readonly updating = new Set<string>();
  private program_changes = 0;
  private restarting = false;
  private idle?: PromiseWithResolvers<void>;

  begin_program_change(): (() => void) | null {
    if (this.restarting) return null;
    this.program_changes++;
    return () => {
      if (--this.program_changes === 0) this.idle?.resolve();
    };
  }
  // Close only the write gate. A queued update can wait for an agent for hours.
  pause_program_changes(): Promise<void> {
    this.restarting = true;
    if (!this.program_changes) return Promise.resolve();
    this.idle ??= Promise.withResolvers<void>();
    return this.idle.promise;
  }
  resume_program_changes(): void {
    this.idle = undefined;
    this.restarting = false;
  }

  private retain(backend: string): () => void {
    const active = this.readers.get(backend) ?? { count: 0, idle: Promise.withResolvers<void>() };
    this.readers.set(backend, active);
    active.count++;
    return () => {
      if (--active.count === 0) {
        this.readers.delete(backend);
        active.idle.resolve();
      }
    };
  }

  async begin_launch(
    backend: string,
    cancelled: AbortSignal,
    held?: () => void,
  ): Promise<LaunchLease> {
    for (;;) {
      cancelled.throwIfAborted();
      const writing = this.writes.get(backend);
      if (!writing) break;
      held?.();
      await observe_promise(writing, cancelled);
    }
    const finish = this.retain(backend);
    let release: (() => void) | undefined;
    let refs = 1;
    const drop = () => {
      if (--refs) return;
      release?.();
      finish();
    };
    return Object.assign(drop, {
      select(executable: string) {
        release = retain_release(executable);
      },
      child() {
        if (!refs) throw new BackendSpawnFailed('The launch has already finished.');
        refs++;
        return drop;
      },
    });
  }

  /** Keep the invocation's own child handles. A failed start can outlive its result, and a
   * retained conversation can outlive its process. Neither result proves process closure. */
  launch_processes(
    backend: string,
    owner: OwnedChildProcesses,
    launch?: LaunchLease,
  ): OwnedChildProcesses {
    const guard = this;
    function spawn(
      command: string,
      args: readonly string[],
      options: SpawnOptionsWithoutStdio,
    ): ChildProcessWithoutNullStreams;
    function spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess;
    function spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
      if (!launch && guard.writes.has(backend))
        throw new BackendSpawnFailed('Backend update in progress.');
      const release = launch?.child() ?? guard.retain(backend);
      try {
        const child = owner.spawn(command, args, options);
        void child_lifetime(child).closed.then(release);
        return child;
      } catch (error) {
        release();
        throw error;
      }
    }
    return {
      spawn,
      seal: () => owner.seal(),
      settled: () => owner.settled(),
      force_kill: (deadline) => owner.force_kill(deadline),
    };
  }

  /** The wait can last hours, so starts continue. Admission closes for all aliases in the same
   * step that finds no process. Cancellation cannot interrupt a write. */
  async write_when_idle<T>(
    backend: string,
    signal: AbortSignal,
    write: () => Promise<T>,
    waiting?: (count: () => number) => void,
  ): Promise<T> {
    signal.throwIfAborted();
    const installation = this.executables.get(backend)?.();
    const keys = this.aliases(backend, installation);
    if (keys.some((key) => this.updating.has(key)))
      throw new BackendSpawnFailed('This installation already has an update.');
    for (const key of keys) this.updating.add(key);
    const done = Promise.withResolvers<void>();
    try {
      const count = () => keys.reduce((n, key) => n + (this.readers.get(key)?.count ?? 0), 0);
      if (count()) waiting?.(count);
      while (count()) {
        await observe_promise(
          Promise.all(keys.map((key) => this.readers.get(key)?.idle.promise)),
          signal,
        );
        signal.throwIfAborted();
      }
      // Do not write to a replacement installation or bypass a new alias that acquired
      // users during the wait.
      if (
        this.executables.get(backend)?.() !== installation ||
        this.aliases(backend, installation).some((key) => !keys.includes(key))
      )
        throw new BackendSpawnFailed('The installation changed before the update.');
      for (const key of keys) this.writes.set(key, done.promise);
      return await write();
    } finally {
      for (const key of keys) {
        this.updating.delete(key);
        this.writes.delete(key);
      }
      done.resolve();
    }
  }
}
