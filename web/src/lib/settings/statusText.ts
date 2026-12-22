import type { Machine } from "../machines/contracts";
import type { BackendSnapshot } from "../conversation/wire";
import { cardLine } from "../conversation/backendCardLine";

/** A machine row's status, which search lists as the row's value too. */
export function machineStatus(machine: Machine): { away: boolean; rest: string; text: string } {
  const running = machine.running_workers === null ? "Running unknown" : `${machine.running_workers} ${machine.running_workers === 1 ? "Worker" : "Workers"} running`;
  const waiting = machine.available ? "" : ` · ${machine.waiting_tickets} ${machine.waiting_tickets === 1 ? "Ticket waits" : "Tickets waiting"}`;
  const rest = `${running}${waiting}`;
  return { away: !machine.available, rest, text: `${machine.available ? "Available" : "Away"} · ${rest}` };
}

/** A backend row's description: "<installed> · <latest> available", "· Up to date",
 *  "· Checking…", and what an installation Panels cannot update needs, then the card's
 *  account and when its machine last answered. */
export function backendStatus(
  snapshot: BackendSnapshot | undefined,
  check: { checksForUpdates: boolean; refreshing: boolean; refreshError: string | null }
): string {
  const parts = [snapshot?.machine_agent_name
    ? `${snapshot.machine_agent_name} · ${snapshot.version ?? "Installed"}`
    : snapshot?.version ?? (snapshot?.installed === false ? "Not installed" : "Unknown")];
  if (check.refreshing) parts.push("Checking…");
  else if (snapshot?.installed && (check.checksForUpdates || snapshot.update_advisory)) {
    const advisory = snapshot.update_advisory;
    const latest = check.refreshError ? null : advisory?.latest_version ?? null;
    let status = latest === null ? "Latest version unavailable." : advisory?.update_available ? `${latest} available` : "Up to date";
    if (!advisory?.update_command) {
      status = `${status.endsWith(".") ? status : `${status}.`} ${advisory?.detail ?? "This installation needs a manual update."}`;
    }
    parts.push(status);
  }
  // Who the backend is signed in as is said once, per machine, in the row's own login line.
  const card = snapshot ? cardLine({ account: null, readAt: snapshot.read_at }) : "";
  if (card) parts.push(card);
  return parts.join(" · ");
}

const KIND_LABELS = { ios: "iPhone", desktop: "Mac app", browser: "Browser" } as const;

/** A Devices row: its title and the line under it (last use and kind), and the device page's
 *  Added and Last used. Times are Unix seconds. */
export function deviceText(
  device: { kind: keyof typeof KIND_LABELS; name: string | null; added_at: number; last_used_at: number; this_device: boolean },
  now: Date = new Date()
): { title: string; kind: string; description: string; added: string; lastUsed: string } {
  const kind = KIND_LABELS[device.kind];
  const lastUsed = device.this_device ? "Now, on this device" : whenUsed(new Date(device.last_used_at * 1000), now);
  const used = device.this_device ? "This device" : `Last used ${lastUsed}`;
  return {
    title: device.name ?? kind,
    kind,
    description: `${used} · ${kind}`,
    added: dayLabel(new Date(device.added_at * 1000), now),
    lastUsed: lastUsed.charAt(0).toUpperCase() + lastUsed.slice(1),
  };
}

/** When a Manager was archived, in Unix seconds, and the done Tickets that it keeps. */
export function archivedText(archived_at: number, done: number, now: Date = new Date()): string {
  const day = archivedDay(archived_at, now);
  return done ? `Archived ${day} · ${done} done ${done === 1 ? "Ticket" : "Tickets"}` : `Archived ${day}`;
}
export function archivedDay(archived_at: number, now: Date = new Date()): string {
  return dayLabel(new Date(archived_at * 1000), now);
}

function dayLabel(date: Date, now: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

function whenUsed(date: Date, now: Date): string {
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000);
  if (minutes < 5) return "just now";
  if (minutes < 60) return `${minutes} minutes ago`;
  if (date.toDateString() === now.toDateString()) return `${Math.floor(minutes / 60) === 1 ? "an hour" : `${Math.floor(minutes / 60)} hours`} ago`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? "yesterday" : dayLabel(date, now);
}
