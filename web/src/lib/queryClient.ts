import { QueryClient, type Query } from "@tanstack/svelte-query";
import { boundInactiveQueries } from "./resourceVersions/cache";

/** The mounting observer is already counted when the mount decides whether to fetch. */
function alreadyShown(query: Query): boolean {
  return query.observers.filter(({ options: { enabled } }) =>
    (typeof enabled === "function" ? enabled(query) : enabled) !== false).length > 1;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      structuralSharing: true,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
      staleTime: 0,
      refetchOnMount: (query) => !alreadyShown(query),
      retry: 1
    }
  }
});

boundInactiveQueries(queryClient);
