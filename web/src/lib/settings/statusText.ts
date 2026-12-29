import { linuxDesktop } from "../../desktop/computer";
import type { Machine } from "../machines/contracts";
import type { BackendSnapshot } from "../conversation/wire";
import { ageText } from "../age";

/** A machine row's status, which search lists as the row's value too. */
export function machineStatus(machine: Machine): { away: boolean; rest: string; text: string } {
  if (!machine.joined) return { away: false, rest: "Did not join yet", text: "Did not join yet" };
  const running = machine.running_workers === null ? "Running unknown" : `${machine.running_workers} ${machine.running_workers === 1 ? "task" : "tasks"} running`;
  const waiting = machine.available ? "" : `, ${machine.waiting_tickets} ${machine.waiting_tickets === 1 ? "task waits" : "tasks waiting"}`;
  const rest = `${running}${waiting}`;
  return { away: !machine.available, rest, text: `${machine.available ? "Available" : "Away"}, ${rest}` };
}

/** A backend row's description: "<installed>, <latest> available", ", up to date",
 *  ", checking…", and what an installation Regular Staff cannot update needs. */
export function backendStatus(
  snapshot: BackendSnapshot | undefined,
  check: { checksForUpdates: boolean; refreshing: boolean; refreshError: string | null }
): string {
  if (snapshot?.readiness.models.loading) return "Loading models…";
  const parts = [snapshot?.machine_agent_name
    ? `${snapshot.machine_agent_name} ${snapshot.version ?? "Installed"}`
    : snapshot?.version ?? (snapshot?.installed === false ? "Not installed" : "Unknown")];
  if (check.refreshing) parts.push("checking…");
  else if (snapshot?.installed && (check.checksForUpdates || snapshot.update_advisory)) {
    const advisory = snapshot.update_advisory;
    const latest = check.refreshError ? null : advisory?.latest_version ?? null;
    let status = latest === null ? "latest version unavailable." : advisory?.update_available ? `${latest} available` : "up to date";
    if (!advisory?.update_command) {
      status = `${status.endsWith(".") ? status : `${status}.`} ${advisory?.detail ?? "This installation needs a manual update."}`;
    }
    parts.push(status);
  }
  return parts.join(", ");
}

const KIND_LABELS = { ios: "iPhone", desktop: linuxDesktop ? "Desktop app" : "Mac app", browser: "Browser" } as const;

/** A Devices row: its title and the line under it (last use and kind), and the device page's
 *  Added and Last used. Times are Unix seconds. */
export function deviceText(
  device: { kind: keyof typeof KIND_LABELS; name: string | null; added_at: number; last_used_at: number; this_device: boolean },
  now: Date = new Date()
): { title: string; kind: string; description: string; added: string; lastUsed: string } {
  const kind = KIND_LABELS[device.kind];
  const lastUsed = device.this_device ? "Now, on this device" : ageText(device.last_used_at * 1000, now.getTime());
  const used = device.this_device ? "This device" : `Last used ${lastUsed}`;
  return {
    title: device.name ?? kind,
    kind,
    description: `${used}, ${kind}`,
    added: dayLabel(new Date(device.added_at * 1000), now),
    lastUsed: lastUsed.charAt(0).toUpperCase() + lastUsed.slice(1),
  };
}

/** When a Manager was archived, in Unix seconds, and the Tickets that it keeps. */
export function archivedText(archived_at: number, tickets: number, now: Date = new Date()): string {
  const day = archivedDay(archived_at, now);
  return tickets ? `Archived ${day} with ${tickets} ${tickets === 1 ? "task" : "tasks"}` : `Archived ${day}`;
}
export function archivedDay(archived_at: number, now: Date = new Date()): string {
  return dayLabel(new Date(archived_at * 1000), now);
}

/** Warning sentence when deleting a Manager together with its Workers. */
export function managerDeleteWarning(open: number, done: number): string {
  const total = open + done;
  const noun = total === 1 ? "task" : "tasks";
  const whose = total === 1 ? "Its" : "Their";
  return `${open ? `This stops and deletes the ${noun}.` : `This deletes the ${noun}.`} ${whose} files and any unpushed work are gone for good.`;
}

function dayLabel(date: Date, now: Date): string {
  return date.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
