import type { MacSource, MacSourceView, MemoryView } from "../../../../server/memory/contracts";
import { mutateJson } from "../mutate";

export type { MacSource, MacSourceView };
/** The Macs answer for both sources, and each source comes from one Mac. */
export const MAC_SOURCE_NAMES: Record<MacSource, string> = { imessage: "iMessage", contacts: "Apple Contacts" };

/** Null turns the source off. What the memory has stays. */
export const connectMac = (source: MacSource, machine_id: string | null) =>
  mutateJson<MemoryView>(`/api/memory/mac-sources/${source}`, { method: "PUT", body: { machine_id } });
/** Opens the place on the Mac where the person allows it. */
export const allowOnMac = (source: MacSource) => mutateJson<MemoryView>(`/api/memory/mac-sources/${source}/allow`, { method: "POST" });
