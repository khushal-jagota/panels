import { QueryCache, QueryClient, type Query } from "@tanstack/svelte-query";
import { noteRepeatedRead } from "./repeatedReads";
import { boundInactiveQueries } from "./resourceVersions/cache";

/** The mounting observer is already counted when the mount decides whether to fetch. */
function alreadyShown(query: Query): boolean {
  return query.observers.filter(({ options: { enabled } }) =>
    (typeof enabled === "function" ? enabled(query) : enabled) !== false).length > 1;
}

let liveStreamConnected = false;
let liveStreamLastInvalidationAt = Date.now();

export function noteLiveStreamConnected(): void {
  liveStreamConnected = true;
  liveStreamLastInvalidationAt = Date.now();
}

export function noteLiveStreamDisconnected(): void {
  liveStreamConnected = false;
  liveStreamLastInvalidationAt = Date.now();
}

export function noteLiveStreamInvalidated(): void {
  liveStreamLastInvalidationAt = Date.now();
}

export function isLiveStreamFreshSince(timestamp: number): boolean {
  return liveStreamConnected && timestamp > liveStreamLastInvalidationAt + 1;
}

function queryFetchedAt(query: Query): number {
  const data = query.state.data as { readStartedAt?: unknown } | undefined;
  if (typeof data?.readStartedAt === "number") {
    return Math.min(data.readStartedAt, query.state.dataUpdatedAt);
  }
  return query.state.dataUpdatedAt;
}

function freshOnLiveStream(query: Query): boolean {
  return (
    query.state.data !== undefined &&
    query.state.status === "success" &&
    !query.state.isInvalidated &&
    query.meta?.followsChangeStream !== false &&
    isLiveStreamFreshSince(queryFetchedAt(query))
  );
}

export const queryClient = new QueryClient({
  // The screen refresh reads an active query again when the connection returns.
  queryCache: new QueryCache({ onError: (error, query) => { if (query.isActive()) noteRepeatedRead(error); } }),
  defaultOptions: {
    queries: {
      structuralSharing: true,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
      staleTime: 0,
      refetchOnMount: (query) => !alreadyShown(query) && !freshOnLiveStream(query),
      retry: 1
    }
  }
});

boundInactiveQueries(queryClient);
