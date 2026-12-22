import { createQueries, type CreateQueryOptions, type QueryClient, type QueryKey } from "@tanstack/svelte-query";

/** Reads a list of queries of one kind. `data` holds the answers in the order of the list.
 *  They stand in one object: @tanstack/svelte-query 6.1.38 throws when a result array gets shorter by
 *  two or more at once, and the page then keeps the old answers. */
export function createQueryList<TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  list: () => CreateQueryOptions<TQueryFnData, TError, TData, TQueryKey>[],
  client?: () => QueryClient,
): { readonly data: readonly (TData | undefined)[] } {
  return createQueries(() => ({ queries: list(), combine: (answers) => ({ data: answers.map((answer) => answer.data as TData | undefined) }) }), client);
}
