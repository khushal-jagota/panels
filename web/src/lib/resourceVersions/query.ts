import { queryOptions } from '@tanstack/svelte-query';
import { fetchJson } from '../api';
import type { ResourceBodyResponse } from './contracts';

/** The body and its version enter the query cache in one admission. */
export type ResourceQueryData<T = unknown> = {
  body: T;
  epoch: string | null;
  revision: string | null;
  decodedBytes: number;
  /** When the read of this body began. */
  readStartedAt?: number;
};

/** How a reader names the long text it holds, and puts it back into a body that left it out. */
export type HeldText<T> = {
  name: (body: T) => string | undefined;
  restore: (body: T, held: T) => T;
};

export function resourceQuery<T>(queryKey: readonly unknown[], path: string, versioned = false, text?: HeldText<T>) {
  return queryOptions<ResourceQueryData<T>, Error, T>({
    queryKey,
    meta: { resourceBody: true, resourceKey: versioned ? path : undefined },
    queryFn: async ({ signal, client }) => {
      const metadata: { decodedBytes?: number } = {};
      const readStartedAt = Date.now();
      if (versioned) {
        const previous = text && client.getQueryData<ResourceQueryData<T>>(queryKey);
        const held = previous && text.name(previous.body);
        const result = await fetchJson<ResourceBodyResponse>(
          `/api/resource-body?key=${encodeURIComponent(path)}${held ? `&held=${encodeURIComponent(held)}` : ''}`, { signal, responseMetadata: metadata });
        if (result.key !== path || typeof result.epoch !== 'string' || typeof result.revision !== 'string') {
          throw new Error('Invalid resource response');
        }
        const body = held ? text.restore(result.body as T, previous.body) : result.body as T;
        return { body, epoch: result.epoch, revision: result.revision, readStartedAt,
          // The cache holds the text that this answer left out.
          decodedBytes: Math.max(metadata.decodedBytes ?? 0, body === result.body ? 0 : previous?.decodedBytes ?? 0) };
      }
      const body = await fetchJson<T>(path, { signal, responseMetadata: metadata });
      return { body, epoch: null, revision: null, readStartedAt, decodedBytes: metadata.decodedBytes ?? 0 };
    },
    select: (result) => result.body
  });
}
