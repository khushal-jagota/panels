import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { BackendUsageAdapter, BackendUsageResult } from './contracts.ts';
import { FifoLock } from '../runtime/state.ts';
/**
 * `live` marks a verified source instance. A live instance with no adapter confirms that the
 * backend does not report allowance. A placeholder entry (the no-registry path) is not verified,
 * so a missing adapter there says nothing and stays unavailable.
 */
export type UsageServiceEntry = {
  readonly label: string;
  readonly adapter?: BackendUsageAdapter;
  readonly live: boolean;
};
export class BackendUsageService {
  private readonly locks: ReadonlyMap<BackendInstanceId, FifoLock>;
  private readonly adapters: ReadonlyMap<BackendInstanceId, UsageServiceEntry>;
  constructor(adapters: ReadonlyMap<BackendInstanceId, UsageServiceEntry>) {
    this.adapters = adapters;
    this.locks = new Map([...adapters.keys()].map((id) => [id, new FifoLock()]));
  }
  async refresh(
    backend_key: BackendInstanceId,
    options: { signal?: AbortSignal } = {},
  ): Promise<BackendUsageResult> {
    const entry = this.adapters.get(backend_key);
    const title = entry?.label ?? backend_key;
    if (entry === undefined)
      return {
        backend_key,
        outcome: 'unavailable',
        detail: `${title} does not expose usage to Regular Staff.`,
        observed_at: null,
        windows: [],
      };
    return this.locks.get(backend_key)!.run(async () => {
      options.signal?.throwIfAborted();
      const adapter = entry.adapter;
      // A live instance with no adapter confirms that it does not report allowance. A placeholder
      // is not a verified source, so it stays unavailable, as an unknown or offline backend does.
      if (!adapter)
        return entry.live
          ? {
              backend_key,
              outcome: 'unsupported',
              detail: `${title} does not report allowance.`,
              observed_at: null,
              windows: [],
            }
          : {
              backend_key,
              outcome: 'unavailable',
              detail: `${title} does not expose usage to Regular Staff.`,
              observed_at: null,
              windows: [],
            };
      try {
        return await adapter.refresh(options);
      } catch (error) {
        options.signal?.throwIfAborted();
        console.error(`backend usage refresh failed backend=${backend_key}`, error);
        return {
          backend_key,
          outcome: 'failed',
          detail: `${title} usage could not be refreshed. Try again.`,
          observed_at: null,
          windows: [],
        };
      }
    });
  }
}
