import { fetchJson } from "../api";
import { mutateJson } from "../mutate";
import { queryClient } from "../queryClient";
import { queries } from "../queryCatalogue";
import { utf8ByteLength } from "../encoding";
import type { WorkerTypeRecord } from "../types";
import { editBody } from "./saveEdit";
import { WorkflowSaves } from "./workflowSaves.svelte";

/* The saves of each Worker type. They stay when the person leaves the page with text that did not
   save, so the text is there again when they come back. A reload of the app drops them. */
const pages = new Map<string, WorkflowSaves>();
let closing = false;
/** The browser lets a closing page send this much in all, and it drops a request that is larger. */
const CLOSING_LIMIT_BYTES = 64 * 1024;

const sizeOf = (record: WorkerTypeRecord, editedFrom: WorkerTypeRecord): number =>
  utf8ByteLength(JSON.stringify(editBody(record, editedFrom)));

async function post(record: WorkerTypeRecord, editedFrom: WorkerTypeRecord): Promise<WorkerTypeRecord> {
  return mutateJson<WorkerTypeRecord>("/api/worker-types", {
    method: "POST",
    body: editBody(record, editedFrom),
    // A request that the page sends while it closes must outlive the page.
    ...(closing && sizeOf(record, editedFrom) <= CLOSING_LIMIT_BYTES ? { keepalive: true, transport: "http" as const } : {})
  });
}

export function openWorkflowSaves(type: string, record: WorkerTypeRecord): WorkflowSaves {
  const kept = pages.get(type);
  if (kept) return kept;
  const { queryKey } = queries.workerTypeRecord(type);
  const saves = new WorkflowSaves(record, {
    async save(next, editedFrom) {
      const answer = await post(next, editedFrom);
      // A read that started before this save can still bring the older record.
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, { body: answer, epoch: null, revision: null, decodedBytes: 0 });
      return answer;
    },
    read: () => fetchJson<WorkerTypeRecord>(`/api/worker-types/${encodeURIComponent(type)}`)
  });
  pages.set(type, saves);
  return saves;
}

export function leaveWorkflowSaves(type: string): void {
  if (pages.get(type)?.idle) pages.delete(type);
}

/** Whether the browser must ask before it closes the window: a save is out or waits, and the page
 *  cannot send it while it closes. `finish` ends the edit under the cursor. A save on its way and
 *  the last one share the limit. */
export function mustAskBeforeClose(saves: WorkflowSaves, finish: () => void): boolean {
  closing = true;
  finish();
  // The person can stay, and then the next save is an ordinary one.
  setTimeout(() => { closing = false; });
  return saves.busy && 2 * sizeOf(saves.shown, saves.saved) > CLOSING_LIMIT_BYTES;
}

/** The window closes. `finish` ends the edit under the cursor, which can send a save of its own. */
export function closeWorkflowSaves(saves: WorkflowSaves, finish: () => void): void {
  closing = true;
  finish();
  const last = saves.lastSave();
  if (last) void post(last.record, last.editedFrom).catch(() => undefined);
}

/** The browser kept the page and shows it again. */
export function reopenWorkflowSaves(): void {
  closing = false;
}
