import { mutateJsonAndWaitForScreen } from "../mutate";
import { forgetArchive } from "./archive.svelte";

export async function restoreManager(id: string): Promise<void> {
  await mutateJsonAndWaitForScreen(`/api/managers/${encodeURIComponent(id)}/restore`, { method: "POST" });
  forgetArchive(id);
}
