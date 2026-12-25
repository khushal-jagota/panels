import type { SavedStageVersion, WaitingGuidance, WorkerTypeLearning } from "../../../../server/shared/workflow";
import { mutateJson } from "../mutate";
import { queryClient } from "../queryClient";
import { queries } from "../queryCatalogue";

/* What the memory learned for a Worker type: its text, the locks of the User and the versions. */

async function change(type: string, path: string, method: "PUT" | "POST", body?: object): Promise<void> {
  const { queryKey } = queries.workerTypeLearning(type);
  const answer = await mutateJson<WorkerTypeLearning>(`/api/worker-types/${encodeURIComponent(type)}/learning/${path}`, { method, ...(body && { body }) });
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData(queryKey, { body: answer, epoch: null, revision: null, decodedBytes: 0 });
}
export const setLock = (type: string, lock: { stage: string; question?: string; locked: boolean }): Promise<void> => change(type, "lock", "PUT", lock);
/** `read` has the texts on the page. The memory can have a newer one, and then nothing changes and the page gets it. */
export const useLearned = (type: string, read: Record<string, WaitingGuidance>): Promise<void> => changeText(type, "use", { read });
/** What the User locked stays. */
export const goBack = (type: string, to: { stage: string; version: number }): Promise<void> => changeText(type, "back", to);
async function changeText(type: string, path: string, body: object): Promise<void> {
  try { await change(type, path, "POST", body); }
  catch (error) { await queryClient.invalidateQueries({ queryKey: queries.workerTypeLearning(type).queryKey, exact: true }); throw error; }
  await queryClient.invalidateQueries({ queryKey: queries.workerTypeRecord(type).queryKey, exact: true });
}

const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
export const dayOf = (seconds: number): string => day.format(seconds * 1000);
export const versionLabel = ({ version, saved_at }: SavedStageVersion): string => `Version ${version}, ${dayOf(saved_at)}`;
/** Who made the version and why. An unknown reason is said as unknown. */
export function versionReason({ saved_by, reason }: SavedStageVersion): string {
  if (reason) return reason;
  if (saved_by === null) return "The first text.";
  return saved_by === "owner" ? "You changed it. Reason unknown." : "An agent changed it. Reason unknown.";
}
