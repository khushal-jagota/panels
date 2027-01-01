import type { QueryClient, Query } from '@tanstack/svelte-query';
import { fetchJson } from '../api';
import { gotNoAnswer } from '../repeatedReads';
import type { ResourceVersionsResponse } from './contracts';
import type { ResourceQueryData } from './query';
import { RESOURCE_VERSION_BATCH_SIZE } from './config';

type Version = { epoch: string; revision: string | null };
type Reading = { wanted: Version | true | null; settled: Promise<Reading | null> };

/**
 * A body whose last read failed is not current; the error stays until a read succeeds, even when
 * the revision did not change.
 */
function current(query: Query, version: Version | undefined): boolean {
  const data = query.state.data as ResourceQueryData | undefined;
  return !!version && version.revision !== null && !!data && query.state.status !== 'error' &&
    data.epoch === version.epoch && data.revision === version.revision;
}

/**
 * Later rounds must leave an in-flight read alone, or a slow read never finishes, and only a
 * round may queue its one follow-up read.
 */
export function createResourceCoordinator(client: QueryClient, checking: (going: boolean) => void = () => {}) {
  let generation = 0;
  let pending = false;
  let probing: Promise<void> | null = null;
  let controller: AbortController | null = null;
  let shown: Promise<void> = Promise.resolve();
  const reading = new Map<Query, Reading>();

  function read(query: Query, expectedGeneration: number, pendingRead?: Promise<unknown>): Reading {
    const entry: Reading = { wanted: null, settled: Promise.resolve(null) };
    entry.settled = (pendingRead ?? client.invalidateQueries({ predicate: candidate => candidate === query }))
      .catch(() => undefined)
      .then(() => {
        if (reading.get(query) !== entry) return null;
        reading.delete(query);
        if (expectedGeneration !== generation || entry.wanted === null || !query.isActive()) return null;
        // The read can already hold what the later round saw. If not, read once more.
        if (entry.wanted !== true && current(query, entry.wanted)) return null;
        return read(query, expectedGeneration);
      });
    reading.set(query, entry);
    return entry;
  }

  async function reconcile(expectedGeneration: number): Promise<void> {
    const observed = client.getQueryCache().getAll().filter(query =>
      query.isActive() && (query.meta?.followsChangeStream !== false || gotNoAnswer(query.state.error)));
    const keys = [...new Set(observed.flatMap(query =>
      typeof query.meta?.resourceKey === 'string' ? [query.meta.resourceKey] : []))];
    const versions = new Map<string, Version>();
    let failed = false;
    const abort = new AbortController();
    controller = abort;
    checking(true);
    try {
      for (let offset = 0; offset < keys.length; offset += RESOURCE_VERSION_BATCH_SIZE) {
        const batch = keys.slice(offset, offset + RESOURCE_VERSION_BATCH_SIZE);
        const result = await fetchJson<ResourceVersionsResponse>(
          `/api/resource-versions?keys=${encodeURIComponent(JSON.stringify(batch))}`, { signal: abort.signal });
        if (expectedGeneration !== generation) return;
        if (typeof result.epoch !== 'string' || !Array.isArray(result.resources)) throw new Error('Invalid resource versions');
        for (const resource of result.resources) {
          if (batch.includes(resource.key) && (typeof resource.revision === 'string' || resource.revision === null)) {
            versions.set(resource.key, { epoch: result.epoch, revision: resource.revision });
          }
        }
      }
    } catch {
      failed = true;
    } finally {
      if (controller === abort) controller = null;
      if (controller === null) checking(false);
    }
    if (expectedGeneration !== generation) return;
    const changed = new Set<Query>();
    const waits: Promise<unknown>[] = [];
    for (const query of observed) {
      // An unmounted query need not fetch. Its default staleTime forces a fresh read on return.
      if (!query.isActive()) continue;
      const key = query.meta?.resourceKey;
      const version = failed || typeof key !== 'string' ? undefined : versions.get(key);
      if (current(query, version)) continue;
      // A slow model list can span the preview, the composer and a Worker start.
      // Compare its own revision when it arrives, then follow it only if necessary.
      let started = reading.get(query);
      if (!started && query.meta?.shareInitialRead && query.state.data === undefined &&
          query.state.fetchStatus === 'fetching' && query.promise && version?.revision != null) {
        started = read(query, expectedGeneration, query.promise);
      }
      if (!started) { changed.add(query); continue; }
      // That read can be older than this probe. The one read after it is not.
      started.wanted = version && version.revision !== null ? version : true;
      waits.push(started.settled.then(next => next?.settled));
    }
    if (changed.size) {
      // An initial read can still be in flight after a newer probe; cancelling it makes that read
      // lose authority.
      await client.cancelQueries({ predicate: query => changed.has(query) });
      if (expectedGeneration !== generation) return;
      for (const query of changed) waits.push(read(query, expectedGeneration).settled);
    }
    shown = Promise.all(waits).then(() => undefined);
  }

  return {
    /** Read one shown body now, without a revision check. Its change is already known. */
    readNow(queryKey: readonly unknown[]): void {
      const query = client.getQueryCache().find({ queryKey, exact: true });
      if (!query?.isActive()) return;
      const started = reading.get(query);
      if (started) started.wanted = true;
      else read(query, generation);
    },
    refresh(): Promise<void> {
      pending = true;
      if (!probing) {
        const expectedGeneration = generation;
        const task = (async () => {
          // Yield once so probing is assigned even when there are no versioned reads.
          await Promise.resolve();
          while (pending && expectedGeneration === generation) {
            pending = false;
            await reconcile(expectedGeneration);
          }
        })();
        probing = task;
        void task.finally(() => { if (probing === task) probing = null; });
      }
      return probing.then(() => shown);
    },
    stop(): void {
      generation += 1;
      pending = false;
      controller?.abort();
      controller = null;
      probing = null;
      reading.clear();
      shown = Promise.resolve();
    }
  };
}
