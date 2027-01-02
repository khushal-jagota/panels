/** All that a list asks the home. Its changes go through `send`. */
import { queryOptions } from "@tanstack/svelte-query";
import { notebook_request, type NotebookReads } from "../../../../server/shared/notebook.ts";
import { fetchJson } from "../api";
import { mutateJson } from "../mutate";
import { queryClient } from "../queryClient";
import { resourceQuery, type ResourceQueryData } from "../resourceVersions/query";

export function notebookQuery<Read extends keyof NotebookReads>(read: Read, question: NotebookReads[Read]["question"]) {
  type Answer = NotebookReads[Read]["answer"];
  const key = ["notebook", read, question];
  const { path, options } = notebook_request(read, question);
  if (!options.method) return resourceQuery<Answer>(key, path, true);
  // A question in the body has no revision, so each check of the screen asks it again.
  return queryOptions<ResourceQueryData<Answer>, Error, Answer>({
    ...resourceQuery<Answer>(key, path),
    queryFn: async ({ signal }) => {
      const metadata: { decodedBytes?: number } = {}, readStartedAt = Date.now();
      const body = await fetchJson<Answer>(path, { ...options, signal, responseMetadata: metadata });
      return { body, epoch: null, revision: null, readStartedAt, decodedBytes: metadata.decodedBytes ?? 0 };
    }
  });
}

/** The view that this person used last in this place. */
const lastViewPath = (place: string) => `/api/last-views?place=${encodeURIComponent(place)}`;
export const lastViewQuery = (place: string) => resourceQuery<{ view_id: string | null }>(["last-view", place], lastViewPath(place));
export async function saveLastView(place: string, view_id: string): Promise<void> {
  // The same place can open again before the home answers.
  queryClient.setQueryData(lastViewQuery(place).queryKey, { body: { view_id }, epoch: null, revision: null, decodedBytes: 0 });
  await mutateJson(lastViewPath(place), { method: "PUT", body: { view_id } });
}
