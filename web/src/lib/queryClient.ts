import { QueryCache, QueryClient, type Query } from "@tanstack/svelte-query";
import { noteRepeatedRead } from "./repeatedReads";
import { boundInactiveQueries } from "./resourceVersions/cache";

/** The mounting observer is already counted when the mount decides whether to fetch. */
function alreadyShown(query: Query): boolean {
  return query.observers.filter(({ options: { enabled } }) =>
    (typeof enabled === "function" ? enabled(query) : enabled) !== false).length > 1;
}

export const queryClient = new QueryClient({
  // The screen refresh reads an active query again when the connection returns.
  queryCache: new QueryCache({ onError: (error, query) => { if (query.isActive()) noteRepeatedRead(error); } }),
  defaultOptions: {
    queries: {
      structuralSharing: true,
      refetchOnWindowFocus: false,
      refetchOnReconnect: (query) => query.meta?.followsChangeStream === false,
      staleTime: 0,
      refetchOnMount: (query) => !alreadyShown(query),
      retry: 1
    }
  }
});

boundInactiveQueries(queryClient);
