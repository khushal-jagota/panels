/** The one thread that walks whole owner folders. It starts at the first walk and takes them in turn. */
import { RequestWorker } from '../core/request_worker.ts';
import type { ArtifactEntry, DocumentCount, WalkRequest } from './contracts.ts';

const thread = new RequestWorker<WalkRequest, DocumentCount | ArtifactEntry[]>(
  new URL('./walk_worker.ts', import.meta.url),
);
export function count_documents(root: string, ticket: boolean): Promise<DocumentCount> {
  return thread.ask({ walk: 'count', root, ticket }) as Promise<DocumentCount>;
}
export function fold_directory(root: string, prefix: string): Promise<ArtifactEntry[]> {
  return thread.ask({ walk: 'entries', root, prefix }) as Promise<ArtifactEntry[]>;
}
