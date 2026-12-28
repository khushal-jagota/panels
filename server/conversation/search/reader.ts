import { search_messages } from './read.ts';
import type { SearchCaller, SearchQuery, SearchResults } from './contracts.ts';

export interface SearchRequest {
  database_path: string;
  caller: SearchCaller;
  query: SearchQuery;
}
export type SearchResponse = { results: SearchResults } | { error: string };

process.once('message', ({ database_path, caller, query }: SearchRequest) => {
  let response: SearchResponse;
  try {
    const results = search_messages(database_path, caller, query);
    response = results === null ? { error: 'stale_cursor' } : { results };
  } catch (error) {
    response = { error: (error as NodeJS.ErrnoException).code ?? 'search_failed' };
  }
  process.send!(response, undefined, undefined, () => process.disconnect!());
});
