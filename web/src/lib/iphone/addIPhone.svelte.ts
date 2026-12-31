import { isAppProtocol } from "../../../../server/shared/appAddress";
import { canShareHomeHere, returnedFromHomeSharing, startHomeSharing, wasSharingFor } from "../../desktop/homeSharing";
import type { DevicesView } from "../../../../server/devices/contracts";
import { fetchJson } from "../api";
import { sidebarRequests, type SidebarCard } from "../sidebarCards";

type Phase = "closed" | "opens" | "continues";
/** `continues`: the home on this Mac was just shared, so the office stands from the start. */
export const addIPhone = $state<{ phase: Phase }>({ phase: "closed" });

export function openAddIPhone(): void {
  if (addIPhone.phase === "closed") addIPhone.phase = "opens";
}

/** Sharing the home for an iPhone ends in a new page, where the code is next. */
export async function continueAddIPhone(): Promise<void> {
  const sharing = wasSharingFor("iphone");
  if (await returnedFromHomeSharing("iphone")) addIPhone.phase = "continues";
  // On every other start App lets the held picture go, when it knows whether this home opens the office.
  else if (sharing) document.documentElement.removeAttribute("data-office-opens");
}

export { canShareHomeHere, startHomeSharing };

const SHARED_KEY = "panels:shared-from-this-mac";
/** The Mac app shared the home on this Mac at this address, so the home sleeps when this Mac sleeps. */
export function rememberHomeOnThisMac(address: string): void {
  try { localStorage.setItem(SHARED_KEY, address); } catch { /* Then the page leaves out the sleep. */ }
}
export function homeIsOnThisMac(address: string): boolean {
  try { return localStorage.getItem(SHARED_KEY) === address; } catch { return false; }
}

const readIPhones = async () => (await fetchJson<DevicesView>("/api/devices", { cache: "no-store" })).devices.filter((device) => device.kind === "ios");

const WATCH_MS = 3_000;
/** Calls `arrived` with the name of the first iPhone that this home did not know before. */
export function watchForNewIPhone(arrived: (name: string) => void): () => void {
  let known: Set<string> | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = async (): Promise<void> => {
    const iphones = await readIPhones().catch(() => null);
    if (stopped) return;
    const added = known && iphones?.find((iphone) => !known!.has(iphone.device_id));
    if (added) { arrived(added.name ?? "Your iPhone"); return; }
    if (iphones) known ??= new Set(iphones.map((iphone) => iphone.device_id));
    timer = setTimeout(() => void look(), WATCH_MS);
  };
  void look();
  return () => { stopped = true; clearTimeout(timer); };
}

const card: SidebarCard = {
  id: "add-iphone", kind: "step", size: "medium", picture: "add-iphone", otherDevice: true,
  title: "Regular Staff on iPhone", line: "Know when agents need you.", action: "Add iPhone", press: openAddIPhone,
};
const show = (next: SidebarCard) => sidebarRequests.update((requests) => ({ ...requests, [card.id]: next }));

/** The Mac app offers the iPhone while this home knows none. */
export async function offerIPhone(): Promise<void> {
  if (!isAppProtocol(location.protocol)) return;
  const iphones = await readIPhones().catch(() => null);
  if (iphones?.length === 0) show(card);
}
export function iPhoneAdded(name: string): void {
  sidebarRequests.update((requests) => requests[card.id]
    ? { ...requests, [card.id]: { ...card, phase: "done", done: { title: "iPhone added", line: `${name} is connected.`, picture: "iphone-added" } } }
    : requests);
}
