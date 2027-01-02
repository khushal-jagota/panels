import { open_search_database, search_messages_on } from './read.ts';
import type { SearchCaller, SearchQuery, SearchResults } from './contracts.ts';

type SearchDatabase = ReturnType<typeof open_search_database>;

export interface SearchRequest {
  id: number;
  database_path: string;
  caller: SearchCaller;
  query: SearchQuery;
}
export type SearchResponse = { results: SearchResults } | { error: string };
export interface SearchReply {
  id: number;
  response: SearchResponse;
}

let opened_path: string | undefined;
let database: SearchDatabase | undefined;

function reader_for(database_path: string): SearchDatabase {
  if (database && opened_path === database_path) return database;
  database?.close();
  database = open_search_database(database_path);
  opened_path = database_path;
  return database;
}

process.on('message', ({ id, database_path, caller, query }: SearchRequest) => {
  let response: SearchResponse;
  try {
    const results = search_messages_on(reader_for(database_path), caller, query);
    response = results === null ? { error: 'stale_cursor' } : { results };
  } catch (error) {
    response = { error: (error as NodeJS.ErrnoException).code ?? 'search_failed' };
  }
  const reply: SearchReply = { id, response };
  process.send!(reply);
});

process.on('disconnect', () => {
  try {
    database?.close();
  } finally {
    process.exit(0);
  }
});
