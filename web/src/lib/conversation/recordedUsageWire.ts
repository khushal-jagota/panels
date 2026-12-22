/** Thin HTTP transport for the copied T3 usage contracts. */
import { fetchJson } from "../api";
import type { UsageSource, UsageSummary, UsageSummaryInput } from "../usage/contracts";
export type { UsageSummaryInput, UsageSummary, UsageProviderKind as UsageProvider } from "../usage/contracts";
export type UsageDays = 1 | 7 | 30 | 90;

/** Every machine's recorded usage for one window. The server asks the machines and merges them. */
export type RecordedUsage = {
  /** False: the server holds nothing for this window, as after a restart. */
  readonly held: boolean;
  /** Null until the first machine answers. */
  readonly summary: MergedUsageSummary | null;
  /** Every machine, the home first. */
  readonly machines: readonly RecordedUsageMachine[];
};
/** A summary whose sources can name the machine that read them. */
export type MergedUsageSummary = Omit<UsageSummary, "sources"> & {
  readonly sources: readonly (UsageSource & { readonly machineId?: string; readonly machineName?: string })[];
};
export type RecordedUsageMachine = {
  readonly machine_id: string;
  readonly name: string;
  readonly is_home: boolean;
  readonly state: "included" | "reading" | "missing" | "saved";
  /** The server waits for this machine's answer now. */
  readonly checking: boolean;
  /** Why its newest read failed, on its own. Null after a success, or before any answer. */
  readonly reason: string | null;
  /** Why the totals leave this machine out, or hold its earlier totals. */
  readonly notice: string | null;
};

/** An answer, with the window it is for. */
export type RecordedUsageRead = RecordedUsage & { readonly window: UsageSummaryInput };

const holdsHome = (read: RecordedUsage) =>
  read.machines.some(machine => machine.is_home && (machine.state === "included" || machine.state === "saved"));
/** The totals to show after a read. An answer without totals, or one that would lose the home's,
 * leaves the totals on screen: a restarted server, a new window, or a home that failed. */
export function totalsToShow(shown: RecordedUsageRead | null, read: RecordedUsageRead): RecordedUsageRead | null {
  return read.summary === null || (shown && holdsHome(shown) && !holdsHome(read)) ? shown : read;
}

function usageWindowQuery(input: UsageSummaryInput): string {
  const query = new URLSearchParams({ sinceDay: input.sinceDay, untilDay: input.untilDay, timeZone: input.timeZone });
  if (input.resolution !== undefined) query.set("resolution", input.resolution);
  if (input.sinceTime !== undefined) query.set("sinceTime", input.sinceTime);
  if (input.untilTime !== undefined) query.set("untilTime", input.untilTime);
  return query.toString();
}
/** The versioned key of a window. Its read starts no scan. */
export function recordedUsagePath(input: UsageSummaryInput): string {
  return `/api/conversation/usage/recorded?${usageWindowQuery(input)}`;
}
/** A page shows this window. The server asks the machines unless it holds recent totals. */
export function openRecordedUsage(input: UsageSummaryInput): Promise<RecordedUsage> {
  return fetchJson(`/api/conversation/usage/recorded/open?${usageWindowQuery(input)}`, { method: "POST" });
}
/** Refresh prices and ask every machine again. It answers at once, as the reads start. */
export function refreshRecordedUsage(input: UsageSummaryInput): Promise<RecordedUsage> {
  return fetchJson(`/api/conversation/usage/recorded/refresh?${usageWindowQuery(input)}`, { method: "POST" });
}
