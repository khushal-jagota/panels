import type { MemoryAccount, MemoryCalendar, MemoryChannel, MemoryLink, MemorySourcesChange, MemorySourcesView } from "../../../../server/memory_sources/contracts";
import { fetchJson } from "../api";
import { connectService, type ConnectRequest } from "../connections/connect";
import { mutateJson } from "../mutate";

const ROOT = "/api/memory/sources";
/** Slack gives a long list of channels in many parts. */
const SLACK_LIMIT_MS = 60_000;

/** The services that a person can connect from the pages of the memory, if Connections shows them. The first ones stand in the setup. */
export const OFFERED = ["gmail", "googlecalendar", "googlecontacts", "slack", "fireflies", "github", "circleback", "twitter", "quo"] as const;
/** The one iMessage connection of a Mac gives both. Each has its own right in macOS and its own switch. */
export const MAC_SOURCES = [
  { id: "imessage", name: "iMessage", right: "disk", archive: "messages",
    learns: (account: MemoryAccount) => account.learns,
    change: (account_id: string, learns: boolean): MemorySourcesChange => ({ account_id, learns }) },
  { id: "contacts", name: "Apple Contacts", right: "contacts", archive: "contacts-mac",
    learns: (account: MemoryAccount) => account.mac?.learns_contacts === true,
    change: (account_id: string, learns_contacts: boolean): MemorySourcesChange => ({ account_id, learns_contacts }) },
] as const;
export const FIRST_OFFERED = 4;
export const WHAT_IT_LEARNS = "Your staff learns your people, promises and plans. It only reads. All your agents can use what it learns.";
/** What a person must know before the memory reads this service. */
export const costOf = (service: string): string | null => service === "twitter" ? "X charges you for each post that is read." : null;
export function summaryFallback(account: MemoryAccount): string | null {
  if (!account.summary_fallback || account.unreadable) return null;
  const why = account.summary_fallback === "access_denied" ? "Fireflies refused access to transcripts." : "The memory could not start the full Fireflies reader.";
  return why + " The memory still reads summaries and will try transcripts again.";
}
export const COULD_NOT_READ = "Your staff could not read it the last time.";
/** One meeting or conversation can fail while the others are read. */
export function failedItems({ service, failed_items: failed }: MemoryAccount): string | null {
  if (!failed) return null;
  const [one, many] = service === "circleback" ? ["meeting", "meetings"] : ["conversation", "conversations"];
  return `${failed.count === 1 ? `One ${one}` : `${failed.count} ${many}`} could not be read.${failed.tries_again ? " Your staff tries again." : ""}`;
}
/** What it learns from now, in a few words. Null for nothing. */
export function learnsFrom(view: MemorySourcesView | undefined): string | null {
  const services = (view?.accounts ?? []).filter(({ learns }) => learns).map(({ service_name }) => service_name);
  const contacts = view?.accounts.some(({ mac }) => mac?.learns_contacts) ? ["Apple Contacts"] : [];
  return [...new Set(services), ...contacts, ...(view?.links.length ? ["public links"] : [])].join(", ") || null;
}
/** With a pasted key, these do not say what the person reads, or refuse it. */
const WITHOUT_KEY = new Set<string>(["slack", "twitter"]);

export const changeSources = (change: MemorySourcesChange): Promise<MemorySourcesView> =>
  mutateJson(ROOT, { method: "PATCH", body: change, limitMs: SLACK_LIMIT_MS });
export const readCalendars = (accountId: string) =>
  fetchJson<{ all: boolean; calendars: MemoryCalendar[] }>(`${ROOT}/${accountId}/calendars`, { limitMs: SLACK_LIMIT_MS });
export const readChannels = async (accountId: string): Promise<MemoryChannel[]> =>
  (await fetchJson<{ channels: MemoryChannel[] }>(`${ROOT}/${accountId}/channels`, { limitMs: SLACK_LIMIT_MS })).channels;
export const connectSource = (service: string, name: string, connected: ConnectRequest["connected"]): void =>
  connectService({ service, name, withoutKey: WITHOUT_KEY.has(service), connected });
/** The account keeps its place, and gets a login that can read. */
export const signInWithoutKey = (account: MemoryAccount, connected: ConnectRequest["connected"]): void =>
  connectService({ service: account.service, name: account.service_name, withoutKey: true, connected,
    account: { account_id: account.account_id, name: account.name, auth_type: "api_key" } });

export const channelsText = (count: number): string => count === 0 ? "choose channels" : count === 1 ? "1 channel" : `${count} channels`;
export const KIND_LABEL: Record<MemoryLink["kind"], string> = {
  youtube_channel: "YouTube channel", youtube_playlist: "YouTube playlist", feed: "Podcast or blog",
};
