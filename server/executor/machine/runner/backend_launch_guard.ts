/** Machine-local exclusion for updates that replace the files a backend still uses. */
import type {
  SpawnOptions,
  SpawnOptionsWithoutStdio,
  ChildProcess,
  ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { observe_promise } from '../../../core/promise_observer.ts';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import { UPDATE_COMMAND_TIMEOUT_SECONDS } from '../../../conversation/snapshot/configuration.ts';
import type { OwnedChildProcesses } from '../../../lifecycle/contracts.ts';
import { child_lifetime } from '../../../lifecycle/owned_processes.ts';

export class BackendLaunchGuard {
  private readonly readers = new Map<string, { count: number; idle: PromiseWithResolvers<void> }>();
  private readonly executables = new Map<string, () => string | null>();
  register(backend: string, resolve: () => string | null) {
    this.executables.set(backend, resolve);
  }
  private aliases(backend: string) {
    const path = this.executables.get(backend)?.();
    const keys = [backend];
    if (path)
      for (const [key, resolve] of this.executables) {
        if (key !== backend && resolve() === path) keys.push(key);
      }
    return keys;
  }
  private readonly writes = new Map<string, Promise<void>>();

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

  /** Reserve before the factory resolves an executable. A pending update never blocks a launch. */
  async begin_launch(backend: string, cancelled: AbortSignal): Promise<() => void> {
    let signal: AbortSignal | undefined;
    for (;;) {
      cancelled.throwIfAborted();
      if (signal?.aborted) throw new BackendSpawnFailed('Backend update did not finish in time.');
      const writing = this.writes.get(backend);
      if (!writing) return this.retain(backend);
      signal ??= AbortSignal.any([
        cancelled,
        AbortSignal.timeout(UPDATE_COMMAND_TIMEOUT_SECONDS * 1000),
      ]);
      await observe_promise(writing, signal);
    }
  }

  /** Keep the invocation's own child handles. A failed start can outlive its result, and a
   * retained conversation can outlive its process. Neither result proves process closure. */
  launch_processes(backend: string, owner: OwnedChildProcesses): OwnedChildProcesses {
    const guard = this;
    function spawn(
      command: string,
      args: readonly string[],
      options: SpawnOptionsWithoutStdio,
    ): ChildProcessWithoutNullStreams;
    function spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess;
    function spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
      if (guard.writes.has(backend)) throw new BackendSpawnFailed('Backend update in progress.');
      const child = owner.spawn(command, args, options);
      void child_lifetime(child).closed.then(guard.retain(backend));
      return child;
    }
    return {
      spawn,
      retain_worker_unit: (unit) => owner.retain_worker_unit(unit),
      seal: () => owner.seal(),
      settled: () => owner.settled(),
      force_kill: (deadline) => owner.force_kill(deadline),
    };
  }

  /** The caller supplies the update deadline and cancellation. Once admitted, the write must
   * settle before another launch can resolve its path, even if cancellation arrives first. */
  async write_when_idle<T>(
    backend: string,
    signal: AbortSignal,
    write: () => Promise<T>,
  ): Promise<T> {
    // A custom ACP agent can use the same installation as a named driver.
    let keys: string[];
    for (;;) {
      signal.throwIfAborted();
      keys = this.aliases(backend);
      const busy = keys
        .map((key) => this.writes.get(key) ?? this.readers.get(key)?.idle.promise)
        .find(Boolean);
      if (!busy) break;
      await observe_promise(busy, signal);
    }
    const done = Promise.withResolvers<void>();
    for (const key of keys) this.writes.set(key, done.promise);
    try {
      return await write();
    } finally {
      for (const key of keys) this.writes.delete(key);
      done.resolve();
    }
  }
}
