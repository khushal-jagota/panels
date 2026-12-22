import { mutateJsonAndWaitForScreen } from "../mutate";

/** Return an archived Manager to its place in the sidebar. Its page and Settings both offer it. */
export function restoreManager(id: string): Promise<unknown> {
  return mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(id)}/restore`, { method: "POST" });
}
