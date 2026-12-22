import { mutateJsonAndWaitForScreen } from "../mutate";
import { MANAGER_RETIREMENT_LIMIT_MS } from "../requestLimit/config";

/**
 * Return an archived Manager to its place in the sidebar. Its page and Settings both offer it. It
 * waits for a delete that is running, so its answer is true.
 */
export function restoreManager(id: string): Promise<unknown> {
  return mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(id)}/restore`, { method: "POST", limitMs: MANAGER_RETIREMENT_LIMIT_MS });
}
