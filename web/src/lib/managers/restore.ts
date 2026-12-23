import { mutateJsonAndWaitForScreen } from "../mutate";

export function restoreManager(id: string): Promise<unknown> {
  return mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(id)}/restore`, { method: "POST" });
}
