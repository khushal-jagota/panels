import { createQuery as createLibraryQuery } from "@tanstack/svelte-query";
import { untrack } from "svelte";

/**
 * The library announces only the values that a page has read. A page that skips a read, for example
 * after `&&`, then misses that answer, so these values are read once here.
 */
export const createQuery = ((options, queryClient) => {
  const query = createLibraryQuery(options, queryClient);
  untrack(() => [query.data, query.error, query.status, query.isPending, query.isError, query.isSuccess, query.isLoading]);
  return query;
}) as typeof createLibraryQuery;
