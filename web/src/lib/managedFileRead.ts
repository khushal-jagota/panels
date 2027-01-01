import { bothNames } from "../../../server/shared/renamedHeaders";
import { inPlainWords } from "./api";
import { clientFetch } from "./clientIdentity";
type SharedRead = {
  body: Promise<string>;
  request: AbortController;
  /**
   * Drop these listeners when the read ends, or they hold the whole response text while previews
   * stay mounted.
   */
  listeners: AbortController;
  readers: number;
};

const running = new Map<string, SharedRead>();

export type ManagedFileReadOptions = { artifactRootHref?: string; fresh?: boolean };

export function readManagedFile(href: string, untilTheReaderLeaves: AbortSignal, options: ManagedFileReadOptions = {}): Promise<string> {
  const key = JSON.stringify([href, options.artifactRootHref ?? null, Boolean(options.fresh)]);
  const shared = running.get(key) ?? startRead(href, key, options);
  shared.readers += 1;
  untilTheReaderLeaves.addEventListener(
    "abort",
    () => {
      shared.readers -= 1;
      if (shared.readers > 0) return;
      // Forget the shared read before aborting, or a preview arriving in between joins a dying
      // request and is handed its failure.
      forget(key, shared);
      shared.request.abort();
    },
    { signal: shared.listeners.signal }
  );
  return shared.body;
}

function startRead(href: string, key: string, options: ManagedFileReadOptions): SharedRead {
  const request = new AbortController();
  const body = clientFetch(href, {
    signal: request.signal,
    ...(options.artifactRootHref ? {headers: bothNames({'X-Regular-Staff-Artifact-Root': options.artifactRootHref}), redirect: 'error' as const} : {}),
    ...(options.fresh ? {cache: 'no-store' as const} : {})
  }).then((response) => {
    if (!response.ok) throw new Error(`file fetch failed: ${response.status}`);
    return response.text();
  }).catch((error) => { throw inPlainWords(error); });
  const shared: SharedRead = { body, request, listeners: new AbortController(), readers: 0 };
  running.set(key, shared);
  const done = (): void => {
    forget(key, shared);
    shared.listeners.abort();
  };
  body.then(done, done);
  return shared;
}

function forget(href: string, shared: SharedRead): void {
  if (running.get(href) === shared) running.delete(href);
}
