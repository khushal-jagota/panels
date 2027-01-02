import { dirname } from 'node:path';
import { workerData } from 'node:worker_threads';
import { answer_requests } from '../../core/request_worker.ts';
import { register_test_root } from '../../core/test_paths.ts';
import type { SearchCaller, SearchQuery, SearchResults } from './contracts.ts';
import { open_search_database, search_messages_on } from './read.ts';

export interface SearchRequest {
  caller: SearchCaller;
  query: SearchQuery;
}
export type SearchResponse = { results: SearchResults } | { error: string };

const { database_path } = workerData as { database_path: string };
// The main line already admitted this path. A test root that it registered is unknown here.
register_test_root(dirname(database_path));
const database = open_search_database(database_path);

answer_requests(({ caller, query }: SearchRequest): SearchResponse => {
  try {
    const results = search_messages_on(database, caller, query);
    return results === null ? { error: 'stale_cursor' } : { results };
  } catch (error) {
    return { error: (error as NodeJS.ErrnoException).code ?? 'search_failed' };
  }
});
