import { fetchJson, PlannerFetchError, type FetchOptions } from "./api";
import { SCREEN_REFRESH_WAIT_MS } from "./requestLimit/config";
import { reconcileResources } from "./changeStream";

let ownWriteRefresh: Promise<void> = Promise.resolve();

function startRefresh(): void {
  ownWriteRefresh = reconcileResources().catch(() => undefined);
}

// The browser's write door. The write ends when the server answers, so a busy mark
// means only that the server did not answer yet. The screen then catches up through
// the ordinary refresh, which starts at once and which the caller does not wait for.
// A refused write changed nothing, so it refreshes nothing. Two failures do refresh.
// A write that got no answer can still be saved. A write refused as out of date means
// that the screen is out of date too.
export async function mutateJson<T = unknown>(
  path: string,
  options: FetchOptions = {}
): Promise<T> {
  let result: T;
  try {
    result = await fetchJson<T>(path, options);
  } catch (error) {
    if (error instanceof PlannerFetchError && ["timeout", "network", "revision_conflict"].includes(error.code)) startRefresh();
    throw error;
  }
  startRefresh();
  return result;
}

export async function mutateJsonAndWaitForScreen<T = unknown>(
  path: string,
  options: FetchOptions = {}
): Promise<T> {
  const result = await mutateJson<T>(path, options);
  await screenShowsOwnWrite();
  return result;
}

export function screenShowsOwnWrite(): Promise<void> {
  return withinScreenWait(ownWriteRefresh);
}

export function withinScreenWait(read: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, SCREEN_REFRESH_WAIT_MS); });
  return Promise.race([read.then(() => undefined, () => undefined), limit]).finally(() => clearTimeout(timer));
}
